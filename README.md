# RepoSense

Ask questions about a public GitHub repository and get an **answered, cited** reply — with the
file, the line range, and the tools the model used to find it.

RepoSense downloads a repository, redacts any secrets inside it, chunks it, embeds every chunk into
**MongoDB Atlas Vector Search**, and then answers questions with a small agent that is only allowed
to look inside that one repository. The whole thing is MERN: MongoDB + Express + React + Node, no
side vector database, no queue, no auth.

* 178 tests, `npm run build` / `npm run typecheck` clean
* 11 server runtime dependencies, 3 client runtime dependencies, all pinned
* Retrieval is server-side `$vectorSearch`; **embedding vectors never leave the database**
* Retrieved code is treated as untrusted data, secret patterns are redacted *before* storage,
  archives are checked for Zip-Slip / symlinks / zip bombs, and the answer is rendered as markdown
  with raw HTML disabled

Docs: [architecture](docs/00-ARCHITECTURE.md) · [theory](docs/01-PROJECT-THEORY.md) ·
[errors & fixes](docs/02-ERRORS-AND-FIXES.md) · [security](docs/03-SECURITY.md) ·
[MERN utilization](docs/04-MERN-UTILIZATION.md) · build log [phase1](docs/phase1.md)…[phase7](docs/phase7.md)
— Word copies of all of these are in [docs/docx](docs/docx), regenerated with `npm run docs:docx`.

---

## How it works

```
https://github.com/owner/repo
   → validate URL (exact pattern, no other host, no redirects)
   → download archive → safe extract (Zip-Slip, symlink, size budgets)
   → allowlist file types → REDACT secrets → chunk 800/100 with line numbers
   → embed (text-embedding-3-small) → MongoDB Atlas

question → POST /api/chat → agent loop (≤5 iterations, tools: semantic_search, read_file,
           list_files) → answer + [1]-style citations + toolsUsed[] → React, no raw HTML
```

## Requirements

| | |
| --- | --- |
| Node.js | **20 or newer** (`engines` says `>=20.0.0`) |
| MongoDB | **Atlas with Atlas Search enabled** — `$vectorSearch` does not exist on a self-hosted community server, and it cannot be emulated. If your Atlas project has no *Search* tab, no cluster there will work |
| OpenAI key | needs access to `gpt-4o-mini` and `text-embedding-3-small`. Server-side only; never sent to the browser |
| A GitHub repo to index | public, and start with a small one |

## Setup

```bash
git clone <your-fork-url> && cd mern-project-frigga
npm ci                        # installs both workspaces from the committed lockfile
cp server/.env.example server/.env   # then edit it
```

Fill in `server/.env` (the server reads it with `dotenv` from its own working directory):

| Key | Required | Default | Notes |
| --- | --- | --- | --- |
| `MONGODB_URI` | **yes** | – | Atlas connection string, database `reposense` |
| `OPENAI_API_KEY` | **yes** | – | never logged, never in a response, never in the client bundle |
| `PORT` | no | `4000` | |
| `NODE_ENV` | no | `development` | `production` makes errors generic and disables the dev origin default |
| `CLIENT_ORIGIN` | no | `http://localhost:5173` | CORS allowlist, comma-separated origins |
| `LOG_LEVEL` | no | `info` | pino level |
| `CHAT_RATE_LIMIT_MAX` / `..._WINDOW_MS` | no | `30` / `60000` | R5: 30 questions per minute |
| `INGEST_RATE_LIMIT_MAX` / `..._WINDOW_MS` | no | `5` / `3600000` | R5: 5 ingestions per hour |
| `INGEST_TMP_DIR` | no | `.reposense-tmp` | where archives are extracted (git-ignored) |
| `READ_FILE_MAX_BYTES` | no | `163840` | cap on one `read_file` result |

Missing or malformed values make the process **exit at boot** with the name of the variable — that
is deliberate, see `config/env.ts`.

