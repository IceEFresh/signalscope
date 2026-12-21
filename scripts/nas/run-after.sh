#!/usr/bin/env bash
# NAS run after run-next.sh: rebuilds the harvester image (so it has the code merged since run-next
# started), then runs, on the 23e research universe run-next.sh built (each exploration logs its rows first): the 23o
# research profiles cache (data), the 23o2 -layers re-runs of the 23f illiquid vs universe report (live DB read-only,
# Yahoo charts; log only) and the 23g E4, 23h E5, 23i E6 and 23p E10 explorations, the 23j HTF assessment CSV on the
# new layers (23o3), then the 23k E3 trend and context decomposition, the 23l E7 well-bid FVG entry, then 23m: EDGAR
# shares outstanding (5-year and the vault, data only; SEC_USER_AGENT from .env) and the E8 short-squeeze longs
# exploration, the 23n E9, then 23o: the ETF cache with the equal-weight twins and the groups report (tradable-member
# coverage, group columns; groups with no tradable members are dropped, 23o3; log only), then the 23q E11 market and
# sector reversal protection exploration (after 23o's profiles and ETF cache), then the 23r E12 sympathetic earnings
# protection exploration (after 23o's profiles, which give it the industry groups), then the 23t E13 inside-day stop
# placement exploration (5-year bars only), then the 23y E14 wider initial stop on BUTN longs, then the 23ab E15 market-regime filters on the
# BUTN-long base, then the 23ae E16 higher-timeframe inside bars and volatility contraction, then the 23ai E17 U-turn quality and the course Mechanical, then the 23ak E19 entry gate from the week open to the month open, then the 23al E20 (E15b and E17e combined on the BUTN-long base).
# 23o2 (Chris, 2026-12-07): the research profile cache also feeds the P3-0k sector and industry layers in research
# runs, so the profiles backfill runs before the re-runs and E3. The re-runs are written with a -layers suffix (--tag
# layers) so the 2026-12-06 files stay.
# 23o3 (Chris, 2026-12-07): the steps that repeated the 2026-12-06 basis are gone: the original 23f, the --live-layers
# runs of E4, E5, E6 and E10, and the 23j ETF cache and HTF CSV (their outputs exist; the IWM cache is already on the
# NAS). The 23j HTF CSV is re-run as -layers after the profiles.
# If an older copy of this script is already waiting, stop it BEFORE git pull (bash reads a script as it runs):
#   pkill -f run-after.sh
# Safe to start while run-next.sh is running: it waits. From the repo root on the NAS:
#
#   git pull && nohup bash scripts/nas/run-after.sh > scripts/output/run-after.log 2>&1 &
#
# Send: this log, scripts/output/illiquid-vs-universe-*-layers.md, the 23o2 re-runs explore-e4|e5|e6|e10-*-layers.md, explore-e3-*.md (and -splits.csv), explore-e7-*.md, explore-e8-*.md, explore-e9-*.md, explore-e11-*.md, explore-e12-*.md, explore-e13-*.md, explore-e14-*.md, explore-e15-*.md, explore-e16-*.md, explore-e17-*.md, explore-e18-*.md, explore-e19-*.md, explore-e20-*.md, portfolio-*.md, htf-features-*-layers-trades.csv, groups-*.md, groups-*-trades.csv and probe-social-*.txt.
set -u
cd "$(dirname "$0")/../.."
OUT="$PWD/scripts/output"
# 23s: web bind-mounts scripts/output/ai-queue, and Synology's Docker won't create a missing bind source, so every
# harvester run (which starts web) fails without it. web runs as uid 1001.
mkdir -p "$OUT/ai-queue" && { chown 1001:1001 "$OUT/ai-queue" 2>/dev/null || true; }

