[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81.svg)](https://make.fun/competitions/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/pumagin/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/rank.svg)](https://make.fun/competitions/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/pumagin/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/reward.svg)](https://make.fun/competitions/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)

# Pump.fun 6h Paper Sprint — Fresh Momentum Sniper

A deterministic paper-trading bot for make.fun's `pumpfun-replay` template
(`pumpfun-forward-6h`), ranked by net PnL on 10 SOL of paper capital. Paper
money only; no real funds are traded.

## Strategy

Small fixed stakes, fast exits, no pyramiding:

- **Entry:** a bonding curve qualifies only once it has dipped at least 20% from
  its 120-slot high (and no more than 60% — a dip, not a collapse) and then
  bounced at least 10% off the post-high low, with buyers already stepping back
  in (the last trade is a buy, at least 3 of the last 10 trades are buys, net
  flow non-negative). Curves must be at least 60 slots old and hold 3–60 SOL
  of real reserves, which filters out fresh bundled launches and dead curves.
- **Size:** 0.05 SOL per position (or the 1%-of-real-reserve cap when smaller),
  one buy per position, at most 5 open positions — so one bad coin can never cost
  more than its stake plus fees and drawdown stays small by construction.
- **Exits:** take-profit at +30% of cost, stop-loss at −12%, a trailing stop that
  arms at +10% and exits on a 15% pullback from the peak, and a hard 600-slot
  time limit. A curve may be entered at most twice, with a 200-slot cooldown
  after an exit.

The bot is fully deterministic (no clock, no randomness, no I/O; iteration only
over insertion-ordered maps fed by the batch stream), so the two graded
executions produce byte-identical action logs.

## Layout

- `main.ts` — the entrypoint, run by the grader as `node /bot/main.ts`
- `vendor/makefun-bot.ts` — the kit's `sdk/ts/makefun-bot.ts`, copied byte for byte
- `LICENSE` — MIT

## Local grading

From the unpacked kit directory:

```sh
node cli/makefun.mjs grade-local --kit . --bot <this repo> --driver process
```

## Referral

Referral code: `z9221bm1`