The client needs no key. It calls relative `/api` paths and Vite proxies them to `:4000`, so the
browser makes no cross-origin request. If you host the API somewhere else, build the client with
`VITE_API_BASE_URL=https://api.example.com` (read in `client/src/api.ts`) and add that origin to
`CLIENT_ORIGIN`.

**One thing that is deliberately not wired:** the server does not serve `client/dist` (no
`express.static` in `server/src`). For production, host the static build on any static host and
point it at the API as above, or add the two lines of `express.static` yourself — the project keeps
the API process free of a filesystem surface it does not need.

### Create the vector index (this step is not optional)

Mongoose cannot create an Atlas Search index. In Atlas: your cluster → **Atlas Search → Index
Creation → Add Search Index** → name it exactly **`vector_index`**, database `reposense`,
collection `codechunks`, and paste the contents of
[`docs/atlas-vector-search-index.json`](docs/atlas-vector-search-index.json):

```json
{ "fields": [
  { "type": "vector", "path": "embedding", "numDimensions": 1536, "similarity": "cosine" },
  { "type": "filter", "path": "repoId" } ] }
```

It takes **1–2 minutes to go `ACTIVE`**. While it is `BUILDING`, `semantic_search` returns nothing
and the agent answers with the refusal sentence — that is the most common "it's broken" report.

### Run

```bash
npm run dev        # API on :4000 + Vite on :5173 (proxies /api), one command
```

Open **http://localhost:5173**. Other scripts:

| Command | Does |
| --- | --- |
| `npm run dev` | server (`tsx watch`) + client (`vite`) together |
| `npm run dev:server` / `npm run dev:client` | one of them |
| `npm run build` | `tsc` for the server, `tsc && vite build` for the client → `server/dist`, `client/dist` |
| `npm start` | run the compiled server (`server/dist/index.js`) — set `NODE_ENV=production` |
| `npm run test` | 178 Vitest + Supertest tests (no network, no database needed) |
| `npm run typecheck` | `tsc --noEmit` in both workspaces |
| `npm run audit` | `npm audit --omit=dev` then a high-level audit — **run this after every dependency change** |
| `npm run docs:docx` | rewrite the Word copies in `docs/docx/` from `README.md` + `docs/*.md` (`scripts/md-to-docx.mjs`, no extra packages) |

## RUN CHECKLIST — do this once, by hand

Things I cannot verify for you, because they need your cluster and your key.

1. `GET http://localhost:4000/api/health` returns `{"status":"ok",...}` — proves the DB connected.
2. The page loads with the health pill green and an empty repository list.
3. Paste `https://github.com/<owner>/<small-repo>` → *Index*. It refuses
   `https://github.com.evil.com/x/y` and `http://…` **before** sending anything.
4. The row says **queued**, then **ready** within a minute or two (polls every 3 s and stops
   polling when terminal). Sidebar shows file and chunk counts.
5. Ask a question that needs a specific file — "where is the retry logic?" Watch
   **tools used** badges appear (`semantic_search`, then often `read_file`).
6. Click a citation chip `[2]` → it names a real file and a real line range. Open that file on
   GitHub and check the lines match. **This is the acceptance test for the whole project.**
7. Ask something the repository cannot answer ("what is this repo's hosting fee?"). You should get
   exactly: *I don't have enough context in this repository to answer that.* with **zero**
   citations.
8. Reload the page → the chat is gone (session-scoped by design, R11); the repository is still there.
9. *Remove* → *Yes, delete* → the row, its chunks and its audit rows are gone.
10. Ask 31 questions in a minute → the 31st shows "Too many questions. Try again in *n* seconds."

If step 4 or 6 fails, read `docs/02-ERRORS-AND-FIXES.md` §"how to tell what broke" and
`docs/03-SECURITY.md` §3 before changing code.

## API

