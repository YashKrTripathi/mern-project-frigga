> **Development snapshot.** This document predates GitHub sign-in and the latest deployment. See the [README](../README.md) for current behavior.

# 01 — Project theory: why a RAG system is built this way

This file explains the *ideas* the code implements. It is the answer to "why is it like that?"
for someone who has read `00-ARCHITECTURE.md` and wants the reasoning underneath.

---

## 1. The problem a language model has with your code

A model like `gpt-4o-mini` was trained on a snapshot of the internet. It has never seen your
repository, and it does not know the difference between "I don't know" and "I will write
something plausible". Ask it about a file it has not seen and it produces a confident, wrong
answer with invented function names. That failure mode is **hallucination**, and no amount of
prompting removes it — prompting only changes *how often* it happens.

**Retrieval-Augmented Generation (RAG)** fixes this by changing the job. The model is not asked
"how does this code work?" from memory; it is handed a bundle of actual lines from the
repository and asked to answer *from that bundle*. Retrieval does the knowing, generation does
the explaining. If retrieval finds nothing useful, the correct behaviour is to say so — which is
why `INSUFFICIENT_CONTEXT_MESSAGE` is a constant string in this project rather than a
suggestion in a prompt (R9).

## 2. Embeddings: turning text into a position

An **embedding** is a list of numbers — 1536 of them for `text-embedding-3-small` — that
represents a piece of text as a point in a high-dimensional space. The model that produces them
was trained so that texts with similar *meaning* land close together. "retry with exponential
back-off" and "the request re-sends itself after waiting longer" are lexically unrelated and
still land near each other, which is exactly what keyword search cannot do.

Similarity is measured with **cosine**: the cosine of the angle between two vectors, 1 for the
same direction, 0 for unrelated, −1 for opposite. Cosine rather than distance because for text
the *direction* carries the meaning and the length mostly reflects the amount of text. Atlas
returns it as `vectorSearchScore`, and `retriever.ts` drops anything below 0.35 — a number
picked to sit in the band where results stop being about the same topic, and low enough that a
repository with genuinely nothing relevant returns zero rows and the agent refuses.

**Why `text-embedding-3-small` and not the largest model:** embeddings are the expensive part of
ingestion (one call per 100 chunks), the dimension count decides your index size, and for code —
where the *file path and identifiers* dominate the meaning — the larger models buy little. Note
what the chunk is embedded as: `` `${filePath} (${language})\n${content}` ``. The path is part of
the meaning: a question about tests should prefer `*.test.ts`, and the only way the embedding
knows that is if we tell it.

## 3. Chunking: the unit of retrieval

You cannot retrieve a whole repository; you retrieve a *passage*. Chunking is therefore the
decision that most quietly sets answer quality:

* **Too big** → the passage contains five topics, the vector represents their average, and the
  match is vague for all five. Citations become unhelpful (`src/x.ts lines 1–900`).
* **Too small** → a matched chunk has no surrounding context; the model sees `return null` and
  guesses at the `if`.
* **This project:** 800 characters with 100 characters of overlap, split on the first separator
  that fits (`\n\n`, then `\n`, then `'. '`, then a space). Overlap means a fact that straddles
  a boundary is fully present in at least one chunk instead of being cut in half twice.
  Every chunk carries `filePath`, `startLine`, `endLine`, so a citation can name real lines.

That last point is the whole citation contract: a chunk stores its own coordinates, so the
number in `[3]` is traceable to a file and a line range rather than being reconstructed after
the fact.

## 4. Vector search inside a database, and the pre-filter

An **HNSW** (hierarchical navigable small world) index is a graph of the vectors: a few
long-range links and many short ones, searched greedily from the top down. It is *approximate* —
it returns the best neighbours it happened to visit, not a provably exhaustive answer — which
is why you ask for more candidates than you need. `RETRIEVAL_LIMIT = 5` with
`NUM_CANDIDATES_MULTIPLIER = 10` asks the graph to visit 50 and keep the best 5: same latency
class, noticeably better recall.

