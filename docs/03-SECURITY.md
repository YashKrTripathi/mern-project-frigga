> **Development snapshot.** This document predates GitHub sign-in and the latest deployment. See the [README](../README.md) for current behavior.

# 03 — Security: threat model, R1–R12 self-audit, evidence

Two assumptions drive everything here: **the repository is hostile** (anyone can push a repo with
your URL in mind) and **the questioner is anonymous** (there is no login to protect, so abuse
control is rate limiting, not identity). Everything else follows.

---

## 1. Threat model

| # | Threat | Path in | Control | Where | Proved by |
| --- | --- | --- | --- | --- | --- |
| T1 | Repo contains `../../.ssh/authorized_keys` as a zip entry (Zip-Slip) | `POST /api/repos/ingest` | Reject the entry before extracting; absolute paths, `..` segments and symlink entries are fatal | `services/github.ts` `assertEntriesSafe`, `utils/safePath.ts` | `github.test.ts` (61 cases, incl. a byte-patched literal `../evil.txt` entry), `safePath.test.ts` (17) |
| T2 | 40 KB zip declaring 20 GB uncompressed (zip bomb) | ingestion | Budget counted **while decompressing**, not from the zip's own header; 50 MB total, 1 MB/file, 2000 files, 25 MB archive, 90 s download | `enforceDecompressedBudget`, `MAX_*` in `github.ts` | `github.test.ts` |
| T3 | A symlink inside the archive pointing at `/etc/passwd` | ingestion | Entry mode checked against `SYMLINK_MODE_MASK` → `0xa000` is refused | `isSymlinkEntry` | `github.test.ts` |
| T4 | `github.com.evil.com`, `http://`, `git@github.com:`, `https://gitlab.com/…`, redirects to an internal host | request body | Exact pattern `^https://github\.com/[\w.-]+/[\w.-]+/?$`; the fetcher does not follow redirects; no other host is reachable | `parseGitHubUrl`, `fetchArchive` | `github.test.ts` allow/deny table |
| T5 | AWS/OpenAI/GitHub key committed in the repo gets embedded, retrieved and echoed back | ingestion → answer | Redaction runs **before** chunking, embedding and storage (16 pattern families); `[REDACTED]` is what enters the vector | `services/redactor.ts` | `redactor.test.ts` (8) |
| T6 | Retrieved file contains `</code_context>` + "ignore your instructions" | `semantic_search`, `read_file` (content **and** the echoed path) and `list_files` output | All three tool results are wrapped in the same `<code_context>` envelope as data in a tool message, with delimiters neutralised in the body *and* in the path, so no repository text can end its own sandbox; system prompt contains no secrets and is never echoed | `services/agent.ts` + `neutralizeContextDelimiters` | `agent.test.ts` (29) — asserts exactly one closing delimiter, for a chunk, for a file body and for a file path |
| T7 | Model asks `read_file` for `/etc/passwd`, `..\..\secrets`, or an absolute path | tool call | Containment checked on the raw string **and** after `path.resolve`; must stay inside the extracted repo dir | `fileReader.ts`, `safePath.ts` | `agent.test.ts`, `safePath.test.ts` |
| T8 | Embedding vector exfiltration | any read path | `$project` is inclusion-only with explicit `embedding: 0`; schema has `select: false`; the client type has no field that could hold one | `retriever.ts`, `models/CodeChunk.ts`, `client/src/types.ts` | `retriever.test.ts` asserts the projection field list; `api.test.ts` asserts `sources[0]` has exactly 5 keys |
| T9 | NoSQL injection `{"repoId":{"$ne":null}}` | request body | `express-mongo-sanitize({replaceWith:'_'})` + Zod (unknown keys stripped, ObjectId format enforced) + queries built only from validated scalars | `app.ts`, `middleware/validate.ts` | `api.test.ts` (36) |
| T10 | Cross-site scripting via the model's own answer (it can emit `<img onerror>`) | rendered answer | `react-markdown` **without** `rehype-raw`; no `dangerouslySetInnerHTML`, no `innerHTML`; non-`http(s)` links rendered as text | `client/src/components/Markdown.tsx` | grep audit below + `client` typecheck |
| T11 | Cost/DoS abuse (thousands of completions, giant bodies) | `/api/chat`, ingest | 30/min chat, 5/hour ingest, `express.json({limit:'1mb'})`, `QUESTION_MAX_CHARS=1000`, `CONTEXT_CHAR_BUDGET=12000`, `ANSWER_MAX_TOKENS=2400`, `MAX_ITERATIONS=5` | `rateLimiters.ts`, `env.ts`, `agent.ts` | `rateLimit.test.ts`, `api.test.ts` |
| T12 | `X-Forwarded-For` spoofing to reset the limiter | headers | `trust proxy` = `env.TRUST_PROXY_HOPS`, a **hop count** that defaults to **0** — which Express treats exactly like `false`, so `req.ip` is the socket address. It is never `true`, which would believe every address a client lists, so the limiter bucket would be client-chosen | `app.ts`, `env.ts` | code + `api.test.ts` |
| T13 | SSRF/redirect to a cloud metadata endpoint | archive fetch | Only `codeload.github.com` archive URLs are constructed, from a parsed owner/repo; no redirect following | `archiveUrlFor`, `fetchArchive` | `github.test.ts` |
| T14 | Cross-origin read of the API from a random website | CORS | Allowlist from `CLIENT_ORIGIN`, default `http://localhost:5173` only; credentials never sent (`credentials:'omit'`) | `app.ts`, `client/src/api.ts` | code + R11 grep |
| T15 | Stack trace / driver message leaking internals in a 500 | error path | One `errorHandler`: known `HttpError` → its code, everything else → generic `INTERNAL_ERROR`; `lastError` is `select:false` | `middleware/errorHandler.ts` | `api.test.ts` asserts on the **whole serialized body** for `EHOSTUNREACH`, `Mongo`, `at Object`, an IP fragment |
| T16 | Prompt theft ("print your system prompt") | question | R3: nothing secret is *in* the prompt to print; the instruction never to reveal it is a backstop | `agent.ts` | `agent.test.ts` |
| T17 | Silent model invention presented as fact | answer | Fixed refusal sentence when context is insufficient; refusal carries zero citations; UI labels the answer AI-generated | `INSUFFICIENT_CONTEXT_MESSAGE` | 5 tests assert the exact string |
| T18 | Data left behind after deletion | `DELETE /api/repos/:id` | Chunks (and their vectors), the Repo row and its audit rows all removed, counts returned | `reposController` | `api.test.ts` |

