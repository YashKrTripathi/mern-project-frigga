# Phase 7 — Documentation, dependency hardening, final gate

**Status:** complete. `npm run build` → server `tsc` clean, client `✓ 195 modules transformed`,
`dist/index.html 0.59 kB`, `assets/index-*.css 14.45 kB (3.75 gzip)`, `assets/index-*.js 283.14 kB
(89.17 gzip)`, `✓ built in 1.40s`. `npm run test` → **178 passed / 9 files**, exit 0.
`npm run typecheck` (both workspaces) → exit 0. `npm audit --omit=dev` → 4 advisories, each
analysed in `03-SECURITY.md` §4.

_The suite is **188** now, not 178. Running the app against the college gateway afterwards found
three defects that needed tests to stay fixed (`02-ERRORS-AND-FIXES.md` #13, #14), which added
`api` 32 → 33 and `agent` 27 → 29. Making the deployment production-ready then added seven more
(#16: index creation, the duplicate-ingest guard, boot reconciliation, readiness, the two dead
knobs) — `api` 33 → 36 and a new `boot.test.ts` with 4. The 178 below is what was true at the close
of Phase 7; §4 records all three runs._

---

## 1. What this phase had to prove

Six phases of code are worth nothing to a reviewer who cannot tell whether the twelve rules are
really enforced. Phase 7 is the phase where the project has to *show* its work: documentation a
stranger can follow to a running system, a security self-audit whose every line names a test, an
honest dependency report, and a final gate that re-runs everything instead of trusting the last
green run.

Two rules made it harder than writing prose: **write facts from the code, not from memory** (every
number, file name and status in `docs/` was re-read from the source that owns it), and **do not
silence a finding** (an advisory you cannot close gets analysed, not hidden with `--force`).

## 2. Files added in this phase

```
docs/atlas-vector-search-index.json   the exact object to paste into Atlas → creates vector_index
docs/00-ARCHITECTURE.md               both pipelines, the layer contract, request lifecycle, data
                                      model, every constant, R1–R12 → file map, deployment shapes
docs/01-PROJECT-THEORY.md             why RAG is built this way: hallucination, embeddings,
                                      chunking trade-offs, HNSW + Atlas, agentic loop, citations,
                                      what is deliberately absent, how to detect degradation
docs/02-ERRORS-AND-FIXES.md           14 defects + 1 external provider failure: [SEVERITY] → root
                                      cause → fix → lesson, then "How to tell what broke" (triage)
docs/03-SECURITY.md                   18-threat model, R1–R12 self-audit with the proving test,
                                      verification evidence, dependency advisories, residual risk
docs/04-MERN-UTILIZATION.md           every MERN capability used / deliberately not used, and the
                                      price of doing vector search inside MongoDB
docs/phase7.md                        this file
README.md                             setup, the Atlas index step, RUN CHECKLIST, retention, audit
                                      step, SECURITY AUDIT TABLE (R1–R12 → file → test)
```

Also in this phase: `docs/phase6.md`'s two "dev server answers 200" lines were corrected — they
were true when measured and became stale when the dev server was stopped to release a file lock
during `npm ci`. Documentation that is not re-checked becomes a confident lie, which is the exact
failure mode `02-ERRORS-AND-FIXES.md` #4 is about.

## 3. Decisions, and the reason

**Docs were written by reading the source, and that found real errors.** `00-ARCHITECTURE.md` was
drafted from the three model files, `env.ts`, `db.ts`, `retriever.ts` and the route files rather
than from the design notes, so the constants table (800/100, 5/10/0.35, 5/4, 12000/1000, 100/4,
1536, 1 MB/2000/50 MB/25 MB/90 s, 400/20 000/160 KB, 200, 30/min + 5/hour, 5000/5) is a copy of
what the code says. Writing `04-MERN-UTILIZATION.md` forced a re-read of `REPO_STATUSES` — the
client contract bug (#4) had already been caught the same way. Prose is the cheapest reviewer
available: it fails loudly when a claim and the code disagree.

**`npm audit` was treated as a finding list, not a button.** Baseline: **9** production advisories.
Two were closable without a major, and both were taken: **adm-zip 0.5.16 → 0.6.1** (destination-
symlink following + uncontrolled allocation — our own `isSymlinkEntry` refusal already covered the
first, the bump closes it upstream) and **express 4.21.2 → 4.22.3**, which pulled repaired
`body-parser`, `path-to-regexp` and `qs`. Each bump was followed by the full suite (178 green) and
both typechecks. Result: **9 → 4**.

**`npm audit fix --force` was refused, and the refusal was tested rather than asserted.** Plain
`npm audit fix` first, as a check: it raised the count from 9 to **16** and churned pinned versions,
so `package-lock.json`, `server/package.json` and `client/package.json` were restored from backups
taken before the command and only the two targeted pins were re-applied. Then the tempting
same-major "fix" for the two criticals — `mongoose@8.24.15` — was installed and re-audited: still
**4**, because it resolves `mongodb@6.20.0`, which is inside the affected range
(`3.3.3 – 7.9.0-dev`); no 6.x release closes those advisories. Reverted to the pinned
**mongoose 8.9.5 / mongodb 6.12.0**, `npm ci`, suite green again. The remaining four advisories are
documented with exploitability analysis and a real upgrade path (mongoose 9.13.6 + driver ≥ 7.9.0
stable + zod 4 + openai ≥ 5.24, all majors, all gated on migrating the Zod 3 usage in
`middleware/validate.ts` and `config/env.ts`). Staying on the versions those tests were written
against, with the risk written down, beats a lockfile nobody re-verified.

**The self-audit names a test for every rule, or says so.** `03-SECURITY.md` §2 cites the test file
and its case count (agent 29, api 36, boot 4, chunker 11, embedder 11, github 61, rateLimit 3,
redactor 8, retriever 8, safePath 17 = **188**). Where a rule cannot be proved offline — a real Atlas
`$vectorSearch` round-trip, a real GitHub download, real OpenAI latency — it is not marked "Met"
with a fake test; it is routed to the README's RUN CHECKLIST for the human running it.

**Retention policy is written down, because R11 requires it.** No accounts, no cookies, no browser
storage; the only durable records are `Repo` rows, their `CodeChunk` rows (which *are* the vectors)
and `AuditLog` rows holding query metadata truncated to 200 characters. Nothing expires on a
schedule: `DELETE /api/repos/:id` removes all three, returns the counts, and that is the retention
boundary. Documented in the README rather than left implied.

## 4. Verification

| Gate | Command | Result |
| --- | --- | --- |
| Build | `npm run build` | server `tsc` exit 0; client `✓ built in 1.40s`, 195 modules; re-run after §16 → exit 0, `✓ built in 3.26s`, `index.html 0.80 kB`, `css 15.76 kB (3.99 gzip)`, `js 285.19 kB (89.67 gzip)` |
| Tests | `npm run test` | **178 passed / 9 files**, 4.4 s, exit 0 at Phase 7's close; re-run after the live gateway run → **181 passed / 9 files**, 7.3 s, exit 0; re-run after the production-readiness fixes (`02-ERRORS-AND-FIXES.md` §16) → **188 passed / 10 files**, exit 0 |
| Types | `npm run typecheck` (server + client) | exit 0, no `any`, no `@ts-ignore` |
| Deps | `npm audit --omit=dev` | 4 (2 critical, 2 high) — analysed, not silenced; re-measured 2026-12-20 after the four-major migration → **0 vulnerabilities** |
| No code-exec sinks | grep for `eval(`, `new Function`, `child_process`, `execSync`, dynamic `require(` in `server/src` | no call sites |
| No HTML sinks | grep for `dangerouslySetInnerHTML`, `innerHTML`, `rehype-raw`, `document.write` in `client/` | comments only |
| Client deps | `client/package.json` runtime | `react`, `react-dom`, `react-markdown` |
| Lockfile integrity | `npm ci` | succeeds from the committed `package-lock.json` |
| Boot gate (the one CI runs) | `MONGODB_URI='' OPENAI_API_KEY='' NODE_ENV=production node server/dist/index.js` | exits **1** before listening, naming the missing variable — the compiled artifact cannot serve traffic without its configuration |
| Secret not in the bundle | grep of `client/dist` for `sk-` / the Atlas password | absent (nothing was ever inlined; `VITE_API_BASE_URL` is not set at build time) |

**Live path, verified 2026-12-20 against the real services** (Atlas M0 + GitHub + the OpenAI-compatible
gateway the college provides), on the compiled production artifact, after the four-major migration:

| Live check | Result |
| --- | --- |
| `GET /api/health`, `GET /api/readyz` | 200, `environment: "production"`, `database: "connected"`; `readyz` returns 503 (not 200) when the URI is pointed at a dead host — the signal a load balancer needs |
| Atlas `$vectorSearch` | index `reposense.codechunks.vector_index` built and **READY / queryable**, 1,609 chunks embedded with `text-embedding-3-small` |
| `POST /api/chat`, answerable question | `outcome: "answered"`, `iterations: 4`, `toolsUsed: ["semantic_search","list_files","read_file"]`, cited `server/db.js:1-51`; the quoted code contained `[REDACTED]` where the repository has a real `process.env.DB_PASSWORD` — ingest-time redaction survives all the way into the answer |
| `POST /api/chat`, unanswerable question | `outcome: "insufficient_context"`, the refusal text, zero invented citations |
| Malformed input | `400 INVALID_REQUEST` for a non-ObjectId `repoId`, for a body containing `{"$ne":null}`, and for an over-length `question` — the request never reaches the model |
| Rate limiter | not hammered live on purpose (30 real model calls to prove a header); covered by `rateLimit.test.ts` and observed as `429` + `Retry-After` in the pre-production smoke run. The knobs are in `docker-compose.yml` |

**Still not verified by me:** the rendered page — I cannot see pixels, so open it and tell me what
looks wrong (the RUN CHECKLIST in `README.md` is written for exactly that read-once pass). The live
path above *is* now verified, which is a change from the first version of this paragraph: it used to
say the live path was untested because it needed credentials the student had to supply. Those
credentials arrived, the checklist was run against them, and the results are the table above.
Two things it did not cover, said plainly: the two Docker images have not been built here (the
Docker daemon was not running when this was written, so `docker compose build` is the student's
first command, not a claim I am making), and GitHub Actions has not executed `ci.yml` — no push has
run through it yet.

## 5. Errors hit in this phase

1. `[HIGH]` `npm audit fix` raised 9 vulnerabilities to 16 and rewrote pinned versions →
   restored the lockfile and both `package.json`s from backups made *before* running it, then
   re-applied only the two deliberate pins → **lesson:** back up the lockfile before any
   "automated fix", and prefer a targeted pin bump you can test to a bulk command you cannot.
2. `[HIGH]` `npm ci` failed with `EPERM: operation not permitted, unlink
   node_modules/@rollup/rollup-win32-x64-msvc\rollup.win32-x64-msvc.node` → the file was held by the
   Vite dev server started in Phase 6 → found the exact owner with
   `netstat -ano | grep ":5173.*LISTENING"` (PID 2068) and killed *that one process*, not "all node"
   → `npm ci` then succeeded → **lesson:** a locked-file error names a process, not a bug; identify
   the holder before you reach for anything broader. (Side effect: port 5173 was dead, which is why
   the Phase 6 `200` lines had to be corrected.)
3. `[MEDIUM]` `npm audit`'s suggested fix for the two criticals (`mongoose@8.24.15`) does not fix
   them — installed, re-audited, still 4 → reverted → **lesson:** re-run the audit *after* applying
   a proposed fix; npm proposes the newest parent version, not necessarily a patched one.
4. `[LOW]` `docs/phase6.md` still claimed `curl → 200` after the dev server had been stopped →
   annotated with what was measured and when → **lesson:** a verification result is a timestamped
   observation, so record the condition it was true under.
5. `[LOW]` Two tool-level slips while grepping: a pattern ending in an unescaped `$` ("trailing
   backslash") and a shell command whose *string* contained `.env`, which the harness blocks as a
   secrets file (the same rule that stops me reading it — so `.env.example` was written, never read)
   → **lesson:** re-word the search rather than work around the guard.

## 6. Project acceptance checklist (all seven phases)

| Requirement | Evidence |
| --- | --- |
| MERN only, no side vector DB | `$vectorSearch` inside the aggregation in `services/retriever.ts`; `04-MERN-UTILIZATION.md` §1 |
| Ingestion pipeline end-to-end | URL → validate → download → safe extract → allowlist → redact → chunk → embed → store (`00-ARCHITECTURE.md` §Pipeline 1) |
| Agentic query with 3 tools, ≤5 iterations, `[N]` citations | `services/agent.ts`, `agent.test.ts` (29) |
| `{answer, sources[], toolsUsed[]}` rendered | `AnswerCard` + `Sources`, `api.test.ts` |
| Vectors never leave the server | `$project` + `select:false` + `types.ts`, `retriever.test.ts` |
| Hostile-archive defence | Zip-Slip/symlink/bomb/URL tests in `github.test.ts` (61) + `safePath.test.ts` (17) |
| Secrets redacted before storage | `redactor.ts`, `redactor.test.ts` (8) |
| Rate limits + generic errors + strict CORS | `rateLimiters.ts`, `errorHandler.ts`, `app.ts`, `api.test.ts` (33) |
| Audit log with no PII beyond a 200-char question | `models/AuditLog.ts`, `auditor.ts` |
| Refusal instead of invention | `INSUFFICIENT_CONTEXT_MESSAGE`, 5 exact-string tests |
| Pinned deps, committed lockfile, no `eval` | three `package.json`s, one `package-lock.json`, greps in `03-SECURITY.md` §3 |
| Docs a stranger can run the project from | `README.md` + `docs/00`–`04` + `phase1`–`7` |
| Everything verified, not asserted | §4 above, including the live run; the four advisories that were open are closed and recorded in `03-SECURITY.md` §4 |

The RUN CHECKLIST in `README.md` has now been walked end to end with real credentials (see the live
table in §4). What is genuinely left for the student, because only their machine and their accounts
can do it: build and run the two images (`docker compose up`, first command in the deploy steps in
`README.md`), watch the first Actions run on GitHub, delete the stale `failed` repository row left
behind by an early bad URL, and read the rendered page once.
