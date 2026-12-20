# aurel

aurel is a coding agent for the terminal. point it at your code. it reads before it writes.

aurel keeps the pi engine: the agent loop, providers, tools, storage and test suite.
the name, the look and the screen voice are AUREL's own.

## install

Requires Node.js 22.19 or newer.

```sh
npm install -g @aurel/cli
```

From a checkout:

```sh
npm ci
npm run hydrate:model-data
npm run build:offline
node packages/coding-agent/dist/bundle/cli.js
```

The installed command is `aurel`.

## what is on screen

- top rail: amber `aurel` wordmark, version, project, branch, model and provider chips, context use and state glyph.
- transcript: centered, capped at 108 columns; turn rails for `you`, `aurel` and `thinking`; compact tool lines; result cards capped at 8 lines; red error cards; one-line dim notices.
- prompt card: five rows, with the status strip in the bottom border (`idle · ember · aurel/session · ctx 12% · ? help`). A braille spinner and elapsed time replace the state word while busy.
- pickers: one floating panel style for commands, models, providers, themes and sessions.
- themes: `ember` (default dark), `graphite` (neutral dark), `parchment` (light).

## keybindings

The default bindings from pi work as before: `Enter` submits, `Shift+Enter` adds a line, `/` opens commands, `!` runs bash, `Ctrl+O` expands tool output, `Ctrl+C` interrupts, `Ctrl+C` twice exits. `/help` lists every command and key.

## config and data

Config, data and sessions live in `~/.aurel`. AUREL does not migrate old pi data.

Environment variables use `AUREL_*` first. The old `PI_*` names are accepted as fallbacks where practical:

- `AUREL_CODING_AGENT_DIR` (fallback `PI_CODING_AGENT_DIR`)
- `AUREL_CODING_AGENT_SESSION_DIR` (fallback `PI_CODING_AGENT_SESSION_DIR`)
- `AUREL_OFFLINE` (fallback `PI_OFFLINE`)
- `AUREL_SHARE_VIEWER_URL` (fallback `PI_SHARE_VIEWER_URL`)

Project settings, extensions, skills and packages are read from `.aurel/`. A project with `.aurel` resources starts untrusted: those resources stay off until `/trust` saves a decision, or until you pass `--approve-project` / set `defaultProjectTrust` in settings. The startup trust dialog is gone; a single line tells you when the project is untrusted.

## themes

`ember` is the default. Switch with `/theme` or set `"theme": "ember"` in `~/.aurel/settings.json`. Custom themes live in `~/.aurel/themes/*.json`.

## docs and snapshots

- [docs/ui-snapshots](docs/ui-snapshots) holds plain text and raw truecolor ANSI frames rendered by `npm run ui:snapshots`.
- [CONTRIBUTING.md](CONTRIBUTING.md)
- [CHANGELOG.md](CHANGELOG.md)
- [AGENTS.md](AGENTS.md)
- [NOTICE](NOTICE)

## license

MIT. AUREL is built on pi (earendil-works/pi, MIT). See [LICENSE](LICENSE) and [NOTICE](NOTICE).