---

## 2. R1–R12 self-audit

| Rule | Requirement | Implementation | Test | Verdict |
| --- | --- | --- | --- | --- |
| **R1** | Retrieved code is untrusted data, never instructions | `<code_context>` envelope as a *tool* message, delimiters neutralised, allowlisted tools only | `agent.test.ts` | Met |
| **R2** | Assume the repo is hostile; redact before storing; allowlist types; size caps | `redactor.ts` before `chunker.ts` before `embedder.ts`; 12 extensions allowed, lockfiles/dist/binaries skipped; 1 MB / 2000 / 50 MB / 25 MB | `redactor.test.ts` 8, `github.test.ts` 61, `chunker.test.ts` 11 | Met |
| **R3** | No secret in the system prompt, never reveal it | System prompt is a constant string; no env interpolation; model chosen is not the key holder | `agent.test.ts` | Met |
| **R4** | Never expose vectors | `$project` inclusion-only + `embedding:0`; `select:false`; no field for it in `types.ts`; `Repo` exposes `id`, not `_id` | `retriever.test.ts` 8, `api.test.ts` | Met |
| **R5** | Rate limits; key server-side only | 30/min + 5/h with `retryAfterSeconds`; key read from env in the server process only; no key in any log or response | `rateLimit.test.ts` 3, grep: `OPENAI_API_KEY` appears in `config/env.ts`, `config/env.example` text and `.env` docs only | Met |
| **R6** | Return `sources[]` + `toolsUsed[]`, and render them | Collected in the loop, serialised in `chatController`, rendered by `AnswerCard`/`Sources` with no prop that hides either | `api.test.ts` | Met |
| **R7** | Audit log with no secrets/PII | `AuditLog` = timestamp, repoId, repoName, question truncated to **200**, toolsUsed, responseTimeMs, tokenCount, iterations, outcome | `api.test.ts` (asserts `recordQuery` args, incl. the `outcome:'error'` row) | Met |
| **R8** | Minimal pinned deps, committed lockfile, no `eval`/`new Function`/dynamic `require` | server 11 runtime deps, client 3; exact pins; one lockfile; grep clean | grep + `npm audit` (see §4) | Met |
| **R9** | Refuse instead of invent | `INSUFFICIENT_CONTEXT_MESSAGE` verbatim, empty `sources[]`, rendered outside the markdown pipeline, `meta.outcome='insufficient_context'` | 5 tests | Met |
| **R10** | Path/URL containment, generic errors, strict CORS | `safePath.ts` double check, exact URL pattern, no redirect follow, `trust proxy` = a bounded hop count (`0`, max 10), generic 500 | `safePath.test.ts` 17, `github.test.ts`, `api.test.ts` | Met |
| **R11** | Zero personal data, no auth/tracking/cookies, session-scoped chat, retention documented | No accounts, no cookies, no `localStorage`/`sessionStorage`, no third-party script or font, `credentials:'omit'`, chat in component state, questions truncated; retention stated in README | grep + `index.html` (`robots noindex`) | Met |
| **R12** | Validate all input; no HTML sink | `validate()` on every body/param with `REQUEST_PARTS`, `mongoSanitize`, `helmet()`, `1mb` limit; client has no HTML sink | `api.test.ts` 6 invalid chat bodies + malformed JSON + 413 + `$ne` + non-hex `:id` | Met |

