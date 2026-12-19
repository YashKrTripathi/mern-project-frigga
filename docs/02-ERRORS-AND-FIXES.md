# 02 — Errors and fixes

Every real defect hit while building this project, in the order it appeared. Format:
**[SEVERITY] Error → Root Cause → Fix → Lesson.** Nothing here is a hypothetical; each one was
produced by a build, a test or a review, and each fix was verified by re-running something.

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