| Method + path | Limiter | Body / params | Returns |
| --- | --- | --- | --- |
| `GET /api/health` | – | – | `{ status:'ok', service, environment, database }` — never goes red on its own |
| `POST /api/repos/ingest` | 5 / hour | `{ url, replaceId? }` | `202 { repo, statusUrl }` — ingestion continues in the background |
| `GET /api/repos` | – | – | `{ repos: [] }`, newest 50 (`id`, `name`, `url`, `status`, `fileCount`, `chunkCount` — no `_id`) |
| `GET /api/repos/:id` | – | hex ObjectId | `{ repo, audit }` (`audit` = query count + last asked) |
| `DELETE /api/repos/:id` | – | hex ObjectId | `{ deleted, chunksRemoved, auditQueriesRemoved }` |
| `POST /api/chat` | 30 / min | `{ question, repoId }` | `{ answer, sources[], toolsUsed[], meta }` |

Errors are always `{ error: { code, message, requestId, retryAfterSeconds? } }` with a code from:
`BAD_REQUEST INVALID_REQUEST INVALID_JSON PAYLOAD_TOO_LARGE UNSAFE_INPUT RATE_LIMITED NOT_FOUND
REPO_NOT_FOUND REPO_NOT_READY ALREADY_INGESTING NO_INDEXABLE_CONTENT NOT_VALIDATED CLIENT_ERROR
INTERNAL_ERROR`. Anything unexpected becomes a generic `INTERNAL_ERROR` — driver messages and stack
traces are never sent to the client.

## Privacy and data retention (R11)

There is no account, no cookie, no analytics, no third-party script or font, and the client writes
nothing to `localStorage`/`sessionStorage`. Chat history lives in React state and dies on reload.
What *is* stored, durably: `Repo` rows, `CodeChunk` rows (the chunks and their vectors), and
`AuditLog` rows containing query **metadata** — timestamp, repo id/name, the first **200 characters**
of the question, tools used, latency, token count, outcome. Nothing expires on a timer;
`DELETE /api/repos/:id` removes all three together, and that is how data leaves the system.

## Dependency audit

```bash
npm run audit
```

Open advisories at build time — **4** (`npm audit --omit=dev`): 2 critical (`mongoose` 8.9.5 → its
`mongodb` driver) and 2 high (`zod` 3.24.1 → `openai` 4.77.0). Each is analysed with exploitability
notes and an upgrade path in [`docs/03-SECURITY.md`](docs/03-SECURITY.md) §4. Two were closed during
the build (`adm-zip` → 0.6.1, `express` → 4.22.3, taking 9 advisories down to 4).
`npm audit fix --force` is **not** used here: it rewrites majors (mongoose 9, zod 4, express 5), the
suggested same-major "fix" (`mongoose@8.24.15`) was installed, re-audited and turned out **not** to
close the advisories, and the pins the 178 tests were written against were restored. If you do
upgrade, run `npm run test` **and** `npm run audit` afterwards — a version bump you did not re-audit
is a change you made for nothing.

## Tests

`npm run test` → **9 files, 178 tests**: `agent` 27 · `api` 32 · `chunker` 11 · `embedder` 11 ·
`github` 61 · `rateLimit` 3 · `redactor` 8 · `retriever` 8 · `safePath` 17. One file:
`npm run test --workspace server -- tests/github.test.ts`. They need no API key, no network and no
database — the GitHub fetcher, the OpenAI client and the model calls are replaced, while the real
Express app, middleware and Zod schemas are exercised.

## AI Development Experience (Code0)

This project was built with an AI coding agent across seven phases, one commit-per-phase plan, and a
written rule set the agent was held to (the twelve security rules R1–R12). What that produced, said
without marketing:

* **The plan was the product.** A phase-by-phase brief (scaffolding → ingestion → retrieval/agent →
  API → client → docs) with each phase's *acceptance criteria* fixed before code, and a
  `docs/phaseN.md` written after each one. Phase 7 exists because the earlier phases promised it.
* **Guardrails beat instructions.** The agent was never allowed to read `.env` files (the harness
  blocks even the *word* in a shell command), never allowed `--force` dependency fixes, never allowed
  to delete a feature to make a type error go away, and never allowed `as any` / `@ts-ignore`. Those
  four constraints did more for the result than any prompt wording.
