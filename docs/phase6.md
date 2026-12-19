# Phase 6 — React client (the answer, the citations, and the limits)

**Status:** complete. `npm run typecheck --workspace client` → clean. `npm run build --workspace client` →
`dist/index.html 0.59 kB`, `assets/index.css 14.49 kB (3.76 gzip)`, `assets/index.js 283.20 kB (89.19 gzip)`,
195 modules, built in 1.25 s. `GET http://localhost:5173/` → `200` (measured with the dev server
running; it was stopped later, during the Phase 7 dependency work — see `phase7.md`).

---

## 1. What this phase had to prove

The server already refuses to send an embedding, a `_id`, a stack trace or a secret. A client
can undo all of that in one line: `dangerouslySetInnerHTML`. So Phase 6 is where three of the
twelve rules are actually enforced rather than merely promised:

| Rule | Where it becomes visible |
| --- | --- |
| R4 no vectors in the browser | `types.ts` has no field that could hold one |
| R6 citations + tools used rendered | `AnswerCard` + `Sources`, both fed from the response, no props to hide them |
| R9 refusal is a first-class UI state | `AnswerCard` renders the refusal in its own style, never rephrases it |
| R10 the client never renders server text as HTML | `react-markdown` with **no `rehype-raw`**, no `dangerouslySetInnerHTML`, no `innerHTML` |
| R11 no personal data, no tracking | no cookie, no `localStorage`, no third-party font or script, `credentials: 'omit'` |

---

## 2. Files

```
client/
  index.html                  # #root only; no external font, no analytics, <meta robots noindex>
  vite.config.ts              # port 5173 strictPort + /api proxy to :4000
  tsconfig.json               # strict, exactOptionalPropertyTypes, verbatimModuleSyntax, noEmit
  tailwind.config.js          # the palette + spacing scale, no plugin pack
  postcss.config.js
  src/
    index.css                 # reset, --s1..--s5, .page container, .answer-body typography, focus ring
    main.tsx                  # StrictMode mount, refuses to mount without #root
    types.ts                  # hand-written API contract — the R4 proof
    api.ts                    # the only place that calls fetch
    useRepos.ts               # repository state + polling
    App.tsx                   # header/health, sidebar, chat column, footer
    components/
      IngestPanel.tsx  RepoList.tsx  ChatPanel.tsx  AnswerCard.tsx
      Sources.tsx  Markdown.tsx  Notice.tsx  StatusBadge.tsx
```

No UI library, no router, no state library, no icon package. The dependency list is
`react`, `react-dom`, `react-markdown` and nothing else at runtime (R8).

---

## 3. Decisions and the reason for each

**The browser talks only to its own origin.** `api.ts` uses relative `/api` paths and
`vite.config.ts` proxies `/api` to `http://localhost:4000`. Consequence: the browser never
makes a cross-origin request, so the server's strict CORS allowlist never has to be widened
to make the demo work (R10). In production the same relative paths work when Express serves
`client/dist`. A `VITE_API_BASE_URL` override exists for a separately hosted API, and is
documented in `.env.example` rather than required.

**`credentials: 'omit'` on every request.** There is no login (R11). Explicitly omitting also
means a future proxy misconfiguration cannot start attaching a cookie.

**Types are written by hand, not `any`, not generated.** `types.ts` is the R4 test in another
form: `Source` has exactly the five keys the `$vectorSearch` `$project` allows; `Repo` has `id`
and no `_id`; `AnswerMeta` carries the `aiGenerated` flag. If someone adds `embedding: number[]`
to the server projection, the client will not notice — but if someone tries to *read* an
embedding in the client, this file is where the compile error appears.

**Markdown without raw HTML.** `react-markdown` escapes HTML in source text by default. The one
`components` override is for links: an `href` that is not `http(s)` is rendered as plain text,
and a real link gets `target="_blank" rel="noreferrer noopener"`. Citations are therefore *not*
produced by rewriting HTML — `Sources` renders its own numbered `<ol>` from `sources[]`, in
array order, which is the same order the model numbered when it wrote `[3]`. That is the whole
citation contract and it needs no HTML sink.

**The "AI-generated" label cannot be turned off** (R6, R9). `AnswerCard` reads
`meta.aiGeneratedLabel` from the response; there is no prop that hides the footer. The server
decides an answer is machine-made, so the client is not trusted to decide otherwise. A refusal
(`meta.outcome === 'insufficient_context'`) is rendered verbatim in an italic block — not passed
through the markdown pipeline, so it cannot be styled into something that looks like an answer.

