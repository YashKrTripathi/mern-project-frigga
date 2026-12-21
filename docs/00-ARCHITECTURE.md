> **Development snapshot.** This document predates GitHub sign-in and the latest deployment. See the [README](../README.md) for current behavior.

# 00 — Architecture

RepoSense indexes a public GitHub repository into MongoDB Atlas Vector Search, then answers
questions about it with an agent that is only allowed to look inside that one repository.
Two pipelines, one database, one thin API, one page.

```
                 ┌────────────────────── PIPELINE 1 · INGESTION ──────────────────────┐
 https://github.com/owner/repo
        │
        ▼
 POST /api/repos/ingest ──▶ reposController ──▶ services/ingester.ts
   5 req/hour, Zod body          │
                                 ├─ github.ts      parseGitHubUrl → archive URL → fetch (90 s, no redirects)
                                 │                 assertEntriesSafe  (Zip-Slip, symlinks)
                                 │                 enforceDecompressedBudget (50 MB, counted while extracting)
                                 │                 shouldIndexFile    (allowlist, caps, skip lists)
                                 ├─ redactor.ts    redactSecrets → [REDACTED]   (BEFORE anything is stored)
                                 ├─ chunker.ts     800 chars / 100 overlap, filePath + startLine + endLine
                                 ├─ embedder.ts    $OPENAI_EMBEDDING_MODEL @1536, batches of 100, 4 attempts
                                 └─ CodeChunk      bulkWrite with embedding    Repo → status 'ready'
        │
        ▼        (202 Accepted + statusUrl; the client polls, there is no socket)

                 └────────────────────── PIPELINE 2 · QUERY ──────────────────────────┘

 question ──▶ POST /api/chat (30 req/min, Zod body) ──▶ chatController ──▶ services/agent.ts
                                                                     │
                                     ┌───────────────────────────────┘
                                     │  tool loop, MAX 5 iterations, ≤4 tool calls each
                                     ├─ semantic_search → embedder + retriever ($vectorSearch, repoId filter)
                                     ├─ read_file       → fileReader (containment, chunk fallback, redacted)
                                     └─ list_files      → retriever.listIndexedFiles
                                     │
                                     ▼
                     { answer, sources[], toolsUsed[], meta }  ──▶ auditor.recordQuery
                                     │
                                     ▼
                     React: markdown (no raw HTML) + numbered citations + tool badges + "AI-generated"
```

---

## 1. The layers, and what each is allowed to know

| Layer | Files | May know | May never know |
| --- | --- | --- | --- |
| routes | `routes/*.ts` | URL, method, limiter, which Zod schema | Mongoose, OpenAI |
| middleware | `middleware/*.ts` | the shape of a request | business rules |
| controllers | `controllers/*.ts` | the validated request, the HTTP status, the response shape | `req.body` unvalidated, the filesystem, the vector |
| services | `services/*.ts` | the domain: GitHub, files, chunks, embeddings, retrieval, the agent loop | Express `Request`/`Response` |
| models | `models/*.ts` | the schema and its indexes | HTTP, OpenAI |
| utils | `utils/*.ts` | nothing domain-specific | any of the above |

Two rules keep that honest. A service never imports Express, so `agent.ts` is testable without
a server; and a controller never touches the filesystem or the vector directly — the agent's
`read_file` goes through `fileReader.ts`, whose containment is checked twice.

## 2. Request lifecycle (every route, in this order)

`app.ts`: `disable('x-powered-by')` → `trust proxy = env.TRUST_PROXY_HOPS` (`0` by default) →
`helmet()` → `cors(allowlist)` →
`express.json({ limit: '1mb' })` → `mongoSanitize({ replaceWith: '_' })` → `requestId` →
`accessLog` → routers (`/api`, `/api/repos`, `/api/chat`) → `notFoundHandler` → `errorHandler`.

Why that order matters: sanitise *after* the body exists, `requestId` *before* anything can log
(so every log line is joinable to one request), `notFound` before the error handler (a 404 is
not an exception), `trust proxy` set to a **hop count** so a client cannot forge `X-Forwarded-For`
past the rate limiter (R5): `0` (the default) believes only the socket address, `1` trusts one
nginx in front of the process, and `true` is never used because it would believe every address a
client chooses to list. Express treats `0` exactly like `false`, so nothing changes until a proxy
is really there.

