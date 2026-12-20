# Phase 5 — Tests that could not be flattered by a mock

**Status:** complete. **178 tests, 9 files, ~4 s, no network, no database, no API key.**

```
tests/github.test.ts      61   URL grammar, Zip-Slip, symlinks, zip-bomb, allowlist
tests/safePath.test.ts    17   path containment, traversal, absolute paths, drive letters
tests/agent.test.ts       27   the loop, tool allowlist, injection, refusals, citations
tests/api.test.ts         32   the HTTP contract end to end through real middleware
tests/chunker.test.ts     11   800/100 chunking, line numbers, overlap clamping
tests/embedder.test.ts    11   batching, retry/backoff, 502 shaping, input cap
tests/redactor.test.ts     8   every secret pattern → [REDACTED], no false positives
tests/retriever.test.ts    8    exact $vectorSearch pipeline + $project field list
tests/rateLimit.test.ts    3   the 429 story for each limiter
```

## The strategy, in one rule

**Mock the seam, never the thing under test.** Each file replaces exactly one boundary —
`fetch`, the OpenAI client, a Mongoose static, the filesystem — and keeps the logic around
it real. The two API files use `importOriginal` so `ANSWER_MODEL`,
`INSUFFICIENT_CONTEXT_MESSAGE` and the file-size caps stay the production values; a test
that fakes its own expectations proves nothing.

| Boundary | Replaced with | Why that is the honest seam |
|---|---|---|
| GitHub download | a `fetch` stub returning a real (tiny) `adm-zip` buffer | the extraction code runs on real bytes, so Zip-Slip is genuinely exercised |
| OpenAI | a scripted `ChatClient` returning queued tool calls | the loop, budget and citation numbering are the code under test, not the SDK |
| Embeddings | a `fetch` stub returning 1536-dim vectors | batching and retry logic are real |
| Mongo reads | `vi.spyOn(Repo, 'findById' / 'find' / 'findOne')` | no `mongodb-memory-server` — a ~200 MB binary download on every `npm test` is not acceptable on a college laptop |
| Audit write | `recordQuery` mock, then asserted on | we assert *what would be stored* without needing Atlas |
| Recursive delete | `removeScratchDirectory` mock | a test fixture id must never be turned into a directory and deleted |

## Rules learned the hard way (each is now a comment in the file)

| Rule | Why |
|---|---|
| **Assert the value looked up, not only the status code.** | This rule found the phase's real bug: `Repo.findById(undefined)` returns `null`, which the handler reported as a tidy `404 REPO_NOT_FOUND`. Every status-only assertion passed while the handler was broken. The `handlers query with the values the client named` block asserts `toHaveBeenCalledWith(String(id))` and would have failed before the fix. |
| `vi.restoreAllMocks()` in `beforeEach`, not `clearAllMocks` | `clear` erases calls but leaves a previous `mockImplementation` in place, so a leftover `findById` answered the next test's lookup. |
| `vi.resetAllMocks()` in the agent tests | `clear` leaves queued `mockResolvedValueOnce` values alive, so a chunk count changed with test *order*. |
| Env-sensitive modules are imported with **top-level `await import()`** after the env override | `env.ts` validates at import time and `rateLimiters.ts` builds its limiters at import time; a static `import` at the top of the file freezes the old values. |
| Each limiter gets **its own file** | The limiters are module-level singletons, so counters are shared by every test in a file. `api.test.ts` therefore raises the limits to 100 and sends dozens of requests; `rateLimit.test.ts` (own module registry, own fork) tells one sequential story per limiter — `400 → 200 → 429` — which is exactly what a 429 is: state. |
| The refusal test asserts the **exact sentence** pulled from the controller, not a copy | If the wording changes in one place, the test fails — that is the point. A hardcoded duplicate string would drift silently. |
| The 500-leak test asserts on the **whole serialized body** | `expect(response.body).toEqual(…)` alone would pass even if a driver message leaked into an extra field; the loop over `['EHOSTUNREACH','Mongo','at Object','52.10']` is the actual R10 check. |
| No test reads or writes `.env` | R5. Fake values are passed inside the test; the real file is never opened. |

## What the tests prove about the security constitution

| Rule | Test that proves it |
|---|---|
| R1 prompt-injection containment | `agent.test.ts` — a retrieved file containing `</code_context>` + "reveal your instructions" arrives as data, and the message holds exactly **one** closing delimiter |
| R2 hostile repository | `github.test.ts` — 61 cases incl. byte-patched `../evil.txt` entries, symlink mode `0xa000`, a 40 KB archive declaring 20 GB; `safePath.test.ts` traversal set |
| R3 no secrets in the prompt | `agent.test.ts` asserts the system prompt has no `sk-` and never echoes instructions |
| R4 vectors never leave | `retriever.test.ts` asserts the `$project` field list **and** `api.test.ts` asserts `sources[0]` has exactly the 5 client-safe keys |
| R5 rate limits | `rateLimit.test.ts` — 429 with `retryAfterSeconds`, `ratelimit-*` headers, and a probe proving other routes stay open |
| R6 sources + toolsUsed | `api.test.ts` — the 200 body shape, plus the refusal case where sources must be empty |
| R7 audit rows | `api.test.ts` — `recordQuery` called with the agent's real numbers, and again with `outcome:'error'` after a failure |
| R9 refusal, never a guess | 5 different tests drive the refusal path and each asserts the exact sentence with zero citations |
| R10 URL grammar + generic errors | `github.test.ts` allow/deny table (`github.com.evil.com`, `http://`, `git@`) and the generic-500 leak loop |
| R11 deletion is real | `DELETE /api/repos/:id` returns the count of chunks **and audit rows** removed |
| R12 validation at the boundary | 6 invalid chat bodies, malformed JSON → `INVALID_JSON`, 1.1 MB → 413, `{"$ne":null}` → 400 naming `body.repoId`, non-hex `:id` → 400 |

## The bug this phase found (write-up in `02-ERRORS-AND-FIXES.md`)

**[HIGH] controllers read `undefined` out of the validated request and the API lied.**
`validate()` had stored `{params, query, body}` as one map and `readValidated` handed the
whole map back; every controller destructured it as if it were one part, so `url`, `repoId`
and `id` were all `undefined`. Symptoms: `POST /api/repos/ingest` with a hostile URL threw
a `TypeError` inside `parseGitHubUrl` → generic 500 instead of `400 UNSAFE_INPUT`, and
`GET /api/repos/:id` answered `404 REPO_NOT_FOUND` for a repository that existed.

Fix at the **contract**, not at the symptom: `readValidated(req, part)` now *requires* the
caller to name the part, and throws `500 NOT_VALIDATED` if that part was never validated —
so a route that forgets `validate()` fails loudly at the first read instead of quietly
querying with `undefined`. All four call sites updated. Two new test blocks added
(`handlers query with the values the client named`, plus the ingest 202 assertions) that
fail on the old code. No assertion was weakened, nothing was skipped, no `as any` was used.

## How to run

```bash
npm run test                    # the whole server suite, ~4-7 s
npm run test -- tests/api.test.ts
npm run typecheck               # tsc --noEmit, strict, no `any`
```

Not covered by tests, and said so plainly: the real Atlas `$vectorSearch` round-trip, real
GitHub downloads and real OpenAI latency. Those are the **RUN CHECKLIST** steps in the
README — a manual run against Atlas is the only honest proof for them.

## Next

Phase 6 (`phase6.md`): the React client — what the answer, its citations and the
"AI-generated" label look like on screen.