**Polling instead of WebSockets.** `useRepos` polls `GET /api/repos` every 3 s **only while a
repository is still `pending`** (the server's only non-terminal state), and `GET /api/repos/:id` every 3 s for the selected
repository (that call is also what brings the audit count into the sidebar). A quiet system
generates zero background traffic. A socket would mean a stateful, long-lived endpoint this app
has no reason to expose.

**Chat state is component state, and the panel is keyed by repository id.** `<ChatPanel
key={selected.id}>` means switching repository *remounts* it: the thread is gone, and cannot
leak into a different repository's context. Nothing is written to `localStorage` or
`sessionStorage` at all — a reload clears the session (R11), which is a feature, not a
limitation.

**Rate limits are shown, not hidden.** `ApiError.rateLimited` (code `RATE_LIMITED`) plus
`retryAfterSeconds` produce a *warn* notice ("Too many questions. Try again in 47 seconds.")
instead of a red error, because a 429 is the limiter working as designed (R5). A failed question
still leaves a row in the thread ("No answer for: …") so the transcript never silently loses a
question the user can see themselves typing.

**Two clicks to delete.** A repository row's *Remove* becomes an inline "Delete index, chunks
and audit rows?" with *Yes, delete* / *Keep*. Deleting is the one action that also removes audit
rows, so it is not a single-click control.

**Hostile input is refused twice, identically.** `IngestPanel` checks
`^https://github\.com/[\w.-]+/[\w.-]+/?$` before submitting — the same grammar as the server —
so a user learns the rule at the input, while `github.com.evil.com` is still refused *there*,
by Zod, not here. The client check is a courtesy, never a boundary (R10).

**Unreachable server is explained, not dumped.** A `fetch` that throws becomes
"Cannot reach the RepoSense server. Is it running on port 4000?" (`code: 'NETWORK'`). An
unreadable JSON body becomes "The server sent a response we could not read." Nothing in the UI
is ever assembled from the server's raw text (R10).

**No project reference for the client in the root `tsconfig.json`.** The client is emitted by
Vite/esbuild, not by `tsc`, and a project reference would demand `composite: true` plus emit
settings that fight `noEmit`. The root `npm run typecheck` script runs `tsc --noEmit` in both
workspaces instead, which covers the client just as strictly.

---

## 4. Design

One direction: quiet academic reference-manual. Georgia for headings, the system UI stack for
body, Cascadia Mono for anything that is literally a path or a number. Palette (five colours,
`tailwind.config.js`): ink `#15171C`, paper `#FBFAF7`, rule `#E2DFD6`, accent `#1F4D46`
(+ `soft #E9F0ED`, `deep #153832`), danger `#8C2B22`, plus `code #1B1E23` for snippets.
Spacing is `--s1..--s5` (8/16/24/32/48) and `s1..s5` in Tailwind; one radius for cards (10px),
one for chips (6px); one container, `.page` at `max-width: 1200px`.

Layout is `md:grid-cols-[minmax(0,340px)_minmax(0,1fr)]`: ingest + repository list on the left,
question box + answer thread on the right; single column below `md`. Nothing fixed-height holds
text. Focus is a visible `:focus-visible` outline with a 2px offset; every control is a real
`<button>`; both form fields have real `<label>`s; `prefers-reduced-motion` kills the pulse and
the smooth scroll. Contrast pairs were chosen for the muted tone (`#5B6472` on `#FBFAF7`), and
`animate-pulse` is never the only signal — the badge always says the word.

---

## 5. Verification

| Check | Result |
| --- | --- |
| `npm run typecheck --workspace client` | clean, exit 0 |
| `npm run build --workspace client` | clean, exit 0, 195 modules |
| `curl http://localhost:5173/` | `200`, correct HTML (title, description, `robots noindex`) — measured while `npm run dev:client` was up; the dev server is not running after Phase 7's `npm ci`, so start it again before checking the page |
| `grep -rE 'dangerouslySetInnerHTML\|innerHTML\|rehype-raw\|document.write\|eval(\|new Function\|localStorage\|sessionStorage\|document.cookie' client/` | matches only in comments — no call sites |
| `client/package.json` runtime deps | `react`, `react-dom`, `react-markdown` — **no `rehype-raw`** |
| Server suite after the client work | unchanged (client code is not imported by the server) |

**Not verified by me:** the rendered pixels. Three real three-line fixes came out of the type
checker (a leftover re-export, `String(n).toLocaleString()`, and a `KeyboardEvent` passed to a
`FormEvent` handler), which is the value of checking rather than assuming. I did not visually
inspect the page in a browser during this phase — open `http://localhost:5173` with the server
running and tell me what looks wrong, with a screenshot, and I will fix the spacing or the
copy. The RUN CHECKLIST in the README covers the full click-through: index a repository, watch
`queued → ready`, ask a question, click a citation.

---

## 6. Errors hit in this phase

1. `[MEDIUM]` `App.tsx` re-exported `AnswerCard` it did not render → left over from the split
   into components → removed; the card is used only by `ChatPanel` → **lesson:** delete the
   export you added "for symmetry"; unused surface area is how dead code survives a refactor.
2. `[LOW]` `String(meta.tokenCount).toLocaleString('en-US')` → `TS2554 Expected 0 arguments` →
   a string has no locale-aware `toLocaleString` → call it on the number → **lesson:** wrap in
   `String()` only where a value must be text; never as a reflex before formatting.
3. `[MEDIUM]` the Ctrl+Enter handler passed its `KeyboardEvent<HTMLTextAreaElement>` to the
   submit handler typed `FormEvent<HTMLFormElement>` → shared logic moved into `ask()`, both
   handlers now do nothing but `preventDefault()` and call it → **lesson:** handlers should be
   thin adapters over one function; that also removes the temptation to read `event.currentTarget`
   somewhere it is a different element.
4. `[LOW]` `count={cond ? n : undefined}` fails under `exactOptionalPropertyTypes` → the prop is
   declared `count?: number | undefined` → **lesson:** with that flag on, an optional prop that
   callers may pass `undefined` to must say so; it is stricter than the default and it is why the
   client config turns it on.
5. `[HIGH]` the client's `RepoStatus` declared a fourth state, `indexing`, that the server has
   never had (`REPO_STATUSES` in `server/src/models/Repo.ts` is `pending | ready | failed`; the
   ingester logs progress but only writes `pending → ready | failed`) → found by re-reading the
   model while writing this doc, not by a test: the type checker cannot see across the HTTP
   boundary → the client contract now names the same three states, the badge lost its invented
   row and the poller stops on `ready`/`failed` alone → **lesson:** a hand-written client contract
   is a *claim* about the server, so it must be read back against the server's own enum,
   constant for constant. A state the UI waits for that the server never sends is a spinner that
   never stops.
