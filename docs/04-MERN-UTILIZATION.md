> **Development snapshot.** This document predates GitHub sign-in and the latest deployment. See the [README](../README.md) for current behavior.

# 04 — MERN utilization: how far each letter is actually pushed

A vector-search RAG app can be written *around* MERN (Express as a thin shell, everything else in
a queue + Pinecone + Redis). This one is written *in* MERN: the database does the similarity
search, Node does the extraction and the agent loop, Express does the policy, React does the
rendering. This file lists which capabilities of each technology are used, and which were
deliberately left alone, so the trade-off is visible rather than implied.

---

## 1. MongoDB — used as a search engine, not just a store

| Capability | Used? | Where / why |
| --- | --- | --- |
| `$vectorSearch` aggregation stage (HNSW, cosine, `numCandidates`) | **yes** | `services/retriever.ts`. This is the reason the project can stay MERN: no side database, no sync job, no second source of truth |
| `filter: { repoId }` **pre**-filter on the vector stage | **yes** | Cross-repository isolation as a database guarantee, not an `if` in JS |
| Aggregation composition (`$set` + `$meta:'vectorSearchScore'`, `$match`, inclusion-only `$project`) | **yes** | Score threshold 0.35 and the R4 projection happen in the same pipeline that found the rows |
| `$group` for "which files exist" | **yes** | `retriever.listIndexedFiles` — `list_files` is answered from the chunks, so it can never name a file that was not indexed |
| Compound indexes tuned to the two access patterns | **yes** | `{repoId:1,filePath:1,startLine:1}` for `read_file`'s chunk fallback, `{url:1,status:1}` for ingest dedupe, `{timestamp:-1}` for the audit tail |
| Atlas Search index as a separate object | **yes, and it costs you** | `vector_index` (1536, cosine, `repoId` filter) is created in the Atlas UI, not by Mongoose, and needs 1–2 minutes to go `ACTIVE` → `docs/atlas-vector-search-index.json` + a README step |
| Schema-level field secrecy (`select: false`) | **yes** | `embedding`, `lastError`. A forgotten projection can no longer leak a vector |
| `bulkWrite` for the chunk insert | **yes** | One round-trip per batch instead of N inserts |
| `deleteMany` cascade on repo deletion | **yes** | chunks (and their vectors), the Repo row, its audit rows — deletion is real, which is what makes R11's "retention" honest |
| Connection resilience: `serverSelectionTimeoutMS: 8000`, `autoIndex: false`, 5 attempts with exponential backoff | **yes** | `config/db.ts` — a laptop waking from sleep is the everyday case |
| Transactions, change streams, sharding, text search, TTL collections | **no** | Ingestion is 5/hour and in-process, so there is nothing to coordinate; the client polls, so a change stream would buy a 3-second saving for a new dependency; TTL is not wanted — audit rows are kept until you delete a repo |
| `sanitizeFilter` / `sanitizeProjection` | **no, on purpose** | Sanitisation is done once, at the HTTP boundary, by `express-mongo-sanitize` + Zod. Two half-sanitisers are worse than one complete one (see `03-SECURITY.md` §4) |

## 2. Express — used as a policy layer

* **Middleware order is the security design**, not plumbing: `disable('x-powered-by')` →
  `trust proxy = env.TRUST_PROXY_HOPS` (`0`, i.e. believe the socket address only) → `helmet` →
  `cors(allowlist)` → `express.json({limit:'1mb'})` →
  `mongoSanitize` → `requestId` → `accessLog` → routers → `notFound` → `errorHandler`. Each
  position is argued in `00-ARCHITECTURE.md` §2.
* **One router per resource** (`/api/health` + `/api/readyz`, `/api/repos`, `/api/chat`), each of
  which is three lines: limiter, `validate()`, handler.
* **`validate()` as a route-level guard** rather than `if` checks inside handlers, plus
  `readValidated(req, part)` which *refuses* to hand back data for a part nobody validated
  (`500 NOT_VALIDATED`). Express's `req` is the only place untrusted data lives, so that is where
  the boundary is drawn.
* **One error handler, four arguments, last**, converting everything unknown to a generic
  `INTERNAL_ERROR` while keeping the stable code list (`00-ARCHITECTURE.md`) intact for the client.
