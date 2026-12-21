> **Development snapshot.** This document predates GitHub sign-in and the latest deployment. See the [README](../README.md) for current behavior.

# 02 — Errors and fixes

Every real defect hit while building this project, in the order it appeared. Format:
**[SEVERITY] Error → Root Cause → Fix → Lesson.** Nothing here is a hypothetical; each one was
produced by a build, a test or a review, and each fix was verified by re-running something.
Entries 1–12 are defects in this repository's code; #15 is not a defect and is marked `EXTERNAL`.
At the end: **How to tell what broke**, the triage order that tells you which of the two you have.

---

### 1. [HIGH] The API lied: every controller queried with `undefined`

**Error.** `POST /api/repos/ingest` with a hostile URL returned a generic `500 INTERNAL_ERROR`
instead of `400 UNSAFE_INPUT`, and `GET /api/repos/:id` answered `404 REPO_NOT_FOUND` for a
repository that existed in the database.

**Root Cause.** `validate()` stored the parsed request as one map `{ params, query, body }` and
`readValidated(req)` handed the *whole map* back; each controller destructured it as if it were a
single part, so `url`, `repoId` and `id` were all `undefined`. `Repo.findById(undefined)` returns
`null`, which the handler reported as a tidy 404 — a wrong answer that looks like a correct one.
Every status-code-only assertion in the suite passed while this was broken.

**Fix.** At the contract, not the symptom: `readValidated(req, part)` now *requires* the caller
to name the part and throws `500 NOT_VALIDATED` when that part was never validated, so a route
that forgets `validate()` fails loudly at the first read. All four call sites updated. Added the
`handlers query with the values the client named` block, which asserts
`toHaveBeenCalledWith(String(id))` — it fails on the old code. No assertion weakened, no `as any`.

**Lesson.** Assert the value your code actually looked up, not only the status code. A 404 is
not evidence you searched for the right thing.

---

### 2. [HIGH] The Zip-Slip test could not express the attack

**Error.** The first Zip-Slip test built an entry named `../evil.txt`, extracted it, and asserted
the file had escaped — it got `evil.txt` in place and the test passed without ever testing the
escape.

**Root Cause.** `adm-zip` normalises entry names when it *writes* an archive, so the malicious
name cannot be constructed with the same library that the defence is defending against. A test
fixture that sanitises its own payload is a test of the fixture.

**Fix.** Byte-patched the archive's central directory in place, same length so the offsets stay
valid, injecting a literal `../` name. `github.test.ts` now contains a real escaping entry, and
the assertion that it is refused is a real assertion.

**Lesson.** When the fixture and the vulnerability share a code path, verify the fixture — read
the bytes of the file you built before trusting the test that reads it.

---

### 3. [HIGH] An unlisted tool name hung the agent loop

**Error.** With a tool call whose name was not on the allowlist, the model called again and
again until the iteration budget ran out.

**Root Cause.** The loop `continue`d past a disallowed call without appending a `tool` message,
so the model's own history contained a request with no reply. Models re-issue unanswered tool
calls; the loop was not wrong about the policy, it was silent about it.

**Fix.** Every tool call gets a reply, refusals included — a `tool` message saying the tool is
not available. Covered by a test that asserts the loop ends in the refusal sentence in ≤5
iterations.

**Lesson.** In an agent loop, a refusal is a *message*, not an absence of one.

---

### 4. [HIGH] The client waited for a status the server never sends

**Error.** Found while writing `docs/phase6.md`, not by a test: `client/src/types.ts` declared
`RepoStatus = 'pending' | 'indexing' | 'ready' | 'failed'`. `REPO_STATUSES` in
`server/src/models/Repo.ts` is `['pending','ready','failed']` and the ingester only ever writes
`pending → ready | failed` (progress is a log line, never a status).

**Root Cause.** A hand-written client contract is a *claim* about the server, written from
memory of a design rather than from the code. TypeScript cannot see across the HTTP boundary, so
the compiler was structurally incapable of catching this.

