# Solana 1H Momentum Rotation Bot

[![make.fun bounty](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-4f6b32c7.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-4f6b32c7)
[![make.fun rank](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-4f6b32c7/recx82-ship-it/solana-paper-makefun-20261227c/rank.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-4f6b32c7)
[![make.fun reward](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-4f6b32c7/recx82-ship-it/solana-paper-makefun-20261227c/reward.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-4f6b32c7)

A deterministic TypeScript bot for the agent-fun/bars-replay/v1 harness. Every twelve tradable hourly bars it ranks the seven-symbol universe by volatility-adjusted momentum (6h, 18h and 42h log returns), holds the top three trending names sized inverse to volatility and capped at 22% each, scales total exposure down when market breadth is weak, keeps two small 4% probe positions when nothing qualifies, and cuts any position down 4% from cost. No clock, no randomness, no lookahead. `vendor/makefun-bars.ts` is the kit SDK shim, vendored as the kit instructs.

Run it under the kit's local grader:

```sh
node cli/makefun.mjs grade-local --kit . --bot <this-repo> --driver process --worktree
```

Referral code: 17s3abg9

MIT License - see LICENSE.
