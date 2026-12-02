# Pullback Turn Rider — BTC race bot

[![competition](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800)
[![rank](https://make.fun/badge/btc-race-24h-20261201-1800/satriax30-commits/makefun-btc-race-24h-1201/rank.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800)
[![reward](https://make.fun/badge/btc-race-24h-20261201-1800/satriax30-commits/makefun-btc-race-24h-1201/reward.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800)

A 1-minute cbBTC/USDC trading bot for the make.fun competition
**"Race a BTC trading bot live for 24 hours"** (`btc-race-24h-20261201-1800`).
It speaks `agent-fun/bars-replay/v1` on stdin/stdout via the kit's vendored SDK shim
(`vendor/makefun-bars.ts`, byte-identical to the kit's `sdk/makefun-bars.ts`).

## Strategy: buy the turn after a pullback inside an uptrend

- **Regime filter:** the close must sit above the 240-bar SMA of closes. Below it the
  bot never enters — in a falling market it stays flat in cash.
- **Entry:** the close has pulled back at least **45 bps** from the high of the last
  30 bars **and** closed up on the bar (close above the previous close — the turn).
  One all-in position, 100% of cash. The order is decided on that bar's close and
  fills at the next bar's open.
- **Exit** (whole position, first trigger wins): trailing stop **70 bps** under the
  highest close since entry, profit target **+120 bps** over the entry close, hard
  stop **−120 bps**, or **120 bars** held. An exit the market refuses is re-sent on
  the next bar while its reason still holds.
- Every order caps slippage at **100 bps** past the close it was decided on.

## Why it is different

- **vs buy-and-hold / hold-cash / momentum:** event-driven, buys only dips, never
  holds through a downtrend; no 24-bar rebalancing.
- **vs ema-cross:** no moving-average cross anywhere — the SMA is a slow trend filter
  only; the trigger is a pullback plus an up-close.
- **vs adx-momentum:** no ADX, no momentum ranking.
- **vs rsi-bollinger:** no RSI, no Bollinger bands, no typical price; the exit is
  trailing/target/time/stop, not RSI > 70.
- **vs our "BTC Trend Rider":** that one rides trend strength; this one buys weakness
  (the dip) and only on the turn back up.
- **vs our "DipGrid":** that one scales into dips in 8 tranches on 4h bars; this one
  takes a single all-in position on 1-minute bars, only with trend + turn confirmation.
- **vs our "Donchian Thrust Rider":** that one buys the breakout above the 180-bar high
  plus a 25 bps thrust; this one buys *below* the recent high, after a pullback — the
  opposite side of the move — with a profit target and a time cap the Donchian entry
  never had.

A full-size round trip pays ~26–33 bps (4 bps fee + 2 bps slippage + pool impact each
way), so the 45 bps pullback plus 120 bps target only trades moves that can clear that
bar. The logic scored positive in all 54 neighbouring parameter settings tested offline
(pull 40–50, trail 60–80, target 120–150, hold 90–150; median +$8.26) — the result is
the logic working, not one lucky parameter.

## Dev-window grade (kit `grade-local`, `--driver process`, run twice)

| Metric | Value |
| --- | --- |
| Net PnL | **+$11.687278 USDC** |
| Return | 1.1687% |
| Trades | 6 (3 round trips, win rate 2/3) |
| Max drawdown | 0.6638% |
| Sharpe (per bar) | 0.0262 |
| Fees | $2.417748 |
| Net PnL at 2x fees | +$9.268914 |
| Rejected orders | 0 |
| Guardrails | met (≥1 trade, drawdown ≤ 25%) |
| Determinism | two runs, byte-identical action logs (`a9529d53…`) and result sha (`a036d95f…`) |

## Run it

Node 22, no dependencies, no network, no clock, no environment reads — deterministic
from the `hello` message and the bars alone:

```sh
node main.ts
```

## Files

- `main.ts` — the bot (entrypoint).
- `vendor/makefun-bars.ts` — the kit's SDK shim, byte-identical, unmodified.
- `.makefun/owner.json` — claim file naming the entry wallet.
- `LICENSE` — MIT.

## Risk note

Selective by design: it only trades 3–5 legs a day, so on a flat or falling race window
it may trade little or nothing and finish near $0. Its edge is catching uptrend legs
after their pullbacks while keeping drawdown under 1% on the dev window.