[ -e scripts/illiquid-report.ts ] || { echo "[after] 23f isn't on this checkout (git pull). Stopping."; exit 1; }
[ -e src/lib/eval/explore-e4.ts ] || { echo "[after] 23g isn't on this checkout (git pull). Stopping."; exit 1; }
[ -e src/lib/eval/explore-e5.ts ] || { echo "[after] 23h isn't on this checkout (git pull). Stopping."; exit 1; }
[ -e src/lib/eval/explore-e6.ts ] || { echo "[after] 23i isn't on this checkout (git pull). Stopping."; exit 1; }
[ -e src/lib/eval/explore-e10.ts ] || { echo "[after] 23p isn't on this checkout (git pull). Stopping."; exit 1; }
[ -e src/lib/eval/htf-features.ts ] || { echo "[after] 23j isn't on this checkout (git pull). Stopping."; exit 1; }
[ -e src/lib/eval/explore-e3.ts ] || { echo "[after] 23k isn't on this checkout (git pull). Stopping."; exit 1; }
[ -e src/lib/eval/explore-e7.ts ] || { echo "[after] 23l isn't on this checkout (git pull). Stopping."; exit 1; }
[ -e src/lib/eval/explore-e9.ts ] || { echo "[after] 23n isn't on this checkout (git pull). Stopping."; exit 1; }
[ -e src/lib/eval/explore-e8.ts ] && [ -e scripts/backfill-shares.ts ] && [ -e scripts/backfill-splits.ts ] || { echo "[after] 23m isn't on this checkout (git pull). Stopping."; exit 1; }
[ -e src/lib/harvester/universe/groups.json ] && [ -e src/lib/eval/group-context.ts ] && [ -e scripts/backfill-research-profiles.ts ] || { echo "[after] 23o isn't on this checkout (git pull). Stopping."; exit 1; }
[ -e src/lib/eval/explore-e11.ts ] || { echo "[after] 23q isn't on this checkout (git pull). Stopping."; exit 1; }
[ -e src/lib/eval/explore-e12.ts ] || { echo "[after] 23r isn't on this checkout (git pull). Stopping."; exit 1; }
[ -e src/lib/eval/explore-e13.ts ] || { echo "[after] 23t isn't on this checkout (git pull). Stopping."; exit 1; }
[ -e scripts/probe-social.ts ] || { echo "[after] 23w isn't on this checkout (git pull). Stopping."; exit 1; }
[ -e src/lib/eval/explore-e14.ts ] || { echo "[after] 23y isn't on this checkout (git pull). Stopping."; exit 1; }
[ -e src/lib/eval/explore-e15.ts ] || { echo "[after] 23ab isn't on this checkout (git pull). Stopping."; exit 1; }
[ -e src/lib/eval/explore-e16.ts ] || { echo "[after] 23ae isn't on this checkout (git pull). Stopping."; exit 1; }
[ -e src/lib/eval/explore-e17.ts ] || { echo "[after] 23ai isn't on this checkout (git pull). Stopping."; exit 1; }
[ -e src/lib/eval/explore-e18.ts ] || { echo "[after] 23aj isn't on this checkout (git pull). Stopping."; exit 1; }
[ -e scripts/backfill-etf-long.ts ] || { echo "[after] 23aj isn't on this checkout (git pull). Stopping."; exit 1; }
[ -e src/lib/eval/explore-e19.ts ] || { echo "[after] 23ak isn't on this checkout (git pull). Stopping."; exit 1; }
[ -e src/lib/eval/explore-e20.ts ] || { echo "[after] 23al isn't on this checkout (git pull). Stopping."; exit 1; }
[ -e src/lib/eval/portfolio-sim.ts ] || { echo "[after] 23ag isn't on this checkout (git pull). Stopping."; exit 1; }
grep -q researchLayers src/lib/harvester/universe/profile-cache.ts || { echo "[after] 23o2 isn't on this checkout (git pull). Stopping."; exit 1; }
while pgrep -f "run-next.sh" > /dev/null; do
  echo "[after] $(date -Is) waiting for run-next.sh to finish"
  sleep 600
done

