# STP signals on daily bars (spec for plan item 1g)

Source: Chris's TradingView indicator "STP Indicators and Trade Triggers" (`USER;f32cb76e5da14742b3f8774f226e123f`, v1972), written by Chris (ice-e-fresh) from Pete Renzulli's STP method. This spec covers the daily-timeframe logic only. The intraday-only signals (ORB, SMS, VWAP) are out of scope, because SignalScope runs on daily bars.

All values are computed on the last **completed** daily bar before the scan. The harvest runs at 8:30 AM ET, before the open, so "today" in the Pine code means "the most recent completed session" here. Never use the current session's partial bar.

## Inputs

| Name | Definition |
|---|---|
| `sma10`, `sma20`, `sma50` | Simple moving averages of close |
| `atr` | ATR(14), Wilder's smoothing (TradingView's `ta.atr`) |
| `fudge` | `max(0.11 × atr, 0.02)` |
| `weekOpen` | Open of the first session of the current calendar week |
| `monthOpen` | Open of the first session of the current calendar month |

## States (stored as features)

**`stp_htf_opens`**, the higher-timeframe order flow:
- `+1` when close > weekOpen and close > monthOpen
- `-1` when close < weekOpen and close < monthOpen
- `+0.5` when close < weekOpen and close > monthOpen
- `-0.5` when close > weekOpen and close < monthOpen
- `0` otherwise

On daily bars `trendDirection = stp_htf_opens`, because the VWAP term is intraday only. `minTrendStrength = 1`.

**`stp_ma_state`**:
- `+1` when close > sma20, close > sma50 and sma20 > sma50
- `-1` when close < sma20, close < sma50 and sma20 < sma50
- `0` otherwise

**`stp_well_bid`** (recent order flow; t = last bar, t-1 = the bar before):
- `+1` when high > high[t-1], low > low[t-1], close > open, close > close[t-1] and close > high[t-1]
- `-1` when high < high[t-1], low < low[t-1], close < open, close < close[t-1] and close < low[t-1]
- `0` otherwise

**`stp_size_factor`**: `1.0` (full size) when |stp_htf_opens| = 1 and stp_ma_state ≠ 0, otherwise `0.5`.

## Candle patterns

- **Average volume** (v2055): the mean volume of the 20 bars before bar t (`ta.sma(volume, 20)[1]`). A missing volume or fewer than 20 prior bars → no inside or U-turn trigger.
- **Inside candle** (v2055): high ≤ high[t-1], low ≥ low[t-1] and volume < average. Direction is `+1` when close ≥ open, otherwise `-1`.
- **BUTN (bullish U-turn), `+1`** (v2055): high < high[t-1], close[t-1] < open[t-1], low < low[t-1], close > open and volume > average. Gaps count: there's no close vs close[t-1] or low[t-1] condition.
- **BRUTN (bearish U-turn), `-1`** (v2055): low > low[t-1], close[t-1] > open[t-1], high > high[t-1], close < open and volume > average.
- Before v2055 (Chris, 2026-11-29), the U-turns also needed close > close[t-1] and close > low[t-1] (BRUTN: close < close[t-1], close < high[t-1]), and neither pattern had a volume rule.
- **Mechanical I:** with sma20 ≥ sma50 and sma10 ≤ sma20, close crosses above sma20 → `+1`. With sma20 ≤ sma50 and sma10 ≥ sma20, close crosses below sma20 → `-1`.
- **Mechanical II:** bullish when sma20 ≥ sma50, close > sma20 and sma10 crosses above sma20; bearish when sma20 ≤ sma50, close < sma20 and sma10 crosses below sma20. Note: in the original Pine indicator this block sat inside Mechanical I's `sma20 >= sma50 and sma10 <= sma20` condition, which made it unreachable (a crossover needs sma10 > sma20 on the same bar). A commented-out line checking `sma10[1] <= sma20[1]` shows the intent was the previous bar, which a crossover already implies.
- **EGOP (earnings gap):** on the first bar after an earnings release, bullish when low > high[t-1] and close > open; bearish when high < low[t-1] and close < open. Use the `earningsDate` already fetched in `fundamentals.ts`.

"Crosses above" means the value was ≤ the level at t-1 and is > the level at t. "Crosses below" is the mirror.

## Trade trigger (`stp_trigger`: +1, -1 or 0)

