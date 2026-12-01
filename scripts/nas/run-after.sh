#!/usr/bin/env bash
# NAS run after run-next.sh: rebuilds the harvester image (so it has the code merged since run-next
# started), then runs the 23f illiquid vs universe report (live DB read-only, Yahoo charts; log only).
# Safe to start while run-next.sh is running: it waits. From the repo root on the NAS:
#
#   git pull && nohup bash scripts/nas/run-after.sh > scripts/output/run-after.log 2>&1 &
#
# Send: this log and scripts/output/illiquid-vs-universe-*.md.
set -u
cd "$(dirname "$0")/../.."
OUT="$PWD/scripts/output"

[ -e scripts/illiquid-report.ts ] || { echo "[after] 23f isn't on this checkout (git pull). Stopping."; exit 1; }
while pgrep -f "run-next.sh" > /dev/null; do
  echo "[after] $(date -Is) waiting for run-next.sh to finish"
  sleep 600
done

COMMIT=$(git rev-parse --short HEAD)
echo "[after] $(date -Is) commit $COMMIT, docker compose --profile harvest build"
docker ps -aq --filter "name=_signalscope-migrate-1" | xargs -r docker rm -f > /dev/null
docker compose --profile harvest build || { echo "[after] build failed. Stopping."; exit 1; }
docker compose --profile harvest run --rm --no-deps harvester test -e scripts/illiquid-report.ts \
  || { echo "[after] the harvester image doesn't have this checkout's code. Stopping."; exit 1; }

echo "[after] $(date -Is) START 23f illiquid vs universe report"
docker compose --profile harvest run --rm -v "$OUT:/app/scripts/output" -e GIT_COMMIT="$COMMIT" \
  harvester npx tsx scripts/illiquid-report.ts --refresh
rc=$?
if [ "$rc" -eq 0 ]; then echo "[after] $(date -Is) OK"; else echo "[after] $(date -Is) FAIL (exit $rc)"; fi
echo "[after] $(date -Is) DONE. Send this log and scripts/output/illiquid-vs-universe-*.md."