COMMIT=$(git rev-parse --short HEAD)
echo "[after] $(date -Is) commit $COMMIT, docker compose --profile harvest build"
docker ps -aq --filter "name=_signalscope-migrate-1" | xargs -r docker rm -f > /dev/null
docker compose --profile harvest build || { echo "[after] build failed. Stopping."; exit 1; }
docker compose --profile harvest run --rm --no-deps harvester sh -c 'test -e scripts/illiquid-report.ts && test -e src/lib/eval/explore-e4.ts && test -e src/lib/eval/explore-e5.ts && test -e src/lib/eval/explore-e6.ts && test -e src/lib/eval/explore-e10.ts && test -e src/lib/eval/htf-features.ts && test -e src/lib/eval/explore-e3.ts && test -e src/lib/eval/explore-e7.ts && test -e src/lib/eval/explore-e8.ts && test -e src/lib/eval/explore-e9.ts && test -e scripts/backfill-shares.ts && test -e scripts/backfill-splits.ts && test -e src/lib/harvester/universe/groups.json && test -e src/lib/eval/group-context.ts && test -e scripts/backfill-research-profiles.ts && test -e src/lib/eval/explore-e11.ts && test -e src/lib/eval/explore-e12.ts && test -e src/lib/eval/explore-e13.ts && test -e src/lib/eval/explore-e14.ts && test -e src/lib/eval/explore-e15.ts && test -e src/lib/eval/explore-e16.ts && test -e src/lib/eval/explore-e17.ts && test -e src/lib/eval/explore-e18.ts && test -e scripts/backfill-etf-long.ts && test -e src/lib/eval/explore-e19.ts && test -e src/lib/eval/explore-e20.ts && test -e src/lib/eval/portfolio-sim.ts && test -e scripts/probe-social.ts && grep -q researchLayers src/lib/harvester/universe/profile-cache.ts' \
  || { echo "[after] the harvester image doesn't have this checkout's code. Stopping."; exit 1; }

# 23o / 23o2: Yahoo sector / industry for the research symbols the live universe lacks (data step, additive). Every
# research run from here on reads it for the P3-0k layers, so it runs before the 23o2 re-runs and E3.
echo "[after] $(date -Is) START 23o research profiles"
docker compose --profile harvest run --rm -v "$OUT:/app/scripts/output" -e GIT_COMMIT="$COMMIT" \
  harvester npx tsx scripts/backfill-research-profiles.ts
rc=$?
if [ "$rc" -eq 0 ]; then echo "[after] $(date -Is) OK    23o profiles"; else echo "[after] $(date -Is) FAIL  23o profiles (exit $rc)"; fi

# 23o3: the 23j HTF assessment CSV on the new layers (5-year, -layers), after the profiles. The 2026-12-06 CSV and the IWM
# ETF cache it needed already exist, so the original 23j steps are gone from this batch.
echo "[after] $(date -Is) START 23o3 23j HTF assessment features CSV on the new layers (5-year, -layers)"
docker compose --profile harvest run --rm -v "$OUT:/app/scripts/output" \
  -e NODE_OPTIONS=--max-old-space-size=6144 -e GIT_COMMIT="$COMMIT" \
  harvester npx tsx scripts/simulate-aligned.ts --years 5 --htf-csv --tag layers
rc=$?
if [ "$rc" -eq 0 ]; then echo "[after] $(date -Is) OK    23j HTF CSV layers"; else echo "[after] $(date -Is) FAIL  23j HTF CSV layers (exit $rc)"; fi

# 23o2: re-runs on the new layers, -layers suffix, so the 2026-12-06 files stay. Each exploration logs its rows again.
echo "[after] $(date -Is) START 23o2 re-run: 23f illiquid vs universe report (-layers)"
docker compose --profile harvest run --rm -v "$OUT:/app/scripts/output" -e GIT_COMMIT="$COMMIT" \
  harvester npx tsx scripts/illiquid-report.ts --refresh --tag layers
