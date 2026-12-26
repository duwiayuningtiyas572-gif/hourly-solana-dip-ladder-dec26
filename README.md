# Dip-Ladder Contrarian: Buy the 48h Dip, Bank the Bounce

[![make.fun competition](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2)
[![rank](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2/duwiayuningtiyas572-gif/hourly-solana-dip-ladder-dec26/rank.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2)
[![reward](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2/duwiayuningtiyas572-gif/hourly-solana-dip-ladder-dec26/reward.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2)

Entry for the [Hourly Solana Trading Bot Sprint (Dec 26)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2) on [make.fun](https://make.fun/?ref=duwi-ayuningtiyas): a deterministic TypeScript bot for the `agent-fun/bars-replay/v1` harness, trading hourly bars of FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH and WIF on $10,000 paper USDC.

## Strategy

On hourly crypto bars the 12–48h move mean-reverts more often than it trends, so this bot buys weakness on a ladder and banks strength instead of chasing momentum:

- **Diversified base** — 48% of equity across all seven symbols at the first tradeable bar (deep pools weighted up), so a straight-up window still pays.
- **Exposure ladder** — total exposure rises toward 95% as the market's median 24h return falls, and eases toward 38% after a run-up: probe first, press into the dip.
- **Contrarian tilt** — weights favour the assets that fell most over 24–48h (24% cap per symbol), with a small momentum blend only when breadth is broadly positive.
- **Bank the bounce** — harvest 40% of a position after a +5% gain, trail the rest with a 9% stop from its peak.
- **Slow rebalancing** — daily, with a 6% band. Fees (10 bps) plus slippage and pool impact punish churn at this size; an earlier 6-hourly version made 58 dev trades and lost far more.

Deterministic: no clock, no environment, no randomness, no network. Orders decided on a bar fill at the next bar's open; buys are sized from cash on hand only.

## Measured results (dev window, official local grader)

| | Net PnL | Trades | Max drawdown |
|---|---|---|---|
| This bot | -$37.98 | 22 | 5.19% |
| Buy-and-hold baseline | -$869.34 | 7 | 10.92% |

Margin over buy-and-hold on dev: **+$831.36**. Two grader runs produced byte-identical action logs.

Stress (local simulator mirroring `main.ts`): 18 overlapping 72h windows (dev sub-windows plus mirrored bull regimes) — median margin over buy-and-hold **+$44**, 10 of 18 positive, worst -$317. Block-bootstrap 72h windows: median margin +$58 (40 windows) and +$78 (80 further windows, other seeds).

Past dev/stress numbers are not a promise about the final window.

## Run

`node main.ts` speaks the bars-replay line protocol on stdin/stdout via the vendored SDK in `vendor/makefun-bars.ts`. Grade it with the competition kit: `node cli/makefun.mjs grade-local --kit . --bot <this repo> --driver process`.

## License

MIT — see [LICENSE](LICENSE).
