# Workflow: builder and reviewer sessions

Two Claude sessions work on this repo:

- **Builder**: the Claude Code session that writes code and opens PRs.
- **Reviewer**: Chris's planning session. It reviews each PR, then approves it or requests changes.

Chris is the decision-maker. Questions either session can't answer go to him.

## Item order

1. Network check (report only, no PR)
2. `sec-insider.ts` investigation: what `pl=50` does, plus the https switch (small PR)
3. PR 1-0: liquid volatile universe and graduation watch
4. PR 1a: bar-feature module
4b. PR 1g: STP daily signals (spec: docs/STP-SIGNALS.md)
4c. PR 1h: full option chains from Cboe (options data is a priority)
5. PR 1b: days to earnings (implied volatility moved to 1h)
6. PR 1c: market regime fields
7. PR 1f: sector and industry rotation
8. PR 1d: AI model update and prompt caching
9. PR 1e: Yahoo fetch resilience
10. Phase 2 item 2a (finish the open review)
11. **S1: security fixes** (spec: docs/SECURITY-S1.md). Do this before 2b.
12. Phase 2 items 2b to 2e (done 2026-11-24; 2b-2 dropped, 2d deferred to Phase 3)
13. **P3-0a: harvest health report** (spec: docs/PHASE3-PREP.md)
14. **P3-0b: validation harness and pre-registration** (spec: docs/PHASE3-PREP.md). Built on fixtures now; run on real data from week 6.
15. **P3-0c: universe-wide daily snapshot** (spec: docs/PHASE3-PREP.md). Has a migration, so Chris merges. Do it right after P3-0b: data only accumulates once it's deployed.
16. **S2: source resilience for Capitol Trades and StockTwits** (spec: docs/PHASE3-PREP.md). Retries merged (#36); the Financial Datasets fallback is on hold.
17. **P3-0d: sector features for the universe snapshot** (spec: docs/PHASE3-PREP.md). Has a migration, so Chris merges.

18. **S3: typecheck `scripts/` in CI.** `tsconfig.json` excludes `scripts/`, so a duplicate `const` in `run-harvest-remote.ts` passed CI on #37 and would have crashed the harvester. Add `tsconfig.scripts.json`, which extends the base config and includes `scripts/**/*.ts`, and run `npx tsc --noEmit -p tsconfig.scripts.json` in `ci.yml`. Fix whatever it finds. No runtime change.
18b. **P3-0g: price-history backfill, runs before P3-0e and P3-0f** (spec: docs/PHASE3-PREP.md). No migration.
19. **P3-0e: liquid crypto universe, log only** (spec: docs/PHASE3-PREP.md). Has a migration, so Chris merges.
19b. **P3-0e2: CoinMarketCap as the second crypto-universe provider** (spec: P3-0e step 1b in docs/PHASE3-PREP.md). No migration.
20. **P3-0f: macro context fields, log only** (spec: docs/PHASE3-PREP.md). No migration: they go in `Scan.regimeFeatures`.
21. **P3-0h: harness fix, low-cardinality features are categorical** (spec: docs/PHASE3-PREP.md). No migration.
22. **P3-0i: STP trigger trade simulation on the backfill** (spec: docs/PHASE3-PREP.md). No migration. Pre-register before the first run.
22b. **P3-0i2: live rolling-open STP keys** (spec: P3-0i step 1c, live logging). No migration.
22b1. **P3-0i4**: max 3 adds, sector-profile fetch fix plus a backfill script, simulation outlier lines, rerun (PHASE3-PREP §P3-0i4). Before 22b2.
22b2. **P3-0i2b**: persistent bar store for the live swing keys (PHASE3-PREP §P3-0i2b). After #69.
22c. **P3-0i3: historical earnings dates from SEC EDGAR 8-K item 2.02** (spec: docs/PHASE3-PREP.md). No migration. Lets EGOP be simulated on the backfill.
22d. **P3-0j**: stock selection funnel, daily top-5 by R/R, pullback entry, macro-event sizing and stops, earnings rules (PHASE3-PREP §P3-0j). Pre-register its 10 comparisons in PHASE3-PREREG.md before any run.
22e. **P3-0j3**: pullback sizing fix, after-trigger controls for all patterns, event-rule counterfactual, R/R diagnostics, then rerun (PHASE3-PREP §P3-0j3).
22f. **P3-0k**: aligned-trend setups (opens and MA stack and slope on the stock, industry, sector and market; R/R ≥ 3; optimal entry off support), 4 pre-registered comparisons. After 22e.
22g. **P3-0l**: smart-money and sentiment watchlist (live log-only, entry readiness at R/R ≥ 3, volume-spike backfill descriptive). After 22f.
22h. **P3-0k3**: aligned trend v2 (stock MAs close > 20/50 in either order > 200, weekly or rolling-5 open, one of the named Finviz screens; monthly, rolling-20, sector, market and industry feed size only), 4 pre-registered comparisons, provisional.
22i. **P3-0m**: options-flow results as log-only `opt_*` features on universe and `watch_only` snapshot rows (universe from the run cache; `watch_only` fetched, cap 150, no Signal rows); the 89 `SCAN_SYMBOLS` outside the universe back in the options-flow scan with OPTIONS_FLOW signals (amended 2026-11-26, #91).
22j. **P3-0n**: free history backfills, EDGAR Form 4 insider transactions (2 yr, filing-time), FINRA short interest (publication-date), FINRA daily short volume; log-only.
22k. **P3-0p**: House Clerk PTR congress trades (2-yr backfill, filing-date), Capitol Trades as fallback.
22l. **P3-0q**: ApeWisdom Reddit mentions (verify free access first), Reddit scraper as fallback.
22m. **P3-0o**: IBKR options via local IB Gateway, paper and read-only; side-classified premium. **Deferred (Chris, 2026-11-25): don't start.** Needs the IB setup and approval of the `@stoqey/ib` dependency first.
22n. **OPS-1**: harvest dead-man's switch (optional `HEALTHCHECK_URL`, start/success/fail pings with health summary).
22o. **P3-0k4**: move detector (start: higher swing low, butn, or ≤ 3 ATR 20-session range breakout passing F25/F22; end: brutn on above-average volume, broken mX/pmX level, lower high + lower low, failed breakout), move profile from completed moves, gate `pauses_so_far` ∈ {1,2} and `move_used` ≤ 0.5 replacing the P3-0k3 room gate. Provisional.
22p. **P3-0k5**: 5-year backfill window for bars, ETFs and every history source (null before a source's first date), survivorship split in reports. Can run in parallel with 22o; rerun P3-0k3/0k4 after both.
22q. **P3-0k4 volume amendment**: U-turns (start, pause, entry) need volume > the prior-20-session average; inside days need volume < it; P3-0k4 only. Merge before the 5-year run.
22r. **P3-0k4 Livermore amendment**: exit D (hold to move end), RS20 vs sector gate, failing-leaders block (two-pass), saturation end rule, confirmed-breakout entry `p3k4_brk`; 4 provisional comparisons added. Merge before the 5-year run.
22s. **P3-0k4 Wyckoff amendment**: accumulation / distribution ranges (20–60 sessions, ≤ 4 ATR, prior trend ≥ 4 ATR, up/down volume ≥ 1.2, A/D slope), sign-of-strength entry `p3k4_wyk` at fixed 0.25 size, distribution end rule, watchlist source `wyckoff`; 2 provisional comparisons. Can follow 22r.
22t. **STP trigger defs v2055**: butn/brutn without the close > prior close / prior low conditions (gaps count), volume vs the 20 prior bars; inside needs volume below it; one definition in stp.ts, stp-rolling.ts, moves-sim.ts and live. Do before 22q–22s.
22u. **P3-0k4 HTF moves**: moves from the weekly / monthly state (close vs rising 20-week SMA plus monthly or rolling-20 open), daily end rules only below the daily 20 SMA, exhaustion end, hindsight extreme vs end-known bar, 3-session minimum, chop filter, SPY move list. Replaces the daily-only detector; with 22q–22s, before the 5-year run.
22v. **P3-0l watch entries**: the four STP triggers within the 10-session watch window, R/R ≥ 3, no earnings ≤ 5, no other gates, fixed 0.25 start then adds, one re-entry; backfilled insider (Form 4 code P), congressional (PTR filing date) and volume-spike populations, 4 provisional comparisons. Needs 22t. Plus: chop-breakout trigger, R/R from the median completed move, conviction score 0–5 (sector HTF, sector RS, weekly + monthly opens, F28 / 20-day high, chop breakout) → size 0.25 / 0.5 / 1.0; 2 more comparisons. Needs 22u for moves and ranges. Plus descriptive VCP (≥ 2 contractions each ≤ 0.75× the prior, 10-session volume dry-up) and breakout-extension (≤ 1 ATR vs > 1, bands) splits on every chop-breakout population.
22w. **U-turn trend on rolling opens only** (STP v2058): butn/brutn trend 3 bars back = rolling 5/20 opens, calendar condition dropped; descriptive count of U-turns it removes. Before the 5-year run.
22x. **RSP/SPY breadth split** (descriptive): RSP joins the ETF fetch; `breadth_narrow/mixed/broad` from the ratio vs its rising/falling 20-session SMA; every population split by it in the report; live key. Before the 5-year run (one more ETF fetch).
22y. **22w cleanup** (no behaviour change): `uturnTrend3` in `stp.ts` and `rollingHtfOpensAt` in `stp-rolling.ts` share one rolling-opens function; fix the stale "calendar or rolling" comment in `moves-sim.ts`. Proof of no change: identical trades CSV from `simulate-aligned` on a saved fixture or the 2-year backfill. Last merge before the 5-year run; its commit is the freeze (PHASE3-PREREG "Freeze before the 5-year run").
22z. **Forward tests F1 / F2** (PHASE3-PREREG "Forward tests F1 and F2"): a `--forward` mode for `simulate-aligned` that reads the live bar store and keeps triggers dated ≥ 2026-12-01; populations `fwd_butn_long` (F1) and `fwd_all` + `fwd_stop05` (F2, the stop 0.5 ATR14 further out with dollar risk held constant, paired by trade). Interim reports are labelled interim until ≥ 150 trades / pairs and ≥ 3 months. No change to any existing population or to the live harvest. Also run `fwd_stop05` once on the 5-year backfill, labelled descriptive.
23a. **Trade path columns** (log only): add to the trades CSV and `Trade`: `atr_entry` (ATR14 at D), `risk_atr` (initial risk ÷ ATR14), `mfe_r` / `mae_r` (best and worst excursion from the fill to the exit, on bar highs and lows, in R of the initial risk), `bars_to_mfe`, and for exits `stop` / `stop_gap` / `be_stop` only `post_stop_mfe_r_10` (best favourable excursion in the 10 sessions after the exit bar, from the original entry, in R; null when fewer than 10 sessions remain). Excursions use bars ≤ the exit bar, except `post_stop_mfe_r_10`, which is a hindsight column and never feeds a rule. Proof of no change: `r_net`, `exit_reason` and every population count identical to the b835d8b run on the same data.
23b. **Vault backfill, 2016-12-01 to 2021-11-30** (PHASE3-PREREG "Research protocol"). Add `--from` / `--to` to `backfill-snapshot`, `simulate-stp` (ETF fetch), `backfill-earnings`, `backfill-form4`, `backfill-finra`, `backfill-house-ptr` and `simulate-aligned`, with a separate cache root `scripts/output/vault/`, so nothing is shared with the 5-year caches. Keep 300 warm-up days before `--from`.
   - Extend the macro calendar back to 2016-11 (FOMC, CPI, NFP from the official schedules).
   - Report coverage per source: House PTRs and FINRA may start later than 2016. Record it, don't backfill around it.
   - `simulate-aligned --vault --candidates <file>`: runs only the populations named in the file and prints only those comparisons, with no descriptive sections, no gate-by-gate counts and no SPY move table.
   - Backfill only for now. The first vault run waits for a candidate that clears the promotion bar.
23c. **Exploration E1: earlier breakeven + one re-entry** (Chris, 2026-11-30; exploration on the 5-year backfill, PHASE3-PREREG "Research protocol"). Six variants, each logged as a row in `backtesting-experiments.md` before the run. No other variants in this item.
   - **Breakeven triggers** (the stop moves to the entry price; live from the next bar; never loosens; the existing add-breakeven, trail, event and earnings rules are unchanged):
     - BE1: a close ≥ entry + 1R (shorts mirrored);
     - BE2: a high ≥ entry + 1 ATR14(D);
     - BE3: at the close of the 3rd session after the fill, if the close is beyond the entry.
   - **Re-entry (R variants BE1R, BE2R, BE3R):** after a `be_stop`, `stop` or `stop_gap` exit, re-enter once on the next STP trigger in the same direction within 10 sessions of the exit. Conditions: the HTF state (P3-0k4 `htf_long` / `htf_short`) still agrees, and the close is beyond the original initial stop. One re-entry per setup, same sizing and the same BE rule.
   - **Scoring:** per setup, setup R = the first trade + its re-entry. Paired against exit B on the same setup.
     - Report: paired mean, the BE-exit share, the re-entry rate, re-entry expectancy, the share of BE exits whose `post_stop_mfe_r_10` (23a) reached 3R, and results by half and for the newest 30%.
     - Populations: `p3k3_all` and its butn long subset.
     - Judged against the promotion bar. The count of tries is 6.
   - Needs 23a first, for `post_stop_mfe_r_10`. No change to exit B, F1 or F2.
23d. **Exploration E2: move detector variants** (Chris, 2026-11-30; exploration on the 5-year backfill). In the b835d8b run the median move had 1 leg, mX/pmX breaks below the 20 SMA ended 26,463 of 50,269 long moves, and HTF-flip starts failed 37% of the time, so the P3-0k4 gate passed 3 candidates. Three detector variants, each logged in `backtesting-experiments.md` before the run. The gate cutoffs (`pauses_so_far` ∈ {1, 2}, `move_used` ≤ 0.5, profile rules) are unchanged.
   - **E2a, pullbacks are pauses:** brutn, saturation, armed mX/pmX, failed breakout, distribution and exhaustion never end a move. Each logs a pause instead. A move ends only on structure (lower high, then a close below the last confirmed swing low) or a weekly close with the HTF state false. Shorts mirrored.
   - **E2b, confirmed HTF starts:** an HTF flip alone doesn't start a move. While the HTF state holds, the move starts at the first daily start (higher swing low, butn, or range breakout), anchored as now. End rules as primary.
   - **E2c:** E2a and E2b together.
   - **Report per variant, beside primary:**
     - the profile table (moves, failed starts, chop, median size, legs, duration);
     - the gate-by-gate counts;
     - the SPY move table from 2025-11;
     - trades and matched controls for two bases: (1) `p3k4` with every existing P3-0k4 gate, and (2) the move gate alone on every STP trigger (`p3k3_all` base, earnings ≤ 5 excluded);
     - each by half and for the newest 30%, plus the `pauses_so_far` and `move_used` breakdowns.
   - Judged against the promotion bar. The count of tries is 6 (3 variants × 2 bases). No change to the primary detector, P3-0k4, F1 or F2.
23e. **Research universe and base screen** (Chris, 2026-12-01). Research datasets only: the live harvest universe (PR 1-0) and live labels are unchanged.
   - **Base screen:** price ≥ $5, 63-session average volume ≥ 1M shares, ATR14 ≥ $1.50, all evaluated per session on bars ≤ D (`MIN_AVG_VOLUME` → 1,000,000 for the research `screensOn`; add the price floor). Record `atr_ge_1` on every trade, so the $1.00 ATR variant is a split, not a rerun.
   - **Symbol list:** replace "today's universe members" with every common stock in the Nasdaq Trader symbol directory (NYSE, Nasdaq, NYSE American; ETFs, funds, warrants, units, rights and preferreds excluded) that passed the base screen on at least one session in the window. Delisted names are still missing: record the count and the survivorship note.
   - **Data:** backfill bars, earnings, Form 4, FINRA and House PTRs for the added symbols. This is additive: existing cache files are kept, for both the 5-year window and the vault (`--from` / `--to`). Show the symbol count before and after, and the NAS runtime and peak memory of a 5-year `simulate-aligned` run. If the heap won't fit in 6 GB, process symbols in batches instead of raising the heap.
   - Every trade records `in_old_universe`, so results can be split by the old and new symbol sets.
   - Tests on fixtures: the directory parser and the exclusions, and the base screen at the 1M / $5 / $1.50 boundaries.
23f. **Illiquid vs universe report** (log only). From the live DB: every ticker surfaced by social, insider, congressional or volume-spike sources, split by stage FILTERED / `illiquid` vs in-universe. Show forward 5-, 10- and 20-session returns from the next open, by source, with counts. Answers whether the PR 1-0 universe filtered out real opportunities. No backfill: live rows only, with the date range stated.
23g. **Exploration E4: room calibration** (needs 23a). For every `p3k3_all` trade, compute the room to resistance in R under five estimators, all from bars ≤ D:
   - (a) the nearest confirmed swing high (k = 2) above the entry (shorts mirrored);
   - (b) the 60-session high;
   - (c) the usual move remaining (median completed move × ATR − (entry − move low), as P3-0l);
   - (d) the 252-session high.
   - (e) the nearest active bearish fair value gap above the entry, daily or weekly (23j definition; needs 23j).

   Open air (no level above) is reported as its own bucket. For each estimator, bucket the predicted room (< 1, 1–2, 2–3, 3–5, ≥ 5 R, open air) and show per bucket: trades, the share whose `mfe_r` reached 3R, median `mfe_r` and expectancy, plus the Spearman correlation of predicted room with `mfe_r`. Measurement only, no gate. The count of tries is 5; choosing one as a gate later is its own logged try.
23h. **Exploration E5: more adds, and holding capped trades through events.** Three variants, paired by trade against exit B on `p3k3_all`, each logged before the run:
   - **E5a:** up to 5 adds (+2, +4, +6, +8, +10 ATR, 50% of the initial size each, the same breakeven-at-weighted-cost and trail rules);
   - **E5b:** once a trade has 3 adds and its stop is at or beyond breakeven, the in-hours event rule and the earnings exit don't apply. The trail still does.
   - **E5c:** both.

   Report: paired mean, total R and R per month, the add-count table, the exit-reason mix, and the peak position size (× initial shares and × initial risk dollars). Judged against the promotion bar.
23i. **Exploration E6: structural breakeven (Order Flow Masterclass module 3).** The stop moves to the entry once the trade has (1) reached entry + 1 ATR14(D) and then (2) pulled back and printed a confirmed 3-bar fractal low above the entry (the low below both neighbours, confirmed on the close of the next bar). Live from the bar after confirmation; never loosens; the other exit B rules are unchanged. Two variants: E6 and E6R (E6 plus E1's single re-entry rule), scored per setup as 23c. The count of tries is 2.

23j. **HTF assessment features** (log only; Chris, 2026-12-01). Our timeframes are the course's shifted up one level: the course uses 5 m / 60 m / 1 D, we use 1 D (entry) / 1 W (trend) / 1 M (order flow). This item applies the stock tools to higher timeframes and to the stock's context.
   - **Series:** the stock, its industry ETF, its sector ETF, and SPY / QQQ / DIA / IWM.
   - **Timeframes:** daily, weekly and monthly.
   - **What to compute** on each series and timeframe, causally at D, using completed weekly and monthly bars plus only the current period's open:
     - the MA stack: 10 / 20 / 50 / 200, and each one's slope;
     - the calendar and rolling opens state;
     - the STP triggers on that timeframe (inside bar on below-average volume, BUTN / BRUTN on above-average volume, mech1 / mech2) and the bars since each fired;
     - an inside week / month breakout;
     - the nearest k = 2 swing support and resistance, in ATR of that timeframe;
     - the Wyckoff box state (accumulation / distribution / chop, 20–60 bars ≤ 4 ATR);
     - saturation and exhaustion flags;
     - the RS line vs SPY and vs the sector ETF, with new-high flags for the RS line and for price;
     - the 26-week RS percentile across the research universe;
     - the sector's rank of 11 over 1 week, 1 month and 1 quarter.
     - **fair value gaps** (Chris, 2026-12-01), daily and weekly, stock only. A bullish FVG forms at bar t when low[t] > high[t−2] and the gap is ≥ 0.25 ATR of that timeframe; the zone is [high[t−2], low[t]]. Bearish is the mirror. A gap is *active* until a close beyond its far side, which invalidates it. A low inside the zone without such a close marks it *tested*, and it stays active. Gaps older than 60 bars drop off. Columns:
       - the nearest active bullish FVG below the close and the nearest active bearish FVG above it, each as distance in ATR, height in ATR, age in bars and times tested;
       - `fvg_hold_bull` / `fvg_hold_bear`: the bar's low (high) entered an active gap in the last 3 bars, and no close went beyond its far side.
   - Written to the trades CSV as columns (prefix `d_`, `w_`, `m_`; `sec_`, `ind_`, `mkt_`).
   - No population, gate or score changes. Tests on fixtures: weekly and monthly bar building (calendar week / month, a month that starts midweek resets the week as the course says), no look-ahead (changing bars after D leaves every column unchanged), and each detector on the weekly series.
23k. **Exploration E3: trend and context decomposition** (Chris, 2026-12-01; needs 23e and 23j). Base: every BUTN long passing the 23e base screen with earnings ≤ 5 excluded (the F1 rule on the backfill). Each test is the base plus one condition, alone, scored against the bare base and its matched control. Each is logged before the run. The count of tries is 11.
   - **E3-1:** close above the calendar monthly and weekly opens.
   - **E3-2:** close above the rolling 20 and 5 opens.
   - **E3-3:** daily 20 SMA > 50 SMA.
   - **E3-4:** market. SPY, QQQ and DIA all above their daily 50 SMA, and SPY above its 200.
   - **E3-5:** sector. The stock's sector ETF in the top 3 of 11 on at least 2 of the 1-week, 1-month and 1-quarter lookbacks.
   - **E3-6:** leader. A 26-week RS percentile ≥ 80 (O'Neil: leaders averaged the 87th percentile before big moves).
   - **E3-7:** leader first. The RS line vs SPY made a 52-week high within the last 20 sessions, before price did.
   - **E3-8:** weekly trend. The weekly 10 SMA above the weekly 20 SMA, both rising.
   - **E3-9:** HTF trigger. A weekly BUTN, an inside-week breakout or a weekly mech1 / mech2 in the last 2 completed weeks.
   - **E3-10:** sector in sync. The sector ETF passes E3-1 and E3-8 on its own bars.
   - **E3-11:** fair value gap hold. `fvg_hold_bull` is true on the daily or weekly series at D (23j definition).

   Also reported, descriptive only: every 23j column as a split on the base (quintiles or states), so the next round of hypotheses comes from these columns, not from re-cutting the tested conditions.
23l. **Exploration E7: well-bid FVG entry** (Chris, 2026-12-01; needs 23e and 23j). The course's well-bid entry, when it completes a fair value gap, means entering on candle 3 of the gap: the displacement continuation, where E3-11 is the pullback retest.
   - **Trigger at D:** D is well-bid (a higher high, a higher low, a close above the prior bar's high, close > open), and D completes a bullish FVG (low[D] > high[D−2], gap ≥ 0.25 ATR). Shorts mirrored (well-offered, bearish FVG).
   - **Order:** a buy-stop at D's high + fudge. The initial stop is the gap's far side (high[D−2]) − fudge, because the gap is the support the setup depends on.
   - **Everything else:** base = the 23e base screen, earnings ≤ 5 excluded, exit B with adds, matched control.
   - **Report:** whole, by half and for the newest 30%, long and short. Also show the FVG hold (E3-11 entries on the same gaps) beside it, for the same gaps: entering at formation vs on the retest.
   - The count of tries is 1, judged against the promotion bar.
23m. **Exploration E8: short squeeze longs** (Chris, 2026-12-01; needs 23e). Bullish setups in heavily shorted stocks, entered at ¼ size: the GME / AMC play.
   - **Short data, point in time:**
     - FINRA short interest, as of its publication date (not its settlement date);
     - shares outstanding from EDGAR company facts (`dei:EntityCommonStockSharesOutstanding`) as of each filing's acceptance date. This is a new cached backfill, one request per CIK, additive, for the 5-year window and the vault.
   - **Columns on every trade:**
     - `si_pct_out` (short interest ÷ shares outstanding, a short-float proxy that runs a little low because float < shares outstanding);
     - `days_to_cover` (short interest ÷ the 20-session average volume);
     - `si_change` (vs the prior publication);
     - each column's age in days.
   - With these columns, F07 and F16–F19 can be computed on the backfill using `si_pct_out` in place of short float. Label them as the proxy.
   - **Candidate:** `si_pct_out` ≥ 20% (Chris's F16 threshold) on the 23e base screen, earnings ≤ 5 excluded.
   - **Entry:** any of a BUTN, an F19 day (new 20-day high), or a confirmed chop breakout (the P3-0l definition), long only. Size fixed 0.25, then exit B adds. Matched control drawn from the same candidates on non-trigger days.
   - **Report:** whole, by half and for the newest 30%. Descriptive splits:
     - `days_to_cover` quintiles;
     - `si_change` rising vs falling;
     - which trigger fired;
     - F17 / F18 state;
     - `atr_ge_1_50`;
     - the top 20 trades by R, with symbol and date.
   - Social-sentiment history doesn't exist on the backfill, so the "dumb money" crowd signal is live only. Note it in the report.
   - The count of tries is 1, judged against the promotion bar. The January 2021 (GME) and June 2021 (AMC) squeezes fall in the vault window, so nobody opens vault rows for them before a vault run.
23n. **Exploration E9: emerging trends vs established** (Chris, 2026-12-01; needs 23e and 23j). The opens (E3-1) confirm a trend that already exists. E9 tests whether the transition into a trend does better.
   - **Base:** the E3 BUTN-long base. The established reference is E3-1: close above the calendar monthly and weekly opens.
   - **Scoring:** each test is the base plus one condition, scored against the bare base, against E3-1 and against its matched control, with its overlap with E3-1 (the share of trades in both).
   - **Logged columns** (23j-style, on every trade): `m_open_dist_pct` / `w_open_dist_pct` (close vs the calendar monthly and weekly open, %) and the same in ATR14.
   - **Tests.** Each is logged before the run; the count of tries is 7.
     - **E9-1, stage 1 → 2 (Weinstein):** in the last 2 completed weeks, a weekly close above the 30-week SMA with weekly volume ≥ 2 × its 10-week average. The 30-week SMA's 4-week slope is ≥ 0, after ≥ 13 weeks in which it was ≤ 0 or within ±2% of flat.
     - **E9-2, change of character:** in the last 10 sessions, a close above the last confirmed lower swing high (k = 2), after a higher swing low formed below it.
     - **E9-3, 50 SMA turning:** the 50 SMA's 10-session slope turned from ≤ 0 to > 0 in the last 20 sessions. The close is above the 50, and the 200 SMA's 20-session change is within ±0.5% (flattening).
     - **E9-4, accumulation while flat:** the 50-session up-volume ÷ down-volume ≥ 1.5, with the close within ±10% of the close 50 sessions earlier.
     - **E9-5, RS turning:** the 26-week RS percentile rose from < 50 to ≥ 80 within the last 40 sessions.
     - **E9-6, HTF open turn:** the current or previous calendar month is the first to close above its open after ≥ 3 consecutive red months.
     - **E9-7, Chris's TradingView screen thresholds:** the close ≥ +0.25% vs the close 5 sessions earlier (TradingView Perf 1W) and ≥ +1% vs the close ~21 sessions earlier (Perf 1M). Both are minimums, not a band; his Movers and Sector Rotation screens exclude everything within ±0.25% / ±1% as flat. Calendar-open version as a split: ≥ +0.25% above the calendar weekly open and ≥ +1% above the monthly open. The `*_open_dist_pct` columns give the full curve as a descriptive split in bands: < 0, 0–0.25, 0.25–1, 1–3, 3–6 and ≥ 6%, and the same in ATR bands.
   - Judged against the promotion bar. E8 (23m) covers the short-interest test.
23o. **Sector and industry groups** (Chris, 2026-12-01; log only, needs 23e). The ETFs are flow gauges, not trades. Their own volume and volatility don't matter; a group matters when stocks inside it pass the 23e base screen.
   - **One list:** `src/lib/harvester/universe/groups.json` replaces the hand-built `industryEtfFor` map and is the only sector / industry map. It holds Chris's blue list (11 SPDR sectors, industry ETFs, VXX, USO, UNG, GLD, SLV, DBA, bonds), plus SOXX, XBI, COPX, CIBR, IBIT and WGMI, each with the Yahoo industries it covers. Every caller (sector rotation, the layers, RS20 vs sector, E3, 23j) reads this file.
   - **Synthetic industry indices:** for every Yahoo industry (Finviz uses the same names) with ≥ 5 directory common stocks, an equal-weighted daily index built from the member stocks' returns, on bars ≤ D. Equal-weighted shows breadth of flow rather than one mega-cap. The industry changes are point-in-time only as far as Yahoo's current classification allows, and the report notes this. The 23j tools run on these indices like on an ETF, giving `grp_` columns.
   - **Coverage report** (each research run): per ETF and per industry, the count of member stocks passing the base screen on D, averaged over the window, and the latest count. An ETF or industry is flagged "no tradable members" only when that count is 0 over the window. Nothing is removed automatically: Chris decides.
   - **Cap vs equal weight** (Chris: "like SPY / RSP"). Every cap-weighted ETF in the map gets an equal-weight twin, used as a ratio (twin ÷ ETF) with the 22x narrow / mixed / broad rule. Columns `<etf>_ew_state` go on every trade for the stock's sector and industry, plus the market.
     - Real twins where they exist: SPY/RSP, QQQ/QQEW, XLK/RSPT, XLF/RSPF, XLV/RSPH, XLI/RSPN, XLP/RSPS, XLU/RSPU, XLB/RSPM, XLY/RSPD, XLRE/RSPR, XLC/RSPC, XLE/RSPG (added to the ETF fetch).
     - For the other cap-weighted ETFs (SMH, SOXX, GDX, IBB…), the synthetic equal-weighted index of its industries is the twin.
     - The SPDR industry ETFs (XBI, XME, XOP…) are already modified equal-weight; they get the synthetic index as a twin too.
   - **Size rotation** (Chris, 2026-12-01: "monitor for rotation from large cap to smaller names"). IWM ÷ SPY as a ratio with the same 22x rule: `small_state` = `small_leading` / `mixed` / `large_leading`, plus the ratio's distance from its 20 SMA, on every trade. IWM is already in `MACRO_ETFS`, so no new fetch is needed. Descriptive only; testing it as a gate is its own logged try.
   - Tests on fixtures: the index arithmetic (a member missing a bar is excluded that day, not zero), the 5-member minimum, the map being the single source (no other ETF list in `src/`).
23p. **Event rule: breakeven at ≥ 1 ATR before macro events** (Chris, 2026-12-01; superseded by 23p2 on 2026-12-07, when exit B's default went back to the P3-0j rule). Build it before 23j.
   - **Decisions, in order.**
     - About 13:50, Chris picked the option "BE only at ≥ 1 ATR profit". The #155 smoke run had shown breakeven on any profit losing to both the old rule and no rule.
     - 16:31: "we've established that the trailing stop leading up to economic data is hurting us. This was intended to protect profits but i don't think we need it."
     - 17:54: "keep the b/e at 1 atr before macro events."
     - **Final rule on 2026-12-01 (exit B default until 23p2; now E10's `be1atr` alternative).** At the close before every macro event (in-hours or out-of-hours), a trade with close − fill ≥ ATR14 at that bar moves its stop to breakeven (the fill, or the weighted cost after adds). Below that, the stop is unchanged. There is no bar stop at any profit level, and the stop never loosens. Other profit protection is tested separately in 23q.
   - **E10** (`--explore e10`, tries 3, logged before the run): `p3k3_all` under the final rule, paired by trade against:
     - (a) v1, the P3-0j tiers;
     - (b) `off`, no event rule;
     - (c) breakeven on any profit.
     The trend-change study is unchanged.
   - **No event half size** (Chris, 2026-12-01: "drop the half size for out of hours event unless it has been a proven risk mitigation strategy"). In the frozen 5-year `p3k3_all` run, event-halved trades (25,528) and full-size ones (27,903) had the same tails in R: stop-gap exits 12.6% vs 12.2%, and losses of 1.5R or worse 1.54% vs 1.47%. The `event_half` column stays as a descriptive flag.
   - **Unchanged:** the earnings rule (bar stop at the closes of E−3 and E−2, sold at the close of E−1). Chris, 2026-12-01: "the earnings exits I think are still wise. those gaps can be a killer. we can always get in again after".
   - **Scope.** This becomes exit B's event rule for every research run and the live STP log. It is a scope decision with an experiment-log entry, like PR 1-0. Forward tests F1 and F2 keep the frozen v1 rule because they're pre-registered. The frozen 5-year results stay as they are.
   - Tests on fixtures:
     - the default moves a trade at ≥ 1 ATR profit to breakeven, leaves one below 1 ATR unchanged, and never sets a bar stop;
     - `off` leaves the stop untouched before every event;
     - the E10 variants (a), (b) and (c) each behave as specified;
     - the earnings rule is unchanged;
     - F1 / F2 use v1.
   - Add the step to `run-after.sh`.

23p2. **Revert exit B's macro event rule to the old P3-0j rule** (Chris, 2026-12-07 07:51 PT, "Proceed"; a default trading-rule change, Opus tier). Branch `plan/23p2-event-rule-revert`.
   - **Evidence.** E10 on the 5-year backfill at fcb0b95, 19,745 paired trades: the 23p default `be1atr` minus (a) the old P3-0j rule was −0.022R per trade, negative in half 1 (−0.024), half 2 (−0.021) and the newest 30% (−0.008). `be1atr` minus no rule was +0.004R; `be1atr` minus beany was −0.007R. The results stay off GitHub; only these summary numbers are quoted.
   - **Rule.** Exit B's default `eventRule` becomes exactly what E10 ran as (a), `v1`: at the close before a macro event, open profit ≥ 2R → bar stop (that bar's low − fudge); ≥ 1 ATR14 → breakeven (the fill, or the weighted cost after adds); otherwise hold. It never loosens. The ×0.5 out-of-hours size stays dropped (#154): E10's (a) only changed the event rule, and every E10 population used the same p3k3 v2 size without the half.
   - **Unchanged:** F1 / F2 (they pin `v1` explicitly), the earnings rule, every size.
   - **E10** keeps its four populations. (a) `v1` is the default and the pairing base; `be1atr` (the 23p rule), (b) `off` and (c) `beany` are the three alternatives, so a re-run reads correctly.
   - **Pine:** `docs/pine/stp-strategy.pine`'s `SYNC:` line and notes name the reverted rule; Pine still has no event calendar, so it isn't modelled.
   - **Records:** DECISIONS 2026-12-07 (supersedes 2026-12-01 17:54), PHASE3-PREP "23p" as built, experiment-log row 29's note and a new scope-decision row.
   - **Tests on fixtures:** the default equals `v1` trade for trade on the exit-B fixture; F1 / F2 unchanged; tests that expected `be1atr` as the default updated.

23q. **E11: market and sector reversal protection.** Chris, 2026-12-01, 16:31: "if the market or sector hits a reversal signal - BRUTN, exhaustion candle, distribution, we should set a bar stop, esp if we're more than 1 atr from the pmX. Do this for trades between 1 ATR and 3R." And at 16:41: "protect 'small' profits if the market/sector are rolling over or pausing". Exploration only; exit B is unchanged until E11 passes the promotion bar. Build it after 23o (it needs 23j's market and sector series), then 23r.
   - **Eligible trades:** at the close of session j, open profit is between +1 ATR14 and +3R, and the trade hasn't touched 3R yet (it isn't trailing).
   - **Signals.** Each is computed on SPY, QQQ, the stock's sector ETF and its industry ETF, from bars up to j only:
     - BRUTN: STP-SIGNALS.md, with the rolling 5/20 opens trend 3 bars back;
     - exhaustion candle: `moves.ts` `exhaustionAt` (22u's definition), against the trade's direction;
     - distribution: `wyckoff.ts` `wyckoffSeries` showing distribution at j.
   - **Action.** On a signal, the stop moves to the bar stop (the low of j − fudge for a long), live from j + 1. It never loosens. A short mirrors this with bullish signals.
   - **Variants** (tries 4, logged before the run):
     - E11a: market signal (SPY or QQQ);
     - E11b: sector or industry signal;
     - E11c: either;
     - E11d: E11c, only when the close is more than 1 ATR beyond the 10 SMA (the pmX distance).
   - **Paired against exit B by trade.** Report:
     - net expectancy, total R, win rate and the share of trades ≥ 3R;
     - for every trade E11 stopped: its exit B outcome, the share that went on to reach 3R under exit B (tail given up), and the R saved on those that reversed;
     - by half and for the newest 30%;
     - by signal type.
   - Tests on fixtures:
     - each signal type and its look-ahead boundary;
     - the 1 ATR / 3R eligibility edges;
     - the pmX-distance filter;
     - the stop never loosens;
     - the short mirror.
   - Add the step to `run-after.sh`.

23r. **E12: sympathetic earnings protection** (Chris, 2026-12-01: "we may also want to consider this for 'sympathetic' earnings, like AMD & NVDA or energy stocks"). Exploration only; build it after 23o (it needs the group map).
   - **Peers:** the 3 largest members of the trade's 23o industry group by 60-session median dollar volume at D, excluding the stock itself. Earnings dates come from EDGAR (`src/lib/harvester/edgar-earnings.ts`), and the dates must be known before D.
   - **Rule:** an eligible trade (as in 23q: +1 ATR to +3R, not trailing) gets a bar stop at the close before a peer's earnings session, live from the next bar. It never loosens.
   - **Variants** (tries 2, logged before the run):
     - E12a: top-3 peers;
     - E12b: the single largest peer only.
   - **Paired against exit B.** Same report as 23q.
   - Tests: peer ranking at D, earnings-date look-ahead, eligibility, and the stop never loosening.
   - Add the step to `run-after.sh`.

23s. **Offline Claude shadow scoring, answered by a Claude session instead of the API** (Chris, 2026-12-06; log only, harvester). It proves whether Claude's scoring adds anything before paying for the API. It reuses PR 1d's shadow path: the same `SCORING_SYSTEM_PROMPT`, the same 15-symbol batch payload and the same `SCORES_SCHEMA`.
   - **Record (NAS):** a new `SHADOW_SCORING=queue` makes `scoreSymbolBatchShadow` write each batch request to `scripts/output/ai-queue/<scan ET date>/<scanId>-<batch>.json` instead of calling the API. The file holds:
     - `id`: the first 16 hex characters of sha256(system prompt + user message);
     - `scanId`, `callPoint: "scoring_shadow"`, `createdAt`, the symbols;
     - `systemPrompt`, `userMessage` and `schema`.
     Queue mode wins over an Anthropic key. A write failure only warns and never reaches the harvest. With the variable unset or `off`, the behaviour is today's. One request per 15-symbol batch per harvest.
   - **Answer (a Claude session, this chat or a scheduled task):** `scripts/ai-session/README.md` is the procedure.
     - Answer each request on its own: follow its system prompt, use only its user message, no web search and no knowledge of prices after the scan date.
     - Score only scans dated after the answering model's knowledge cutoff, because an older scan's outcome may be in the model's training data.
     - Write `ai-answers/<id>.json` with `{ id, model, answeredAt, json }`. Never edit the requests.
   - **Validate:** `scripts/ai-session/validate.ts <answers dir> <queue dir>` checks every answer against `SCORES_SCHEMA`, that every symbol is in its request and that every score is in range. It reports the missing, the invalid and the extra.
   - **Import (NAS):** `scripts/import-ai-answers.ts --answers <dir> --queue <dir>` validates first, matches each answer by `id` to its scanId and symbols, and maps the scores through `mapScores`, as the API shadow does.
     - It writes `session_ai_score`, `session_ai_raw_score`, `session_ai_sentiment`, `session_ai_model` and `session_ai_answered_at` into `ValidatedTicker.features` for that scan and symbol, only where the key is absent. A re-run changes nothing.
     - It never touches `aiScore`, stage, labels or `shadow_ai_*`.
     - It prints the counts: matched, already present, invalid, unknown id, symbol not in the scan.
     - No migration (`features` is `Json?`).
   - **Transfer, first version:** none new. The queue is under `scripts/output`, so it goes in the usual `.tgz` and Chris attaches it in the Trading Project chat. The session sends back an `ai-answers.tgz`, which Chris unpacks on the NAS before running the import. A private repo push and pull with a token scoped to that one repo is a later item, only once this works.
   - **`.env.example`:** document `SHADOW_SCORING=queue`.
   - **Tests (fixtures, no network):**
     - queue mode writes the file with a stable id and never calls the injected client;
     - a write failure doesn't throw;
     - `validate` rejects a schema break, an out-of-range score and an unknown symbol;
     - the import writes only absent keys, is idempotent, skips unknown ids and leaves `aiScore` unchanged.
   - **Not in this item:** the outcome comparison of `session_ai_score` vs `aiScore` / `shadow_ai_score` (it needs forward days and joins the Phase 3 shadow comparison); the PnD and report call points.
   - **NAS:** set `SHADOW_SCORING=queue` in `.env`. It's a live-harvest change, not a `run-after.sh` step. (Builder, 23s: the shadow call runs inside `processSignals` in the `web` container, behind `/api/harvest/ingest`, not in the harvester container. So the queue is a bind mount on `web`, which runs as uid 1001: `mkdir -p scripts/output/ai-queue && sudo chown 1001:1001 scripts/output/ai-queue`, then `docker compose up -d --build web`. Rebuild the harvester image too, for the import script. See `scripts/ai-session/README.md`.)

23o2. **Research profile cache feeds the P3-0k layers; WGMI on the miners** (Chris, 2026-12-07, his answers to 23o's questions 3 and 2; as built in PHASE3-PREP "23o2"). In research runs (`simulate-aligned` and its explorations, `simulate-funnel`, `simulate-stp`), the layers take the live universe's profile, then the 23o cache. `--live-layers` keeps the old basis. The live harvest and F1 / F2 are unchanged, with tests. WGMI covers Yahoo's "Capital Markets" (coverage only, IAI stays primary). Scope decision logged in `backtesting-experiments.md`. NAS: the profiles backfill moves to before E3. It is followed by `-layers` re-runs of 23f, E4, E5, E6 and E10, while the original steps keep `--live-layers`.

23o3. **Groups from the Finviz lists, and the next NAS batch cleaned up** (Chris, 2026-12-07 08:16; log only, research). The TradingView blue list is unavailable while Chris's subscription is lapsed.
   - **Group set:** every Finviz / Yahoo sector and industry (they use the same names) is a research group. A group uses its `groups.json` ETF where one exists, and its 23o synthetic equal-weighted index otherwise.
   - **Exclusion:** a group or ETF is dropped from the research context columns and the group report when its 23o coverage is 0 member stocks passing the 23e base screen over the whole window. This replaces "flag only, Chris decides" for research. Each report lists what was dropped and why. The live rotation fetch and the live layers are unchanged.
   - Chris can add the blue list back later as extra lines in `groups.json`. Nothing else should need to change.
   - **`run-after.sh`:**
     - remove the steps that repeat the 2026-12-06 basis: 23f, the `--live-layers` runs of E4, E5, E6 and E10, the 23j ETF cache and the 23j HTF CSV (the Dec 6 outputs exist);
     - add a `-layers` run of the 23j HTF CSV after the profiles backfill;
     - keep the `test -e` checks and the `Send:` lines in step.
   - **Tests on fixtures:** a group with 0 passing members is excluded and reported; one with ≥ 1 is kept; the live fetch list is unchanged.

23t. **Exploration E13: inside-day stop placement** (Chris, 2026-12-07 09:06; needs 23o3). On 2026-12-06 (fcb0b95, `p3k3_all`, ATR14 at D ≥ $1.50), inside longs netted −0.250R against a −0.254R control:
   - 31.9% were stopped out within a day, against 16.2% for BUTN long;
   - the median stop was 0.85 ATR14, against 1.22 for BUTN long;
   - 19.3% of stopped inside longs ran ≥ 3R from the fill within 10 sessions, against 11.0% for BUTN long.
   The question is whether the stop, not the breakout, is the problem.
   - **Base:** the inside-day setups (long and short) in `p3k3_all`, with the default entry, size and exit B. Their stop today is the inside bar's own low (high) ± fudge.
   - **Tries, logged before the run (2):**
     - **E13a:** stop at entry − 1.2 × ATR14(D) (shorts mirrored);
     - **E13b:** stop at the low of the bar before the inside bar (the mother bar), − fudge (shorts: its high + fudge).
   - Risk, and so share size and R, use the new stop, so a wider stop means fewer shares at the same dollar risk. Adds, breakeven and the trail all key off the new initial risk, as exit B does. Matched controls use the same stop rule.
   - **Report:** each try against the base, paired by trade, with the base's columns. Include the share stopped within 1 day, the median stop in ATR, the post-stop ≥ 3R share over 10 sessions, halves, the newest 30% and the promotion bar. Show long and short separately.
   - **Tests:** both stop rules on fixtures (long and short), the risk and share recalculation, and that the default inside-day path is unchanged when E13 is unset.
   - **NAS:** one step in `run-after.sh` after E12.

23u. **Session AI score in the Phase 3 harness and a paired comparison** (Chris approved 2026-12-07; reviewer spec; log only: no score, stage or label change, no migration, no new dependency; needs 23s; as built in PHASE3-PREP "23u"). Branch `plan/23u-session-shadow-compare`.
   - **Register the family in PHASE3-PREREG:** a `session_ai (23s)` row with 3 features (`session_ai_score`, `session_ai_raw_score`, `session_ai_sentiment`), marked "added 2026-12-07, before any session score existed". Add `session_ai_model` and `session_ai_answered_at` to `EXCLUDED_KEYS` and to the PREREG excluded list (dates and names). Check how the family count feeds the multiple-testing correction, and update it if it is hard-coded.
   - **Paired comparison:** a pure function in `src/lib/eval/` plus a section in `validate-features` output (or a `--compare-ai` flag, whichever is the smaller change). On eligible rows (`isEligible`, `buildEvalRows`) that have `session_ai_score` and at least one of `aiScore` / `shadow_ai_score`, per horizon in `HORIZONS`: n, the Spearman rank correlation of each score with excess return vs SPY, the mean excess return of the top quintile minus the bottom quintile per score, and the pairwise Spearman correlation between the scores. Report n and the scan-date range. With n < 100 per horizon, label the section "interim, n < 100" and print no ranking of scores.
   - **Look-ahead:** the session score is filed later, but it uses only the scan-time request. Rows where `session_ai_answered_at` is earlier than the scan start are a data error: count them and drop them.
   - **Tests (fixtures, no network):** the excluded keys are not tested as features; the Spearman and quintile maths on a small hand-checked fixture; rows without a session score are skipped; the n < 100 label appears; the answered-before-scan rows are dropped and counted; `aiScore` is untouched.
   - **Not in this item:** answering the queue, the import, or any rule change based on the result.

23v. **Vault runner: `simulate-aligned --vault --candidates <file>`, with E3-5 as its first candidate** (Chris approved 2026-12-14; Opus reviewer spec; WORKFLOW 23b, PHASE3-PREREG "Research protocol"; as built in PHASE3-PREP "23v"). Branch `plan/23v-vault-runner`. The builder never runs the vault and never opens vault data. Tests use fixtures only. Tier: Opus (vault boundary, look-ahead).
   - **Candidates file:** `scripts/vault/candidates-2026-12-14.json` is the format. Each entry has `id` ("E3-5"), `population` (a name the code resolves to a filter plus a control, e.g. `e3:E3-5`), `explore_commit` (0c141e0), `explore_report` ("explore-e3-2026-12-07.md"), `tries` (11) and `logged` (a date).
     - Populations resolve through a registry. To start, the E3 tests (`E3_TESTS`, base `e3Base`, the headline ATR14 ≥ $1.50 cut, the same matched control and the same exit B / F1 rules as E3) are the only entries. An unknown name refuses before any data is read.
     - Same symbol rule as the exploration (23e base screen, the vault's own universe, survivorship noted).
   - **Guard:**
     - `--from` / `--to` stay refused unless `--vault --candidates` is given. `--vault` runs the window 2016-12-01 to 2021-11-30 from `scripts/output/vault/` only.
     - Before reading any data, the runner checks `scripts/backtesting-experiments.md` and refuses a candidate id that already has a vault row (each candidate gets one run, never retried). It writes the vault row (candidate, commit, date, "result pending") before the run, then fills in the result.
   - **Output:** `scripts/output/vault-<date>-<ids>.md` (23aa), with only, per candidate:
     - trades, net expectancy, control expectancy, win rate, ≥ 3R share and total R;
     - the same numbers for each half of the vault (split at the midpoint session);
     - the KEEP verdict: at least 200 trades, net > 0 and above control, in both halves;
     - the count of tries, and a survivorship line.
     - No descriptive sections, no splits, no gate counts, no SPY table and no trades CSV.
   - **Coverage preflight:** counts only, no results, before simulating. It covers the symbols in the vault universe with chart bars; the sector ETF bars the `sec_rank_*` features need (E3-5 ranks the 11 sector ETFs on 1w / 1m / 1q); earnings coverage (F1 excludes earnings ≤ 5); and profiles for the sector map (live, then the 23o profile cache). If any is below 95% of the 5-year run's equivalent, it stops and prints what's missing. The backfill steps the 23e-added symbols and the vault ETFs need go in `scripts/nas/run-vault.sh`, guarded, resumable and additive, ending with the single vault run and its `Send:` line.
   - **Look-ahead:** the vault run uses the same feature code as the 5-year run. Tests: the E3-5 population on a small fixture gives identical trades with and without the `--vault` window plumbing; the sector ranks at D use only bars ≤ D.
   - **Tests (fixtures, no network):** an unknown population refuses; a repeated candidate id refuses; `--from` without `--vault` still refuses; the report has only the allowed sections; the KEEP logic on hand-made halves, including 199 vs 200 trades; the preflight stops below 95%.
   - **Not in this item:** running the vault, any other candidate, or any rule change.

23w. **Visible social-source failures and a NAS probe** (Chris approved 2026-12-14; reviewer spec; log and ops only: no score, stage or label change, no migration, no new dependency). Branch `plan/23w-social-probe`.
   - **Problem:** `harvest-health` shows reddit, stocktwits and x at 0 hits, the same whether a source was blocked, failed or found nothing.
   - **Per-source run status** for reddit, stocktwits and twitter: `ok` (with a hit count), `disabled` (no credential), `blocked` (401, 403, 429, or an HTML challenge page where JSON was expected), `parse_error` (page or shape changed), `error` (network). Stored where the watch-run summary lives, without a migration. `harvest-health` prints it next to the count and warns on `blocked` or `parse_error` 3 runs in a row; `disabled` is INFO. A failing source never stops a harvest.
   - **Probe:** `scripts/probe-social.ts`, one request per source as the harvester sends it; prints URL, HTTP status, content-type, first 300 characters (token redacted) and status class. No writes. NAS step "23w social probe" in `run-after.sh` writes `scripts/output/probe-social-<date>.txt`.
   - **Tests** on fixtures, no network.
   - **Not in this item:** replacing a source, OAuth, paid APIs, or any change to scoring. The probe result decides the follow-up, which is Chris's call.
   - **As built:** statuses are in `data/watchlist/source-status.json` (last 30 runs). A run is `ok` if any request was readable; the detail counts the failures. Other HTTP errors (402, 404, 5xx) are `error`.

23x. **Gate the BUTN-long base (F1's population, `e3Base`, headline ATR14 ≥ $1.50, size 1.0, stop entry, exit B, the same matched control as E3) to the vault** (Chris approved 2026-12-14; Opus reviewer spec). Branch `plan/23x-base-vault-gate`. Tier: Sonnet.
   - **Registry:** `e3:base` in `VAULT_POPULATIONS` (`src/lib/eval/vault.ts`), the bare base with no E3 test.
   - **The bar first, on the 5-year backfill only:** `simulate-aligned --bar <population>` logs its experiment row, then writes `scripts/output/bar-<population>-<date>.md` (the colon becomes a hyphen): trades, net, control, vs control, half 1, half 2, newest 30%, R by year, and the 7 checks of the E3 table. Count of tries 1. The base was first seen in the 2026-12-06 results, so this isn't a blind test. Reuses `e3SymbolTrades`; no new feature code.
   - **Gate:** `scripts/nas/run-base-vault.sh` runs `--bar e3:base`, then the vault with `scripts/vault/candidates-2026-12-14b.json` (E3-0, `e3:base`, tries 1) only if the report reads `BAR_VERDICT: PASS`; otherwise it prints "bar failed: no vault run" and exits 0. Same guards and data steps as `run-vault.sh`; `assertNotRun` and the preflight are unchanged.
   - **Ledger (fix round 1):** every vault and bar run appends a line to `scripts/output/vault/ledger.jsonl` (outside git) before it starts. `assertNotRun` and the new `assertBarNotRun` refuse when the ledger or the experiment log has the run, so `git checkout -- scripts/backtesting-experiments.md` can't reopen one. One bar run per population: a re-run of `run-base-vault.sh` gates on the report its ledger line names. Both NAS vault scripts seed E3-5. Row 33 (E3-5, verdict only) is committed.
   - **Tests (fixtures, no network):** `e3:base` resolves; the report has the 7 checks and the verdict line; one failed check gives FAIL; the gate helper; `--bar` refuses vault windows.
   - **Not in this item:** any rule change, any other population, or running anything.

23z. **Free social sources** (Chris approved 2026-12-14: "proceed with the free sources; we may add paid sources in the future"; Opus reviewer spec; Opus row, live harvester). Log only: no change to scores, stages, labels, `RECOMMENDATION_RULE_PATHS` or Pine. Branch `plan/23z-free-social`.
   - **Evidence (NAS probe 2026-12-14, the 23w output):** reddit `old.reddit.com/*.json` returns HTTP 404 `text/plain` "Not Found"; the TrendSpider StockTwits mirror returns HTTP 502 from CloudFront; `api.stocktwits.com` trending returns 403; X is disabled (no token); ApeWisdom works (603 tickers); `https://tradestie.com/api/v1/apps/reddit` works with no key: a JSON array of {ticker, no_of_comments, sentiment "Bullish"/"Bearish", sentiment_score}, the top 50 WSB tickers, refreshed every 15 minutes. Anonymous limit 20/min; `?date=YYYY-MM-DD` gives history.
   - **Tradestie source** (`src/lib/harvester/sources/tradestie.ts`): one request per harvest, through the shared retry, with a 15 s timeout. Per ticker in the scan, `wsb_comments`, `wsb_sentiment` ("bullish" / "bearish" / null) and `wsb_sentiment_score`, log only, stored with the other log-only per-ticker fields; never fed to aggregation, scoring or the watch counts. A ticker not in the top 50 gets null, not 0. Prefer no migration (additive only if needed). Look-ahead: record the fetch time; the fields are as of the harvest time only. Source status through the 23w `source-status` module. `wsb_*` joins the Phase 3 harness as an exploratory family (`candidateKeys` / `EXCLUDED_KEYS`), with a PHASE3-PREREG row marked "added 2026-12-14, before any data existed".
   - **Switch off the dead sources:** env switches `REDDIT_SCRAPER`, `STOCKTWITS_SOURCE` and `X_SOURCE` (on/off). Reddit and StockTwits default to off; X is off unless a token is set. Off sends no request and the status is `disabled` (INFO). On restores today's behaviour exactly. Documented in `.env.example`.
   - **Health:** ApeWisdom and Tradestie warn after 3 runs in a row with zero hits or `blocked` / `parse_error`. `probe-social.ts` adds ApeWisdom and Tradestie and files HTTP 404 as `blocked`.
   - **Tests (fixtures, no network):** Tradestie ok, an empty array, an HTML error page (`parse_error`) and a 429; the field mapping, with a missing ticker giving null; each switch off means no fetch and `disabled`, on means today's behaviour; the health warnings, and 404 filed as blocked; signal aggregation and scores unchanged on an existing harvest fixture.
   - **Not in this item:** any paid source, Reddit OAuth, Eulerpool (it needs a key and its free plan's social coverage is unverified), or any scoring use.
   - **As built:** `wsb_*` and `wsb_fetched_at` are merged into the payload's per-ticker `barFeatures` for every signal ticker, so they land in `ValidatedTicker.features` (signals dataset) with no migration and no ingest-schema change. They are not on the universe snapshot rows. ApeWisdom and Tradestie statuses go into the same `source-status.json` run as the social sources; `harvest-health` prints them. Only the probe files 404 as `blocked`; the harvest keeps 23w's rule (404 is `error`), and a feed that 404s still warns through its zero hits. X with `X_SOURCE` unset keeps today's behaviour (on with a token, `disabled` without).

23y. **Exploration E14: wider initial stop on BUTN longs** (Chris approved 2026-12-14; Opus reviewer spec; exploration on the 5-year backfill, PHASE3-PREREG "Research protocol"; as built in PHASE3-PREP "23y"). Branch `plan/23y-explore-e14`. Log only: no default rule, score, stage, label or Pine change. Exit B stays unchanged until E14 passes the bar.
   - **Why:** on inside days, E13's 1.2 ATR stop gave a paired +0.066R long and +0.091R short, consistent in every period (report explore-e13-2026-12-08, results kept off GitHub). On losing populations that's noise. On the BUTN-long base (+0.106R on 1,168 trades) it could matter.
   - **Population:** the E3 base (`e3Base`: BUTN long, earnings ≤ 5 excluded, 23e screen, size 1.0, stop entry, exit B with the event and earnings rules), headline ATR14 at D ≥ $1.50. Built with `e3-symbol.ts`, not new copies.
   - **Variants** (2 tries, each logged in `backtesting-experiments.md` before the run):
     - **E14a:** initial stop at entry − 1.2 × ATR14(D);
     - **E14b:** the default stop moved 0.5 × ATR14(D) further away (F2's rule, on the BUTN base only).
     - In both, risk, shares and R come from the new stop. Adds, breakeven and the trail key off the new initial risk, as in E13. Matched controls use the same stop rule on their own bar.
     - Reuse E13's stop-rule hook; E13's output stays byte-identical (tested on the E13 fixture).
   - **Report:** `scripts/output/explore-e14-<date>.md`, in E13's layout: per run trades, net, control, win rate, ≥ 3R share, total R, R per month, stopped ≤ 1 day, median stop in ATR, post-stop ≥ 3R, pairs, paired mean R, half 1, half 2, newest 30%; the 7-check promotion-bar table; unpaired counts; exit reasons. Half split and newest-30% rule as E3. Count of tries: 2.
   - **NAS:** a step in `run-after.sh` (`--years 5 --explore e14`).
   - **Not in this item:** shorts, other populations, any default change, or running the vault.

23ab. **Exploration E15: regime filters on the BUTN-long base** (Chris approved 2026-12-14; Opus reviewer spec; exploration on the 5-year backfill, PHASE3-PREREG "Research protocol"; as built in PHASE3-PREP "23ab"). Branch `plan/23ab-explore-e15`. Log only: no default rule, score, stage, label or Pine change. Tier: Sonnet.
   - **Why:** the BUTN-long base clears the 5-year bar, but it lost in the first vault half (2016-12 to 2019-06), and on the 5-year data it lost in 2022. Is that the market regime?
   - **Base:** the E3 base via `e3SymbolTrades` / `e3SymbolRun` (BUTN long, earnings ≤ 5 excluded, size 1.0, stop entry, exit B), headline ATR14 at D ≥ $1.50, the matched control as in E3.
   - **Tries** (3, each a filter on the base, each logged as a row before the run). Every input is computed at D from bars ≤ D only.
     - **E15a, volatility:** SPY ATR14 / close at D is above its own median over the 252 sessions to D.
     - **E15b, sector dispersion:** the cross-sectional standard deviation of the 11 sector ETFs' 21-session returns at D (XLC excluded before it has 21 sessions) is above its own median over the 252 sessions to D.
     - **E15c, breadth:** the share of the 23e universe with close > SMA50 at D is between 40% and 80% inclusive. Use only symbols with ≥ 50 bars to D, and require at least 200 symbols, else null.
     - A trade whose regime input is null isn't in the filter, and is counted.
     - The medians run over the available sessions when fewer than 252 exist, with a minimum of 126 (PR #187 review).
     - E3-4 (SPY above its 50 and 200 SMAs) was already tried in E3, so it isn't repeated.
   - **Report:** `scripts/output/explore-e15-<date>.md`. For each try, both "in" and "out": trades, net, control, vs control, win rate, ≥ 3R share, half 1, half 2, newest 30%, R by year. Then the 7-check promotion-bar table for the "in" sets only, the null counts, the count of tries (3) and a per-year table of the share of base trades each filter keeps. The report says: "These filters were proposed after seeing the vault halves, so any PASS is a weak candidate: forward test first, vault only with a new quarter's slot and Chris's OK."
   - **NAS:** a `run-after.sh` step, `--years 5 --explore e15`; the single command is at the top of `explore-e15.ts`.
   - **Tests** (fixtures): each regime input including the 252-session median and the XLC start, look-ahead, null handling, in plus out equals the base, the bar table.
   - **Not in this item:** shorts, other populations, the vault, or any default change.

23ac. **F3 forward test and E15b for the vault** (Chris approved 2026-12-14; Opus reviewer spec; log only: no default rule, score, stage, label or Pine change, no migration; as built in PHASE3-PREP "23ac"). Branch `plan/23ac-f3-e15b`. Tier: Sonnet.
   - **F3 in `forward-sim.ts` / `--forward`:** F1's population kept only when `dispersionRegime` (explore-e15.ts) is true at D, from the live bar store's SPY and sector ETF bars; null regime counted and excluded; triggers from 2026-12-15; each kept trade keeps F1's matched control (E15's definition: no regime test on the control's date); verdict rules as F1. F1 and F2 unchanged. PHASE3-PREREG "Forward test F3".
   - **Vault:** `e15:E15b` in `VAULT_POPULATIONS` (E3 base + E15b, each trade's E3 matched control), `scripts/vault/candidates-2027-01-02.json` (E15-B), `run-vault.sh [candidates file]`, a preflight on SPY and sector ETF bars from 2015-11.
   - **Not in this item:** running the vault or changing E15. Chris runs the vault on or after 2027-01-02.

23ae. **Exploration E16: higher-timeframe inside bars and volatility contraction** (Chris approved 2026-12-14; Opus reviewer spec; exploration on the 5-year backfill, PHASE3-PREREG "Research protocol"; as built in PHASE3-PREP "23ae"). Branch `plan/23ae-explore-e16`. Tier: Sonnet. Log only: no default rule, score, stage, label or Pine change. Longs only. 5 tries, each logged as a row in `scripts/backtesting-experiments.md` before the run.
   - **Reuse:** weekly and monthly bars and features from `htf-features.ts` (`buildTf`, `completedAt`, `inside_since`, `inside_brk`), completed bars only; `insideAt`; the E3 base via `e3SymbolRun` / `e3SymbolTrades`; exit B via the existing sim, with E13's stop-rule hook for custom stops. No new bar-building code.
   - **Trend context** (every HTF try): the bar before the inside bar (the mother bar) made a 20-session daily high close within the 10 sessions before the inside bar began, and that timeframe's SMAs are stacked 10 > 20 > 50 (decided before any run). Data ≤ D only.
   - **Stubs:** an inside week counts only when it and its mother week each have at least 3 sessions, an inside month at least 15. Skips are counted in the report.
   - **Management** (Chris 2026-12-14): the HTF trigger candle sets the initial stop and size (existing STP rules); adds and exits are managed on the daily chart.
   - **Tries:**
     - **E16a:** the BUTN-long base (E3 base, headline ATR14 ≥ $1.50), kept when the last completed weekly bar at D is an inside week with the trend context. Exit B default.
     - **E16b:** the same, monthly.
     - **E16c:** the first daily close above the high of the last completed inside week with the trend context, within 10 sessions of that week completing. Stop entry next session at the trigger day's high plus the fudge (P3-0k3 fill rules). Initial stop: the inside week's low minus the fudge; risk, shares and R from it. 23e screen, earnings ≤ 5 excluded, headline ATR14 ≥ $1.50, size 1.0, exit B otherwise. Matched control after-trigger, as in E3, with the same stop rule on its own bar.
     - **E16d:** E16c on the monthly chart.
     - **E16e (Raschke):** the BUTN-long base kept when 6-session historical volatility (stdev of daily log returns) at D is below 50% of 100-session. Exit B default.
   - **Report** `scripts/output/explore-e16-<date>.md`: per try trades, net, control, vs control, win rate, ≥ 3R share, total R, half 1, half 2, newest 30%, R by year, median initial stop in ATR14 (noted above 2 ATR); the share of each try's trades in E15b's high-dispersion regime (`dispersionRegime`, descriptive); the 7-check promotion-bar table; null and skip counts; count of tries (5). E3's halves and newest-30% rule.
   - **NAS:** a `run-after.sh` step (`--years 5 --explore e16`), `explore-e16-*.md` on the Send line, the single command at the top of the module.
   - **Tests** (fixtures): inside week and month on completed bars only; the trend context; E16c/d timing, entry, stop and R; the E16e ratio; look-ahead; E13 and E14 unchanged; the bar table.
   - **Not in this item:** shorts, the vault, or any default change.

23ag. **Is E15b tradable as a portfolio?** (Chris approved 2026-12-14; Sonnet tier; as built in PHASE3-PREP "23ag"). Branch `plan/23ag-portfolio-sim`. Every test so far is per-trade R at size 1.0. This adds a portfolio view on the 5-year backfill. Descriptive, not a try: no verdict, no count of tries, no experiment-log row, no rule change. No result numbers on GitHub.
   - **Trades:** rebuilt with the existing code (`e3SymbolRun` / `e3SymbolTrades` plus `dispersionRegime` from `explore-e15.ts`, headline ATR14 ≥ $1.50, exit B), with each trade's entry date, exit date and R. Also the E15b "out" set and the "in" set's matched controls, for comparison. No new trade logic.
   - **Portfolio rules** (constants in `src/lib/eval/portfolio-sim.ts`, all printed in the report):
     - starting equity 100,000, risk 1% of current equity per trade (R × risk = P&L);
     - at most 10 open positions and at most 6% open risk;
     - trades taken in entry-date order, ties broken by symbol; a trade that would break a cap is skipped and counted;
     - P&L booked at the exit date, and no costs beyond those already in R.
     - Same rules on each set.
   - **Report:** `scripts/output/portfolio-<date>.md`. Per set:
     - trades taken and skipped, final equity, CAGR, max drawdown (with its dates), the longest time under water in sessions, max and median concurrent positions, and the share of time at the cap;
     - P&L by year, a monthly return table, and the worst 5 months;
     - a sensitivity line: risk 0.5% and 2%, and the position cap at 5 and 20, as final equity and max drawdown only.
     - Labelled "descriptive, not a test".
   - **NAS:** a step in `scripts/nas/run-after.sh` (`--years 5 --portfolio`, usual heap, no experiments-log row), `portfolio-*.md` on the Send line, the single command at the top of the module.
   - **Tests (fixtures, no network):** caps and skip counting; compounding at exit dates; drawdown and under-water on a hand-made path; order ties; same-day exit and entry ordering; E15 output unchanged.
   - **Not in this item:** any rule change or the vault.
23ag2. **Portfolio simulation, risk released at breakeven** (Chris approved 2026-12-21; follow-up to 23ag; Sonnet tier). Branch `plan/23ag2-portfolio-risk-release`. Descriptive, not a try: no verdict, no experiment-log row, no rule change. No result numbers on GitHub.
   - **Why:** the 23ag NAS run skipped about half of all candidate trades at the 6% open-risk cap, because `portfolio-sim.ts` counts each open position at its initial risk until exit, even after exit B has moved the position's stop to breakeven.
   - **Risk release:** a position's open risk drops to 0 from the session its stop in force is at or beyond the position's weighted average cost (after an add, any exit-B stop move at or past cost). The date comes from the existing trade simulation: `simulateExitB` takes an optional `beLog` recorder (the first bar after the fill bar whose stop in force satisfies that), exposed as `beDate` / `controlBeDate` on `FunnelTrade` only when `beDates` is set (opt-in like `controlDates`; nothing else changes, E13 / E14 byte-identical tests unchanged). The position cap is unchanged.
   - **Report:** every set in both modes side by side, "initial risk until exit" (the 23ag rule) and "risk released at breakeven"; skip diagnostics per set and mode (count and mean R of taken vs skipped trades, the share of skips on days with 3 or more same-day candidate entries, with the share of all candidates on such days beside it); sensitivity additions: open-risk caps 6%, 10% and 15%, each at risk 0.5% and 1%, both modes.
   - **NAS:** the step stays `--portfolio` in `scripts/nas/run-after.sh`.
   - **Tests (fixtures):** release frees risk for a later entry; a trade that never reaches breakeven holds its risk to exit; the release takes effect on its date; the position cap is unchanged; the skip-diagnostic counts; the opt-in `beDates` leaves other trades unchanged.

23ai. **Exploration E17: U-turn quality and the course Mechanical** (Chris approved 2026-12-14; Opus reviewer spec; exploration on the 5-year backfill, PHASE3-PREREG "Research protocol"; as built in PHASE3-PREP "23ai"). Branch `plan/23ai-explore-e17`. Tier: Sonnet. Log only: no default rule, score, stage, label or Pine change. Longs only. 5 tries, each logged as a row in `scripts/backtesting-experiments.md` before the run. Sources: the Order Flow Masterclass (MOD3 pp. 20-21, 32-34, 70-71; MOD2 p. 35; MOD4 p. 64). No result numbers on GitHub.
   - **Common:** headline ATR14 at D ≥ $1.50, 23e screen, earnings ≤ 5 excluded, size 1.0, exit B, and E3's matched control, halves and newest-30% rule. Reuse `e3SymbolRun` / `e3SymbolTrades`, `stp.ts` (`uturnShapeAt`, the mech functions) and `htf-features.ts`. Every input uses bars ≤ D only.
   - **Weeks for the new weekly inputs in E17c and E17d:** true calendar weeks (Monday to Friday sessions). Not the 23j weeks, which are cut at month starts: E16 skipped 24,704 stub inside weeks because of that cut. Add a calendar-week option to the bar builder and keep the 23j default unchanged (tested). E17e keeps E3-9's 23j weeks, so it stays comparable to E3-9.
   - **Tries:**
     - **E17a:** the BUTN-long base where the BUTN was preceded by 4 or more successive lower lows (the run of lower lows ending at D−1), against the base.
     - **E17b:** the BUTN-long base where D's low undercut D−1's low by at least 0.5 × ATR14(D−1).
     - **E17c:** the BUTN-long base where the current calendar week (sessions so far to D) and the current month are both well-bid: close at D above the period's open, and in the top third of the period's range so far.
     - **E17d (the course's Mechanical):** Mechanical I or II long (the existing triggers), kept when the daily SMA20 and SMA50 are both rising (the 5-session change > 0 at D) and the last completed calendar week's close is above a rising weekly SMA20 (the 1-week change > 0). Exit B with the mX rule as the Mechanicals use now; the stop and size are the existing STP rules for the Mechanical trigger candle.
     - **E17e:** E3-9's HTF trigger (a weekly BUTN, an inside-week breakout or a weekly mech1 / mech2 in the last completed weeks, on the BUTN base), widened from the last 2 completed weeks to the last 4. The report notes the widening was chosen after seeing E3-9 (weak).
   - **Descriptive tables** (no tries):
     1. Mean R marked to market at the close of day 1, 3, 5 and 10 after the fill, against exit B's final R, for the base and each try.
     2. `p3k3_all` split by trigger type (inside, butn/brutn, mech1, mech2) and direction: trades, net R, control R, vs control, win rate, ≥ 3R share.
     3. Overlap of E17e with E16a.
   - **Report:** `scripts/output/explore-e17-<date>.md`, in E15/E16's layout: per try, trades, net, control, vs control, win rate, ≥ 3R, total R, halves, newest 30%, R by year and median stop in ATR; then the 7-check promotion bar, null counts by year and the count of tries (5).
   - **NAS:** a step in `scripts/nas/run-after.sh` (`--years 5 --explore e17`, the usual heap and experiments-log mounts), `explore-e17-*.md` on the Send line, the single command at the top of the module.
   - **Tests (fixtures, no network):** the lower-low run count; the undercut; well-bid week and month on calendar weeks, including a partial week; the calendar-week option leaves 23j output unchanged; the SMA slopes; E17e's 4-week window; marked R at day N; look-ahead (bars after D change nothing); E13, E14, E15 and E16 outputs unchanged.
   - **Not in this item:** shorts, the vault, or any default change.

23aj. **Exploration E18: top-down bias, market then sector** (Chris, 2026-12-15, respecified 2026-12-21; exploration on the 5-year backfill, PHASE3-PREREG "Research protocol"; as built in PHASE3-PREP "23aj"). Branch `plan/23aj-explore-e18`. Tier: Sonnet. Log only: no default rule, score, stage, label or Pine change. 3 tries, logged before the run.
   - **Chris (2026-12-15):** "Use the broader market and sector to set our bias. Start looking short, small size, if SPY closes below the 50; more so with the 20 below the 50. The 200 is often too late. Then look at sectors following through in a similar manner, sectors with an emerging trend. If no clear direction, go very small or not at all."
   - **Chris (2026-12-21, supersedes the 2026-12-15 size ladder; DECISIONS "E18 respecified"):** "the 75/25 mix is more of a mental positioning than a clear set of rules, so let's drop this for now. what we really need to do is set a criteria for our overall market bias... are we in an uptrend, a downtrend or sideways chop? We want to use the STP MA and HTF open criteria to determine the bias of the market and then the sector. We only want to be taking trades that are following the market and ideally the sector. That means we take no shorts in an obvious bull market. That means we don't trade sectors without a clear direction established by the STP criteria. Our HTF criteria should weight the monthly more than the weekly, say 66/33. Our MAs should range from -1 to 1 based on the 20/50/200 and current close on the daily. We should also track performance based on the 20/50 on the weekly and monthly."
   - **Population:** `p3k3_all` (every STP trigger type, both directions), headline ATR14 at D ≥ $1.50, size 1.0, each trade's own matched control. The tries only keep or drop trades.
   - **Scores** at the trigger day's close (bars ≤ D), for SPY and for the stock's sector SPDR: **MA score** = the 6 pairwise signs among daily close, SMA20, SMA50, SMA200 (close>20, close>50, close>200, 20>50, 20>200, 50>200; +1 true, -1 false, 0 equal), each weighted by the longer period of its pair (20, 50, 200, 50, 200, 200; total 720), / 720, -1 to +1, null under 200 sessions (Chris addendum 2026-12-21 09:44 ET: "Can we weight the MAs too? More days = more weight. ... Our criteria should be able to capture a strong stock subject to short term weakness. BUTN and mechanical are both meant to capture these opportunities. Both need trending markets tho."); **opens score** = 2/3 sign(close − current calendar month open) + 1/3 sign(close − current calendar week open), true Monday to Friday weeks; **HTF MA score** (Chris 2026-12-21, 09:58 ET: "HTF opens can also influence bias. HTF MAs as well.") = 2/3 monthly + 1/3 weekly of the same weighted pairwise score on close, SMA10, SMA20, SMA50 of the completed calendar periods (weights 10, 20, 50, 20, 50, 50; total 200; the 10/20 pair with 20 to 49 periods, null under 20, never 0); **bias score** = (daily MA + HTF MA + opens) / 3; **UP** ≥ +0.5, **DOWN** ≤ −0.5, **CHOP** otherwise (0.5 is the reviewer's assumption). Sensitivity rows, not tries: thresholds 0.33 and 0.67, 2/3 MA + 1/3 opens, 1/2 + 1/2, the unweighted MA score, rolling opens (open[19], open[4]; Chris 09:49 ET) and the monthly-flow gate (UP needs close > month open, DOWN needs close < it). The monthly SMA50 needs the SPY and sector SPDR bars from 2010-01: `scripts/backfill-etf-long.ts` (a `run-after.sh` data step before E18).
   - **Tries (3, logged before the run):** E18a market only (longs when SPY is UP, shorts when SPY is DOWN, nothing in CHOP); E18b E18a plus the sector SPDR in the same bias (sector CHOP or opposite is no trade; stocks with no sector profile get their own row, never silently dropped); E18c E18b plus room (skip longs with `d_sr_res_atr` < 1.0 and shorts with `d_sr_sup_atr` < 1.0).
   - **Report** `scripts/output/explore-e18-<date>.md`: the tries against the base; sensitivity rows at 0.33 and 0.67; table 1 trades and mean R (vs control) by SPY bias and by sector bias × direction × type; table 2 by weekly and monthly SMA20 vs SMA50 (completed calendar weeks and months, null under 50 periods as its own row) × direction, for SPY and the sector; table 3 SPY sessions per bias and bias changes per year; table 4 each try by year, halves, newest 30% and the 7-check bar, with a flag when the short side's R is mostly from 2022; table 6 BUTN and Mechanical I / II longs only: mean R by SPY bias × the stock's own MA score bucket (≥ 0.8, 0.5 to 0.8, < 0.5) at D; table 7 the same longs by the stock's position against its month and week open (above both, above month and below week, below month and above week, below both), overall and by SPY bias, calendar then rolling opens; table 8 the HTF MA history used (full, fallback, n/a) by year; a spot check (SPY and XLV scores and bias on 2022-02-28, HUM).
   - **NAS:** a `run-after.sh` step (`--years 5 --explore e18`).
   - **Not in this item:** the vault, any default change, sizing rules in live code.

23ak. **Exploration E19: the entry gate from the week open to the month open** (Chris, 2026-12-21 09:52 ET; Sonnet tier; exploration on the 5-year backfill, PHASE3-PREREG "Research protocol"; as built in PHASE3-PREP "23ak"). Branch `plan/23ak-explore-e19`. Log only: no default rule, score, stage, label, live code or Pine change. Chris: "Let's tweak the entry rule. Monthly open is more significant than the weekly. HTF opens still affect position size." Three tries, each logged as a row in `scripts/backtesting-experiments.md` before the run. No result numbers on GitHub.
   - **Where the rule lives:** the opens gate is `opensV2` and the opens size input `monthlyAndRolling20Green` (both `aligned-v2.ts`, also read by `stp-live.ts` `liveStpKeys`, so left as they are); `p3k3Candidates` applies them to every trigger and `p3k3Size` halves once when the size input is false. E19 gets its own gate and size functions in `explore-e19.ts`.
   - **Population:** the p3k3 population (MA gate, a named screen, earnings ≤ 5 excluded, R/R ≥ 3, optimal entry, room to 3R) on the rolling inside, BUTN-long and BRUTN-short triggers, with only the opens gate and the opens size input swapped per variant. Mech1 and mech2 (trend from the MAs) are untouched. Headline ATR14 at D ≥ $1.50, 23e screen, exit B with the event and earnings rules, stop entry, E3's matched control, halves and newest-30%, and the 7-check promotion bar, as E16 / E17.
   - **Variants (shorts mirrored):**
     - **E19-current:** the existing rule, the reference (not a try): close beyond the weekly OR the rolling-5 open; size input = the calendar month AND the rolling-20 open.
     - **E19a:** gate = close beyond the calendar month open OR the rolling-20 open (open[19]); size input = the calendar week AND the rolling-5 open (open[4]) both green, else one halving; every other size layer and the 0.25 floor unchanged.
     - **E19b:** gate = close beyond the calendar month open only; size input as E19a.
     - **E19c:** gate = close beyond the calendar month open AND the week open; size input unchanged from current.
   - **Report:** `scripts/output/explore-e19-<date>.md`. Per variant and per group (all four, inside long, inside short, BUTN long, BRUTN short): trades, net R, control R, vs control, win rate, ≥ 3R, total R unsized and sized, halves, newest 30%, R by year, the promotion-bar checks; then a table of the trades each variant adds and drops against current with the mean R of each group.
   - **NAS:** a step in `scripts/nas/run-after.sh` (`--years 5 --explore e19`, the usual heap and experiments-log mounts), `explore-e19-*.md` on the Send line, the single command at the top of the module.
   - **Tests (fixtures, no network):** each gate above, below and at equality of each open, long and short; the first day of a month and of a week; a missing open; current equals `opensV2` and `monthlyAndRolling20Green` on every bar; the swapped size input and the floor; the symbol run reproduces the p3k3 run for current; bars after D change nothing.
   - **Not in this item:** the rolling triggers' own trend test (`stp-rolling.ts`), shorts beyond the four groups, the vault, or any default change.

23al. **Exploration E20: E15b and E17e combined on the BUTN-long base** (Chris, 2026-12-21, scheduled run message; Sonnet tier; exploration on the 5-year backfill, PHASE3-PREREG "Research protocol"; as built in PHASE3-PREP "23al"). Branch `plan/23al-explore-e20`. Log only: no default rule, score, stage, label or Pine change.
   - **Base, headline, controls, cuts, promotion bar:** as E15 and E17 (the E3 base via `e17BaseTrades`, headline ATR14 at D ≥ $1.50). Nothing is copied: the E15b regime is `dispersionRegime` (`explore-e15.ts`), the E17e flag is `t.e17.E17e` (`explore-e17.ts`).
   - **Tries (2, each logged as a row before the run):** E20a = E15b-in AND E17e-flagged; E20b = E15b-in OR E17e-flagged. A trade with a null input is excluded from both and counted.
   - **Descriptive:** the 2x2 (E15b in / out x E17e yes / no) with trades, net R, control R, vs control, win rate, ≥ 3R and the year rows; the overlap count; null-input counts by year.
   - **Report:** `scripts/output/explore-e20-<date>.md`. It says both parents were chosen after exploration, so a PASS is weak.
   - **NAS:** a step in `scripts/nas/run-after.sh` (`--years 5 --explore e20`), `explore-e20-*.md` on the Send line, the single command at the top of the module.
   - **Tests (fixtures, no network):** both, either, nulls excluded and counted; the 2x2 partition; the report; `e17BaseTrades` equals the base of `e17SymbolTrades`.
   - **Not in this item:** shorts, the vault, any default change.

23an. **Live market and sector bias log** (Chris, 2026-12-21, scheduled run message; Sonnet tier; log only: no score, stage, label or `RECOMMENDATION_RULE_PATHS` change; additive migration; as built in PHASE3-PREP "23an"). Branch `plan/23an-live-bias-log`. This starts the forward record of the bias E18 tests on history.
   - **Shared module:** the E18 score functions (weighted daily MA score, HTF MA score with the 10/20 fallback, opens thirds, `biasScore`, `biasOf` at the 3-part blend and threshold 0.5) move to `src/lib/harvester/universe/bias.ts`. `explore-e18.ts` imports and re-exports them: one definition, E18's tests unchanged.
   - **Table `MarketBias`** (additive): `date`, `symbol`, `maScore`, `htfMaScore`, `opensScore`, `score`, `bias`, `htfFallback`, `createdAt`; unique on `date` + `symbol`; every score nullable.
   - **Harvest:** after the bar refresh, a row for SPY and each sector SPDR in `SECTOR_ETFS` at the latest completed session (the last bar dated before today ET), upserted through `/api/harvest/bias`. Fail-soft: a failing symbol or post warns and never stops the harvest. Null is stored as null.
   - **Summary:** one `[bias]` line per run (SPY bias, sector counts UP / CHOP / DOWN), also appended to the harvest-ok summary.
   - **Tests (fixtures):** one definition, live equals the E18 history series, the completed-session rule, short history gives null, idempotent upsert, a failing symbol or post doesn't stop the harvest.
   - **Not in this item:** any use of the bias in scores, sizing or stages; the Pine indicator; a `harvest-health` warning.

23ak2. **Fix E19's population** (Chris approved 2026-12-24; Opus tier, escalated after a correctness defect in 23ak). Branch `plan/23ak2-e19-fix`. The 2026-12-24 NAS run gave E19-current 2 trades against E18's `p3k3_all` base of 11,917 inside, BUTN-long and BRUTN-short trades. Log only: no default rule, score, stage, label, live code or Pine change.
   - **Fix:** E19 runs on `p3k3_all`; E19-current is that run of the four types trade for trade, the Mechanicals hold their positions and aren't reported. Root cause and as-built readings in PHASE3-PREP "23ak2".
   - **Regression test (fixtures):** an inside long, a BUTN long and a BRUTN short in `p3k3_all`, which the gated `p3k3` loses; E19-current returns exactly those trades with the same entries, exits and R.
   - **Run-time check:** the run stops before writing a report when E19-current's headline count of the four types differs from an independent `p3k3_all` run's by more than 0.5%.
   - **NAS:** the step stays `--explore e19`.

### NAS batch (23f to 23r)

Chris (2026-12-01) runs the NAS once, after 23o, 23p, 23q and 23r merge, with `run-next.sh` and `run-after.sh` started together (`run-after.sh` waits for `run-next.sh`). So:
- Every item from 23h to 23r that needs data or a run adds its step to `scripts/nas/run-after.sh`, in item order, after the steps already there. Don't add new NAS scripts and don't touch the superseded ones.
- Each step logs its experiment rows first, prints `OK` or `FAIL <item>` with the real exit code, and doesn't stop later steps when it fails. Data steps (backfills, FINRA, EDGAR shares outstanding, ETF and twin bars) run before the simulations that need them.
- Add the item's file to the script's `test -e` check on the checkout and on the harvester image.
- 23j also adds estimator (e) to E4: log its row and run it.
- Update the `Send:` line at the top of the script with every new output file.
- The 23o PR body lists every step in `run-after.sh`, in order, with the item it belongs to.

### Decisions live in the repo

Every decision Chris makes is recorded in `docs/DECISIONS.md` (date, his words, what changed), in the PR that acts on it. If no PR acts on it, the reviewer adds it in a small docs PR. The code graph (`graphify update .`) indexes that file along with the code and the other docs, so every session and every model reads the same source.

23aa. **Vault report names by candidate** (Chris approved 2026-12-14; Opus reviewer spec; mechanical, Haiku tier). Branch `plan/23aa-vault-report-name`.
   - **Why:** on 2026-12-14 the second vault run (E3-0) overwrote E3-5's report on the NAS, because both are named `scripts/output/vault-<date>.md`.
   - **Name:** each vault report is `scripts/output/vault-<date>-<ids>.md`, the candidate ids joined by `+` (e.g. `vault-2026-12-14-E3-0.md`).
   - **Guard:** if that file already exists, the run refuses before any data is read. Never overwrite.
   - **Every writer and name:** the report path and the row's "Report:" text in `vault.ts` and `vault-run.ts`, the `Send:` lines of `run-vault.sh` and `run-base-vault.sh`, and the WORKFLOW and PHASE3-PREP text. Row 33 of `backtesting-experiments.md` stays as committed.
   - No rule change, no migration.

23ad. **Forward E9 tags: E9-2 and E9-7 on forward trades** (Chris approved 2026-12-14; Opus reviewer spec; wiring of existing functions, Haiku tier). Branch `plan/23ad-forward-e9-tags`.
   - In the `--forward` run (`src/lib/eval/forward-sim.ts`, `scripts/forward-run.ts`), compute `e9_2` and `e9_7` for every F1 and F3 trade at its trigger date D, using `changeOfCharacterAt` and `perfPass` from `explore-e9.ts` on bars ≤ D from the live bar store. No new detection code.
   - The forward trades CSV gets `e9_2` and `e9_7` columns. The forward report gets a descriptive table for F1 and for F3 (trades, net R, control R, win rate, with `e9_2` and `e9_7` each true / false / null), labelled "descriptive, not a test; no verdict".
   - F1, F2 and F3 verdicts and the existing tables stay byte-identical (checked on the existing forward fixture).
   - Tests on fixtures, no network: the tags match `explore-e9.ts`; null when bars are too short; bars after D don't change the tag; verdicts unchanged.
   - Log only: no new forward test, no verdict, no rule, score, stage, label or Pine change, no migration.

23af. **Restore the live congress source from House Clerk PTRs** (Chris approved 2026-12-14, "proceed", including that congress buys reach live opportunity scores again; Opus reviewer spec; live harvester and score input, Opus tier). Branch `plan/23af-congress-house-ptr`.
   - **Evidence (NAS, 2026-12-14):** `fetchCongressSignals()` logs "Congress error: HTTP 429" and returns 0 signals; `harvest-health` shows congress 0 on all 5 recent watch runs, even though `run-harvest-remote.ts` already merges `houseLive` buys into the watch "congress" hits; `disclosures-clerk.house.gov` resolves from the container.
   - No change to scoring rules, thresholds, `RECOMMENDATION_RULE_PATHS` or Pine, and no migration. The input restoration is logged in `scripts/backtesting-experiments.md` before merge: "input restored, no rule change".
   1. **Live congress signals from House PTRs.** `fetchCongressSignals` gets its buys from the House clerk PTR feed via the existing `house-ptr.ts` functions (`houseLive`, `fetchPtrIndex`, `fetchPtrParsed`, `congressEvents`, `houseGetter` with its 500 ms interval and cache); no new parser. The RawSignal shape and the fields scoring reads stay as today (source CONGRESS, symbol, direction from purchases, value, politician, chamber House, trade and disclosure dates, url to the PTR PDF), so `scoring.ts` treats them the same (base 52, no age penalty). Same 7-day disclosure window, buy-only filter and dedup. Look-ahead: a filing counts from its filing date only.
   2. **Capitol Trades becomes a fallback,** tried only if the House feed fails, with one retry after a backoff on 429. Source status through the 23w `source-status` module (`ok`, `blocked` on 429, or `error`), shown by `harvest-health`. A failing congress source never stops a harvest.
   3. **Investigate why the watch path shows 0** (is `houseLive` failing, is its window empty for watch symbols, or is it never reached?). Fix a bug; say so with evidence if it is a genuine "no buys". Watch and score use the same House events: one source, not two lists.
   4. **Tests (fixtures, no network):** a PTR index plus a parsed filing gives the expected RawSignals with the shape unchanged (compared with a Capitol-era fixture signal's keys); sales excluded; the 7-day window; the fallback is called only when House fails; 429 gives `blocked`; the same default score for a House-sourced buy as a Capitol-sourced one; watch hits and score signals from the same events.
   - **Not in this item:** the Senate (needs a session and the eFD terms click-through; a separate item if Chris wants it), and any scoring change.

23ah. **Forward options-flow tags: F1 and F3 trades** (Chris re-run request, 2026-12-15; descriptive, like 23ad; Haiku tier). Branch `plan/23ah-forward-options-tags`.
   - **Why:** no free historical options data exists for a backtest, so options-flow hits can only be tagged going forward.
   - **Tags:** for every F1 and F3 trade in `--forward` (`forward-sim.ts`, `scripts/forward-run.ts`), read the stored OPTIONS_FLOW Signal rows through prisma, the way `harvest-health` / `watchSourceHealth` read signals.
     - `opt_flow_5d`: count of OPTIONS_FLOW signals for the symbol in the 5 sessions up to and including D, using only signals stored at or before D's scan time.
     - `opt_flow_bull_5d`: the bullish subset if there's a direction field, else null.
     - A day with no harvest scan makes the tag null, not 0.
   - **Report:** CSV columns, plus a descriptive F1 and F3 table (trades, net R, control R, win rate for `opt_flow_5d` = 0 / ≥ 1 / null), labelled "descriptive, not a test; no verdict". The F1, F2 and F3 verdicts, the existing tables and the 23ad tags stay byte-identical (tested on the forward fixture).
   - **Tests (fixtures, injected signal reader, no DB or network):** the 5-session window; look-ahead (a signal stored after D's scan is excluded); a missing scan gives null; the bull subset; verdicts unchanged.
   - **Log only:** no new forward test, no verdict, no rule, score, stage, label or Pine change, no migration.
   - **Cutoff (reviewer decision, Opus, 2026-12-15, resolves the escalation):** "D's scan time" is 21:00 UTC on D, the `scanStart` `funnel-sim.ts` gives every simulated trade, so forward and backtest tags share one clock. A signal counts if `Signal.createdAt <= 21:00 UTC on D`; the 5 sessions are D and the 4 before it; D's own 8:30 AM ET harvest counts. As built (`forward-options.ts`): a session owns the signals and completed scans stored after the previous session's 21:00 UTC up to its own, so a weekend signal falls in Monday's interval. `opt_flow_5d` is null when any of the 5 sessions has no COMPLETED scan, or when D has fewer than 5 sessions before it. `opt_flow_bull_5d` is null on every trade: Signal has no direction field and every OPTIONS_FLOW row is a call. The reader is injected (prisma in `forward-run.ts`, loaded on first use; the run still writes its report with a "not computed" note and no tags if the store can't be read). Tier: Sonnet (escalated from Haiku).

### Models and sessions (Chris, 2026-12-01; tiers and graph rule 2026-12-06)

Chris: "Try to use the cheapest model possible for a given task but check that the results are suitable. if not use a better model until the results meet our requirements."

- **One fresh builder session per item.** A session:
  - starts from `main`;
  - runs `graphify update .`;
  - reads CLAUDE.md, this file and `docs/DECISIONS.md`;
  - does exactly one item (or one round of fixes on an open PR);
  - opens or updates the PR;
  - writes a "Session notes" section in the PR body (what it did, what it left open, anything the next session must know);
  - then stops.
  No session carries more than one item, so nothing depends on chat context.
- **Starting tier, by unit of work** (Chris, 2026-12-06: "delegating work to the model that is cheapest but still capable of completing the work"):

  | Tier | Scheduled task | Use it for |
  |---|---|---|
  | Haiku | SignalScope builder (Haiku) | Rebuilding a branch on main when the conflict resolutions are already written down; review fixes where every point is a test or report wording; docs-only edits; adding a NAS step to `run-after.sh`; log rows |
  | Sonnet | SignalScope builder (one item per session) | New exploration items (`explore-*` modules, reports, tests); review fixes that change logic; data-source and report work |
  | Opus | SignalScope builder (Opus) | Changes to default trading rules (exit B, triggers, event and earnings rules, size), `stp-sim.ts` exit logic, look-ahead boundaries, the funnel or pairing core; live-harvester changes; any unit escalated twice |

  The reviewer runs as "SignalScope reviewer (hourly overnight)" on Sonnet. It hands a PR to Opus (this Project's reviewer chat) when the PR changes a default trading rule, when the spec is ambiguous and the reading changes results, or when it is unsure.
- **Escalation rule.** The reviewer fires the next unit for that item one tier up if any of these happen:
  - a review finds a correctness defect (a wrong rule, look-ahead, mispairing, a null stored as a value, or a test that wouldn't catch the bug), as opposed to a spec ambiguity or a missing test;
  - the same PR gets two REQUEST_CHANGES rounds at that tier;
  - CI fails twice in a row;
  - a run ends with no push and no comment twice;
  - the session ignores the spec or a decision in `docs/DECISIONS.md`.
  Three clean units in a row (approved with no CRITICAL finding) at a tier, for one row of the table, is the signal to try the tier below for that row.
- **Model log.** Every builder PR adds one row to "Model log" in `docs/DECISIONS.md` for its session: date, item or PR with the unit type (a row of the table above), model, and the outcome so far (the verdict it answers, and whether a finding was a correctness defect). The reviewer reads the log before choosing a tier, so the record lives in the repo and the code graph indexes it.
- **The model used also goes in the PR body** (`Model: <model>`).
- **The code graph is the shared source.** Every session runs `graphify update .` on the commit it works from and reads the report before changing shared code. After every merge, and after every docs PR that records a decision, the reviewer rebuilds the graph on the new main and rewrites the Project doc `claude/signalscope-code-graph.md` (header "main @ <hash>, <date>"). Decisions, specs and the model log are only in the graph if they are in the repo, so they go in `docs/` and never only in a chat.

### Pine strategy sync

`docs/pine/stp-strategy.pine` is Chris's TradingView backtest of the same rules (Chris, 2026-12-01: "keep that strategy in sync with our work here"). Any PR that changes the default STP triggers, exit B, the event or earnings rules, or the p3k3 size updates that file in the same PR and bumps its `SYNC:` line. Exploration variants that don't change the defaults leave it alone. The reviewer pastes the new version into TradingView.

## Builder loop, for each item

1. Branch from the latest `main`: `plan/<item-id>-<slug>`. Refresh the code graph with `graphify update .`. It's offline, needs no API key, and writes to the git-ignored `graphify-out/`. If graphify isn't installed, run `pip install graphifyy` once; Chris approved it on 2026-12-01 as a local dev tool, not a repo dependency.
2. Before writing code, use the graph to find what already exists: `graphify explain "<function>"` for a node's neighbours, and `graphify path "A" "B"` to see how two modules connect. Reuse those helpers rather than rebuilding them, and put new exploration code in its own `explore-*` module, not in `stp-sim.ts` or `simulate-aligned.ts` `main()`, which are the two lowest-cohesion hubs. Then run `/plan-eng-review` on the plan item (target: its section of docs/PLAN.md) and fix the plan where it finds problems. Then implement the item, add tests, and run the four CI checks.
3. Open a PR titled `[<item-id>] <summary>`. The body covers:
   - the plan item and the plan section it implements
   - what changed and why
   - the migration SQL, if any
   - test evidence (commands run and their results)
   - known gaps
   - questions for Chris, under the heading `QUESTIONS FOR CHRIS`
4. Subscribe to the PR's activity, then stop and wait for review.
5. When the reviewer posts `REQUEST_CHANGES`, fix every point on the same branch, push, reply under the review, and wait again.
6. When the reviewer posts `APPROVED — NEXT: <item-id>`, start that item. Branch from `main` if the PR is merged. If it isn't merged yet, branch from the approved branch and say so in the new PR's body.

## Reviewer process

The reviewer runs `/plan-eng-review` (`.claude/skills/plan-eng-review/SKILL.md`) on every PR diff and posts its output as the PR review. The skill's final line is the verdict: `REQUEST_CHANGES` or `APPROVED — NEXT: <item-id>`.

## Merging

- The reviewer may squash-merge an approved PR when it has no migration and doesn't change labels.
- Chris merges PRs that add a migration or change labels, starting with PR 1-0, and any PR the reviewer flags.
- Deploying to the NAS is manual and done by Chris: `git pull && docker compose up -d --build`, after a `pg_dump` whenever the release includes a migration.

## Docs

Every planning doc lives in `docs/`. When a decision changes the plan, update `docs/PLAN.md` in the same PR or in a separate `docs:` PR.
