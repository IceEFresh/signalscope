#!/usr/bin/env bash
echo "[nas] run-23e.sh is superseded: it built the wrong image (docker compose build skips the harvest profile). Use scripts/nas/run-next.sh."; exit 1
# Unattended NAS run for 23e (research universe and base screen). Waits for run-e2.sh, then:
#   1. builds the 5-year research universe (Nasdaq Trader directory stocks passing price ≥ $5,
#      average volume ≥ 1M, ATR14 ≥ $1.50 on ≥ 1 session) and adds their charts to the bar cache;
#   2. backfills earnings, FINRA, House PTRs and Form 4 for the added symbols (cached files are kept);
#   3. the same for the vault window (2016-12-01 to 2021-11-30, its own root). Nothing opens vault results;
#   4. a 5-year simulate-aligned --dry-run on the new universe, for the runtime and peak memory line
#      (no report, no experiment-log rows).
# From the repo root on the NAS:
#
#   git pull && nohup bash scripts/nas/run-23e.sh > scripts/output/run-23e.log 2>&1 &
#
# If this script is already running (waiting), stop it BEFORE git pull (bash reads a script as it runs):
#   pkill -f run-23e.sh; git pull && nohup bash scripts/nas/run-23e.sh > scripts/output/run-23e.log 2>&1 &
# Send: this log (symbol counts before and after, runtime and peak memory) and the 23f report.
# Form 4 is the slow step and resumes.
set -u
cd "$(dirname "$0")/../.."
OUT="$PWD/scripts/output"
FROM=2016-12-01
TO=2021-11-30

[ -e scripts/research-universe.ts ] || { echo "[23e] 23e isn't on this checkout (git pull). Stopping."; exit 1; }

while pgrep -f "run-e2.sh|run-2026-12-01.sh" > /dev/null; do
  echo "[23e] $(date -Is) waiting for the earlier NAS runs to finish"
  sleep 600
done

COMMIT=$(git rev-parse --short HEAD)
echo "[23e] $(date -Is) commit $COMMIT, docker compose build"
docker compose build || { echo "[23e] build failed. Stopping."; exit 1; }

run() {  # run <label> <extra docker args...> -- <script and args...>
  local label=$1; shift
  local dargs=()
  while [ "$1" != "--" ]; do dargs+=("$1"); shift; done; shift
  echo "[23e] $(date -Is) START $label"
  if docker compose --profile harvest run --rm -v "$OUT:/app/scripts/output" "${dargs[@]}" \
       -e GIT_COMMIT="$COMMIT" harvester npx tsx "$@"; then
    echo "[23e] $(date -Is) OK    $label"
  else
    echo "[23e] $(date -Is) FAIL  $label (exit $?), continuing"
  fi
}
HEAP=(-e NODE_OPTIONS=--max-old-space-size=6144)

# 1–2. 5-year window
run "5-year: research universe"  -- scripts/research-universe.ts --years 5
run "5-year: earnings"           -- scripts/backfill-earnings.ts --years 5
run "5-year: FINRA"              -- scripts/backfill-finra.ts --years 5
run "5-year: House PTRs"         -- scripts/backfill-house-ptr.ts --years 5
run "5-year: Form 4"             "${HEAP[@]}" -- scripts/backfill-form4.ts --years 5

# 3. Vault window (its own root; results stay closed)
run "vault: research universe"   -- scripts/research-universe.ts --from $FROM --to $TO
run "vault: earnings"            -- scripts/backfill-earnings.ts --from $FROM --to $TO
run "vault: FINRA"               -- scripts/backfill-finra.ts --from $FROM --to $TO
run "vault: House PTRs"          -- scripts/backfill-house-ptr.ts --from $FROM --to $TO
run "vault: Form 4"              "${HEAP[@]}" -- scripts/backfill-form4.ts --from $FROM --to $TO

# 4. Runtime and peak memory of a 5-year run on the new universe (no report, no log rows)
run "5-year simulate-aligned --dry-run (runtime, peak memory)" "${HEAP[@]}" -- scripts/simulate-aligned.ts --years 5 --dry-run

# 5. 23f: illiquid vs universe report (live DB read-only, Yahoo charts; log only)
run "23f illiquid vs universe report" -- scripts/illiquid-report.ts --refresh

echo "[23e] $(date -Is) DONE. Send this log and scripts/output/illiquid-vs-universe-*.md."
