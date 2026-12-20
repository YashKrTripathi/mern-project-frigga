# Phase 2 — Pipeline 1: get a repository into the database without trusting it

**Status:** complete. 97 tests across `github.test.ts` (61), `safePath.test.ts` (17),
`redactor.test.ts` (8), `chunker.test.ts` (11).

## The pipeline

```
https://github.com/owner/repo
   │  parseGitHubUrl          exact regex, one host, no redirects          github.ts
   ▼
codeload.github.com/…/legacy.zip.tar.gz   (constant host, redirect: manual)
   │  MAX_ARCHIVE_BYTES 25 MB                                              github.ts
   ▼
assertEntriesSafe      Zip-Slip + symlink refusal                          github.ts
   │  enforceDecompressedBudget  50 MB declared total, 2 MB per file       github.ts
   ▼
shouldIndexFile        allowlist extensions, skip lock/dist/binary         github.ts
   │  MAX_FILE_BYTES 1 MB · MAX_FILE_COUNT 2 000                           github.ts
   ▼
redactSecrets          sk-, AKIA, PEM, ghp_, api_key=, password= → [REDACTED]   redactor.ts
   ▼
chunkFile              recursive separators, 800 chars / 100 overlap,
                       filePath + startLine + endLine on every chunk        chunker.ts
   ▼
embedTexts             text-embedding-3-small, 100 per batch, 4 retries    embedder.ts
   ▼
CodeChunk.insertMany   100 per batch; Repo.status → ready | failed        ingester.ts
```

## Decisions and why

| Decision | Reason |
|---|---|
| The URL must match `^https://github\.com/[\w.-]+/[\w.-]+/?$` **exactly** | `github.com.evil.com/a/b` starts with the right prefix and ends with the right shape; a "contains github.com" check accepts it. Anchored regex + one exact host is the only form that refuses it (R10). |
| Fetch host is the constant `codeload.github.com`, built from validated `owner`/`repo` | The user string never becomes a hostname, so there is no SSRF surface left to attack. No IP is ever resolved from user input. |
| `redirect: 'manual'` | A permissive fetch would follow `302 → http://169.254.169.254/` (cloud metadata) happily. Anything that is not 200 is an error. |
| Zip entries are checked **before** any byte is written | Zip-Slip (`../../../../.ssh/authorized_keys`) has to be refused at the entry list, not after extraction. Absolute paths, drive letters, `..` segments and symlink entries all abort the ingest. |
| Symlinks are detected from the entry mode (`0xa000` in `attr`), not from the name | A symlink is a path escape even when its name is innocent: extract the link, then write through it. |
| Zip-bomb budget is read from the **central directory** (`header.size`), summed before extraction | "Check decompressed size, not zip size." A 40 KB archive can declare 20 GB; the budget refuses it before RAM is touched. |
| Extension **allowlist**, not an extension blocklist | New binary formats are invented faster than blocklists are updated. Anything not on the list is not indexed (`languageFor` then names the language for retrieval filters). |
| Secrets are redacted **before** chunking and embedding | Once `sk-…` is in an embedding it is recoverable in spirit and permanently in the database. The redactor also returns a count so the auditor can prove it ran. |
| `neutralizeContextDelimiters` strips a copy of `</code_context>` from stored content | R1: repository text is data. A file that contains our own closing delimiter must not be able to end its own quarantine later, in Phase 3. |
| Chunking keeps a **line index** (`buildLineIndex` / `lineAtOffset`) | Citations need real line numbers. Counting newlines per chunk would be O(chunks × file); a prefix index gives an honest `startLine`/`endLine` in O(log n). |
| 800 chars with 100 overlap, separators `\n\n` → `\n` → `. ` → ` ` | Big enough to hold a function, small enough that a chunk is one idea. Overlap stops a signature being split from its body. Overlap is clamped so it can never exceed the target size. |
| `MAX_CHUNK_CHARS` respected exactly (no exception for a giant line) | A single 5 KB line is cut, because an over-long chunk changes what the vector index does and the budget is a contract, not a wish. |
| Embeddings are batched at 100 with 4 exponential retries and a client-safe 502 | A provider 429 is not a server crash, and the client must never see the provider's error text (R10). |
| `ingestRepo(repo, deps)` takes injectable fetch/embed/store functions | The whole pipeline is testable without the network or a database — that is why 97 tests run in well under a second. |
| Status is written on every transition; failures set `failed` + `lastError` and never throw at the socket | The client polls. A repository that died at minute 3 must say so instead of spinning forever. |
| `MAX_INGEST_MS` = 15 min wall-clock guard, checked between operations | A hostile or enormous repository cannot occupy the process indefinitely. (Written here as an intention; `assertWithinDeadline()` made it real later — `02-ERRORS-AND-FIXES.md` §16e. Between operations, never mid-`bulkWrite`, so a timeout can't leave half a batch stored.) |

## Security rules satisfied in this phase

- **R2** — the entire hostile-input path: allowlist, size caps at four different levels,
  Zip-Slip, symlink and zip-bomb refusal, secret redaction before storage.
- **R10** — exact URL grammar, constant host, no followed redirects, path containment in
  `safePath.ts` (`safeResolveInside` re-checks with `path.resolve` after joining).
- **R4** — chunks are stored with `content` + provenance only; the vector field is
  `select: false` and never leaves the server.
- **R1** — stored content is already delimiter-neutralised, so Phase 3 can wrap it as data.
- **R8** — `adm-zip` and `node-fetch`-free implementation (native `fetch`) keep the tree small.

## Errors found while building this phase (all fixed, all now covered by a test)

1. **[HIGH] adm-zip normalises entry names on write** — the first Zip-Slip test built
   `../evil.txt` and got `evil.txt` back, so the escape was never tested. Fixed by
   byte-patching the archive's central directory in place (same length, so offsets stay
   valid) to inject the real `../` name.
2. **[MED] chunker `endLine` was off by one** — the last line of a chunk reported the line
   after it. Fixed by indexing line starts and taking the line of the last character.
3. **[MED] overlap could push a chunk to 900 chars** — the overlap was added before the
   size check. Fixed by clamping the overlap to the remaining budget.
4. **[LOW] a NUL byte in a fixture file** corrupted a test with a message pointing at an
   unrelated assertion; repaired the file in place (`perl -i -pe`) and re-ran.

## How it was verified

`npx vitest run tests/github.test.ts tests/safePath.test.ts tests/redactor.test.ts tests/chunker.test.ts tests/embedder.test.ts` → 108 passed, no network, no database.
The 61 `github.test.ts` cases include the URL allow/deny table (`github.com.evil.com`,
`http://`, `git@`, `..` paths, uppercase, trailing slash), the size budgets, the symlink
mode and `shouldIndexFile` over ~30 real-world paths.

## Next

Phase 3 (`phase3.md`): Pipeline 2 — vector retrieval and the agent loop.
