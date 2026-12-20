# aurel

aurel is a coding agent for the terminal. point it at your code. it reads before it writes.

![aurel welcome screen](docs/screenshots/welcome.svg)

## proof in every reply

when AUREL says a task is done, it must show the proof it actually ran: the test or verify command and its result, or a plain statement that it could not test. this is enforced in code, not only in the prompt. if no passing test or verify run happened in that turn, the reply gets a clear `unproven` marker. if a run passed and the reply left out the proof, AUREL attaches the actual command, exit, output and changed file. `/verify` and `aurel verify` stay the proof source. no old result counts.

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
- `/goal <goal>` works a goal in small steps with checks and commits, then writes `.aurel/goal-report.md`.
- `/learn [name]` or "remember how I fixed that" saves the recent change or your words as a skill in `~/.aurel/self/skills`.
- `/notes` reviews, adds, edits and deletes project preferences learned when you change AUREL's work.
- `/race <task>` runs the task twice in isolated copies; the proof-passing attempt wins, or the smaller diff if both pass.
- `/rewind list` shows steps and proofs; `/rewind last [n]` or `/rewind <step>` undoes files and commits after confirmation, keeping a backup ref.
- `/brain` shows the project map, `/brain refresh` rebuilds it, and `/brain where is auth handled` answers from it.
- `/explain <file or area>` gives a short plain-word map of what it does, main parts, and risky spots.
- `/review` runs the pre-commit review pass over the diff; real findings block a commit.
- `aurel ui-check` serves a static site and checks the mobile menu and theme toggle in a real browser.
- `/schedule add|list|remove` saves and manages local timed tasks; `aurel schedule run|tick|start` runs them headless with proof, reports, and clear caps.
- `/multi <second-folder> <task>` and `aurel multi <folder> "<task>"` work one task across two folders, each with its own verify and report.
- `/watch` and `aurel watch` run the app check (UI check or smoke script), read logs and console errors, and fix what breaks.
- `/export-run` and `/replay` (or `aurel replay <run-file>`) share a whole run as one scrubbed, replayable file.

See [docs/workflow.md](docs/workflow.md) for the lead and verifier roles, states, and when to verify.

## paste an error, get a fix

paste a stack trace, a failing test output, or a bug report into AUREL. it recognizes the error, finds the cause in the repo, writes a failing regression test first, fixes the bug, keeps the test, and commits the fix with the test. if it cannot fix it, it leaves the failing test and tells you where it is and why.

## codebase brain

on first open in a repo, AUREL builds a small map in `.aurel/brain.json`: languages, entry points, key files, and areas like auth, routes, and data. it stays current after changes. ask a question from the map, with a quick disk check:

```text
/brain
/brain refresh
/brain where is auth handled
```

![codebase brain card](docs/screenshots/brain.svg)

## explain any file

`/explain src/auth/session.ts` or a plain ask gives a short map in plain words: what it does, its main parts, and risky spots. short by default; `--full` adds more. areas such as `auth` also work through the brain.

![explain card](docs/screenshots/explain.svg)

## review before commit

before every commit, and on `/review`, AUREL reads its own diff for secrets, injection, conflict markers, and risky edge cases. only a real finding blocks the commit, and the card shows file and line. warnings never block. the built-in review skill runs without being asked.

![review card](docs/screenshots/review.svg)

## scheduled work

save a task on a local timer; no server is needed. the job list lives in `.aurel/schedules.json` and supports add, list, remove, run, tick, and a foreground `start` timer. every run is headless, leaves proof, and writes a short report in `.aurel/schedules/`. `scheduledWork` is off by default and blocks every job until enabled in `/settings`. hard caps always apply: at most 15 minutes per run and 5 runs per day, plus a bounded tick and job list, so a job never runs forever.

```sh
/schedule add "every night" "check for broken deps and run the tests"
/schedule list
aurel schedule start
```

## plain-English commands

plain asks map to real actions instead of guesses: "undo my last change" opens the rewind action, "find where this breaks" searches the code and tests, "make the tests faster" profiles the test run with real timings, and "explain this file" runs explain. the mapping is built into the guidance with safe examples.

## multi-repo hands

one task can span two project folders. `/multi <second-folder> <task>` asks for the folder or takes it from the command, works each folder with its own verify command, and reports per folder in `.aurel/multi-report.md`. in safe mode, touching a folder outside the current repo asks first; the CLI needs `--allow-outside` after you confirm.

## crash watch