Doing this **inside MongoDB Atlas** rather than in a dedicated vector database is a MERN
decision with a real cost and a real benefit. The benefit: one database, one connection pool,
one place where a chunk and its `repoId` live, and the `$vectorSearch` stage composes with
ordinary aggregation stages (`$set`, `$match`, `$project`) in the same pipeline. The cost: the
search index is a separate Atlas object you must create in the UI or with the API, it takes a
minute or two to go `ACTIVE`, and it cannot be created by Mongoose — which is why
`docs/atlas-vector-search-index.json` exists and why the README makes it a setup step.

The **pre-filter** (`filter: { repoId }`) is not a performance tweak, it is a security control:
chunks from repository A must be unreachable while answering about repository B, and the filter
is applied *before* the graph is searched, not by discarding results afterwards.

## 5. Agentic RAG, i.e. letting the model ask twice

Naive RAG is one shot: embed the question, take the top *k*, generate. It fails on the questions
that matter most — "how does the retry logic work?" needs `utils/db.ts` **and**
`services/embedder.ts`, and a single retrieval pass returns whichever one is closer to the
question's phrasing.

Agentic RAG gives the model tools and a budget. Here: `semantic_search`, `read_file`,
`list_files`, at most 4 calls per iteration and at most 5 iterations, then it must answer with
what it has. The model can search, see that `chunker.ts` is mentioned, open the file, notice a
helper it did not see, and search again. That is why `toolsUsed[]` is part of the response — a
one-shot answer and a five-hop investigation are not the same kind of claim, and the user should
be able to see which one they got.

The loop is also where the **prompt-injection** risk is real, because the tool results are text
from a repository that may have been written by a stranger (R1). Three defences, in order of
importance:

1. Retrieved code is wrapped in `<code_context>` and passed as a **user/tool** message, never as
   a system message — the model's instruction-following is conditioned on role, so position
   matters.
2. Every snippet is run through `neutralizeContextDelimiters`, so text cannot close the
   envelope early and pretend the rest is a new instruction. `agent.test.ts` asserts there is
   exactly one closing delimiter even when a file contains one.
3. The tool allowlist is closed: a fourth tool name, or a `read_file` path outside the extracted
   directory, is refused — and the refusal is *still sent back as a tool message*, because an
   unanswered tool call leaves a hole in the model's history and the model will call again
   forever. (Real bug, `02-ERRORS-AND-FIXES.md` #3.)

## 6. Why citations are the point, not a decoration

`[3]` next to a sentence converts "trust me" into "check me". For it to mean anything, the
numbering has to be honest: `sources[]` is built in the order the model was shown them, the
client renders them in array order, and no HTML rewriting is involved. A refusal returns an
empty `sources[]` — an answer with no evidence cites nothing, and a refusal that carried
citations would be a lie with a bibliography (R6).

## 7. What this project deliberately does not do

* **Fine-tuning.** Retraining weights to learn a repository is slower, costs more, drifts every
  commit, and gives you no citations. RAG's advantage is that the knowledge stays in the
  database, where it can be inspected, updated and deleted (R11 needs *deletion* to be real).
* **A reranking model.** Cross-encoder reranking is the standard upgrade to the 5 results above
  and would raise precision; it is one more dependency and one more thing to run. The honest
  trade-off is stated in `issues.md` rather than pretended away.
* **Chat memory.** Each question is independent and the thread is component state. More context
  per call means a bigger context budget, more tokens, and a longer window in which an injected
  instruction can take effect.
* **Auth.** There is no account and nothing personal stored; the limiter is the abuse control and
  `AuditLog` holds query metadata, truncated to 200 characters, by design (R7, R11).

## 8. How you would know if it stopped working

The measurable properties, in the order they degrade in a real deployment:

1. **Retrieval quality** — the mean `score` of returned chunks, and the share of questions that
   end in the refusal sentence. A rising refusal rate with a stable codebase means the
   embedding model or the chunk size moved.
2. **Iterations per answer** (`iterations` in every audit row) — if answers routinely use all 5,
   the retrieval is missing the right file and the model is hunting for it.
3. **Refusal rate and `outcome:'error'` share** — in `AuditLog`, queryable with the aggregation in
   `services/auditor.ts`.
4. **`tokenCount` and `responseTimeMs`** — both are per-question, so cost and latency are
   auditable without a third-party dashboard.
