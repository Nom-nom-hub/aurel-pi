# contributing to aurel

Keep changes small, specific and tested. AUREL keeps the original engine and uses its own name, visual identity and screen voice.

## setup

```sh
npm ci
npm run hydrate:model-data
npm run build:offline
```

## checks

Run the smallest check that covers your change:

```sh
npm run ui:snapshots
npm run ui:snapshots:test
npm run check
```

Useful focused checks:

```sh
npx vitest run packages/coding-agent/test/aurel-ui.test.ts
node --import ./packages/coding-agent/src/experimental/source-resolver.ts packages/coding-agent/scripts/ui-snapshots.ts
```

## screen voice and strings

- Short, direct, specific. No exclamation marks and no filler.
- Labels are lowercase except proper nouns.
- Status words: idle, thinking, working, waiting on you, done, stopped, error.
- Put new user-visible text in the matching file under `packages/coding-agent/src/modes/interactive/aurel/strings/`.
- No emoji. Box-drawing characters and ASCII only.

## visual rules

- Components render on a fixed cell grid and never exceed their width.
- The prompt card stays five rows for one input line and keeps its status strip in the bottom border.
- Pickers share `AurelPanel`; dialogs share `AurelDialogCard`.
- Snapshots come from the renderer. Do not hand-write files in `docs/ui-snapshots`.

## attribution

Do not remove the original license headers in source files. AUREL's license is MIT; see `LICENSE` and `NOTICE` for license and attribution.