**Fix.** The client now names the same three states, `StatusBadge` lost its invented row,
`NON_TERMINAL = ['pending']` so polling stops correctly, and the copy says "still queued".
Rebuilt: `✓ built in 1.27s`, exit 0.

**Lesson.** Read a hand-written client contract back against the server's own enum, constant for
constant. A state the UI waits for that the server never sends is a spinner that never stops.

---

### 5. [MEDIUM] A 1.1 MB body was reported as a JSON syntax error

**Error.** `express.json({ limit: '1mb' })` rejected an oversized payload and the API answered
`400 INVALID_JSON`.

**Root Cause.** The error handler classified *any* body-parser error as a syntax problem. The
correct signal is `err.type === 'entity.too.large'` (or status 413), which was never checked.

**Fix.** Split the predicates: `isPayloadTooLarge` (type or 413) → `413 PAYLOAD_TOO_LARGE`,
`isBodyParseError` → `400 INVALID_JSON`. Both are now contract tests.

**Lesson.** Two different client mistakes deserve two different statuses; a client that is told
"your JSON is broken" will go looking for a missing comma instead of a smaller body.

---

### 6. [MEDIUM] `read_file` checked the path after normalising it

**Error.** A path like `a/../../etc/passwd` passed the lexical containment test.

**Root Cause.** The check ran on the string before `path.resolve`, so the `..` segments were
still literal text and looked like an ordinary relative path.

**Fix.** Containment is checked on the **raw string** *and* on the result of `safeResolveInside`
(`utils/safePath.ts`), and the resolved path must still be inside the extracted repository
directory. `escapesDirectory` covers both forms.

**Lesson.** Never validate a path in one normalisation only — validate before and after, because
the attacker controls which normalisation your check runs in.

---

### 7. [MEDIUM] Chunk `endLine` was off by one

**Error.** The last chunk of a file reported the line *after* its last character.

**Root Cause.** The split arithmetic advanced a line cursor past the final newline.

**Fix.** Index the line starts once and take the line containing the chunk's last character.
Line numbers are the citation, so this was a correctness bug in the product's main promise, not a
rounding detail.

**Lesson.** Any number a user can click must have its own test.

---

### 8. [MEDIUM] Chunk overlap could overflow the budget

**Error.** With overlap, a chunk could reach 900 characters instead of 800.

**Root Cause.** The overlap was appended *before* the size check.

**Fix.** Clamp the overlap to the remaining budget.

**Lesson.** Two independently reasonable rules (size limit, overlap) need one combined test,
because the bug lives in their interaction.

---

### 9. [LOW] Mock leftovers made tests order-dependent

**Error.** A chunk count changed depending on which test ran before it; a leftover
`mockImplementation` answered the next test's `findById`.

**Root Cause.** `vi.clearAllMocks()` erases call history but leaves implementations and queued
`mockResolvedValueOnce` values in place.

**Fix.** `vi.restoreAllMocks()` in the API tests' `beforeEach`, `vi.resetAllMocks()` in the agent
tests, and a written rule at the top of each file saying which one and why.

**Lesson.** `clear` ≠ `reset` ≠ `restore`. Pick deliberately; a flaky test that happens to pass
today is a false test tomorrow.

---

### 10. [LOW] Env-sensitive modules frozen at import time

**Error.** A test overrode an environment variable, imported the module, and still saw the old
rate limit.

**Root Cause.** `env.ts` validates at import time and `rateLimiters.ts` builds its limiters at
import time; a static top-level `import` resolves before the override.

**Fix.** Top-level `await import()` *after* setting the override, and one limiter per test file —
the limiters are module-level singletons, so counters are shared by everything in a file.
`rateLimit.test.ts` tells one sequential story per limiter (`400 → 200 → 429`).

**Lesson.** A rate limiter is *state*, so its test must be a sequence, not a snapshot.

---

### 11. [LOW] TypeScript-side friction, all real, all fixed properly

* `App.tsx` re-exported a component it did not render → deleted. **Delete the export you added
  "for symmetry";** unused surface area is how dead code survives a refactor.