Bullish (`+1`) when any of these holds:
- inside candle and trendDirection ≥ 1 (that is, stp_htf_opens = +1)
- BUTN and the rolling trend 3 bars ago ≥ 1 and stp_well_bid[t-1] ≤ -1. v2058 (Chris, 2026-11-30): the trend 3 bars back uses only the rolling 5/20 opens (close[t−3] vs open[t−7] and open[t−22], the stp_htf_opens formula), not the calendar week/month opens; fewer than 22 prior bars → no U-turn
- Mechanical I or II is bullish
- EGOP is bullish

Bearish (`-1`) is the mirror. Store which rule fired as `stp_trigger_type` (`inside`, `butn`, `brutn`, `mech1`, `mech2`, `egop`).

When bullish and bearish rules both fire on the same bar, bullish wins (Pine's `isATrade` checks the bullish conditions first): `stp_trigger = +1` and `stp_trigger_type` is the first bullish rule. Every rule that fired is still stored in `firedRules` so conflicts stay queryable.

Note: the Pine code flags an inside candle against the trend direction only, not against its own body direction. Keep that behaviour.

## Trade parameters (stored, used by Phase 4)

For a bullish trigger:
- `entry = high + fudge` (a buy-stop order)
- `stop = low − fudge`
- `risk = entry − stop`
- `target = entry + R × risk`, where R = 3 in trending markets and 2 in choppy ones. Store both target values. The regime from PR 1c decides which one Phase 4 uses.
- `add_level = entry + 2 × atr` when R = 3, or `entry + 1 × atr` when R = 2

A bearish trigger mirrors these around the low.

Position size is `floor(account_risk / risk × stp_size_factor)`, capped by the maximum trade size. Account risk and maximum trade size come from Chris's settings: $200 swing risk and a $10,000 maximum trade by default.

## Exits (Phase 4 paper trading)

- **Mechanical exit (mX):** close crosses below sma20, or sma10 crosses below sma20. Stop moves to `low − fudge`.
- **Profit maximizer, trailing (pmX):** with trendDirection at t-1 ≥ 1, close crosses below sma10. Stop moves to `low − fudge`.
- **Profit maximizer, bar stop:** while trendDirection ≥ 1 and close > low[t-1], the stop trails at `low[t-1] − fudge`.

Bearish exits mirror these.

## STP Bias (Pine indicator, 23am)

`docs/pine/stp-bias.pine` (Pine v6, separate pane) shows the market and sector bias from Chris's 2026-12-21 spec (PR #195, reviewer comments 7915704886, 7915942216, 7916058951, 7916319313). Reference code: `explore-e18.ts`. It is a viewing aid; no app or scoring code reads it, and it does not change the defaults or `stp-strategy.pine`.

| Score | Definition | Range |
|---|---|---|
| Daily MA | Weighted pairwise signs among close, SMA20, SMA50, SMA200; each pair weighted by its longer period (20, 50, 200, 50, 200, 200; total 720) | -1 to +1, na under 200 sessions |
| HTF MA | The same on close, SMA10, SMA20, SMA50 of completed weekly and monthly bars (10, 20, 50, 20, 50, 50; total 200); 2/3 monthly + 1/3 weekly | -1 to +1; with 20 to 49 completed bars a frame uses its 10/20 pair (weights 10, 20, 20; total 50), as E18 does; na under 20 |
| HTF opens | 2/3 sign(close - calendar month open) + 1/3 sign(close - calendar week open) | -1 to +1 |

- **Bias score** = mean of the three. UP at >= +0.5, DOWN at <= -0.5, else CHOP; the threshold is an input. A missing score is never 0: any na gives "n/a".
- **No repaint:** the HTF MA uses `request.security(sym, "W"/"M", f()[1], lookahead_on)`, so only completed weeks and months count. The opens use `lookahead_off` (a period's open is known from its first session).
- **Table rows:** the market symbol (default `AMEX:SPY`), a sector ETF (input, empty by default) and the chart symbol. Columns: the three scores, score, bias, and the position against the month and week open.
- **Reading:** "close" in the HTF MA score is the last completed weekly or monthly close, as `tfSmaState` in E18 uses completed bars. If #195 changes a definition, this file follows it.
- **Check:** daily 0.944, HTF MA 1.0, opens -0.333 gives 0.537 (UP); with opens -1 it gives 0.315 (CHOP). The "Show worked-example check" input prints both on the chart.

## Why this fits the 8:30 AM harvest

Every STP daily trigger is defined on a completed bar, and every entry is a stop order beyond that bar's high or low. A pre-market harvest can therefore compute triggers and place the next day's orders before the open with no look-ahead risk.
