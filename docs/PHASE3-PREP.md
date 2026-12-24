# Phase 3 prep: build the tools before the data arrives

Phase 3 can't start until there are about 6 weeks of post-1-0 scans. These two items are built now on fixtures, so that the first NAS weeks are checked as they arrive and the test rules are fixed **before** anyone sees results. Both are log-only or offline. Neither changes scores, stages, labels or rules, and neither adds a migration.

## P3-0a: harvest health report

Branch `plan/p3-0a-harvest-health`. A script, `scripts/harvest-health.ts`, plus one ingest-side log line.

- For each of the last N scans (default 5), report per feature family:
  - row count, and the null rate of each key
  - min, median and max of each numeric key
  - The feature families are `bar_*`, `stp_*`, earnings, `regime`, `sectorRotation`, `opt_*`, `alp_*`, `politician_*`, `reddit_*`, `insider_class` and the AI shadow score.
- Flag:
  - any key that's 100% null in the latest scan
  - any key whose null rate jumped by more than 30 points against the median of the previous scans
  - any family missing entirely
  - a universe size outside 300–1,500 (a guess; print the real number)
- Output a plain-text table to stdout plus a JSON file. Exit 0 unless the DB is unreachable. This is a report, not a gate.
- Read-only Prisma queries, bounded to the last N scans (no unbounded scans of `features`).
- Tests use seeded fixture rows: a healthy scan, a scan with a dropped family, and a null-rate jump.
- Chris runs it on the NAS after each of the first week's harvests:
  `docker compose --profile harvest run --rm harvester npx tsx scripts/harvest-health.ts`

## P3-0b: validation harness and pre-registration

Branch `plan/p3-0b-validation-harness`.

1. **`docs/PHASE3-PREREG.md`, written and merged before any real results are viewed.** It fixes these rules, taken from PLAN.md Phase 3:
   - a time split, with the newest 30% held out
   - a 3-fold walk-forward
   - the primary metric: 7-day hit rate and mean excess return vs SPY
   - secondary metrics: 1-day and 3-day returns
   - keep a feature only if it improves the held-out metric **and** holds in at least 2 of 3 folds
   - no rule change for any bucket with fewer than 100 held-out rows
   - every run logged in `scripts/backtesting-experiments.md`
   It also lists the candidate features up front (every `*_` key family above), and states how many comparisons are being made, so a chance result can be judged against that count.
2. **`scripts/validate-features.ts`**
   - Builds a feature × outcome table from `TickerScan.features` joined to `TickerPerformance`. Each row is a ticker-scan with 1-, 3- and 7-day returns and SPY's return over the same window.
   - Outcomes must be strictly after the scan time. Assert this; one look-ahead leak voids the test.
   - For each feature, buckets numeric features into quintiles on the **training** folds only, and applies those cut points to the test fold. Categorical features keep their own categories.
   - Reports hit rate and mean excess return per bucket, for each fold and for the holdout, with row counts.
   - Marks each feature as KEEP, DROP or INSUFFICIENT (fewer than 100 rows) under the pre-registered rule.
   - Writes a markdown report and appends a summary entry to `scripts/backtesting-experiments.md`.
3. **Tests** on a synthetic fixture where the answer is known:
   - one planted feature with a real edge, which must come out KEEP
   - one pure-noise feature, which must come out DROP or fail the 2-of-3 test
   - one feature with too few rows, which must come out INSUFFICIENT
   - one row whose outcome date is before its scan, which must make the harness refuse to run
4. No new dependencies; plain TypeScript statistics. Ask first if you need a library.

## P3-0c: universe-wide daily snapshot (Chris, 2026-11-24)

**Why:** the first NAS scan had 45 signal tickers. At that rate, 6 weeks gives about 400 held-out rows, roughly 80 per quintile, under the 100-row minimum. Almost every feature would come out INSUFFICIENT. The bar, STP, sector and regime features already exist for every universe member (about 1,485) on every run, so recording them for the whole universe gives those features about 30 times more rows.

Branch `plan/p3-0c-universe-snapshot`.

1. **Additive migration:** a new table, `UniverseSnapshot`.
   - Columns: `id`, `scanId` (FK to Scan), `symbol`, `sessionDate` (the bar date the features describe), `close` (Float), `features` (JSONB, nullable).
   - `@@unique([scanId, symbol])`, `@@index([symbol, sessionDate])`.
   - Show the SQL in the PR body.