Inside a route: limiter → `validate({ body | params })` → handler. `readValidated(req, part)`
is the only way a handler gets data, and it throws `500 NOT_VALIDATED` if that part was never
validated — a route that forgets `validate()` fails loudly. (That guard exists because of a real
bug: see `02-ERRORS-AND-FIXES.md` #1.)

## 3. Data model

```
Repo        name(200) url(300) status∈{pending,ready,failed}(indexed, default pending)
            fileCount chunkCount storagePath(500) lastError(400, select:false) + timestamps
            index { url:1, status:1 } UNIQUE where status='pending'  ← one ingest per URL at a time;
            a re-submit after a row reached ready/failed stays allowed (README run checklist)
CodeChunk   repoId→Repo(indexed) filePath(500) startLine endLine content(≤4000) language(20)
            embedding:[Number] (required, select:false) + timestamps
            index { repoId:1, filePath:1, startLine:1 }     ← list_files + read_file fallback
            Atlas Search index "vector_index": vector 1536 cosine on `embedding`, filter on `repoId`
AuditLog    timestamp(indexed) repoId→Repo repoName question(≤200) toolsUsed[enum]
            responseTimeMs tokenCount iterations outcome∈{answered,insufficient_context,error}
            index { timestamp:-1 }
```

**An index in a schema is a wish, not a constraint.** The connection runs with `autoIndex: false`
(the right setting in production: it stops every process from racing an index build on its first
query), so nothing above exists in the cluster until someone asks for it — and `ensureIndexes()`
(`config/db.ts`, called from `index.ts` before `listen()`) is the only thing that does. It calls
`createIndexes()` per model, which is idempotent, and never `syncIndexes()`/`cleanIndexes()`: those
*drop* every index the schema does not mention, which here means the hand-built Atlas
`vector_index` — i.e. they would switch search off while looking like a routine migration step. A
failure to create is logged loudly and the API still boots (the guarantee is weaker, the users are
still served), and the log names the fix.

`select: false` on `embedding` and `lastError` is a second line of defence: `Repo.find()` and
`CodeChunk.find()` cannot return either by forgetting a projection. `storagePath` exists because
`read_file` may need lines that fall *between* stored chunks; if the scratch directory is gone
after a restart, `fileReader.ts` rebuilds the file from its chunks.

## 4. The constants that define behaviour

| Concern | Constant | Value | File |
| --- | --- | --- | --- |
| chunk size | `MAX_CHUNK_CHARS` / `CHUNK_OVERLAP_CHARS` | 800 / 100 | `chunker.ts` |
| retrieval | `RETRIEVAL_LIMIT` / `NUM_CANDIDATES_MULTIPLIER` / `MIN_SIMILARITY_SCORE` | 5 / 10 / 0.35 | `retriever.ts` |
| agent | `MAX_ITERATIONS` / `MAX_TOOL_CALLS_PER_ITERATION` | 5 / 4 | `agent.ts` |
| model | `ANSWER_MODEL` / `ANSWER_MAX_TOKENS` / `ANSWER_TEMPERATURE` | `OPENAI_CHAT_MODEL` (an env fact, not a literal) / 2400 / 0.2 | `agent.ts` |
| context | `CONTEXT_CHAR_BUDGET` / `QUESTION_MAX_CHARS` / `LIST_FILES_MAX` | 12 000 / 1000 / 200 | `agent.ts` |
| embeddings | `EMBEDDING_MODEL` / batch / attempts | `OPENAI_EMBEDDING_MODEL` (env, like the chat model) / 100 / 4 | `embedder.ts` |
| vectors | `EMBEDDING_DIMENSIONS` / `VECTOR_INDEX_NAME` | 1536 / `vector_index` | `models/CodeChunk.ts` |
| archive | file / count / decompressed / download caps | 1 MB / 2000 / 50 MB / 25 MB, 90 s | `github.ts` |
| read_file | `READ_FILE_MAX_LINES` / `MAX_CHARS` / `env.READ_FILE_MAX_BYTES` | 400 / 20 000 / 160 KB | `fileReader.ts` |
| audit | `AUDIT_QUESTION_MAX_CHARS` | 200 | `models/AuditLog.ts` |
| limits | chat / ingest | 30 per min / 5 per hour | `middleware/rateLimiters.ts` |
| ingest | `CHUNK_STORE_BATCH` / `MAX_INGEST_MS` | 100 / 15 min, checked *between* operations, never mid-write | `ingester.ts` |
| boot | stale-`pending` reconciliation / `ensureIndexes()` | rows left `pending` → `failed` before `listen()` | `ingester.ts`, `config/db.ts` |
| proxy | `env.TRUST_PROXY_HOPS` | 0 (hop count, max 10) | `config/env.ts`, `app.ts` |
| shutdown | `FORCE_EXIT_MS` / `MAX_CONNECT_ATTEMPTS` | 5000 / 5 | `index.ts`, `config/db.ts` |

## 5. Where each security rule physically lives

| Rule | File(s) |
| --- | --- |
| R1 untrusted data, `<code_context>` | `services/agent.ts` (`neutralizeContextDelimiters` on every snippet) |
| R2 hostile repo, redact before store | `services/github.ts`, `services/redactor.ts`, `services/chunker.ts` |
| R3 no secrets in the prompt | `services/agent.ts` (system prompt is a constant, no env interpolation) |
| R4 no vectors out | `services/retriever.ts` `$project`, `models/CodeChunk.ts` `select:false`, `client/src/types.ts` |
| R5 rate limits, key server-side | `middleware/rateLimiters.ts`, `config/env.ts` |
| R6 sources + toolsUsed | `services/agent.ts` (collected), `client/src/components/AnswerCard.tsx` |
| R7 audit | `services/auditor.ts`, `models/AuditLog.ts` |
| R8 minimal pinned deps | `package.json` × 3, committed lockfiles |
| R9 refuse, never invent | `agent.ts` `INSUFFICIENT_CONTEXT_MESSAGE`, rendered verbatim |
| R10 path + URL containment | `utils/safePath.ts`, `services/github.ts`, `middleware/errorHandler.ts`, `app.ts` CORS |
| R11 no personal data | `models/AuditLog.ts` truncation, `client` (no storage, `credentials:'omit'`) |
| R12 validate everything, no HTML sink | `middleware/validate.ts`, `client/src/components/Markdown.tsx` |

Full evidence, threat model and the test that proves each line: `03-SECURITY.md`.

## 6. Deployment shapes

* **Development** — `npm run dev` (concurrently): API on `:4000`, Vite on `:5173` proxying
  `/api`. The browser stays same-origin, so the CORS allowlist never needs widening.
* **Containers (the production shape, and what `docker-compose.yml` builds)** — two images, one
  public port. `server/Dockerfile` is multi-stage (`node:22-alpine`: build with devDependencies,
  `npm prune --omit=dev`, run as `USER node`) and its `HEALTHCHECK` asks `/api/readyz`, because
  "the process is up" is not "it can serve". `client/Dockerfile` builds the Vite bundle and serves
  it from `nginx:1.27-alpine` with `client/nginx.conf`, which proxies `/api` to
  `http://server:4000` on a private network. Only nginx publishes a port; the API is `expose`d, not
  published, so nothing can reach it from outside except through the same origin.
* **Single host without Docker** — `npm run build`, run `node server/dist/index.js` under systemd or
  `pm2`, and serve `client/dist` with the same `client/nginx.conf` (`set $reposense_api` becomes
  `http://127.0.0.1:4000;`). `TRUST_PROXY_HOPS=1`.
* **Split** — API on a Node host, client on a static host; then set `VITE_API_BASE_URL` at
  build time and add the client origin to `CLIENT_ORIGIN`. Nothing else changes.

**The server never serves static files, on purpose.** There is no `express.static` anywhere in
`server/src`. One process holding both the page and the API means one bug in either reaches the
other's secrets, and the OpenAI key lives in the API process. The cost is one nginx config; the
gain is that the thing the whole internet touches is a directory of immutable files.

Keeping **one origin** is what lets `VITE_API_BASE_URL` stay empty (the client fetches relative
`/api`) and `CLIENT_ORIGIN` stay a one-item allowlist — two independent brakes on a request from
somewhere else. `TRUST_PROXY_HOPS` must equal the real hop count: **1** with nginx in front, **2**
once a CDN or a managed load balancer is added, never `true`. Step-by-step commands are in
`README.md` → *Deploy to production*.

## 7. Versions, and why the floor is where it is

| Piece | Version | Constraint that fixes it |
| --- | --- | --- |
| Node (runtime, CI matrix, `engines`) | **≥ 22** (CI also runs 24) | `openai` 7 requires ≥ 22; Node 20 is end-of-life |
| TypeScript | 5.7.2 | — |
| Express | 4.22.3 | 4.21.2 pulled vulnerable `body-parser` / `path-to-regexp` / `qs` |
| Mongoose → mongodb driver | **9.13.6 → 7.9.1** | no 6.x driver release closes its advisories; 7.9.1 is the first stable one outside the affected range |
| Zod | **4.6.7** | `< 4.6.6` had an open advisory; `openai` ≥ 7 also depends on Zod 4 |
| openai SDK | **7.80.0** | ≤ 5.23.2 depended on the vulnerable Zod |
| Client runtime | `react`, `react-dom`, `react-markdown` | no `rehype-raw`, nothing else (R10/R12) |
| Atlas | M0 free tier | 512 MB storage, **3** search indexes shared per project, `vector_index` = 1 |

Every version is an exact pin and the lockfile is committed; `npm audit --omit=dev` is **0** and CI
runs it as a blocking step. The migrations that produced this table are `02-ERRORS-AND-FIXES.md` #17
(four majors at once) and the dependency history in `03-SECURITY.md` §4.

Not built, deliberately: authentication (there is nothing personal to protect — R11), queues
(ingestion runs in-process behind a 5/hour limiter), WebSockets (a 3 s poll while a repository
is `pending`, and silence otherwise).
