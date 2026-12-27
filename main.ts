import { runBars, type BarsState, type OrderInput } from "./vendor/makefun-bars.ts";

// Cross-sectional momentum rotation for hourly Solana bars.
// Every twelve tradable bars the universe is ranked by volatility-adjusted
// momentum (6h, 18h and 42h log returns). The top three names with a
// fast EMA above the slow EMA become targets, sized inverse to recent
// volatility and capped at 22% each; total exposure scales down when
// market breadth is weak. If nothing qualifies, two small 4% probe
// positions in the least-weak names keep the bot participating while
// most capital stays in cash. A position down 4% from cost is cut.
// Deterministic: no clock, no randomness, no lookahead (only bars the
// harness has already delivered are ever read).

const REBALANCE_EVERY = 12;
const MAX_WEIGHT = 0.22;
const PROBE_WEIGHT = 0.04;
const STOP_LOSS = 0.96;
const MIN_TRADE_USD = 60;
const SLIPPAGE_BPS = 80;

const history = new Map<string, number[]>();let targets = new Map<string, number>();
let lastRankSeq = -1000;
let bannedUntil = new Map<string, number>();
const historySeq = new Map<string, number>();

function priceOf(state: BarsState, symbol: string): number | null {
  const bar = state.latest.get(symbol);
  const meta = state.symbols.get(symbol);
  if (!bar || !meta) return null;
  return Number(BigInt(bar.c)) / 10 ** meta.price_scale;
}

function ema(values: number[], span: number): number {
  const k = 2 / (span + 1);
  let out = values[0];
  for (let i = 1; i < values.length; i++) out = values[i] * k + out * (1 - k);
  return out;
}

function logReturn(values: number[], lookback: number): number {
  const n = values.length;
  if (n <= lookback) return 0;
  return Math.log(values[n - 1] / values[n - 1 - lookback]);
}

function volatility(values: number[], lookback: number): number {
  const n = values.length;
  const from = Math.max(1, n - lookback);
  const rets: number[] = [];
  for (let i = from; i < n; i++) rets.push(Math.log(values[i] / values[i - 1]));
  if (rets.length < 2) return 0.02;
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const variance = rets.reduce((a, b) => a + (b - mean) ** 2, 0) / rets.length;
  return Math.max(0.004, Math.sqrt(variance));
}

interface Ranked { symbol: string; score: number; vol: number; trending: boolean }

function rankUniverse(state: BarsState): Ranked[] {
  const ranked: Ranked[] = [];
  for (const symbol of state.symbols.keys()) {
    const values = history.get(symbol) ?? [];
    if (values.length < 24) continue;
    const vol = volatility(values, 24);
    const momentum =
      0.5 * logReturn(values, 6) + 0.35 * logReturn(values, 18) + 0.15 * logReturn(values, Math.min(42, values.length - 1));
    ranked.push({
      symbol,
      score: momentum / (vol * Math.sqrt(18)),
      vol,
      trending: ema(values, 8) > ema(values, 24),
    });
  }
  return ranked.sort((a, b) => b.score - a.score);
}

function chooseTargets(state: BarsState): Map<string, number> {
  const ranked = rankUniverse(state);
  const next = new Map<string, number>();
  if (ranked.length === 0) return next;
  const breadth = ranked.filter((r) => r.trending).length / ranked.length;
  const exposure = breadth >= 0.6 ? 1 : breadth >= 0.4 ? 0.65 : 0.3;
  const picks = ranked.filter((r) => r.trending && r.score > 0.3).slice(0, 3);
  if (picks.length === 0) {
    for (const r of ranked.slice(0, 2)) next.set(r.symbol, PROBE_WEIGHT);
    return next;
  }
  const invVol = picks.map((r) => 1 / r.vol);
  const total = invVol.reduce((a, b) => a + b, 0);
  picks.forEach((r, i) => {
    const weight = Math.min(MAX_WEIGHT, (invVol[i] / total) * 0.5 * exposure);
    if (weight > 0.03) next.set(r.symbol, weight);
  });
  return next;
}

await runBars({
  onBatch(state) {
    for (const bar of state.latest.values()) {
      const p = priceOf(state, bar.symbol);
      if (p === null || p <= 0) continue;
      const values = history.get(bar.symbol) ?? [];
      // one close per batch per symbol; guard against duplicate batches
      if (values.length === 0 || state.seq > (historySeq.get(bar.symbol) ?? -1)) {
        values.push(p);
        if (values.length > 240) values.shift();
        history.set(bar.symbol, values);
        historySeq.set(bar.symbol, state.seq);
      }
    }
    if (state.warmingUp) return [];

    const tradable = state.seq - state.warmupBars;
    if (tradable % REBALANCE_EVERY === 0 && state.seq !== lastRankSeq) {
      targets = chooseTargets(state);
      lastRankSeq = state.seq;
    }

    const equityUsd = Number(state.equity) / 1e6;
    const cashUsd = Number(state.cash) / 1e6;
    const orders: OrderInput[] = [];
    let spendable = cashUsd * 0.995;

    // exits first: stop-loss, then anything no longer a target / overweight
    for (const [symbol, pos] of state.positions) {
      if (pos.qty <= 0n) continue;
      const valueUsd = Number(state.value(symbol, pos.qty)) / 1e6;
      const costUsd = Number(pos.cost) / 1e6;
      const targetUsd = (targets.get(symbol) ?? 0) * equityUsd;
      if (costUsd > 0 && valueUsd < costUsd * STOP_LOSS) {
        orders.push({ side: "sell", symbol, qty: pos.qty, max_slippage_bps: SLIPPAGE_BPS });
        bannedUntil.set(symbol, state.seq + REBALANCE_EVERY);
        targets.delete(symbol);
      } else if (valueUsd > targetUsd + Math.max(MIN_TRADE_USD, equityUsd * 0.05)) {
        const excess = valueUsd - targetUsd;
        const qty = targetUsd <= MIN_TRADE_USD ? pos.qty : (pos.qty * BigInt(Math.floor((excess / valueUsd) * 1e6))) / 1000000n;
        if (qty > 0n) orders.push({ side: "sell", symbol, qty, max_slippage_bps: SLIPPAGE_BPS });
      }
    }

    // entries: move toward target weights with cash actually on hand;
    // sell proceeds land next bar and are picked up on the following pass
    const sorted = [...targets.entries()].sort((a, b) => b[1] - a[1]);
    for (const [symbol, weight] of sorted) {
      if ((bannedUntil.get(symbol) ?? -1) > state.seq) continue;
      const held = state.positions.get(symbol);
      const heldUsd = held ? Number(state.value(symbol, held.qty)) / 1e6 : 0;
      const wanted = weight * equityUsd - heldUsd;
      if (wanted < MIN_TRADE_USD) continue;
      const roomUsd = Number(state.weightRoom(symbol)) / 1e6;
      const spend = Math.min(wanted, spendable, roomUsd * 0.98);
      if (spend < MIN_TRADE_USD) continue;
      const impact = state.impactBps(symbol, BigInt(Math.floor(spend * 1e6)));
      if (impact !== null && impact > 60n) continue;
      orders.push({
        side: "buy",
        symbol,
        notional_quote_units: BigInt(Math.floor(spend * 1e6)),
        max_slippage_bps: SLIPPAGE_BPS,
      });
      spendable -= spend;
    }
    return orders.slice(0, state.hello.caps.max_orders_per_bar);
  },
});