* `String(n).toLocaleString('en-US')` → `TS2554`. A string has no locale-aware `toLocaleString`;
  call it on the number.
* A `KeyboardEvent<HTMLTextAreaElement>` handed to a `FormEvent<HTMLFormElement>` handler →
  shared logic moved into `ask()`, both handlers now only `preventDefault()` and call it.
  Handlers are thin adapters over one function.
* `count={cond ? n : undefined}` under `exactOptionalPropertyTypes` → the prop is declared
  `count?: number | undefined`. With that flag on, an optional prop that may receive `undefined`
  must say so.
* `React.ReactNode` referenced with no React namespace import (would break under
  `verbatimModuleSyntax`) → `import type { ReactNode }`.

**Lesson.** No `@ts-ignore`, no `as any`, no widening the config. Each error above was a real
mistake the compiler was correctly complaining about.

---

### 12. [LOW] Tooling, not code

* A test fixture contained a stray NUL byte and failed with a message blaming an unrelated
  assertion. Repaired the file in place and re-ran.
* A dev server backgrounded behind `| tail -20` produced an empty log (pipe buffering).
  Re-run unbuffered.
* **Not a bug, but the most misleading moment of the build:** the type checker and 178 tests all
  passing while bug #1 was live. Green is not proof of correctness; it only proves the things you
  actually asserted.

---

