# Answering the shadow-scoring queue in a Claude session (23s)

Log only. This proves whether Claude's scoring adds anything before paying for the API (Chris, 2026-12-06).
It reuses PR 1d's shadow path: the same `SCORING_SYSTEM_PROMPT`, the same 15-symbol batch payload and the
same `SCORES_SCHEMA`.

## 1. Record (NAS)

Set `SHADOW_SCORING=queue` in `.env`. The scoring runs in the **web** container (the harvester POSTs to
`/api/harvest/ingest`), so the queue is bind-mounted there (`docker-compose.yml`, `web` volumes) and `web` is
the service to rebuild:

```sh
mkdir -p scripts/output/ai-queue
sudo chown 1001:1001 scripts/output/ai-queue   # web runs as nextjs (uid 1001); a root-owned dir only warns
docker compose up -d --build web
```

Each harvest writes one file per 15-symbol batch to
`scripts/output/ai-queue/<scan ET date>/<scanId>-<batch>.json`:

| key | |
|---|---|
| `id` | first 16 hex characters of sha256(system prompt + user message) |
| `scanId`, `batch`, `callPoint` (`scoring_shadow`), `createdAt`, `symbols` | |
| `systemPrompt`, `userMessage`, `schema` | the exact request the API shadow would send |

Queue mode wins over `ANTHROPIC_API_KEY`: nothing is sent to the API and no `shadow_ai_*` keys are written.
A write failure only warns; the harvest and the production score are unaffected. Unset (or `off`), the
behaviour is as before.

Send the queue in the usual `.tgz` (it lives under `scripts/output`) and attach it in the Trading Project chat.

## 2. Answer (a Claude session: the Project chat or a scheduled task)

For every request file:

1. **Only scans dated after your knowledge cutoff.** The date folder is the scan's ET date. An older scan's
   outcome may be in your training data, so skip it and say which folders you skipped.
2. **Answer each request on its own.** Follow its `systemPrompt` exactly, use only its `userMessage`, no web
   search, no tools that fetch data, and no knowledge of prices after the scan date. Don't let one request's
   answer inform another.
3. **Return JSON that matches `schema`**: `{ "scores": [{ "symbol", "score" (0–100), "sentiment"
   ("bullish" | "bearish" | "neutral"), "reasoning" }] }`, only symbols in the request, each once, no other keys.
4. **Write `ai-answers/<id>.json`**:

   ```json
   { "id": "<the request id>", "model": "<your model id, e.g. claude-opus-5-5>", "answeredAt": "<ISO time>", "json": { "scores": [...] } }
   ```

   Never edit the request files.
5. **Validate** before sending:

   ```sh
   npx tsx scripts/ai-session/validate.ts ai-answers <unpacked queue dir>
   ```

   It checks every answer against `SCORES_SCHEMA`, that every symbol is in its request (and not repeated) and
   that every score is in 0–100, and reports the missing, the invalid and the extra. Exit 1 means at least one
   answer is invalid: fix it and run it again.
6. Send back `ai-answers.tgz` (`tar czf ai-answers.tgz ai-answers`).

## 3. Import (NAS)

Unpack `ai-answers.tgz` into `scripts/output/`, then:

```sh
docker compose --profile harvest run --rm -v "$PWD/scripts/output:/app/scripts/output" \
  harvester npx tsx scripts/import-ai-answers.ts \
  --answers scripts/output/ai-answers --queue scripts/output/ai-queue
```

`--dry-run` prints the counts without writing. The import validates first and imports only valid answers. It
maps each score through `mapScores` (the social-only cap, from the request's own `sources`), as the API shadow
does, and writes `session_ai_score`, `session_ai_raw_score`, `session_ai_sentiment`, `session_ai_model` and
`session_ai_answered_at` into `ValidatedTicker.features` only where `session_ai_score` is absent. A re-run
changes nothing. It never touches `aiScore`, stage, labels or `shadow_ai_*`. It prints: written, matched,
already present, invalid, unknown id, symbol not in the scan, not scored by the answer, and requests with no
answer.

Not in this item: comparing `session_ai_score` with `aiScore` / `shadow_ai_score` on outcomes (it joins the
Phase 3 shadow comparison once there are forward days), and the PnD and report call points.