rc=$?
if [ "$rc" -eq 0 ]; then echo "[after] $(date -Is) OK    23f layers"; else echo "[after] $(date -Is) FAIL  23f layers (exit $rc)"; fi
echo "[after] $(date -Is) START 23o2 re-run: 23g E4 room calibration on the new layers (5-year, -layers)"
docker compose --profile harvest run --rm -v "$OUT:/app/scripts/output" \
  -v "$PWD/scripts/backtesting-experiments.md:/app/scripts/backtesting-experiments.md" \
  -e NODE_OPTIONS=--max-old-space-size=6144 -e GIT_COMMIT="$COMMIT" \
  harvester npx tsx scripts/simulate-aligned.ts --years 5 --explore e4 --tag layers
rc=$?
if [ "$rc" -eq 0 ]; then echo "[after] $(date -Is) OK    E4 layers"; else echo "[after] $(date -Is) FAIL  E4 layers (exit $rc)"; fi
echo "[after] $(date -Is) START 23o2 re-run: 23h E5 more adds / hold through events on the new layers (5-year, -layers)"
docker compose --profile harvest run --rm -v "$OUT:/app/scripts/output" \
  -v "$PWD/scripts/backtesting-experiments.md:/app/scripts/backtesting-experiments.md" \
  -e NODE_OPTIONS=--max-old-space-size=6144 -e GIT_COMMIT="$COMMIT" \
  harvester npx tsx scripts/simulate-aligned.ts --years 5 --explore e5 --tag layers
rc=$?
if [ "$rc" -eq 0 ]; then echo "[after] $(date -Is) OK    E5 layers"; else echo "[after] $(date -Is) FAIL  E5 layers (exit $rc)"; fi
echo "[after] $(date -Is) START 23o2 re-run: 23i E6 structural breakeven on the new layers (5-year, -layers)"
docker compose --profile harvest run --rm -v "$OUT:/app/scripts/output" \
  -v "$PWD/scripts/backtesting-experiments.md:/app/scripts/backtesting-experiments.md" \
  -e NODE_OPTIONS=--max-old-space-size=6144 -e GIT_COMMIT="$COMMIT" \
  harvester npx tsx scripts/simulate-aligned.ts --years 5 --explore e6 --tag layers
rc=$?
if [ "$rc" -eq 0 ]; then echo "[after] $(date -Is) OK    E6 layers"; else echo "[after] $(date -Is) FAIL  E6 layers (exit $rc)"; fi
echo "[after] $(date -Is) START 23o2 re-run: 23p E10 macro event rule on the new layers (5-year, -layers)"
docker compose --profile harvest run --rm -v "$OUT:/app/scripts/output" \
  -v "$PWD/scripts/backtesting-experiments.md:/app/scripts/backtesting-experiments.md" \
  -e NODE_OPTIONS=--max-old-space-size=6144 -e GIT_COMMIT="$COMMIT" \
  harvester npx tsx scripts/simulate-aligned.ts --years 5 --explore e10 --tag layers
rc=$?
if [ "$rc" -eq 0 ]; then echo "[after] $(date -Is) OK    E10 layers"; else echo "[after] $(date -Is) FAIL  E10 layers (exit $rc)"; fi

echo "[after] $(date -Is) START 23k E3 trend and context decomposition (5-year)"
docker compose --profile harvest run --rm -v "$OUT:/app/scripts/output" \
  -v "$PWD/scripts/backtesting-experiments.md:/app/scripts/backtesting-experiments.md" \
  -e NODE_OPTIONS=--max-old-space-size=6144 -e GIT_COMMIT="$COMMIT" \
  harvester npx tsx scripts/simulate-aligned.ts --years 5 --explore e3
rc=$?
if [ "$rc" -eq 0 ]; then echo "[after] $(date -Is) OK    E3"; else echo "[after] $(date -Is) FAIL  E3 (exit $rc)"; fi

echo "[after] $(date -Is) START 23l E7 well-bid FVG entry (5-year)"
docker compose --profile harvest run --rm -v "$OUT:/app/scripts/output" \
  -v "$PWD/scripts/backtesting-experiments.md:/app/scripts/backtesting-experiments.md" \
  -e NODE_OPTIONS=--max-old-space-size=6144 -e GIT_COMMIT="$COMMIT" \
  harvester npx tsx scripts/simulate-aligned.ts --years 5 --explore e7