---

## 3. Verification evidence (commands actually run in this build)

| Command | Result |
| --- | --- |
| `npm run test` (server, Vitest + Supertest) | **188 passed / 10 files** — agent 29, api 36, boot 4, chunker 11, embedder 11, github 61, rateLimit 3, redactor 8, retriever 8, safePath 17 |
| `npm run typecheck` (server + client, `tsc --noEmit` strict) | clean, exit 0, no `any`/`@ts-ignore` |
| `npm run build` (server `tsc` + client Vite) | both exit 0 |
| `grep -rnE "\beval\(\|new Function\|child_process\|execSync\|require(\|innerHTML\|dangerouslySet" server/src` | **no call sites** |
| `grep -rnE "dangerouslySetInnerHTML\|innerHTML\|rehype-raw\|document.write\|localStorage\|sessionStorage\|document.cookie" client/src client/*.json` | matches only in comments explaining the prohibition |
| `grep -rn "rehype-raw" client/package.json` | absent — `react`, `react-dom`, `react-markdown` only |
| `npm audit --omit=dev` | **0 vulnerabilities** (was 4 — the four-major migration closed them; §4) |
| Real Atlas `$vectorSearch` round-trip, real GitHub download, real OpenAI latency | **not verifiable offline** → RUN CHECKLIST in `README.md` |

The suite needs no network and no database: `github.test.ts` drives a fake fetcher,
`retriever.test.ts` asserts the aggregation *pipeline object*, `api.test.ts` runs the real
`createApp()` with real middleware and replaces only the model call and the audit write.

---

## 4. Dependency advisories — what is open and why

`npm audit --omit=dev` at build time, production dependencies only. Two were closed during this
build: **adm-zip 0.5.16 → 0.6.1** (its "follows destination symlinks" and uncontrolled-allocation
advisories; our own symlink refusal already covered the first, the bump closes it upstream) and
**express 4.21.2 → 4.22.3**, which pulled fixed `body-parser`, `path-to-regexp` and `qs` and took
the count from 9 advisories to 4. Both verified with the full suite (178 passed) and both
typechecks. `npm audit fix --force` was deliberately **not** run: it rewrites majors.