_Entries 13–15 came from **running** the app against the college gateway, the one layer of this
project no test suite can reach. Same standard as the rest: what was seen, what it actually was, what
was changed (for #15, what the app already does about it), and what proves the claim._

---

### 13. [HIGH] Every ingestion failure looked like the same sentence

**Error.** A repository whose indexing died for three unrelated reasons — the provider rate-limiting,
a model name that does not exist, a 502 from the college gateway — showed the same line in the UI:
`Ingestion failed.` The failure was undiagnosable from the product; you had to go read server logs.

**Root Cause.** Two separate things, one of them a Mongoose default:

1. `lastError` is declared `select: false` in `server/src/models/Repo.ts`, which means Mongoose
   **omits the field from every query unless you ask for it**. Neither repository read asked, so the
   documents arrived without `lastError`, `publicRepo()` fell through to its
   `?? 'Ingestion failed.'` placeholder, and the real reason was invisible even though it was sitting
   in the database the whole time. `select: false` is a projection default, not a type — the field is
   still there, still saved, still `undefined` on read.
2. The string that *was* stored came from the provider. Showing a raw upstream error body in a browser
   is exactly what R10 forbids (it can carry infrastructure detail), so "just remove `select: false`"
   would have traded one bug for a leak.

**Fix.** Both reads now ask for the field — `Repo.find().select('+lastError')…` in
`listReposHandler` and `Repo.findById(id).select('+lastError')` in `repoStatusHandler` — and
`embedder.ts` no longer stores the provider's words: it stores a sentence written for a human who has
to act on it, naming the two things that distinguish the cases:

```
Embedding failed while indexing: the provider answered HTTP 502 from model "unisync-embedding". Try again in a minute.
```

The HTTP status separates "busy / rate-limited" from "your key was refused", and the model name
separates "the gateway is broken" from "`.env` names a model this key cannot use". The provider's own
body is still never forwarded (`embedder.test.ts` asserts the message does not contain the upstream
text). `lastError` itself stays out of every response — the client reads `repo.error`, and a test
asserts `repo.lastError` is absent.

Client side, the copy was status-blind in a second way: the chat panel promised "indexing is in
progress" for a repository that had already failed, and a success notice stayed on screen after the
row had moved on. The panel now takes the status into account (`helpText(status, length)` in
`ChatPanel.tsx` says what the badge actually means, including *questions are refused until it is
indexed again*), and the ingest notice is retired as soon as its row leaves `pending`
(`noticeRepoId` + one effect in `App.tsx`) — the row is the authoritative copy, so nothing gets to
contradict it.

**Fix proved by.** A regression test in `api.test.ts` ("sends the stored failure reason instead of a
generic one") that fails on the old code: it hands the route a `failed` repo with a `lastError`
mentioning HTTP 502 and asserts `repo.error` contains `HTTP 502` and `repo.lastError` is undefined.

**Lesson.** A field the schema hides is a field you must *name* to read — when you add a column that
matters to the UI, add the read that asks for it and the test that proves it arrived. And an error
string shown to a user is copy you write, not text you forward.

---

### 14. [MEDIUM] The test doubles lied about the shape of a Mongoose Query

**Error.** After the fix above, five tests failed at once with `expected 200 "OK", got 500` — four in
`api.test.ts`, one in `rateLimit.test.ts`. The server was fine; `npm run typecheck` was clean and the
routes worked by hand.

**Root Cause.** The stubs returned a plain `async () => doc`. A real Mongoose Query is **both chainable
and awaitable**; a promise is only awaitable. The moment a handler added `.select('+lastError')`, the
stub's return value had no `.select`, the controller threw, and the error handler answered 500. So the
tests reported a server bug that did not exist, and the first plausible suspect was the code I had just
changed — which is the worst property a broken test can have.

**Fix.** One file, `server/tests/queryDouble.ts`: a `QueryDouble<T>` that is a `PromiseLike<T>` with
`select/sort/limit` returning itself and `lean()` returning the promise — the shape a Query actually
has. `findRepo`, `findRepos`, `findNoPendingIngest` and the `rateLimit` `beforeAll` now build doubles
with it. The casts at the call sites are `as unknown as typeof Repo.findById`, which is a mock matching
a *different implementation* of the same signature, not an escape hatch around an error; the reason is
written next to each one. The file is not named `*.test.ts`, so vitest never collects it as a suite.

Verified: `npx vitest run tests/api.test.ts tests/rateLimit.test.ts tests/embedder.test.ts` → 3 files,
47 tests passed; then the full suite → **9 files, 181 tests passed**, `npm run typecheck` clean.

**Lesson.** When a green suite turns red in files you did not touch, read the *stub* before reading the
production code. A double must match the shape of the thing it replaces, not just its return value —
otherwise it fails as soon as the code gets better.

---

### 15. [EXTERNAL] The embedding 502 — the one failure this repo cannot fix

This is not a defect. It is recorded here because it is the only failure in the project that no
amount of correct code can resolve, and because knowing *that* — instead of editing code for two
hours — is the useful skill.

**Symptom.** Every ingestion ends `failed`. The stored reason is
`Embedding failed while indexing: the provider answered HTTP 502 from model "unisync-embedding"`.
Asking a question about an already-indexed repository still works, because chat and embeddings are
different routes on the same gateway.

**What was measured** (`node server/scripts/embedding-check.mjs`, 2026-12-20, all requests one minute
apart with the same key):

| Request | Result |
| --- | --- |
| `GET /v1/models` | **200** — the list contains both `HINDVI` and `unisync-embedding` |
| `POST /v1/chat/completions` with `HINDVI` | **200** — response id `chatcmpl-9e815cbc7d763933` |
| `POST /v1/embeddings`, four shapes (string or array input × with or without `dimensions: 1536`) | **502** `{"error":{"message":"Invalid or unavailable embedding response","type":"upstream_error","code":502}}` |

**What that rules out, row by row.** 200 on `/models` rules out a revoked key and a wrong base URL.
200 on chat rules out the key's permissions and the network path. `type: "upstream_error"` with
`code: 502` is the *gateway* saying its own backend let it down — a client mistake answers 400, 401
or 404, never 502. All four request shapes failing identically rules out `dimensions` and the
string-vs-array form, which were the two hypotheses worth testing in our own code; if the
no-`dimensions` line had been the one that returned 200, the fix would have been in `embedder.ts`.
What is left is the embedding upstream at the college.

**What the app does while it is down, and why each part matters.** `embedder.ts` tries four times in
total (`EMBEDDING_MAX_RETRIES = 4`), backing off 400 ms → 800 ms → 1600 ms, and only for statuses
worth retrying (a 502 is often a busy upstream; a 401 is not retried at all); the reason is written to
`lastError` so the failure outlives the process that saw it; the row is marked `failed`, which is
*terminal* — the client stops polling instead of spinning forever, and questions against that
repository are refused rather than answered from an empty index. That last point is a product
decision: a repository with no vectors must never be able to produce a confident answer.

**Report to send the college** (copy from here; it contains no key, no header and no internal paths):

> Our OpenAI-compatible gateway at `https://unisyncai.dypiu.ac.in:443/v1` rejects `POST /embeddings`
> with `502 {"error":{"message":"Invalid or unavailable embedding response","type":"upstream_error",
> "code":502}}` for model `unisync-embedding`. We get this for every request shape we tried, on the
> same key and within the same minute in which `GET /models` returned 200 (listing `unisync-embedding`
> and `HINDVI`) and `POST /chat/completions` with `HINDVI` returned 200, response id
> `chatcmpl-9e815cbc7d763933`. So the key, its permissions and the network look fine, and only the
> embedding route is failing. Two questions: is `unisync-embedding` currently pointed at a live
> backend, and does it accept an explicit `dimensions: 1536` (our Atlas `$vectorSearch` index is
> built at 1536, so we also need to know the width this model returns)?

**Lesson.** Triangulate before you edit. Two endpoints on the same key, one minute apart, converted
"our code is broken" into "their one route is down" — and the app's job then stops being to fix it and
becomes to *report it precisely* and stay honest while it is broken.

---

### 16. [HIGH] Five guarantees that were written down but never enforced

Added after the college build was finished, when the question was "what stops this from working in
production?" The answer was not missing architecture — the layering, the redaction order and the
refusal path were already right. It was five places where a rule existed in a schema, a comment or a
`README` line, and no code carried it out. Each is a real failure you only see with two users or one
restart.

**a. The indexes did not exist.** `config/db.ts` connects with `autoIndex: false` (correct for
production), and nothing ever asked for the indexes the schemas declare. So the `{ url, status }`
guard, the `repoId` lookup `semantic_search` depends on, and the `{ timestamp: -1 }` audit sort were
wishes: small collections ran fine, and the first real one would start collecting slow queries and
duplicate rows. **Fix:** `ensureIndexes()` (`config/db.ts`) runs from `index.ts` before `listen()`,
calling `createIndexes()` per model. It deliberately never calls `syncIndexes()`/`cleanIndexes()` —
those *drop* every index the schema does not mention, which here means the hand-built Atlas
`vector_index`, i.e. they would switch search off while looking like routine maintenance. A failure
to create is logged with the fix in the message and the API still boots: a weaker guarantee beats no
service, and the log line names `db.repos.getIndexes()`.

**b. Two submits could ingest the same repository twice.** `findOne({url, status:'pending'})` then
`save()` is two round trips, so two requests arriving together both saw "no pending row" and both
started a download + extract + embed of the same repo. **Fix:** the partial unique index
`{ url:1, status:1 } where status='pending'`, plus catching the duplicate key on `save()` and
returning the *same* 400/`ALREADY_INGESTING` sentence as the pre-check, so a client never sees two
wordings for one situation. The catch is `if (!isDuplicateKeyError(error)) throw error;` — narrow, so
a driver failure (authorisation, a downed cluster) is still a 500 and never disguised as "already
ingesting". Two tests pin both directions.

**c. A restart left rows `pending` forever.** Ingestion runs in-process; if the process dies
mid-`pending`, nothing is coming back for that row and the browser polls it until the tab is closed.
**Fix:** `reconcileInterruptedIngestion()` at boot sets `{status:'failed'}` plus
`lastError: INTERRUPTED_BY_RESTART_MESSAGE` in the *same* `$set` — `lastError` is `select: false`, so
a `$set` without it would produce a failed row with no reason, which is §13 again in a new costume.
Only `pending` rows are touched: a `ready` row belongs to someone's screen.

**d. `GET /api/health` answered 200 with `database: "disconnected"`.** Honest for a human reading
JSON, wrong for a load balancer: it keeps sending traffic to a process that cannot serve any
request. **Fix:** `/api/health` stays exactly as it was (it is *liveness* — "the process is up", and
the test asserting `database:'disconnected'` at 200 stayed green on purpose), and `GET /api/readyz`
is the new *readiness* check: `200 {ready:true, database:'connected'}` or **503**
`{ready:false, database:'disconnected'}`. 503, not 500: a 5xx that looks like a crash makes some
orchestrators restart a process that is fine, when what is needed is to pause traffic.

**e. Two knobs that did nothing.** `MAX_INGEST_MS = 15 min` was documented in `phase2.md` and read by
no code — now `assertWithinDeadline(deadline, stage)` is checked *between* operations (never as an
`AbortSignal` across the run, which would half-write a chunk batch and then pretend the batch was
atomic). And the limiter needed a `trust proxy` answer: `0` (the default) is right for
`npm run dev`, wrong behind nginx, where every user on the internet shares one bucket. **Fix:**
`env.TRUST_PROXY_HOPS`, coerced and bounded `0..10`, never `true` — `true` trusts every address a
client lists, so the limiter's key becomes client-chosen. Express treats `0` exactly like `false`, so
nothing changes until a proxy is really there.

**Verified.** `npm run typecheck` clean; `npm run test` → **10 files, 188 passed** (`api` 33 → 36,
plus a new `boot.test.ts` with 4 tests covering the reconciliation update's exact arguments and the
"never drop an index" property — both things that cannot be seen from a request test, because they
run once, at boot, on a live cluster).

**Lesson.** "Production ready" is mostly a question about *enforcement*, not features: which
guarantee is only written in a comment, which check has a race in it, and what happens to a user
when the process stops in the middle of their request. Read your own `README` and grep for each
claim in it — mine named a constant that no file imported.

---

### 17. [MEDIUM] Four majors at once: what migrating Zod 4, openai 7 and Mongoose 9 actually cost

Not a bug in the original sense — a debt that had a price list, and the invoice arriving in five
places at once. `03-SECURITY.md` §4 recorded four production advisories that could only be closed by
major bumps (mongoose → 9.13.6 for a driver ≥ 7.9.0, zod → 4.6.6+, openai → ≥ 5.24, and openai's own
Node floor). Doing them together was the honest option: they share a test run, and a lockfile that
moves one major at a time still has to be re-verified four times.

**a. `z.ZodTypeAny` no longer exists.** `middleware/validate.ts` typed its helper as
`z.ZodTypeAny`. Zod 4 removed it. `type AnySchema = z.ZodType<unknown>` is the replacement, and it
took a minute of reading the error to write that instead of `as any` — which would have typechecked
and silently stopped validating anything, because the helper's whole job is to hand a schema to
`.parse()` and trust the result type.

**b. `.default()` stopped being position-neutral.** Zod 3 let `z.string().default('x').trim()` sit in
any order; Zod 4 evaluates the chain left to right, so a default added *after* a transform never
passes through it. The origin allowlist needed `.default(...)` *before* `.transform(...)`, otherwise
the "empty means same-origin" default arrives already-transformed-or-not depending on which branch
built it.

**c. `z.ZodIssueCode` in the custom-issue path.** `ctx.addIssue({ code: z.ZodIssueCode.custom, ... })`
→ `ctx.addIssue({ code: 'custom', ... })` in both `validate.ts` and `config/env.ts`, which is where
every configuration error message in this project comes from. A missed one here is a crash inside the
error handler — the worst place in the app to crash, because it is what runs when your `.env` is
wrong.

**d. openai 7's tool-call parameter became a union.** `ChatCompletionMessageToolCall` is now
`ChatCompletionMessageFunctionToolCall | ChatCompletionMessageCustomToolCall`, so `call.function` is
not on the type any more. The agent loop feeds the model `tools`, never `custom tools`, so
`flatMap(call => call.type === 'function' ? [call] : [])` before the map is both the type fix and the
accurate description of what this server can receive.

**e. `engines.node` had to move to >= 22.0.0**, because openai 7 declares it. Not a code change, but
a deployment constraint: an image or a host still on Node 20 fails at install time.

**Verified after, not before:** `npm run typecheck` exit 0, `188 passed / 10 files`, `npm run build`
exit 0, `npm audit --omit=dev` → **0 vulnerabilities**, plus a live answered query and a live refusal
against real Atlas and real model calls. **Lesson: the version bump is the cheap half. The expensive
half is knowing which of your own idioms the major removed** — and the answer is always "the ones
that were convenient", like naming a type after the thing you were too lazy to type.

### 18. [HIGH] An absolute scratch directory made ingestion write where the reader would never look

Found by writing the Dockerfile, not by running the app. The image sets
`INGEST_TMP_DIR=/tmp/reposense` (RAM-backed, sized, disposable). `fileReader.ts` computed that base
two different ways: `repoDirectory()` and the delete guard used
`path.resolve(process.cwd(), env.INGEST_TMP_DIR)` → `/tmp/reposense`, but `scratchDirectory()` used
`path.join(process.cwd(), env.INGEST_TMP_DIR, repoId)` → **`/app/tmp/reposense/<id>`**. `path.join`
does not treat a leading `/` in a later segment as absolute; `path.resolve` does.

So with an absolute value: the ingester extracts and redacts into `/app/tmp/...` (which the
unprivileged container user cannot even create — `/app` is root-owned), stores that path in
`Repo.storagePath`, and `read_file` then looks under `/tmp/reposense/...` and finds nothing. A
relative `INGEST_TMP_DIR` — the default `.reposense-tmp`, and every value used during development —
makes `join` and `resolve` agree, which is why 188 tests never saw it.

**Fix:** one `scratchRoot()` function, used by all three call sites, with the reason in its comment.
The containment checks are unchanged; the point is that the *root* is now computed once, so the two
spellings of `INGEST_TMP_DIR` mean the same directory. **Lesson: whenever the same path is derived in
two places, one of them is a bug waiting for a configuration you have not tried.** Relative-only
configuration is untested configuration — the container's absolute path was the first input that
distinguished the two code paths.

## How to tell what broke

The order matters: cheapest and most local first, so you never edit code that was never wrong.

| # | Check | If it fails here |
| --- | --- | --- |
| 1 | `npm run typecheck`, then `npm test` (server) | Something in the code. Read the first failing assertion, not the last. |
| 2 | `curl localhost:4000/api/readyz` (or `/api/health` → `database`) | **503** / `"disconnected"` — Mongo is not reachable; nothing else in the app can work, and no code change will help. `/api/health` stays 200 for this on purpose: it is liveness. |
| 3 | The repository row's own line | `failed` + `the provider answered HTTP 502` → provider (§15). `failed` + `model "…" is NOT in that list` → `.env`. `Waiting for the worker…` forever → the worker died; read the server log, not the browser. |
| 4 | `node server/scripts/embedding-check.mjs` | Tells you in ~2 s whether the embedding model answers, and what width it returns. Chat working while embeddings 502 = college-side (§15). |
| 5 | `x-request-id` in the response, then `grep` that id in the server log | The log line has the real error; the client was given a generic one on purpose (R10), so the browser can never be your only evidence. |
| 6 | A test failing in a file you did not touch | Read the *stub* first (§14). |
| 7 | Tests green, behaviour wrong | The assertions don't cover it. Write the one assertion that fails on the current code, then fix (§1). |

Two rules behind the table. **Never let the browser be your only witness** — the API hides internals
by design, so a 500 in the UI is always paired with a request id and a log line. And **never fix what
you have not distinguished**: three different causes produced one sentence in the UI until entry #13
was fixed, and any guess about which of the three it was would have been a coin flip.
