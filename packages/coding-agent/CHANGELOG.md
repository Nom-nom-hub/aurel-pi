# Changelog

## 0.6.0

Scheduled work: save a task on a local timer with `/schedule add "every night" "check for broken deps and run the tests"` (or `aurel schedule add ...`). A small job list supports add, list, remove, run, tick, and a foreground `start` timer with no server. Jobs live in `.aurel/schedules.json`. Every run is headless, leaves proof, and writes a short report in `.aurel/schedules/`. The `scheduledWork` setting (off by default, also in `/settings`) blocks every job until enabled. Clear caps always apply: at most 15 minutes per run and 5 runs per day hard max, with per-job lower caps, a bounded tick, and a bounded job list so a job never runs forever.

Plain-English commands: asks like "undo my last change", "find where this breaks", "make the tests faster", and "explain this file" map to real actions instead of guesses: rewind, search, timed test profiling, and explain. They are built into the guidance with safe examples. In the interactive session, undo runs `/rewind last`, explain runs `/explain` when a file is known, and search and test profiling pass the mapped real-action guidance to the agent.

Multi-repo hands: `/multi <second-folder> <task>` and `aurel multi <folder> "<task>"` work one task across two project folders. AUREL asks for the second folder or takes it from the command, works each folder with its own verify command, and reports per folder in `.aurel/multi-report.md` and the multi-repo card. Safe mode asks for confirmation before touching a folder outside the current repo; the CLI requires `--allow-outside` after you confirm.

Crash watch: `/watch` and `aurel watch` run the app check before the user sees it. Static sites reuse the `ui-check` headless browser path (mobile menu and theme toggle in a fresh temp profile) and collect page errors and console errors; projects with a smoke/UI script run it and read the logs. When something breaks, `/watch` sends a fix pass and `aurel watch --fix` runs the headless fix; learnings land in `.aurel/watch-report.md`. It only uses its own temp profile/process and never closes, restarts, or kills apps the user has open.

Share a run: `/export-run [path]` writes the whole session (messages, commands, results, diffs, and proofs) as one scrubbed file `.aurel/runs/run-<time>.json` plus a readable `.md` twin, and `/replay <file>` or `aurel replay <file>` opens and reads it. Secrets are scrubbed recursively before writing, and the JSON validates before replay.

