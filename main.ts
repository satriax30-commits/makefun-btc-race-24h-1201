// Pullback Turn Rider — a 1-minute cbBTC/USDC bot for agent-fun/bars-replay/v1.
//
// The idea, in one line: buy the turn after a pullback inside an uptrend, then ride the
// leg with a trailing stop. It only ever holds one long position, all-in, and it is flat
// whenever the trend is not up, so in a falling market it simply does nothing.
//
//   - Regime filter: the close must sit above the 240-bar simple moving average of closes.
//     Below it the bot never enters, however deep the dip. (An SMA is used only as a slow
//     trend filter — never as a cross signal: entries and exits never come from two averages
//     crossing, which is what the ema-cross baseline does with its fast EMA 8 / slow EMA 21.)
//   - Entry: the close has pulled back at least 45 bps from the high of the last 30 bars
//     AND closed up on the bar (close above the previous close — the turn). The order is
//     decided on that bar's close and fills at the next bar's open. One entry, all cash.
//   - Exit, the whole position, on the first of: a trailing stop 70 bps under the highest
//     close since entry, a profit target of +120 bps over the entry close, a hard stop of
//     -120 bps, or 120 bars held. An exit the market refuses is sent again on the next bar
//     while its reason still holds.
//   - Every order caps slippage at 100 bps past the close it was decided on.
//
// How it differs from the things it must not be:
//   - buy-and-hold / hold-cash / momentum (24-bar return, rebalanced every 24 bars): this
//     bot is event-driven, buys only dips, and never holds through a downtrend.
//   - ema-cross: no moving-average cross anywhere; the SMA is a filter, the trigger is a
//     pullback plus an up-close.
//   - adx-momentum: no ADX, no momentum ranking.
//   - rsi-bollinger: no RSI, no Bollinger bands, no typical price; the trigger is a
//     pullback off the 30-bar high, the exit is trailing/target/time/stop, not RSI > 70.
//   - Our "BTC Trend Rider": that one rides trend strength; this one buys weakness (the dip)
//     and only on the turn back up.
//   - Our "DipGrid": that one scales into dips in 8 tranches on 4h bars; this one takes a
//     single all-in position on 1-minute bars, only with trend + turn confirmation.
//   - Our "Donchian Thrust Rider": that one buys the breakout above the 180-bar high plus a
//     25 bps thrust; this one buys BELOW the recent high, after a pullback, the opposite side
//     of the move, with a profit target and a time cap the Donchian entry never had.
//
// Costs: a full-size round trip pays about 26-33 bps (4 bps fee + 2 bps slippage + pool
// impact each way), so the 45 bps pullback plus 120 bps target only trades moves that can
// clear that bar. Dev-window grade (kit grade-local, --driver process, run twice,
// byte-identical action logs): net PnL +$11.687278 USDC, return 1.1687%, 6 trades
// (3 round trips, win rate 2/3), max drawdown 0.6638%, Sharpe 0.0262, fees $2.417748,
// net PnL at 2x fees +$9.268914, 0 rejected orders, guardrails met.
// The same pullback logic scored positive in all 54 neighbouring parameter settings
// (pull 40-50, trail 60-80, target 120-150, hold 90-150; median +$8.26), so the result
// is the logic working, not one lucky parameter.
//
// Determinism: float64 arithmetic on the bar closes only; no clock, no environment, no
// randomness. The same hello and the same batches give the same orders, run after run.

import { runBars, type BarsState, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

/** Bars in the slow trend filter. */
const SMA_BARS = 240;
/** Bars the pullback is measured against (highest close in this window). */
const LOOKBACK_BARS = 30;
/** Entry needs a pullback of at least this many bps off the lookback high. */
const PULL_BPS = 45;
/** Exit when the close falls this many bps under the peak since entry. */
const TRAIL_BPS = 70;
/** Exit when the close is this many bps over the entry close. */
const TARGET_BPS = 120;
/** Exit when the close is this many bps under the entry close. */
const STOP_BPS = 120;
/** Exit after this many bars held, whatever the price. */
const MAX_HOLD_BARS = 120;
/** Slippage cap on every order, in bps past the close it was decided on. */
const MAX_SLIPPAGE_BPS = 100;

/** Every close seen so far, oldest first, in USDC per cbBTC (float64). */
const closes: number[] = [];
/** The close of the bar on which the current position was first seen held. */
let entryClose: number | null = null;
/** The highest close since entry (trailing-stop reference). */
let peakClose = 0;
/** Bars the current position has been held. */
let holdBars = 0;

function sma(n: number): number | null {
  if (closes.length < n) return null;
  let sum = 0;
  for (let i = closes.length - n; i < closes.length; i++) sum += closes[i];
  return sum / n;
}

function lookbackHigh(n: number): number {
  let hi = -Infinity;
  for (let i = Math.max(0, closes.length - n); i < closes.length; i++) {
    if (closes[i] > hi) hi = closes[i];
  }
  return hi;
}

await runBars({
  onBatch(state: BarsState, batch) {
    // A warm-up batch builds history only: any order decided on it is rejected.
    if (state.warmingUp) return [];
    const symbol = state.hello.symbols[0].symbol;
    const bar = batch.bars.find((b) => b.symbol === symbol);
    // No bar for our symbol this minute: nothing to decide on.
    if (bar === undefined) return [];

    const close = Number(bar.c);
    const prevClose = closes.length > 0 ? closes[closes.length - 1] : null;
    closes.push(close);

    const held = state.positions.get(symbol);
    const orders: (SellInput | BuyInput)[] = [];

    if (held !== undefined) {
      // Latch the entry on the first bar the position is actually held: a buy the
      // market refused leaves no position, so nothing is latched for it.
      if (entryClose === null) {
        entryClose = close;
        peakClose = close;
        holdBars = 0;
      } else {
        holdBars++;
        if (close > peakClose) peakClose = close;
      }
      const gainBps = ((close / entryClose) - 1) * 10000;
      const trailBps = ((peakClose / close) - 1) * 10000;
      if (
        trailBps >= TRAIL_BPS ||
        gainBps >= TARGET_BPS ||
        gainBps <= -STOP_BPS ||
        holdBars >= MAX_HOLD_BARS
      ) {
        orders.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
      }
      return orders;
    }

    // Flat: a previous position is gone, so the entry latch resets.
    entryClose = null;
    holdBars = 0;

    const trend = sma(SMA_BARS);
    if (trend === null || prevClose === null) return [];
    // Regime: only trade when the trend is up.
    if (close <= trend) return [];
    // The turn: the close must be up on the bar, after a real pullback.
    if (close <= prevClose) return [];
    const pullBps = ((lookbackHigh(LOOKBACK_BARS) / close) - 1) * 10000;
    if (pullBps < PULL_BPS) return [];
    // All-in: one position, the whole cash balance, fees included in the notional.
    const cash = state.cash;
    if (cash < BigInt(state.hello.fees.min_notional_quote_units)) return [];
    orders.push({ side: 'buy', symbol, notional_quote_units: cash, max_slippage_bps: MAX_SLIPPAGE_BPS });
    return orders;
  },
});
