#!/usr/bin/env bash
# 23v: a vault run (PHASE3-PREREG "Research protocol"; docs/WORKFLOW.md 23v, 23ac). The candidates file is
# the first argument, default scripts/vault/candidates-2026-12-14.json (E3-5, already run). Each candidate gets ONE vault run and is never retried, so:
#   - the data steps run first and are additive and resumable (each skips what's already cached);
#   - the vault run only starts when every data step succeeded;
#   - simulate-aligned --vault itself refuses a candidate that already has a vault row in
#     scripts/backtesting-experiments.md or a line in scripts/output/vault/ledger.jsonl (23x), and stops before writing that row if the coverage preflight
#     (counts only, no results) is below 95% of the 5-year run's. Re-running this script after a preflight
#     stop is safe; re-running it after the run is refused by the experiment log and the ledger.
# Nothing else opens vault data. Don't look under scripts/output/vault/.
#
# From the repo root on the NAS, with run-next.sh and run-after.sh finished:
#
#   git pull && nohup bash scripts/nas/run-vault.sh > scripts/output/run-vault.log 2>&1 &
#
# 23ac, E15-B (on or after 2027-01-02):
#
#   git pull && nohup bash scripts/nas/run-vault.sh scripts/vault/candidates-2027-01-02.json > scripts/output/run-vault.log 2>&1 &
#
# Send: this log, scripts/output/vault-<date>-<ids>.md and scripts/backtesting-experiments.md (its new vault row).
set -u
cd "$(dirname "$0")/../.."
OUT="$PWD/scripts/output"
FROM=2016-12-01
TO=2021-11-30
CANDIDATES=${1:-scripts/vault/candidates-2026-12-14.json}
# 23s: web bind-mounts scripts/output/ai-queue, and Synology's Docker won't create a missing bind source
mkdir -p "$OUT/ai-queue" && { chown 1001:1001 "$OUT/ai-queue" 2>/dev/null || true; }

for f in scripts/vault-run.ts src/lib/eval/vault.ts src/lib/eval/vault-run.ts src/lib/eval/e3-symbol.ts src/lib/eval/explore-e15.ts "$CANDIDATES"; do
  [ -e "$f" ] || { echo "[vault] $f missing: not on this checkout (git pull), or a wrong candidates path. Stopping."; exit 1; }
done
grep -q vaultWindowArg scripts/backfill-research-profiles.ts || { echo "[vault] backfill-research-profiles has no vault mode (git pull). Stopping."; exit 1; }
if pgrep -f "run-next.sh|run-after.sh" > /dev/null; then
  echo "[vault] run-next.sh or run-after.sh is still running: wait for it. Stopping."; exit 1
fi
[ -e "$OUT/vault/backfill-bars/SPY.json" ] || { echo "[vault] no vault chart cache: run-next.sh step 6 hasn't run. Stopping."; exit 1; }

# 23x: the append-only vault and bar ledger, outside git, so resetting scripts/backtesting-experiments.md can't
# reopen a run. E3-5 ran before the ledger existed: add its line if it's missing. Never edit or delete this file.
LEDGER="$OUT/vault/ledger.jsonl"
if ! grep -qF '"kind":"vault","id":"E3-5"' "$LEDGER" 2>/dev/null; then
  [ -s "$LEDGER" ] && [ -n "$(tail -c1 "$LEDGER")" ] && echo >> "$LEDGER"
  echo '{"kind":"vault","id":"E3-5","date":"2026-12-14","commit":"6c2777f"}' >> "$LEDGER"
  echo "[vault] ledger: added E3-5 (run 2026-12-14 at 6c2777f)"
fi

COMMIT=$(git rev-parse --short HEAD)
echo "[vault] $(date -Is) commit $COMMIT, docker compose --profile harvest build"
docker ps -aq --filter "name=_signalscope-migrate-1" | xargs -r docker rm -f > /dev/null
docker compose --profile harvest build || { echo "[vault] build failed. Stopping."; exit 1; }
docker compose --profile harvest run --rm --no-deps harvester sh -c "test -e scripts/vault-run.ts && test -e $CANDIDATES && grep -q vaultWindowArg scripts/backfill-research-profiles.ts" \
  || { echo "[vault] the harvester image doesn't have this checkout's code. Stopping."; exit 1; }

FAILED=0
run() {  # run <label> <extra docker args...> -- <script and args...>
  local label=$1; shift
  local dargs=()
  while [ "$1" != "--" ]; do dargs+=("$1"); shift; done; shift
  echo "[vault] $(date -Is) START $label"
  docker compose --profile harvest run --rm -v "$OUT:/app/scripts/output" ${dargs[@]+"${dargs[@]}"} \
    -e GIT_COMMIT="$COMMIT" harvester npx tsx "$@"
  local rc=$?
  if [ "$rc" -eq 0 ]; then echo "[vault] $(date -Is) OK    $label"; else echo "[vault] $(date -Is) FAIL  $label (exit $rc)"; FAILED=1; fi
}
HEAP=(-e NODE_OPTIONS=--max-old-space-size=6144)
LOG=(-v "$PWD/scripts/backtesting-experiments.md:/app/scripts/backtesting-experiments.md")

# Data steps, vault root only (scripts/output/vault), additive: cached files are kept and only missing ones fetched.
# The research universe adds the 23e directory symbols to vault/backfill-bars; earnings then covers them (F1
# excludes earnings ≤ 5); the ETF step fetches any vault ETF not cached yet (the 11 sector ETFs for sec_rank_*,
# QQQ / DIA / IWM, the industry ETFs); the profiles step adds the vault-only symbols' Yahoo sector / industry to
# scripts/output/backfill-profiles.json, the cache the 5-year run's layers read.
# 23ac: 400 warm-up days, so SPY and the sector ETFs reach 2015-11 (the E15b regime); a shorter cached chart is refetched
run "vault: ETFs"                -- scripts/simulate-stp.ts --dataset backfill --from $FROM --to $TO --warmup-days 400
run "vault: research universe"   -- scripts/research-universe.ts --from $FROM --to $TO
run "vault: earnings"            -- scripts/backfill-earnings.ts --from $FROM --to $TO
run "vault: profiles (23o cache)" -- scripts/backfill-research-profiles.ts --from $FROM --to $TO

if [ "$FAILED" -ne 0 ]; then
  echo "[vault] $(date -Is) a data step failed: the vault run did NOT start (it is one run per candidate). Fix it and re-run this script."
  exit 1
fi

# The single vault run of $CANDIDATES. Preflight first (counts only); then the row, the simulation, the report.
run "VAULT RUN $CANDIDATES"      "${HEAP[@]}" "${LOG[@]}" -- scripts/simulate-aligned.ts --vault --candidates "$CANDIDATES"

echo "[vault] $(date -Is) DONE. Send: this log, scripts/output/vault-<date>-<ids>.md and scripts/backtesting-experiments.md."
