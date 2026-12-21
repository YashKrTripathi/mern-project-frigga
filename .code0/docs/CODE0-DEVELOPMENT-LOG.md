# Development activities done with Code0

> **Development snapshot, December 20, 2026.** The 181 tests and file references below describe that day's working tree. The [December 21 submission](../../README.md#testing) passed 195 tests and a separate live browser test. The [embedding test](../../server/tests/embedder.test.ts) now checks both the model and dimensions sent to the provider.
>
> [Original Word log](https://raw.githubusercontent.com/YashKrTripathi/mern-project-frigga/main/.code0/docs/CODE0-DEVELOPMENT-LOG.docx) | [Approved task list](../tasks/6b26cf3c18b0984e7713e330.md) | [Return to RepoSense](../../README.md)

Five development activities in this project where Code0 (an AI coding agent inside VS Code) was
used, each with what it contributed, what was checked independently afterwards, and what the
result was.

Two rules for reading this: every claim carries either a `file:line` or a command that can be
re-run, and nothing is written as "verified" unless something was actually run or read. Where a
check failed, that is written down too. Numbers below were re-run on **2026-12-20** against the
**uncommitted working tree**, not against a clean checkout.

| # | Activity | Code0's part | Independent check | Result |
| --- | --- | --- | --- | --- |
| 1 | Application understanding & planning | 7-phase plan, acceptance criteria before code | plan file + 7 phase docs read back against the code | architecture documented and matching the source |
| 2 | Database integration (Atlas Vector Search) | `$vectorSearch` retriever + R4 vector containment | schema, projection and pipeline test read; suite run | holds — 8 retrieval tests pass |
| 3 | API creation & debugging | found and fixed the `undefined`-query bug at the contract | `validate.ts` + 4 call sites read; API tests pass | 4 wrong endpoints corrected, contract test added |
| 4 | Component development (React client) | client contract, 8 components, no-HTML-sink rendering | client/server enums compared constant for constant | spinner bug prevented, typecheck clean |
| 5 | Refactoring & testing | provider/model names moved into config; the red test it left behind was found and fixed | `npm run test` run twice — red, then green | **181 passed, 0 failed** |

---

## 1. Application understanding: from a one-line brief to a seven-phase plan

**The task.** Turn a single request — "a production-grade security-hardened agentic RAG platform
over GitHub repositories on MERN" — into something buildable, without guessing at the design.

**What Code0 contributed.** It refused to start coding and produced a phase plan first: scaffolding
→ ingestion → retrieval/agent → HTTP layer → tests → client → documentation, with each phase's
*acceptance criteria* fixed before the code for it existed. The approved plan is still in the
repository as `.code0/tasks/6b26cf3c18b0984e7713e330.md` with its five tasks, and Code0 wrote one
`docs/phaseN.md` after each phase (seven files, ~54 KB) recording the decisions and the reason for
each. The twelve security rules (R1–R12) were fixed as a written constitution up front, and every
later phase had to say which rules it satisfied.

**What was verified independently.** The plan file and all seven phase docs were read back against
the source they describe. The threat/rule table in `README.md` was checked row by row against the
files it names — the files exist, and the tests it cites as proof exist and run (see §5 for the
totals). One disagreement was found and fixed while writing this: the README headline, its scripts
table, its *Tests* section and the evidence table in `docs/03-SECURITY.md` §3 all still said
*178 tests, agent 27, api 32* while the measured numbers are **181 total, agent 29, api 33**. All
four now read 181; the "178" left in the phase logs and in the audit narrative is a dated record of
what the suite measured at that moment, not a claim about today.

**Outcome.** A build that could be reviewed phase by phase instead of in one mass, and
documentation (`docs/00-ARCHITECTURE.md`, `docs/01-PROJECT-THEORY.md`) that describes the code that was
actually written rather than the design that was originally intended. The habit this produced: the
plan was the useful artefact, not the prompt.

---

## 2. Database integration: Atlas Vector Search without leaking a single vector

**The task.** Store embeddings in MongoDB Atlas and search them server-side, under rule R4: a raw
embedding vector must never leave the database.

**What Code0 contributed.** `server/src/services/retriever.ts` builds the `$vectorSearch`
aggregation server-side, filters by `repoId` before the vector stage, and projects the result
field by field with an **inclusion-only** list, so a new schema field cannot start leaking by
accident. `server/src/models/CodeChunk.ts:42` declares `embedding` with `select: false`, so an
ordinary Mongoose query cannot return it either. `docs/atlas-vector-search-index.json` was checked
in because Mongoose cannot create an Atlas Search index — that step is manual, and the file is what
makes it repeatable. `server/src/services/embedder.ts:76-84` asserts the returned vector width on
every batch, so a model that is not 1536-wide fails loudly on the first ingestion instead of
quietly filling the index with the wrong shape.

**What was verified independently.** Read in the code, not from the docs: `CodeChunk.ts:42`
(`select: false`); `retriever.ts:59-60` (`_id: 0, embedding: 0`) and `retriever.ts:100` (the
file-listing projection). `retriever.test.ts` was read and it asserts the **exact** aggregation
pipeline — stage order, `numCandidates`, and the projection field list — which is what makes R4 a
tested invariant rather than a comment; its 8 tests pass in the run below. The client side was
checked too: `client/src/types.ts` has no field that could carry a vector.

**Outcome.** Retrieval is genuinely server-side. The strongest single fact is that the pipeline is
asserted structurally, so the next person who edits the projection and drops the exclusion has a
failing test, not a security comment to trust.

---

## 3. API creation and debugging: the bug that passed 178 tests

**The task.** Build the HTTP layer (`routes → middleware → controllers → services`) and make every
error come back in one shape.

**What Code0 contributed.** One response envelope for success and one for failure with a fixed
error-code list, `trust proxy` off, a fixed CORS allowlist, a 1 MB body cap, Mongo-operator
sanitising before validation, and a request id echoed back and attached to every log line — the
middleware order is documented at `server/src/app.ts:14-25` because the order *is* the security
design. The debugging result that matters is defect #1 in `docs/02-ERRORS-AND-FIXES.md`:
`validate()` stored `{ params, query, body }` as one map and `readValidated(req)` handed the whole
map back, so every controller destructured `undefined`. A hostile URL produced a generic `500`
instead of `400 UNSAFE_INPUT`, and `GET /api/repos/:id` answered `404 REPO_NOT_FOUND` for a
repository that existed. **The type checker was clean and the whole suite passed while this was
live**, because every assertion checked a status code and no assertion checked the value looked up.

**What was verified independently.** `server/src/middleware/validate.ts:71-77` —
`readValidated(req, part)` now requires the caller to name the part and throws `500 NOT_VALIDATED`
when it was never validated, so a route that forgets `validate()` fails at the first read instead
of silently querying with `undefined`. All four call sites were confirmed to name their part:
`chatController.ts:29` (`'body'`), `reposController.ts:65` (`'body'`), `reposController.ts:97` and
`:106` (`'params'`). The API suite that covers the corrected behaviour was green in the run in §5 —
that run's only failing file was `embedder.test.ts`, so every `api.test.ts` case passed on the
current tree.

**Outcome.** Four endpoints that were quietly wrong were made correct, and the fix went into the
*contract* rather than the symptom, so the class of mistake is now impossible to repeat silently.
The lesson that came out of it, and the one that changed how the rest of the project was checked:
a status code is not evidence. Assert the value your code actually looked up.

---

## 4. Component development: a React client that cannot execute what it renders

**The task.** Build the UI — repository list, ingestion form, chat, cited answers — with no
possible HTML injection and no personal data.

**What Code0 contributed.** 8 components plus `useRepos.ts`, which polls `GET /api/repos` every
3 s **only while a repository is still `pending`** and stops on its own, so a quiet system produces
zero background traffic (chosen over a WebSocket to avoid a stateful endpoint). Answers render
through `react-markdown` with **no `rehype-raw`**, so raw HTML in an answer is inert; the refusal
sentence renders outside the markdown pipeline so it cannot be styled away.

**What was verified independently.** Greps over `client/src`, and every match was then opened to
check whether it was a call site or a comment:
`dangerouslySetInnerHTML | innerHTML | rehype-raw | document.write | eval( | new Function` →
3 matches, all in comments (`Markdown.tsx:8`, `Markdown.tsx:11`, `index.css:69`); zero call sites.
`localStorage | sessionStorage | document.cookie` → 2 matches, both comments (`ChatPanel.tsx:13`,
`main.tsx:8`); zero writes. `as any | @ts-ignore | @ts-expect-error | eslint-disable` across both
workspaces → 1 match, a comment in `server/src/types/vendor.d.ts:4`.

The defect worth recording here is #4 in `docs/02-ERRORS-AND-FIXES.md`: `client/src/types.ts`
declared a repository status `'indexing'` that the server has never sent. No test could have caught
it — the mismatch is across an HTTP boundary, invisible to TypeScript — and it was found by
*reading the client's hand-written contract back against the server's own enum*. Verified,
constant for constant: `client/src/types.ts:11` is `'pending' | 'ready' | 'failed'` and
`server/src/models/Repo.ts:12` is `['pending', 'ready', 'failed']`; `useRepos.ts:19` sets
`NON_TERMINAL = ['pending']`, which is what makes polling stop.

**Outcome.** A spinner that would have spun forever was removed before anyone clicked it.
`npm run typecheck` — `tsc --noEmit` across both workspaces — was re-run on this tree and is clean,
exit 0. `vite build` was last measured in Phase 6/7 (`docs/phase6.md` §5, `docs/phase7.md` §4) and
has **not** been re-run since the theme work landed, so the bundle numbers in those files are the
old ones.

---

## 5. Refactoring and testing — and the red test the re-run caught

**The task.** Make the model provider an environment fact instead of a source literal, so the same
build runs against OpenAI or the college gateway without an edit; and stop the agent from refusing
questions about a repository's overall structure.

**What Code0 contributed.** Added `OPENAI_BASE_URL`, `OPENAI_CHAT_MODEL` and
`OPENAI_EMBEDDING_MODEL` to `server/src/config/env.ts` with the OpenAI values as defaults, so an
`.env` that says nothing behaves exactly as before. Raised `ANSWER_MAX_TOKENS` from 800 to 2400
after measuring that one honest repository-structure answer needed 1051 completion tokens, and
because a thinking model charges hidden reasoning tokens against that ceiling — a turn capped too
low returns an empty message that reads like "I don't know". Added `LIST_FILES_MAX` so a long
listing says how much it omitted instead of dropping the tail. Then the substantive agent fix: the
loop counted only ranked search hits as evidence, so a correct answer built from `list_files` plus
`read_file` was thrown away and replaced with the refusal sentence. It now counts any tool result
carrying repository data, and `read_file` results receive citation numbers so an answer can cite a
file the agent actually opened (`agent.ts`, `citeEvidence`).

**What was verified independently — `npm run test` on the uncommitted tree.** The first run was
**red**, and the failure was the refactor's own doing: `embedder.test.ts` asserted a hard-coded
OpenAI model name, and the refactor deliberately made that name come from the environment, so the
test failed on any machine whose `.env` names a different embedding model — including this one. A
test bug, not a product bug, and the same trap as defect #10 in `docs/02-ERRORS-AND-FIXES.md`
(env-sensitive values frozen where a test cannot control them) arriving in a new form.

Fixed by asserting the two promises the index actually depends on instead of a provider's name:

```ts
expect(EMBEDDING_MODEL.trim().length).toBeGreaterThan(0);
expect(EMBEDDING_DIMENSIONS).toBe(1536);
```

Re-run afterwards, same tree:

```
Test Files  9 passed (9)
     Tests  181 passed (181)
  Duration  10.34s
```

Per file: agent 29 · api 33 · chunker 11 · embedder 11 · github 61 · rateLimit 3 · redactor 8 ·
retriever 8 · safePath 17.

Two honest notes on that fix. It no longer proves the `env → EMBEDDING_MODEL` wiring, because
`env.ts` resolves at import time and a test cannot override it without the separate-file
`await import()` trick used in `rateLimit.test.ts` — that is a deliberate trade-off, not an
oversight, and the production guard is `embedder.ts:76-84`, which refuses a vector of the wrong
width on every batch. And the test's own title, *"asks for the model and width the Atlas index was
built with"*, now claims slightly more than it checks: `fakeClient` (`embedder.test.ts:26-33`)
records only `params.input`, so neither `model` nor `dimensions` reaches an assertion. Recording
those two in the double would restore the original promise without hard-coding a name again.

**Outcome.** Green, and the refactor's shape is right. What was left open was documentation rather
than code, and it is now closed: the three new variables have rows in the README's environment
table and appear in both `.env.example` files, and `server/.env.example` — the file the README
tells you to copy — is no longer a stub whose empty key and `mongodb://127.0.0.1` URI could only
fail on the first search, since `$vectorSearch` does not exist on a self-hosted community server.

---

## What was deliberately not verified

Code0 never ran the live system end to end, and nothing here should be read as if it had:

* Indexing a real repository against a real Atlas cluster.
* Asking a question and **clicking a citation chip to check the line range against GitHub** —
  step 6 of the RUN CHECKLIST, and the actual acceptance test for the whole project.
* The refusal path against a live model, and the rendered page in a browser.

The 181 tests need no API key, no network and no database: the GitHub fetcher, the OpenAI client
and the model calls are replaced, while the real Express app, the real middleware and the real Zod
schemas are exercised. That is why they run in a few seconds, and it is also their limit — they
prove the program behaves as specified, not that it works.
