#!/usr/bin/env bash
echo "[nas] run-2026-12-01.sh is superseded: it built the wrong image (docker compose build skips the harvest profile). Use scripts/nas/run-next.sh."; exit 1
# Unattended NAS run, 2026-12-01. Run from the repo root on the NAS, after #128, #129 and #130 are merged:
#
#   git pull && nohup bash scripts/nas/run-2026-12-01.sh > scripts/output/run-2026-12-01.log 2>&1 &
#
# Check on it:   tail -f scripts/output/run-2026-12-01.log
# Stop it:       pkill -f run-2026-12-01.sh; docker ps -q --filter name=harvester-run | xargs -r docker stop
#
# Steps, each logged with start/end times; a failed step is logged and the run carries on:
#   1. E1 exploration on the 5-year backfill (23c). Appends its 6 rows to scripts/backtesting-experiments.md
#      before simulating. KEEP those rows (they record the tries); don't git checkout the file.
#   2. The one descriptive F2 run on the 5-year backfill (22z, --stop05-backfill).
#   3. Vault backfill 2016-12-01 to 2021-11-30 (23b): charts, ETFs, earnings, FINRA, House PTRs, Form 4 last
#      (the slowest; it resumes if interrupted). Nothing here opens vault results: simulate-aligned refuses vault windows.
set -u
cd "$(dirname "$0")/../.."

FROM=2016-12-01
TO=2021-11-30
OUT="$PWD/scripts/output"
mkdir -p "$OUT"

need() { [ -e "$1" ] || { echo "[run] missing $1: is main pulled with #128, #129 and #130 merged? Stopping."; exit 1; }; }
need src/lib/eval/explore-e1.ts
need src/lib/eval/forward-sim.ts
grep -q "vaultWindowArg" src/lib/harvester/universe/backfill.ts || { echo "[run] 23b (#129) isn't on this checkout. Stopping."; exit 1; }

COMMIT=$(git rev-parse --short HEAD)
echo "[run] $(date -Is) commit $COMMIT"

echo "[run] $(date -Is) docker compose build"
docker compose build || { echo "[run] build failed. Stopping."; exit 1; }

run() {  # run <label> <extra docker args...> -- <script and args...>
  local label=$1; shift
  local dargs=()
  while [ "$1" != "--" ]; do dargs+=("$1"); shift; done; shift
  echo "[run] $(date -Is) START $label"
  if docker compose --profile harvest run --rm -v "$OUT:/app/scripts/output" "${dargs[@]}" \
       -e GIT_COMMIT="$COMMIT" harvester npx tsx "$@"; then
    echo "[run] $(date -Is) OK    $label"
  else
    echo "[run] $(date -Is) FAIL  $label (exit $?), continuing"
  fi
}

HEAP=(-e NODE_OPTIONS=--max-old-space-size=6144)
LOGMOUNT=(-v "$PWD/scripts/backtesting-experiments.md:/app/scripts/backtesting-experiments.md")

# 1. E1 (23c)
run "E1 exploration (5-year)" "${HEAP[@]}" "${LOGMOUNT[@]}" -- scripts/simulate-aligned.ts --years 5 --explore e1

# 2. F2 descriptive on the backfill (22z)
run "F2 stop05 descriptive (5-year)" "${HEAP[@]}" -- scripts/simulate-aligned.ts --stop05-backfill --years 5

# 3. Vault backfill (23b)
run "vault: charts"        -- scripts/backfill-snapshot.ts --from $FROM --to $TO
run "vault: ETFs incl RSP" -- scripts/simulate-stp.ts --dataset backfill --from $FROM --to $TO
run "vault: earnings"      -- scripts/backfill-earnings.ts --from $FROM --to $TO
run "vault: FINRA"         -- scripts/backfill-finra.ts --from $FROM --to $TO
run "vault: House PTRs"    -- scripts/backfill-house-ptr.ts --from $FROM --to $TO
run "vault: Form 4"        "${HEAP[@]}" -- scripts/backfill-form4.ts --from $FROM --to $TO

echo "[run] $(date -Is) DONE. Send: scripts/output/explore-e1-*.md, scripts/output/stop05-backfill-*.md, this log."
echo "[run] Don't open anything under scripts/output/vault/."
