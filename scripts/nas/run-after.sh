#!/usr/bin/env bash
# NAS run after run-next.sh: rebuilds the harvester image (so it has the code merged since run-next
# started), then runs the 23f illiquid vs universe report (live DB read-only, Yahoo charts; log only) and
# the 23g E4 room calibration, the 23h E5 adds / events exploration, the 23i E6 structural breakeven and the
# 23p E10 macro event rule measurement, then the 23j HTF assessment CSV (IWM fetched first) (5-year, on the 23e
# research universe run-next.sh built; each exploration logs its rows first; E4 includes 23j's estimator (e)), then
# the 23k E3 trend and context decomposition (after the IWM fetch, which its market test uses), the 23l E7
# well-bid FVG entry, then 23m: EDGAR shares outstanding (5-year and the vault, data only; SEC_USER_AGENT from
# .env) and the E8 short-squeeze longs exploration, then 23o: the research profiles cache, the ETF cache with the
# equal-weight twins, and the groups report (tradable-member coverage, group columns; log only), then the 23q E11
# market and sector reversal protection exploration (after 23o's profiles and ETF cache, which give it the sector and
# industry ETFs), then the 23r E12 sympathetic earnings protection exploration (after 23o's profiles, which give it the
# industry groups; it reads the 5-year bars and EDGAR earnings caches).
# 23o2 (Chris, 2026-12-07): the research profile cache also feeds the P3-0k sector and industry layers in research
# runs. So the 23o research profiles backfill now runs after 23j and before E3, followed by re-runs of 23f, E4, E5, E6
# and E10 on the new layers, written with a -layers suffix (--tag layers) so the 2026-12-06 files stay. The original
# E4, E5, E6 and E10 steps keep the old basis with --live-layers. 23f reads no profile, so its re-run differs only in
# its date range.
# If an older copy of this script is already waiting, stop it BEFORE git pull (bash reads a script as it runs):
#   pkill -f run-after.sh
# Safe to start while run-next.sh is running: it waits. From the repo root on the NAS:
#
#   git pull && nohup bash scripts/nas/run-after.sh > scripts/output/run-after.log 2>&1 &
#
# Send: this log, scripts/output/illiquid-vs-universe-*.md (and -layers.md), the 23o2 re-runs explore-e4|e5|e6|e10-*-layers.md, explore-e3-*.md (and -splits.csv), explore-e4-*.md, explore-e5-*.md, explore-e6-*.md, explore-e7-*.md, explore-e8-*.md, explore-e9-*.md, explore-e10-*.md, explore-e11-*.md, explore-e12-*.md, htf-features-*-trades.csv, groups-*.md and groups-*-trades.csv.
set -u
cd "$(dirname "$0")/../.."
OUT="$PWD/scripts/output"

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
grep -q researchLayers src/lib/harvester/universe/profile-cache.ts || { echo "[after] 23o2 isn't on this checkout (git pull). Stopping."; exit 1; }
while pgrep -f "run-next.sh" > /dev/null; do
  echo "[after] $(date -Is) waiting for run-next.sh to finish"
  sleep 600
done

COMMIT=$(git rev-parse --short HEAD)
echo "[after] $(date -Is) commit $COMMIT, docker compose --profile harvest build"
docker ps -aq --filter "name=_signalscope-migrate-1" | xargs -r docker rm -f > /dev/null
docker compose --profile harvest build || { echo "[after] build failed. Stopping."; exit 1; }
docker compose --profile harvest run --rm --no-deps harvester sh -c 'test -e scripts/illiquid-report.ts && test -e src/lib/eval/explore-e4.ts && test -e src/lib/eval/explore-e5.ts && test -e src/lib/eval/explore-e6.ts && test -e src/lib/eval/explore-e10.ts && test -e src/lib/eval/htf-features.ts && test -e src/lib/eval/explore-e3.ts && test -e src/lib/eval/explore-e7.ts && test -e src/lib/eval/explore-e8.ts && test -e src/lib/eval/explore-e9.ts && test -e scripts/backfill-shares.ts && test -e scripts/backfill-splits.ts && test -e src/lib/harvester/universe/groups.json && test -e src/lib/eval/group-context.ts && test -e scripts/backfill-research-profiles.ts && test -e src/lib/eval/explore-e11.ts && test -e src/lib/eval/explore-e12.ts && grep -q researchLayers src/lib/harvester/universe/profile-cache.ts' \
  || { echo "[after] the harvester image doesn't have this checkout's code. Stopping."; exit 1; }

echo "[after] $(date -Is) START 23f illiquid vs universe report"
docker compose --profile harvest run --rm -v "$OUT:/app/scripts/output" -e GIT_COMMIT="$COMMIT" \
  harvester npx tsx scripts/illiquid-report.ts --refresh
rc=$?
if [ "$rc" -eq 0 ]; then echo "[after] $(date -Is) OK    23f"; else echo "[after] $(date -Is) FAIL  23f (exit $rc)"; fi