`/watch` or `aurel watch` runs the app check, clicks the main flows through the `ui-check` browser path (or runs the project's smoke/UI script), reads logs and console errors, and fixes what breaks before you see it. it only uses a fresh temp profile or its own child process; it never closes, restarts, or kills an app you have open.

## share a run

`/export-run` writes messages, commands, results, diffs, and proofs as one scrubbed JSON file in `.aurel/runs/` plus a readable markdown twin. secrets are removed before writing. anyone can read it with `/replay <file>` or `aurel replay <file>`.

## windows shell and never-kill fixes

AUREL detects the real OS and shell, uses commands that match it (POSIX in Git Bash, PowerShell only in powershell), blocks PowerShell cmdlets and python heredocs sent to bash, and stops an exact retry of a command that just failed with "command not found". a hard rule says never close, restart, or kill a program you have open; use a fresh headless browser or temp profile. process-kill commands are in the safe-mode list and ask first.

## docs that keep up

after a behavior change, AUREL updates README, CHANGELOG and relevant docs in plain words. `/settings` and the `docsEagerness` setting control how eager it is: `off`, `minimal`, `normal` (default), or `eager`.

## static-site UI check

for simple HTML/CSS sites, the built-in playbook says themes use CSS variables only with no hardcoded colors, the theme is saved in `localStorage` and defaults to `prefers-color-scheme`, and the hamburger menu is accessible with visible links, a real background, and proper layering. before a static-site UI task is called done, `aurel ui-check` serves the page, opens it at phone width, clicks the menu to confirm links are visible, and clicks the theme toggle to confirm colors changed across sections. if no headless Chromium/Chrome/Edge browser is available, the proof names which checks were skipped.

```sh
aurel ui-check
```

## overnight builder

`/goal <goal>` or `aurel build "<goal>"` works a goal in small steps with no prompts. after each step it runs the project's check command (tests, verify, or `--verify-command`). it commits only passing steps. a failed step gets one fix attempt; if it still fails, the failure is recorded and the run stops cleanly. a morning report at `.aurel/goal-report.md` lists the goal, done steps with proof and commits, failed steps, and what is left. step and time caps apply.

```sh
aurel build "add retries to the fetch client"
aurel build "fix the parser edge cases" --verify-command "npm test" --max-steps 12
aurel build "refresh the docs" --json
```

![goal report card](docs/screenshots/goal.svg)

## spend brakes and safe mode

settings cap one run: `maxSteps` (30 by default), `maxMinutes` (120 by default), and optional `maxTokens` and `maxCost` (0 turns a cap off). when a cap is hit, the run stops cleanly, keeps the work, and says what was finished and what is left. the prompt status strip shows the cap status, and `/settings` has one entry for each brake.

safe mode asks before destructive actions and shows the exact command that would run: deletes, force push, `reset --hard`, package installs, redirects, and broad shell removes or overwrites. a trusted project can relax it with `"safeMode": false` in `.aurel/settings.json`; the global `safeMode` setting also relaxes it.

![brake status](docs/screenshots/brakes.svg)

## teach by watching and learn from edits

After a task, run `/learn [name]`, or say "remember how I fixed that". AUREL turns the change it just saw, or words you give (`/learn name: steps`), into a named skill in `~/.aurel/self/skills`. The file has `When to use`, `Exact steps` with the real diff, and proof when one was recorded. Secrets are scrubbed. A new skill card shows the full text so you can read it, and `/self edit <name>` edits it in place. Later matching turns see the skill's title and slug in the prompt and read it with `self_read_skill`.

When you change AUREL's own work after a turn, AUREL compares the file with the last agent step before the next turn and records one preference line in `.aurel/notes.md`, for example `user prefers X over Y in path`. Secrets are never stored, and the notes are added to the prompt so the next turn follows them. `/notes` reviews them, `/notes add <text>` adds one, `/notes edit <id> [text]` edits one and `/notes delete <id>` removes one.

![learned skill card](docs/screenshots/learn.svg)

![project notes card](docs/screenshots/notes.svg)

## race whole tasks

`/race <task>` or `aurel race "<task>"` runs the task in two isolated copies. Both attempts run the project's verify command (tests, verify, or `--verify-command`). The proof-passing attempt wins. If both pass, the attempt with the smaller diff wins and the card says why. If both fail, both copies stay reachable and the card reports both failures. The comparison card shows what each attempt changed, verify result, winner and reason.

```sh
aurel race "make the check pass"
aurel race "fix the parser edge case" --verify-command "npm test"
```

## full rewind

`/rewind list` shows each file step, commit step and proof. `/rewind last [n]` or `/rewind <step>` shows exactly what it will undo, then restores files and commits together back to the known good point. In safe mode it asks first. Before changing anything AUREL keeps a backup ref under `refs/aurel/rewind-backup/` in git (or a backup folder outside git) so nothing is lost, and it rolls file writes back if a restore fails.

![rewind card](docs/screenshots/rewind.svg)

![race comparison card](docs/screenshots/race.svg)

## headless run

Run one whole job without the interface. AUREL sets a scope from the task, plans, does the work, runs the verifier, then exits. It never prompts. A write outside the project, a delete, move, or force-push shell command, or an unclassified tool becomes a deny with one plain line saying what was not done. The loop stops at 30 steps by default; `--max-steps N` changes the cap, and the `maxMinutes`, `maxTokens` and `maxCost` settings also apply. When a cap is hit, the verdict is PARTIAL and the work is kept.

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

![unproven marker](docs/screenshots/unproven.svg)

## what is on screen

- top rail: amber `aurel` wordmark, version, project, branch, model chips, context use and state glyph.
- transcript: centered, capped at 108 columns; turn rails for `you`, `aurel` and `thinking`; compact tool lines; result cards capped at 8 lines; red error cards; one-line dim notices.
- prompt card: five rows, with the status strip in the bottom border (`idle · ember · aurel/board · unverified · ctx 12% · ? help`). A braille spinner and elapsed time replace the state word while busy, and the active brake caps appear in amber when a run has caps set.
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
