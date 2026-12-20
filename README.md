# RepoSense

Ask questions about a public GitHub repository and get an **answered, cited** reply — with the
file, the line range, and the tools the model used to find it.

RepoSense downloads a repository, redacts any secrets inside it, chunks it, embeds every chunk into
**MongoDB Atlas Vector Search**, and then answers questions with a small agent that is only allowed
to look inside that one repository. The whole thing is MERN: MongoDB + Express + React + Node, no
side vector database, no queue, no auth.

* 188 tests, `npm run build` / `npm run typecheck` clean
* 11 server runtime dependencies, 3 client runtime dependencies, all pinned
* Retrieval is server-side `$vectorSearch`; **embedding vectors never leave the database**
* Retrieved code is treated as untrusted data, secret patterns are redacted *before* storage,
  archives are checked for Zip-Slip / symlinks / zip bombs, and the answer is rendered as markdown
  with raw HTML disabled
* One dark theme, built from semantic colour tokens in a single `client/tailwind.config.js`; the
  earlier light theme is kept for comparison in [`design/theme-light/`](design/README.md) and is not
  part of the build

Docs: [architecture](docs/00-ARCHITECTURE.md) · [theory](docs/01-PROJECT-THEORY.md) ·
[errors & fixes](docs/02-ERRORS-AND-FIXES.md) · [security](docs/03-SECURITY.md) ·
[MERN utilization](docs/04-MERN-UTILIZATION.md) ·
[what Code0 was used for](.code0/docs/CODE0-DEVELOPMENT-LOG.md) (Markdown, with a Word copy beside
it — Code0's own documents live in `.code0/docs/`) ·
build log [phase1](docs/phase1.md)…[phase7](docs/phase7.md) ·
[the archived light theme](design/README.md).

Project docs are Markdown only: `docs/docx/` and the Figma prompt doc were deleted. `npm run
docs:docx` still exists (`scripts/md-to-docx.mjs`, no extra packages) if a Word copy is ever needed
again.

---

## How it works

```
https://github.com/owner/repo
   → validate URL (exact pattern, no other host, no redirects)
   → download archive → safe extract (Zip-Slip, symlink, size budgets)
   → allowlist file types → REDACT secrets → chunk 800/100 with line numbers
   → embed in batches of 100 ($OPENAI_EMBEDDING_MODEL, dimensions 1536) → MongoDB Atlas

question → POST /api/chat → agent loop (≤5 iterations, tools: semantic_search, read_file,
           list_files) → answer + [1]-style citations + toolsUsed[] → React, no raw HTML
```

## Requirements

| | |
| --- | --- |
| Node.js | **22 or newer** (`engines` says `>=22.0.0`) — the floor comes from `openai` 7, which refuses to install on 20; `mongoose` 9 needs ≥ 20.19, and Node 20 is end-of-life. CI builds and tests on 22 and 24 |
| MongoDB | **Atlas with Atlas Search enabled** — `$vectorSearch` does not exist on a self-hosted community server, and it cannot be emulated. If your Atlas project has no *Search* tab, no cluster there will work |
| AI provider | any **OpenAI-compatible** endpoint — nothing in the code is OpenAI-specific. This build runs on the college **UniSyncAI gateway**: `OPENAI_BASE_URL=https://unisyncai.dypiu.ac.in:443/v1`, chat model `HINDVI`, embedding model `unisync-embedding`. The key needs a chat model *and* a 1536-wide embedding model; it stays server-side and is never sent to the browser |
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
| `OPENAI_BASE_URL` | no | `https://api.openai.com/v1` | the **versioned root** the SDK appends paths to — `https://unisyncai.dypiu.ac.in:443/v1`, not the full `/chat/completions` URL |
| `OPENAI_CHAT_MODEL` | no | `gpt-4o-mini` | the model that writes the answer — this build sets **`HINDVI`** |
| `OPENAI_EMBEDDING_MODEL` | no | `text-embedding-3-small` | **must be a 1536-wide model**: the Atlas vector index is built at 1536 (`docs/atlas-vector-search-index.json`) and `embedder.ts` refuses any other width on the first batch — this build sets **`unisync-embedding`** |

The three defaults above are OpenAI's own names, so the app works with a plain OpenAI key too. With
the college gateway all three are set in `.env` at once, and the gateway — not the SDK — decides
which model names exist. `node server/scripts/embedding-check.mjs` asks the gateway, in about two
seconds and without spending an ingestion, whether the embedding model named in `.env` really answers.
| `PORT` | no | `4000` | |
| `NODE_ENV` | no | `development` | `production` makes errors generic and disables the dev origin default |
| `CLIENT_ORIGIN` | no | `http://localhost:5173` | CORS allowlist, comma-separated origins |
| `LOG_LEVEL` | no | `info` | pino level |
| `CHAT_RATE_LIMIT_MAX` / `..._WINDOW_MS` | no | `30` / `60000` | R5: 30 questions per minute |
| `INGEST_RATE_LIMIT_MAX` / `..._WINDOW_MS` | no | `5` / `3600000` | R5: 5 ingestions per hour |
| `TRUST_PROXY_HOPS` | no | `0` | how many proxies sit in front of the server, counted from the right of `X-Forwarded-For`. Leave `0` when the process has a public socket (Render/Railway give you one). Set `1` behind your own nginx/Caddy, `2` behind a CDN **plus** a load balancer. Anything the app is not deployed behind must stay `0` |
| `INGEST_TMP_DIR` | no | `.reposense-tmp` | where archives are extracted (git-ignored) |
| `READ_FILE_MAX_BYTES` | no | `163840` | cap on one `read_file` result |

Missing or malformed values make the process **exit at boot** with the name of the variable — that
is deliberate, see `config/env.ts`.

The client needs no key. It calls relative `/api` paths and Vite proxies them to `:4000`, so the
browser makes no cross-origin request. If you host the API somewhere else, build the client with
`VITE_API_BASE_URL=https://api.example.com` (read in `client/src/api.ts`) and add that origin to
`CLIENT_ORIGIN`.

**One thing that is deliberately not wired:** the server does not serve `client/dist` (no
`express.static` in `server/src`) — the API process stays free of a filesystem surface it does not
need. The serving is done next to it, not inside it: `client/Dockerfile` builds the bundle and puts
it in **nginx**, and `client/nginx.conf` proxies `/api` to the API container. That is why the client
can keep `VITE_API_BASE_URL` unset: the browser still talks to one origin, so there is no preflight
and no wildcard in `CLIENT_ORIGIN`. See **Deploy to production** below.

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
| `npm run test` | 188 Vitest + Supertest tests (no network, no database needed) |
| `npm run typecheck` | `tsc --noEmit` in both workspaces |
| `npm run audit` | `npm audit --omit=dev` then a high-level audit — **run this after every dependency change** |
| `node server/scripts/embedding-check.mjs` | ask the gateway whether the embedding model in `.env` actually answers, in four request shapes, plus one chat request as a control. Prints status + vector width, never the key |
| `npm run docs:docx` | write Word copies of `README.md` + `docs/*.md` into `docs/docx/` (`scripts/md-to-docx.mjs`, no extra packages). Not part of the routine — the repo ships Markdown only |

## Deploy to production

Two containers, one public port. `server/Dockerfile` compiles and runs the API as an unprivileged
user; `client/Dockerfile` puts the built bundle behind nginx, which is also the only thing that
reaches the API. Compose wires them together and passes the secrets in from the environment — they
are never in an image layer or in git.

**1. Get a host and a domain.** Any 1 GB+ Linux box with Docker (Hetzner CX22, DigitalOcean
Droplet, Fly, Render — anything). Point an A record at it. Node 22+ instead of Docker works too;
see *Without Docker* below.

**2. Atlas, three settings.**
- **Network access → IP Access List:** add the host's **egress IP** (`curl -s ifconfig.me` on it).
  Not `0.0.0.0/0` — that hands anyone the connection string's password. If the host has no fixed IP
  (PaaS), use the provider's egress ranges and rotate the DB password on a schedule.
- **Enable backups** (paid on M10+, unavailable on M0 — on M0 run `mongodump` yourself on a cron and
  copy it off the box; the repositories are re-ingestible, the audit log is not).
- **Atlas Search → `vector_index`** on `reposense.codechunks`, exactly as in *Create the vector
  index* above. M0 gives you 3 search indexes and 512 MB of storage; one index is used by this app.
  A shared Atlas project shares that quota — check `Indexes Used` before you add a second project.

**3. Put the configuration on the host, not in the repo.** Create the environment file next to
`docker-compose.yml` (Compose reads it automatically for the `${...}` substitutions) with:

```
MONGODB_URI=            # Atlas → Connect → Drivers → your host IP must be allowlisted first
OPENAI_API_KEY=         # a key with a spend cap; rotate it if it ever reached a commit
OPENAI_BASE_URL=        # only if not api.openai.com; versioned root, ends in /v1
OPENAI_CHAT_MODEL=
OPENAI_EMBEDDING_MODEL= # must be 1536-wide to match the vector index
CLIENT_ORIGIN=          # the browser origin, after step 4: https://chat.example.com
TRUST_PROXY_HOPS=1      # 1 with nginx; 2 once a CDN or a managed LB is in front; never `true`
```

Everything else has a default worth keeping (`NODE_ENV=production`, `INGEST_TMP_DIR`, the two rate
limiters, `MAX_REPO_FILES`, `READ_FILE_MAX_BYTES`) — see the env table above.

**4. Build, run, add TLS.**

```bash
git clone <fork-url> && cd mern-project-frigga
docker compose build            # first build only; ~2 min
docker compose up -d            # client publishes ${HTTP_PORT:-8080}:80
curl -fsS http://127.0.0.1:8080/api/readyz    # {"ready":true,"database":"connected"}
```

Then put TLS in front of `:8080` and **only then** set `CLIENT_ORIGIN` to the `https://` origin.
Caddy is the least typing (auto-certificates, one block):

```
chat.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

With Caddy or a managed load balancer in front, `TRUST_PROXY_HOPS` becomes **2** on the API and
`proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;` in `client/nginx.conf` stays as it is
(each hop appends its own address; the count must equal the real number of hops, or the chat limiter
buckets every user as one IP).

**5. Verify the deployment, not just the boot.**

```bash
curl -fsS https://chat.example.com/api/health          # status ok, environment production
curl -sS -o /dev/null -w '%{http_code}\n' \
     https://chat.example.com/api/repos/000000000000000000000000   # 404 = routing works
curl -sS -X POST https://chat.example.com/api/chat -H 'content-type: application/json' \
     -d '{"repoId":"<a ready repo id>","question":"What does the entry point do?"}'   # answered + sources
curl -sS -X POST https://chat.example.com/api/chat -H 'content-type: application/json' \
     -d '{"repoId":"nope","question":"x"}'              # 400 INVALID_REQUEST, no stack, no paths
```

In the browser: index a small public repo, ask one question it can answer and one it cannot — the
second must refuse with the `insufficient_context` sentence and no citations. That refusal is the
feature; if it invents an answer, something is wrong with retrieval, not the prompt.

**6. Roll forward, roll back.** `docker compose build` then `up -d` is the deploy; a bad build is
undone by `docker compose down && git checkout <good-sha> && docker compose up -d --build`. The
container writes nothing persistent except inside `/tmp` (tmpfs, 512 MB, disposable) — the state that
matters is in Atlas, so a rollback never orphans data. Logs: `docker compose logs -f server`
(pino, JSON, one line per request with a duration, no bodies, no keys).

**Without Docker:** `npm ci && npm run build`, then run `node server/dist/index.js` under systemd or
`pm2` with the same environment, and serve `client/dist` with the same
[`client/nginx.conf`](client/nginx.conf) — change `set $reposense_api http://server:4000;` to
`http://127.0.0.1:4000;`. Keep `TRUST_PROXY_HOPS=1`.

**Not verified here, said plainly:** the two images have not been built in this checkout (no Docker
daemon was running when they were written), and GitHub Actions has not run `ci.yml` yet — the first
push to `main` is what tells you whether the CI boot gate passes on a Linux runner. Everything else
above is the same path that was walked locally against real Atlas, real GitHub and real model calls.

## RUN CHECKLIST — do this once, by hand

Things I cannot verify for you, because they need your cluster and your key.

1. `GET http://localhost:4000/api/health` returns `{"status":"ok",...}` — proves the process is up.
   `GET http://localhost:4000/api/readyz` returns `{"ready":true,"database":"connected"}` — proves
   the database is actually usable; it answers **503** whenever the connection drops, so a load
   balancer stops sending users to an instance that can only fail. In the same boot log look for
   `indexes ensured`: on startup the server creates the indexes the schemas declare (`autoIndex` is
   off, so nothing else does it) and marks any repository left **queued** by a crashed run as
   **failed** with "…interrupted by a server restart…", so a row can never sit queued forever.
2. The page loads with the health pill green and an empty repository list.
3. Paste `https://github.com/<owner>/<small-repo>` → *Index*. It refuses
   `https://github.com.evil.com/x/y` and `http://…` **before** sending anything.
4. The row says **queued**, then **ready** within a minute or two (polls every 3 s and stops
   polling when terminal). Sidebar shows file and chunk counts. If it says **failed**, the line under
   it names the real reason — `the provider answered HTTP 502 from model "unisync-embedding"` — not
   the old placeholder `Ingestion failed.` Run `node server/scripts/embedding-check.mjs` before
   touching any code. To retry: *Remove* the row, then index again — re-submitting the same URL
   without *Replace* creates a second row, it does not redo the first one. While a row for that URL
   is still **queued**, the second submit is refused with `ALREADY_INGESTING` — and that limit is
   now enforced by a unique index in MongoDB, not only by the check in the route, so two people
   clicking *Index* at the same moment cannot start two pipelines for one repository.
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

## Known issue right now: the gateway's embedding route answers 502

Indexing cannot finish on the college key at the moment, and the app is behaving correctly about it.
Evidence from `node server/scripts/embedding-check.mjs` on 2026-12-20, one minute apart:

| Request | Result |
| --- | --- |
| `GET /v1/models` | **200** — lists `HINDVI` and `unisync-embedding` |
| `POST /v1/chat/completions` with `HINDVI` | **200** — response id `chatcmpl-9e815cbc7d763933` |
| `POST /v1/embeddings`, all four shapes (string or array × with or without `dimensions: 1536`) | **502** `{"error":{"message":"Invalid or unavailable embedding response","type":"upstream_error","code":502}}` |

Same key and same minute for all of it, so the key, its permissions, the request shape and the network
are ruled out: only the embedding upstream is failing, which is college-side. Meanwhile the app retries
with backoff, writes the provider's status and model name into `Repo.lastError`, marks the row
`failed`, and the client says exactly that. The paste-ready report to send the college is
[`docs/02-ERRORS-AND-FIXES.md`](docs/02-ERRORS-AND-FIXES.md) §"the embedding 502".

Related provider quirk: `HINDVI` is a reasoning model, and at a small `max_tokens` it answers with
`content: null` plus a `reasoning` field. `agent.ts` reads an empty answer as "not enough context" and
returns the honest refusal with zero citations — so the visible failure mode is a wrong-looking
refusal, never a crash. If that ever bites, the lever is `ANSWER_MAX_TOKENS` (2400).

## API

| Method + path | Limiter | Body / params | Returns |
| --- | --- | --- | --- |
| `GET /api/health` | – | – | `{ status:'ok', service, environment, database }` — liveness: never goes red on its own |
| `GET /api/readyz` | – | – | `{ ready, database }` — readiness: `200` when MongoDB is connected, **`503`** when it is not |
| `POST /api/repos/ingest` | 5 / hour | `{ url, replaceId? }` | `202 { repo, statusUrl }` — ingestion continues in the background |
| `GET /api/repos` | – | – | `{ repos: [] }`, newest 50 (`id`, `name`, `url`, `status`, `fileCount`, `chunkCount`, and `error` on a failed row — no `_id`) |
| `GET /api/repos/:id` | – | hex ObjectId | `{ repo, audit }` (`audit` = query count + last asked) |
| `DELETE /api/repos/:id` | – | hex ObjectId | `{ deleted, chunksRemoved, auditQueriesRemoved }` |
| `POST /api/chat` | 30 / min | `{ question, repoId }` | `{ answer, sources[], toolsUsed[], meta }` |

Errors are always flat JSON — `{ error: "<message>", code: "<CODE>", retryAfterSeconds? }`, with the
request id in the `x-request-id` response header — and the code comes from:
`BAD_REQUEST INVALID_REQUEST INVALID_JSON PAYLOAD_TOO_LARGE UNSAFE_INPUT RATE_LIMITED NOT_FOUND
REPO_NOT_FOUND REPO_NOT_READY ALREADY_INGESTING NO_INDEXABLE_CONTENT NOT_VALIDATED CLIENT_ERROR
EMBEDDING_FAILED EMBEDDING_PROVIDER_REJECTED EMBEDDING_COUNT_MISMATCH EMBEDDING_DIMENSION_MISMATCH
INTERNAL_ERROR`. Anything unexpected becomes a generic `INTERNAL_ERROR`, and under
`NODE_ENV=production` even a known `HttpError` message is replaced by a generic one: driver messages,
provider error bodies and stack traces never reach the browser (R10).

The `EMBEDDING_*` codes are raised inside the ingestion worker, where they decide what is stored in
`Repo.lastError` and therefore what the client can show; on the chat path a failed search is handed
back to the model as a tool error rather than turned into a 500. `lastError` is deliberately *not*
generic: it names the HTTP status and the model, because an ingestion that says only "failed" cannot
be told apart from a typo in `.env`.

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

Open advisories at build time — **0** (`npm audit --omit=dev`). It was 9, then 4, then 0:
`adm-zip` → 0.6.1 and `express` → 4.22.3 closed the first five cheaply, and
**mongoose 9.13.6 (→ mongodb driver 7.9.1) + zod 4.6.7 + openai 7.80.0** closed the remaining four,
which could not be closed inside the old majors. What those four majors broke in our own code is
[`docs/02-ERRORS-AND-FIXES.md`](docs/02-ERRORS-AND-FIXES.md) #17; the exploitability analysis that
decided how long each one was allowed to stay open is
[`docs/03-SECURITY.md`](docs/03-SECURITY.md) §4.

`npm audit fix --force` is still **not** used here: it rewrites majors without telling your type
checker or your tests, and the cheap-looking same-major "fix" (`mongoose@8.24.15`) was installed,
re-audited and turned out **not** to close anything. `.github/workflows/ci.yml` runs
`npm audit --omit=dev --audit-level=high` as a blocking step, so a new advisory fails CI rather than
riding a deploy. If you do upgrade, run `npm run test` **and** `npm run audit` afterwards — a version
bump you did not re-audit is a change you made for nothing.

## Tests

`npm run test` → **10 files, 188 tests**: `agent` 29 · `api` 36 · `boot` 4 · `chunker` 11 ·
`embedder` 11 · `github` 61 · `rateLimit` 3 · `redactor` 8 · `retriever` 8 · `safePath` 17. One file:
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
  14 defects, including one where the agent's own validation layer made every controller query
  `undefined` while the type checker and all 178 tests then existing passed, and one where the agent wrote a client
  status (`indexing`) the server never had. Both were found by *reading code back against code*, not
  by trusting a green run. The full write-up of each is in that file, plus one failure (§15) that
  turned out to be the college's gateway, not the code.
* **Left to the student, on purpose:** reading the rendered page. Indexing a real repository against
  a real Atlas cluster and looking at the result in a browser are the student's steps — see RUN
  CHECKLIST. The provider itself is now checked by running it (`server/scripts/embedding-check.mjs`),
  because that is the one layer no test suite can reach.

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
| **R5** | Rate limits; API key server-side only | `middleware/rateLimiters.ts` (30/min, 5/hour), `config/env.ts`, `app.ts` (`TRUST_PROXY_HOPS` decides which address the limiter buckets — a hop count, never `true`) | `rateLimit.test.ts` (3), `api.test.ts` |
| **R6** | `sources[]` + `toolsUsed[]` returned and rendered | `controllers/chatController.ts`, `client/src/components/AnswerCard.tsx`, `Sources.tsx` | `api.test.ts` |
| **R7** | Audit log, no secrets or PII (question truncated to 200) | `models/AuditLog.ts`, `services/auditor.ts` | `api.test.ts` (asserts `recordQuery` args incl. the error row) |
| **R8** | Minimal pinned deps, committed lockfile, no `eval` / `new Function` / dynamic `require` | three `package.json`s, one `package-lock.json` | greps in `03-SECURITY.md` §3 + `npm run audit` |
| **R9** | Refuse instead of invent | `INSUFFICIENT_CONTEXT_MESSAGE` in `services/agent.ts`, refusal rendered outside markdown | 5 tests asserting the exact string |
| **R10** | Path + URL containment, generic errors, strict CORS | `utils/safePath.ts`, `parseGitHubUrl`, `middleware/errorHandler.ts`, `app.ts` (`trust proxy` = a bounded hop count, `0` by default) | `safePath.test.ts` (17), `github.test.ts`, `api.test.ts` |
| **R11** | Zero personal data, no auth/tracking/cookies, session-scoped chat, retention documented | `client/src/api.ts` (`credentials:'omit'`), no browser storage, `client/index.html` (`robots noindex`), this README §Privacy | grep audit in `03-SECURITY.md` §3 |
| **R12** | Validate every input; no HTML sink anywhere | `middleware/validate.ts` (`REQUEST_PARTS`), `mongoSanitize`, `helmet`, `express.json({limit:'1mb'})`, `client/src/components/Markdown.tsx` (no `rehype-raw`) | `api.test.ts` (6 invalid bodies, malformed JSON, 413, `$ne`, non-hex `:id`) |