echo "[after] $(date -Is) START 23g E4 room calibration (5-year)"
docker compose --profile harvest run --rm -v "$OUT:/app/scripts/output" \
  -v "$PWD/scripts/backtesting-experiments.md:/app/scripts/backtesting-experiments.md" \
  -e NODE_OPTIONS=--max-old-space-size=6144 -e GIT_COMMIT="$COMMIT" \
  harvester npx tsx scripts/simulate-aligned.ts --years 5 --explore e4 --live-layers
rc=$?
if [ "$rc" -eq 0 ]; then echo "[after] $(date -Is) OK    E4"; else echo "[after] $(date -Is) FAIL  E4 (exit $rc)"; fi

echo "[after] $(date -Is) START 23h E5 more adds / hold through events (5-year)"
docker compose --profile harvest run --rm -v "$OUT:/app/scripts/output" \
  -v "$PWD/scripts/backtesting-experiments.md:/app/scripts/backtesting-experiments.md" \
  -e NODE_OPTIONS=--max-old-space-size=6144 -e GIT_COMMIT="$COMMIT" \
  harvester npx tsx scripts/simulate-aligned.ts --years 5 --explore e5 --live-layers
rc=$?
if [ "$rc" -eq 0 ]; then echo "[after] $(date -Is) OK    E5"; else echo "[after] $(date -Is) FAIL  E5 (exit $rc)"; fi

echo "[after] $(date -Is) START 23i E6 structural breakeven (5-year)"
docker compose --profile harvest run --rm -v "$OUT:/app/scripts/output" \
  -v "$PWD/scripts/backtesting-experiments.md:/app/scripts/backtesting-experiments.md" \
  -e NODE_OPTIONS=--max-old-space-size=6144 -e GIT_COMMIT="$COMMIT" \
  harvester npx tsx scripts/simulate-aligned.ts --years 5 --explore e6 --live-layers
rc=$?
if [ "$rc" -eq 0 ]; then echo "[after] $(date -Is) OK    E6"; else echo "[after] $(date -Is) FAIL  E6 (exit $rc)"; fi

echo "[after] $(date -Is) START 23p E10 macro event rule (5-year)"
docker compose --profile harvest run --rm -v "$OUT:/app/scripts/output" \
  -v "$PWD/scripts/backtesting-experiments.md:/app/scripts/backtesting-experiments.md" \
  -e NODE_OPTIONS=--max-old-space-size=6144 -e GIT_COMMIT="$COMMIT" \
  harvester npx tsx scripts/simulate-aligned.ts --years 5 --explore e10 --live-layers
rc=$?
if [ "$rc" -eq 0 ]; then echo "[after] $(date -Is) OK    E10"; else echo "[after] $(date -Is) FAIL  E10 (exit $rc)"; fi

# 23j: IWM joins the ETF cache (data step), then the 5-year trades CSV with the HTF assessment columns
echo "[after] $(date -Is) START 23j ETF cache incl. IWM (5-year)"
docker compose --profile harvest run --rm -v "$OUT:/app/scripts/output" -e GIT_COMMIT="$COMMIT" \
  harvester npx tsx scripts/simulate-stp.ts --dataset backfill --years 5 --etfs-only
rc=$?
if [ "$rc" -eq 0 ]; then echo "[after] $(date -Is) OK    23j ETFs"; else echo "[after] $(date -Is) FAIL  23j ETFs (exit $rc)"; fi
echo "[after] $(date -Is) START 23j HTF assessment features CSV (5-year)"
docker compose --profile harvest run --rm -v "$OUT:/app/scripts/output" \
  -e NODE_OPTIONS=--max-old-space-size=6144 -e GIT_COMMIT="$COMMIT" \
  harvester npx tsx scripts/simulate-aligned.ts --years 5 --htf-csv
rc=$?
if [ "$rc" -eq 0 ]; then echo "[after] $(date -Is) OK    23j HTF CSV"; else echo "[after] $(date -Is) FAIL  23j HTF CSV (exit $rc)"; fi

# 23o / 23o2: Yahoo sector / industry for the research symbols the live universe lacks (data step, additive). Every
# research run from here on reads it for the P3-0k layers, so it runs before the 23o2 re-runs and E3.
echo "[after] $(date -Is) START 23o research profiles"
docker compose --profile harvest run --rm -v "$OUT:/app/scripts/output" -e GIT_COMMIT="$COMMIT" \
  harvester npx tsx scripts/backfill-research-profiles.ts
rc=$?
if [ "$rc" -eq 0 ]; then echo "[after] $(date -Is) OK    23o profiles"; else echo "[after] $(date -Is) FAIL  23o profiles (exit $rc)"; fi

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
echo "[after] $(date -Is) DONE. Send this log, scripts/output/illiquid-vs-universe-*.md (and -layers.md), the 23o2 re-runs explore-e4|e5|e6|e10-*-layers.md, explore-e3-*.md (and -splits.csv), explore-e4-*.md, explore-e5-*.md, explore-e6-*.md, explore-e7-*.md, explore-e8-*.md, explore-e9-*.md, explore-e10-*.md, explore-e11-*.md, explore-e12-*.md, htf-features-*-trades.csv, groups-*.md and groups-*-trades.csv."
