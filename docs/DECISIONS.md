# Decisions

Chris's decisions, newest first: the date, his words where given, and what changed. Every session reads this file (see WORKFLOW "Decisions live in the repo"). Earlier decisions (Phases 1 to 3, up to 2026-11-30) live in PLAN.md, PHASE3-PREREG.md and PHASE3-PREP.md.

## 2026-12-21

### Portfolio simulation: risk released at breakeven (23ag2)
- **Chris approved 23ag2 on 2026-12-21** (scheduled run message; no quote available). The 23ag NAS run skipped about half of all candidate trades at the 6% open-risk cap because each open position counted its initial risk until exit, even after exit B had moved the stop to breakeven. 23ag2 reports every set in two modes side by side ("initial risk until exit" and "risk released at breakeven"), adds skip diagnostics and open-risk caps of 6%, 10% and 15% at risk 0.5% and 1%. Descriptive: no verdict, no experiment-log row, no rule, score, stage, label or Pine change. Spec: WORKFLOW 23ag2.
- **Builder reading, Chris can overrule:** breakeven means the stop in force is at or beyond the position's weighted average cost, released from the session after the stop was set; the position cap is unchanged (PHASE3-PREP "23ag2").

### E18 respecified: market and sector bias from the STP MA and HTF criteria (23aj)
- **Chris: "the 75/25 mix is more of a mental positioning than a clear set of rules, so let's drop this for now. what we really need to do is set a criteria for our overall market bias... are we in an uptrend, a downtrend or sideways chop? We want to use the STP MA and HTF open criteria to determine the bias of the market and then the sector. We only want to be taking trades that are following the market and ideally the sector. That means we take no shorts in an obvious bull market. That means we don't trade sectors without a clear direction established by the STP criteria. Our HTF criteria should weight the monthly more than the weekly, say 66/33. Our MAs should range from -1 to 1 based on the 20/50/200 and current close on the daily. We should also track performance based on the 20/50 on the weekly and monthly."**
- **Addendum (Chris, 2026-12-21, 09:44 ET): "Can we weight the MAs too? More days = more weight. ... Our criteria should be able to capture a strong stock subject to short term weakness. BUTN and mechanical are both meant to capture these opportunities. Both need trending markets tho."** Applied: each of the 6 MA signs is weighted by the longer period of its pair (20, 50, 200, 50, 200, 200; total 720). The tries blend the bias as 2/3 MA + 1/3 HTF (the reviewer's choice: the MAs define the trend, the opens are short-term flow that dips on every pullback). The 1/2 + 1/2 blend, the unweighted MA score and thresholds 0.33 / 0.67 are sensitivity rows, not tries. New descriptive table 6: BUTN and Mechanical I / II longs by SPY bias x the stock's own MA score bucket.
- Supersedes the 2026-12-15 amendment (PR #195, size ladder, sector halving, `stp_ma_state` / `stp_htf_opens` variants). None of those tries ever ran; E18 now has three tries, logged fresh.
- Scores at the trigger day's close for SPY and the stock's sector SPDR: MA score = the 6 pairwise signs among close, SMA20, SMA50, SMA200 (daily), each weighted by the longer period of its pair, / 720 (-1 to +1, null under 200 sessions; the unweighted mean is a sensitivity row); HTF score = 2/3 sign(close - month open) + 1/3 sign(close - week open), Monday to Friday weeks; bias score = 2/3 MA + 1/3 HTF (see the addendum); UP at or above +0.5, DOWN at or below -0.5, CHOP otherwise. The 0.5 threshold is the reviewer's assumption: 0.33 and 0.67 are sensitivity rows, not tries.
- Tries (size 1.0, all trigger types, both directions): E18a market only (longs in UP, shorts in DOWN, nothing in CHOP); E18b market and sector in the same bias; E18c E18b plus 1.0 ATR of room to the nearest level. Descriptive tables add SPY and sector bias, and weekly and monthly SMA20 vs SMA50. Still log only: no default rule, score, stage, label or Pine change.

## 2026-12-15

### U-turn quality and the course Mechanical (23ai)
- **E17 approved** by Chris (2026-12-14, queued behind E16; no quote available). Five tries: a deeper pullback before the BUTN (E17a), an undercut of the prior low (E17b), a well-bid week and month (E17c), the course's Mechanical with rising daily SMAs and a rising weekly SMA20 (E17d), and E3-9's weekly trigger widened to 4 weeks (E17e, weak: chosen after seeing E3-9). Sources: the Order Flow Masterclass, MOD3 pp. 20-21, 32-34, 70-71, MOD2 p. 35 and MOD4 p. 64. Exploration only; exit B and every default are unchanged. Spec: WORKFLOW 23ai.
- **The new weekly inputs use true calendar weeks** (reviewer spec, from the E16 result): the 23j weeks, cut at month starts, left 24,704 stub inside weeks skipped in E16. The 23j default is unchanged, and E17e keeps those weeks so it stays comparable to E3-9.

### Top-down bias, market then sector (23aj, E18)
- **Chris: "Use the broader market and sector to set our bias. Start looking short, small size, if SPY closes below the 50; more so with the 20 below the 50. The 200 is often too late. Then look at sectors following through in a similar manner, sectors with an emerging trend. If no clear direction, go very small or not at all."** Built as exploration E18 (WORKFLOW 23aj, PHASE3-PREP "23aj"): tries on `p3k3_all`, log only (three since 2026-12-21). No default rule, size, score, stage, label or Pine change until a try passes the promotion bar and Chris decides.
- **Amendment (Chris, 2026-12-15, 10:05 and 11:13 PT), applied on PR #195; superseded 2026-12-21 (see above):**
  - **Chris: "50 day test... this is where my bias begins to get short, in small size. It's not where I'm 100% short. I'd probably be looking 75% long, 25% short. And we want to be looking in sectors that are lining up the same way."**
  - **Chris: "At DOWN, our MAs are in bearish alignment so I would be 75% bearish in bias. For EARLY_UP, I'd be 25% long."**
  - E18a's on/off gate became a size ladder (both directions always allowed): UP 1.0 long / 0.25 short, EARLY_DOWN 0.75 / 0.25, DOWN 0.25 / 0.75, EARLY_UP 0.25 / 0.75. EARLY_UP short = 0.75 is the reviewer's mirror assumption, not Chris's number.
  - A sector layer multiplies by 1.0 when the sector SPDR is in SPY's family and 0.5 when not (E18b-halve, beside E18b, which drops disagreeing trades). Variants driven by Chris's STP script states (`stp_ma_state`, `stp_htf_opens`) on SPY and the sector use the same ladder. E18c and E18d sit on top of the ladder + sector-halve version. Eight tries now. Still log only.

## 2026-12-14

### Portfolio view of E15b and the BUTN base (23ag)
- **Chris asked whether E15b is tradable as a portfolio** (the per-trade R tests all use size 1.0). 23ag runs the BUTN-long base and E15b's in, out and matched-control sets through one equity curve: 1% risk per trade, at most 10 positions and 6% open risk, P&L booked at exit dates. Descriptive only: no verdict, no count of tries, no experiment-log row, no rule change. Results stay off GitHub. Spec: WORKFLOW 23ag.
- **Builder reading, Chris can overrule:** on one date, entries are processed before exits (an exiting position still holds its slot and risk that day, and entries are sized from equity before that day's exits). It is the conservative order and is printed in the report.

### Live congress source (23af)
- **Capitol Trades returns HTTP 429 to the harvester (NAS test 2026-12-14), so congress signals have been empty in live scores; Chris approved restoring them from the House clerk PTR feed. Scoring rules unchanged.** Chris: "proceed", including that congress buys reach live opportunity scores again. Capitol Trades stays as the fallback only. The Senate is not included. Spec: WORKFLOW 23af; logged as row 34 of `scripts/backtesting-experiments.md` ("input restored, no rule change").

### Forward E9 tags (23ad)
- **E9-2 (change of character) and E9-7 (Perf 1W / 1M screen) are tagged on forward trades, descriptive only, not tests** (Chris approved 23ad, 2026-12-14). Spec: WORKFLOW 23ad. No verdict, rule, score, stage or label change.

### Forward options-flow tags (23ah)
- **Options-flow hits are tagged on forward F1/F3 trades, descriptive only; no free historical options data exists for a backtest** (2026-12-14, as recorded in the 2026-12-15 re-run request; Chris's own words not quoted). Spec: WORKFLOW 23ah. No verdict, rule, score, stage, label or Pine change.
- **Look-ahead cutoff: 21:00 UTC on D** (reviewer decision, Opus, 2026-12-15, resolving the escalation; not Chris's words). The `scanStart` `funnel-sim.ts` already gives every simulated trade, so forward and backtest tags share one clock. D's own 8:30 AM ET harvest counts; the window is D and the 4 sessions before it; `opt_flow_bull_5d` is null (no direction field, every row a call).

### Higher-timeframe inside bars and volatility contraction (23ae)
- **E16 approved** by Chris (run message; no quote available). E16 tests weekly and monthly inside-bar entries in trending stocks and Raschke's volatility-contraction filter. Sources: Kirkpatrick & Dahlquist ch. 17 (context matters; an inside week suits longer-term trading), Williams ch. 4 (volatility breakout), the Order Flow Masterclass (close-confirmed breakout). Spec: WORKFLOW 23ae.
- **HTF triggers: the HTF trigger candle sets the initial stop and size (existing STP rules); adds and exits are managed on the daily chart (Chris 2026-12-14).** Chris (18:38, the #190 correction, superseding 18:27): "For the HTF triggers we would still use that candle for sizing and stop loss as per existing STP rules. Adds and exits managed on the daily." E16c / d keep the inside week's or month's low − fudge.
- **Stub periods are not inside periods** (#190 review): an inside week and its mother need 3 sessions each, an inside month 15.
- **The E16 bullish stack is SMA 10 > 20 > 50 on both weekly and monthly; the 200 is dropped** (Chris, 2026-12-14 18:37, confirmed in #190; decided before any run).
- **Reviewer reading, Chris can overrule** (#190): the 20-session high close must be inside the mother period's last 10 sessions.

### F3 and the E15b vault candidate (23ac)
- **E15b (BUTN long when sector dispersion is above its own median) passed the promotion bar** (3 tries; proposed after seeing the vault halves, so weak). Pre-registered as forward test F3 from 2026-12-15; vault run with a Q1 2027 slot on or after 2027-01-02, Chris approved. Spec: WORKFLOW 23ac.

### Market regime on the BUTN-long base (23ab)
- **E15 approved** by Chris (run message; no quote available). E3-0 (the BUTN-long base) passed the promotion bar but was a vault DROP (half 1 not positive or above control); E14 failed; E15 tests whether market regime explains the BUTN edge. Spec: WORKFLOW 23ab.

### Vault results and readings (recorded with 23x, from the run message)
- **The vault KEEP's 200 trades count over the whole vault, not per half** (Chris).
- **Sector ranks before 2018-06 are out of the 10 ETFs that existed then** (reviewer reading, unchallenged).
- **A pending vault row with no report may be retried by hand, and the retry is logged here** (reviewer reading).
- **E3-5 vault run (2026-12-14, 6c2777f): DROP:** fewer than 200 trades; half 1 not positive or above control. The numbers stay off GitHub (Project results doc); row 33 of `scripts/backtesting-experiments.md` carries this verdict only.
- **23x approved** (Chris): the BUTN-long base goes to the vault only if it first passes the promotion bar. Spec: WORKFLOW 23x.
- **Vault and bar runs are recorded in an append-only ledger outside git, `scripts/output/vault/ledger.jsonl`** (reviewer, 23x review; the NAS resets the tracked experiment log before every pull). The vault guard and the bar guard refuse when either the ledger or the experiment log has the run. E3-5 is seeded by the NAS scripts.
- **One bar run per population** (reviewer reading of the builder's question, 23x review): a FAIL is never re-run on a later window. A re-run of `run-base-vault.sh` gates on the logged report.
- **Vault results stay off the public repo** (reviewer reading, 23x review): verdict text only in GitHub; trade counts and R values stay in the Project results doc.

### Social sources (23z)
- **Free social sources only for now; paid sources (Eulerpool Pro, Finnhub social, Apify) may come later.** Chris: "proceed with the free sources; we may add paid sources in the future." After the 23w NAS probe showed the Reddit scraper (404), the StockTwits mirror (502) and X (no token) dead, 23z adds Tradestie's free WSB feed as log-only `wsb_*` keys, switches the dead sources off by default (`REDDIT_SCRAPER`, `STOCKTWITS_SOURCE`, `X_SOURCE`), and adds ApeWisdom and Tradestie to the health check and the probe. Spec: WORKFLOW 23z. No scoring use.

### Wider stop on BUTN longs (23y)
- **E14 approved** by Chris (run message, 2026-12-14; no quote available). Two tries on the E3 BUTN-long base: a 1.2 ATR stop, and the default stop 0.5 ATR further out. Exploration only; exit B is unchanged. Spec: WORKFLOW 23y.

### Vault (23v)
- **E3-5 goes to the vault first.** "E3-5 cleared the promotion bar on the 2026-12-08 batch (321 trades, +0.140R, control −0.217R, 11 E3 tries); it gets the first vault run." Chris approved 23v, the vault runner (`simulate-aligned --vault --candidates`), with E3-5 (sector in the top 3 of 11 on ≥ 2 of 1 week / 1 month / 1 quarter) as its first candidate. Spec: WORKFLOW 23v. The builder never runs the vault; Chris runs `scripts/nas/run-vault.sh`.

## 2026-12-07

### Groups and layers (00:27 PT, answers to the 23o PR's questions in #168)
- **Q3 = B.** Chris: "B. I have no problem running more tasks on the NAS. We definitely want the sector & industry alignment."
  - The 23o research profile cache (`profile-cache.ts`, `backfill-research-profiles.ts`) also feeds the P3-0k sector and industry alignment layers in research runs. So the 23e directory symbols get real sector and industry ETFs instead of "unknown", which halved the size.
  - Built in 23o2 for `simulate-aligned` (and its explorations), `simulate-funnel` and `simulate-stp`. The live harvest and F1 / F2 are unchanged.
  - Logged as a scope decision (`backtesting-experiments.md` row 30), not a tested result.
  - 23f, E4, E5, E6 and E10, which ran on 2026-12-06 on the old basis, re-run as `-layers`.
- **Q2 = OK.** WGMI is tied to the bitcoin miners' Yahoo industry ("Capital Markets") in `groups.json`, as proposed in #168. This is coverage only, with no primary-map change: IAI stays primary.
- **Q1:** Chris sends the TradingView blue list today. Nothing to do yet.
- **23r (E12):** the reviewer's reading, that realised EDGAR earnings dates count as announced in advance, stands. Chris can overrule it.

### Groups and the inside day (08:16 to 09:06 PT)
- **Groups come from the Finviz lists for now (23o3).** Chris: "Blue list may have to wait. My TV subscription expired and it won't let me access the list. For now use the lists from FinViz, exclude any sectors or industries without stocks that meet our volume/volatility screen. I can add the specific list back in the future." In research, a group with 0 members passing the 23e base screen over the window is dropped automatically and listed in each report. The live fetch is unchanged.
- **E13, inside-day stop placement (23t), approved ("Proceed", 09:06)** after the 2026-12-06 data showed a tight inside-day stop (0.85 ATR median) with 31.9% stopped within a day. Two tries, logged before the run.
- **Autoresearch-style automated strategy search: not now** (reviewer advice, 09:00; Chris asked). Iterating hundreds of rule variants on the 5-year backfill is the multiple-testing trap the PREREG protocol guards against. Revisit once explorations show where edge exists, and only with a train-window-only loop that logs every try and sends one candidate to the vault.

### Exits and events
- **Event rule back to the old P3-0j rule (23p2).** 07:51 PT: "Proceed". Exit B's default macro event rule is `v1` again, exactly as E10 ran it as (a): at the close before a macro event, open profit ≥ 2R → bar stop; ≥ 1 ATR14 → breakeven; otherwise hold.
  - **This supersedes the 2026-12-01 17:54 `be1atr` decision** ("keep the b/e at 1 atr before macro events"). `be1atr` stays as one of E10's alternatives.
  - **Evidence:** E10 on the 5-year backfill at fcb0b95, 19,745 paired trades. `be1atr` minus (a) the old P3-0j rule was −0.022R per trade, and negative in half 1 (−0.024), half 2 (−0.021) and the newest 30% (−0.008). `be1atr` minus no rule was +0.004R; `be1atr` minus beany was −0.007R.
  - **Unchanged:** no out-of-hours half size (#154; E10's (a) didn't include it), the earnings rule, F1 / F2 (still pinned to `v1`).
  - It's a scope decision based on an exploration, not a vault result: experiment-log row 31.

### Session score comparison (23u)
- **23u approved** by Chris (reviewer run message, 2026-12-07; no quote available). The Phase 3 harness gets a `session_ai` family and a descriptive paired comparison of the session score with `aiScore` and `shadow_ai_score`. Spec: WORKFLOW 23u. Experiment-log row 32.

## 2026-12-06

### Models and the graph
- **Cheapest capable model per unit, escalate on poor results.** "can the builder get some tasks done with sonnet or even haiku? I would like to be delegating work to the model that is cheapest but still capable of completing the work. Monitor the work and if a model is producing poor quality work, then we clearly need a better model." WORKFLOW "Models and sessions" has the tier table (Haiku / Sonnet / Opus builder tasks), the escalation rule and the model log below.
- **Graphify is the shared source** (restated from 2026-12-01). From now on the reviewer rebuilds the graph and the Project graph doc after every merge and every decision PR, not only in the daily backup.
- **The overnight reviewer runs on Sonnet** (22:49), and hands default-rule changes and ambiguous specs to the Opus reviewer.

### AI scoring
- **Prove Claude scoring without the API first (23s).** "I'd like to prove out our approach before investing money." The harvester records the PR 1d shadow-scoring requests to files (`SHADOW_SCORING=queue`), a Claude session answers them, and an import writes `session_ai_*` into `features`. Log only. The API stays the long-term path ("I would like to use that in the future").

## 2026-12-01

### Exits and events
- **Event rule (23p): breakeven at ≥ 1 ATR before macro events, no bar stop.**
  - 17:54 (final): "keep the b/e at 1 atr before macro events."
  - 16:31: "we've established that the trailing stop leading up to economic data is hurting us. This was intended to protect profits but i don't think we need it." This dropped the ≥ 2R bar stop. The 17:54 message keeps the 1 ATR breakeven.
  - Earlier steps that day:
    - 10:14: drop the ≥ 2R bar stop and move to breakeven on any profit ("Let's not mess with a profitable trade before these events... We should be more aggressive moving to break even before these events").
    - About 13:50: breakeven only at ≥ 1 ATR, chosen after the smoke run.
  - E10 measures the final rule against v1, `off` and breakeven on any profit.
  - Forward tests F1 and F2 keep the frozen v1 rule.
- **No out-of-hours event half size.** "drop the half size for out of hours event unless it has been a proven risk mitigation strategy." In the frozen 5-year run, halved and full-size trades had the same tails in R.
- **Earnings exits stay.** "the earnings exits I think are still wise. those gaps can be a killer. we can always get in again after". The rule: bar stop at the closes of E−3 and E−2, sold at the close of E−1. pmX / mX still trail after 3R.
- **Market and sector reversal protection, to test (23q, E11).** "if the market or sector hits a reversal signal - BRUTN, exhaustion candle, distribution, we should set a bar stop, esp if we're more than 1 atr from the pmX. Do this for trades between 1 ATR and 3R." Also: "protect 'small' profits if the market/sector are rolling over or pausing".
- **Sympathetic earnings, to test (23r, E12).** "we may also want to consider this for 'sympathetic' earnings, like AMD & NVDA or energy stocks".
- **Goal.** "our goal here should be 33% win rate, with as many >3R trades as possible. managing our break even and small profit positions will be important to our overall p/l here." For reference, the frozen 5-year `p3k3_all` run had a 21.1% win rate, an average win of 2.47R and an average loss of −0.87R. 5.1% of trades ended at ≥ 3R and contributed +15,752R, against a total of −8,843R.
- **E5a adds** are 50% of the current position, as exit B does, with the cap raised to 5. **E5b:** a held trade (≥ 3 adds, stop at or beyond cost) skips only the earnings rules. On E5b, Chris had first told the builder to keep the FOMC bar stop and add a 2-day bar stop before 08:30 releases, then "I see it differently now".

### Universe and context
- **Research base screen (23e):** "just 1m shares, over $5, $1.5 ATR, possibly $1 atr if it helps. drop the 'universe' for now." Built as ATR ≥ $1, with the headline at ATR ≥ $1.50.
- **IWM:** "good to monitor for rotation from large cap to smaller names". This adds IWM to the 23j market series and an IWM / SPY `small_state` to 23o.
- **Equal-weight twins:** "watch the ETFs as well as the equal weighted... kind of like spy/rsp". The twins are RSP, QQEW, RSPT, RSPF, RSPH, RSPN, RSPS, RSPU, RSPM, RSPD, RSPR, RSPC and RSPG.
- **ETFs are flow gauges.** "Keep as many etfs as possible and only drop them if there are no stocks in that group/sector that meet our criteria."

### Process
- **The builder uses the code graph** (#159, #160). `graphify update .` runs at the start of each item; it's a local tool, not a repo dependency.
- **Models:** "Try to use the cheapest model possible for a given task but check that the results are suitable. if not use a better model until the results meet our requirements." See WORKFLOW "Models and sessions".
- **Sessions:** "get the builder to make sure everything is captured and backed up and then restart the session after every PR". Implemented as one fresh builder session per item.
- **Single source:** "Store info in graphify and insure that is the source all models are using. Update the graph after every PR or decision". Decisions go in this file, which the graph indexes. Each session rebuilds the graph from `main`, and the daily Project backup refreshes the published copy.
- **NAS:** one batch run (`run-next.sh`, then `run-after.sh`) after the queue's code merges.
- **Pine:** `docs/pine/stp-strategy.pine` stays in sync with the default rules (WORKFLOW "Pine strategy sync").

## Model log

| Date | Item / PR | Model | Outcome |
|---|---|---|---|
| 2026-12-01 | 23f–23i (#146–#151), 23p (#155), 23j–23l (#156–#158) | builder session, model not recorded | #149 needed two rounds: the second, because it built a decision not in the reviewer thread. #155 went back on spec. 23j–23l were started without waiting for review. |
| 2026-12-06 | #157 23k rebuild on main | sonnet | Blocked for 3 runs by the Prisma network allowlist (environment, not model). Clean once fixed. |
| 2026-12-06 | #157 23k fixes (tests, one report line) | sonnet | One REQUEST_CHANGES round (missing tests, no correctness defect). Approved, merged 42e1a1c. |
| 2026-12-06 | #158 23l rebuild on main | sonnet | REQUEST_CHANGES: missing short-setup and retest edge tests, no correctness defect. |
| 2026-12-07 | #158 23l fixes (tests only) | haiku merge-main | clean, approved |
| 2026-12-07 | 23m E8 short-squeeze longs, rebuilt on the approved 23l base (plan/23m-explore-e8) | haiku (claude-haiku-5-5) | New. WIP 705607f applied cleanly to daed0d7 and main, with no conflicts. Five checks pass. Point-in-time read: FINRA by publication session, shares by filing date, no defect found. Table tiers for this unit are Sonnet (new exploration) and Opus (look-ahead boundaries), so the reviewer should confirm the tier. |
| 2026-12-07 | #165 23m fixes (split basis, null volume, SEC throttle, merge main) | sonnet (claude-sonnet-5-5) | Fixing the reviewer's REQUEST_CHANGES (4 points) on the Haiku build; the tier call was right: two correctness findings. Merged 7e51302 with no force-push; all conflicts were 23m additions kept. |
| 2026-12-07 | #158 23l fixes (tests only) | sonnet | Clean, approved (APPROVED — NEXT: 23m). Two REQUEST_CHANGES points closed in daed0d7; no correctness defect. |
| 2026-12-07 | #165 23m fix round (REQUEST_CHANGES at df134a0: split basis, null volume, EDGAR throttle, rebuild) | haiku (claude-haiku-5-5) | escalated, no code change: point 1 (split-adjusted basis, Yahoo split events, tests) is a correctness design the reviewer routes to Sonnet. Reviewer found 2 CRITICAL correctness defects, so this unit needs Sonnet. |
| 2026-12-07 | 23n E9 emerging trends vs established (plan/23n-explore-e9) | sonnet (claude-sonnet-5-5) | New. Table tier for a new exploration. Point-in-time columns only (completed weeks and months plus D), tested by cutting off and changing the bars after D. Spec gaps read and written down in PHASE3-PREP: E9-1 flat slope, E9-2 cross, E9-3, E9-5, ATR bands. The look-ahead boundary is the Opus row of the table, so the reviewer should confirm the tier. |
| 2026-12-07 | 23o sector and industry groups (plan/23o-sector-industry-groups), new item | opus (claude-opus-5-5) | New. Data and report work (Sonnet row) that also touches the live sector-rotation fetch list (Opus row). The primary industry map is unchanged, checked against main. |
| 2026-12-07 | #168 23o, second unit (manual fire: phase-rule equivalence test vs main's maps, graph check of `industryEtfFor` / `SECTOR_ETFS` callers) | opus (claude-opus-5-5) | No review yet. Added the fixture test; no caller needed a change (same exports, same values). Kept the branch plan/23o-sector-industry-groups rather than opening a duplicate PR on plan/23o-groups. |
| 2026-12-07 | 23q E11 market and sector reversal protection (plan/23q-explore-e11), new exploration | opus (claude-opus-5-5) | New. Table row: Sonnet (new exploration), but it adds an exit-logic hook to `stp-sim.ts` `simulateExitB` and a look-ahead boundary on ETF signals (Opus rows). The hook is off unless a run sets it; exit B, F1, F2 and Pine unchanged. |
| 2026-12-07 | #169 23q, second unit (manual fire: byte-identical default-path test vs main, cut-off test) | opus (claude-opus-5-5) | No review yet. Added a fixture written on main ae44111 (424 exit-B cases) and tests that the branch matches it with E11 unset and with a never-firing rule; no code change to the rule. |
| 2026-12-07 | 23r E12 sympathetic earnings protection (plan/23r-explore-e12), new exploration | sonnet (claude-sonnet-5-5) | New. Table row: Sonnet (new exploration). It reuses the E11 `ReversalRule` hook, so there is no change to `stp-sim.ts` exit logic; the look-ahead boundaries (peers ranked at D, E > D, dates only from bars j and j + 1) are the Opus-row part, so the reviewer should confirm the tier. |
| 2026-12-07 | #170 (23r E12), fix round 1 | opus (claude-opus-5-5) | Answering REQUEST_CHANGES at d786bd9: industry key normalized with `normalizeIndustry` in `PeerUniverse.add`, a three-spelling test, and the in-run-peers sentence in PHASE3-PREP and the report header. |
| 2026-12-07 | 23s offline Claude shadow scoring (plan/23s-session-scoring), new item | opus (claude-opus-5-5) | New. Table row: Opus (live-harvester change). Queue mode wins over the key and only warns on a write failure; the API shadow path is unchanged. Spec gap: the shadow call runs in the `web` container (ingest), not the harvester, so the queue is a `web` bind mount. Import SQL checked on a local Postgres. |
| 2026-12-07 | #171 23s, second unit (manual fire: byte-identical unset/off test vs main, exact-string `SHADOW_SCORING` as main) | opus (claude-opus-5-5) | No review yet. Kept plan/23s-session-scoring rather than a duplicate PR on plan/23s-ai-shadow-queue. Fixture recorded by running main 23a1783; a mutation (case-insensitive `off`) fails it. |
| 2026-12-07 | 23o2 profile cache into the P3-0k layers, WGMI on the miners (plan/23o2-profile-layers), new item | opus (claude-opus-5-5) | New. Table rows: Opus (it changes the sizes of research populations, a default research rule, and moves a NAS data step) and Haiku (`run-after.sh`, docs). `stp-sim.ts` exit logic and the live harvester are untouched. |
| 2026-12-07 | #172 23o2, second unit (manual fire: simulate-funnel and simulate-stp fall back to the cache, live-identity and F1 / F2 tests, NAS -layers re-runs placed before E3) | opus (claude-opus-5-5) | No review yet. Kept plan/23o2-profile-layers rather than a duplicate PR on plan/23o2-layer-profiles. The graph shows `alignLayersFor`, `liveContextFor` and `tickerSectorFeatures` have only live callers, so they are untouched. |
| 2026-12-07 | 23p2 event rule revert (plan/23p2-event-rule-revert), default trading-rule change | opus (claude-opus-5-5) | New. Default `eventRule` → `v1`; E10 relabelled with (a) as the base; the exit-B fixture shows default ≡ v1 on all 106 entries, only 2 of 424 exits change versus the 23p default. |
| 2026-12-07 | #173 23p2, merge of main (6e4699a, #172) after the Haiku unit escalated on a code conflict | sonnet (claude-sonnet-5-5) | Answering APPROVED (after main is merged) at 3d34d0b. `simulate-aligned.ts` E10 log rows now use `E10_ALTS` with main's `runTag` report path; DECISIONS and the experiment log keep both sides, 23p2 is row 31. All five checks pass. |
| 2026-12-07 | 23o3 groups from the Finviz lists and run-after cleanup (plan/23o3-finviz-groups), new item: Sonnet row (research exclusion, coverage report, `group-context.ts` and the `simulate-aligned.ts` hub), Haiku row (`run-after.sh`) | haiku (claude-haiku-5-5) | ESCALATE, no code change. The exclusion changes which research columns each trade carries and the group report; the spec does not say whether a dropped group also leaves `groups.json`, which the live rotation fetch reads. Docs-only draft PR; the five checks pass on the base. |
| 2026-12-07 | 23o3 groups from the Finviz lists, run-after.sh cleanup (plan/23o3-finviz-groups), new item | sonnet (claude-sonnet-5-5) | Builds the unit the Haiku row above escalated (PR #175). Table row: Sonnet (report work) plus Haiku (`run-after.sh`, docs). No default rule, live fetch or stored result changes; zero-coverage groups are dropped from the research columns and listed in the report. Reading to confirm: the `-layers` 23f re-run stays. |
| 2026-12-07 | 23t E13 inside-day stop placement (plan/23t-explore-e13), new exploration | sonnet (claude-sonnet-5-5) | New. Table row: Sonnet (new exploration). Adds an optional `stopRule` to `funnel-sim.ts` (initial stop, and so risk and shares, for the trade and its controls); `stp-sim.ts` exit logic unchanged, so no escalation. Default inside-day path checked byte for byte against a fixture recorded on main @ 1aa171a. The "stopped within a day" and "post-stop ≥ 3R" definitions are my readings (see PHASE3-PREP 23t), so the reviewer should confirm them. |
| 2026-12-07 | chore/security-lockfile, Dependabot lockfile fixes (Chris, 09:13, "Proceed"): cross-spawn, ws, viem (in range), effect via an `overrides` pin, lockfile only; Haiku tier | haiku (claude-haiku-5-5) | New. Five checks and npm audit (0 vulnerabilities) pass. No major bump needed, so nothing left out. Prisma stays at 7.10.1 (the audit-suggested fix was a major downgrade to 6.12.0, not taken). |
| 2026-12-07 | #177 23t, merge main and E13 report intro line (manual fire, plan/23t-explore-e13) | haiku (claude-haiku-5-5) | Approved at 201ad90 (comment 7496412109). Merged main (d453b69, #176) with no force-push; the one conflict was DECISIONS.md, kept both rows; package files matched main. Added the post-stop ≥ 3R sentence to `e13Lines`. Ready for review. |
| 2026-12-07 | 23u session AI score in the Phase 3 harness (plan/23u-session-shadow-compare), new item: data-source and report work | sonnet (claude-sonnet-5-5) | New. Table row: Sonnet. The run message arrived after the first push (built from the reviewer handoff), so a second commit aligned it to the full spec. Log only: no score, stage, label, migration or live-harvest change. |
| 2026-12-14 | 23v vault runner, E3-5 first candidate (plan/23v-vault-runner), new item: vault boundary and look-ahead (Opus row) | opus (claude-opus-5-5) | New. The E3 per-symbol step moved to `e3-symbol.ts` unchanged and shared by the exploration and the vault run; identity and look-ahead tests on fixtures. The vault was not run or read. |
| 2026-12-14 | 23w social-source statuses and NAS probe (plan/23w-social-probe), new item, manual fire | sonnet (claude-sonnet-5-5) | New. Log and ops only: no score, stage, label, migration or dependency. Status history is a JSON file in data/watchlist. |
| 2026-12-14 | 23x BUTN-long base behind a promotion-bar gate (plan/23x-base-vault-gate), new item | sonnet (claude-sonnet-5-5) | New. |
| 2026-12-14 | 23z free social sources (plan/23z-free-social), new item: live-harvester change (Opus row), manual fire | opus (claude-opus-5-5) | New. Log only: no score, stage, label, migration or dependency. `wsb_*` rides the payload's per-ticker features into `ValidatedTicker.features`. |
| 2026-12-14 | 23y E14 wider initial stop on BUTN longs (plan/23y-explore-e14), new exploration | sonnet (claude-sonnet-5-5) | New. Table row: Sonnet (new exploration). Reuses the E13 `stopRule` hook; no change to `stp-sim.ts` or `funnel-sim.ts` logic. `e3-symbol.ts` (shared with the vault run) gains an optional `run` override. |
| 2026-12-14 | PR #183 (23x) fix round 1: vault and bar ledger, one bar run per population, row 33 | opus (claude-opus-5-5) | Answering REQUEST_CHANGES (4 points). Main (#184) merged in first. |
| 2026-12-14 | 23aa vault report names by candidate (plan/23aa-vault-report-name), mechanical | haiku (claude-haiku-5-5) | New. Report name `vault-<date>-<ids>.md`, refuses an existing report; no rule change. |
| 2026-12-14 | 23ab E15 market regime on the BUTN-long base (plan/23ab-explore-e15), new exploration, manual fire | sonnet (claude-sonnet-5-5) | New. Table row: Sonnet (new exploration). Reuses `e3SymbolTrades`; no change to shared sim modules. |
| 2026-12-14 | PR #187 (23ab) fix round 1: median over available sessions (min 126), 2022 null count, breadth membership note | opus (claude-opus-5-5) | Answering REQUEST_CHANGES (2 points). Main (#186) merged in first. |
| 2026-12-14 | 23ac F3 pre-registration and E15b vault candidate (plan/23ac-f3-e15b), new item, manual fire | sonnet (claude-sonnet-5-5) | New. Table row: Sonnet (forward and vault plumbing). No exit-logic change in `stp-sim.ts` or `funnel-sim.ts` (one population name added). |
| 2026-12-14 | PR #188 (23ac) fix round 1: F3 and E15b use E15's matched controls (no regime test on the control) |
| 2026-12-15 | 23ad forward E9 tags, E9-2 and E9-7 on F1 and F3 trades (plan/23ad-forward-e9-tags), new item, wiring (Haiku row) | claude-haiku-5-5 | New. Existing `explore-e9.ts` functions only, no new detection code. Byte-identical F1 / F2 / F3 output checked on the existing fixture. Graph was checked after the edits, not before (see PR body). Reviewer to confirm the tier. | sonnet (claude-sonnet-5-5) | Answering REQUEST_CHANGES (1 point, a spec error). |
| 2026-12-15 | 23af live congress source from House Clerk PTRs (plan/23af-congress-house-ptr), new item, manual fire | opus (claude-opus-5-5) | New. Opus row (live harvester, score input). No scoring, threshold, rule-path, Pine or schema change. |
| 2026-12-15 | 23ae E16 higher-timeframe inside bars and volatility contraction (plan/23ae-explore-e16), new exploration, manual fire | sonnet (claude-sonnet-5-5) | New. Table row: Sonnet (new exploration). Reuses the `stopRule` hook; no exit-logic change. Spec problem raised: `ma_stack` needs 200 weekly or monthly bars, so E16b / E16d can't trade on the 5-year cache. |
| 2026-12-15 | PR #190 (23ae) fix round 1: stub periods skipped, 10 > 20 > 50 stack, stop wording (the daily-stop request was corrected before push) | sonnet (claude-sonnet-5-5) | Answering REQUEST_CHANGES (3 points). Main (#189) merged in first. |
| 2026-12-15 | PR #190 (23ae) follow-up: stack recorded as Chris's decision (manual fire) | sonnet (claude-sonnet-5-5) | Answering comment 7720131658. Docs only. |
| 2026-12-15 | PR #190 (23ae) fix round 2: null-stack table by year, first full-stack session, 2025-26 header sentence, test (REQUEST_CHANGES 01:46) | claude-haiku-5-5 | Fixed: by-year null table per try, header sentence, sum test. All five checks pass. Graph 5684 / 15711 (main 5620 / 15481; no import cycle). |
| 2026-12-15 | 23ah forward options-flow tags (plan/23ah-forward-options-tags), Haiku unit, re-run | claude-haiku-5-5 | ESCALATE: the look-ahead cutoff for D's scan is unclear from the stored fields (Scan.startedAt vs completedAt vs the 21:00 UTC scan time in funnel-sim.ts). Spec and decision only; no code. |
| 2026-12-15 | 23ag portfolio simulation of E15b and the BUTN base (plan/23ag-portfolio-sim), new item, manual fire (re-run of the 04:28Z run, which ended with no branch) | sonnet (claude-sonnet-5-5) | New. Table row: Sonnet (new exploration module, report). No rule, score, stage, label or Pine change; adds an opt-in `controlDates` option that keeps the control fill / exit dates on `FunnelTrade` (off by default: other output byte-identical). |
| 2026-12-15 | 23ai E17 U-turn quality and the course Mechanical (plan/23ai-explore-e17), new exploration, manual fire | sonnet (claude-sonnet-5-5) | New. Table row: Sonnet (new exploration). No change to `stp-sim.ts` or `funnel-sim.ts` logic; `buildTf` gets a calendar-week option and `weeklyTriggerAt` a weeks argument, both defaults tested unchanged. Several readings written down in PHASE3-PREP 23ai (E17d size, table 1 marks), so the reviewer should confirm them. |
| 2026-12-15 | PR #192 (23ah) build: options-flow tags, report, fixture tests, cutoff 21:00 UTC on D (reviewer decision, manual fire) | sonnet (claude-sonnet-5-5) | Escalated one step from Haiku. Built per spec: `forward-options.ts` (injected reader), `fwdOpt` on `FunnelTrade`, CSV columns, appended report section, 21 tests. F1/F2/F3 verdicts and the 23ad tables byte-identical (tested). No migration. Awaiting review. |
| 2026-12-15 | 23aj E18 top-down bias, market then sector (plan/23aj-explore-e18), new exploration, manual fire | sonnet (claude-sonnet-5-5) | New. Table row: Sonnet (new exploration). Filters on `p3k3_all` trades after the simulation; no change to `stp-sim.ts` or `funnel-sim.ts`. Readings where the spec is silent are in PHASE3-PREP "23aj". The spot check could not be computed here (no backfill, price API out of credits); the report prints it on the NAS run. |
| 2026-12-15 | PR #195 (23aj) merge of main (ccba466, #193) after a conflict notice | sonnet (claude-sonnet-5-5) | Conflicts in DECISIONS, PHASE3-PREP, WORKFLOW, `run-after.sh` and `simulate-aligned.ts` were all additions from both sides; both kept, E17 step before E18. No code logic changed. |
| 2026-12-15 | PR #195 (23aj) amendment round: size ladder, sector halve, STP-state variants, E18c / E18d on the halved ladder (manual fire, comment 7745093633) | sonnet (claude-sonnet-5-5) | Answering the spec amendment (5 points). Main unchanged (already up to date). Readings where the amendment is silent are in PHASE3-PREP "23aj". |
| 2026-12-21 | PR #195 (23aj) respec: market and sector bias from the STP MA and HTF criteria, three tries (spec change from Chris, comment of 2026-12-21 14:36Z) | sonnet (claude-sonnet-5-5) | Rewrote `explore-e18.ts`, tests, WORKFLOW 23aj, PHASE3-PREP "23aj", experiment row 36. Superseded the 2026-12-15 amendment. No change to `stp-sim.ts` or `funnel-sim.ts`. Spot check not computable here (no backfill bars); the report prints it on the NAS run. |
| 2026-12-21 | PR #195 (23aj) addendum: weighted MA score, 2/3 + 1/3 blend, table 6 (Chris 09:44 ET, comment 7915942216; fired on comment 7915704886, already applied in 7e78a24) | sonnet (claude-sonnet-5-5) | Applied the addendum on top of the respec. Weighted MA score with the two worked examples in tests, both blends at the 0.5 boundary, table 6 (BUTN / Mechanical longs by SPY bias x stock MA bucket). `simulate-aligned.ts` now passes each trade's own MA score. No change to `stp-sim.ts` or `funnel-sim.ts`. |
| 2026-12-21 | PR #195 (23aj) merge of main (9a889a8, #192) | sonnet (claude-sonnet-5-5) | One conflict, DECISIONS Model log rows; both kept. No code change. |
| 2026-12-21 | 23ag2 portfolio simulation, risk released at breakeven (plan/23ag2-portfolio-risk-release), new item, manual fire | sonnet (claude-sonnet-5-5) | New. Table row: Sonnet (report and simulation plumbing). `simulateExitB` gains an optional log-only `beLog` recorder: no decision changes, other output byte-identical (E13 / E14 tests unchanged, `beDates` opt-in tested). Readings for the reviewer are in PHASE3-PREP "23ag2". |
| 2026-12-21 | PR #195 (23aj) merge of main (871733f, #196) | sonnet (claude-sonnet-5-5) | Conflicts in DECISIONS and PHASE3-PREP, both additions; both kept. No code change. |
