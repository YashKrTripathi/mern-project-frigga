# Phase 1 — Foundation: monorepo, configuration, data model

**Status:** complete. Typecheck clean (`tsc --noEmit`, `strict`, no `any`).

## What was built

The skeleton every later phase stands on: one npm workspace with a strict-TypeScript
Express server, validated configuration, a logger that cannot leak secrets, and the three
Mongoose collections the whole product needs.

```
reposense/
├── package.json            workspaces: server, client · concurrently scripts
├── tsconfig.json           strict base shared by both workspaces
├── server/
│   ├── src/config/env.ts      zod-validated environment, fail-fast
│   ├── src/config/db.ts       single Mongoose connection
│   ├── src/models/Repo.ts     ingestion state machine
│   ├── src/models/CodeChunk.ts  vectors + provenance (filePath/startLine/endLine)
│   ├── src/models/AuditLog.ts   R7 audit rows
│   ├── src/utils/httpError.ts   typed client-safe errors
│   ├── src/utils/logger.ts      pino, redaction list, silent under test
│   ├── src/app.ts             middleware order, routes, error handler
│   └── src/index.ts           connect → listen → graceful shutdown
└── client/package.json       (built in Phase 6)
```

## Decisions and why

| Decision | Reason |
|---|---|
| npm **workspaces**, not a framework | One lockfile, one `npm install`, no toolchain to explain in a viva. MERN stays visible. |
| `exact: true` + pinned versions everywhere | A dependency that changes silently is a supply-chain risk (R8). Versions are in the lockfile and the README. |
| `env.ts` validates with Zod at **import time** and calls `process.exit(1)` | A server that boots with a missing `OPENAI_API_KEY` answers requests with 500s for an hour before anyone notices. Fail in the first second instead. |
| `OPENAI_API_KEY` never leaves the server, never logged | R3/R5. The logger redacts `openAi.apiKey`, `authorization`, `password`, `token`, `apiKey` at the transport level, so a mistake in a log call cannot leak it. |
| `NODE_ENV=test` ⇒ logger `enabled: false, level: 'silent'` | Test output must show failures, not pino JSON. (This also hid a 500 cause during Phase 5 — recorded in `02-ERRORS-AND-FIXES.md`.) |
| Mongo **one** connection, `serverSelectionTimeoutMS: 5000` | Health check must fail fast rather than hang for the 30 s default. |
| `Repo.status` = `pending → indexing → ready | failed` | Ingestion takes minutes, so the API returns 202 and the client polls. The state machine lives in the model, not in a controller. |
| `CodeChunk.vector` is `select: false` | R4: a plain `find()` can never return an embedding by accident. Retrieval only asks for it inside `$vectorSearch`. |
| `Repo.lastError` is `select: false` | Internal failure text (driver messages, paths) must not ride along on a status response (R10). |
| `httpError.ts` `HttpError{statusCode, code, details?}` | The error handler can tell "the client was wrong, and here is what to fix" from "we broke", without ever shipping a stack trace. |
| No `console.log` anywhere | `utils/logger.ts` is the only output path, so redaction is impossible to bypass. |

## Data model (the parts that matter)

**Repo** — `name` (`owner/repo`), `url` (validated before it is stored), `status`,
`fileCount`, `chunkCount`, `lastError (select:false)`, timestamps.
Index on `url` so a duplicate ingestion is one query.

**CodeChunk** — `repoId`, `filePath`, `startLine`, `endLine`, `content` (already
redacted), `language`, `vector` `[1536]` (`select:false`).
Compound index on `(repoId, filePath)` for `list_files` and `read_file`.
The Atlas `$vectorSearch` index (`vector_index`, 1536 dims, `cosine`, `repoId`
pre-filtered) is a separate JSON definition — see `atlas-vector-search-index.json`.

**AuditLog** — `repoId`, `repoName`, `question` (truncated to 200 chars), `toolsUsed[]`
(allowlist `AGENT_TOOLS`), `iterations`, `tokenCount`, `responseTimeMs`, `outcome`.
No user identity: R11 says no personal data is collected, so there is nothing to leak.

## Security rules satisfied in this phase

- **R8** — dependency list is minimal and pinned; `npm audit` is a documented step.
- **R5** — `OPENAI_API_KEY` exists only in `env.ts`'s typed output, redacted in logs.
- **R7** — the audit collection exists before the first query can run, so nothing can be
  answered without a place to record it.
- **R11** — no user, session or cookie field exists in any schema.
- **R4** — embedding fields are excluded from reads by default.

## How it was verified

- `npm run typecheck` — clean, `strict` with no `any` (`unknown` + narrowing in the error handler and vendor typings).
- `npm run dev:server` — starts, logs a redacted startup line, and exits with code 1 naming the missing variable when `MONGODB_URI` is absent.
- `GET /api/health` answers `{status:'ok', service:'reposense-server', database:'disconnected'}` with an `x-request-id` header — proven in `server/tests/api.test.ts`.

## Next

Phase 2 (`phase2.md`): Pipeline 1 — download a repository safely and turn it into vectors.
