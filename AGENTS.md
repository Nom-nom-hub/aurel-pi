# AGENTS.md

Guidance for people and coding agents working in this repository.

## what this repo is

AUREL is a coding agent CLI. It keeps the original engine (agent loop, providers, tools, storage, tests) and uses its own product name, visual identity and screen voice.

- Repo: `Nom-nom-hub/aurel-pi`
- CLI package: `packages/coding-agent` (`@aurel/cli`), binary `aurel`
- Runtime dirs: `~/.aurel` for config, data and sessions
- Project dirs: `.aurel`
- Default theme: `ember`

## ground rules

- Do not redesign engine internals unless the task asks. Keep the original provider, tool, storage and test behavior.
- No user-visible string may say pi. User-visible text belongs in `packages/coding-agent/src/modes/interactive/aurel/strings/`.
- Keep the MIT license and original license headers. Update `NOTICE` when attribution changes.
- AUREL has no logo art or mascot. Only text, box-drawing characters and ASCII.
- No emoji on screen.
- Voice: short, direct, specific; no exclamation marks or filler; lowercase labels except proper nouns; status words are `idle`, `thinking`, `working`, `waiting on you`, `done`, `stopped`, `error`.

## layout and components

- `src/modes/interactive/aurel/grid.ts`: cell-grid helpers.
- `rail.ts`: two-row top rail.
- `transcript.ts`: turn blocks, tool lines, result cards, error cards, notices, welcome.
- `prompt.ts`: five-row prompt card and status strip.
- `panel.ts`: shared picker panel.
- `dialog.ts`: shared permission, plan and confirm card.
- `layout.ts`: fullscreen shell with centered transcript.
- `markdown.ts`, `diff.ts`: AUREL markdown and diff styles.
- `prompt-editor.ts`: wraps the real editor in the AUREL prompt card.

All of these must render through the real terminal renderer path.

## checks

```sh
npm ci
npm run hydrate:model-data
npm run build:offline
npm run ui:snapshots
npm run ui:snapshots:test
npx vitest run packages/coding-agent/test/aurel-ui.test.ts
```

Snapshots are generated output. Never hand-write files in `docs/ui-snapshots`.

## environment

Requires Node.js 22.19 or newer. `AUREL_*` env vars are primary; `PI_*` names are accepted as fallbacks where practical. `AUREL_OFFLINE=1` disables startup network calls.

## attribution

AUREL keeps the original MIT license and attribution. See `LICENSE` and `NOTICE`.
