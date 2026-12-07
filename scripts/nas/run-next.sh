#!/usr/bin/env bash
# Unattended NAS run (replaces run-e2.sh and run-23e.sh, which built the wrong image).
# From the repo root on the NAS, with nothing else running:
#
#   git pull && nohup bash scripts/nas/run-next.sh > scripts/output/run-next.log 2>&1 &
#
# Check on it:  tail -f scripts/output/run-next.log      Done when the last line starts with "[next] ... DONE".
# Stop it:      pkill -f run-next.sh; docker ps -q --filter name=harvester-run | xargs -r docker stop
#
# Steps (a failed step is logged with its exit code and the run carries on):
#   0. build the HARVESTER image (it sits behind the "harvest" profile, so a plain `docker compose build`
#      skips it) and check the image has this checkout's code; drop the stray rows the 2026-12-01 run
#      added to scripts/backtesting-experiments.md (a copy is kept in scripts/output/)
#   1. E1 exploration (23c), 5-year, old universe       2. the one descriptive F2 run (22z)
#   3. BLS release dates for the vault years (23b)       4. E2 exploration (23d), 5-year, old universe
#   5. 23e research universe + its backfills, 5-year     6. the same for the vault (results stay closed)
#   7. a 5-year simulate-aligned --dry-run on the new universe (runtime and peak memory)
# E1 and E2 run before step 5 on purpose: they belong to the old universe and say so in their reports.
set -u
cd "$(dirname "$0")/../.."
OUT="$PWD/scripts/output"
# 23s: web bind-mounts scripts/output/ai-queue, and Synology's Docker won't create a missing bind source, so every
# harvester run (which starts web) fails without it. web runs as uid 1001.
mkdir -p "$OUT/ai-queue" && { chown 1001:1001 "$OUT/ai-queue" 2>/dev/null || true; }
FROM=2016-12-01
TO=2021-11-30
mkdir -p "$OUT"

for f in src/lib/eval/explore-e1.ts src/lib/eval/explore-e2.ts scripts/research-universe.ts scripts/capture-bls-dates.ts; do
  [ -e "$f" ] || { echo "[next] $f missing: git pull first. Stopping."; exit 1; }
done
if pgrep -f "run-2026-12-01.sh|run-e2.sh|run-23e.sh" > /dev/null; then
  echo "[next] an older NAS script is still running: stop it first (see the header). Stopping."; exit 1
fi

COMMIT=$(git rev-parse --short HEAD)
echo "[next] $(date -Is) commit $COMMIT"

# Leftover one-shot migrate containers block `docker compose run` (the 2026-12-01 E1 failure)
docker ps -aq --filter "name=signalscope-migrate" --filter "status=exited" | xargs -r docker rm > /dev/null
docker ps -aq --filter "name=_signalscope-migrate-1" | xargs -r docker rm -f > /dev/null

echo "[next] $(date -Is) docker compose --profile harvest build"
docker compose --profile harvest build || { echo "[next] build failed. Stopping."; exit 1; }
if ! docker compose --profile harvest run --rm --no-deps harvester sh -c 'test -e src/lib/eval/explore-e2.ts && test -e scripts/research-universe.ts'; then
  echo "[next] the harvester image doesn't have this checkout's code. Stopping."; exit 1
fi
echo "[next] harvester image has commit $COMMIT's code"

if ! git diff --quiet -- scripts/backtesting-experiments.md; then
  cp scripts/backtesting-experiments.md "$OUT/backtesting-experiments-before-run-next.md"
  git checkout -- scripts/backtesting-experiments.md
  echo "[next] dropped uncommitted rows from scripts/backtesting-experiments.md (copy: scripts/output/backtesting-experiments-before-run-next.md)"
fi

run() {  # run <label> <extra docker args...> -- <script and args...>
  local label=$1; shift
  local dargs=()
  while [ "$1" != "--" ]; do dargs+=("$1"); shift; done; shift
  echo "[next] $(date -Is) START $label"
  docker compose --profile harvest run --rm -v "$OUT:/app/scripts/output" ${dargs[@]+"${dargs[@]}"} \
    -e GIT_COMMIT="$COMMIT" harvester npx tsx "$@"
  local rc=$?
  if [ "$rc" -eq 0 ]; then echo "[next] $(date -Is) OK    $label"; else echo "[next] $(date -Is) FAIL  $label (exit $rc), continuing"; fi
}
HEAP=(-e NODE_OPTIONS=--max-old-space-size=6144)
LOG=(-v "$PWD/scripts/backtesting-experiments.md:/app/scripts/backtesting-experiments.md")

# 1–4. Old-universe explorations (5-year backfill)
run "E1 exploration (5-year)"         "${HEAP[@]}" "${LOG[@]}" -- scripts/simulate-aligned.ts --years 5 --explore e1
run "F2 stop05 descriptive (5-year)"  "${HEAP[@]}" -- scripts/simulate-aligned.ts --stop05-backfill --years 5
run "BLS release dates 2016-11..2021-10" -- scripts/capture-bls-dates.ts --from 2016-11-01 --to 2021-10-31
run "E2 exploration (5-year)"         "${HEAP[@]}" "${LOG[@]}" -- scripts/simulate-aligned.ts --years 5 --explore e2

# 5. 23e research universe, 5-year window
run "5-year: research universe"  -- scripts/research-universe.ts --years 5
run "5-year: earnings"           -- scripts/backfill-earnings.ts --years 5
run "5-year: FINRA"              -- scripts/backfill-finra.ts --years 5
run "5-year: House PTRs"         -- scripts/backfill-house-ptr.ts --years 5
run "5-year: Form 4"             "${HEAP[@]}" -- scripts/backfill-form4.ts --years 5

# 6. Vault window (its own root; nothing opens vault results)
run "vault: charts (old universe + SPY)" -- scripts/backfill-snapshot.ts --from $FROM --to $TO
run "vault: ETFs"                -- scripts/simulate-stp.ts --dataset backfill --from $FROM --to $TO
run "vault: research universe"   -- scripts/research-universe.ts --from $FROM --to $TO
run "vault: earnings"            -- scripts/backfill-earnings.ts --from $FROM --to $TO
run "vault: FINRA"               -- scripts/backfill-finra.ts --from $FROM --to $TO
run "vault: House PTRs"          -- scripts/backfill-house-ptr.ts --from $FROM --to $TO
run "vault: Form 4"              "${HEAP[@]}" -- scripts/backfill-form4.ts --from $FROM --to $TO

# 7. Runtime and peak memory on the new universe (no report, no log rows)
run "5-year simulate-aligned --dry-run (runtime, peak memory)" "${HEAP[@]}" -- scripts/simulate-aligned.ts --years 5 --dry-run

echo "[next] $(date -Is) DONE. Send: this log, scripts/output/explore-e1-*.md, explore-e2-*.md, stop05-backfill-*.md, bls-release-dates.json."
echo "[next] Don't open anything under scripts/output/vault/."
