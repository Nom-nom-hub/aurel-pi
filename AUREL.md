# AUREL.md

This file tells AUREL how this project works. AUREL reads it in full at the start of
every session. Keep it short and true. If a fact changes, change it here.
AUREL.md takes precedence over AGENTS.md when both exist.

## What this project is

AUREL is a terminal coding agent and workflow harness. This repository is the TypeScript monorepo:
the `coding-agent` CLI, the `tui` renderer, the `ai` provider layer, and the SDK packages. Users run
one local CLI against their own model provider.

## The commands that must pass

Run these from the repository root. The CLI bundle is written to
`packages/coding-agent/dist/bundle/cli.js`.

```sh
npm run build:offline
cd packages/coding-agent && npx vitest run --reporter=dot
```

Regenerate UI snapshots from the repository root after a visible UI change.

```sh
npm run ui:snapshots
```

## The rules

- Read the code before you change it.
- Keep changes small and tied to the request.
- State the command and its real result for every build or test claim.
- The lead/verifier workflow is `/scope`, `/plan`, then `/verify`. See `docs/workflow.md`.
- Keep user-facing copy short, specific, and calm. No exclamation marks or marketing words.
- Update `test/golden/system-prompt.txt` in the same change when the system prompt changes.
- Reference files as `path:line`.
- Commit as the user, not as an AI: use their name and email, and add no AI co-author trailers.
- Never touch `node_modules/`, `dist/`, generated model catalogs, secrets, or lockfiles unless asked.

## What done means

- The commands above pass.
- The change matches the request and the rules in this file.
- Every check claim names the command and its real result.
- User-facing frames match `docs/ui-snapshots`, and the voice guard stays green.
