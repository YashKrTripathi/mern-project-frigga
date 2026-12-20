# design/ — archived UI, not part of the build

This folder holds the **light theme** the client had before the dark redesign. It is a reference
copy, kept so the earlier look can be compared or restored. Nothing here is imported by
`client/src`, and nothing here is compiled.

## Why it cannot break the build

* The server typecheck runs `server/tsconfig.json`; the client typecheck runs
  `client/tsconfig.json`, whose `include` is `["src", "vite.config.ts"]`. `design/` is in neither.
* The root `tsconfig.json` is `{ "files": [], "references": [{ "path": "./server/tsconfig.json" }] }`,
  so a root-level folder with `.tsx` files inside is invisible to `npm run build` and
  `npm run typecheck`. Vitest likewise only collects `server/tests/**/*.test.ts`.

## What is in here

| Path | What it is |
| --- | --- |
| `theme-light/App.tsx` | the app shell as it was before the redesign |
| `theme-light/components/` | the pre-redesign components (`AnswerCard`, `Sources`, etc.) |
| `theme-light/index.css` | the light stylesheet, with the old hand-written colours |
| `theme-light/index.html` | the old document shell |
| `theme-light/tailwind.config.js` | the **light** palette (white paper, dark ink, teal accent) |

## The current theme, for contrast

`client/tailwind.config.js` now defines semantic tokens instead of one-off colours, and the
components use only those names:

`paper #101215` · `surface #171B21` · `ink #E9E5DC` · `muted #8B94A1` · `rule #2A303A` ·
`accent #34C795` (`accent-soft #16291F`, `accent-deep #4EDBAA`) · `danger #E2685C`
(`danger-soft #2B1715`) · `code #0B0D10`, plus the `.eyebrow` monospace label class.

Because the colours are tokens, re-skinning the client means editing one file
(`client/tailwind.config.js`), not every component.

## To restore the light theme

Copy the files back over their current locations:

```bash
cp -r design/theme-light/components/* client/src/components/
cp design/theme-light/App.tsx client/src/App.tsx
cp design/theme-light/index.css client/src/index.css
cp design/theme-light/index.html client/index.html
cp design/theme-light/tailwind.config.js client/tailwind.config.js
```

Then `npm run dev:client` and check every screen — the copy written after the redesign
("the provider answered HTTP …", the failure notice, the AI-generated label) was written against
the dark tokens, so a re-skin is a visual change, not a tested state.
