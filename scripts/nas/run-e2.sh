#!/usr/bin/env bash
echo "[nas] run-e2.sh is superseded: it built the wrong image (docker compose build skips the harvest profile). Use scripts/nas/run-next.sh."; exit 1
# Unattended NAS run: BLS release dates for the vault-years macro calendar (23b), then exploration E2
# (23d, #132) on the 5-year backfill.
# Safe to start while scripts/nas/run-2026-12-01.sh is still running: it waits for that run to finish,
# then rebuilds (the image then has 23d) and runs E2. From the repo root on the NAS:
#
#   git pull && nohup bash scripts/nas/run-e2.sh > scripts/output/run-e2.log 2>&1 &
#
# If an older copy of this script is already running (waiting), stop it BEFORE git pull (bash reads a
# script as it runs, so pulling a new version under it breaks it), then start this one:
#
#   pkill -f run-e2.sh; git pull && nohup bash scripts/nas/run-e2.sh > scripts/output/run-e2.log 2>&1 &
#
# BLS step: 3 requests to www.bls.gov with SEC_USER_AGENT from .env (BLS asks for a contact in the
# User-Agent); writes scripts/output/bls-release-dates.json. Send that file; nothing is changed in the repo.
# E2 appends its 6 experiment rows to scripts/backtesting-experiments.md before simulating. Keep them.
set -u
cd "$(dirname "$0")/../.."
OUT="$PWD/scripts/output"

[ -e src/lib/eval/explore-e2.ts ] || { echo "[e2] 23d isn't on this checkout (git pull). Stopping."; exit 1; }
[ -e scripts/capture-bls-dates.ts ] || { echo "[e2] the BLS capture isn't on this checkout (git pull). Stopping."; exit 1; }

while pgrep -f "run-2026-12-01.sh" > /dev/null; do
  echo "[e2] $(date -Is) waiting for run-2026-12-01.sh to finish"
  sleep 600
done

COMMIT=$(git rev-parse --short HEAD)
echo "[e2] $(date -Is) commit $COMMIT, docker compose build"
docker compose build || { echo "[e2] build failed. Stopping."; exit 1; }

echo "[e2] $(date -Is) START BLS release dates 2016-11..2021-10"
if docker compose --profile harvest run --rm -v "$OUT:/app/scripts/output" -e GIT_COMMIT="$COMMIT" \
     harvester npx tsx scripts/capture-bls-dates.ts --from 2016-11-01 --to 2021-10-31; then
  echo "[e2] $(date -Is) OK    BLS. Send: scripts/output/bls-release-dates.json"
else
  echo "[e2] $(date -Is) FAIL  BLS (exit $?), continuing with E2"
fi

echo "[e2] $(date -Is) START E2 exploration (5-year)"
if docker compose --profile harvest run --rm -v "$OUT:/app/scripts/output" \
     -v "$PWD/scripts/backtesting-experiments.md:/app/scripts/backtesting-experiments.md" \
     -e NODE_OPTIONS=--max-old-space-size=6144 -e GIT_COMMIT="$COMMIT" \
     harvester npx tsx scripts/simulate-aligned.ts --years 5 --explore e2; then
  echo "[e2] $(date -Is) OK. Send: scripts/output/explore-e2-*.md"
else
  echo "[e2] $(date -Is) FAIL (exit $?)"
fi
