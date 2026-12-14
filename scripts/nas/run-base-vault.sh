#!/usr/bin/env bash
# 23x: the BUTN-long base (E3-0, population e3:base) goes to the vault only if it passes the promotion bar on
# the 5-year backfill. Steps: --bar e3:base (logs its row, writes scripts/output/bar-e3-base-<date>.md), then
# the gate reads that report's BAR_VERDICT line. FAIL: "bar failed: no vault run", exit 0, no vault step.
# PASS: the vault data steps (additive; cached files are skipped) and the one vault run, with the same guard
# and preflight as run-vault.sh. Every bar and vault run is also recorded in scripts/output/vault/ledger.jsonl,
# outside git; a re-run of this script gates on the logged bar report instead of running the bar again. Nothing else opens vault data. Don't look under scripts/output/vault/.
#
# From the repo root on the NAS, with no other batch running:
#
#   git pull && nohup bash scripts/nas/run-base-vault.sh > scripts/output/run-base-vault.log 2>&1 &
#
# Send: this log, scripts/output/bar-e3-base-*.md, scripts/output/vault-<date>-<ids>.md (if it ran),
# scripts/output/vault/ledger.jsonl and scripts/backtesting-experiments.md.
set -u
cd "$(dirname "$0")/../.."
OUT="$PWD/scripts/output"
FROM=2016-12-01
TO=2021-11-30
CANDIDATES=scripts/vault/candidates-2026-12-14b.json
# 23s: web bind-mounts scripts/output/ai-queue, and Synology's Docker won't create a missing bind source
mkdir -p "$OUT/ai-queue" && { chown 1001:1001 "$OUT/ai-queue" 2>/dev/null || true; }

for f in scripts/bar-run.ts scripts/bar-gate.ts src/lib/eval/bar.ts scripts/vault-run.ts src/lib/eval/vault.ts src/lib/eval/vault-run.ts src/lib/eval/e3-symbol.ts "$CANDIDATES"; do
  [ -e "$f" ] || { echo "[vault] $f missing: 23x isn't on this checkout (git pull). Stopping."; exit 1; }
done
grep -q vaultWindowArg scripts/backfill-research-profiles.ts || { echo "[vault] backfill-research-profiles has no vault mode (git pull). Stopping."; exit 1; }
if pgrep -f "run-next.sh|run-after.sh|run-vault.sh" > /dev/null; then
  echo "[vault] run-next.sh, run-after.sh or run-vault.sh is still running: wait for it. Stopping."; exit 1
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
docker compose --profile harvest run --rm --no-deps harvester sh -c "test -e scripts/vault-run.ts && test -e scripts/bar-gate.ts && test -e $CANDIDATES && grep -q vaultWindowArg scripts/backfill-research-profiles.ts" \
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

# The bar, on the 5-year backfill only, once: a population gets one bar run, never re-run on a later window
# (the ledger and the experiment log both refuse a second). On a re-run of this script, the gate reads the report
# the ledger names. Otherwise the bar runs and the gate reads the report it writes (newer than the marker).
BAR_LINE=$(grep -F '"kind":"bar","population":"e3:base"' "$LEDGER" 2>/dev/null | head -1)
if [ -n "$BAR_LINE" ]; then
  REPORT_REL=$(printf '%s\n' "$BAR_LINE" | sed -n 's/.*"report":"\([^"]*\)".*/\1/p')
  echo "[vault] the bar already ran ($BAR_LINE): no second bar run; gating on $REPORT_REL"
  REPORT="$PWD/$REPORT_REL"
  [ -n "$REPORT_REL" ] && [ -e "$REPORT" ] || { echo "[vault] the ledger's bar report is missing: no vault run. Stopping."; exit 1; }
else
  MARK=$(mktemp)
  run "BAR e3:base" "${HEAP[@]}" "${LOG[@]}" -- scripts/simulate-aligned.ts --bar e3:base
  [ "$FAILED" -eq 0 ] || { echo "[vault] $(date -Is) the bar run failed: no vault run. Send this log (once the bar is in the ledger, a re-run gates on its report and never runs it again)."; rm -f "$MARK"; exit 1; }
  REPORT=$(find "$OUT" -maxdepth 1 -name 'bar-e3-base-*.md' -newer "$MARK" | head -1)
  rm -f "$MARK"
  [ -n "$REPORT" ] || { echo "[vault] no new bar report: no vault run. Stopping."; exit 1; }
fi
docker compose --profile harvest run --rm --no-deps -v "$OUT:/app/scripts/output" harvester npx tsx scripts/bar-gate.ts "scripts/output/$(basename "$REPORT")"
case $? in
  0) echo "[vault] bar passed: $(basename "$REPORT")" ;;
  3) echo "bar failed: no vault run"; exit 0 ;;
  *) echo "[vault] the gate could not read the report: no vault run. Stopping."; exit 1 ;;
esac

# Data steps, vault root only (scripts/output/vault), additive: cached files are kept and only missing ones fetched.
# The research universe adds the 23e directory symbols to vault/backfill-bars; earnings then covers them (F1
# excludes earnings ≤ 5); the ETF step fetches any vault ETF not cached yet (the 11 sector ETFs for sec_rank_*,
# QQQ / DIA / IWM, the industry ETFs); the profiles step adds the vault-only symbols' Yahoo sector / industry to
# scripts/output/backfill-profiles.json, the cache the 5-year run's layers read.
run "vault: ETFs"                -- scripts/simulate-stp.ts --dataset backfill --from $FROM --to $TO
run "vault: research universe"   -- scripts/research-universe.ts --from $FROM --to $TO
run "vault: earnings"            -- scripts/backfill-earnings.ts --from $FROM --to $TO
run "vault: profiles (23o cache)" -- scripts/backfill-research-profiles.ts --from $FROM --to $TO

if [ "$FAILED" -ne 0 ]; then
  echo "[vault] $(date -Is) a data step failed: the vault run did NOT start (it is one run per candidate). Fix it and re-run this script."
  exit 1
fi

# The single vault run: E3-0. Preflight first (counts only); then the row, the simulation, the report.
run "VAULT RUN E3-0"             "${HEAP[@]}" "${LOG[@]}" -- scripts/simulate-aligned.ts --vault --candidates $CANDIDATES
[ "$FAILED" -eq 0 ] || exit 1

echo "[vault] $(date -Is) DONE. Send: this log, scripts/output/bar-e3-base-*.md, scripts/output/vault-<date>-<ids>.md, scripts/output/vault/ledger.jsonl and scripts/backtesting-experiments.md."