rc=$?
if [ "$rc" -eq 0 ]; then echo "[after] $(date -Is) OK    E7"; else echo "[after] $(date -Is) FAIL  E7 (exit $rc)"; fi

# 23m: shares outstanding (EDGAR company facts, one request per CIK; additive), 5-year then the vault's own root
echo "[after] $(date -Is) START 23m shares outstanding (5-year)"
docker compose --profile harvest run --rm -v "$OUT:/app/scripts/output" -e GIT_COMMIT="$COMMIT" \
  harvester npx tsx scripts/backfill-shares.ts --years 5
rc=$?
if [ "$rc" -eq 0 ]; then echo "[after] $(date -Is) OK    23m shares 5-year"; else echo "[after] $(date -Is) FAIL  23m shares 5-year (exit $rc)"; fi
echo "[after] $(date -Is) START 23m shares outstanding (vault window, data only)"
docker compose --profile harvest run --rm -v "$OUT:/app/scripts/output" -e GIT_COMMIT="$COMMIT" \
  harvester npx tsx scripts/backfill-shares.ts --from 2016-12-01 --to 2021-11-30
rc=$?
if [ "$rc" -eq 0 ]; then echo "[after] $(date -Is) OK    23m shares vault"; else echo "[after] $(date -Is) FAIL  23m shares vault (exit $rc)"; fi
# 23m: split events (Yahoo chart, additive): the squeeze columns need them to put short interest and share counts on the bars' basis
echo "[after] $(date -Is) START 23m splits (5-year)"
docker compose --profile harvest run --rm -v "$OUT:/app/scripts/output" -e GIT_COMMIT="$COMMIT" \
  harvester npx tsx scripts/backfill-splits.ts --years 5
rc=$?
if [ "$rc" -eq 0 ]; then echo "[after] $(date -Is) OK    23m splits 5-year"; else echo "[after] $(date -Is) FAIL  23m splits 5-year (exit $rc)"; fi
echo "[after] $(date -Is) START 23m E8 short-squeeze longs (5-year)"
docker compose --profile harvest run --rm -v "$OUT:/app/scripts/output" \
  -v "$PWD/scripts/backtesting-experiments.md:/app/scripts/backtesting-experiments.md" \
  -e NODE_OPTIONS=--max-old-space-size=6144 -e GIT_COMMIT="$COMMIT" \
  harvester npx tsx scripts/simulate-aligned.ts --years 5 --explore e8
rc=$?
if [ "$rc" -eq 0 ]; then echo "[after] $(date -Is) OK    E8"; else echo "[after] $(date -Is) FAIL  E8 (exit $rc)"; fi
echo "[after] $(date -Is) START 23n E9 emerging trends vs established (5-year)"
docker compose --profile harvest run --rm -v "$OUT:/app/scripts/output" \
  -v "$PWD/scripts/backtesting-experiments.md:/app/scripts/backtesting-experiments.md" \
  -e NODE_OPTIONS=--max-old-space-size=6144 -e GIT_COMMIT="$COMMIT" \
  harvester npx tsx scripts/simulate-aligned.ts --years 5 --explore e9
rc=$?
if [ "$rc" -eq 0 ]; then echo "[after] $(date -Is) OK    E9"; else echo "[after] $(date -Is) FAIL  E9 (exit $rc)"; fi

# 23o (log only, no experiment rows): data steps first (Yahoo sector / industry for the research symbols the live
# universe lacks; the ETF cache with the equal-weight twins RSP*, QQEW and SOXX / XBI), then the groups report
# (23o research profiles: moved before E3 by 23o2, since every research run from there on reads it for the layers)
echo "[after] $(date -Is) START 23o ETF cache incl. equal-weight twins (5-year)"
docker compose --profile harvest run --rm -v "$OUT:/app/scripts/output" -e GIT_COMMIT="$COMMIT" \
  harvester npx tsx scripts/simulate-stp.ts --dataset backfill --years 5 --etfs-only
