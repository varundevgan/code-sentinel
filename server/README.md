# Code Sentinel free AI server

This is a small Vercel function that lets Code Sentinel use AI features when the user has not saved their own API key. The Gemini key stays in the Vercel project. It is not in the extension and it is not in git.

The extension sends a task (`explain-function`, `explain-error`, `fix`, `tests`, `jsdoc`, or `ping`) plus the code for that task. This server writes the prompt. A request that looks like a general chat completion is rejected.

## Deploy

1. Create a Vercel project from this repository. Set the **Root Directory** to `server`. Framework preset: Other. Do not deploy the extension package as this project.
2. In the Vercel project, open **Storage** (or **Integrations**) and add **Upstash Redis** from the Marketplace. That integration writes `KV_REST_API_URL` and `KV_REST_API_TOKEN` (plus `KV_URL`, `REDIS_URL`, and `KV_REST_API_READ_ONLY_TOKEN`). The server reads `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` when those are set, and otherwise uses the `KV_REST_API_*` pair. You do not need to copy them to the Upstash names.
3. Add `GEMINI_API_KEY`. Create the key at https://aistudio.google.com/apikey. Do not put the key in a file that gets committed.
4. Optional: set the caps and the model. Defaults are in `.env.example`.
5. Deploy. The function is `POST /api/complete`. `GET /api/complete` returns `{ "ok": true }` and does not call Gemini.
6. In the extension, `codeSentinel.ai.freeServerUrl` defaults to `https://code-sentinel-api.vercel.app`. Change that setting if this project uses another host. The extension calls `{freeServerUrl}/api/complete`.

## Environment

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `GEMINI_API_KEY` | yes | | Gemini API key. Server only. |
| `GEMINI_MODEL` | no | `gemini-3.5-flash-lite` | Fast Gemini model. `gemini-2.5-flash-lite` is not available to new keys. |
| `GEMINI_BASE_URL` | no | `https://generativelanguage.googleapis.com/v1beta/openai` | OpenAI-compatible Gemini base. `/chat/completions` is appended. |
| `UPSTASH_REDIS_REST_URL` | one Redis URL | | Preferred Redis REST URL. |
| `KV_REST_API_URL` | one Redis URL | | Used when `UPSTASH_REDIS_REST_URL` is empty. This is the name the Vercel Marketplace integration sets. |
| `UPSTASH_REDIS_REST_TOKEN` | one Redis token | | Preferred Redis REST token. |
| `KV_REST_API_TOKEN` | one Redis token | | Used when `UPSTASH_REDIS_REST_TOKEN` is empty. This is the name the Vercel Marketplace integration sets. |
| `INSTALL_DAILY_LIMIT` | no | `20` | Requests per anonymous install per UTC day. |
| `GLOBAL_DAILY_LIMIT` | no | `1000` | Requests across every install per UTC day. |
| `IP_RATE_LIMIT` | no | `10` | Requests per IP per window. |
| `IP_RATE_WINDOW_SEC` | no | `60` | Length of the IP window. |
| `MAX_INPUT_CHARS` | no | `12000` | Max characters in the prompt this server builds. |
| `MAX_OUTPUT_TOKENS` | no | `1200` | Ceiling for `max_tokens`. Each task also has its own lower cap. |

A day rolls over at 00:00 UTC. Redis keys expire after that day, or after the IP window. The IP is stored only as a hash.

## Limits the client sees

`429` means a cap was hit. The body includes `scope` (`install`, `global`, or `ip`), `limit`, `remaining`, and `resetAt`. The same numbers are in `X-RateLimit-Limit`, `X-RateLimit-Remaining`, and `X-RateLimit-Reset`.

`413` means the code was too long. `400` means the task or the fields were not one of the extension's. `502` means Gemini failed. `503` means Redis or the Gemini key is missing. None of those responses include the Gemini key.