* **`asyncHandler`** so an `async` service throwing reaches that handler instead of becoming an
  unhandled rejection.
* Not used: sessions, cookies, auth middleware, template engines, `express.static` in dev
  (Vite serves the client), WebSockets/socket.io (a repository is `pending` for tens of seconds —
  a 3 s poll is a simpler contract than a socket that must be reconnected and re-authorised).

## 3. React — a client that cannot inject HTML and cannot lie about state

* **No router, no state library, no data-fetching library.** 14 source files: `main.tsx`,
  `App.tsx`, `api.ts`, `types.ts`, `useRepos.ts` and eight components. The whole app is one
  screen, so `useState` plus one custom hook (`useRepos`: fetch, 3 s poll while `pending`,
  `stop()` when terminal) is the right amount of machinery.
* **`types.ts` is a hand-written mirror of the server contract**, which is exactly why it was
  audited against `REPO_STATUSES` — the compiler cannot see across HTTP, and it did not catch an
  invented `indexing` status (`02-ERRORS-AND-FIXES.md` #4).
* **`react-markdown` without `rehype-raw`** is the whole XSS defence for the answer panel: model
  output is parsed as markdown, raw HTML is not re-injected, and there is no
  `dangerouslySetInnerHTML`/`innerHTML` anywhere in `client/src`.
* **The UI shows what the server proved.** Citation chips come from `sources[]` in array order,
  tool badges from `toolsUsed[]`, the AI-generated label and the refusal sentence are rendered
  outside the markdown pipeline. There is no prop on `AnswerCard` that could hide either.
* Session-scoped by construction (R11): the thread lives in component state, nothing is written to
  `localStorage`/`sessionStorage`/cookies, requests are `credentials:'omit'`, no third-party
  script or font is loaded.
* Tailwind for styling, and nothing else; `index.css` carries the spacing scale.

## 4. Node — the part of the stack doing the dangerous work

* **Archive handling in-process**: download with a 90 s timeout and no redirect following, entry
  names validated before extraction, decompressed bytes budgeted *while* decompressing, symlink
  entries refused. All of it in `services/github.ts` with **no `child_process`, no `eval`, no
  `new Function`, no dynamic `require`** — the greps are in `03-SECURITY.md` §3.
* **Filesystem containment via `path` only** (`utils/safePath.ts`): raw string checked, then
  `path.resolve`d, then checked again, then required to sit inside the extracted repo directory.
* **The agent loop is plain async/await** — a `for` up to `MAX_ITERATIONS`, a tool dispatch map,
  every tool call answered. No framework, no orchestration library, so the loop is 100% readable
  and 100% testable (`agent.test.ts`, 27 cases).
* **Graceful shutdown**: SIGINT/SIGTERM close the server, drain, close the Mongo connection, with
  `FORCE_EXIT_MS = 5000` so a stuck handle cannot hold the process hostage.
* `pino` structured logs with the request id, `dotenv` for config, `tsx` for dev, and
  `env.ts` that *fails at boot* on a missing or malformed variable instead of failing at request
  time.
* Not used: worker threads or a job queue (ingestion is limited to 5/hour and one repository at a
  time — `status:'pending'` plus a `REPO_STATUSES` guard is the concurrency control), clustering,
  `cluster`, PM2.

## 5. What this bought, and what it cost

**Bought:** one database to reason about and one identity model for data (a chunk row *is* the
vector row, so they cannot drift); the pre-filter makes cross-repo leakage a query the database
will not run; deletion removes the vectors with the rows; ~11 server runtime dependencies and 3
client ones, so the audit surface is small enough to read.

**Cost, stated honestly:** the vector index is an Atlas-only object (free-tier M0 has no Atlas
Search, and a self-hosted MongoDB cannot run `$vectorSearch` — this is the one place the project
is genuinely tied to Atlas, not to "MongoDB"); index build time is a setup step you cannot script
away with Mongoose; ingestion is bound to the API process, so a big repository occupies a request
worker's event loop in bursts; and approximate HNSW means "top 5" is the best it visited, not the
provable best — which is why `numCandidates` is 10× the limit.
