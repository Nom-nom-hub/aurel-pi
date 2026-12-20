# aurel

aurel is a coding agent for the terminal. point it at your code. it reads before it writes.

![aurel welcome screen](docs/screenshots/welcome.svg)

## the verifier idea

the agent that writes the code does not grade its own work.
`/verify` starts a fresh, read-only pass with the scope and its acceptance criteria.
every criterion gets a pass or fail with evidence, and the result is shown on the verify card.

## quickstart

1. Install AUREL. On Windows x64, download `aurel-setup-<version>.exe` from the [latest release](https://github.com/Nom-nom-hub/aurel-pi/releases/latest) and run it. On macOS arm64/x64 or Linux x64, run the install script below.
2. Open a folder. On Windows, right-click the folder and choose "Open AUREL here", or open a new terminal in it. On macOS and Linux, open a terminal in it.
3. Type `aurel`.

## install

Windows x64 installer (no admin prompt): download `aurel-setup-<version>.exe` from the [latest release](https://github.com/Nom-nom-hub/aurel-pi/releases/latest) and run it. It installs AUREL for your user, adds `aurel` to your PATH, adds a Start menu entry, and adds "Open AUREL here" to the right-click menu of folders. Uninstall from Windows Settings removes all of it.

Linux x64, macOS arm64/x64:

```sh
curl -fsSL https://raw.githubusercontent.com/Nom-nom-hub/aurel-pi/main/install.sh | sh
```

Windows x64 PowerShell script (no admin):

```powershell
irm https://raw.githubusercontent.com/Nom-nom-hub/aurel-pi/main/install.ps1 | iex
```

The installer and scripts download the latest GitHub Release, verify it against `SHA256SUMS`, and put `aurel` on your PATH. The single-file `aurel-win-x64.exe` and portable `aurel-win-x64.zip` stay in the release too. Use the installer, a script, or an archive for a full install because the raw executable needs the sidecar files.

You can also open a folder with `aurel .`, drag a folder onto the Windows exe, or run `/cd <folder>` inside AUREL to switch folders and start a fresh session there. If a folder has no `AUREL.md`, AUREL says so in one line. Run `aurel init` or press `i` to make one.

If no provider is connected, run `/setup` to pick a provider and save a key, or use `/login` to sign in with an account. You can also set a key such as `ANTHROPIC_API_KEY` before you start. Config, data and sessions live in `~/.aurel`.

## source build

From a checkout:

```sh
npm ci
npm run hydrate:model-data
npm run build:offline
node packages/coding-agent/dist/bundle/cli.js
```

## workflow commands

- `/scope` writes the objective, the files in scope and the acceptance criteria. `/scope edit` changes a saved scope.
- `/plan` maps ordered steps to the criteria they advance. `/plan edit` changes the saved plan.
- `/verify` runs the independent verifier in a fresh context with read-only tools. Edits after a verify mark the result stale.

See [docs/workflow.md](docs/workflow.md) for the lead and verifier roles, states, and when to verify.

## headless run

Run one whole job without the interface. AUREL sets a scope from the task, plans, does the work, runs the verifier, then exits. It never prompts. A write outside the project, a delete, move, or force-push shell command, or an unclassified tool becomes a deny with one plain line saying what was not done. The loop stops at 30 steps by default; `--max-steps N` changes the cap. When the cap is hit, the verdict is PARTIAL.

```sh
aurel run "fix the failing parser test"
aurel run "add the missing check" --max-steps 12
aurel run "update the docs" --json
```

Plain output prints one line per step, then the verdict and any failing criteria. `--json` prints one object with `task`, `verdict`, `criteria`, `filesChanged`, and `checkCommands`.

Exit codes: `0` when the verdict is VERIFIED, `1` when it is FAILED or PARTIAL, and `2` when the run could not start (no provider, no key, bad task).

![active turn](docs/screenshots/active-turn.svg)

![verify pass](docs/screenshots/verify-pass.svg)

![verify fail](docs/screenshots/verify-fail.svg)

## what is on screen

- top rail: amber `aurel` wordmark, version, project, branch, model chips, context use and state glyph.
- transcript: centered, capped at 108 columns; turn rails for `you`, `aurel` and `thinking`; compact tool lines; result cards capped at 8 lines; red error cards; one-line dim notices.
- prompt card: five rows, with the status strip in the bottom border (`idle · ember · aurel/board · unverified · ctx 12% · ? help`). A braille spinner and elapsed time replace the state word while busy.
- pickers: one floating panel style for commands, models, providers, themes and sessions.
- themes: `ember` (default dark), `graphite` (neutral dark), `parchment` (light).

## keybindings

The default bindings: `Enter` submits, `Shift+Enter` adds a line, `/` opens commands, `!` runs bash, `Ctrl+O` expands tool output, `Ctrl+C` interrupts, `Ctrl+C` twice exits. `/help` or `?` opens the help card with the main commands and keys.

## config and data

Config, data and sessions live in `~/.aurel`. AUREL does not import config or sessions from other coding agents.

Environment variables use `AUREL_*`. Legacy names are accepted as fallbacks where practical:

- `AUREL_CODING_AGENT_DIR`
- `AUREL_CODING_AGENT_SESSION_DIR`
- `AUREL_OFFLINE`
- `AUREL_SHARE_VIEWER_URL`

Project settings, extensions, skills and packages are read from `.aurel/`. A project with `.aurel` resources starts untrusted: those resources stay off until `/trust` saves a decision, or until you pass `--approve` / set `defaultProjectTrust` in settings. The startup trust dialog is gone; a single line tells you when the project is untrusted.

## themes

`ember` is the default. Switch with `/theme` or set `"theme": "ember"` in `~/.aurel/settings.json`. Custom themes live in `~/.aurel/themes/*.json`.

## docs and snapshots

- [docs/workflow.md](docs/workflow.md) explains the lead and verifier workflow and when to run `/verify`.
- [docs/screenshots](docs/screenshots) holds the terminal screens used in this README, rendered by `npm run ui:snapshots`.
- [docs/ui-snapshots](docs/ui-snapshots) holds plain text and raw truecolor ANSI frames rendered by `npm run ui:snapshots`.
- [CONTRIBUTING.md](CONTRIBUTING.md)
- [CHANGELOG.md](CHANGELOG.md)
- [AGENTS.md](AGENTS.md)
- [NOTICE](NOTICE)

## license

MIT. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