rc=$?
if [ "$rc" -eq 0 ]; then echo "[after] $(date -Is) OK    23o ETFs"; else echo "[after] $(date -Is) FAIL  23o ETFs (exit $rc)"; fi
echo "[after] $(date -Is) START 23o groups report (5-year)"
docker compose --profile harvest run --rm -v "$OUT:/app/scripts/output" \
  -e NODE_OPTIONS=--max-old-space-size=6144 -e GIT_COMMIT="$COMMIT" \
  harvester npx tsx scripts/simulate-aligned.ts --years 5 --groups
rc=$?
if [ "$rc" -eq 0 ]; then echo "[after] $(date -Is) OK    23o groups"; else echo "[after] $(date -Is) FAIL  23o groups (exit $rc)"; fi

# 23q: E11 logs its four rows first; it reads the ETF cache (SPY, QQQ, sector and industry ETFs) and 23o's research profiles
echo "[after] $(date -Is) START 23q E11 market and sector reversal protection (5-year)"
docker compose --profile harvest run --rm -v "$OUT:/app/scripts/output" \
  -v "$PWD/scripts/backtesting-experiments.md:/app/scripts/backtesting-experiments.md" \
  -e NODE_OPTIONS=--max-old-space-size=6144 -e GIT_COMMIT="$COMMIT" \
  harvester npx tsx scripts/simulate-aligned.ts --years 5 --explore e11
rc=$?
if [ "$rc" -eq 0 ]; then echo "[after] $(date -Is) OK    E11"; else echo "[after] $(date -Is) FAIL  E11 (exit $rc)"; fi

# 23r: E12 logs its two rows first; it reads the 5-year bars and EDGAR earnings caches and 23o's research profiles (industry groups)
echo "[after] $(date -Is) START 23r E12 sympathetic earnings protection (5-year)"
docker compose --profile harvest run --rm -v "$OUT:/app/scripts/output" \
  -v "$PWD/scripts/backtesting-experiments.md:/app/scripts/backtesting-experiments.md" \
  -e NODE_OPTIONS=--max-old-space-size=6144 -e GIT_COMMIT="$COMMIT" \
  harvester npx tsx scripts/simulate-aligned.ts --years 5 --explore e12
rc=$?
if [ "$rc" -eq 0 ]; then echo "[after] $(date -Is) OK    E12"; else echo "[after] $(date -Is) FAIL  E12 (exit $rc)"; fi

# 23t: E13 logs its two rows first; it reads only the 5-year bars (and the 23e research universe), no profiles or earnings caches beyond what p3k3_all already uses
echo "[after] $(date -Is) START 23t E13 inside-day stop placement (5-year)"
docker compose --profile harvest run --rm -v "$OUT:/app/scripts/output" \
  -v "$PWD/scripts/backtesting-experiments.md:/app/scripts/backtesting-experiments.md" \
  -e NODE_OPTIONS=--max-old-space-size=6144 -e GIT_COMMIT="$COMMIT" \
  harvester npx tsx scripts/simulate-aligned.ts --years 5 --explore e13
rc=$?
if [ "$rc" -eq 0 ]; then echo "[after] $(date -Is) OK    E13"; else echo "[after] $(date -Is) FAIL  E13 (exit $rc)"; fi
# 23w: one request per social source, to read why each returns nothing (no DB, no writes beyond this output file).
# To run it alone: docker compose --profile harvest build harvester &&
#   docker compose --profile harvest run --rm --no-deps -T harvester npx tsx scripts/probe-social.ts > scripts/output/probe-social-$(date +%F).txt
echo "[after] $(date -Is) START 23w social probe"
docker compose --profile harvest run --rm --no-deps -T harvester npx tsx scripts/probe-social.ts > "$OUT/probe-social-$(date +%F).txt"
rc=$?
if [ "$rc" -eq 0 ]; then echo "[after] $(date -Is) OK    23w social probe"; else echo "[after] $(date -Is) FAIL  23w social probe (exit $rc)"; fi

