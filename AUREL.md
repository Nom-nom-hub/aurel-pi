# AUREL.md

This file tells AUREL how this project works. AUREL reads it in full at the start of every session.
Keep it short and true. If a fact changes, change it here.

## What this project is

AUREL is a terminal coding agent and workflow harness. This repository is the TypeScript monorepo:
the `coding-agent` CLI, the `tui` renderer, the `ai` provider layer, and the SDK packages. Users run
one local CLI against their own model provider.

## How to build

Build all packages from the repository root without network access.

```sh
npm run build:offline
```

The CLI bundle is written to `packages/coding-agent/dist/bundle/cli.js`.

## How to test

Run the focused `coding-agent` suite. Name the one test file that covers your change when you report
results.

```sh
cd packages/coding-agent
npx vitest run --reporter=dot
```

Regenerate UI snapshots from the repository root after a visible UI change.

```sh
npm run ui:snapshots
```

## Rules

- Read the code before you change it.
- Keep changes small and tied to the request.
- State the command and its real result for every build or test claim.
- The lead/verifier workflow is `/scope`, `/plan`, then `/verify`. See `docs/workflow.md`.
- Keep user-facing copy short, specific, and calm. No exclamation marks or marketing words.
- Update `test/golden/system-prompt.txt` in the same change when the system prompt changes.
- Reference files as `path:line`.

## Never touch

- `node_modules/`, `dist/`, and generated build output.
- Generated model catalogs unless the task is updating models.
- Lockfiles unless a dependency change was requested.
- Secrets, credentials, and local environment files.
- Anything that needs the owner's approval first.