2. **What gets written each run:** one row per universe member (plus watch symbols, if they're already in the bar set).
   - **The features:**
     - the bar features (1a);
     - the STP state for that symbol (states only, the same fields `StpSignal` stores);
     - the sector features (1f, `tickerSectorFeatures`).
   - Regime stays on `Scan`, so it isn't duplicated per row.
   - Use data the harvester already computed this run. **No new network requests.**
   - Send it to the web side in the existing ingest payload, in batches if the payload limit needs it, and write it with `createMany` in chunks of about 500.
   - Measure the payload size and the DB time on the fixture, and report both in the PR.
3. **Outcomes come from later snapshots; no new fetches.** For a row at session D, the 1-day, 3-day and 7-day returns are the closes from the snapshots whose `sessionDate` is the 1st, 3rd and 7th trading session after D. SPY's close is taken the same way, either from the SPY row (add SPY to the snapshot) or from the regime bar. Holidays and missed runs leave the outcome null; never interpolate.
4. **Harness (P3-0b).**
   - Add a second dataset, `--dataset universe`, that builds `EvalRow`s from `UniverseSnapshot` with these outcomes.
   - The same split, folds, verdict rules and look-ahead assertion apply: the outcome's `sessionDate` must be later than the row's.
   - Report the two datasets separately, never pooled.
   - Add the universe dataset's candidate keys to the pre-registration *before* the first real run.
5. **Storage estimate:** about 1,500 rows × about 2 KB per weekday is roughly 3 MB a day, under 1 GB a year. That's fine on the NAS. Add the table to the health report: row count, plus feature null rates for the latest snapshot.
6. **Tests:**
   - outcome alignment across a weekend and a holiday;
   - a missed run leaves the outcome null;
   - the look-ahead refusal;
   - batched writes;
   - the health-report coverage line.

Log only: nothing reads the snapshot for a score, stage or label.

## S2: source resilience for Capitol Trades and StockTwits (Chris, 2026-11-24)

On the first NAS run, Capitol Trades returned 429 and the StockTwits TrendSpider mirror returned 502. Each source made one attempt and then logged 0 for the whole day.

Branch `plan/s2-source-resilience`.

1. **Retries:** wrap both fetches in the shared retry helper.
   - Rename `withYahooRetry` to `withRetry` and keep `withYahooRetry` as an alias, so the 1e call sites don't change.
   - Use labels `capitoltrades` and `stocktwits`.
   - On a 429, honour `Retry-After` when it's present, up to 60 s.
2. **Congress fallback:** when Capitol Trades still fails after retries, fetch House trades from Financial Datasets.
   - `FINANCIAL_DATASETS_API_KEY` is already in the NAS `.env`.
   - Its politician-trades data covers the House only, not the Senate.
   - Map each trade to the same `CONGRESS` signal shape, with `office: "house"`, and tag `source_detail: "financialdatasets"` in the metadata.
   - **First** save a real response from the NAS as a fixture, and confirm the endpoint, the auth header and the field names from it. Don't guess them.
   - Skip quietly when the key is missing.
3. **StockTwits:** no fallback source. Retry only.
4. **Logging:** the `[sources]` line marks a fallback, for example `congress=12 (fallback: financialdatasets)`.
5. **Tests:** fixture tests covering 429-then-200, 502-then-200, retries used up, the fallback path, a missing key, and the log line.

No migration, and no change to score, stage or label.

## P3-0d: sector features for the universe snapshot (Chris, 2026-11-24)

Chris approved storing each universe member's Yahoo sector and industry at the weekly build. That's one company-profile call per member, about 1,485 a week. It goes in two nullable `UniverseMember` columns, and the daily snapshot then adds the 1f sector features at no daily cost. Branch `plan/p3-0d-universe-sector`, stacked on P3-0c. It has a migration.

## S2 status
Parts 1, 3 and 5 (the retries) are merged in #36. The Financial Datasets House fallback (part 2) is **on hold (Chris, 2026-11-24)**: the account has no credits, and no real response has been saved yet.

## P3-0g: price-history backfill (Chris, 2026-11-24; ahead of P3-0e and P3-0f)

**Goal:** rebuild the price-only snapshot features for the past 2 years, so Phase 3 can test bar and STP features now. The rebuild has no look-ahead because each day uses only bars up to that day.

Branch `plan/p3-0g-price-backfill`.

1. **Script:** `scripts/backfill-snapshot.ts`, run by hand on the NAS (`--years 2`, `--symbols` optional).
   - Fetch 2 years plus 120 days of warm-up daily bars per current universe member and SPY, with the existing chart code, retry and pacing.
   - Cache the raw bars on disk under `scripts/output/backfill-bars/`, so a rerun doesn't refetch.
   - **No new endpoint:** write the rows straight through Prisma from the harvester container.
2. **For each trading day D:** compute the 1a bar features and the STP states using **only bars ≤ D**, by slicing the array. Never compute on the full series and shift.
   - Assert this in code: the newest bar used for day D is dated D.
   - Write the result as `UniverseSnapshot` rows, with `features.backfill = true` and `features.backfill_version = 1`.
   - Leave sector and regime out (they depend on live inputs), unless rebuilding them is purely price-based and just as safe.
3. **Linking rows to a scan:** `UniverseSnapshot.scanId` is required. Create one synthetic `Scan` row per backfill run (`source: "backfill"` or a similar marker on an existing field), and attach every backfill row to it.
   - If `Scan` has no field that can carry the marker without a migration, stop and ask before adding one.
   - Live scans must never be overwritten. On a `(scanId, symbol)` conflict, skip.
4. **Harness:** `--dataset backfill`.
   - Outcomes come from the backfill rows' own later sessions; SPY is the benchmark.
   - Same rules as the other datasets, reported separately, and never pooled with live data.
   - The report header states the survivorship bias in plain words: current members only, delisted names missing, so results are optimistic.
   - The pre-registration gets the backfill dataset's candidate keys and comparison count **before** the first run.
5. **Scale:** about 1,500 symbols × 500 days, roughly 750K rows and 1.5 GB at about 2 KB per row.
   - Measure on 20 symbols first and report the projected size and run time.
   - If the projection is over 3 GB, store only the candidate keys in `features`, not every key.
6. **Tests:** prove with a planted future bar that no future bar is used for day D; check the STP state on a sliced fixture against the live computation for the same day; and test resume after a partial run.

Log only. No score or label changes. No new dependencies.

## P3-0h: harness fix, low-cardinality features are categorical (reviewer, 2026-11-25)

**Bug found in the first backfill run:** `stp_well_bid` takes the values −1, 0 and +1. Quintile cuts on it collapse into 2 buckets. Its "q1" held 167,590 test rows, that is −1 and 0 together, against "q4/q5" (+1). So the KEEP compares "not well bid" with "well bid", not well-offered with well-bid. The same applies to every STP state key (`stp_htf_opens`, `stp_ma_state`, `stp_well_bid`, `stp_size_factor`) and to any integer key with few values (`consecutive_up_days`).

Branch `plan/p3-0h-categorical-lowcard`.

1. **Rule:** a numeric key with **≤ 7 distinct non-null values in the training rows** is treated as categorical. Each value is its own bucket, with the same 100-row minimum and the same held-out and fold rules. Above 7 distinct values, quintiles as before.
2. **Report:** label the buckets by value (`=-1`, `=0`, `=1`), not `q1`.
3. **Pre-registration:** add this as an amendment dated 2026-11-25, stating plainly that it was found **after** the first backfill run and is a bug fix, not a new hypothesis. The comparison counts don't change.
4. **Tests:**
   - a 3-valued feature produces 3 buckets;
   - an 8-valued feature uses quintiles;
   - a planted effect in the −1 category alone comes out KEEP for `=-1`.
5. Rerun the backfill dataset on the NAS after merge. Both runs stay in the log; the old row is kept.

**Not in this fix:** the backfill showed a U-shape in `return_20d`, `rsi14_max_20d` and `sma20_vs_sma50`, where both extremes beat the middle. That points to volatility or beta, not direction. Testing it would be a **new hypothesis** (for example, excess return vs a beta-adjusted benchmark, or |feature| buckets). It gets pre-registered separately and tested on the live universe dataset, not on the backfill that suggested it.

## P3-0i: STP trigger trade simulation (Chris, 2026-11-25)

**Why:** the backfill run tested STP *states* against plain 7-day returns, and all 4 came out DROP. STP is traded as a **trigger**, with a stop-order entry, a stop, targets and exits. This item tests that, as trades measured in R.

Branch `plan/p3-0i-stp-trade-sim`.

### 1. Pre-register first
Add a section to `docs/PHASE3-PREREG.md`, **merged before the first real run**, that fixes everything below: the rules, metrics, KEEP rule, cost assumption and comparison count.

### 1b. Trend criteria per pattern (Chris, 2026-11-25)
STP finds entries **after** a stock meets its trend criteria. Each pattern has its own criteria, and `computeStp` already applies them. **The triggers as computed are the primary population. No extra gate.**
- **Inside candle and U-turns (BUTN/BRUTN):** the trend is price against **both** the weekly and the monthly open (`trendDirection ≥ 1`, or `trendDirection[3]` for U-turns).
- **Mechanical I and II:** the trend comes from the moving averages (sma20 vs sma50, then the price or sma10 cross).
- **EGOP:** a catalyst trade (the earnings gap), with no trend gate.

**Descriptive only, no verdicts:** split the Mechanical and EGOP results by `stp_htf_opens` alignment (aligned, partial, against), to see whether the weekly/monthly opens add anything on top of each pattern's own criteria.

### 1c. Rolling opens as a second trend definition for inside and U-turn (Chris, 2026-11-25)
Besides the calendar weekly and monthly opens, test **rolling** opens for the two patterns that use them, inside candles and U-turns:
- **Stocks:** the rolling "week" open is the open of the bar **5 trading sessions** back, counting today as session 1, so bar t−4. The rolling "month" open is the open of the bar **20 sessions** back (t−19).
- **Crypto:** **7** and **30** daily bars (t−6 and t−29).
- `stp_htf_opens_rolling` uses the same formula as `stp_htf_opens` (±1 or ±0.5), with the rolling opens in place of the calendar ones. U-turns use the value at t−3, exactly as the calendar version does.

**Simulation.** Run the inside and U-turn triggers twice, once per trend definition, under the same trade rules and control.
- This adds pre-registered comparisons: rolling inside long and short, rolling U-turn long and short. Add them to the count.
- Also report the overlap between the two definitions: how many triggers both fire, and how many only one fires.

**Live logging, log only, no migration.**
- Add `stp_htf_opens_rolling`, `stp_trigger_rolling` and `stp_trigger_type_rolling` (inside and U-turn only) to the STP features stored in `UniverseSnapshot.features` and the ticker features JSON.
- Use 5/20 for stocks and 7/30 for crypto rows.
- The `StpSignal` table and the calendar-based trigger stay unchanged.
- **Tests:** 5/20 vs 7/30 window selection by asset class; a rolling open exactly at the window edge; U-turn at t−3.

### 1d. Changes from Chris, 2026-11-25 (these replace anything below that conflicts)
- **Target is 3R** for exit A as well. Exit A is now: stop, **3R target**, time exit at session 10. Exit B keeps 3R.
- **Gaps fill at the open, on both sides:**
  - **superseded by §1e:** a gap through the entry does NOT fill (stop-limit, day order);
  - a gap through the **target** exits at the **open** (the better price, which a resting limit order gets);
  - a gap through the stop exits at the open (already the rule).
- **Entry location vs the normal move: SUPERSEDED by §1f (swing structure).** The text below is kept for history only. A late entry in a move has less room to reach 3R before the move ends. Measure it for each trade.

  **Reviewer's working definition (Chris to correct):**
  - The normal weekly move `W` is the mean high−low range of the prior 10 completed calendar weeks.
  - The normal monthly move `M` is the same over the prior 6 completed calendar months.
  - **Long:**
    - `week_used = (fill − lowest low since the week's open) / W`
    - `month_used = (fill − lowest low since the month's open) / M`
  - **Short:** mirrored, using the highest high.
  - **Room to 3R:** `room_w = (W × (1 − week_used)) / (3R distance)`, so a value ≥ 1 means a normal week still has room for 3R.
  - **Pre-registered test (adds 2 comparisons per exit):** trades with `week_used < 0.5` **and** `month_used < 0.5` versus all trades, long and short. KEEP needs the same rule as the other groups, and also to beat all trades of that direction.
  - **Descriptive only:** expectancy and 3R-hit rate by bucket (`< 0.25`, `0.25–0.5`, `0.5–0.75`, `0.75–1`, `> 1`) for both measures, and by `room_w` (`< 1`, `≥ 1`).
  - No look-ahead: W, M and the lows/highs use completed bars up to the trigger day, plus the fill bar's price only.
- **Exit B:** confirmed, see §1e (no longer on hold).

### 1e. STP trade management, confirmed by Chris 2026-11-25 (replaces §1d's gap rules and exit-B hold; overrides anything below that conflicts)

**Orders**
- **Entries are stop-limit orders, good for the day (D+1 only).**
  - **Long:** fills at `entry` only if D+1 opens **at or below** the entry and trades up through it.
  - **If D+1 opens above the entry, there's no fill.** The setup is cancelled and counted as `gap_skip`. Mirrored for shorts.
  - The same rule applies to the add order.
- **Exits are market orders.** A stop touched intraday fills at the stop. A gap through the stop fills at the **open**.

**Exit B: STP management. This is now the PRIMARY exit and the one that gets KEEP verdicts.**
1. **Start:** 1 unit at `entry`. Stop = trigger-bar `low − fudge` (shorts: `high + fudge`). `R = entry − stop`.
2. **Adds (Chris, 2026-11-25, replaces the single 2 ATR add): pyramid every 2R.**
   - Add levels: `entry + 2R`, `entry + 4R`, `entry + 6R`, and so on. Shorts mirrored.
   - Each add buys **50% of the current position size**: 1 → 1.5 → 2.25 → 3.375 units, and so on.
   - Each add is a stop-limit order with the same no-gap-fill rule. If a bar opens above an add level, that add is skipped, and the next level stays live.
   - If the stop and an add level are both touched on one bar, the stop wins and that add doesn't happen.
   - There's no limit on the number of adds. Report the add count per trade, and the maximum.
3. **After every add,** the stop for the **whole** position moves to its breakeven: the size-weighted average cost of all units held, plus nothing for costs.
   - It moves only if that's tighter than the current stop.
   - From then on, the stop is the **greater** of the current breakeven and any trailing stop, for longs. The stop never loosens.
4. **Before 3R is reached** (a high ≥ `entry + 3R`), the stop is the initial stop, or BE once the add has filled. No trailing, and no exit at the target.
5. **Once 3R has been touched,** trail on each completed bar and apply the new stop from the next bar. The stop only tightens, and never goes below BE (or the initial stop if there was no add):
   - **Mechanical trades (mech1, mech2): mX only, as documented in docs/STP-SIGNALS.md.** When the close crosses below sma20, or sma10 crosses below sma20, stop = that bar's `low − fudge`. No bar stop.
   - **All other trades: pmX, with the bar stop in its place when price is extended.**
     - If `close − sma10 > 1 × ATR14` (the 10-day SMA is more than 1 ATR away), stop = that bar's `low − fudge` (the bar stop).
     - Otherwise, pmX: when the trend direction on the prior bar is ≥ 1 and the close crosses below sma10, stop = that bar's `low − fudge`.
   - Shorts mirror all of the above.
6. **No target exit.** A safety time cap of **60 sessions** exits at that close. Report how many trades hit it.
7. **P&L in R:** total P&L over all units divided by the initial 1-unit risk R. Costs are 0.10% of notional per leg (the entry, every add and the exit), converted into R. Also report the R of the initial unit alone, so the pyramid's effect can be seen separately.
8. **Same-bar order:** when a bar touches both the stop and a level, the stop comes first (conservative).

**Exit A: secondary reference, no verdicts.** A fixed 3R target as a limit order (a gap through it fills at the open), the stop, and a 10-session time exit. Same entry and gap rules, no add.

**Metrics** for exit B, in addition to step 4:
- the add rate and the add-count distribution;
- the share of trades that reach 3R;
- the share that exit at BE;
- average R for trades that reached 3R and for those that didn't;
- average holding sessions;
- the 60-session cap count;
- `gap_skip` and add-gap-skip counts.

The control uses the same management.

**Tests**, in addition to step 7:
- the stop-limit gap skip for the entry and the add;
- adds at 2R and 4R, each 50% of the current size, with the stop moving to the new size-weighted breakeven after each;
- a gapped-over add is skipped and the next level stays live;
- the stop and the add on the same bar;
- no trailing before 3R;
- the bar stop when sma10 is more than 1 ATR away;
- mX for a mech trade and pmX for an inside trade;
- the stop never drops below BE;
- the 60-session cap;
- R across a pyramided position, and initial-unit R.

**No add on the entry day** (Chris, 2026-11-24). Add orders go live from the session after the fill. If the fill bar already reached an add level, that level is checked from the next session under the gap rule above: a next-day open through it is a skipped add, and the next level stays live. Test: a fill bar that trades through +2R adds nothing that day.

### 1f. Entry location by swing structure (Chris, 2026-11-25). Replaces the weekly/monthly `week_used` / `month_used` test in §1d.
Chris's selection rule: how far into a stock's *typical move* the entry sits. A late entry in a rally has less room to reach 3R before the rally ends. Measure it from each stock's own swing history.

1. **Swings, by an ATR zigzag:**
   - A swing high is confirmed once price falls `k × ATR14` from it, and a swing low once price rises `k × ATR14` from it.
   - ATR14 is Wilder's, on the bar where the leg starts.
   - **Run all three thresholds:** k = **1.5, 2 and 3**.
   - Use confirmed swings only. On the trigger day, the current leg's start is the last confirmed swing, so there's no look-ahead.
2. **Profile per stock**, from confirmed legs in the 250 sessions up to the trigger day (fewer than 4 legs of a kind means null):
   - **Up-legs (rallies) and down-legs (pullbacks):** median and 75th-percentile size, in ATR units and in %; median duration in bars.
3. **Entry scores for a long** (shorts mirrored: down-legs as the move, up-legs as the pullback):
   - `rally_used = (fill − last swing low) / median rally size`
   - `rally_age = bars since the last swing low / median rally bars`
   - `room_3r = (median rally size − (fill − last swing low)) / (3 × R)`: ≥ 1 means a typical rally still has room for 3R
   - `pullback_ratio`: the size of the most recent confirmed pullback before the leg, divided by the median pullback
4. **Pre-registered test,** replacing §1d's 2 comparisons: trades with `rally_used < 0.5` **and** `room_3r ≥ 1`, versus all trades of that direction.
   - One test per k (1.5, 2, 3) × direction (long, short): **6 comparisons per exit**.
   - Same KEEP rule, plus it must beat all trades of that direction.
5. **Descriptive,** for each k:
   - expectancy and 3R-hit rate by `rally_used` bucket (`< 0.25`, `0.25–0.5`, `0.5–0.75`, `0.75–1`, `> 1`);
   - the same by `room_3r` (`< 1`, `≥ 1`);
   - the same by `rally_age` (`< 0.5`, `0.5–1`, `> 1`);
   - the same by `pullback_ratio` (`< 0.5`, `0.5–1`, `> 1`).
   - Also the per-stock profile distribution across the universe: median rally and pullback in ATR, and bars.
6. **Code:** a pure module `src/lib/harvester/universe/swings.ts`.
   - `zigzag(bars, k)` returns confirmed pivots.
   - `swingProfile(bars, t, k)` and `entryLocation(bars, t, fill, R, dir, k)`.
   - Reused later for live logging in P3-0i2.
7. **Tests:**
   - zigzag pivots on synthetic bars at each k;
   - no pivot confirmed before the reversal bar (look-ahead);
   - profile medians and percentiles;
   - null with fewer than 4 legs;
   - `rally_used`, `room_3r`, `rally_age` and `pullback_ratio` on a worked example;
   - shorts mirrored.

**P3-0i2** (live logging) also logs `swing_k{1.5,2,3}_{rally_used,rally_age,room_3r_at_entry,pullback_ratio}`, plus the profile medians, into the features JSON. `room_3r` uses the STP trigger's entry and stop when there is one; otherwise null.

### 1g. The Stock Market Power Pyramid: position size by layer agreement (Chris, 2026-11-25)
STP stacks order flow in four layers, top to bottom:
1. the 3 major indices;
2. the 11 sectors;
3. the industry groups;
4. the stock itself.

The stock's trigger is the setup. The layers above it set the **size**:
- everything agrees: **full size (1.0)**;
- one layer disagrees: **half (0.5)**;
- both the market and the sector disagree: **half again (0.25)**.

**Layer state = opens AND trend** (Chris, 2026-11-24: the layers are about trend too, not just the opens). Both are computed on that layer's ETF on the trigger day, using completed bars only:
- **Opens:** `stp_htf_opens` (close vs the weekly and monthly opens).
- **Trend:** the MA trend STP's mechanicals use. Up = close > sma50 and sma20 > sma50. Down = the mirror. Anything else is neutral.
- **Agrees** (for a long): opens = +1 and trend up. **Disagrees:** opens = −1 and trend down. **Anything else is mixed**, and mixed is not a disagreement.
- Descriptive variants, same reports: opens-only and trend-only layer states.
- **Market:** SPY, QQQ and DIA, each scored separately. The market layer agrees if the majority (2 of 3) is on the trade's side.
- **Sector:** the stock's SPDR sector ETF (from `UniverseMember.sector`, through the P3-0d/1f map).
- **Industry:** the stock's industry ETF (the 1f map). Null when the industry is unmapped.

Shorts are mirrored.

**Reviewer's assumptions:**
- The size rule uses the **market and sector** layers: 0 disagreeing gives 1.0, 1 gives 0.5, 2 gives 0.25.
- The industry layer is reported alongside. A variant also counts industry, with the size halved for each disagreeing layer.
- Mixed counts as not disagreeing.
- Chris can correct any of these before the run.

**Simulation:**
- Fetch the ETF bars for the backfill: SPY (already there), QQQ, DIA, the 11 sector SPDRs, and the mapped industry ETFs. Cache them next to the stock bars, sliced to day D like everything else.
- Sector and industry use today's mapping (survivorship caveat).
- Each trade gets `size_mult` (1, 0.5 or 0.25) and `pyramid_layers` (market, sector and industry, each agree, mixed or disagree).
- Report **both** of these: unweighted R, the per-trade edge; and **size-weighted R** (R × size_mult), the portfolio effect of the sizing rule.
- **Pre-registered, +2 comparisons per exit:** "all agree" trades (market and sector both agree) vs all trades, long and short. Same KEEP rule.
- **Descriptive only:** expectancy and 3R-hit rate by size_mult (1, 0.5, 0.25), by each layer's state, and for the industry-included variant. Also total size-weighted R and max drawdown, with the sizing rule vs flat size.

**Live logging (P3-0i2):**
- `pyramid_market` with SPY, QQQ and DIA htf, plus the vote; `pyramid_sector` with the ETF and its htf; `pyramid_industry` with the ETF and its htf.
- `pyramid_size_long` and `pyramid_size_short`.
- Log only.

**Tests:**
- the 2-of-3 index majority;
- opens agree but trend down is mixed, not agree;
- mixed is not a disagreement;
- size 1, 0.5 and 0.25 cases;
- shorts mirrored;
- a null industry;
- ETF bars sliced to D (look-ahead).

### 1h. Fixed dollar risk per position (Chris, 2026-11-24)
Every position risks the same dollars. **Base risk = $100 × size_mult** (so $100, $50 or $25 after §1g).
- **Initial shares** = floor(base risk / (entry − stop)), shorts mirrored. **0 shares means no trade**: log it as `size_skip` and count it per pattern.
- **Each add** = floor(50% of current shares). 0 means no add. The add fills at its stop-limit level under §1e's gap rule.
- **Dollar P&L** = shares × price move per unit, summed over units, minus 0.10% per leg on the traded value.
- **R** stays defined as dollar P&L ÷ the initial base risk. With fixed risk, unweighted R is the per-trade view and dollar P&L (which already includes size_mult) replaces the separate "size-weighted R" in §1g.
- **Report:** total dollar P&L, max drawdown in dollars, trades per day, and the largest number of open positions and total open risk on any day (no cap is applied; this sizes the account the method needs).
- **Tests:** floor rounding, a wide stop giving 0 shares (`size_skip`), an add rounding to 0, a short.

### 1i. Chris's Finviz screens as candidate filters (Chris, 2026-11-24)
Definitions are in `docs/FINVIZ-SCREENS.md` (F01 to F28). All of them are computed from our own bars on day D. Nothing is pulled from Finviz.
- **New module `src/lib/harvester/universe/finviz-screens.ts`:** `screensOn(bars, D) → { base: bool, F03: bool, ... }`, using bars ≤ D only.
  - F01 and F02 need earnings dates (P3-0i3), so they're null until that lands.
  - F07 and F16–F19 need short float, which has no history, so they're null on the backfill and logged live only.
- **Simulation:** each trade gets `finviz_base` and `finviz_screens` (the list of IDs passing on D).
- **Pre-registered:** the base filter vs all trades, long and short: +2 per exit. Base = avg vol > 2M and ATR > $1.50.
- **Per-screen, pre-registered** (directions set 2026-11-24 in FINVIZ-SCREENS.md): screen ∩ trades vs all trades of that direction.
  - On the backfill: 20 one-direction OHLCV screens, plus F28 long and short. That's **+22 per exit**, so **51 per exit** in total. At a nominal 5%, about 2–3 KEEPs could come from chance before the fold rule.
  - F01 and F02 add 4 (long and short) once P3-0i3 lands. They're pre-registered now.
  - Short-float screens (F07, F16–F19) are live only, with no backfill verdict. Screens with fewer than 30 trades per fold are reported, never judged.
- **Caveat:** ATR > $1.50 is in dollars, so it favours high-priced stocks. Report the base filter's median price vs all trades.
- **Live (P3-0i2):** log `finviz_base` and `finviz_screens` per ticker per harvest, including the short-float and earnings screens.
- **Tests:** each filter on a hand-built series at its edge (≥2% vs 1.99%, a new 20-day high on exactly the 20th bar); the cross-below-sma20 case; a null short float gives null, not false; and look-ahead (a planted D+1 bar changes nothing).

### 1j. Sizing and adds as in Chris's Pine script (Chris, 2026-11-24). Supersedes conflicting lines in §1e, §1g and §1h
**Adds (replaces "every 2R" in §1e):**
- Add levels are at fill ± n × 2 × ATR14, for n = 1, 2, 3, ..., where ATR14 is taken at the trigger bar D (the Pine `addShares = highPlusFF + atrFactor × ATR`, with `atrFactor = 2` at 3R).
- Each add is 50% of the current shares, rounded down.
- The breakeven after an add is the size-weighted average cost (the Pine `moveSL = (2·entry + add)/3` for the first add).
- No add on the entry day (§1e). The gap rule is unchanged.

**Profit target:**
- 3R is the primary: the trail starts once 3R is touched (§1e).
- **Descriptive variant, the "choppy" rule:** the trail starts at 2R and adds every 1 × ATR (Pine `atrFactor = 1` when RR = 2). It's run on all trades and reported split by the market layer (agree vs mixed or disagree), because Chris sets RR by hand and there's no objective "choppy" flag yet.

**Size:**
- Size = **stock factor × pyramid factor, floored at 0.25.**
- **Stock factor,** from the Pine `shareSizeFactor` with its absolute-value bug fixed (Chris: "the MAs should knock it down to half"). Full size (1) for a long needs both:
  - `stp_htf_opens = +1`;
  - MAs stacked in the trade's direction: close > sma20, close > sma50 and sma20 > sma50.
  
  Otherwise it's 0.5. Shorts are mirrored. Opens of −1 or MAs stacked against the trade are 0.5, not 1.
- **Pyramid factor:** §1g (1, 0.5 or 0.25 from the market and sector layers).
- Example: a stock at 0.5 with a pyramid at 0.25 gives 0.125, floored to **0.25**. Chris never enters at less than 1/4 size.

**Risk:**
- **Base risk = $200 × size** (it was $100 in §1h).
- Shares = floor(base risk / (entry − stop)). **No max-trade-size cap** in this test.

**Reports and pre-registration:**
- The §1g "all agree" comparisons stay as they are.
- Descriptive additions: expectancy by stock factor (1, 0.5), by combined size (1, 0.5, 0.25), and the floor-hit count. Also the share of trades where the old `abs()` rule would have given full size but the fixed rule gives half.
- The live `stp_size_factor` keeps the Pine `abs()` formula for parity. P3-0i2 adds `stp_size_factor_long` and `stp_size_factor_short` (fixed rule) and `size_combined_long` and `size_combined_short`.

**Tests:**
- adds at 2 × ATR(D), not 2R;
- the second add at 4 × ATR;
- opens +1 with bearish-stacked MAs on a long gives 0.5;
- 0.5 × 0.25 floors to 0.25;
- shares at $200;
- the choppy variant adds at 1 × ATR and trails from 2R.

### 2. Trades
Simulate from the backfill bars: the on-disk cache `scripts/output/backfill-bars/`, or the DB backfill rows if the cache is gone. Same survivorship caveat as the backfill.

- **Trigger:** run `computeStp` on the bars up to and including day D (the same slicing as P3-0g). Every `stp_trigger ≠ 0` is one setup, using the trigger's own `entry` and `stop`. Record its `triggerType` and `firedRules`.
- **Entry:** a stop order valid for **1 session** (D+1).
  - **Long:** fills if the D+1 high ≥ entry, at `max(entry, open)`, so a gap through the entry fills at the open (the worse price).
  - **Short:** mirrored.
  - If it isn't filled on D+1, the setup is cancelled. Count cancellations.
- **Risk:** `R = |fill − stop|`. Skip a setup if the gap leaves R ≤ 0 or the open is past the stop. Count those.
- **Exit A (primary): fixed.**
  - Stop at the stop level, target at 2R, and a time exit at the close of session 10 after the fill.
  - **Same-bar ambiguity:** if one bar touches both the stop and the target, take the stop (conservative). That includes the fill bar.
  - **Gaps:** a gap through the stop exits at the open.
- **Exit B (secondary): the STP exits from docs/STP-SIGNALS.md.**
  - The mechanical exit, profit-maximizer trailing and the bar stop, as specified there.
  - Initial stop as in exit A, a 3R target, and a 20-session time exit.
  - Same conservative rules for ambiguity and gaps.
- **Costs:** charge 0.10% of price round trip, converted into R for each trade (`0.001 × fill / R`). Report both gross and **net**. Net is primary.
- **One position per ticker at a time:** a new trigger while a trade is open on the same ticker is skipped. Count those.

### 3. Control: does the trigger beat the mechanics alone?
For each filled trade, build a **matched control**: the same ticker, a random non-trigger session within ±20 sessions, and the same direction. Its entry is `high + fudge` (or `low − fudge` for shorts) and its stop is the mirror level, from that control bar. Then run the same fill, exit and cost rules.

Use a fixed RNG seed and write it into the pre-registration. The trigger's edge is **trigger net expectancy minus control net expectancy**.

### 4. Metrics, per group
- trades, fill rate, win rate;
- average R and median R (net);
- expectancy and profit factor;
- average holding sessions;
- max drawdown in R, on equal-R sequential trades;
- the matched-control expectancy, and the difference.

Groups:
- all trades;
- by direction (long, short);
- by `triggerType` (inside, butn, brutn, mech1, mech2, egop);
- by direction × type;
- by market regime on the trigger day: SPY above or below its SMA20, from the backfill SPY rows;
- by calendar quarter, for stability.

### 5. Split and verdict
The same time split and folds as the harness: the newest 30% of trigger dates held out, plus 3 walk-forward folds.

**KEEP for a group**, only when all three hold:
- net expectancy > 0 **and** above its matched control in the held-out split;
- the same is true in at least 2 of 3 folds;
- there are ≥ 100 held-out trades.

Fewer than 100 trades is INSUFFICIENT.

The KEEP rule applies only to the primary groups:
- all trades;
- long;
- short;
- each `triggerType` × direction.

That's about 14 comparisons, and the pre-registration states the exact count. The regime and quarter groups are descriptive only.

### 6. Output
`scripts/simulate-stp.ts --dataset backfill [--exit A|B]` writes:
- a report to `scripts/output/`;
- one experiment-log row per exit;
- a trades CSV: ticker, dates, direction, type, fill, stop, exit, R gross and net, exit reason, control R.

It's read-only on the DB. Use the same NAS command pattern as validate-features (volume mounts, `GIT_COMMIT`, heap flag).

### 7. Tests (fixtures only)
- The fill rules: no fill, normal fill, a gap through the entry, a gap past the stop.
- Ambiguous stop-and-target on the same bar, including the fill bar.
- The time exit, and each STP exit rule (B) on synthetic bars.
- Cost conversion into R.
- One position per ticker.
- The control is deterministic with the seed.
- **No look-ahead:** a planted future bar can't change whether a trigger fires, and the entry decision uses only D+1's own bar.
- The KEEP and INSUFFICIENT verdicts.

Log only. No score, stage, label or rule changes. A KEEP leads to a Phase 4 paper-trading proposal, not a live rule.

## P3-0i4: max 3 adds, sector profiles, rerun (reviewer, from the first P3-0i run, 2026-11-25)
**1. Max 3 adds** (Chris, 2026-11-25). This amends §1e and §1j.
- Exits B and C stop adding after the 3rd add, so the largest position is 1 × 1.5³ = 3.375 units. The stop still moves to the size-weighted breakeven after each add.
- Why: in the first run, ASST (rolling, 2025-04-29) added 40 times, reached 130 × 1.5⁴⁰ shares, and lost $11.0B on a gap through its breakeven. ABVX added 12 times for −$36k (≈ −180R).
- Report "add cap reached" counts per group.
- Test: a 6-level run fills 3 adds and no 4th.
- The pre-registration is unchanged (49). Add one line to PHASE3-PREREG.md, before the rerun, saying the cap was set after the first run's blow-up, not tuned on results.

**2. Sector and industry profiles are empty.** The universe from 2026-11-24 has 0 of 1,485 stocks with a sector, even though `quoteSummary('AAPL', {modules:['assetProfile']})` works on the NAS.
- `fetchSectorIndustry` swallows every error (`catch { /* non-fatal */ }`), so the cause is invisible.
- **Fix:**
  - Count failures and log the first 3 error messages plus `[universe] profiles: n/m fetched`.
  - Add a pause between batches and respect `withYahooRetry` backoff on 429s.
  - Warn when fewer than 80% are fetched.
- **One-off script, `scripts/backfill-profiles.ts`:** fills `sector`/`industry` on the latest universe's members where null. It updates existing rows only; no schema change. Show the run's summary line in the PR.
- **Tests:** a stub that throws for some symbols gives correct counts and logged messages; a 429 is retried; the script only updates null rows.

**3. Simulation outlier visibility.**
- The report lists the 5 largest dollar losses and gains per exit (symbol, date, adds, shares, dollar P&L, R).
- Any trade beyond ±50R gets a WARNING line.

**4. Rerun.** After 1–3 are merged, Chris runs `backfill-profiles.ts`, then `simulate-stp.ts`.

## P3-0j: stock selection funnel, daily top 3–5, pullback entry, event and earnings rules (Chris, 2026-11-25)
**Why.** P3-0i showed that taking every STP trigger loses money. On held-out data, all trades made −0.25R against −0.07R for random-day entries with the same management. Long random-day entries under STP management made +0.04R, and +0.14R when market and sector agree. Chris: "The real trick with the STP stuff is stock selection… if it's a bad idea to begin with, there is nothing we can do to dress it up."

This item models the method as Chris trades it:

```
universe ──► 1. selection gates ──► 2. STP trigger ──► 3. R/R ranking ──► top 5 per day ──► 4. entry ──► 5. size ──► 6. exits
```

**1. Selection gates.** A stock-day is a candidate only if every gate passes. Each gate is computed on D with completed bars only.
- **Finviz base:** avg vol > 2M and ATR > $1.50 (§1i).
- **Direction allowed by the market.** Longs are always allowed. Shorts are allowed in any market, but sized down by step 5. Chris: "why would we take shorts in a roaring bull market unless the R/R is unbelievable". A counter-trend short (market layer agrees with long) also needs R/R ≥ 4 at step 3; the normal gate is 3.
- **No own earnings within 5 sessions** after D. EDGAR dates (P3-0i3) on the backfill; Yahoo's calendar live.
- **Macro events don't block entries** (Chris, 2026-11-25). They change size and stops instead; see steps 5 and 6. The calendar is checked in at `src/lib/harvester/macro-calendar.json`. Each event has its date, release time (ET) and a source URL (federalreserve.gov, bls.gov, bea.gov, census.gov), and is tagged:
  - **out-of-hours** (can gap against us at the open): CPI, PPI, the jobs report (NFP), PCE, the GDP advance estimate and retail sales, all at 08:30 ET. Weekly jobless claims are excluded; they come every Thursday and would halve every trade.
  - **in-hours:** FOMC statement days (14:00 ET) and any release between 09:30 and 16:00 ET.
  
  The health report warns when the calendar has less than 60 days left.
- **Live only, no history:** social sentiment and insider buys are logged per candidate and not gated in the backfill. They become candidates for the next pre-registration once there are ≥ 6 months of live data.

**2. STP trigger:** the calendar `computeStp` triggers, as in P3-0i.

**3. Risk/reward from nearby support and resistance.**
- For a long, the levels above the entry are:
  - zigzag swing highs (k = 2) from the last 250 sessions;
  - sma20, sma50 and sma200;
  - the weekly and monthly opens;
  - the 20- and 60-session highs.
- **Room** = the nearest level above entry minus entry. **R/R** = room ÷ (entry − stop). Shorts are mirrored.
- Levels within 0.25 ATR of the entry are ignored, because a level that close is one the breakout is already through.
- No level within 10 ATR gives R/R = room to 10 ATR, flagged `open_air`.
- Gate: R/R ≥ 3, or ≥ 4 for a counter-trend short.
- **Rank** each day's candidates by R/R, ties broken by §1f `rally_used` (lower first). Take the **top 5**.
- Variants: top 3, and all candidates passing the gates. Each variant is descriptive.

**4. Entry**, two arms on the same top-5 list:
- **(a) Stop entry:** P3-0i as is.
- **(b) Pullback entry:** a limit order at the trigger bar's **midpoint**, good for day D+1 only. Same stop (low − fudge), so the risk is smaller and the shares larger at the same dollar risk. A bar that gaps below the stop at D+1's open isn't filled. A bar that trades through both the limit and the stop on D+1 is filled and stopped the same day, at −1R plus costs; that's conservative.
- Descriptive variant: a limit at the trigger bar's low + fudge.

**5. Size:** §1j, stock factor × pyramid, **× 0.5 when an out-of-hours event falls within the 5 sessions after D**, floored at 0.25, at $200. The report shows the share of trades halved and their results. This already matches Chris's counter-trend rule:
- a short in a strong uptrend, with the market disagreeing and the sector disagreeing, gets 0.25;
- if the sector or the MAs agree with the short, it gets 0.5.

The report shows the size distribution of counter-trend shorts.

**6. Exits:** §1e and §1j management (adds every 2 × ATR, max 3, breakeven, trail after 3R), **plus the in-hours event rule and the earnings rule.**
- **Event stop rule** (Chris, 2026-11-25). It applies to open positions before **any** macro event, in-hours or out-of-hours.
  - Out-of-hours (08:30 ET) releases: set at the close of the session **before** the release, so it's live at the release day's open.
  - In-hours releases (FOMC 14:00 ET and other market-hours releases): set at the close of the session before, so it's live all of event day.
  
  Open profit is measured at that close (close − fill for a long, mirrored for a short):
  - profit ≥ **2R** → the stop becomes the **bar stop** (prior bar low − fudge);
  - **1 ATR** ≤ profit < 2R → the stop moves to **breakeven** (the size-weighted average cost);
  - profit < 1 ATR → **leave the stop as is**.
  
  The stop only ever tightens: if the trail or the add-breakeven is already tighter, keep it. Count trades by tier (`event_bar`, `event_be`, `event_hold`) and how each exited.
- **Never hold through earnings.** From 2 sessions before the stock's next earnings session E, the stop becomes the bar stop (prior bar low − fudge) if that's tighter.
- At the close of E−1, any open position is sold at market (`exit_reason = earnings`).
- On the backfill, E comes from EDGAR, which is a mild look-ahead: dates are usually announced 2–4 weeks ahead. The report counts trades whose E was less than 10 sessions after entry.

**Evaluation.**
- Backfill exit B management, the newest 30% held out, plus 3 walk-forward folds, with the existing KEEP rule. Each comparison uses its own matched random-day control.
- Account view: peak open positions and open risk under "top 5 new per day". No position cap is applied; the peak is reported.
- **Pre-registered, 4 per entry arm, 8 in all:**
  1. funnel top-5 vs all trades, long;
  2. the same, short;
  3. funnel top-5 vs its matched random-day control, long;
  4. the same, short.
  
  Plus **2 arm comparisons**: pullback vs stop entry on the funnel top-5, long and short. **10 in all.**
- **Honesty note for PREREG:** the funnel rules are Chris's existing method, stated before these results. The pullback entry was proposed **after** seeing P3-0i's control gap, so its backfill verdict is provisional. A KEEP on it only counts once it's confirmed on ≥ 6 months of live universe data.

**Live logging (log-only):**
- `funnel_pass` and its gate reasons (`gate_finviz`, `gate_earnings5`, `gate_rr`), `event_half` (an out-of-hours event within 5 sessions), `event_today_inhours`, plus `rr`, `rr_level` (which level), `open_air`, `funnel_rank`, and `countertrend`;
- `next_event` and `next_event_days`, and `days_to_earnings` (Yahoo);
- `sentiment_*` and `insider_*`, copied from the existing Phase 2 sources onto candidate rows.

**Tests:**
- each gate at its edge (earnings exactly 5 sessions out vs 6);
- an out-of-hours event 5 vs 6 sessions out halves the size or doesn't, and 0.5 × 0.25 still floors at 0.25;
- the event stop rule at each tier edge (profit just under and at 2R, just under and at 1 ATR), set on the session before for both in-hours and out-of-hours events, and it never loosens an already tighter stop;
- R/R: the nearest level, the 0.25 ATR ignore rule, `open_air`, and a short mirrored;
- the ranking tie-break, and top-5 truncation;
- pullback: filled at the midpoint; no fill; gap below the stop; limit and stop on the same bar give −1R;
- the earnings rule: the bar stop from E−2 and the forced exit at the close of E−1;
- the counter-trend short gate at 4R and its size;
- calendar look-ahead: an event dated after D+5 doesn't halve D;
- the calendar-expiry warning.

No migration; the macro calendar is a JSON file. No dependency.


## P3-0j3: fixes from the first funnel run (reviewer, 2026-11-25)
The first `simulate-funnel` run (2026-11-25) turned up one bug, one control problem and two gaps in the reports. Pre-registration is unchanged at 10 comparisons; each change below goes into PHASE3-PREREG.md with its date, **after** the first run.

**1. Pullback sizing bug (confidence 9/10).**
- In `limitEntryOnNextBar`, when D+1 opens below the limit the fill is the open and `risk: fill − stop`. An open a cent above the stop gives risk ≈ $0.01, so shares ≈ $200 / 0.01. That's how `all / pullback` reached −$211.7M and −27.9R per trade.
- A real limit order's share count is fixed when the order is placed.
- **Fix:**
  - shares = floor(base risk / (limit − stop));
  - the R unit is (limit − stop);
  - a fill at a better open keeps the same shares, with real risk (fill − stop) × shares, never more than planned;
  - the add levels, the 3R trail trigger and the event tiers use the planned R unit from the actual fill.
  - Same for `pullback_low` and for the pullback controls.
- **Tests:**
  - an open 1 cent above the stop: the share count comes from the limit risk, and a gap through the stop the next day loses ≤ 1R plus costs;
  - an open at the limit is unchanged.
- **Every pullback verdict from the first run is void.**

**2. Matched controls taken before the trigger are biased.**
- The control split shows inside-bar controls at **+0.38R before the trigger (n = 569) vs −1.08R after (n = 570)**, and mech2 at +0.30 vs −0.25.
- A control day before the trigger is chosen knowing a trigger comes later. The trend criteria require price above the opens, so pre-trigger days sit inside the run-up that produced them. This is the same look-ahead as EGOP (P3-0j2), in milder form.
- **Fix:** for **all** patterns, draw controls only from sessions after the trigger (c > i, within 20 sessions).
  - Verdicts use the after-only control.
  - Reports also show the ±20 control, descriptive, so the change is visible.
- **Honesty note for PREREG:** this was changed after the first P3-0i and P3-0j results, as a validity fix. Any KEEP that appears only under the after-only control is **provisional** and needs live confirmation.
- Applies to `matchedControl` (P3-0i) and `funnelControl` (P3-0j).

**3. Event stop rule counterfactual.**
- The tier groups (`event_bar` +3.05R, `event_be` +1.03R) are selected on open profit, so they can't show whether the rule helps.
- **Fix:** rerun every top-5 trade with the event rule off, and report per tier: R with the rule, R without, and the difference. Descriptive.

**4. R/R ranking diagnostics.**
- 476 of the 567 top-5/stop trades are `open_air`, so the ranking mostly rewards a tight stop on a stock with no level within 10 ATR.
- **Fix (descriptive only; the ranking rule itself is unchanged, since changing it now would be fitting):**
  - top-5 results by `open_air` and by R/R quintile;
  - the median stop distance in ATR, top-5 vs all;
  - a variant ranking with `open_air` excluded.

**Rerun:** `simulate-funnel.ts`, then `simulate-stp.ts --dataset backfill`.

## P3-0k: aligned-trend setups, the primary track (Chris, 2026-11-25)
Chris: "We really need to focus on finding good stocks near an optimal entry with at least 3:1 risk reward." **EGOP isn't a primary entry**, and it's descriptive from here on.

**Alignment, one definition for every layer** (stock, its industry ETF, its sector SPDR, and the market by a 2-of-3 vote of SPY, QQQ and DIA), on completed bars ≤ D:
- **Opens green** for a long: close > the **monthly** open, the **weekly** open, the **rolling 20-session** open and the **rolling 5-session** open. Shorts mirrored. Crypto rows use 30 / 7.
- **MAs stacked and sloped** for a long:
  - close > sma10 > sma20 > sma50 > sma200;
  - each of the four MAs rising: today's value above its value 5 sessions ago.
  
  Shorts mirrored.
- A layer is **aligned** when both hold, **against** when both hold the other way, and **mixed** otherwise.

**Candidate (stock-day):**
- the Finviz base (avg vol > 2M, ATR > $1.50);
- the stock is aligned in the trade's direction;
- no earnings within 5 sessions.

**Entry:**
- An STP trigger in that direction, either calendar or rolling (inside, U-turn, mech1 or mech2).
- **R/R ≥ 3** to the nearest level (§P3-0j step 3).
- **Optimal entry:** the stop is at most 0.5 ATR beyond the nearest support below the entry. Support means sma10, sma20 or sma50, a confirmed k = 2 swing low, or the weekly or monthly open. Shorts mirrored. That is, the trade is entered off support, not in the middle of a move.

**Size:** full (1.0) when the industry, the sector and the market are all aligned with the stock. Each mixed or against layer halves it, with a floor of 0.25. Out-of-hours events × 0.5 and the event stop rule as in §P3-0j. $200 base risk.

**Management:** exit B (adds every 2 × ATR, max 3, breakeven, trail after 3R) plus the event and earnings rules.

**Pre-registered, 4 comparisons, after P3-0j3 merges:**
1. aligned candidates with an optimal entry vs all STP trades, long;
2. the same, short;
3. aligned candidates with an optimal entry vs their matched **after-trigger** control, long;
4. the same, short.

Same KEEP rule.

**Descriptive:**
- results by size (1, 0.5, 0.25);
- without the optimal-entry gate;
- opens-only and MAs-only alignment;
- stop entry vs pullback (after the P3-0j3 sizing fix);
- counts per layer state.

**Expect a small sample.** All 8 conditions on 4 layers at once is strict, so the report prints the funnel counts at each gate. An INSUFFICIENT result means wait for more data, not a rule change.

**Live keys (log-only):** `align_stock`, `align_industry`, `align_sector`, `align_market` (aligned, mixed or against, per direction), `optimal_entry`, `p3k_candidate`, `p3k_size_long`, `p3k_size_short`.

**Tests:**
- each of the 4 opens and 4 MAs at its edge;
- a slope that's flat over exactly 5 sessions isn't rising;
- the 2-of-3 market vote;
- the optimal-entry edge at 0.5 ATR;
- the size halving per mixed layer, with the floor;
- crypto at 7 / 30;
- look-ahead.

## P3-0k4: moves, not legs. Replaces the P3-0k3 room gate (Chris, 2026-11-26)

**Why:** the k = 2 ATR zigzag pivots at every pause, so its median (about 3.6 ATR) is one push, not a move. 3R from an STP entry (about 3.6–4.5 ATR) is larger than one push, which is why the P3-0k3 room gate passed 3 longs and 1 short. Chris: "the rallies will have a push and a pause several times through a 'move'. Ideally we are finding a pause in the move once it's started and optimal entry is during a pullback (BUTN, mechanical) or a contraction in volatility (inside day)." **Set after the second P3-0k3 run (#100), so everything here is provisional.**

**Move detector** (per stock, long; shorts mirrored; bars ≤ D only). One move active at a time; start signals during an active move are ignored.
- **Start**, the first of:
  1. **swing low:** a confirmed k = 2 swing low above the previous confirmed swing low (start date = the swing low's bar, known from its confirmation bar on);
  2. **U-turn:** a rolling or calendar butn trigger (start = trigger bar);
  3. **range breakout:** close > the highest high of the prior 20 sessions, where that 20-session range (max high − min low) ≤ 3 × ATR14, **and** the stock passes F25 (New 20-Day High) or F22 (20 Day Breakout 75% Volume) that day (Chris, 2026-11-26: "the finviz 20-day high scan is a good filter for breakouts").
- **Move low** = the lowest low from the start bar back to the last confirmed swing high (for a breakout, the range low). Gains are measured from it.
- **End**, the first of (end date = the bar the end is known):
  1. **bearish U-turn on volume:** a brutn trigger (rolling or calendar) whose bar volume > its 20-session average volume (Chris, 2026-11-26: "reversal candle on higher than average volume");
  2. **mX / pmX broken:** when the mX rule (close crosses below sma20, or sma10 crosses below sma20) or the pmX rule (trendDirection[t−1] ≥ 1 and close crosses below sma10) fires on bar t, it arms level low[t] − fudge(t) (`trailCandidate`, same rules). The move ends on the first later close below the armed level. A newer signal replaces the level; a close at a new move high disarms it. Reviewer's reading of "pmX or mX would also likely signal the end": the signal sets the stop, breaking it ends the move, the way it works in a trade.
  3. **structure:** a lower confirmed swing high followed by a close below the last confirmed swing low;
  4. **failed breakout:** for a range-breakout start, a close back below the range low.
- **Per completed move, record:** start type, end type, size = (move high − move low) ÷ ATR14 at the start, legs (pushes between confirmed k = 2 pivots inside the move), duration in sessions, depth of each pause in ATR. A move under 1 ATR is a **failed start**: counted, excluded from the size profile.

**Move profile** (the input that replaces the swing profile in the gate): the stock's completed moves whose **end date** ≤ D within the last 750 sessions, at least 3 of them; median and 75th-percentile size, median legs. Moves still open at D never enter the profile (look-ahead). No profile → no candidate (counted).

**Position at entry**, for the move active at D:
- `pauses_so_far` = confirmed k = 2 swing highs inside the move before the trigger bar, plus 1 if the trigger bar is an inside day or a pullback (mech1/mech2, butn) below the move high. 0 means the trigger is on the first push.
- `move_used` = (entry − move low) ÷ ATR14(D) ÷ median move size.
- No active move at D → not a candidate (counted, and reported as its own row).

**Gate (replaces "room to 3R"; everything else in P3-0k3 unchanged):** an active move, `pauses_so_far` ∈ {1, 2}, `move_used` ≤ 0.5. **Chosen before any P3-0k4 run** from Chris's words; the report must not be used to move these cutoffs without a new provisional amendment.

**Descriptive, printed before the gated results:**
1. universe move profile: median/75th size, legs per move, duration; start-type and end-type mix; failed-start rate per start type;
2. P3-0k3 trades (gate off) grouped by `pauses_so_far` (0, 1, 2, 3, 4+) and `move_used` quintile;
3. end-rule variants: pmX/mX **firing** ends the move (no arming); bearish U-turn without the volume condition; structure only. Legs per move under each, so a too-tight end rule shows up as ~1 leg per move;
4. range width 2 / 3 / 4 ATR; breakout without the Finviz filter;
5. the old room gate side by side.

**Pre-registered:** the 4 P3-0k3 comparisons with this gate in place of the room gate, labelled `p3k4`. KEEP rule as P3-0k; provisional.

**Live keys (log-only):** `move_active`, `move_start_type`, `move_pauses`, `move_used`, `move_profile_median_atr`, `p3k4_candidate`.

**Tests:** each start type (incl. range > 3 ATR rejected, no F25/F22 rejected); a start during an active move ignored; each end type; brutn at or below average volume doesn't end; mX/pmX arm → break ends, arm → new high disarms; failed start < 1 ATR excluded from profile; a move ending after D excluded from D's profile; < 3 moves → no candidate; `pauses_so_far` 0/1/2/3 edges; `move_used` 0.5 edge; short mirror; no look-ahead (shift future bars, profile unchanged).

**As built (P3-0k4 PR):** readings where the spec left a choice. None of them moves a gate cutoff.
- **Same-bar ties:**
  - starts are checked in the listed order (swing low, U-turn, breakout);
  - ends are checked in the listed order (U-turn on volume, mX/pmX break, structure, failed breakout);
  - a move's end rules apply from the bar after its start is known;
  - a new move can start from the bar after an end.
- **U-turn triggers** (start and end) come from STP on every bar of the history, not only the scanned backfill window, so the 750-session profile isn't missing them. STP only runs on bars with the U-turn candle shape. A U-turn counts even when STP's single reported trigger on that bar is another type (`firedRules`).
- **Move low:** with no confirmed swing high before the start, the move low falls back to the lowest low of the 20 sessions up to the start bar.
- **Breakout:** the 20-session range is checked against ATR14 on the breakout bar. Shorts use F08/F13, the mirrors of F25/F22.
- **mX/pmX:** mX is close × sma20 or sma10 × sma20; pmX is trend[t−1] ≥ 1 and close × sma10, both against the move. The armed level is low − fudge of the bar that fired, and it applies from the next bar. The exit-B "extended" bar-stop rule isn't part of it.
- **Structure:** the first swing high confirmed inside the move is compared with the last confirmed swing high before the move.
- **Legs and pauses:**
  - legs = confirmed pauses + 1;
  - a pause is a confirmed swing high followed by the next confirmed swing low, both inside the move and confirmed by its end;
  - pause depth is in ATR14 at the start.
- **`pauses_so_far`:** "below the move high" applies to every pause trigger (inside, mech1, mech2, and the U-turn in the trade direction, so brutn for shorts). It compares the trigger bar's high with the move's high before that bar.
- **Verdicts:** the held-out cut is computed over the P3-0k3 runs plus p3k4, the same basis as P3-0k3. The benchmark is `p3k3_all`.
- **Live keys:**
  - the move is the one in the entry trigger's direction, or with no trigger, the active one (long first);
  - `move_pauses`, `move_used` and `p3k4_candidate` need an entry trigger and are null without one;
  - the keys are computed from the bar store history (at least 60 bars).

**Amendment, volume on U-turns and inside days (Chris, 2026-11-26, before any P3-0k4 run).** Chris: "BUTN needs to have higher than average volume, inside is best when its below average volume." Average = the 20 sessions before the bar (the brutn end rule's average). Shorts mirror: brutn needs volume > average, an inside day < average.
- **Move start:** a U-turn start needs volume > average.
- **Pause trigger and `p3k4` entry:** butn (shorts brutn) counts only with volume > average; an inside day counts only with volume < average. mech1/mech2 have no volume rule.
- Volume equal to the average fails both. A missing volume or fewer than 20 prior sessions → the trigger doesn't count (counted in the gate table).
- P3-0k3 is unchanged; this applies to P3-0k4 only.
- **Descriptive:** U-turn entries at or below average volume, inside entries at or above average, each under the same gates; legs per move with the U-turn start volume rule off.
- **Tests:** butn at, above and below average (start and entry); inside at, above and below; short mirror; missing volume.
- **Live keys:** `move_pauses` and `p3k4_candidate` use the same rule.
- **As built (22q PR):**
  - `triggerVolumeOk` applies the rule to the trade-direction U-turn (butn long, brutn short) and to inside days. Any other type passes. A missing volume anywhere in the 20-session average also fails.
  - The rule decides whether the trigger adds the +1 pause, and whether the trigger is a `p3k4` entry (gate-table step "trigger volume").
  - `passNoVolume` (the move gate with the rule ignored) feeds the two descriptive rows.
  - "U-turn start without volume" is the legs-per-move variant.

**Amendment, Livermore rules (Chris, 2026-11-26, before any P3-0k4 run).** From *Reminiscences of a Stock Operator*; Chris approved all five. Provisional, like the rest of P3-0k4. Volume average = the 20 sessions before the bar.

1. **Exit D, hold to the move end** (Chris: "that is the intent of the pmX and the close below the 10"). Same entry, initial stop, adds (+2/+4/+6 ATR, max 3), breakeven after each add, event and earnings rules, 60-session cap and costs as exit B, but **no 3R trigger for the trail**. The trade exits at the next open after the move detector ends the move it entered (any primary end rule, including saturation below), or on its stop, whichever comes first. A trade entered with no active move uses exit B. `p3k4` runs under both exits; exit B stays primary for the 4 existing comparisons.
2. **Follows its group** (gate in `p3k4`): RS20 = the stock's 20-session return − its sector ETF's 20-session return, at D. Longs need RS20 ≥ 0, shorts ≤ 0. No sector ETF or no data → passes (neutral), counted in the gate table.
3. **Failing leaders** (gate in `p3k4`): a sector's leaders at D = the 5 universe members of that sector with the highest RS60 (60-session return − the sector ETF's), at least 8 members with data, else the rule is neutral. **Block new longs** in the sector when ≥ 3 of its 5 leaders had a long move end in the last 10 sessions and haven't started a new long move by D, while the sector ETF closes above its sma20 (money leaving the winners while the group still looks fine). Shorts mirror with the 5 lowest RS60 and short moves. Needs a two-pass run: moves for every symbol first, then candidates. Only bars ≤ D are used.
4. **Saturation** (new primary end rule, also an exit D trigger): a bar with volume > 2 × average, a high within 0.5 × ATR14 of the move high (or a new move high), and a close in the lower half of its range (long; shorts mirrored). End type `saturation`. Descriptive: legs per move with saturation off.
5. **Confirmed breakout entry** (new population `p3k4_brk`). Chris: "we need confidence it's an actual breakout and not noise." The trigger bar is a move start of type breakout (≤ 3 ATR 20-session range, F25/F22, rules above) **plus all of these (reviewer's defaults):**
   - volume ≥ 1.5 × average;
   - close ≥ range high + 0.25 × ATR14 (shorts: ≤ range low − 0.25 ATR);
   - close in the top 25% of the bar's range (shorts: bottom 25%);
   - the P3-0k3 stock gates (MAs, opens, no earnings ≤ 5, R/R ≥ 3) plus rules 2 and 3. Not the screen gate (F25/F22 already applies), not optimal entry, not the pauses gate. `move_used` ≤ 0.5 still applies.
   - Entry, stop and sizing as STP: entry = high + fudge, stop = low − fudge, P3-0k3 size rule, exit B (exit D descriptive).
   - Inside days are already a breakout entry (Chris) and stay in `p3k4`.

**Pre-registered additions (provisional):**
- `p3k4:exitD-vs-exitB:long/short`: the same `p3k4` trades, exit D vs exit B, paired by trade. KEEP needs the paired mean difference > 0 held out and in each fold.
- `p3k4_brk:vs-control:long/short`: confirmed breakouts vs their after-trigger matched control.

**Descriptive:** each rule's gate count and "failed rule" results (RS20 < 0; blocked by failing leaders); exit D with saturation off; breakouts without each confirmation filter, one at a time; breakout results by relvol band.

**Tests:** exit D exits on the move end, not on 3R, and the breakeven after an add still applies; RS20 edges and neutral; leader rule at 2 vs 3 of 5, fewer than 8 members neutral, a leader that restarted a move not counted, sector ETF below sma20 → no block, look-ahead (a move ending after D isn't seen); saturation each condition alone fails; breakout each filter alone fails; short mirrors.

**Live keys (log-only):** `rs20_sector`, `sector_leaders_failing` (count of 5), `p3k4_brk_candidate`, `move_end_type` (on the bar a move ends).

**As built (22r PR):** readings where the spec left a choice. No cutoff moved.
- **Exit D** (`ExitExtras.moveEndAt` / `noTrail`): exit B with the 3R trail switched off. The trade exits at the open of the bar after the detector's end bar. A move still open at the end of the data has no end, so the trade holds to the stop or the 60-session cap. The move's end bar rides on the candidate only for this exit and is never a gate input.
- **Paired comparison** (`kind: "paired"`): trades are matched by symbol, trigger date, direction and type. KEEP needs at least the held-out minimum of pairs, a held-out paired mean > 0, and a positive mean in all 3 folds, each with at least the fold minimum of pairs.
- **Saturation:** "close in the lower half" means strictly below the bar's midpoint. "A high within 0.5 ATR of the move high" is measured against the move high before the bar, so a new high also qualifies. It's checked right after the U-turn-on-volume end.
- **Failing leaders:**
  - RS60 and RS20 are each the stock's n-session return minus the sector ETF's, over the same dates.
  - Leaders are ranked by RS60 at D among members with data on D (≥ 8).
  - A leader is "failing" when one of its long moves ended within the 10 sessions ending at D and the next long move wasn't known to have started by D.
  - The long block needs the sector ETF's close strictly above its sma20 (shorts: strictly below). Without ETF data there's no block.
- **Confirmed breakouts:**
  - candidates are the detector's breakout starts (start bar = known bar), turned into STP-style setups (entry high + fudge, stop low − fudge), with the P3-0k3 size rule;
  - clearance compares the close with the prior 20 sessions' high;
  - "top 25%" means (close − low) ÷ (high − low) ≥ 0.75;
  - `move_used` comes from the breakout's own move.
- **Live:**
  - each stock row logs `rs20_sector`, `rs60_sector`, `move_end_type`, `move_failed_recent_long` / `_short` and `p3k4_brk_candidate`;
  - `applySectorLeaders` then runs over the day's rows, writes `sector_leaders_failing` (long side) and turns `p3k4_candidate` / `p3k4_brk_candidate` off in a blocked sector;
  - `p3k4_candidate` also needs RS20.

**Amendment, Wyckoff accumulation and distribution (Chris, 2026-11-26, before any P3-0k4 run).** Chris: "I won't buy accumulation but I would start a position on a breakout 1/4 size, especially if the sector was starting to move." Accumulation marks early candidates and distribution marks the end of a trend. Thresholds are the reviewer's defaults, fixed here. Bars ≤ D only; volume average = the 20 sessions before the bar.

- **Trading range at D:** the longest N in 20–60 sessions ending at D−1 whose max high − min low ≤ 4 × ATR14(D). No N qualifies → no range.
- **Accumulation range:** a range with all of:
  - **a prior decline:** a confirmed k = 2 swing high before the range start, ≥ 4 ATR above the range low;
  - **demand inside the range:** up-day volume ÷ down-day volume over the range ≥ 1.2;
  - **an A/D line (Chaikin: volume × ((close − low) − (high − close)) ÷ (high − low), cumulative) rising over the range:** its least-squares slope > 0, while the close's slope is within ±0.05 ATR per session.
  - A **spring** (a low below the range low, closed back inside within 3 sessions) is recorded but not required.
- **Distribution range:** the mirror: a prior rally ≥ 4 ATR from a confirmed swing low, down/up volume ≥ 1.2, A/D slope < 0 with a flat close. An **upthrust** (a high above the range high, closed back inside within 3 sessions) is recorded.
- **Entry, `p3k4_wyk` (sign of strength):** on D, close > the accumulation range high, passing the confirmed-breakout filters (volume ≥ 1.5 × average, close ≥ range high + 0.25 ATR, close in the top 25% of the bar), the RS20 and failing-leaders gates, no earnings ≤ 5, R/R ≥ 3. Not the MA, opens, screen, optimal-entry or pauses gates: a base breakout comes before the trend stack.
  - **Size is fixed at 0.25** of the $200 base (Chris), × 0.5 for an out-of-hours event, floored at 0.25. Adds, breakeven and management as exit B; exit D descriptive. Entry = high + fudge, stop = low − fudge (STP).
  - Shorts mirror: a close below a distribution range low.
  - **Descriptive split, "sector starting to move":** the sector ETF's RS20 vs SPY > 0 and higher than 5 sessions earlier. Reported both ways; not a gate.
- **Distribution as a move end:** a new primary end rule. During an active long move, a distribution range whose high is within 1 ATR of the move high, then a close below that range's low. End type `distribution`. Shorts mirror with an accumulation range under a short move.
- **Pre-registered (provisional):** `p3k4_wyk:vs-control:long/short`, sign-of-strength entries vs their after-trigger matched control.
- **Descriptive:** range counts per year; accumulation ranges that broke up vs down (how often accumulation was real); with and without a spring / upthrust; the sector-moving split; legs per move with the distribution end rule off; results with size 1.0 instead of 0.25 (R is the same per trade; this is for dollars only).
- **Live keys (log-only):** `wyk_range` (`acc` / `dist` / null), `wyk_range_sessions`, `wyk_spring`, `wyk_upthrust`, `wyk_breakout` (on the sign-of-strength bar), `sector_moving`. `wyk_range = acc` joins the P3-0l watchlist sources as `wyckoff`.
- **Tests:** range N selection (longest qualifying, 4 ATR edge); each accumulation condition alone fails; the A/D slope sign; spring and upthrust windows; the entry filters; size fixed at 0.25; distribution end near vs not near the move high; short mirrors; look-ahead.
- **As built (22s PR):** readings where the spec left a choice. No threshold moved.
  - **The series is computed once per symbol** (`wyckoffSeries`). The range at D ends at D−1 and is measured against ATR14(D). The detector, the entry and the live keys all read the same series.
  - **Prior trend:** the most recent confirmed swing high (for distribution, swing low) whose bar is before the range start and that was confirmed by D−1.
  - **Up/down volume:** each bar's close vs the previous close, counted only inside the range (the first range bar isn't compared with the bar before the range).
  - **Spring:** a low below the range-so-far low, with a close back above that earlier low on the same bar or within the next 3 sessions, still inside the range. The upthrust mirrors it.
  - **Sign of strength:** any bar whose close is beyond the D range edge. The confirmation filters (volume ≥ 1.5 × average, ≥ 0.25 ATR clearance, top-25% close) are measured against that edge. The setups are STP-style (entry high + fudge, stop low − fudge) and have type `wyk_sos`.
  - **Distribution end:**
    - a distribution range at t (ending t−1) whose high is within 1 ATR of the move high before t arms that range's low;
    - the first close below the armed low ends the move;
    - it's checked after the failed-breakout rule;
    - shorts mirror it with an accumulation range.
  - **"Sector starting to move":** the sector ETF's 20-session return minus SPY's, on D and 5 ETF sessions earlier.
  - **The "size 1.0" row** is the trades' dollar net × 4 (R per trade is unchanged).
  - **The watchlist `wyckoff` source** is added after the day's snapshot rows are built, so it shows in the watch keys from the next run.

**Amendment, U-turn and inside definitions match Chris's STP script v2055 (Chris, 2026-11-29, before any P3-0k4 run).** Chris changed his TradingView STP indicator (USER;f32cb76e…, v2055) and confirmed: "Keep the existing U-turn with gaps. We want to capture those." and the average is the 20 bars **before** the trigger bar ("`ta.sma(volume, 20)[1]` would be more correct").
- **butn** (long): previous bar well-offered, volume > average, high < prior high, prior close < prior open, low < prior low, close > open. **The old `close > prior close` and `close > prior low` conditions are dropped**, so a gap-down bar that closes green below yesterday's low counts. **brutn** mirrors: previous bar well-bid, volume > average, low > prior low, prior close > prior open, high > prior high, close < open.
- **Inside:** high ≤ prior high, low ≥ prior low, volume < average.
- Average = mean volume of the 20 sessions before the bar. Missing volume or fewer than 20 prior sessions → no trigger.
- **One definition everywhere:** `stp.ts`, `stp-rolling.ts`, `moves-sim.ts` (`uturnShape`), the live keys and the P3-0k4 move starts, pauses and entries. This replaces the volume amendment's separate volume checks.
- **This changes P3-0k3's trigger set too.** P3-0k3 results logged before this are marked `trigger-def: pre-v2055` in the report header; reruns use the new definition.
- Tests: a gap-down green bar below the prior low is a butn; a bar with volume = average is neither a U-turn nor an inside day; the brutn mirror; the 20-prior-bar average excludes the current bar.
- **As built (22t PR):**
  - `stp.ts` holds the one definition. `avgVolumePrior` gives the average and `volumeVsPrior` compares against it. `insideAt` is the inside rule, and `uturnShapeAt` is the U-turn candle plus its volume. `uturnAt` adds the existing trend-3-bars-back and well-bid conditions (unchanged). `computeStp`, `computeStpRolling`, `uturnTriggers` (moves-sim) and the live keys all call these. `STP_TRIGGER_DEF = "v2055"`.
  - `moves.ts` takes `avgVolume` and `volumeVsAverage` from `stp.ts`.
  - **Removed, since v2055 replaces the volume amendment's separate checks:**
    - `triggerVolumeOk`, `MovePosition.volumeOk` and `passNoVolume`;
    - the gate-table step "trigger volume";
    - the `startUturnVolume` option;
    - the variants "U-turn without volume" and "U-turn start without volume";
    - the two descriptive populations `p3k4_vol_uturn_low` and `p3k4_vol_inside_high`.
    - A trigger without the volume rule is no longer a trigger, so these were either empty or identical to the primary. `endUturn` is now on/off.
  - The P3-0i, P3-0j and P3-0k (incl. P3-0k3/0k4) report headers print `trigger-def: v2055`. Reports from before this PR have no such line, so they count as pre-v2055.
  - `docs/STP-SIGNALS.md` §Candle patterns has the v2055 rules.
  - The live `stp_trigger*` keys (calendar and rolling) use v2055 from the first run after merge. `p3k4_candidate` and `watch_entry_ready` change with them.

**Amendment, U-turn trend check on rolling opens only (Chris, 2026-11-30, STP script v2058).** SPY 7 May 2026 printed a BRUTN in a clear uptrend: 3 bars back (Mon 4 May) the close sat below that week's open, which is the same day's open, and below the month's open (1 May), so the calendar trend read bearish after one red bar. Chris: "it technically met the requirements for a uturn … but the trend is clearly bullish and this never should have filtered to the top. I like the idea of the rolling opens for trend direction."
- **butn / brutn:** the trend 3 bars back uses **only the rolling 5/20 opens** (close[t−3] vs open[t−7] and open[t−22]): ≥ 1 for a butn, ≤ −1 for a brutn. The calendar week/month condition is dropped from the U-turn trigger. The volume, well-offered / well-bid and shape rules (v2055) are unchanged.
- One definition in `stp.ts`, used by the sim, the moves detector and the live keys. Inside days and the other triggers are unchanged.
- **Descriptive:** U-turns the old "calendar OR rolling" rule admitted that this rule rejects, with their results, and how many fell on the first 1–2 sessions of a week or month.
- **Tests:** SPY-like fixture where the calendar trend 3 bars back is −1 and the rolling trend is +1 → no brutn; the mirror; rolling needs 22 prior bars (fewer → no U-turn).
- **As built (22w PR):**
  - **The rule:** `uturnTrend3` (`stp.ts`) computes the trend 3 bars back from the rolling opens with `UTURN_ROLLING_WINDOWS` 5/20, using the `stp_htf_opens` formula. `uturnAt(bars, i, windows)` uses it. `computeStp` (calendar) and `computeStpRolling` now give the same U-turns for stocks; crypto rolling uses 7/30.
    - `uturnWithTrend` keeps the old trend-as-input form for the descriptive count only.
    - The sim, the moves detector (`uturnTriggers`) and the live keys all go through `computeStp` / `computeStpRolling`, so they pick this up.
  - **Descriptive** (`src/lib/eval/uturn-v2058.ts`): `removedUturns` lists the calendar-only U-turns. Those are bars where the old calendar trend passes, the rolling one doesn't, and shape, volume and well-bid hold, from bar 50 on (computeStp's minimum).
    - "First 1–2 sessions" is measured on the **trend bar 3 sessions back**, since that is where a calendar open is the bar's own or the day before's (SPY: Mon 4 May).
    - They run as `p3k3_uturn_removed` (P3-0k3 gates) and `p3k3_uturn_removed_all` (no gates), with counts and a first-sessions split in a report section. No verdicts.
  - **22y cleanup (no behaviour change):** `rollingOpensTrend` in `stp.ts` is the one rolling-opens function. `uturnTrend3` calls it at i − 3, `rollingHtfOpensAt` in `stp-rolling.ts` delegates to it, and `ROLLING_WINDOWS.stock` is `UTURN_ROLLING_WINDOWS`. The stale "calendar or rolling" comment on `uturnTriggers` is fixed.
    - Proof: `simulate-aligned --years 2` on the same 2-year sample before and after gives byte-identical trades CSVs (SHA-256 `fd28e054…`, 1,142 trades in 16 populations). The sample is 26 large caps plus SPY, QQQ, DIA and RSP from Yahoo, with no profiles.

**Amendment, higher-timeframe moves (Chris, 2026-11-29, before any P3-0k4 run).** Chris: "pmX and mX are the potential ends of a trade. The move we're tracking probably ended a couple candles back. Use the benefit of our hindsight. A move needs to be at least 3 days. If our look back shows the market in a range or a box, we probably don't need to consider those moves. That's just chop. Some of the biggest moves (April 2026 move in SPY) were not caught. Use the higher time frames to spot actual trends and avoid indecisive markets." The Order Flow Masterclass (MOD2) says the same: monthly = order flow, weekly = trend, and out of sync means "do nothing". Thresholds are the reviewer's defaults, fixed here. Replaces the daily-only move detector above.

- **HTF state at D (long; shorts mirrored):** `htf_long` = close > the 20-week SMA (completed weekly closes plus D's close as the current week), the 20-week SMA higher than 4 weeks earlier, **and** close > the monthly open or the rolling-20 open. Both opposite → `htf_short`. Otherwise `htf_none` (indecisive).
- **Move start:** the first session where `htf_long` turns true after not being true. The daily start rules (higher swing low, butn, range breakout) also start a move, but only on a session where `htf_long` is true. Move low = the lowest low of the 20 sessions up to the start.
- **Move end:** the first of:
  1. a weekly close (the last session of a calendar week) with `htf_long` false;
  2. a daily end rule (armed mX/pmX broken, brutn, saturation, structure, failed breakout, distribution, exhaustion) on a session whose close is **below the daily 20 SMA**. A daily end rule while price holds above the 20 SMA is recorded as a `pause_warning`, not an end (MOD2: be slow to call a trend change).
  - **Exhaustion** (new, MOD2 volume rule 7): close > sma20 + 3 × ATR14 with volume > 1.5 × average.
- **Hindsight, with no look-ahead:** each completed move records `extreme_bar` (the bar of the move high before the end) and `end_known_bar` (the bar the end rule fired). Size, duration and drawing use `extreme_bar`. **Anything used at D (the profile, `move_active`, gates) uses `end_known_bar` ≤ D only.**
- **Minimum length:** start → `extreme_bar` ≥ 3 sessions and size ≥ 1 ATR, else a failed start (counted, excluded from the profile).
- **Chop filter:** a completed move whose high and low both stay inside the trading range (P3-0k4 Wyckoff definition, 20–60 sessions ≤ 4 ATR) active at its start is `chop`, excluded from the profile. At D, a close inside an active trading range → no `p3k4` candidate (counted). The Wyckoff sign-of-strength entry is exempt, because it fires on the range exit.
- **Gate unchanged:** `pauses_so_far` ∈ {1, 2} (daily k = 2 pivots inside the move) and `move_used` ≤ 0.5 of the median completed-move size. With HTF moves, both counts should rise.
- **Descriptive:**
  - moves per year, median size, duration and legs, against the daily-only detector;
  - end-type mix and `pause_warning` counts;
  - chop count;
  - **an SPY move list for 2025-11 → 2026-11 with start, extreme and end dates**, so Chris can check the April 2026 move by eye;
  - variants: end on a weekly close only; end on a daily end rule regardless of the 20 SMA; no monthly condition.
- **Tests:**
  - an `htf_long` flip starts a move;
  - a daily start during `htf_none` is ignored;
  - a daily end rule above the 20 SMA is a warning, below it an end;
  - a weekly close with `htf_long` false ends the move;
  - `extreme_bar` < `end_known_bar`, and the profile at D excludes moves with `end_known_bar` > D;
  - a 2-session move is a failed start;
  - a chop move is excluded;
  - a close inside an active range gives no candidate;
  - exhaustion edges;
  - short mirrors.
- **Pine:** the "STP Moves (P3-0k4)" indicator renders the same rules for visual checks.
- **Amendment, exhaustion as a bar stop (Chris, 2026-11-30, answering the 22u PR question; before any P3-0k4 run).** As written, exhaustion couldn't end a move: it closes far above the 20 SMA, so it could only be a pause warning. Now an exhaustion bar arms a **bar stop** at its low − fudge (shorts: high + fudge). A later bar trading through it ends the move (`exhaustion`), whatever the close is vs the 20 SMA. A newer exhaustion bar replaces the level. The exhaustion bar itself doesn't end the move. Variants (descriptive): the old warning-only rule, and ending on the exhaustion bar. "Weekly close only" leaves exhaustion off. Under exit D, an exhaustion end fills on the end bar at the stop level, or at the open if the bar opens through it, as the initial stop fills (Chris, 2026-11-30, review of #114). If the trade's own stop is tighter, it takes precedence. Every other move-end type keeps the next-open exit.
- **As built (22u PR):**
  - **HTF state:** `htfStateSeries` in `moves.ts` gives +1 / −1 / 0, or null before 23 completed weeks (19 for the SMA plus 4 for the rise).
    - The 20-week SMA is the last 19 completed weekly closes plus D's close.
    - "4 weeks earlier" is the 20-week SMA at the weekly close 4 completed weeks back.
    - The monthly open comes from `periodOpenAt`. The rolling-20 open is bar D − 19's open.
    - `moveInputs` computes it once per symbol (`htfState`).
  - **Weekly close:** `isWeekEnd` is true when the next bar starts a new calendar week. On the last bar of the data, only a Friday counts.
  - **Move start:** a new start type, `htf`. An HTF flip is checked before the daily starts. The move low is the lowest low of bars start − 19 … start, for every start type. A breakout keeps its range low for the failed-breakout rule.
  - **Daily end rules:** these end a move only on a close below the daily 20 SMA, which includes D (shorts: above it). Otherwise the move's `pauseWarnings` count goes up by one and nothing is disarmed. The weekly end is checked after the daily rules, so on the same bar the daily type is recorded.
  - **Exhaustion:** `exhaustionAt`. The 20 SMA in it includes D, and the volume average is the 20 bars before D. *As written, exhaustion always closes beyond the 20 SMA, so under the primary rules it can only be a pause warning.* The descriptive variant "exhaustion ends regardless of the 20 SMA" shows the alternative. Question to Chris in the PR.
  - **Hindsight:** `Move.extremeBar` is extreme_bar and `Move.endBar` is end_known_bar.
    - `duration` = extremeBar − startBar.
    - A failed start is a move under 1 ATR or one where extremeBar − startBar + 1 < 3 (both bars counted, so a 2-session move fails).
    - `moveProfile` counts a move only when its endBar ≤ D, and leaves out failed starts and chop.
  - **Chop:** the trading range is Wyckoff's `tradingRangeAt` at the start bar (it ends at start − 1). A move is chop when the max high and min low over start … end-known bar both lie inside that range. Chop moves are counted but left out of the sizes and the profile.
  - **`inRange`:** `MovePosition.inRange` (`closeInRange`) means D's close is within the range at D. It's a new gate step, "close outside an active trading range", in `p3k4`, `p3k4_exitD`, `p3k4_rs20_fail` and `p3k4_leaders_blocked`. `p3k4_brk` and `p3k4_wyk` are exempt: a breakout close is outside the range by definition.
  - **Variants (descriptive):**
    - "daily-only (before the HTF amendment)" is the old detector, unchanged, with its old anchor;
    - "weekly close only";
    - "daily end rules regardless of the 20 SMA";
    - "no monthly condition";
    - "exhaustion ends regardless of the 20 SMA".
    - The earlier variants stay, on the HTF detector.
  - **Report:**
    - the profile table adds chop and pause-warning counts;
    - the start and end mixes include `htf`, `weekly` and `exhaustion`;
    - a new table of moves per year, HTF against daily-only;
    - an SPY move list of moves with an extreme on or after 2025-11-01 (`spyMoveRows`, SPY's own bars, primary rules). Each row has start, extreme and end-known dates, end type, size and warnings, and the open move is included.
  - **Live keys (log only):** adds `move_htf_state`, `move_in_range` and `move_pause_warnings`. `p3k4_candidate` needs `move_in_range` false.
  - **Pine:** `docs/pine/stp-moves-p3k4.pine` is a visual aid only. It omits the F25/F22 breakout filter, the distribution end rule, pmX's trend condition and the U-turn trend / well-bid conditions. `moves.ts` is the reference.

**Amendment, RSP/SPY breadth split (Chris, 2026-11-30). Descriptive only.** Cap-weighted vs equal-weight participation: when SPY rises while RSP/SPY falls, the rally is narrow (a few mega-caps) and most single names aren't setting up.
- **Data:** RSP daily bars join the ETF fetch (`backfill-etf-bars/`), same window and warm-up as the other ETFs.
- **Flag at D:** ratio = RSP close ÷ SPY close; `breadth_narrow` = ratio < its 20-session SMA **and** that SMA below its value 5 sessions earlier; `breadth_broad` = the mirror; otherwise `breadth_mixed`. Bars ≤ D only.
- **Report:** every P3-0k3 / P3-0k4 / watch population split by `breadth_narrow` / `breadth_mixed` / `breadth_broad` at the trigger (R per trade, win rate, 3R-reached rate, n), long and short, held out and full. No gate and no KEEP verdict. If it separates results, Chris decides whether it becomes a market-layer rule, pre-registered for the live read.
- **Live key (log-only):** `breadth_rsp_spy` (`narrow` / `mixed` / `broad`) and the ratio.
- **Tests:** the narrow / broad / mixed edges; RSP missing on a date → null (not mixed); look-ahead (D+1 bars don't change D's flag).
- **As built (22x PR):**
  - **Flag:** `src/lib/eval/breadth.ts`. `breadthSeries(spy, rsp)` gives the flag on every SPY session, `breadthToday` the last one.
    - Both inequalities are strict, so flat is mixed.
    - The flag needs 25 consecutive sessions with both closes (the 20-session SMA and its value 5 sessions earlier). A gap anywhere in them gives null, not mixed.
  - **Data:** `simulate-stp` adds RSP to the ETF fetch (`backfill-etf-bars/RSP.json`). It isn't a layer.
  - **Report:** `simulate-aligned` tags every trade with `breadth` from its trigger date and adds a "RSP/SPY breadth split" section. Three families: P3-0k3 (`P3K3_RUNS`), P3-0k4 (`p3k4`, the extra runs, `p3k4_wyk` and its exit D) and the watch populations (each source, pooled, exit D).
    - Rows are population × direction × narrow / mixed / broad / n/a, with trades, exp R, win and 3R, full and held out. The held-out cut is the newest 30% of that family's trades.
    - The section header counts the window's sessions by flag. A missing RSP file prints a warning and the split shows n/a.
  - **Live:** the harvest fetches RSP's daily chart (one request) and adds it to the bar store. It computes the flag once per run from SPY's and RSP's histories and logs it (`[breadth]`).
    - Keys on stock rows (log only): `breadth_rsp_spy` (narrow / mixed / broad / null) and `breadth_rsp_spy_ratio`.

## P3-0k5: 5-year backfill window (Chris, 2026-11-26)

**Why:** P3-0k3 without the room gate gives 149 trades in 2 years, about 45 held out against the 100 KEEP needs. 5 years gives roughly 375 / 110 at the same rate, and enough completed moves per stock for the P3-0k4 profile.
- `backfill-snapshot.ts --years 5` (the flag exists; check warmup, the bar store and memory on the NAS). ETF bars (sector, industry, SPY/QQQ/DIA) to the same window.
- EDGAR earnings and Form 4, FINRA short interest and short volume, House PTRs: extend to 5 years where the source has it; where it doesn't, the field is null before its first date, never 0. Print each source's first date in the report.
- Macro calendar: add 2021-11 → 2024-11 FOMC, CPI, PPI, NFP (reviewer adds to `macro-calendar.json` on a docs branch).
  - **Done (2026-11-30):** 136 rows: CPI, PPI and NFP 37 each, FOMC 25.
    - BLS dates are read from the archived-release PDF names, which carry the release date (`news.release/archives/<cpi|ppi|empsit>_MMDDYYYY.pdf`). Chris collected the links from the three archive pages, since bls.gov blocks automated fetches.
    - FOMC statement days come from the Fed's FOMC calendar page.
    - The 2024-12 releases already in the file match the BLS names. A test checks one CPI / PPI / NFP per month and 8 FOMC per full year.
- **Survivorship:** today's universe only, so delisted losers are missing and the bias grows with the window. Every P3-0k3/0k4 report prints results for years 1–3 and years 4–5 separately; a KEEP needs both halves positive on the primary metric.
- Held-out and folds keep their definitions (newest 30%, 3 walk-forward folds) over the longer window.
- Tests: `--years 5` window math with warmup; null-before-first-date for a source with shorter history.

**As built (P3-0k5 PR):**
- **Window:** `backfillWindow` holds the shared window math: fetch from 5 × 365 + warm-up days back, and backfill from 5 × 365 days back.
- **Stale caches:** a chart cached for a shorter window (the existing 2-year cache) is refetched by `backfill-snapshot` and by `simulate-stp`'s ETF cache. It's kept when it reaches the window start within 10 days, or starts at the symbol's first trade (a later IPO).
- **Source coverage, checked 2026-11-26.** Every source reaches back 5 years:
  - EDGAR (earnings 8-K and Form 4): 2001 on;
  - FINRA: `CNMSshvol20211129` and `shrt20211115` both exist;
  - House PTRs: 2008 on.
- **Coverage gaps:** "null before the first date" still holds when a source was built with fewer years than the simulation:
  - the earnings gate is unknown (null) before the earnings file's `from`;
  - `ins_*` and `cong_*` are null before their `from`;
  - `si_*` and `sv_*` are null until their first file.
  - The report prints each source's first date and whether it covers the window.
- **Survivorship check:**
  - years 1–3 run from the window's first session to its 3-year anniversary, and years 4–5 run after that;
  - the primary metric is the selection's net expectancy (R) over all its trades in each half;
  - a KEEP with either half ≤ 0 becomes DROP, with the reason;
  - a window of 3 years or less has no years 4–5, so the check is n/a and doesn't block a KEEP.
  - It's applied to the P3-0k3 and P3-0k4 comparisons.
- **Macro calendar:** 2021-11 → 2024-11 is left to the reviewer, as the spec says. The coverage table has a macro-calendar row (first event vs window start). When the calendar starts after the window start, the report and the console print a warning: before that date the simulation sees "no event", not "unknown", so event sizing and stops don't fire.
- **Run on the NAS, in order:**
  1. `backfill-snapshot.ts --years 5`;
  2. `simulate-stp.ts --years 5` (ETFs);
  3. `backfill-earnings.ts --years 5`, `backfill-form4.ts --years 5`, `backfill-finra.ts --years 5`, `backfill-house-ptr.ts --years 5`;
  4. `simulate-aligned.ts --years 5`.

## P3-0l: smart-money and sentiment watchlist, the second track (Chris, 2026-11-25)
Chris: "The smart money tips its hand at some point, and we want to be ready to follow along." These names often fail the P3-0k criteria, and that's expected. They're watched, not filtered out.

**Watchlist (live, log-only).** A ticker is on the watchlist for 10 sessions after any of these fire, using the sources the harvester already has:
- Reddit, StockTwits or X/Twitter mention spikes;
- an SEC Form 4 insider **buy**;
- a congressional **buy**;
- a volume spike (`volume-spike.ts`);
- options flow with net premium in one direction;
- a Polymarket event tied to the ticker.

Each row logs `watch_sources` (the list), `watch_first_seen`, and `watch_direction` (bullish or bearish, from the source).

**Entry readiness (no criteria gates):**
- `watch_entry_ready` is true when an STP trigger in the watch direction appears with **R/R ≥ 3** (Chris: every trade needs at least 3:1).
- The Finviz base, the alignment and the opens aren't required.
- Size follows the P3-0k layer rule, so a name moving against its sector or market gets ½ or ¼ automatically.
- Log the P3-0k layer states next to it, so we can see later whether alignment still matters for these.

**Evaluation:**
- **Volume spikes** have price history, so the "volume spike → STP trigger with R/R ≥ 3 within 10 sessions" population can be backfilled now. That's descriptive, not pre-registered, until P3-0k has run.
- Social, insider, congress, options and Polymarket have no usable history here. They're judged after **6 months of live data**, per source and pooled, against the same after-trigger control. The comparisons will be pre-registered before that read.
- **Source health:** Reddit and StockTwits were fragile on day 1 (DATA-SOURCES.md). The harvest health report shows each watch source's hit count per run, and warns when one has zero hits for 3 runs in a row.

**Tests:**
- the 10-session watch window, at its edge;
- direction per source (an insider sale isn't a buy signal);
- `watch_entry_ready` needs R/R ≥ 3 and the matching direction;
- a source with no data is null, not false;
- the zero-hit health warning.

**Amendment, watch entries at ¼ size, and backfilled insider and congressional tests (Chris, 2026-11-29).** Chris: "An insider buy, congressional buy, social spike, options flow, or volume spike puts the ticker on a 10-session watchlist. We should be watching for entries, even at 1/4 size for these 10 sessions."
- **`watch_entry_ready`:** any of the four STP triggers (inside, U-turn per v2055, mech1, mech2) in the watch direction within the 10 sessions, with R/R ≥ 3 and no earnings ≤ 5. **No alignment, opens, screen, move or chop gates.**
- **Size:** starts at a fixed **0.25** of the $200 base (× 0.5 for an out-of-hours event, floored at 0.25), then builds through the normal +2 ATR adds. Reviewer's reading of "even at 1/4 size": the ¼ start applies whether or not the layers align. The layer-rule size is logged beside it (`watch_size_layer`) for a descriptive comparison.
- **One entry per watch window per direction.** A stop-out inside the window allows one re-entry on a new trigger (MOD3: "getting stopped-out … and re-entering"), logged as `watch_reentry`.
- **Backfill now, not after 6 months, for sources that have history.** The Form 4 backfill (P3-0n) and the House PTR backfill (P3-0p) give dated buys. Volume spikes come from bars.
  - **Insider buy:** open-market purchase (transaction code P). Option exercises and grants are excluded. The signal session is the session after the Form 4 acceptance time. Clusters (≥ 2 insiders within 10 sessions) are logged as `ins_cluster`.
  - **Congressional buy:** a PTR purchase. The signal session is the session after the **filing date**, never the transaction date.
  - Social, options flow and Polymarket have no history and stay live-only (judged after 6 months).
- **Pre-registered (provisional):** `watch:insider:vs-control:long`, `watch:congress:vs-control:long` and `watch:volspike:vs-control:long/short`. Watch entries vs after-trigger matched controls on the same stocks outside any watch window. Exit B primary, exit D descriptive. KEEP rule as P3-0k, plus the P3-0k5 survivorship check.
- **Descriptive:**
  - insider clusters vs single buys;
  - buys by officer vs director vs 10% owner;
  - congressional buys by days from transaction to filing;
  - entries by session 1–3 vs 4–10 of the window;
  - ¼ start vs layer-rule size;
  - entries that also pass the P3-0k3 gates.
- **Tests:**
  - the 10-session window edge;
  - Form 4 code S, M or A doesn't open a long window;
  - a PTR transaction date before the filing date uses the filing date;
  - size 0.25 regardless of layers;
  - one entry plus one re-entry per window;
  - an EGOP trigger never sets `watch_entry_ready`.

**Amendment, conviction, R/R from usual moves, and breakouts from chop (Chris, 2026-11-29).** Chris: "We should be looking at sectors and higher time frame opens to build conviction as some of these may be early. Double volume & 20 day high screens as well. We still want to add R/R based on 'usual' moves. Ideally we find an entry breaking out of chop." Point values and tiers are the reviewer's defaults, fixed here.
- **Fifth watch trigger, a chop breakout:** a close outside a trading range (the Wyckoff definition: 20–60 sessions, ≤ 4 ATR) in the watch direction, passing the confirmed-breakout filters (volume ≥ 1.5 × average, ≥ 0.25 ATR beyond the edge, close in the top or bottom 25% of the bar). Entry = high + fudge, stop = low − fudge. This is the preferred trigger; `watch_trigger` logs which trigger fired.
- **R/R from usual moves** (replaces the fixed 3R check for watch entries): reward = the stock's median completed-move size × ATR14(D) − (entry − move low), where the move low is the low of the active move or, with none, the trading range low (or the 20-session low). R/R = reward ÷ (entry − stop) ≥ 3. With no move profile (< 3 completed moves), fall back to 3R to the nearest 60-session high (shorts: low), counted as `rr_basis = fallback`.
- **Conviction score at the trigger** (0–5, one point each, direction-matched):
  1. the sector ETF's HTF state agrees (P3-0k4 HTF rule on the ETF);
  2. the sector ETF's RS20 vs SPY > 0 and rising over 5 sessions;
  3. the stock's weekly **and** monthly opens agree (rolling 5 and 20 count as the fallback);
  4. Double Volume (F28) or a 20-day high (F25/F22; shorts F08/F13) on any session of the window up to D;
  5. the trigger is a chop breakout.
- **Size by conviction:** 0–1 → 0.25, 2–3 → 0.5, 4–5 → 1.0 of the $200 base, × 0.5 for an out-of-hours event, floored at 0.25, then the normal adds. Results are in R, so size only changes dollars. The fixed-0.25 version is reported beside it.
- **Pre-registered (provisional):** `watch:conviction-hi-vs-lo`: watch entries with a score ≥ 3 vs ≤ 2, pooled over the insider, congress and volume-spike sources, in R per trade. KEEP needs the high group ahead held out and in each fold. Plus `watch:chopbreak-vs-other`: chop-breakout entries vs the four STP triggers within watch windows.
- **Descriptive:** each conviction point alone (with vs without); entries by `rr_basis`; R/R computed from usual moves vs 3R (how many trades each admits).
- **Amendment, open air in the fallback (Chris, 2026-11-30, answering the 22v PR question).** With no move profile and no 60-session high above the entry (a breakout to new highs), the fallback R/R is open air: 10 × ATR14(D) ÷ risk (`OPEN_AIR_ATR`, as the nearest-level check), logged as `rr_basis = open_air`. Before this, those entries got a negative R/R and were never ready. Shorts mirror it (no 60-session low below).
- **Tests:** each conviction point; tier boundaries 1/2 and 3/4; the chop-breakout filters; usual-move R/R with an active move, with a range only, and the fallback; shorts mirrored.

**Amendment, VCP and extension splits on chop breakouts (Chris, 2026-11-29). Descriptive only, no gate.** From the investorskills Minervini (VCP) and Livermore / Darvas / O'Neil ("extended from pivot") checklists. These apply to every chop-breakout entry: the P3-0l watch chop breakout, `p3k4_brk` and the `p3k4_wyk` sign of strength. Thresholds are the reviewer's defaults, fixed before any run.
- **VCP (volatility contraction) at D,** over the trading range ending at D − 1:
  - **contractions:** the pullbacks inside the range, each measured from a confirmed k = 1 ATR swing high to the next swing low as depth ÷ ATR14(D). A VCP has ≥ 2 pullbacks, each ≤ 0.75 × the depth of the one before.
  - **volume dry-up:** the mean volume of the 10 sessions before D is below the prior-20 average at D − 10.
  - **flags:** `vcp_contractions` (count), `vcp_tight` (the contraction rule holds), `vcp_dryup`, and `vcp = vcp_tight and vcp_dryup`.
- **Extension:** `brk_extension_atr` = (close − range edge) ÷ ATR14(D) on the breakout bar (shorts mirrored). Split at ≤ 1 ATR vs > 1 ATR, plus bands 0.25–0.5, 0.5–1, 1–2 and > 2.
- **Report:** for each breakout population, R per trade, win rate and 3R-reached rate with vs without `vcp`, `vcp_tight` only, `vcp_dryup` only, and by extension band, held out and full. No KEEP verdicts. If a split looks useful, Chris decides and it is pre-registered as a gate for the live read, provisional.
- **Live keys (log-only):** `vcp`, `vcp_contractions`, `brk_extension_atr`.
- **Tests:** 2 contractions at 0.75× pass and 0.76× fail; 1 contraction never makes a VCP; the dry-up window edges; extension at exactly 1 ATR goes in the ≤ 1 band; shorts mirrored; no bar after D − 1 enters the VCP check.
- **As built (22v PR, all three watch amendments above):**
  - **Code:** `src/lib/eval/watch-entries.ts` (pure rules) and `watch-sim.ts` (sim glue, comparisons, report). They're wired into `simulate-aligned.ts`.
    - Inputs: `scripts/output/backfill-form4/<SYMBOL>.json` (insider) and `backfill-house-ptr/events.json` (congress).
    - If either is missing, the script warns and that population is empty.
  - **Window:** the signal session is 0 and session 10 is the last, as the live watchlist (`WATCH_SESSIONS`), so 11 sessions in all. A trigger belongs to the latest window in its direction. The window id is source | direction | signal bar.
    - The "sessions 1–3 vs 4–10" row is 0–3 vs 4–10, since session 0 is the signal session.
    - Insider: `insiderEvents`' session for the acceptance time. Cluster = ≥ 2 distinct insiders (owner CIK) with code P in the 10 sessions up to the signal.
    - Congress: `CongressEvent.session` (the session after the filing date). `filingLagDays` = filing date − transaction date in calendar days, bucketed ≤ 15 / 16–30 / > 30.
  - **Triggers:**
    - The four STP triggers are P3-0k3's set (`p3k3Candidates`: rolling inside / U-turn, calendar mech1 / mech2).
    - The chop breakout is `chopBreakoutAt`: the trading range at D (ending D − 1) and the three confirmed-breakout filters against its edge. It's setup type `chop_brk`.
    - A chop breakout wins a same-bar, same-direction tie.
  - **R/R:** `usualMoveRR`. The profile is `moveProfile` (completed moves known by D, failed and chop excluded). The fallback is the max high of D − 59 … D (shorts: the min low). The 3R-to-the-nearest-level check is logged beside it (`watchRr3`) and counted in "admitted by R/R".
  - **Entry cap:** `simulateFunnelSymbol` has a new `gate` hook, and refusals are counted (`capped`).
    - A re-entry needs exactly one earlier entry in the window, a stop-out (`stop`, `stop_gap` or `be_stop`; not a trail) and an exit date on or before the window's last session.
    - One position at a time per run still holds.
  - **Controls:** the after-trigger and ±20 controls skip every bar inside any watch window of any source (new `controlExclude` hook).
  - **Size:** the verdict runs use the fixed 0.25 start (PREREG). The conviction tier and the P3-0k layer rule are tags; their dollars are the 0.25 run's scaled by size ÷ 0.25, marked "≈". R per trade doesn't change.
  - **Runs:**
    - `watch_insider`, `watch_congress` and `watch_volspike`, each under exit B and exit D (`*_exitD`, descriptive);
    - `watch_pooled`: windows from all three sources, one entry cap per window. This is the population for the two pooled comparisons, so a trigger inside two sources' windows is one trade.
  - **Comparisons:** `WATCH_COMPARISONS` (6), evaluated on the watch populations only (their own held-out cut), with the P3-0k5 survivorship check. Experiment row "Watch entries (prereg, provisional)".
    - The four vs-control comparisons use the standard KEEP rule.
    - `watch:conviction-hi-vs-lo` is a bench comparison with `foldsRequired: 3` (every fold). It keeps the KEEP rule's > 0 requirement.
    - `watch:chopbreak-vs-other` is a bench comparison with 2 of 3 folds.
  - **Conviction (`convictionAt`):**
    - Point 1 uses `htfStateSeries` on the sector ETF's bars.
    - Point 2 is `sectorRsPoint` (RS20 vs SPY: dir × RS > 0 and dir × (RS − RS 5 sessions earlier) > 0).
    - Point 3 is `stp_htf_opens` = ±1, falling back to the rolling 5 / 20 version when the calendar value is null.
    - Point 4 is F28, or F25 / F22 (shorts F08 / F13), on any session from the window's signal session to D.
    - Point 5 is the chop-breakout trigger.
    - Missing data scores no point and shows as "n/a" in the with / without rows.
  - **VCP (`vcpAt`):** pivots from `zigzag(bars, 1)`, both pivots inside the range and confirmed by D − 1. Depth = (swing high − next swing low) ÷ ATR14(D). Dry-up compares the mean of D − 10 … D − 1 with `avgVolumePrior` at D − 10 (D − 30 … D − 11), strictly below.
  - **Extension:** the chop breakout and `p3k4_wyk` use their trading range's edge, `p3k4_brk` its 20-session range edge (`confirmBreakout`). Bands: < 0.25, 0.25–0.5, 0.5–1, 1–2, > 2, each upper bound inclusive. The split tables cover the watch chop breakouts (pooled), `p3k4_brk` and `p3k4_wyk`, held out (`timeSplit`, newest 30%) and full.
  - **Live keys (log only):**
    - `watch_entry_ready` follows the new rules, for directional and directionless watches alike;
    - adds `watch_trigger`, `watch_rr`, `rr_basis`, `watch_conviction`, `watch_size` (now the conviction tier), `watch_size_layer` (the P3-0k layer rule), `vcp`, `vcp_contractions` and `brk_extension_atr` (on a chop-breakout bar);
    - the live window for point 4 starts at the latest hit (`watch_last_hit`, new in `watchKeys`);
    - the entry cap and re-entry are sim-only, since live doesn't track fills.



## P3-0k3: aligned trend v2, with looser stock criteria and more sizing inputs (Chris, 2026-11-25)

**Entry triggers (Chris, 2026-11-25): "We just want inside day, U-turn and both mechanicals for entries."** That means rolling inside, rolling U-turn (butn/brutn), mech1 and mech2. EGOP and every other trigger type are excluded from P3-0k3, **and from live P3-0l `watch_entry_ready`.** That key currently takes any calendar trigger, EGOP included, and needs the same four-trigger set. Test: an EGOP-only or calendar-only inside trigger never sets `p3k3_candidate` or `watch_entry_ready`.
**Set after the first P3-0k run** (2026-11-26 12:xx UTC, INSUFFICIENT, aligned long −0.62R held out). Chris defined it from the criteria alone, before seeing that report's gate or size breakdowns. It's a new hypothesis, so a backfill KEEP is **provisional** until it's confirmed on live data. P3-0k stays as it was; this one runs beside it.

**Stock candidate (gates), for a long; shorts mirrored:**
- **MAs:** close > sma20 > sma50 > sma200 **or** close > sma50 > sma20 > sma200. Put another way, close > max(sma20, sma50) and min(sma20, sma50) > sma200. **sma10 isn't used.**
  - Reviewer's assumption: Chris restated the MA rule without slopes, so the slope requirement is dropped from the gate. A descriptive variant keeps "sma50 and sma200 rising over 5 sessions".
- **Opens:** close > the **weekly** open **or** > the **rolling 5-session** open (crypto: weekly or rolling 7). Chris, 2026-11-25.
- **Chris's named Finviz screens replace the plain Finviz base.** The stock must pass at least one screen in the trade direction on D. Each screen includes the base filter. The mapping to FINVIZ-SCREENS.md IDs was confirmed by Chris on 2026-11-25:

  | Chris's name | Long | Short (mirror) |
  |---|---|---|
  | Double Volume | F28 (relvol > 2) | F28 |
  | Above SMA20 | F26 (up ≥ 2% from open, close > sma20) | F10 (down ≥ 2%, close < sma20) |
  | New 20-Day High | F25 (up on the day, up ≥ 2% from open, new 20-day high; confirmed by Chris) | F08 (down ≥ 2% from open, new 20-day low) |
  | Month up Week up | F23 (up ≥ 2%, 4-wk and 1-wk perf up) | F12 (down ≥ 2%, 4-wk and 1-wk perf down) |
  | 20 Day Breakout 75% Volume | F22 (relvol > 0.75, up from open, new 20-day high) | F13 (relvol > 0.75, down from open, new 20-day low) |
  | Strong Stock Weak Close | F21 (down ≥ 2% from open, 4-wk up, above sma20 and sma50) | F14 (up ≥ 2% from open, 4-wk down, below sma20 and sma50) |
  | Short Interest 20-day high | F19 (short float > 20%, new 20-day high) | n/a |
  | Short Interest over 20 or 50 SMA | F18 (short float > 20%, close > sma20 and sma50) | n/a |
  | Setting up for The Mechanical | F04 (up from open, crossed above sma20, sma50 < sma20) | F03 (down from open, crossed below sma20, sma50 > sma20) |

  F18 and F19 need short float, which has no history, so they're **live only**. On the backfill, the candidate set is the other 7 screens. The report shows trades and results per screen (descriptive).
- Unchanged:
  - no earnings within 5 sessions;
  - an STP trigger. **Calendar inside and U-turn triggers are dropped** (Chris, 2026-11-25, before any P3-0k3 run). Inside, butn and brutn use the **rolling** 5/20 version only. mech1 and mech2 take their trend from the MAs, not the opens, so they're unaffected and stay in.
  - R/R ≥ 3;
  - optimal entry, with the stop ≤ 0.5 ATR beyond the nearest support.
- **The industry ETF is not part of alignment.**

- **Room to 3R, early in the leg** (Chris, 2026-11-25, added before any P3-0k3 run): "We want to be sure we are near the optimal entry, i.e. early into a developing rally."
  - Use the stock's §1f swing profile at k = 2: the last 250 sessions, ≥ 4 legs, confirmed pivots ≤ D only.
  - **Leg so far** = |entry − the lowest low since the last confirmed k = 2 swing high| ÷ ATR14(D) (shorts: the highest high since the last confirmed swing low). Corrected by Chris on 2026-11-26 after the first run; it was "|entry − the last confirmed swing low|", which measured a fresh leg from the prior leg's low.
  - **Room left** = median rally (ATR) − leg so far.
  - **Gate:** room left ≥ 3 × (entry − stop) ÷ ATR14(D). The stock's typical move has to leave room for 3R from this entry.
  - No swing profile (fewer than 4 legs) means no candidate, and it's counted.
  - This gate sits alongside the R/R ≥ 3 resistance check; it doesn't replace it.
  - Descriptive variants: the 75th-percentile rally in place of the median; without the room gate; results by `rally_used` (leg so far ÷ median rally) quintile.

**Size:** start at 1.0 and halve for each of these, with a floor of 0.25:
1. the stock's **monthly** open or **rolling 20-session** open isn't green in the trade direction (one halving if either fails);
   - **Rolling triggers (Chris chose B, 2026-11-25):** rolling inside days and U-turns already require the close beyond both the rolling 5 and rolling 20 opens to fire, so for them this input reduces to the monthly open. Mechanicals don't use the opens to trigger, so for them both the monthly and the rolling 20 count. No separate code path is needed; add a test that a rolling inside trade's size depends only on the monthly open.
2. the **sector** layer isn't aligned (the P3-0k definition, unchanged);
3. the **market** layer isn't aligned (P3-0k, 2-of-3 vote of SPY, QQQ and DIA, unchanged);
4. the **industry** layer isn't aligned (the P3-0k layer definition, used for sizing only). **No industry ETF, or no data, is neutral and doesn't halve.** In P3-0k, 429 of the 1,229 candidates (35%) had no industry data. Reviewer's default; Chris didn't object.

Then × 0.5 for an out-of-hours event within 5 sessions, still floored at 0.25. Base risk is $200.

**Building from ¼** (Chris: "I'm ok entering early at 1/4 size and building a position from there"):
- **Primary (unchanged):** adds of 50% of the current shares at +2, +4 and +6 ATR (max 3), so a ¼ start grows to 0.84 of full at most.
- **Descriptive variant, "build to layer size":** at each add level, recompute the size from that day's layers (monthly and rolling-20 opens, sector, market, industry). The add is the larger of 50% of the current shares and the shares needed to reach that size, never beyond full (1.0). The stop still moves to the size-weighted breakeven after each add. Report it next to the primary, along with the size reached at exit.

**Management:** as P3-0k (exit B, adds every 2 × ATR, max 3, the event and earnings rules). Fudge stays at 11%, with a descriptive variant at 23% on entry and stop (see the P3-0k2 sweep).

**Pre-registered, 4 comparisons**, the same shape as P3-0k:
1. `p3k3` vs all STP trades, long;
2. the same, short;
3. `p3k3` vs its after-trigger control, long;
4. the same, short.

The P3-0k KEEP rule applies, and any KEEP is marked provisional (defined after a P3-0k run).

**Descriptive:**
- gate counts, step by step;
- per named screen, and "any screen" vs the plain Finviz base;
- results by size (1 / 0.5 / 0.25) and by each sizing input separately (monthly + rolling 20 green or not; sector, market and industry aligned or not);
- the order 20 > 50 vs the order 50 > 20;
- with the slope variant;
- fudge 23%;
- stopped within 3 sessions;
- side by side with P3-0k;
- the room-left gate's count and "room gate fail" results;
- "build to layer size" vs the primary adds.

**Live keys (log-only):** `p3k3_candidate`, `p3k3_size_long`, `p3k3_size_short`, `p3k3_ma_order` (`20>50` / `50>20`).

**Required check before the run (bug suspect):** P3-0k reported **0** rolling-trigger trades among `p3k` (`aligned + optimal, rolling trigger: 0`), even though earlier runs had about 22k rolling-only triggers. Find the cause (likely the calendar/rolling dedup, or the rolling setups' type or opens fields), fix it in P3-0k as well, and add a test that a rolling-only trigger passing every gate becomes a candidate. The report prints calendar vs rolling counts at each gate.

**Tests:**
- both MA orders pass;
- sma20 = sma50 counts as one order (`>` is strict, so ties fail);
- close below either of the two MAs fails;
- the weekly-or-rolling-5 edges (either alone passes, neither fails);
- the screen gate: at least one screen in the trade direction, with F18/F19 null on the backfill;
- monthly or rolling-20 not green halves the size, and only once;
- industry affects size, never the gate; no industry data doesn't halve;
- the floor at 0.25 after 4 halvings and the event;
- crypto 7;
- look-ahead;
- room left at the 3R edge (just under vs at), no profile means no candidate, and the short mirror;
- build to layer size: an add that reaches the day's layer size, the cap at full, and the breakeven after the add.

## P3-0m: wider Yahoo options-flow coverage, log-only (Chris, 2026-11-25)
**Why:** the Yahoo options-flow source scans a fixed list of 89 large caps (`SCAN_SYMBOLS`). The universe, the P3-0k3 candidates and the watchlist's off-universe names (often small caps, where insiders show up) never get scanned, so options hits rarely line up with our candidates.

**Amendment (Chris, 2026-11-26, as built in #91):** the premise above was wrong. Since PR 1-0 options-flow has scanned the whole universe (`prep.scanSymbols`); the 89 `SCAN_SYMBOLS` were only the fallback when no universe loads, so priorities 2 and 3 were already covered and the 89 weren't scanned at all. Chris chose to re-scope and add the 89. What shipped:
- universe snapshot rows get the `opt_*` keys from this run's cached chains (no new requests);
- `watch_only` names (cap 150, `WATCH_ONLY_CAP`) are fetched for the `opt_*` keys only, with no `OPTIONS_FLOW` Signal rows;
- the 89 `SCAN_SYMBOLS` outside the universe are back in the options-flow scan and **do** create `OPTIONS_FLOW` signals, as before PR 1-0 (a scoring input, Chris's explicit choice); volume-spike still scans the universe only;
- the cap-300 priority list below is dropped;
- `opt_unusual_n` counts calls and puts meeting vol/OI ≥ 3, volume ≥ 1,000, OI ≥ 100 (OTM is a flag in `options-flow.ts`, not a filter); `opt_sweep` is unusual calls on 3+ strikes of one expiry; `opt_net_premium`, `opt_call_premium_ratio` and `opt_top_type` are null when no contract traded.

The original text follows, superseded where it conflicts with the amendment.

**Coverage, per harvest, with a priority order and a cap of 300 symbols:**
1. names on the P3-0l watchlist (universe and `watch_only`);
2. today's `p3k3_candidate` stocks and any named Finviz screen hits (§P3-0k3);
3. universe members ranked by 20-session average **dollar** volume;
4. the existing 89 `SCAN_SYMBOLS`, always included and outside the cap.

The same chain fetch, thresholds and batching as `options-flow.ts`: vol/OI ≥ 3, volume ≥ 1,000, OI ≥ 100, OTM ≥ 10%, sweep ≥ 3 strikes, batches of 5 with a 2 s delay. About 300 extra requests and 2–3 minutes. A failed ticker never stops the harvest.

**Log-only, no scoring change:**
- The expanded symbols **don't create `OPTIONS_FLOW` Signal rows**. Those feed SignalScope's scores, and the 89-symbol behaviour stays exactly as it is.
- Results are written as features on the stock's row, either the snapshot row or the `watch_only` row:
  - `opt_scanned` (true);
  - `opt_unusual_n` (contracts meeting the thresholds);
  - `opt_sweep` (bool);
  - `opt_net_premium` (calls − puts, $);
  - `opt_call_premium_ratio`;
  - `opt_top_type` (Call or Put by premium).
- Null means not scanned or failed, never 0.
- **P3-0l watchlist:** an options hit now also comes from these features (`opt_unusual_n ≥ 1`), with direction from the net premium's sign, as today. Still flagged as unreliable: the side (bought or sold) is unknown.

**Health:** `[options-ext] scanned n/m, unusual hits h, failed f, 429s r`. Warn when more than 20% fail.

**Tests:**
- the priority order and the cap;
- the 89 stay in and outside the cap;
- no Signal rows for expanded symbols;
- feature keys on the right row;
- null on failure;
- the watchlist reads `opt_unusual_n`;
- a 429 is retried with the existing backoff.

No migration, no dependency.

## P3-0o: IBKR options via a local IB Gateway (Chris, 2026-11-25). **DEFERRED: Chris will say when to start**
**Why:** Yahoo's chains carry no trade side, and Alpaca's free feed is indicative. IBKR's OPRA Top of Book is USD 1.50/month for a non-professional and gives real-time option quotes and trades for every US option exchange. With the bid and ask at each print, the side can be inferred: at or above the ask is a buy, at or below the bid is a sell, anything else is unknown.

**Setup (Chris, once; see the runbook in the PR):**
- An IB Gateway container (`ghcr.io/gnzsnz/ib-gateway:stable`) under a new compose profile, `ib`.
- **Paper login only** (`TRADING_MODE=paper`, `READ_ONLY_API=yes`), with the live account's market data shared to the paper user.
- Credentials live only in `.env`, never committed.
- **No host port:** the harvester reaches `ib-gateway:4004` on the compose network.
- **Known limit:** a paper user sharing live data gets **no data** while the live user is logged in on another device. The harvest runs at 08:30 ET (05:30 PT). The client must detect "no data" and log it, never write zeros.

**Client:**
- One TypeScript TWS-API client. The candidate is `@stoqey/ib`: **a new dependency, so Chris approves it first.**
- Per scanned name (the P3-0m list, capped at 300), for the prior session:
  - option trades with bid and ask, via historical ticks for the top contracts by volume;
  - side-classified premium.

**Features (log-only):**
- `ib_call_buy_prem`, `ib_call_sell_prem`, `ib_put_buy_prem`, `ib_put_sell_prem`, `ib_unknown_prem`;
- `ib_net_bullish_prem`: call buys + put sells − call sells − put buys;
- `ib_large_buys_n` (≥ $100k bought);
- `ib_ok` (false when no data or not connected).

The P3-0l watchlist's options hit and direction switch to `ib_net_bullish_prem` when `ib_ok`, and fall back to Yahoo otherwise.

**Health:** `[ib] connected, n/m names with data, no-data reason`. Warn when not connected for 2 runs.

**Tests:**
- side classification at bid, ask and mid;
- a no-data session gives null, not 0;
- not connected skips with a warning and doesn't stop the harvest;
- the watchlist falls back to Yahoo.

**No orders, ever:** read-only API, paper mode, and no order code in the client.

## P3-0p: congress trades from the House Clerk, official and free (Chris, 2026-11-25)
**Why:** Capitol Trades hit 429s on day 1. The House Clerk publishes every member's disclosures, with yearly downloads from 2008 onward.

**Source:**
- The yearly ZIP index (XML) of filings from `disclosures-clerk.house.gov`. Filter to Periodic Transaction Reports (PTRs).
- For each new PTR, fetch its PDF and parse the transactions: asset, ticker, type (purchase, sale or exchange), date, amount range, owner.
- The PDFs vary: unparsed lines are logged and counted, never guessed.
- A Senate eFD source is a follow-up, out of scope here.

**Timing:** the signal date is the PTR's **filing date**, mapped to the next session, not the transaction date (members have up to 45 days to file).

**History:** backfill 2 years, cached raw under `scripts/output/house-ptr/`, at ≤ 2 req/s.

**Features:** `cong_buy_n_30d`, `cong_buy_amt_mid_30d` (range midpoints), `cong_sell_n_30d`, `cong_members_30d`. Log-only.

The P3-0l congress hit uses these. Capitol Trades stays as a fallback, with a health line comparing the two.

**Tests:**
- an index XML fixture;
- 2 PTR PDF fixtures: a clean table, and a messy one with unparsed lines counted;
- filing-date mapping;
- ticker extraction;
- amount-range midpoints.

**As built (P3-0p PR):**
- **PDF text:** `unpdf` 1.9.1 (pdf.js, pure JS), approved by Chris on 2026-11-26: the newest release whose engines allow Node 22 (2.x needs Node ≥ 24; CI and the images run 22).
- **Paper filings:** scanned paper PTRs (DocIDs not starting with 2; 66 of 515 PTRs in 2025) have no text layer. They're counted and never OCR'd.
- **Unparsed rows:** a row split by a page break (its "(TICKER) [ST]" lands after the repeated table header) is counted as unparsed. In a 55-filing sample from 2025–26 this was 7 of 676 transaction lines (1%).
- **Signal session:** the first session strictly after the filing date. The index has no filing time.
- **Ticker rows:**
  - only rows with a ticker become events;
  - bonds, Treasuries, funds and LLCs have no ticker, so they're counted in the coverage line but produce no event;
  - share classes are normalised (BRK.B → BRK-B).
- **Window:** `cong_*_30d` covers 30 calendar days.
- **`cong_members_30d`:** distinct members with a purchase or sale in the window.
- **P3-0l congress hits:** purchases filed on or after the last completed session, direction bullish. Capitol Trades hits are used only when the House source fails this run. Capitol Trades still creates its own `CONGRESS` signals, unchanged.
- **Health lines:**
  - `[house-ptr] N PTRs (paper, failed); transactions parsed (with a ticker), unparsed`;
  - `[house-ptr] new purchase tickers: House Clerk a, Capitol Trades b, both c`.
- **Live cost:**
  - one index ZIP per harvest (about 70 KB);
  - the new PTR PDFs from the last 45 days, at ≤ 2 requests per second;
  - parses are cached under `scripts/output/house-ptr/`, bind-mounted into the harvester.

## P3-0q: Reddit mentions from ApeWisdom (Chris, 2026-11-25)
**Why:** direct Reddit scraping was DNS-blocked and is fragile. ApeWisdom offers a free public REST API with no authentication (rate-limited) for Reddit and 4chan mention counts.

**Source:** the ApeWisdom public API, per filter (`all-stocks`, `wallstreetbets`, `all-crypto`). Mentions, upvotes, rank, and the mentions 24 h ago. One harvest call per filter, paged.

**Verify first:** one review says programmatic access is a paid tier. The builder tests the free endpoint, and if it needs a key, stops and reports back. No key is to be bought without Chris.

**Features:**
- `aw_mentions`, `aw_mentions_24h_ago`, `aw_rank`;
- `aw_spike`: mentions ≥ 3 × 24 h ago and ≥ 20 mentions.

The P3-0l Reddit hit uses `aw_spike`, and the existing Reddit scraper becomes the fallback.

**History:** none beyond the API's window, so this is live-only.

**Tests:** a fixture response, the spike rule at its edge, pagination, a rate-limit backoff, and missing gives null.

**As built (P3-0q PR):**
- **Access check (2026-11-26):** the free endpoint needs no key. `all-stocks` returned 847 tickers over 9 pages, `wallstreetbets` 669 over 7, and `all-crypto` 146 over 2. No rate-limit headers are sent. Requests are paced at 1 per second, and 429s and 5xx responses back off with the shared retry.
- **Null 24 h-ago counts:** `mentions_24h_ago` is null for tickers that weren't ranked a day earlier (147 of 847). The key stays null, but the spike rule counts it as 0, so a new name with 20 or more mentions is a spike.
- **Missing values:**
  - a ticker not on the list gets null `aw_*` keys;
  - a failed filter leaves the keys off the rows;
  - a later page that fails keeps the pages already read.
- **Rows:**
  - stock rows read `all-stocks`, plus an extra key, `aw_wsb_mentions`, from r/wallstreetbets;
  - crypto rows read `all-crypto` (BTC.X → BTC-USD);
  - share classes are dashed.
- **P3-0l Reddit hits:** `aw_spike` tickers from `all-stocks`, with no direction (as before). The Reddit scraper's hits are used only when `all-stocks` fails. The scraper's `REDDIT` signals are unchanged.
- **Health line:** `[apewisdom] all-stocks n (pages), wallstreetbets …, all-crypto …; spikes s; Reddit scraper tickers r, both k`. It warns when a filter fails.

## P3-0n: free history backfills for insider buys and short interest (Chris, 2026-11-25)
**Why:** insider buys and short interest are live-only today, so the smart-money track (P3-0l) and screens F18/F19 can't be tested for 6 months. These are free official sources with history.

**1. SEC EDGAR Form 4: insider transactions, 2 years**
- **Source:** the per-company submissions JSON (already used by P3-0i3), then each Form 4 XML. The same `SEC_USER_AGENT`, ≤ 8 req/s, and a raw-file cache under `scripts/output/edgar-form4/`, so reruns are free.
- **Parse:** the filer's role (officer, director, 10% owner), transaction code, shares, price, and the acquired/disposed flag.
  - **Open-market buys are code `P`. Sales are `S`.** Grants, options exercises, gifts and the like are kept but tagged non-signal.
  - Amendments (4/A) replace the original.
- **Timing:** the signal date is the **filing** acceptance time, mapped to a session like P3-0i3 (after 16:00 ET → next session), never the transaction date. Otherwise it's look-ahead, because insiders have up to 2 business days to file.
- **Features per stock-day (backfill and live):**
  - `ins_buy_n_30d`, `ins_buy_usd_30d`, `ins_buyers_30d` (distinct insiders);
  - `ins_cluster` (≥ 2 distinct insiders buying within 10 sessions);
  - `ins_officer_buy` (bool);
  - `ins_sell_usd_30d`.
- **The live** OpenInsider/EDGAR source keeps running. A health line compares the two, as the count of P-code buys each found that day.

**2. FINRA equity short interest, 2 years**
- **Source:** FINRA's published short interest files, twice a month. Each settlement date has a known **publication** date, about 7 business days later, and the data is used only from that date.
- **Features:**
  - `si_shares`;
  - `si_pct_float`: shares ÷ float, using float from Yahoo's current profile, so it's an approximation, flagged;
  - `si_days_to_cover` (shares ÷ avg daily volume);
  - `si_change_pct` (vs the prior report);
  - `si_high` (`si_pct_float` > 20%, the Finviz `sh_short_high` threshold).
- **Backfills F18/F19:** with `si_high` historical, those two screens become testable on the backfill. They're descriptive until pre-registered.

**3. FINRA Reg SHO daily short-sale volume**
- **Source:** FINRA's daily short-sale volume files (CNMS, consolidated), free with history.
- **Features:** `sv_ratio` (short volume ÷ total volume), `sv_ratio_20d` (20-session mean), `sv_z` (today vs 20 sessions).
- **Caveat in the docs:** daily short volume includes market-maker hedging. It isn't short interest, and it's logged only as a crowding input.

**Everything is log-only and descriptive.** No score, stage or label changes, and no new pre-registered comparisons. Any test on these comes as its own pre-registered item after the backfill exists. New files go in the cache folders, with no migration if the features ride on existing snapshot rows. If a table is needed, it's additive only, and the migration SQL is shown in the PR.

**Tests (fixtures, no network):**
- Form 4 XML parse, P vs S vs A codes, a 4/A replacing the original;
- filing-time session mapping;
- the cluster rule at the 10-session edge;
- the FINRA publication-date rule (not usable before publication);
- `si_pct_float` null without float;
- the short-volume ratio and z-score;
- look-ahead.

**Run (NAS):** `scripts/backfill-form4.ts`, `scripts/backfill-finra.ts`. One-time, then live daily.

**As built (#P3-0n PR):** choices the spec left open, all on the conservative side.
- **Form 4 joint filings:** an insider and their fund reporting the same shares count as one buyer (the first reporting owner, with every owner's role), so a joint filing can't fake a cluster or double the dollars.
- **4/A:** it replaces the original (same owners and period of report, filed on its `dateOfOriginalSubmission`), and the amended rows take the **4/A's** acceptance session. A correction is never back-dated.
- **Windows:**
  - the `_30d` keys use 30 calendar days of signal sessions;
  - `ins_buy_n_30d` counts buys per filing, not per row;
  - `ins_cluster` uses the 10 sessions ending on the row's session.
- **Short interest:**
  - FINRA has no file listing, so each half-month's settlement is found by trying the 11th–15th and the month's last 5 weekdays, newest first;
  - a report is used from the 7th session after settlement, which matches FINRA's published dates (2024-11-15 → 2024-11-26);
  - `si_change_pct` uses the file's own previous-report column;
  - `si_pct_float` divides by Yahoo's current float from `scripts/output/finra/floats.json`, written by `backfill-finra.ts`; rerun with `--refresh-floats` to update it;
  - an extra key, `si_settlement`, records which report a row used.
- **Short volume:** `sv_ratio_20d` and `sv_z` use the 20 sessions **before** the row (today never enters its own baseline), and need at least 15 of them with data.
- **Caches:**
  - raw files are gzipped in `scripts/output/edgar-form4/` and `scripts/output/finra/raw/`, bind-mounted into the harvester so live and backfill share them;
  - per-symbol backfill output goes to `scripts/output/backfill-form4/` and `scripts/output/backfill-finra/`.
- **Live cost per harvest:**
  - one SEC ticker map;
  - one submissions JSON per universe issuer (≤ 8/s, about 75 s for 600 issuers), plus each new Form 4 XML;
  - one new short-volume file;
  - a few short-interest probes.

## OPS-1: harvest dead-man's switch (Chris, 2026-11-26)
**Why:** a failed or skipped harvest is silent until someone looks. An external check alerts Chris's phone when no successful harvest has arrived by its deadline.

**Service:** healthchecks.io, free tier, or any server with the same ping API (Uptime Kuma push monitors work too). Chris creates the check: a daily schedule, `CRON_TZ=America/New_York`, `30 8 * * 1-5`, with a 1-hour grace period.

**Harvester (`run-harvest-remote.ts`):**
- New optional env `HEALTHCHECK_URL`. If it's unset, nothing happens: no warning spam, one info line at startup.
- `GET {url}/start` when the run begins, `GET {url}` on success, and `GET {url}/fail` when the run throws or the health report has a FAIL-level flag. Each request has a 10 s timeout, and a ping failure only logs a warning; it never fails the harvest.
- Each ping carries a short body (≤ 2 KB): the health report's summary lines, so the alert says what broke.
- Never put secrets in the body. The URL itself is a secret: it lives in `.env`, is never logged in full (print host only), and is never committed.

**Tests (no network, injected fetch):**
- unset → no calls;
- start + success;
- a throw → `/fail` is sent and the original error is rethrown;
- a ping timeout doesn't fail the run;
- the body is trimmed to 2 KB;
- the URL isn't printed in full.

No migration, no dependency.

## P3-0i2b: persistent bar store for the live swing keys (Chris chose option D, 2026-11-25)
The live swing profiles need 250 sessions, but the harvest chart has about 63. Keep a local daily-bar history on the NAS: seed it once from the backfill cache, then append each harvest's chart. That adds no requests in steady state.

**Store**
- One JSON file per symbol, in the same format as `scripts/output/backfill-bars`, at `data/bar-store/<symbol>.json`.
- Bind-mount it into the harvester: `./data/bar-store:/app/data/bar-store` in `docker-compose.yml`. Add `data/` to `.gitignore`. Show the compose diff in the PR body.
- Keep the last **600 sessions**.

**Seed**
- `scripts/seed-bar-store.ts` copies `scripts/output/backfill-bars/*.json` into the store. It skips symbols already present, so it's safe to rerun. Run it once on the NAS.

**Append (each harvest, after the chart fetch)**
- Merge the chart bars by date, keeping **completed sessions only**: dates before the run's session date. The harvest runs before the open, so the newest bar is yesterday's.
- A date in both the store and the chart takes the chart's values.
- **Split and dividend check:** on dates in both, if any close differs by more than 1%, Yahoo has re-adjusted the history. Fetch a 2-year chart for that symbol and rewrite its file. That's one request, and rare.
- **New universe members with no file:** fetch a 2-year chart once. That's a few dozen requests on weekly rebuild days.
- A failed write or fetch logs a warning and never stops the harvest.

**Live swing keys**
- `swing_k*` from P3-0i2 read the store's bars plus this run's chart, deduped by date and causal (≤ D).
- Indicators that only need 63 bars keep using the chart alone, so they stay identical to the backfill.

**Health line**
- `[bar-store] n/m members with ≥250 sessions, x re-adjusted, y seeded new, z write errors`.
- Warn when fewer than 80% of members have ≥250 sessions.

**Tests (fixtures, no network)**
- merge and dedupe;
- an unfinished day isn't stored;
- the 600-session cap;
- the 1% mismatch triggers a refetch, the rewrite replaces the file, and the stub fetch is called once;
- a new member triggers one fetch;
- a write error keeps the harvest going;
- swing keys turn non-null once the store has ≥250 sessions with ≥4 legs;
- look-ahead: a stored bar dated after D is ignored.

No migration and no dependency.

## P3-0i3: historical earnings dates from SEC EDGAR (Chris, 2026-11-25)

**Why:** EGOP needs earnings dates, and the backfill has none. Yahoo gives only the next date. The NAS can't use TradingView (no API, and its terms forbid it). SEC EDGAR is free and complete: a US company's earnings release is furnished on **Form 8-K, Item 2.02** ("Results of Operations"), usually the same day or the next.

Branch `plan/p3-0i3-edgar-earnings`.

1. **Source:**
   - `https://data.sec.gov/submissions/CIK##########.json` per company (plus the `filings.files[]` older pages when 2 years need them).
   - Take the rows where `form == "8-K"` and `items` contains `2.02`. Record `filingDate` and `acceptanceDateTime`.
   - Ticker → CIK comes from `https://www.sec.gov/files/company_tickers.json`.
   - Use `SEC_USER_AGENT`, stay ≤ 8 requests per second, cache per CIK on disk, and use the shared retry helper.
2. **Before or after the open:** an acceptance time before 09:30 ET means the release came before the open, so the gap is that day. At or after 16:00 ET, the gap is the next session. Anything in between counts as during the session and is flagged. **During-session releases are excluded from EGOP** (Chris answered this open question from #74 on 2026-11-25 at 13:51 PT, after the first EGOP backfill run (13:31 PT). It's a definition fix: EGOP trades the opening gap, and a release during the session can't produce one. It wasn't chosen on results.) The P3-0j earnings gate and exit rule still use them.
3. **Output:** a per-ticker list of earnings sessions, written next to the backfill bar cache (`scripts/output/backfill-earnings/`). `simulate-stp` feeds it to `computeStp` as `earningsTs`, so EGOP can fire on the backfill.
4. **Coverage:** foreign filers (20-F / 6-K) and some ADRs don't file 8-K 2.02. Report the share of the universe with earnings dates, and leave the others null. Don't guess.
5. **Tests:** saved fixtures for the submissions JSON and the ticker map; parsing item lists; the before/after-open mapping across DST; older pages; a missing CIK.
6. **Live use, optional and log only:** keep Yahoo's next date for `days_to_earnings`, and add `last_earnings_session` from EDGAR to the features.

After it merges, rerun `simulate-stp`. The EGOP groups then get real trades.

## P3-0e: liquid crypto universe, log only (Chris, 2026-11-24)

**Goal:** test whether bar features and STP carry over to liquid crypto, as a separate dataset. Insider, Congress, earnings, sector and options features don't exist for crypto, and none are faked.

Branch `plan/p3-0e-crypto-universe`.

1. **Weekly crypto universe**, rebuilt alongside the stock universe.
   - **Source:** CoinGecko's free `/coins/markets` (vs_currency=usd, order=market_cap_desc, per_page=250, pages 1–2), giving the top 500 candidates.
     - Respect the free rate limit: pace about 3 s between pages, plus retry.
     - An optional `COINGECKO_API_KEY` (demo key) is sent as `x-cg-demo-api-key` when it's set.
     - Save a real response from the NAS as a fixture before writing the parser.
   - **Exclude:** stablecoins, wrapped tokens, staked or liquid-staking tokens, and exchange IOUs. Use CoinGecko categories where the response has them, plus a short explicit denylist in code (USDT, USDC, DAI, FDUSD, USDe, TUSD, PYUSD, WBTC, WETH, stETH, wstETH, cbBTC, weETH and so on). Log every exclusion with its reason.
   - **Map** each token to a Yahoo symbol (`<SYMBOL>-USD`). Drop any token whose Yahoo chart is missing, stale (last bar more than 2 days old), or for a different asset. Check the name or price against CoinGecko's price within ±5%, and log mismatches.
   - **Filters:** reuse the stock rules where they make sense.
     - Market cap ≥ $500M.
     - 20-day median dollar volume ≥ $25M, from the Yahoo bars, not CoinGecko's volume.
     - ATR% ≥ 3% or HV20 ≥ 40%.
     - There's no price floor and no options-listed rule.
   - **Expected size:** about 100–200 members. Print the real number.
1b. **Provider choice (Chris, 2026-11-24): CoinGecko or CoinMarketCap.** Both keys are in the NAS `.env`.
   - `CRYPTO_UNIVERSE_PROVIDER` = `coingecko` or `coinmarketcap`, default `coingecko`.
   - Keys:
     - `COINGECKO_API_KEY`, a demo key, sent as `x-cg-demo-api-key`.
     - `COINMARKETCAP_API_KEY`, sent as `X-CMC_PRO_API_KEY` to `/v1/cryptocurrency/listings/latest?limit=500&convert=USD`.
     - If Chris used different variable names in `.env`, use his names and document them in `.env.example`.
   - **Fallback:** if the chosen provider fails after retries, use the other one when its key is set, and log `[crypto-universe] provider=<x> (fallback from <y>)`.
   - **One normalized shape** feeds the rest of the pipeline: `{ id, symbol, name, marketCap, price, tags[] }`.
     - Tags for exclusions come from CMC `tags` (`stablecoin`, `wrapped-tokens`, and the staking or liquid-staking tags) or from CoinGecko categories, plus the explicit denylist.
     - Store the provider's id in `coingeckoId` for CoinGecko; for CMC, store `cmc:<id>` in the same field. No extra column.
   - Save a real response from **both** providers on the NAS as fixtures before writing either parser.
   - **Tests:** each parser, both directions of the fallback, and exclusions working the same on both fixtures.
2. **Additive migration:**
   - Add `assetClass` (TEXT, nullable, default null) to `UniverseMember` and `UniverseSnapshot`. Null means a stock, for older rows; new rows write `"stock"` or `"crypto"`.
   - Add `coingeckoId` (nullable) on `UniverseMember`.
   - Show the SQL.
3. **Daily features:** crypto members go through the existing bar-feature and STP code on daily bars.
   - Yahoo crypto daily bars run 00:00–24:00 UTC, 7 days a week. Treat a bar as complete only once its UTC day has ended.
   - STP's weekly and monthly opens use the UTC Monday 00:00 bar and the first UTC day of the month.
   - `spy_*` and `rs_vs_spy_*` become `btc_*` and `rs_vs_btc_*` for crypto rows. Don't compute a SPY comparison on crypto.
   - The regime stays stock-only.
4. **Snapshot:** crypto rows are written to `UniverseSnapshot` with `assetClass: "crypto"`.
   - `sessionDate` is the UTC date.
   - Weekend bars exist, but the harvest runs on weekdays only. Each Monday row describes Sunday's bar; Saturday's and Sunday's own bars aren't stored. Document this.
   - Don't change the cron.
5. **Harness:** `--dataset crypto`.
   - Outcomes are the token's own later snapshots, keyed by `sessionDate`.
     - The 1-, 3- and 7-day horizons count snapshot sessions, which are weekdays, so the dataset's calendar matches its rows.
     - Write that definition into the pre-registration.
   - The benchmark is BTC, from the BTC row.
   - Same split, folds, verdict rules and look-ahead refusal as the stock datasets. Reported separately and never pooled.
   - Add its candidate keys and comparison count to `docs/PHASE3-PREREG.md` before any real run.
6. **Health report:** a crypto line with member count, rows per snapshot and feature null rates.
7. **Tests:**
   - the exclusion list;
   - the CoinGecko-to-Yahoo mapping, including a mismatch;
   - liquidity filters on fixture bars;
   - UTC day completion;
   - weekly and monthly opens across a weekend;
   - the BTC benchmark;
   - the harness look-ahead refusal on crypto rows.

Log only: no score, stage, label or recommendation reads crypto rows, and crypto never enters `ValidatedTicker`. No new dependencies.

## P3-0f: macro context fields, log only (Chris, 2026-11-24)

Scan-level fields, stored in `Scan.regimeFeatures` under a `macro` key, so no migration is needed. That makes them one value per day: they're for conditioning other features in Phase 3+, and they can't be tested alone before about 6–12 months of data.

Branch `plan/p3-0f-macro-context`.

1. **New Yahoo daily charts**, through the existing chart cache and retry. Verify each symbol on the NAS and save fixtures first.
   - `DX-Y.NYB`, the US dollar index. Fall back to `UUP` if that returns no data.
   - `HYG` and `LQD`, high-yield and investment-grade corporate bonds.
   - `^TNX` and `^IRX`, the 10-year and 13-week Treasury yields. Note the scale Yahoo quotes them in, and document it.
   - `BTC-USD`, if P3-0e hasn't already loaded it.
   - GLD and DBB are already fetched for sector rotation. Reuse those bars.
2. **Fields**, all computed on completed bars only:
   - `dxy_close`, `dxy_return_20d`, `dxy_vs_sma50`
   - `credit_ratio` (HYG/LQD close) and `credit_ratio_change_20d`. A rising ratio means spreads are tightening, a risk-on sign.
   - `yield_10y`, `yield_3m`, `curve_10y_3m` (in percentage points) and `curve_change_20d`
   - `copper_gold_ratio` (DBB/GLD) and `copper_gold_change_20d`
   - `btc_return_20d` and `btc_vs_sma50`
   - `macro_bar_date`, the latest common completed session
3. **Missing data:** a failed series gives null fields and a warning. It never fails the harvest.
4. **Health report:** add the `macro` keys to the scan-level section.
5. **Harness:** expose the `macro.*` keys to the universe and crypto datasets as **conditioning columns only**. Don't add them to the pre-registered candidate list now; a later pre-registration update adds them once there are 6+ months of scans.
6. **Tests:** real fixtures for each symbol, exact values on synthetic bars, a missing series gives null, and the yield-scale handling.

Log only. No score, stage or label changes. No new dependencies.

## Not in scope
- Changing any rule or score. That's Phase 3 proper, one PR per rule, after the harness runs on real data.
- 2d (paid options flow). It's decided by the harness results.

## 22z: forward tests F1 / F2 (as built)

Spec: PHASE3-PREREG "Forward tests F1 and F2" (Chris, 2026-11-30).
- **Code:** `src/lib/eval/forward-sim.ts` holds the populations, the F2 variant, evaluation and report. `scripts/forward-run.ts` is the runner. `simulate-aligned --forward` and `--stop05-backfill` hand off to it before any other code runs, so the normal run is unchanged: its trades CSV is byte-identical before and after on the 2-year sample, SHA-256 `fd28e054…`.
- **`--forward`:**
  - Bars come from the live bar store (`BAR_STORE_DIR`, default `data/bar-store`), stocks only: the layer ETFs, SPY and RSP are excluded. Triggers are dated from 2026-12-01 to the last stored session.
  - Earnings dates come from `scripts/output/backfill-earnings`, so rerun `backfill-earnings` before a forward look to pick up new dates.
  - `--from` overrides the start for a dry look only, and prints a warning that the look isn't a forward-test result.
  - Writes `scripts/output/forward-<date>.md` and `-trades.csv`. No experiment-log row and no other population.
- **`--stop05-backfill --years 5`:** the one descriptive F2 run on the frozen backfill (`fwd_all` and `fwd_stop05`). Writes `scripts/output/stop05-backfill-<date>.md`, labelled DESCRIPTIVE, with no verdict.
- **Populations:** all of them use the P3-0k3 trigger set (`p3kCandidates` with `p3k3Trigger`, as `p3k3_all`) with no gates. Earnings within 5 sessions are excluded (unknown earnings are kept). Stop entry, exit B with the event and earnings rules, a fixed size of 1.0, and after-trigger controls.
  - `fwd_butn_long` (F1): butn, long.
  - `fwd_all`: every trigger, both directions.
  - `fwd_stop05` (F2): the same candidates with the stop moved 0.5 × ATR14(D) further out. Shares follow from the fixed dollar risk, so the dollar risk is unchanged; a missing ATR14(D) means no variant.
- **F2's 3R trail trigger** (PHASE3-PREREG clarification, 2026-11-30) stays at exit B's price, 3 × the original (narrower) risk from the entry. Each variant candidate carries `trailRisk` (the original entry − stop), passed through the new optional `ExitExtras.trailRisk`; unset, every other run uses the trade's own risk as before.
- **Matured trades only** (clarification, 2026-11-30): a forward look counts triggers dated at least `EXIT_B_CAP` (60) sessions before its last bar (`maturedThrough`). Newer ones are listed as maturing and count toward nothing: not the tables, not the verdicts, not the 150 minimum. The backfill run counts every trade.
- **Earnings coverage end:** EDGAR dates arrive only once the 8-K is filed, so the forward report prints the coverage end beside the last bar. It warns (console and report) when the coverage end is older than the last bar or unknown, and also when under 80% of forward symbols have a file.
  - The coverage end is the oldest `filingsFetchedAt` among the earnings files, not `builtAt`: a rerun served from the raw cache stamps `builtAt` with the run time even though its filings are old.
  - `backfill-earnings` records `filingsFetchedAt` per symbol through `trackedEarningsCache` (`history-fs.ts`): the oldest fetch time among the issuer's `CIK…` submissions files used, which is a cached file's modification time, or now for a fresh fetch.
  - A file written before this fix has no fetch time, so it counts as unknown and warns.
  - **Before each forward look, run `backfill-earnings --refresh`.**
- **Evaluation:**
  - F1: net exp > 0 and above its control, in the whole window and both halves.
  - F2: pairs of (variant R − exit B R) matched on symbol, trigger date, direction and type. The mean must be > 0 whole, in both halves, for longs and for shorts.
  - Halves are split by trigger date, with an odd middle trade going to the first half.
  - Below 150 trades / pairs or 3 calendar months since 2026-12-01 the result is INTERIM and can't KEEP. The report counts unpaired trades.

## 23a: trade path columns (as built, log only)

- **Function:** `tradePath` in `stp-sim.ts` fills a new optional `Trade.path`. Both trade builders call it: the P3-0i `simulate-stp` sim and `simulateFunnelSymbol` (P3-0j / P3-0k / watch / forward). Six columns are appended at the end of both trades CSVs:
  - `atr_entry`: ATR14 at D.
  - `risk_atr`: initial risk ÷ ATR14.
  - `mfe_r` / `mae_r`: the best and worst excursion from the fill, over whole bars from the fill bar through the exit bar.
  - `bars_to_mfe`.
  - `post_stop_mfe_r_10`: for `stop`, `stop_gap` and `be_stop` exits only, the best favourable excursion from the original fill over the 10 sessions after the exit bar; null when fewer than 10 sessions remain. This is a hindsight column that never feeds a rule.
- **The R unit** is the trade's own `risk`, the same as `r_net`. On the pullback arm that is the planned entry − stop while the fill is lower, so a stop-out there shows an MAE above −1R.
- **Proof of no change:** on the 2-year sample used for 22y, the first 36 columns of the new trades CSV (every original column, `r_net` and `exit_reason` included, and therefore every population count) are byte-identical to the frozen b835d8b run.

## 23b: vault backfill 2016-12-01 to 2021-11-30 (as built)

Spec: PHASE3-PREREG "Research protocol" (Chris, 2026-11-30).
- **Window helper:** `vaultWindowArg` (`backfill.ts`) reads `--from YYYY-MM-DD --to YYYY-MM-DD`; it needs both, in order.
  - Sessions run from `from` to `to` inclusive.
  - Charts are fetched from `from` − 300 warm-up days (`--warmup-days`) to `to` + 120 days, so trades near `to` can exit. No trigger falls after `to`.
  - `outputRoot` is `scripts/output/vault` with a window and `scripts/output` without one. Without the flags every path and date is exactly as before.
- **Per script:**
  - `backfill-snapshot`: chart cache only (`vault/backfill-bars`). **No DB rows**: backfill rows would feed the Phase 3 feature report, which would open vault data.
  - `simulate-stp`: fetches the ETFs into `vault/backfill-etf-bars`, then stops. No simulation, report or log row.
  - `backfill-earnings`: `vault/backfill-earnings` (raw JSON under it).
  - `backfill-form4`: `vault/backfill-form4` with its own raw cache `vault/edgar-form4`.
  - `backfill-finra`: `vault/backfill-finra` with raw files and floats in `vault/finra`. Short interest is fetched to `--to`, not today.
  - `backfill-house-ptr`: `vault/backfill-house-ptr` with its own raw cache `vault/house-ptr`. PTRs filed from `from` − 45 days to `to`; past-year indexes aren't refetched.
  - `simulate-aligned`: with `--from` / `--to` it **refuses before reading anything**. The protocol allows vault data only in a vault run that prints the candidates in its `--candidates` file, and that runner isn't defined yet. (23v built it: `--vault --candidates <file>`; `--from` / `--to` without it still refuse.)
- **Floats and the universe:** both are today's (current members, current Yahoo floats), as in the 5-year backfill. That survivorship is why a vault KEEP goes forward as a paper test.

## 23c: exploration E1, earlier breakeven + one re-entry (as built)

Spec: docs/WORKFLOW.md 23c (Chris, 2026-11-30). Exploration on the 5-year backfill under PHASE3-PREREG "Research protocol".
- **Run:** `simulate-aligned --years 5 --explore e1`. It first appends six `pending` rows (BE1, BE2, BE3, BE1R, BE2R, BE3R) to `scripts/backtesting-experiments.md`, then simulates only `p3k3_all` (P3-0k3 triggers and v2 size, stop entry, exit B with the event and earnings rules) under exit B and each variant, and writes `scripts/output/explore-e1-<date>.md` and `-trades.csv` (the funnel columns plus `reentry_of`). No other population, report or log row is produced in this mode.
- **Breakeven (`ExitExtras.be`):** the stop moves to the fill price from the next bar and never loosens. BE1 is a close ≥ fill + 1R; BE2 is a high ≥ fill + 1 × ATR14(D); BE3 is the close of the 3rd session after the fill bar beyond the fill. Shorts are mirrored. A later stop hit exits as `be_stop`, or as `stop_gap` on a gap through it. The matched controls use the same rule.
- **Re-entry (R variants):** after a first trade exits `be_stop`, `stop` or `stop_gap`, the first later trigger in the same direction, dated 0 to 10 sessions after the exit bar, that passes both conditions: the HTF state (`htfStateSeries`, P3-0k4) at the trigger equals the direction, and the trigger close is beyond the first trade's original initial stop. A trigger that fails the conditions trades as its own setup, as under exit B. One re-entry per setup; a re-entry is never re-entered. Same size rule, same BE rule.
- **Scoring:** a setup's R is the first trade plus its re-entry. Each variant is paired with exit B's trade on the first trade's key (symbol, trigger date, direction, type), plus, for a setup with a re-entry, exit B's own trade on the re-entry trigger when exit B took it (#130 review). The report also gives total R and R per month over every trade of exit B and of each variant, on the same window and candidate set: the system-level comparison. The butn long subset is chosen by the first trade, so a re-entry can be any trigger type. Halves split at the middle session of the window; the newest 30% uses the exit-B trigger dates. The promotion bar counts setups and compares them with the summed matched controls.
- **Proof of no change:** on the 2-year sample, the default run's trades CSV is byte-identical to the 23a head (6d1daee), so exit B, F1, F2 and every population are unchanged.

## 23d: exploration E2, move detector variants (as built)

Spec: docs/WORKFLOW.md 23d (Chris, 2026-11-30). Exploration on the 5-year backfill under PHASE3-PREREG "Research protocol".
- **Run:** `simulate-aligned --years 5 --explore e2`. It first appends six `pending` rows to `scripts/backtesting-experiments.md`: E2a, E2b and E2c, each × base 1 and base 2. Then it runs the primary detector (the reference) and the three variants, and writes `scripts/output/explore-e2-<date>.md` and `-trades.csv`. No other population, report or log row is produced in this mode.
- **Detector options (`MoveOptions`, absent = primary):**
  - `pullbackPauses` (E2a): the U-turn, saturation, mX/pmX, failed-breakout, distribution and exhaustion rules never end a move. A bar where any of them fires adds one pause warning. An armed mX/pmX level, a distribution level and an exhaustion bar stop are used up when they log; a failed breakout logs once per move. The move ends only on structure, with no 20 SMA condition, or on the weekly HTF close.
  - `htfStart: false` (E2b): an HTF flip doesn't start a move. Daily starts still need the HTF state, and keep the HTF anchor.
  - E2c sets both.
- **Bases:**
  - Base 1: `p3k4` with every existing P3-0k4 gate, `p3k4SimOptions`.
  - Base 2: the move gate alone on every `p3k3_all` trigger: no earnings ≤ 5, the close outside an active trading range, and `move.pass` (active, profile, pauses so far 1 or 2, move used ≤ 0.5), at the P3-0k3 v2 size.
  - The Livermore leaders rule keeps its primary-detector pass 1.
- **Report:**
  - per detector: the profile, start and end mixes, gate-by-gate counts for both bases, and the SPY moves from 2025-11;
  - per base: trades against matched controls whole, by half (at the middle session), for the newest 30% (the last 30% of sessions, one cut for all), and long and short;
  - total R and R per month;
  - the promotion-bar check for each try;
  - the pauses-so-far and move-used breakdowns.
- **Proof of no change:** on the 2-year sample, the default run's trades CSV is byte-identical to the 23c head. The `primary` rows of the E2 report reproduce the main run's P3-0k4 profile and gate counts.

## 23e: research universe and base screen (as built)

Spec: docs/WORKFLOW.md 23e and PHASE3-PREREG "Research universe" (Chris, 2026-12-01), with the #139 review. Research datasets only. The live harvest universe (PR 1-0), `stp-live` keys and `finviz_base` are unchanged.
- **Base screen:** `finviz-screens.ts` has a `ScreenBase` config.
  - `LIVE_SCREEN_BASE` (> 2M, > $1.50, no price floor) is the default for `screensOn` and `moveInputs`, so live callers are untouched.
  - `RESEARCH_SCREEN_BASE` is close ≥ $5, 63-session average volume ≥ 1M (D excluded) and **ATR14 ≥ $1.00**, all inclusive. Every `src/lib/eval` caller uses it through `researchScreensOn`, and `simulate-aligned` passes it to `moveInputs`. Every named screen requires the base.
- **Per-trade gate (#139 review):** on research datasets (`FunnelContext.researchBase`, set by `simulate-aligned` and `simulate-funnel`), every candidate needs the research base to pass on its trigger bar, or it isn't simulated (`counts.baseSkip`).
  - Every matched control's day needs the same.
  - The P3-0k3 fudge sweep filters its members the same way.
  - Forward runs (F1 / F2, live bar store) set no base, so they're unchanged.
- **Headline and split:**
  - The base admits ATR ≥ $1.00. Headline results (every verdict and table in the aligned report, and the E1 / E2 tables) use trades with ATR14 at D ≥ $1.50 (`atr_ge_1_50`, Chris's primary cutoff).
  - The $1.00–$1.50 slice is a split: a per-population table at the end of the aligned report, a split subset in E1, and a split table per base in E2.
  - The trades CSV keeps every trade.
- **Symbol list:** `scripts/research-universe.ts` (`--years 5`, or `--from` / `--to` for the vault) does the following:
  - reads the Nasdaq Trader directory, keeping NYSE / Nasdaq / NYSE American common stock. `parseNasdaqTraded` drops ETFs, warrants, units, rights, preferreds, notes and test issues; `researchDirectory` also drops funds and the other venues;
  - fetches charts it doesn't have into `<root>/directory-bars/`;
  - keeps the symbols that pass the base on ≥ 1 session in the window, and copies the passing charts it lacked into `<root>/backfill-bars/`. The other backfill scripts then cover them. It's additive: no cached file is removed;
  - writes `<root>/research-universe.json`: the symbols, the PR 1-0 members (`oldUniverse`), counts before and after, and the survivorship note.
  - No DB snapshot rows are written (Chris: chart cache only, as for the vault).
- **simulate-aligned:** runs the symbols in `research-universe.json` that have bars. Without the file it runs the cached old universe and says so on the report's first line, as do the E1 and E2 reports. It logs the runtime and the peak RSS and heap.
- **Trade columns** appended to both trades CSVs:
  - `in_old_universe`: null when the old list is unknown; true for every trade on an old-universe run.
  - `atr_ge_1_50`.
  - `simulate-stp` (P3-0i, its own sim) leaves `in_old_universe` blank and isn't gated.
- **NAS:** `scripts/nas/run-23e.sh` builds the 5-year and the vault research universes and backfills their sources. It then runs a 5-year `--dry-run` for the runtime and peak-memory line. Batching waits for that number (agreed in the #139 review).

## 23f: illiquid vs universe report (as built, log only)

Spec: docs/WORKFLOW.md 23f.
- **Script:** `scripts/illiquid-report.ts` reads the live DB read-only. It takes every `ValidatedTicker` row with `inUniverse` set (PR 1-0 on) and the signals of its scan for that symbol. Charts come from Yahoo, cached in `scripts/output/illiquid-bars/`. It writes `scripts/output/illiquid-vs-universe-<date>.md` and `-rows.csv`, and writes nothing to the DB.
- **Sides:** a row is illiquid when it's `FILTERED` with `filterReason` "illiquid", and universe when `inUniverse` is true. Other filtered rows (P&D) are counted and left out.
- **Source groups:** social (Reddit, StockTwits, X), insider (SEC Form 4), congressional (PTRs) and volume spike. A row with several counts in each. Rows with none of these are counted and left out.
- **Returns:**
  - Entry is the open of the first session that opens after the row was created; a scan before 09:30 ET enters at that day's open.
  - A k-session return (k = 5, 10, 20) is the close of the k-th session (the entry session counts as 1) ÷ the entry open − 1.
  - Unfinished windows are reported as maturing and not averaged.
  - Excess is against SPY over the same window.
- **Two views:** every row, and the first appearance per symbol, because the same ticker surfaces on many scans.
- **NAS:** run with `--refresh` on later looks so recent windows mature.

## 23g: exploration E4, room calibration (as built, measurement only)

Spec: docs/WORKFLOW.md 23g.
- **Run:** `simulate-aligned --years 5 --explore e4`. It first appends four `pending` rows to `scripts/backtesting-experiments.md`, one each for estimators (a) to (d). It then runs `p3k3_all` (P3-0k3 triggers and v2 size, stop entry, exit B with the event and earnings rules, the 23e base gate) as population `e4_p3k3_all`, and writes `scripts/output/explore-e4-<date>.md` and `-trades.csv` (with one `room_*` column per estimator).
- **Estimators** (`e4Rooms`, bars ≤ D, in R of the setup's planned risk |entry − stop|):
  - (a) the nearest k = 2 swing high confirmed by D above the entry;
  - (b) the 60-session high;
  - (c) the usual move remaining, `usualMoveRR` with the move profile: median size × ATR − (entry − move low); n/a without a profile;
  - (d) the 252-session high.
  - Shorts are mirrored. No level beyond the entry is open air.
  - (e), the fair value gaps, waits for 23j. The count of tries stays 5.
- **Report:** per estimator, buckets < 1, 1–2, 2–3, 3–5, ≥ 5 R, open air and n/a. Each bucket shows trades, the share with `mfe_r` ≥ 3, median `mfe_r` and net expectancy. The Spearman correlation of room vs `mfe_r` is over numeric rooms. It uses the headline trades (ATR14 at D ≥ $1.50).

## 23h: exploration E5, more adds and holding capped trades through events (as built)

Spec: docs/WORKFLOW.md 23h, with Chris's #149 rulings (2026-12-01).
- **Run:** `simulate-aligned --years 5 --explore e5`. It first appends three `pending` rows (E5a, E5b, E5c). It then runs `p3k3_all` (P3-0k3 triggers and v2 size, stop entry, the 23e base gate) under exit B and each variant, and writes `scripts/output/explore-e5-<date>.md` and `-trades.csv`. The report uses the headline trades (ATR14 at D ≥ $1.50).
- **Exit options (`ExitExtras`, absent = exit B as before):**
  - `maxAdds` (E5a: 5): adds at +2 ATR steps, each 50% of the current position as in exit B, with breakeven at weighted cost and the 3R trail.
  - `holdThroughEvents` (E5b; Chris's ruling on #149): once the trade has ≥ 3 adds and its stop is at or beyond the weighted cost, the earnings rules (the bar stop set at the closes of E−3 and E−2, and the sale at the close of E−1) don't apply. Macro events follow exit B's event rule, and the 3R trail still applies.
  - E5c sets both.
  - Matched controls use the same options.
- **Report:**
  - per run: trades, net and control expectancy, the paired mean vs exit B (whole, by half, and the newest 30% of exit B's trigger dates via `heldOutFrom`), and total R and R per month;
  - the promotion-bar checks;
  - adds filled (0 to 5);
  - the exit-reason mix;
  - the peak position: shares ÷ initial shares, and `peakCost` (Σ shares × fill) ÷ the initial risk dollars.
- **Descriptive (Chris: are event overreactions stopping good trades? how often do events change the trend?):**
  - For exit B's trades, by exit kind (event stop, earnings, initial stop, breakeven, trail): how far each ran in the 10 sessions after the exit, from the fill in R. This is `postExitMfeR`, which covers any exit; hindsight, never a rule.
  - Over every symbol, the primary move detector's moves active going into a session: the share that ended there, on FOMC sessions (statement day and next), data-release sessions (release day and next) and other sessions.
- **Proof of no change:** the 2-year default run's trades CSV is byte-identical before and after.

## 23i: exploration E6, structural breakeven (as built)

Spec: docs/WORKFLOW.md 23i (Order Flow Masterclass module 3).
- **Run:** `simulate-aligned --years 5 --explore e6`. It first appends two `pending` rows (E6, E6R). It then runs `p3k3_all` (the 23e base gate) under exit B, E6 and E6R, and writes `scripts/output/explore-e6-<date>.md` and `-trades.csv` (with `reentry_of`).
- **Rule (`ExitExtras.structuralBe`):**
  - It waits for the first bar whose high reaches fill + 1 × ATR14(D).
  - After that, at bar j it checks whether bar k = j − 1 is a 3-bar fractal low: a low below both neighbours, with k − 1 still inside the trade and k after the reach bar. The low must also be above the fill.
  - If so, the stop moves to the fill, live from j + 1, and never loosens.
  - Shorts are mirrored (a fractal high below the fill). The add, trail, event and earnings rules are unchanged. Controls use the same rule.
- **E6R:** E6 plus E1's single re-entry rule (`reentryOk`, 10 sessions).
- **Scoring:** per setup and paired against exit B, with the E1 report. `e1Lines` now takes a `SetupExploration` spec (title, item, tries, base, variants); with no spec, E1's output is byte-identical.
- **Proof of no change:** the 2-year default trades CSV and the E1 report are byte-identical before and after.

## 23p: event rule, breakeven at ≥ 1 ATR (as built; default reverted by 23p2)

Spec: docs/WORKFLOW.md 23p and docs/DECISIONS.md (Chris, 2026-12-01, final at 17:54: "keep the b/e at 1 atr before macro events"). It's a scope decision, not a tested result, and has experiment-log row 29.

**23p2 (Chris, 2026-12-07, "Proceed"; WORKFLOW 23p2):** exit B's default is `v1` again (`DEFAULT_EVENT_RULE` in `stp-sim.ts`), the P3-0j tiers exactly as E10 ran them as (a): ≥ 2R → bar stop, ≥ 1 ATR14 → breakeven, otherwise hold. E10 at fcb0b95 (19,745 paired trades) had `be1atr` minus (a) at −0.022R per trade (half 1 −0.024, half 2 −0.021, newest 30% −0.008). The out-of-hours half size stays dropped, and F1 / F2 still pin `v1`. E10 keeps its four populations, now with `e10_v1` first as the pairing base (`E10_DEFAULT`) and `be1atr`, `off` and `beany` as the alternatives (`E10_ALTS`; the logged rows read "Exploration E10 v1 vs …"). The text below describes 23p as built on 2026-12-01.

- **Exit B's event rule** (`ExitExtras.eventRule`, default `be1atr` until 23p2): at the close before every macro event (in-hours or out-of-hours), open profit (close − fill) of at least ATR14 at that bar moves the stop to breakeven (the fill, or the size-weighted cost after adds). Below 1 ATR the stop is unchanged. There's no bar stop at any profit level, and the stop never loosens. After the event, exit B's own rules manage the trade. Other rules:
  - `v1` keeps the P3-0j tiers (bar stop at ≥ 2R, breakeven at ≥ 1 ATR14). Forward tests F1 and F2 use it on their trades and controls (`fwdSimOptions`), because they're pre-registered.
  - `off`: no event rule (E10's comparison; 16:31's reading).
  - `beany`: breakeven on any profit (the 10:14 version, as first built in #155; E10's comparison).
- **No event half size:** the ×0.5 is gone from `p3k3Size`, `p3kSize`, `funnelSize`, `convictionSize`, the watch size and `wykSize`, so live and research sizes are the layers only. `event_half` stays a descriptive flag (live key and trades CSV).
- **Unchanged:** the earnings rule (bar stop at the closes of E−3 and E−2, sold at the close of E−1). The frozen 5-year results stay as they are.
- **`--explore e10`:** three tries, logged before the run. It runs `p3k3_all` under be1atr, v1, off and beany (controls on the same rule) and reports:
  - the paired mean of be1atr minus each, by half and for the newest 30%;
  - total R and R per month;
  - the exit-reason mix;
  - how many trades be1atr and beany moved to breakeven and then stopped there;
  - the trend-change study: SPY's 22u weekly state flipping within 5 and 20 sessions after FOMC / CPI / NFP / PPI sessions vs other sessions, and, for every trade v1 event-stopped, whether the stock's HTF state left the trade's direction or its move ended (and on an mX / pmX break) within 10 sessions, plus its best excursion in R.
- **Effect on the 2-year default run:** 1,075 → 1,061 trades (all populations).
- **Pine:** `docs/pine/stp-strategy.pine` doesn't model macro events (no calendar), so only its `SYNC:` line and notes change; it already had no event half size.

## 23j: HTF assessment features (as built, log only)

Spec: docs/WORKFLOW.md 23j (Chris, 2026-12-01). Timeframes are the course's shifted up one level: 1 D (entry), 1 W (trend), 1 M (order flow).
- **Bars (`htf-features.ts`):** `buildTf` builds weekly and monthly bars from the daily bars: open = first, high / low = extremes, close = last, volume = sum (null when every daily volume in the period is null, so the volume tests in the triggers read it as missing). Weeks are calendar weeks, and a month that starts midweek starts a new week, also for the daily series' calendar week open (`d_opens_cal`).
  - At daily bar D, the daily series uses bars ≤ D.
  - Weekly and monthly use only the periods that ended before D's period (`completedAt`), plus the current period's open for the calendar opens state.
  - A test changes every bar after D and checks that no column moves.
- **Per series and timeframe:**
  - the 10 / 20 / 50 / 200 SMA stack, close vs each SMA, and each SMA's slope;
  - the calendar opens state: D's close vs the week and month opens (daily), month and quarter (weekly), quarter and year (monthly);
  - the rolling opens state: 5 / 20, 4 / 13 or 3 / 12 bars;
  - bars since each STP trigger on that timeframe: inside on below-average volume, BUTN / BRUTN (v2058, with the timeframe's rolling windows), mech1 / mech2 up and down;
  - an inside-bar breakout;
  - the nearest confirmed k = 2 swing resistance and support, in that timeframe's ATR;
  - the Wyckoff box (accumulation / distribution / chop / none);
  - exhaustion and saturation up / down;
  - a price new high over a year of bars.
- **Stock only:**
  - the RS line vs SPY and vs the sector ETF at a new high;
  - fair value gaps, daily and weekly: the nearest active bullish gap below the close and bearish gap above it (distance, height, age, times tested), and `fvg_hold_bull` / `fvg_hold_bear`. Gaps follow the spec: ≥ 0.25 ATR, invalidated by a close beyond the far side, a low inside counts as a test, dropped after 60 bars;
  - `rs26_pct`: the 26-week (130-session) return's percentile across every research-universe symbol read on that date;
  - `sec_rank_1w` / `_1m` / `_1q`: the sector ETF's rank of 11 over 5, 21 and 63 sessions.
- **Series:** the stock (`d_` / `w_` / `m_`), the sector ETF (`sec_`), the industry ETF (`ind_`), and SPY / QQQ / DIA / IWM (`mkt_spy_` and the like). Context series are cached by date (`htf-tagger.ts`).
- **Output:** the columns (`HTF_COLS`) are appended to the trades CSV of a default run. `simulate-aligned --years 5 --htf-csv` writes only that CSV, with no report and no log rows.
- **Data:** IWM is added to the ETF fetch. `simulate-stp --etfs-only` fetches the ETF cache and stops.
- **E4 estimator (e):** the near side of the nearest active opposing fair value gap above the entry, from the daily bars ≤ D and the completed weekly bars (`fvgNearSides` returns each gap's near and far side). An entry inside an active opposing gap has room 0 and falls in the `< 1R` bucket, not open air; the E4 report says so. It's logged with E4's other rows.
- **NAS (`run-after.sh`):** the ETF fetch with IWM, then the `--htf-csv` run.
- No population, gate or score uses these columns. The 2-year default trades are unchanged; only columns are added.

## 23k: exploration E3, trend and context decomposition (as built)

Spec: docs/WORKFLOW.md 23k (Chris, 2026-12-01).
- **Run:** `simulate-aligned --years 5 --explore e3`. It first appends 11 `pending` rows. The base is every BUTN long from the P3-0k3 trigger set with `earnings5` not true (F1's rule), past the 23e base gate, at size 1.0, stop entry, exit B. The trades are tagged with the 23j columns plus the extras below.
- **Outputs:** `explore-e3-<date>.md`, `-splits.csv` and `-trades.csv`. The report uses the headline trades (ATR14 at D ≥ $1.50).
- **Tests (base plus one condition):**
  - E3-1: `d_opens_cal` up.
  - E3-2: `d_opens_roll` up.
  - E3-3: daily 20 SMA > 50 SMA.
  - E3-4: SPY, QQQ and DIA with `d_c_vs_sma50` = 1, and SPY's `d_c_vs_sma200` = 1.
  - E3-5: `sec_rank_*` ≤ 3 on ≥ 2 of 3 lookbacks.
  - E3-6: `rs26_pct` ≥ 80.
  - E3-7: the RS line vs SPY made a strict 252-session high in the last 20 sessions, before price did (or price made none).
  - E3-8: the weekly 10 SMA above the 20, both rising, on completed weeks.
  - E3-9: a weekly BUTN (v2058, 4 / 13 rolling), an inside-week breakout or a weekly mech1 / mech2 long in the last 2 completed weeks.
  - E3-10: `sec_d_opens_cal` up, and E3-8 on the sector ETF's weeks.
  - E3-11: `d_fvg_hold_bull` or `w_fvg_hold_bull`.
- **Scoring:** each test reports its trades, share of the base, net and control expectancy, the difference from the bare base and from its control, and the promotion bar (11 tries).
- **Splits (descriptive):** every 23j column on the base. Numeric columns with more than 6 distinct values go by quintile; the rest by value, plus n/a.

## 23l: exploration E7, well-bid FVG entry (as built)

Spec: docs/WORKFLOW.md 23l (Chris, 2026-12-01).
- **Run:** `simulate-aligned --years 5 --explore e7`. It first appends one `pending` row, then writes `explore-e7-<date>.md` and `-trades.csv`. The report uses the headline trades (ATR14 at D ≥ $1.50).
- **Trigger (`wellBidFvgSetups`):** D is well-bid (higher high, higher low, close above the prior high, close > open) and completes a bullish FVG (low[D] − high[D−2] ≥ 0.25 ATR14(D)). Shorts are mirrored (well-offered, bearish FVG). The trigger type is `fvg_wb`.
- **Order:** a buy-stop at D's high + fudge. The initial stop is high[D−2] − fudge, the gap's far side.
- **Base:** the 23e base gate, `earnings5` not true, size 1.0, exit B with adds, matched controls.
- **Report:** whole, by half, the newest 30% (`heldOutFrom` of the formation trades), long and short, and the promotion bar (1 try).
- **Retest (descriptive, `retestOf`):** for each E7 gap, the first BUTN long (BRUTN short) trigger within 60 bars whose low (high) entered the still-active gap in the last 3 bars, as E3-11. It's reported for every retested gap, plus formation vs retest on the gaps that have both.


## 23m: exploration E8, short-squeeze longs (as built)

Code: `src/lib/eval/squeeze.ts`, `explore-e8.ts`, `src/lib/harvester/shares-outstanding.ts`, `splits.ts`, `sec-throttle.ts`; scripts `backfill-shares.ts`, `backfill-splits.ts`. Log only (no score, stage or label changes).

- **Shares timing (reviewer answer on #165):** a share count is used from the session after its filing date. EDGAR company facts give the filing date, not the acceptance time, and the acceptance-time lookup would cost one request per filing for a lag of at most a day, so the conservative rule stays.
- **FINRA timing (reviewer answer on #165):** short interest is usable from the close of its publication session (the 7th session after settlement). Entries are next-session stops and FINRA publishes after the close, so that cannot look ahead. The E8 report intro says so.
- **One split basis:** FINRA short interest and the share count are raw shares at their own date; our bars are Yahoo split-adjusted. `backfill-splits.ts` caches the split events per symbol (Yahoo chart `events=split`) in `backfill-splits/`; a failed fetch leaves no file. In `squeezeSeries`, `si_pct_out` converts both counts to D's basis with the splits dated after their own date up to D (short interest after its settlement date, shares after the count's as-of `end`). `days_to_cover` uses short interest at D's basis over the bars' 20-session average with the splits after D divided out (a unit conversion only). No split list for a symbol: every squeeze column is null for it, counted in the report's coverage line. `si_change` is null when a split fell in the ~20 days before the settlement (FINRA's `previous` has no date).
- **Null volume:** `days_to_cover` is null when any of the 20 volumes in the window is missing.
- **SEC fair access:** `backfill-shares.ts` goes through `SecThrottle`: at most 5 requests per second; a 429 / 403 / 5xx waits (10 s, doubling) and retries up to 3 times, then that CIK is skipped (not cached, so a rerun retries it) and the skipped count is printed. Ten skips in a row stop the run.

## 23n: exploration E9, emerging trends vs established (as built)

Code: `src/lib/eval/explore-e9.ts` (conditions, report, log rows), `e9-cols.ts` (column names, a leaf module for the CSV writer), `rsPath` in `htf-tagger.ts`; `--explore e9` in `simulate-aligned.ts`. Log only (no score, stage or label changes). No new data: it reads the bars and the 23j series already cached.

- **Base and scoring:** the E3 base (`e3Base`), size 1.0, exit B. Each test is scored against the bare base, against E3-1 (`d_opens_cal` = up, the established-trend reference) and against its matched control, with the share of its trades that are also E3-1. Seven tries, rows logged before the run, judged against the promotion bar.
- **Columns on every trade** (in the trades CSV, after the 23j columns): `m_open_dist_pct`, `w_open_dist_pct`, `m_open_dist_atr`, `w_open_dist_atr` (close at D vs the calendar monthly / weekly open, % and ATR14 at D), `perf_1w_pct`, `perf_1m_pct`, and `e9_1` … `e9_7`. A test is null, not false, where its history is too short.
- **Readings of the spec** (the report intro repeats them):
  - E9-1: "≤ 0 or within ±2% of flat" is a 4-week slope of the 30-week SMA ≤ +2% on each of the 13 weeks before the signal week; the 10-week volume average is the 10 weeks before the signal week; the signal week is one of the last 2 completed weeks.
  - E9-2: the k = 2 ATR zigzag, only pivots confirmed by each session; the break (first close above the last lower swing high, after a higher swing low formed below it) must fall in the last 10 sessions.
  - E9-3: the slope must have turned within 20 sessions; it need not still be up at D.
  - E9-5: the 26-week RS percentile at D ≥ 80 and < 50 on some session in the 40 before. The percentile on each earlier date is across the symbols read on that date, as `rs26_pct` is at D.
  - E9-6: the current month counts on its close at D.
  - E9-7: both minimums; the calendar-open version is a split in the report, not a try. The open-distance bands are % (< 0, 0–0.25, 0.25–1, 1–3, 3–6, ≥ 6) and ATR14 (< 0, 0–0.25, 0.25–0.5, 0.5–1, 1–2, ≥ 2; the ATR bands are my choice, the spec gives none).
- **No look-ahead:** completed weeks and months plus D's close and the current period's open only. Tests change or cut off every bar after D and the columns stay the same.
- **NAS:** one step in `scripts/nas/run-after.sh`, `--years 5 --explore e9`.

## 23o: sector and industry groups (as built, log only)

Code: `src/lib/harvester/universe/groups.json` (the map), `groups.ts` (typed loader), `profile-cache.ts` and `scripts/backfill-research-profiles.ts` (profiles for the 23e symbols), `src/lib/eval/group-index.ts` (synthetic indices, coverage counts), `group-context.ts` (tagger, coverage report, splits), `group-cols.ts` (column names, a leaf module for the CSV writer); `--groups` in `simulate-aligned.ts`. No population, gate, score, stage or label changes.

- **One map.** `groups.json` holds the 11 sectors (each with its Invesco RSP* twin), the 33 primary industry ETFs with their Yahoo industries, extra ETFs (SOXX and XBI as second gauges for semis and biotech; LIT and MJ unmapped; QTUM, AIQ, CIBR and WGMI themes), the macro gauges (adds VXX and IBIT), SPY/RSP and QQQ/QQEW, and IWM/SPY for size. `sector-rotation.ts` derives `SECTOR_ETFS`, `INDUSTRY_ETFS` and the fetch lists from it, so every caller reads the file. A test fails if any other file under `src/` maps a sector or industry to an ETF.
  - The primary industry → ETF map is unchanged, so the layers, RS vs industry and the live features are unchanged. An extra ETF never becomes a primary. A test pins main's hand-built maps (`src/__tests__/fixtures/universe/sector-industry-etfs-pre-23o.json`) and checks every old sector and industry key (each dash form), the live `LAYER_ETFS`, and that the only additions are the five rotation charts below.
  - The live sector-rotation fetch gains SOXX, XBI, WGMI, VXX and IBIT (68 charts, from 63), stats in `Scan.sectorRotation.etfs` only. The twins are fetched for research only (`simulate-stp --etfs-only`).
- **Profiles.** The live universe's profiles cover only its members, so `backfill-research-profiles.ts` fetches Yahoo assetProfile for the other research symbols into `scripts/output/backfill-profiles.json` (additive; empties recorded, failures retried next run). Group membership, coverage and the 23o columns use the live profiles first, then the cache. As built in 23o the P3-0k layers kept the live profiles only; 23o2 (below) changed that for research runs.
- **Synthetic industry indices** (`EwIndexBuilder`), on SPY's sessions, bars ≤ D:
  - A member contributes a one-session return on t only with a bar on t and on the session before. A member missing a bar is left out that day and the next, never counted as zero.
  - Each day's bar is the prior index close × the members' mean open / high / low / close ratios to their prior close; high and low are widened to hold the open and close. Volume is the summed dollar volume.
  - An industry needs ≥ 5 member stocks. The index starts at 100 on the first session with ≥ 5 contributors. Membership is Yahoo's current classification (not point in time), noted in the report. The stock's own bars are part of its industry's index.
- **Columns on every trade** (trades CSV, after the 23j / E9 columns, on the plain run and `--groups`): `grp_industry`, `grp_members`, the 23j tools on the industry index (`grp_<d|w|m>_<TF_KEYS>`, `grp_<tf>_rs_spy_nh`), `sec_ew_twin` / `sec_ew_state`, `ind_ew_twin` / `ind_ew_state`, `mkt_spy_ew_state`, `mkt_qqq_ew_state`, `small_state` (`small_leading` / `mixed` / `large_leading`) and `small_ratio_dist`.
  - **Naming:** the spec's `<etf>_ew_state` is written as fixed role columns (sector, industry, market), with the twin's name beside them, so every trade has the same columns.
  - **EW rule:** the 22x rule on twin ÷ ETF (`ratioStateSeries` in `breadth.ts`, which `breadthSeries` now wraps unchanged): broad = the twin leading. Industry ETFs (cap-weighted and SPDR modified equal weight alike) use the synthetic index of their qualifying industries as the twin (`syn:<ETF>`); no qualifying industry gives null.
- **Coverage report** (`groupCoverageLines`): per ETF and per industry, member stocks and the count passing the 23e base screen (ATR ≥ $1.00 research base) per window session, as the mean and the last session. Flagged "no tradable members" only when none passed on any session. Themes and unmapped ETFs with no industries in the map are listed apart and never flagged, as are the macro gauges. Nothing is removed.
- **Splits** (`groupSplitLines`, descriptive): P3-0k3 and `p3k4` by `small_state`, both market EW states, `sec_ew_state`, `ind_ew_state` and the industry index's calendar opens, long and short, full and held out. A gate on any of them is its own logged try.
- **NAS:** three steps at the end of `run-after.sh`: the profiles, the ETF cache with the twins, then `simulate-aligned --years 5 --groups` (writes `groups-<date>.md` and `groups-<date>-trades.csv`; no experiment rows).

## 23o2: the research profile cache feeds the P3-0k layers; WGMI on the miners (as built)

Chris, 2026-12-07, answering the 23o PR's questions: Q3 = B, Q2 = WGMI tied to the bitcoin miners' industry.

- **Layers (Q3 = B).** In every research run, the stock's sector and industry for the P3-0k layers come from the live universe's profile, then `backfill-profiles.json`. Research runs are `simulate-aligned` (the plain run, `--explore`, `--htf-csv`, `--groups`), `simulate-funnel` and `simulate-stp`.
  - All three call `researchLayers` in `profile-cache.ts`, which gives the same profiles 23o groups, E11 and E12 already read.
  - In `simulate-aligned` this covers:
    - the sector and industry layers (the size halves for each layer that isn't aligned);
    - the sector ETF closes behind RS20 vs sector;
    - the Livermore failing-leaders pass;
    - Wyckoff's "sector starting to move".
  - In `simulate-funnel` and `simulate-stp` it covers the Power Pyramid sector and industry inputs (and `simulate-stp`'s §1g sector count).
  - It changes results for the 23e directory symbols that had no live profile: their sector and industry layers were "not aligned" (halving the size) and are now judged on their own ETFs. Symbols in the live universe are unchanged; a live profile always wins over the cache.
  - **Not changed: the live harvest.** `alignLayersFor`, `liveContextFor` and `tickerSectorFeatures` take the live profiles only, and no live module imports the cache. A test pins `LAYER_ETFS` and the live layer output for a live symbol.
  - **Not changed: forward tests F1 / F2.** `--forward` returns before any profile is read, and `forward-run.ts` passes no layers. A test pins this.
  - **Not changed: `fudge-sweep`.** It wasn't named in the decision, and it runs on the old cached universe.
  - `--live-layers` keeps the pre-23o2 basis, so an earlier result can be reproduced. Each research run prints the basis and how many symbols took their layers from the live universe, from the cache, or from neither. In `simulate-aligned` this line is in every report header.
  - Logged as a scope decision in `scripts/backtesting-experiments.md` (row 30), as PR 1-0 and 23p were.
- **WGMI (Q2).** `groups.json` lists WGMI (a theme gauge) on Yahoo's "Capital Markets", where Yahoo puts most listed bitcoin miners, as CIBR is listed on "Software—Infrastructure". This feeds coverage counts and its synthetic twin only. IAI stays the primary ETF for Capital Markets, so no layer, RS or live feature changes. WGMI is no longer reported as an industry-less theme.
- **NAS** (`run-after.sh`):
  - The original 23f, E4, E5, E6 and E10 steps stay where they were. E4, E5, E6 and E10 now carry `--live-layers`, so they keep the 2026-12-06 basis even once a cache exists.
  - The 23o research profiles backfill moves to after 23j and before E3.
  - Right after the backfill come the re-runs on the new layers: 23f, E4, E5, E6 and E10 with `--tag layers`. They write `illiquid-vs-universe-<date>-layers.md` and `explore-e4|e5|e6|e10-<date>-layers.md`, so the 2026-12-06 files stay. The explorations log their rows again.
  - 23f reads no profile, so its re-run differs only in its date range.
  - E3 and everything after it run on the new layers.
  - The 23j HTF CSV runs before the backfill. On the first batch it has no cache yet, so it stays on the old basis.
  - `--tag <t>` (in `simulate-aligned` and `illiquid-report`) adds `-<t>` to the report and CSV names.

## 23o3: groups from the Finviz lists, and the next NAS batch cleaned up (as built, log only)

Chris, 2026-12-07 08:16 PT: the TradingView blue list is unavailable while his subscription is lapsed. "For now use the lists from FinViz, exclude any sectors or industries without stocks that meet our volume/volatility screen. I can add the specific list back in the future."

- **Group set.** Every Finviz / Yahoo sector and industry (the two use the same names) is a research group. A group uses its `groups.json` ETF where one exists (the 11 SPDR sectors, the industry ETFs and the extras), and its 23o synthetic equal-weighted index (≥ 5 member stocks) otherwise; the `grp_` columns are always on the synthetic index. That was already how 23o worked, so 23o3 adds no new group and no new column.
- **Exclusion** (`groupExclusions` in `group-context.ts`). Computed after the coverage pass and before any trade is tagged, on the whole window:
  - an industry (with member stocks) is excluded when 0 members passed the 23e base screen (research base, ATR14 ≥ $1.00) on any window session;
  - a sector is excluded the same way, and a sector with no member at all is too;
  - an ETF is excluded when its sector, or all its industries together, had 0 passing members. A theme / unmapped ETF with no industry in the map is not a stock group and is never excluded, and neither are the macro gauges;
  - an empty window excludes nothing.
- **What an excluded group loses.** In the research columns: `grp_*` and `grp_industry` / `grp_members` are null for a stock in an excluded industry; `sec_ew_*` and `ind_ew_*` are null when the stock's sector or industry ETF is excluded; an excluded industry is left out of its ETF's synthetic twin. The market and size columns (`mkt_*`, `small_*`) are unchanged. In practice a stock with a trade passed the screen, so its own groups are kept; the exclusion mainly decides what the coverage report and the twins contain.
- **Report.** The coverage tables mark each excluded ETF and industry `dropped: no tradable members`, and a "Dropped groups (23o3)" list gives the sectors, industries and ETFs with the reason. This replaces 23o's "flagged for Chris, nothing removed" for research.
- **Not changed:** the live sector-rotation fetch, `groups.json`, the live layers, F1 / F2, every population, gate, size and score. A test pins `GROUPS`, `ROTATION_ETFS`, `SECTOR_ETFS`, `INDUSTRY_ETFS` and `LAYER_ETFS` as identical after the exclusion runs.
- **Adding the blue list back:** extra lines in `groups.json`, nothing else.
- **Also:** `--htf-csv` now honours `--tag` (`htf-features-<date>-<tag>-trades.csv`), so its re-run keeps the 2026-12-06 file. No change without `--tag`.
- **`run-after.sh`:** removed the steps that repeat the 2026-12-06 basis: the original 23f, the `--live-layers` runs of E4, E5, E6 and E10, and the 23j ETF cache and HTF CSV. Added the 23j HTF CSV as `-layers` after the profiles backfill. The `-layers` re-run of 23f stays: Chris's wording lists "23f" among the Dec 6 repeats, and the 23o2 spec re-runs it as `-layers` only for its date range, so I read the cut as the original step (see the PR's questions). The `test -e` checks and the `Send:` lines match the remaining steps. The 23j ETF cache (IWM) is cached from the Dec 6 batch; E3's market test reads it.

## 23q: exploration E11, market and sector reversal protection (as built)

Spec: docs/WORKFLOW.md 23q (Chris, 2026-12-01, 16:31 and 16:41; docs/DECISIONS.md). Code: `ExitExtras.reversal` (`ReversalRule`, `reversalEligible`, `pmxBeyond`) in `stp-sim.ts`, `src/lib/eval/explore-e11.ts` (signals, options, report, log rows); `--explore e11` in `simulate-aligned.ts`. Exploration only: exit B, F1, F2 and the Pine strategy are unchanged (the rule is off unless a run sets it).

- **Run:** `simulate-aligned --years 5 --explore e11`. It first appends four `pending` rows (E11a–E11d), then runs `p3k3_all` (the 23e base gate) under exit B and each variant, with matched controls on the same variant, and writes `scripts/output/explore-e11-<date>.md` and `-trades.csv` (exit reason `reversal_stop`).
- **Eligible:** at the close of session j, open profit (close − fill, long) ≥ ATR14(j) and ≤ 3R of the initial risk, and the trade hasn't touched 3R (exit B's `reached3R`, so it isn't trailing). Both edges are inclusive.
- **Action:** on a signal, the stop moves to the bar stop (low of j − `barFudge(ATR14(j))`, the same bar stop as the earnings rule; shorts: high + fudge), live from j + 1. It never loosens: a lower bar stop on a later signal leaves the stop where it was. If a later rule (adds breakeven, the event rule) tightens it further, that rule's exit reason applies.
- **Signals** on SPY and QQQ (market), the stock's sector ETF and its industry ETF, on the session with the stock's date (no bar that day: no signal). Sector and industry come from the 23o group profiles (live universe first, then the research profile cache), so research symbols outside the live universe get them too; the report states the coverage. Each signal at j uses only that series' bars ≤ j:
  - BRUTN: `uturnAt` (STP v2058, the rolling 5 / 20 opens trend 3 bars back).
  - Exhaustion candle: `exhaustionAt(…, dir)` with the trade's own direction, i.e. a buying climax against a long. **Reading:** "against the trade's direction" is the exhaustion that ends a move in the trade's direction, as the move detector uses it; a selling climax would be a reason to hold a long, not to protect it.
  - Distribution: `wyckoffSeries` with a distribution range at j, on the k = 2 ATR zigzag (`LEVEL_SWING_K`, as P3-0k4's Wyckoff). The range ends at j − 1 and only pivots confirmed by j − 1 count.
  - Shorts mirror them: BUTN, a selling climax, accumulation. The report names the kinds by their long-side names for both directions.
  - The series are computed once per ETF over its whole history. zigzag and Wilder ATR stream forward, so the value at j equals a pass over bars ≤ j; a test checks this on a 320-bar walk.
- **Variants** (four tries, logged before the run): E11a market (SPY or QQQ); E11b sector or industry; E11c either; E11d E11c only when the close at j is more than 1 ATR14(j) beyond the 10 SMA (`pmxBeyond`; no 10 SMA → no move).
- **Report:** per run, net expectancy, control expectancy, win rate, share of trades ≥ 3R (net), total R, R per month, the paired mean (variant − exit B) whole, by half and for the newest 30%, and the promotion bar. For the trades E11 stopped: their exit B outcome, the share whose exit B twin touched 3R and the R given up on those, the share exit B closed lower and the R saved, by half and newest 30%. By signal type (`scope:kind` of the last stop move). The exit-reason mix.
- **NAS:** one step at the end of `run-after.sh`, after 23o's profiles and ETF cache, `--years 5 --explore e11`.

## 23r: exploration E12, sympathetic earnings protection (as built)

Spec: docs/WORKFLOW.md 23r (Chris, 2026-12-01: "we may also want to consider this for 'sympathetic' earnings, like AMD & NVDA or energy stocks"). Code: `src/lib/eval/explore-e12.ts` (peer table, signals, options, report, log rows); `--explore e12` in `simulate-aligned.ts`. It reuses E11's `ReversalRule` hook, so `stp-sim.ts` is unchanged (exit B, F1, F2 and Pine untouched). Exploration only.

- **Run:** `simulate-aligned --years 5 --explore e12`. It appends two `pending` rows (E12a, E12b), builds the peer table in a first pass over every cached symbol (bars, EDGAR earnings sessions, industry), then runs `p3k3_all` under exit B and each variant, with matched controls on the same variant, and writes `scripts/output/explore-e12-<date>.md` and `-trades.csv`.
- **Peers:** members of the stock's 23o industry group, excluding the stock, ranked by the 60-session median of close × volume ending at D (bars ≤ D). E12a takes the top 3, E12b the top 1. **Readings:** (1) the group is the stock's Yahoo industry from the 23o profiles, keyed by `normalizeIndustry` like 23o (so "Software—Application", "Software - Application" and the en dash form are one group), and it must hold at least `GROUP_MIN_MEMBERS` (5) stocks with bars in the run, which stands in for the 23o directory count; below that the stock has no peers. (2) A peer with no median on D (a missing bar, or a null close or volume in its window) is skipped, not imputed. (3) Ties break by symbol. (4) Peers are drawn only from stocks in the run (the base-screen research universe): a larger company that fails the base screen is never a peer.
- **Signal:** at the close of bar j, `peer:<SYMBOL>` for each chosen peer whose earnings reaction session E satisfies max(date[j], D) < E ≤ date[j + 1]. The stock's own bar gap case (E falls inside a gap in its bars) is covered. Only the dates of bars j and j + 1 are read, never prices. Longs and shorts are protected alike.
- **Dates (look-ahead):** the cache holds realised EDGAR 8-K 2.02 sessions, not announcement dates. They are treated as announced in advance, exactly as the stock's own earnings exit (`earningsAt`) treats them. E ≤ D is never used.
- **Matched controls:** a control has no D of its own, so its peers are ranked at the signal bar j (bars ≤ j). The trade's peers are fixed at D. The ranking moves slowly (a 60-session median), so the two almost always agree.
- **Rule, eligibility and report:** as E11 (`reversalEligible`, bar stop at low of j − fudge, never loosens). The stop's exit reason is `reversal_stop` and the trade's `e11` record holds the peers of the last move (`peer:<SYMBOL>`), so E11's pairing and stopped-trade summary are reused. The report has E11's tables without the signal-type split, plus a peer-coverage line.
- **Tries:** 2, each judged against the promotion bar.
- **NAS:** one step at the end of `run-after.sh`, after E11, `--years 5 --explore e12`. The first pass reads every symbol's bars a second time, so the run reads each file twice; it keeps one Float64Array of medians per symbol (about 10 KB per symbol), not the bars.

## 23t: exploration E13, inside-day stop placement (as built)

Spec: docs/WORKFLOW.md 23t (Chris, 2026-12-07 09:06, "Proceed"). Code: `src/lib/eval/explore-e13.ts` (stop rules, options, post-stop look, report, log rows); `--explore e13` in `simulate-aligned.ts`; a new optional `stopRule` in `funnel-sim.ts` (`simulateFunnelSymbol` and `funnelControl`). `stp-sim.ts` is unchanged: only the initial stop, and so the risk it sets, differs (exit B, F1, F2 and Pine untouched). Exploration only.

- **Run:** `simulate-aligned --years 5 --explore e13`. It appends two `pending` rows (E13a, E13b), then runs the inside-day setups of `p3k3_all` (long and short) under the default stop and each try, with matched controls on the same stop rule, and writes `scripts/output/explore-e13-<date>.md` and `-trades.csv`.
- **Base:** `p3k3_all`'s member rule, size and tags, filtered to `type === "inside"`. The default stop is the inside bar's own low (high) ∓ fudge.
- **E13a:** stop = entry − 1.2 × ATR14(D) (shorts: entry + 1.2 × ATR14(D)). **E13b:** stop = the mother bar's low − fudge (shorts: its high + fudge), the bar before the inside bar, with the trigger bar's fudge. **Readings:** (1) D is the inside bar (the trigger bar), and the ATR is the Wilder ATR14 as of D; (2) the entry in E13a is the setup's own stop-entry price (high + fudge), not the fill; (3) a stop that isn't on the losing side of the entry, or has no ATR or no mother bar, skips the trigger and is counted (`stopSkip`).
- **Risk and size:** `funnel-sim` passes the new stop to `entryFor` (so the risk is |fill − stop|), to shares (`initialShares(baseRisk, risk)`: a wider stop, fewer shares at the same dollar risk) and to exit B, whose adds, breakeven and trail all key off that initial risk. The trade's `stop` and `stopAtr` columns hold the new stop.
- **Matched controls:** a control bar k uses the same rule on its own bar (E13a: entry − 1.2 × ATR14(k); E13b: the low of bar k − 1 − the control bar's fudge). The pool, the seed and the tries are unchanged.
- **Default path:** with `stopRule` unset every line of `simulateFunnelSymbol` takes the old values (`stop` is `s.stop`, `stopAtr` is `c.stopAtr`). `src/__tests__/fixtures/e13/inside-default-main.json` was recorded by `inside-default-cases.ts` on main @ 1aa171a, before the hook existed (211 inside setups on a fixed walk, 77 long and short trades with controls); the test compares the JSON byte for byte, with and without the E13 options set to null.
- **Report:** long and short separately. Each run row has the base's columns (trades, net exp R, control, win rate, ≥ 3R, total R, R per month), the three numbers behind the question (share stopped within 1 day: a stop or a gap through it with a holding of at most 1 session; the median stop in ATR14; the post-stop ≥ 3R share: of stopped trades with 10 bars after the exit, a later bar reached fill ± 3 × the trade's own risk within 10 sessions), then pairs, the paired mean R, halves, the newest 30% and the promotion bar. Unpaired counts per try are listed. The post-stop look reads only bars after the exit, for the report only (`annotatePostStop`); it never feeds a rule.
- **Tries:** 2, each judged against the promotion bar.
- **NAS:** one step in `run-after.sh` after E12, `--years 5 --explore e13`; the `Send:` lines and the `test -e` checks include `explore-e13`.

## 23u: session AI score in the Phase 3 harness (as built, log only)

Spec: docs/WORKFLOW.md 23u. Code: `src/lib/eval/session-compare.ts`; `candidateKeys` and `EXCLUDED_KEYS` in `features.ts`; `scripts/validate-features.ts`. The rules are in PHASE3-PREREG "`session_ai` family and score comparison".

- **Run:** the signals run of `validate-features` appends the comparison to its report. Other datasets are unchanged.
- **Readings:** (1) an unreadable answer date is dropped too, counted separately; (2) "drop" removes the `session_ai_*` keys, not the ticker row; (3) each score is measured on the horizon's rows that have it, so its n is printed, and `shadow_ai_score` can cover fewer rows than the other two; (4) the quintile ends are cut by score value, so ties are never split.
- **Multiple testing:** no correction is computed in code. The report counts `results.length`; the only hard-coded count was 94 in PHASE3-PREREG and its test, now 97.
- **Health report:** `harvest-health.ts` is unchanged, so `session_ai` has no coverage line there. The import script already prints its counts.
- **NAS:** no `run-after.sh` step. The comparison needs imported answers and 7-day returns. Rebuild the harvester image before the next `validate-features` run.

## 23v: the vault runner, E3-5 first (as built)

Spec: docs/WORKFLOW.md 23v (Chris, 2026-12-14). PHASE3-PREREG "Research protocol". Nothing in this item runs or reads the vault.
- **Run (NAS only):** `scripts/nas/run-vault.sh` → `simulate-aligned --vault --candidates scripts/vault/candidates-2026-12-14.json`. `--vault` runs alone (no `--explore`, `--forward` or `--years`); `--from` / `--to`, if given, must be exactly 2016-12-01 / 2021-11-30. `--from` / `--to` or `--candidates` without `--vault` refuse (`vaultMode`, `VAULT_REFUSAL`) before anything is read.
- **Order** (`scripts/vault-run.ts`):
  1. parse the candidates file (`parseCandidates`: every field present, `tries` a positive integer, no id twice) and resolve every population (`resolvePopulation`); an unknown name refuses;
  2. refuse any candidate with a vault row in `scripts/backtesting-experiments.md` (`assertNotRun`; a row with model `vault run` naming `candidate <id> (`, pending or filled);
  3. the coverage preflight (counts only), which stops below 95% of the 5-year run's shares, with no row written;
  4. append one `vault run` / `pending` row per candidate ("Result: result pending");
  5. simulate on `scripts/output/vault/` only;
  6. write `scripts/output/vault-<date>-<ids>.md` (23aa), then fill each row's status (`keep` / `drop`) and result (`fillVaultRow`).
- **Registry** (`vault.ts` `VAULT_POPULATIONS`): `e3:E3-1` … `e3:E3-11`. Each keeps the E3 base's stop-arm headline trades (ATR14 at D ≥ $1.50) passing that test; the control is each trade's own matched control, as in the E3 report.
- **Same feature code:** the E3 per-symbol step (symbol input, layers, `e3Base` trades with E3's extras and the 23j columns) moved out of `simulate-aligned.ts` into `e3-symbol.ts` unchanged; `--explore e3` and the vault run (`vault-run.ts` `e3BaseTrades`) both call it. The vault run reads the vault root's SPY, ETF, earnings and research-universe files and the same layer profiles as the 5-year run (live universe, then `scripts/output/backfill-profiles.json`).
- **Window and halves:** triggers on the SPY sessions from 2016-12-01 to 2021-11-30 (`windowSessions`, equal to `backfillSessions` with `vaultWindowArg`'s since / until); half 2 starts on the session at the middle index, as E3's halves do.
- **KEEP** (`vaultVerdict`): ≥ 200 trades over the whole vault, and in each half net expectancy > 0 and above the half's mean matched control. Reading to confirm: "at least 200 trades" is over the whole vault, not per half.
- **Report** (`vaultReportLines`): per candidate, the whole vault and each half (trades, net expectancy, control expectancy, win rate (net R > 0), ≥ 3R share (net R ≥ 3), total R), the verdict with its three checks, the count of tries and the 23e survivorship note. Nothing else.
- **Preflight** (`coverageShares`, `preflightCheck`), each as a share, vault vs the 5-year root over each research universe's window: research symbols with chart bars; window sessions with a bar, averaged over the 11 sector ETFs (XLC starts 2018-06, so the vault's share is about 97% of the 5-year's, not 100%); symbols with bars whose EDGAR earnings file starts on or before the window's first session; symbols with bars that have a sector profile.
- **NAS data steps** (`run-vault.sh`, additive and resumable): vault ETFs, the vault research universe (adds the 23e symbols' charts), vault earnings, and `backfill-research-profiles --from / --to` (new: reads the vault research universe and adds its symbols to the `scripts/output` profile cache, so the layers read one cache). The vault run starts only if every data step succeeded.
- **Tests** (`vault-runner.test.ts`, fixtures written by `fixtures/vault/vault-root.ts`): the refusals, the row guard, KEEP at 199 / 200 trades, the report sections, the preflight at 95%, identical E3 and E3-5 trades from the vault plumbing and from the exploration wiring on the same bars, and unchanged sector ranks for trades at or before a cut when every ETF bar after the cut changes.

## 23y: exploration E14, wider initial stop on BUTN longs (as built)

Spec: docs/WORKFLOW.md 23y. Code: `src/lib/eval/explore-e14.ts`; `--explore e14` in `simulate-aligned.ts`; an optional `run` override (population name, stop rule) in `e3-symbol.ts`, unset for E3 and the vault run. `stp-sim.ts` and the `funnel-sim.ts` simulation are unchanged.

- E14a is E13a's rule (`e13StopRule`). E14b is D's low − fudge − 0.5 × ATR14(D); controls use their own bar's low, fudge and ATR.
- **E14b differs from F2 in one way:** F2 keeps the 3R trail trigger at the original risk; E14b keys it off the new, wider risk, as the 23y spec says. E14b's result therefore doesn't carry over to F2.
- Post-stop ≥ 3R and "stopped ≤ 1 day" are E13's definitions.
- Each variant runs independently, so a wider stop can change overlap skips and fills; unpaired counts are reported.

## 23ab: E15 as built (2026-12-14)

`src/lib/eval/explore-e15.ts`, `--explore e15`. Readings where the spec is silent:

- **Median (PR #187 review):** the 252 sessions include D. When fewer than 252 values exist in them (the window start, or gaps), the median runs over the values that do exist, with at least 126; below that, null. ATR14 and the 21-session returns keep their own minimums. "Above" is strict.
- **E15b:** population standard deviation; sessions are SPY's. XLC is left out until it has a 21-session return; any other sector ETF without one makes D null.
- **E15c:** a symbol counts at D if it has a bar dated D and 50 bars to D. Membership is the window-wide 23e research-universe list, not point-in-time membership, so breadth carries the same survivorship as every 23e result. The report header says so.
- **"out":** the complement of "in", so it includes the null trades; they are also counted on their own.
- **Early nulls:** with the 126-value minimum, E15a needs 139 sessions before D and E15b 146, inside the ~206-session warm-up, so triggers at the window start have a value. (Built first with all 252 values required, which made early 2022, the base's only losing year, null and moved those trades to "out" mechanically.) The report lists null counts by year, the 2022 count on its own, and the first session with a value.

## 23ac: F3 and the E15b vault candidate (as built)

- **F3:** `f3SymbolTrades` (forward-sim.ts) runs F1's simulation, then keeps trades dated ≥ 2026-12-15 whose regime is true. The trades and their matched controls are F1's; as in E15, the control's date has no regime test. The report adds F3 lines and leaves every F1 / F2 line as it was.
- **Bar store:** no harvest change. The harvest already stores SPY and the 11 sector ETFs (`LAYER_ETFS`).
- **Known limit:** the store keeps 600 sessions (and a split re-fetch keeps about 500). Once a trigger is within 273 sessions of the oldest stored bar, its median runs over fewer sessions than at D. That is about 16 months after the trigger (about 11 after a split re-fetch); revisit before then.
- **Vault:** the vault ETF step now fetches SPY too and uses 400 warm-up days. The regime reads SPY from the ETF cache; the market layer and the trigger sessions still use the chart cache's SPY. A regime population filters the E3 base trades by trigger date; each keeps its E3 control.
- **Preflight:** SPY and each sector ETF must start by 2015-11-06 and cover the sessions since (XLC from its listing). Counts only; checked only when a candidate needs a regime.

## 23ae: E16 as built (2026-12-15)

`src/lib/eval/explore-e16.ts`, `--explore e16`. `stp-sim.ts` and the `funnel-sim.ts` simulation are unchanged (three population names and a trade field added). Readings where the spec is silent, as revised after the #190 review (before any run):

- **Stack:** 10 > 20 > 50 SMAs of the timeframe through the inside period, not the 23j `ma_stack` (its 200 periods leave monthly context always null on the 5-year cache). Null below 50 periods.
- **Mother-bar high:** a session of the mother period, among the last 10 before the inside period, whose close is strictly above the previous 19 closes.
- **Inside bar:** `insideAt`, which also requires volume below the prior-20-period average. 23j weeks are cut at month starts, so stubs are skipped: the inside period and its mother each need 3 sessions (week) or 15 (month).
- **Management:** the HTF trigger candle sets the initial stop and size; adds and exits are exit B's daily ones.
- **E16c / d:** "last completed inside period" is the latest one with the context; a newer one replaces it. The first close above its high uses it up, even outside the test window or with an unusable stop. Controls skip trigger days, and take the low of the latest qualifying period completed before their own bar.
- **E16e:** sample standard deviation; strictly below 0.5.
- **Cuts:** E3's, from the base trades, for all five tries.


## 23ag: portfolio simulation as built (2026-12-15)

Spec: WORKFLOW 23ag. `src/lib/eval/portfolio-sim.ts` (`runPortfolio`, `pfTrades`, `pfControls`, `portfolioLines`) and `simulate-aligned.ts --years 5 --portfolio`, which writes `scripts/output/portfolio-<date>.md` and nothing else. Descriptive: no experiment-log row.

- **Trades:** the same `e3SymbolTrades` base as E15 (headline ATR14 ≥ $1.50, `arm` stop), split by `dispersionRegime` (E15b) with `e15Split`. "Out" is the complement and holds the null-regime trades, as in E15 (the report prints their count).
- **Control dates:** `funnelControl` now also returns the control's exit index, and with the opt-in `controlDates` option (on only for `--portfolio`) `FunnelTrade` carries `controlFillDate` / `controlExitDate` (the "after" control); with it off every trade object is unchanged. Neither is in any CSV or report; the control's R and selection are unchanged. The controls set is the "in" trades' controls on their own dates, each at the same 1% risk.
- **Rules:** start 100,000; 1% of realized equity at entry; at most 10 positions and 6% open risk (so the risk cap binds at 6 positions, and at 2% risk at 3); entry-date order, ties by symbol; position cap checked before the risk cap; P&L booked at the exit date.
- **Same-day order (builder reading):** entries before exits. An exiting position holds its slot and risk on its exit date, and an entry is sized from equity before that date's exits.
- **Drawdown** is on realized equity at exit dates, not marked to market. CAGR runs from the first entry to the last exit.
## 23ai: E17 as built (2026-12-15)

`src/lib/eval/explore-e17.ts`, `--explore e17`. `stp-sim.ts` and the `funnel-sim.ts` simulation are unchanged (two population names and a trade field added). `buildTf` gains `{ calendarWeeks }`, and `weeklyTriggerAt` a `weeks` argument (default 2); both defaults are tested as unchanged. Readings where the spec is silent (the reviewer should confirm):

- **Sets:** E17a, b, c and e are flags on the E3 base run (BUTN long), as E3's tests are. E17d is a flag on a separate run of the Mechanical I / II longs (earnings ≤ 5 excluded, size 1.0), because one position per ticker means a filtered Mechanical run would differ from a flagged one. The bare Mechanical run is shown beside it as "mech base" and is not a try.
- **E17a:** the run of successive lower lows ending at D−1 (low[D−1] < low[D−2], and so on); D's own lower low is not counted. At least 4.
- **E17b:** low[D] ≤ low[D−1] − 0.5 × ATR14 (the Wilder ATR ending at D−1).
- **E17c:** the week is the true calendar week and the month the calendar month. The period's open is its first session's open and the range runs from that session to D. "Top third" is close ≥ low + ⅔ × (high − low). Null when the period's first session is the first bar. False beats null across the two periods.
- **E17d:** the 5-session change of the daily SMA20 and SMA50 at D, and the last completed calendar week's close above its SMA20 with that SMA20 above the previous week's. Null below 21 completed weeks.
- **E17d size:** the spec says "the existing STP rules" for the stop and size of the Mechanical candle. The stop is the trigger candle's own; the size is 1.0 as for every E17 population, so R is in units of the initial risk and only the share-count skip could differ.
- **E17e:** E3-9's function with `weeks = 4`, on the 23j weeks, with E3-9's null rule (fewer than 3 completed weeks).
- **Table 1:** day N is the close of the Nth session after the fill session (fill session = day 0). Open trades are marked (close − fill) ÷ initial risk, without adds; a trade that exited on or before that session is marked at its final R (with adds), so the day-10 column converges on the final R. Trades with fewer than N sessions left are left out of that column's mean.
- **Table 2:** `p3k3_all` with its own sizes, headline subset, by type and direction (inside, butn, brutn, mech1, mech2).
- **Table 3:** E16a's flag is recomputed per base trade (`lastInsideAt` on the 23j weeks).
- **Cuts:** E3's, from the base trades, for all five tries.

## 23ag2: portfolio, risk released at breakeven (2026-12-21)

`portfolio-sim.ts` gains a second risk mode; `stp-sim.ts` gains an optional, log-only `beLog` recorder on `simulateExit` / `simulateExitB`; `funnel-sim.ts` and `e3-symbol.ts` gain an opt-in `beDates` flag (only the `--portfolio` run sets it). Readings where the spec is silent (the reviewer should confirm):

- **Breakeven or better** means the stop in force is at or beyond the position's weighted average cost (`avgCost()` over the entry and its adds), not only the fill price. With no add that is the entry; after adds, a stop at the fill is still below cost and does not release. Costs are ignored (as in the stop rules).
- **Which session:** the first bar after the fill bar whose stop in force (set at an earlier close) meets that test, so the stop moved at the close of bar j releases from bar j+1. An entry on the release date sees the risk as released; an entry the day before does not. If the exit comes first the position never released (the release is on or before the exit date).
- **Any stop move counts:** the size-weighted breakeven after an add, an event breakeven (`event_be`), the structural or earlier-breakeven variants, the trail, a reversal stop. All set the stop in force; only the stop level matters.
- **Controls:** the matched control gets its own release date (`controlBeDate`) from the same recorder, so the control set runs in both modes too.
- **Position cap, sizing, P&L:** unchanged. The release only changes which trades are taken; a taken trade is sized at 1% of realized equity at entry and books R × that risk, as before, so the open-risk figure under the release is a cap on stops at risk, not a cap on P&L.
- **Skip diagnostics:** "same-day candidate entries" counts every candidate in the set with that fill date (taken or skipped). A cluster day has 3 or more. The share of skips on cluster days is shown next to the share of all candidates on cluster days so it can be read against the base rate.
## 23ak2: E19 population fix (2026-12-24)

The NAS run of 2026-12-24 at a0f0f9a gave E19-current 2 headline trades (E19b and E19c 1), against 11,917 inside, BUTN-long and BRUTN-short trades in E18's `p3k3_all` base on the same cache. Root cause: 23ak ran E19 on the gated `p3k3` population (the MA, screen, earnings, R/R ≥ 3, optimal-entry and room-to-3R gates), which is empty on the 5-year backfill (PHASE3-PREREG "5-year run result": `p3k3` had 0 trades). E19-current reproduced that population correctly (its fixture test passed trade for trade); the fixture's injected setups passed every gate, so nothing showed the population was the wrong one. The mech1 / mech2 candidates were also dropped before the simulation, so they no longer held the ticker's one position as they do in `p3k3_all`.

As fixed (`explore-e19.ts`, `simulate-aligned.ts`; no shared module changed):
- **Population:** `p3k3_all`, every STP trigger as it fires. The Mechanicals are members of every run with their p3k3 size, hold the ticker's position, and are dropped from the output.
- **E19-current:** no opens gate beyond the trigger's own rolling-opens trend, the size input unchanged (monthly AND rolling-20). It is the `p3k3_all` run of the four types, trade for trade (tested). E19a / b / c apply their gate to the four types only; their size inputs are as 23ak.
- **Dropped with the gated population:** the earnings ≤ 5 exclusion and the old p3k3 opens gate (`opensV2`, weekly OR rolling-5). Neither is in `p3k3_all`. QUESTIONS FOR CHRIS in the PR.
- **Sanity check:** the run also simulates the plain `p3k3_all` population per symbol (`e19Reference`) and stops before writing a report when E19-current's headline count of the four types differs from it by more than 0.5%, or the reference is empty (`e19Sanity`). The OK line is printed in the report.
- **Gate table (descriptive):** the four-type candidates left after each cumulative p3k3 gate (P3K3_GATE_STEPS), before the base screen and the headline cut, so the report shows which gate empties `p3k3`.

## 23ak: E19 as built (2026-12-21)

`src/lib/eval/explore-e19.ts`, `--explore e19`. `aligned-v2.ts`, `aligned-v2-sim.ts`, `stp-sim.ts`, `stp-rolling.ts` and `stp-live.ts` are unchanged (four population names added to `funnel-sim.ts`). Readings where the spec was open:

- **Population:** the p3k3 population on the rolling inside, BUTN and BRUTN triggers. `p3k3Candidates` already keeps only these three as rolling triggers; E19 drops mech1 / mech2 from the candidate list so they can't occupy a position slot. The membership is the p3k3 one (`ma`, `screens`, `earnings`, `rr`, `optimal`, `room`) with only the opens gate swapped. A test checks that E19-current reproduces the p3k3 run on the same candidates, trade for trade.
- **Gate inputs:** calendar month and week opens are `periodOpenAt` (null when the period may start before the data: not green); the rolling opens are open[i−19] and open[i−4]. `green` is strict (equality fails) and directional (shorts mirror).
- **Size:** `p3k3Size` with the variant's size input in place of `monthlyR20Green`; sector, market and industry as in p3k3, floor 0.25. E19a / E19b: calendar week AND rolling-5 open both green, else one halving. current / E19c: the existing monthly AND rolling-20 input.
- **Sized vs unsized R:** unsized is `netR` (R of the trade's own risk, the exploration unit); sized is `dollarNet` ÷ `BASE_RISK_DOLLARS`, so it carries the variant's size. Mean sized R is per trade.
- **Cuts:** E19-current's headline trades (halves of the session list, newest 30%), for every variant. The promotion bar runs on every variant and group; a group-level PASS on a small group is not a try's result, and only E19a / b / c (all four groups together) count as tries (3).
- **Adds and drops:** matched by symbol, trigger date, direction and type. One position per ticker at a time, so a dropped trade can let a later one in; that later trade shows as an add.
- **Rolling trigger's own trend:** `computeStpRolling` fires an inside only when `stp_htf_opens_rolling ≥ 1` at D (close beyond both rolling opens), and a U-turn from the same test 3 bars back. So for inside trades the current gate (rolling-5) and E19a's (rolling-20) are always true; see DECISIONS 2026-12-21.

## 23aj: E18 as built (2026-12-21)

`src/lib/eval/explore-e18.ts`, `--explore e18`. Respecified by Chris on 2026-12-21 (DECISIONS "E18 respecified"); the 2026-12-15 20/50 states, size ladder, sector halving and `stp_ma_state` / `stp_htf_opens` variants are gone, and none of them ever ran. `stp-sim.ts` and `funnel-sim.ts` are unchanged: `p3k3_all` runs as in E11 to E13, the 23j tagger adds `d_sr_*`, and the tries only keep or drop trades afterwards. Readings where the spec is silent (before any run):

- **MA score (weighted, addendum 09:44 ET):** each sign times the longer period of its pair (close>20 = 20, close>50 = 50, close>200 = 200, 20>50 = 50, 20>200 = 200, 50>200 = 200), summed in integers (-720 to +720) and divided by 720. Worked: close below the 20 with 20 > 50 > 200 and the close above the 50 and 200 gives (720 - 40) / 720 = 0.944; close below the 20 and 50, above the 200, gives (720 - 140) / 720 = 0.806 (both in tests). The unweighted mean of the 6 signs is a sensitivity row. Equal values add 0. Null when SMA200 isn't computable (under 200 closes in the series). SPY's and the ETFs' series carry the warm-up, so this only bites at the start of the window.
- **Opens score** (called the HTF score before addendum 3): the month open and week open are the opens of the first session of D's calendar month and Monday-to-Friday week (`periodOpenAt`, the STP definition), so on the first session of a month or week the open is D's own open. Null when either period starts at the first bar of the series.
- **HTF MA score (addendum 3, 09:58 ET):** the same weighted pairwise method on the close, SMA10, SMA20 and SMA50 of completed calendar weeks (`buildTf` with `calendarWeeks`) and months (`htfMaAt`, bars before D's own period; "close" is the last completed period's close, the same reading as the 20/50 states of table 2). Pairs and weights: close>10 = 10, close>20 = 20, close>50 = 50, 10>20 = 20, 10>50 = 50, 20>50 = 50 (total 200). HTF MA score = 2/3 monthly + 1/3 weekly; either part null makes it null. **History:** a part with 50 or more completed periods uses the full stack; with 20 to 49 it falls back to its 10/20 pair (close>10 = 10, close>20 = 20, 10>20 = 20; total 50), the same reading for the weekly part on its few early sessions; under 20 is null, never 0. Table 8 counts SPY and sector sessions by year as full / fallback / n/a. The monthly SMA50 needs 50 completed months, which the 5-year ETF cache reaches only in 2025-04, so `scripts/backfill-etf-long.ts` fetches SPY and the sector SPDRs from 2010-01 into `scripts/output/backfill-etf-bars-long/` (not the shared ETF cache, so no other run reads a changed file); E18 reads that directory when a file is there and the 5-year cache otherwise, and the report header says which. A missing sector file is the "no-sector" row as before.
- **Bias score:** (daily MA score + HTF MA score + opens score) / 3 for the tries (Chris 09:58 ET: "HTF opens can also influence bias. HTF MAs as well."). Any missing part is no score; a part with weight 0 in a sensitivity row is not needed. UP at ≥ +0.5, DOWN at ≤ −0.5 (inclusive, compared with a 1e-9 tolerance), CHOP between. Worked (in tests): daily 0.944, HTF MA 1.0, opens −0.333 is 0.537 (UP); opens −1 gives 0.315 (CHOP). Sensitivity rows for every try (not tries, count stays 3): thresholds 0.33 and 0.67, 2/3 daily MA + 1/3 opens and 1/2 + 1/2 (both without the HTF MA; the earlier 0.52 UP / 0.31 CHOP example), the unweighted daily MA score, **rolling opens** (open[19] for the month open and open[4] for the week open, bars D−19 and D−4, same 2/3 and 1/3; null under 20 bars; addendum 2, 09:49 ET) and the **monthly-flow gate** (UP also needs close > the calendar month open, DOWN also close < it, for SPY and the sector; equal or no month open fails the gate; a gated-out UP or DOWN reads CHOP; addendum 2).
- **No score:** a trade with no SPY bias is no trade in every try and is counted. CHOP is no trade, counted separately.
- **E18b sector:** the stock's profile sector SPDR (live profile, then the 23o research cache), bias at D by the same rule. Needs the same bias as the direction (UP for a long, DOWN for a short). No profile sector or no cached ETF bars is the "no-sector" row, which E18b and E18c do not trade; a sector with no bar on D, or no score, is "n/a" and also not traded. Both are counted in "Trades a try can't place".
- **E18c room:** a level of exactly 1.0 ATR is kept; no level in the way (null) counts as room; a trade with no 23j HTF row is dropped and counted.
- **Weekly and monthly 20/50 (table 2):** SMA20 against SMA50 of the closes of completed calendar weeks (`buildTf` with `calendarWeeks`) or months before D's period, so the current week or month never enters. Under 50 completed periods is null, reported as its own row "n/a (< 50 periods)". "equal" is its own state. The monthly state is null for any D under about four years into the series, so expect many n/a rows in the monthly column.
- **Table 7 (addendum 2):** BUTN, Mechanical I, Mechanical II and the two together, longs only, base trades: the stock's own close against its calendar month open and week open at D (`opensPosByDate`: above both, above the month and below the week, below the month and above the week, below both; equal to either open is its own "at an open (equal)" row; no open is n/a), with trades and mean net R against the control, overall and by SPY bias. Table 7a uses the calendar opens, 7b the rolling opens (open[19], open[4]).
- **Table 6:** BUTN, Mechanical I, Mechanical II and the two together, longs only, base trades. The stock's MA score is the weighted score on its own daily bars at D (null under 200 sessions, "MA n/a"); buckets ≥ 0.8, 0.5 to 0.8 (0.5 inclusive), < 0.5 (including negative). SPY bias is the tries' (2/3 + 1/3, 0.5).
- **Whipsaw (table 3):** a change is two consecutive scored sessions with different biases, counted in the later session's year.
- **Cuts:** the halves and newest-30% cuts use the headline base trades, as E15. The 2022 flag: more than half of a positive short-side total R in 2022. The promotion bar runs on the unsized R of each try against its matched control.
- **Spot check:** SPY's and XLV's MA score, HTF MA score, opens score, bias score and bias on 2022-02-28 are always printed, then HUM's trades that day if any.
## 23al: E20 as built (2026-12-21)

`src/lib/eval/explore-e20.ts`, `--explore e20`. No shared module changed. `explore-e17.ts` gains `e17BaseTrades` (the E3 base tagged with the E17 flags, nothing else); `e17SymbolTrades` now calls it, so E17's output is unchanged (tested: the base trades and flags are byte-identical to the base of `e17SymbolTrades`). Readings where the spec is silent (before any run):

- **Base:** the E17 base population (`e17_base`) is the E3 base (BUTN long, 23e base screen, earnings ≤ 5 excluded, size 1.0, stop entry, exit B), the same trades E15 runs through `e3SymbolTrades`; headline ATR14 at D ≥ $1.50.
- **Inputs:** E15b is `dispersionRegime(spy, sector ETFs)` looked up at the trade's trigger date D (true / false / null: under 126 sessions of values, or no ETF value). E17e is the flag E17 sets (an HTF trigger, a weekly BUTN, an inside-week breakout or a weekly mech1 / mech2, in the last 4 completed 23j weeks), null when the weekly history is too short.
- **Nulls:** a trade with either input null is in neither try and in no cell of the 2x2. "Either" is not guessed from one known true input, because E15b's and E17e's own reports exclude a null trade from "in". The report counts E15b-null, E17e-null and either-null by year.
- **Cuts and bar:** halves of the session list; the newest 30% from the headline base trades; the 7-check promotion bar on each try against its matched controls, as E15.
- **Weak by construction:** E15b was proposed after the vault halves and E17e's 4-week window after E3-9, so a PASS is a weak candidate (the report says so).
- **Descriptive:** the 2x2 table (trades, net R, control R, vs control, win rate, ≥ 3R, total R, halves, newest 30%, trades and total and mean R by year), the overlap (E15b-in, E17e-yes, both, either, and each share of the other).

## 23an: live market and sector bias log as built (2026-12-21)

Log only. Starts the forward record of the bias that E18 (23aj) tests on history. No score, stage, label, size or `RECOMMENDATION_RULE_PATHS` change.

- **One definition:** `src/lib/harvester/universe/bias.ts` holds `maSignsAt`, `maWeightedAt`, `maScore`, `htfThirdsAt`, `htfScore`, `htfMaOf` / `htfMaAt` / `htfMaScore`, `biasScore`, `biasOf` (threshold 0.5, 1/3 weights) and `liveBiasRow`. `explore-e18.ts` imports and re-exports them. A test checks the re-exports are the same function objects and that `liveBiasRow` equals `pointScore` / `pointBias` on `biasSeries` at the same session.
- **Table:** `MarketBias` (migration `20261221180000_market_bias`), unique on `date` + `symbol`, scores nullable, `htfFallback` boolean. `date` is the ET session date as text, like `UniverseSnapshot.sessionDate`.
- **Harvest:** `run-harvest-remote.ts` calls `computeLiveBias` right after the layer ETF histories are built (the bar store is refreshed by then), on `etfHist` (store plus this run's chart), falling back to the store. SPY and `Object.values(SECTOR_ETFS)`. `postBias` sends one POST to `/api/harvest/bias`; the route validates with zod and upserts through `writeBiasRows`. A symbol with no bars or an exception is a `[bias]` warning; a failed post returns 0. Nothing throws into the harvest.
- **Monthly part (review fix):** the bar store keeps 600 sessions (~28 months), too few for the monthly SMA50, so each harvest fetches the 12 bias symbols' own monthly chart (`interval=1mo&range=10y`, through `fetchYahooChart`, 12 requests per harvest) and builds the monthly HTF MA part from its completed months (the forming month dropped). The weekly part stays on the store (~120 weeks). `htfFallback` is true only when the fetch fails, returns under 20 completed months (the store's months are used, never invented) or returns 20 to 49 (10/20 pair); each logs a `[bias]` warning.
- **Look-ahead:** the row at session S uses bars <= S only; S is the last bar dated before today (ET).
- **Summary:** `[bias] SPY UP (0.71) @ 2026-12-18; sectors 7 UP / 3 CHOP / 1 DOWN of 11`, logged and appended to the harvest-ok message.
- **Short history:** a series with under 200 sessions (a new ETF) stores null scores, never 0.
- **Not done:** any use in scoring or sizing; a `harvest-health` check for missing bias rows; a Pine comparison.