# 23y: E14 logs its two rows first; it reads the 5-year bars, earnings and the research universe, as E3 does
echo "[after] $(date -Is) START 23y E14 wider initial stop on BUTN longs (5-year)"
docker compose --profile harvest run --rm -v "$OUT:/app/scripts/output" \
  -v "$PWD/scripts/backtesting-experiments.md:/app/scripts/backtesting-experiments.md" \
  -e NODE_OPTIONS=--max-old-space-size=6144 -e GIT_COMMIT="$COMMIT" \
  harvester npx tsx scripts/simulate-aligned.ts --years 5 --explore e14
rc=$?
if [ "$rc" -eq 0 ]; then echo "[after] $(date -Is) OK    E14"; else echo "[after] $(date -Is) FAIL  E14 (exit $rc)"; fi

# 23ab: E15 logs its three rows first; it reads the 5-year bars, the ETF cache, earnings and the research universe
echo "[after] $(date -Is) START 23ab E15 market-regime filters on the BUTN-long base (5-year)"
docker compose --profile harvest run --rm -v "$OUT:/app/scripts/output" \
  -v "$PWD/scripts/backtesting-experiments.md:/app/scripts/backtesting-experiments.md" \
  -e NODE_OPTIONS=--max-old-space-size=6144 -e GIT_COMMIT="$COMMIT" \
  harvester npx tsx scripts/simulate-aligned.ts --years 5 --explore e15
rc=$?
if [ "$rc" -eq 0 ]; then echo "[after] $(date -Is) OK    E15"; else echo "[after] $(date -Is) FAIL  E15 (exit $rc)"; fi

# 23ae: E16 logs its five rows first; it reads the 5-year bars, the ETF cache, earnings and the research universe
echo "[after] $(date -Is) START 23ae E16 higher-timeframe inside bars and volatility contraction (5-year)"
docker compose --profile harvest run --rm -v "$OUT:/app/scripts/output" \
  -v "$PWD/scripts/backtesting-experiments.md:/app/scripts/backtesting-experiments.md" \
  -e NODE_OPTIONS=--max-old-space-size=6144 -e GIT_COMMIT="$COMMIT" \
  harvester npx tsx scripts/simulate-aligned.ts --years 5 --explore e16
rc=$?
if [ "$rc" -eq 0 ]; then echo "[after] $(date -Is) OK    E16"; else echo "[after] $(date -Is) FAIL  E16 (exit $rc)"; fi

# 23ai: E17 logs its five rows first; it reads the 5-year bars, earnings and the research universe (no ETF cache needed)
echo "[after] $(date -Is) START 23ai E17 U-turn quality and the course Mechanical (5-year)"
docker compose --profile harvest run --rm -v "$OUT:/app/scripts/output" \
  -v "$PWD/scripts/backtesting-experiments.md:/app/scripts/backtesting-experiments.md" \
  -e NODE_OPTIONS=--max-old-space-size=6144 -e GIT_COMMIT="$COMMIT" \
  harvester npx tsx scripts/simulate-aligned.ts --years 5 --explore e17
rc=$?
if [ "$rc" -eq 0 ]; then echo "[after] $(date -Is) OK    E17"; else echo "[after] $(date -Is) FAIL  E17 (exit $rc)"; fi

# 23aj data step: SPY and the sector SPDRs from 2010-01, for E18's HTF MA score (monthly SMA50 = 50 completed months). Own directory, additive; without it E18 falls back to the 5-year cache and reports the fallback by year
echo "[after] $(date -Is) START 23aj long-history SPY and sector SPDR bars"
docker compose --profile harvest run --rm -v "$OUT:/app/scripts/output" -e GIT_COMMIT="$COMMIT" \
  harvester npx tsx scripts/backfill-etf-long.ts
