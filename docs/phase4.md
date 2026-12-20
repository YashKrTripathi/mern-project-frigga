# Phase 4 — The HTTP layer: one shape for success, one shape for failure

**Status:** complete. Layered `routes → middleware → controllers → services`, no business
logic in a route file.

## Routes

| Route | Limiter | Validates | Answers |
|---|---|---|---|
| `GET /api/health` | – | – | `{status, service, version, database, uptimeMs}` + `x-request-id` |
| `POST /api/repos/ingest` | 5 / hour | body `{url ≤300, replaceId?}` | `202 {repo, statusUrl}` |
| `GET /api/repos` | – | – | `{repos[]}` (newest 50, `id` never `_id`) |
| `GET /api/repos/:id` | – | params `id` = 24-hex ObjectId | `{repo, audit:{queries,lastQuery}}` |
| `DELETE /api/repos/:id` | – | params | `{deleted, chunksRemoved, auditQueriesRemoved}` |
| `POST /api/chat` | 30 / minute | body `{repoId, question 3…1000}` | `{answer, sources[], toolsUsed[], meta}` |

`meta` carries `model`, `outcome`, `iterations`, `tokenCount`, `responseTimeMs`,
`aiGenerated: true` and the human label the UI prints — the server decides that an answer is
AI-generated, the client is not allowed to decide (R6, R9).

## Middleware, in the order it runs

```
helmet()                       CSP, nosniff, no x-powered-by          R12
cors({origin: CLIENT_ORIGIN})  exact allowlist, no wildcard            R10
express.json({limit:'1mb'})    413 above the cap                       R12
express-mongo-sanitize()       $ / . keys become ordinary keys         R12
requestId()                    x-request-id on every response + log    R10
accessLog()                    method, path, status, ms — never a body R11
route limiter                  before validation                       R5
validate({body,params,query})  Zod, unknown keys stripped              R12
controller                     only ever sees typed, parsed input
notFoundHandler                generic 404
errorHandler                   last: the only place an error becomes a response
```

## Decisions and why

| Decision | Reason |
|---|---|
| The **limiter runs before validation** | Otherwise a spammer can hammer invalid bodies and spend no budget. A wrong body costs a request; that is the honest price. |
| Limiter answers `429 {error, code:'RATE_LIMITED', retryAfterSeconds}` with `draft-7` standard headers | A client can back off from headers alone. Legacy `X-RateLimit-*` is off to avoid two competing conventions. |
| Limits come from env (`30/60s` chat, `5/1h` ingest) with those numbers as the defaults | R5 sets the floor; a demo or a load test can raise it without a code change. |
| `validate()` stores body/params/query **separately** and `readValidated(req, part)` names the part | Merging the three invites a collision (`?id=` beating `body.id`); reading the whole map by mistake returns `undefined`, which Mongoose answers instead of crashing. That collision of intent caused a real bug — see `phase5.md`. |
| `readValidated` throws `500 NOT_VALIDATED` if a part was never validated | A route that forgot `validate()` fails loudly at the first read instead of querying with `undefined`. |
| `objectIdSchema` = 24-hex string | An operator object (`{"$ne":null}`) never reaches Mongoose, and a malformed id is a 400 rather than a driver cast error (R12). |
| Unknown body keys are **stripped**, not rejected | Mass assignment is impossible either way, and a client sending an extra field is a typo, not a threat. |
| One error shape: `{error, code, details?}`; `code` is a stable string | The client switches on `code` (`INVALID_REQUEST`, `INVALID_JSON`, `PAYLOAD_TOO_LARGE`, `REPO_NOT_FOUND`, `REPO_NOT_READY`, `UNSAFE_INPUT`, `RATE_LIMITED`, `INTERNAL_ERROR`) and never parses English. |
| In **production** even `HttpError` messages are replaced by a fixed sentence | Our own messages can still describe internals ("status: indexing" is fine, a driver message is not). The code stays, the prose goes. |
| 413 and 400 are **different** answers | Collapsing "body too big" into "invalid JSON" tells the client to retry the same oversized payload forever. |
| 404 for unknown routes is generic | Route existence is not information to give out. |
| Chat answers `404 REPO_NOT_FOUND` / `400 REPO_NOT_READY` before any model call | An unindexed repository must not spend an embedding call, and the model must never be asked about a repository we do not have. |
| A failed query is still audited (`outcome:'error'`, `tokenCount:0`, `toolsUsed:[]`) and then rethrown | R7: a failure is exactly the event an audit log exists for. |
| Ingestion returns `202` + `statusUrl`, never a held-open request | Minutes of work in one HTTP request means proxy timeouts and no progress bar. |
| `runInBackground(task, onFailure)` instead of `void pipeline()` | Fire-and-forget without a failure hook swallows real errors; here they are logged with the repo id and written to `Repo.lastError`. |
| `x-request-id` generated server-side, echoed on the response and attached to every log line | One id ties a user's screenshot to a log line — the cheapest possible debugging win, and it never contains user data. |
| Access log records method/path/status/duration, **never** the body | Questions are user content (R11). The body belongs in the AuditLog, truncated to 200 chars, not in a log file that gets shipped somewhere. |
| `trust proxy` off — now `env.TRUST_PROXY_HOPS`, a hop count defaulting to `0` | A client must not forge `X-Forwarded-For` to escape its rate-limit bucket; `0` is Express for "believe the socket address only", and the knob exists because behind one nginx every user would otherwise share a single bucket (`02-ERRORS-AND-FIXES.md` §16e). Never `true`. |

## Security rules satisfied in this phase

- **R5** — both limiters, `OPENAI_API_KEY` unreachable from any response.
- **R6** — `sources[]` + `toolsUsed[]` + `meta.aiGenerated` come from the server.
- **R7** — `auditor.ts` writes the row after every chat, success or failure.
- **R10** — CORS allowlist, generic errors, no stack traces, no `x-powered-by`.
- **R12** — Zod on every body and param, sanitiser, 1 MB cap, helmet.

## Errors found while building this phase (all fixed)

1. **[MED] a 413 was reported as `400 INVALID_JSON`** — the error handler treated any
   body-parser status 400-or-not as a JSON syntax problem. Split into
   `isPayloadTooLarge` (checks `type === 'entity.too.large'` **or** status 413) and
   `isBodyParseError`. Both are now contract tests.

## How it was verified

`npx vitest run tests/api.test.ts tests/rateLimit.test.ts` → 35 passed against a real
`createApp()` with real middleware (see `phase5.md` for why only the model call and the
audit write are replaced).

## Next

Phase 5 (`phase5.md`): the test strategy that found the bugs the mocks were happy with.