Windows shell fix (from Teck's session): AUREL now detects the real OS and shell, puts the environment in the system prompt, uses POSIX commands in Git Bash instead of PowerShell cmdlets or python heredocs, blocks mismatched commands up front, and blocks an exact retry of a command that just failed with "command not found" instead of wasting minutes retrying it.

Never kill user apps fix (from Teck's session): a hard built-in rule says never close, restart, or kill a program the user has open (browser, editor, terminal); use a fresh headless browser or temp profile instead. Process-kill commands such as `Stop-Process`, `taskkill`, `pkill`, and `kill` are now in the safe-mode approval list and show the explicit close-or-kill action.

## 0.5.0

Paste an error, get a fix: when you paste a stack trace, failing test output, or a bug report, AUREL recognizes it and switches to fix mode. It finds the cause in the repo, writes a failing regression test first, fixes the bug, keeps the test, and commits the fix with the test. If it cannot fix the bug, it leaves the failing test and reports its path and why. Fix mode is added to the prompt only for that pasted error.

Codebase brain: on first open in a repo, AUREL builds a small persistent map in `.aurel/brain.json` with languages, entry points, key files, and areas such as auth, routes, and data. `/brain` shows it, `/brain refresh` rebuilds it, and `/brain where is auth handled` answers from the map and checks that the named files exist. After each file change the map is updated without a full rescan, and the brain card uses the ember look.

Explain any file: `/explain <file or area>` and plain asks give a short plain-word map of what it does, its main parts, and risky spots. It is short by default; add `--full` for more. Areas are resolved through the codebase map. The explain card uses the ember look. `/explain` is listed in the built-in guidance.

Review mode: before every commit, and on `/review`, a second pass reads the changed diff and attacks it for real secrets, injection, merge conflict markers, and risky edge cases. Only real blockers block a commit, in both agent commits and goal steps; warnings are shown but never block. Blocked commits say what was found with file and line. Review runs from built-in guidance without being asked, and the review card uses the ember look.

Docs that keep up: after a behavior change, AUREL updates README, CHANGELOG, and relevant docs in plain words. The `docsEagerness` setting (`off`, `minimal`, `normal`, `eager`; default `normal`) controls how eager it is and is available in `/settings` and `.aurel/settings.json`.

Static-site UI fix (from Teck's bug report): the built-in guidance now has a static-site UI playbook: themes use CSS variables only with no hardcoded colors, the chosen theme is saved in `localStorage` and defaults to `prefers-color-scheme`, and it applies to every section. The hamburger menu is accessible with `aria-label` and `aria-expanded`, visible links, a real background, and proper layering. A real browser check runs before a static-site UI task may be called done: `aurel ui-check` serves the page, opens it at phone width, clicks the menu and checks links are visible, and clicks the theme toggle and checks colors changed across sections. Interactive replies on static-site UI changes run the check automatically and the proof shows it. If no headless browser is available, the proof names exactly which checks were skipped.

## 0.4.0

Teach by watching: `/learn [name]` or saying "remember how I fixed that" turns the last agent changes, or words you give (`/learn name: steps`), into a named skill in `~/.aurel/self/skills`. The skill file has `When to use`, `Exact steps` with the real diff, and proof when one was recorded. Secrets are scrubbed. A fresh store loads it, `/self` lists it, the prompt lists its title and slug so later matching turns read it with `self_read_skill`, and a new skill card shows the full text with `/self edit <name>` to edit it in place.

Learn from edits: when you change AUREL's work after a turn, AUREL compares the current file with the last agent step before the next turn and records one preference line in `.aurel/notes.md`, such as `user prefers X over Y in path`. Notes are scrubbed so secrets are never stored, are deduped, and are added to the prompt so later turns follow them. `/notes` reviews them, `/notes add <text>` adds one, `/notes edit <id> [text]` edits one, and `/notes delete <id>` removes one. A new notes card follows the ember look.

Race mode for whole tasks: `/race <task>` and `aurel race "<task>"` run both attempts in isolated copies, then both run the project's verify command. The attempt whose proof passes wins. If both pass, the attempt with the smaller diff wins and the card says why. If both fail, neither is dropped: both copies stay reachable and the comparison card reports both failures. The race card shows changes, verify result, winner, reason and copy paths.

Full rewind: `/rewind list` shows file steps, commits and their proofs. `/rewind last [n]` or `/rewind <step>` shows exactly what it will undo, asks first in safe mode, and restores files and commit steps together. Before changing anything it keeps a backup ref under `refs/aurel/rewind-backup/` in git (or a backup folder outside git) so nothing is lost. File writes roll back on failure, and commits are reset to the commit before the first selected commit. Goal steps and verified commands attach their proof to rewind steps.

## 0.3.0

Proof in every reply: every assistant reply is checked in code, not only by prompt. When a reply says work is done, or files changed in that turn, AUREL looks for a passing test or verify run in the same turn. If there is none, the reply gets a clear `unproven` marker with what to run. If a run passed, the actual proof block (command, exit, output, changed file) is attached when the reply omitted it. `aurel verify` and `/verify` remain the proof source; no old result is reused.

Overnight builder: `/goal <goal>` and `aurel build "<goal>"` work a goal in small steps with no prompts. The goal is planned into steps, then after each step AUREL runs the project's check command (tests, verify, or `--verify-command`). Only passing steps are committed. A failed step gets one fix attempt; if it still fails, the failure is recorded and the run stops cleanly. A morning report at `.aurel/goal-report.md` lists the goal, done steps with proof and commits, failed steps with the failing output, and what is left. Step and time caps apply, and `aurel build --json` prints the report as one object.

Spend and time brakes: settings for max steps, max minutes, and optional max tokens and estimated cost per run (`maxSteps`, `maxMinutes`, `maxTokens`, `maxCost`; 0 turns a cap off). Interactive and headless runs stop cleanly when a cap is hit, keep the work done so far, and say what was finished and what is left. The prompt status line shows the cap status, and `/settings` has entries for each brake. Safe mode: destructive actions ask first and show the exact command, including deletes, force push, `reset --hard`, package installs, redirects and broad shell removes or overwrites. A trusted project can relax it with `"safeMode": false` in `.aurel/settings.json`. New `/goal` card and brake status line follow the ember theme. Release assets now include `SHA256SUMS.txt` alongside `SHA256SUMS`.

## 0.2.1

AUREL now remembers the model you pick. `/model` and the `/model` picker save the provider and model id as the user default, including ollama and custom `models.json` entries, and restore it on every start, `aurel <folder>`, new sessions and `/cd`. Loading a provider key later does not reset the saved default, and a one-session model choice from a run does not overwrite it.

In-app updates: AUREL checks quietly for a newer release shortly after start and every 6 hours, and shows one short line with the new version and what changed. It waits for a yes before installing. `/update` checks immediately and shows the same notes. The download is verified against the release's `SHA256SUMS` before anything runs. On Windows, the verified `aurel-setup-<version>.exe` runs quietly after AUREL exits and AUREL starts again in the same folder with the session kept. On Linux and macOS, the verified tarball's binary replaces the current binary and AUREL restarts. Offline checks stay quiet, download or checksum failures show a clear message, and `/settings` has a "Check for updates" switch to turn background checks off. The update prompt and `/update` card use the existing theme and palette.

## 0.2.0

AUREL can now extend itself. It keeps its own additions in `~/.aurel/self` (`C:\Users\<name>\.aurel\self` on Windows; a project can also use `.aurel/self`). Tools are small runnable scripts with a name, one-line description, usage, and a check command. AUREL writes one when it lacks a capability, runs the check, and keeps the tool only when the check passes; failing tools are rejected. Skills are short markdown how-tos listed in the prompt by title and read with `self_read_skill`. Prompt edits are proposed with exact before and after text, shown in the interface, and applied only after the user says yes; history is kept and capped. `/self` lists additions, `/self test <name>` runs a check, `/self remove <name>` takes an addition away, and `self_list`, `self_add_tool`, `self_add_skill`, `self_propose_edit`, `self_test`, `self_read_skill`, `self_remove` let the agent do the same. Every addition gets a one-line log entry. Self additions cannot weaken safety rules, add auto-run flags, remove user questions, or exfiltrate data. The prompt lists owned tool names and skill titles only, so the rules stay short.

Proof-first completion: any done claim ends with a short proof block: the exact command, its result, and the changed file and line. The last proof is saved under `.aurel/proof.json` and shown with `/proof`. A task with no command run is called unverified; reading code is not proof.

Rewind: every agent file change is stored as a step with its diff and timestamp under `.aurel/rewind.json`, including changes in the self folder. `/rewind` lists steps and `/rewind <step>` restores files to before that step. It leaves the user's own edits alone, warns when they overlap, keeps a capped history, and survives restarts.

Race mode: `/race <task>` and `aurel race "<task>"` run the same task twice in isolated copies of the project, with the current model and a second model chosen by the user or the next configured one. It shows changes, check status, proof, time and cost, then keeps the winner and drops the loser copy. If no second model is available it says so before starting.

New `/self`, `/rewind`, `/race`, and `/proof` cards follow the existing theme and palette.

## 0.1.4

AUREL now knows its own command surface. The built-in prompt lists every registered slash command and the `aurel` CLI commands, and states that the list is authoritative, so the model checks it before saying a command or feature is missing. `/help` renders the same list from the live registry, and a parity test keeps the prompt, help card, and registry in step. `/init` now works inside a session.

Model reasoning stays out of the reply. Thinking streams in its own labelled, muted block above the answer, including reasoning tags that providers put inside text content. Copying the last reply returns only the answer.

New projects created with `aurel init` now record the commit attribution rule: commit as the user, with no AI co-author trailers.

## 0.1.3

Fixed a crash in the packaged single-file builds. Built-in themes now live inside the executable, so `/settings`, `/theme`, and every screen that lists themes no longer read `theme/*.json` from next to the binary. If an embedded built-in is missing or unreadable, AUREL falls back to the compiled-in default theme and logs a short warning instead of exiting.

Settings, theme, model, and setup screens now catch errors and return to the prompt with a short error card, such as `something broke opening settings, the rest still works`. The release smoke step now runs the packaged Linux binary in a pseudo-terminal, opens and closes `/settings` and `/theme`, and checks that `/quit` still exits cleanly.

## 0.1.2

Windows users get an installer. Download `aurel-setup-0.1.2.exe` from the release, run it, and `aurel` works in any new terminal. It installs for the current user without an admin prompt, adds `aurel` to PATH, adds a Start menu entry, and adds "Open AUREL here" to the right-click menu on folders. Uninstall removes the files, shortcuts, registry entries, and the PATH entry. The single-file exe and portable zip remain in the release.

`aurel .` opens AUREL in a folder, and a folder dropped onto the Windows exe does the same. `/cd <folder>` switches folders inside AUREL and starts a fresh session there with that folder's `AUREL.md` and `.aurel`. A fresh start in a folder with no `AUREL.md` shows one line: run `aurel init`, or press `i` to make one.

## 0.1.1

Ollama is now a built-in provider. Pick `ollama` in `/setup` or run `/login ollama`; no API key is needed. aurel finds every installed model from the local server at `http://localhost:11434`, or at `OLLAMA_HOST` when set. Models appear in `/model` with the tags Ollama reports, such as `qwen2.5-coder:7b`, and work with the agent loop and `/verify`.

If the server is not running or has no models, the model picker and `/setup` show one short status line: `ollama is not running here, start it.` or a line that says no models are installed and to run `ollama pull <name>`. An `ollama` entry in `models.json` still works and merges with the discovered models without duplicates.

## 0.1.0

First public build of AUREL.

AUREL is a coding agent for the terminal. It reads and searches your code, runs commands, edits files, and keeps a session history. The interface is fullscreen with a top rail, a centered transcript, cards for results, diffs, and workflow output, and a five-row prompt card.

The verifier is separate from the agent that writes the code. `/verify` starts a fresh read-only pass with the saved scope, its acceptance criteria, the working tree status, and the diff. It can run only the check commands declared in the scope. It returns PASS or FAIL with an evidence line for each criterion. The verdict is VERIFIED only when every criterion passes; some passes give PARTIAL, and no passes give FAILED. Edits after a verify mark the result stale.

Headless mode (`aurel run "<task>"`) sets a scope, plans, does the work, runs the verifier, and exits with 0 for VERIFIED, 1 for FAILED or PARTIAL, and 2 when the run could not start. It never prompts: actions that need approval become a deny with one line. `--max-steps N` caps the loop at 30 steps by default; a capped run is PARTIAL.

What is not there yet:

- No import of config or sessions from other coding agents. Set up credentials and sessions again in `~/.aurel`.
- No automatic verification. You still run `/verify` after edits; a file change marks the last verdict stale.
- The verifier is a model check plus the scope's own check commands. It does not prove the code correct.
- Headless runs cannot ask for approval, so outside writes and destructive shell commands are denied.
- No released binaries or install assets yet. Build from a checkout or install the npm package.