rc=$?
if [ "$rc" -eq 0 ]; then echo "[after] $(date -Is) OK    23aj ETF long history"; else echo "[after] $(date -Is) FAIL  23aj ETF long history (exit $rc)"; fi
# 23aj: E18 logs its three rows first; it reads the 5-year bars, the SPY and sector ETF cache plus the long-history bars, earnings, the research universe and the 23o profiles
echo "[after] $(date -Is) START 23aj E18 top-down bias, market then sector (5-year)"
docker compose --profile harvest run --rm -v "$OUT:/app/scripts/output" \
  -v "$PWD/scripts/backtesting-experiments.md:/app/scripts/backtesting-experiments.md" \
  -e NODE_OPTIONS=--max-old-space-size=6144 -e GIT_COMMIT="$COMMIT" \
  harvester npx tsx scripts/simulate-aligned.ts --years 5 --explore e18
rc=$?
if [ "$rc" -eq 0 ]; then echo "[after] $(date -Is) OK    E18"; else echo "[after] $(date -Is) FAIL  E18 (exit $rc)"; fi
# 23ak: E19 logs its three rows first; it reads the 5-year bars, earnings and the research universe (no ETF cache needed)
echo "[after] $(date -Is) START 23ak E19 entry gate from the week open to the month open (5-year)"
docker compose --profile harvest run --rm -v "$OUT:/app/scripts/output" \
  -v "$PWD/scripts/backtesting-experiments.md:/app/scripts/backtesting-experiments.md" \
  -e NODE_OPTIONS=--max-old-space-size=6144 -e GIT_COMMIT="$COMMIT" \
  harvester npx tsx scripts/simulate-aligned.ts --years 5 --explore e19
rc=$?
if [ "$rc" -eq 0 ]; then echo "[after] $(date -Is) OK    E19"; else echo "[after] $(date -Is) FAIL  E19 (exit $rc)"; fi

# 23al: E20 logs its two rows first; it reads the 5-year bars, the sector ETF cache (E15b), earnings and the research universe
echo "[after] $(date -Is) START 23al E20 E15b and E17e combined on the BUTN-long base (5-year)"
docker compose --profile harvest run --rm -v "$OUT:/app/scripts/output" \
  -v "$PWD/scripts/backtesting-experiments.md:/app/scripts/backtesting-experiments.md" \
  -e NODE_OPTIONS=--max-old-space-size=6144 -e GIT_COMMIT="$COMMIT" \
  harvester npx tsx scripts/simulate-aligned.ts --years 5 --explore e20
rc=$?
if [ "$rc" -eq 0 ]; then echo "[after] $(date -Is) OK    E20"; else echo "[after] $(date -Is) FAIL  E20 (exit $rc)"; fi

# 23ag: the portfolio simulation of E15b and the BUTN base; descriptive, so no experiment-log row and no log mount
echo "[after] $(date -Is) START 23ag portfolio simulation of E15b and the BUTN base (5-year)"
docker compose --profile harvest run --rm -v "$OUT:/app/scripts/output" \
  -e NODE_OPTIONS=--max-old-space-size=6144 -e GIT_COMMIT="$COMMIT" \
  harvester npx tsx scripts/simulate-aligned.ts --years 5 --portfolio
rc=$?
if [ "$rc" -eq 0 ]; then echo "[after] $(date -Is) OK    23ag"; else echo "[after] $(date -Is) FAIL  23ag (exit $rc)"; fi


echo "[after] $(date -Is) DONE. Send this log, scripts/output/illiquid-vs-universe-*-layers.md, the 23o2 re-runs explore-e4|e5|e6|e10-*-layers.md, explore-e3-*.md (and -splits.csv), explore-e7-*.md, explore-e8-*.md, explore-e9-*.md, explore-e11-*.md, explore-e12-*.md, explore-e13-*.md, explore-e14-*.md, explore-e15-*.md, explore-e16-*.md, explore-e17-*.md, explore-e18-*.md, explore-e19-*.md, explore-e20-*.md, portfolio-*.md, htf-features-*-layers-trades.csv, groups-*.md, groups-*-trades.csv and probe-social-*.txt."