* **Where the AI was genuinely useful:** enumerating hostile inputs (61 archive/URL cases), holding
  the whole request lifecycle in its head while ordering middleware, and writing the prose that only
  a reader who just read every file can write.
* **Where it was wrong, and how it was caught:** `docs/02-ERRORS-AND-FIXES.md` is the honest log —
  12 defects, including one where the agent's own validation layer made every controller query
  `undefined` while the type checker and 178 tests all passed, and one where the agent wrote a client
  status (`indexing`) the server never had. Both were found by *reading code back against code*, not
  by trusting a green run. The full write-up of each is in that file.
* **Not done by the AI, on purpose:** running the live system. Indexing a real repository against a
  real Atlas cluster and reading the rendered page are the student's steps — see RUN CHECKLIST.

---

## SECURITY AUDIT TABLE — R1–R12

Every rule, the file that enforces it, and the test that proves it. Full version with the 18-threat
model in [`docs/03-SECURITY.md`](docs/03-SECURITY.md).

| Rule | Requirement | File(s) | Proving test |
| --- | --- | --- | --- |
| **R1** | Retrieved code is untrusted data, never instructions | `server/src/services/agent.ts` (`<code_context>` tool message, `neutralizeContextDelimiters`) | `agent.test.ts` — asserts exactly one closing delimiter survives |
| **R2** | Hostile repository: redact before store, type allowlist, size caps | `services/redactor.ts` → `chunker.ts` → `embedder.ts`; `github.ts` budgets | `redactor.test.ts` (8), `github.test.ts` (61), `chunker.test.ts` (11) |
| **R3** | No secret in the system prompt; never reveal it | `services/agent.ts` (constant prompt, no env interpolation) | `agent.test.ts` |
| **R4** | Embedding vectors never leave the database | `services/retriever.ts` (inclusion-only `$project`), `models/CodeChunk.ts` (`select:false`), `client/src/types.ts` (no such field) | `retriever.test.ts` (8), `api.test.ts` (`sources[0]` has exactly 5 keys) |
| **R5** | Rate limits; API key server-side only | `middleware/rateLimiters.ts` (30/min, 5/hour), `config/env.ts` | `rateLimit.test.ts` (3), `api.test.ts` |
| **R6** | `sources[]` + `toolsUsed[]` returned and rendered | `controllers/chatController.ts`, `client/src/components/AnswerCard.tsx`, `Sources.tsx` | `api.test.ts` |
| **R7** | Audit log, no secrets or PII (question truncated to 200) | `models/AuditLog.ts`, `services/auditor.ts` | `api.test.ts` (asserts `recordQuery` args incl. the error row) |
| **R8** | Minimal pinned deps, committed lockfile, no `eval` / `new Function` / dynamic `require` | three `package.json`s, one `package-lock.json` | greps in `03-SECURITY.md` §3 + `npm run audit` |
| **R9** | Refuse instead of invent | `INSUFFICIENT_CONTEXT_MESSAGE` in `services/agent.ts`, refusal rendered outside markdown | 5 tests asserting the exact string |
| **R10** | Path + URL containment, generic errors, strict CORS | `utils/safePath.ts`, `parseGitHubUrl`, `middleware/errorHandler.ts`, `app.ts` (`trust proxy` false) | `safePath.test.ts` (17), `github.test.ts`, `api.test.ts` |
| **R11** | Zero personal data, no auth/tracking/cookies, session-scoped chat, retention documented | `client/src/api.ts` (`credentials:'omit'`), no browser storage, `client/index.html` (`robots noindex`), this README §Privacy | grep audit in `03-SECURITY.md` §3 |
| **R12** | Validate every input; no HTML sink anywhere | `middleware/validate.ts` (`REQUEST_PARTS`), `mongoSanitize`, `helmet`, `express.json({limit:'1mb'})`, `client/src/components/Markdown.tsx` (no `rehype-raw`) | `api.test.ts` (6 invalid bodies, malformed JSON, 413, `$ne`, non-hex `:id`) |