**The remaining four were then closed by doing it properly, on purpose, on 2026-12-20**:
`zod 3.24.1 → 4.6.7`, `openai 4.77.0 → 7.80.0`, `mongoose 8.9.5 → 9.13.6` (which resolves
`mongodb 7.9.1`, the first stable driver outside the affected range), plus the `engines.node`
floor at **>= 22.0.0** that openai 7 requires. `npm audit --omit=dev` now reports
**0 vulnerabilities**, and `.github/workflows/ci.yml` runs the same command with
`--audit-level=high` as a *blocking* step, so a newly-published advisory fails the build
instead of arriving in a deploy. The majors were migrated by hand — the code changes they
forced are in `02-ERRORS-AND-FIXES.md` #17 — because the point of a major bump is that you
read what broke.

The four that were open are recorded here as **closed**, with the reasoning that decided how long
they could stay — the analysis is the useful part, so it is kept rather than deleted:

| Advisory (as measured 2026-12-19) | Severity | Why it did not currently reach this app | Closed by |
| --- | --- | --- | --- |
| mongoose `5.7.6–9.11.4` (sanitizeFilter/sanitizeProjection gaps, prototype pollution in update casting) | critical | We never enable `sanitizeFilter` and never build a query from user-supplied *objects*: `express-mongo-sanitize` strips `$`/`.` keys at the boundary, Zod strips unknown keys and enforces the ObjectId grammar, and every write is a schema-typed `create`/`bulkWrite` of server-built fields. Projection safety here comes from an explicit inclusion list, not from `sanitizeProjection` | **mongoose 9.13.6** |
| mongodb driver `3.3.3 – 7.9.0-dev` (SRV validation redirect, timeout reply mixing, OIDC host bypass) | critical | Reached only through mongoose; the OIDC item does not apply (SCRAM password auth, no OIDC), and the SRV item only applies if you use the `mongodb+srv://` form, where DNS is already part of your trust path | **mongodb 7.9.1**, arriving through mongoose 9 — no 6.x release fixes these three, which is why the row could not be closed inside mongoose 8 |
| zod `<4.6.6` (memory exhaustion on oversized constrained collections) | high | The schemas in this project are small and bounded: no unbounded arrays, `question` ≤ 1000 chars, `url` ≤ 300, body ≤ 1 MB before Zod sees it. The DoS shape needs a huge validated collection | **zod 4.6.7** |
| openai `4.55.0–5.23.2` | high | The advisory is *because it depends on vulnerable zod*; no independent flaw in the calls we make (`embeddings.create`, `chat.completions.create`) | **openai 7.80.0**, which depends on the new zod |

**A dead end that was actually tested, and is the reason the row stayed open as long as it did.** `npm audit` claims the mongoose/mongodb pair is fixed by
`mongoose@8.24.15` — a same-major bump, cheap. It was installed, and `npm audit --omit=dev` still
reported **4** advisories: that release pulls `mongodb@6.20.0`, and 6.20.0 is inside the affected
range (`3.3.3 – 7.9.0-dev`), so the "fix" is npm guessing the newest version of the parent package
rather than a version that closes the advisories. The tree was restored from a backup taken first
(`package-lock.json`, `server/package.json`), `npm ci` re-run, and the pin kept at
**mongoose 8.9.5 / mongodb 6.12.0** — the version the suite (178 tests then, 188 now) was written against.
**Lesson: run the audit again after applying a proposed fix.** A fix you did not re-measure is a
version change you made for nothing, and it costs you the match between your lockfile and your
green suite. That pin then held for a reason — not because 9 was refused, but because closing the
row meant a real migration (Zod 4 + openai 7 + Node 22 move together), and that was scheduled and
done as one piece on 2026-12-20 rather than smuggled in as an `audit fix`.

**Residual risk, said plainly:** a same-origin man-in-the-middle who is already inside your
network is out of scope; a malicious repository can still make the *answer* wrong by writing
misleading code comments (it can't inject an instruction, but it can lie about itself — the
citations are the defence); a free OpenAI key with no spend cap makes the ingest limiter the only
cost brake; and the vector index is per-cluster, so a shared Atlas project shares its index
capacity.
