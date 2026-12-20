# Lead and verifier workflow

AUREL separates doing the work from checking it. The **lead** writes and changes code in your
session. The **verifier** is a separate, read-only pass that checks the result against the criteria
you agreed on. The agent that writes the code does not grade its own work.

## Lead

The lead is the agent in your normal chat. It reads files, runs commands, and edits code. When it
changes a file with `write` or `edit`, the task state becomes `stale`: the last verdict no longer
covers the current working tree.

## Verifier

`/verify` starts a fresh agent with an empty message history. It does not see the lead's chat,
reasoning, or prior messages. It sees:

- the saved scope, its acceptance criteria, and the original user request
- the working tree status and diff
- read-only tools: `read`, `glob`, `grep`, `list`, `git_diff`, `git_log`, `git_show`
- `run_check`, which can run only the check commands declared in the scope

The verifier returns one row per criterion with `PASS` or `FAIL` and an evidence line. The overall
verdict is `VERIFIED` only when every criterion passes; some passes give `PARTIAL`, and no passes
give `FAILED`. Missing or malformed rows never count as a pass.

## Commands

- `/scope` writes the objective, in-scope files, out-of-scope note, and 2 to 6 acceptance criteria.
  `/scope edit` changes a saved scope.
- `/plan` maps ordered steps to the criteria they advance. `/plan edit` changes the saved plan.
- `/verify` runs the independent verifier and shows the verify card.
- `/brain` shows, refreshes, or answers questions from the persistent project map.
- `/explain <file or area>` gives a short plain-word map: what it does, main parts, risky spots.
- `/review` runs the second pass over the diff before a commit; real blockers block.
- `aurel ui-check` checks a static site's mobile menu and theme toggle in a real browser.
- `/schedule add <schedule> <task> | list | remove <id>` saves local timed tasks; `aurel schedule run|tick|start` runs them.
- `/multi <second-folder> <task>` works one task across two folders with per-folder verify and report.
- `/watch` and `aurel watch` run the app check, read logs and console errors, and fix what breaks.
- `/export-run` and `/replay <file>` share and open a scrubbed run file.

## When to run `/verify`

Run `/verify` after the lead has changed files and before you accept the work as done. Run it again
after every edit: any successful `write` or `edit` marks the state `stale`.

The status strip on the prompt card shows the current state:

- `unverified`: no full pass yet, or the last verification failed
- `stale`: files changed after the last verdict
- `verified`: every criterion passed and no file changed since

While the state is not `verified`, the completion guard refuses to call the task done and names
what failed or what is unverified. After a failed verdict, it names the failing criteria, for
example: `not done: C2 failed verification. run /verify to check this.`

## Proof in every reply

Every finished reply is checked in code. When the reply says the work is done, or files changed in
that turn, AUREL checks for a passing test, check, or `/verify` run in the same turn. No run gives a
clear `unproven` marker under the reply. A passing run with no proof line in the reply gets the
actual proof block attached: command, exit, output, and changed file. `/verify` and `aurel verify`
stay the proof source, and old results do not count.

## Overnight goal builder

`/goal <goal>` and `aurel build "<goal>"` work a goal in small steps with no prompts. AUREL plans
the goal into ordered steps, runs the step, then runs the project's check command: tests, verify,
or `--verify-command`. Only passing steps are committed. A failed step gets one fix attempt; if it
still fails, the failure is recorded and the run stops. Step and time brakes apply. The morning
report at `.aurel/goal-report.md` lists the goal, done steps with proof and commits, failed steps,
and what is left. Exit codes: `0` all steps passed and checked, `1` stopped early with work kept,
`2` could not start.

## Spend brakes and safe mode

The settings `maxSteps`, `maxMinutes`, `maxTokens` and `maxCost` cap one run. `maxSteps` defaults
to 30 and `maxMinutes` to 120; token and cost caps default to 0 (off). When a cap is hit, AUREL
stops cleanly, keeps the work, and says what was finished and what is left. The prompt status strip
shows the cap status during the run and after a brake stop.

Safe mode is on by default. Destructive actions ask first and show exactly what would run:
deletes, force push, `reset --hard`, package installs, and broad shell removes or overwrites. A
trusted project can relax it with `"safeMode": false` in `.aurel/settings.json`; the global
`safeMode` setting also relaxes it.

## Teach by watching and learn from edits

After a task, `/learn [name]` or saying "remember how I fixed that" saves a named skill in
`~/.aurel/self/skills`. AUREL builds the skill from the recent agent file changes, their diffs and
proof, and any words the user gives (`/learn name: steps`). The skill has `When to use` and
`Exact steps`, secrets are scrubbed, and the skill card shows the full text. `/self edit <name>`
edits it in place; later matching turns see its title and slug in the prompt and can read it.

When the user changes AUREL's work after a turn, AUREL compares the current file with the last
agent step before the next turn and records one preference line in `.aurel/notes.md`. Notes never
store secrets, are deduped, and are added to the prompt so later turns follow them. `/notes`
reviews them, `/notes add <text>` adds one, `/notes edit <id> [text]` edits one, and
`/notes delete <id>` removes one.

## Race whole tasks

`/race <task>` and `aurel race "<task>"` run both attempts in isolated copies, then both run the
project's verify command. The proof-passing attempt wins. If both pass, the smaller diff wins and
the card states why. If both fail, both copies stay reachable and the comparison card reports both
failures. The card lists changes, verify result, winner and reason.

## Full rewind

`/rewind list` shows file steps, commit steps and their proofs. `/rewind last [n]` or
`/rewind <step>` shows what it will undo and restores files and commits together to a known good
point. Safe mode asks before restoring. A backup ref is kept under `refs/aurel/rewind-backup/` in
git (or a backup folder outside git), and file writes are rolled back if a restore fails.

## Paste an error, get a fix

When the user pastes a stack trace, failing test output, or a bug report, AUREL recognizes it and
adds fix-mode guidance to the prompt for that turn. It finds the cause, writes a failing regression
test first, fixes the bug, keeps the test, and commits the fix with the test. If the fix cannot be
made, it leaves the failing test in place and reports its path, the failing output, and why.

## Codebase brain

On first open in a repo, AUREL scans the project and saves a small map to `.aurel/brain.json`:
languages, entry points, key files, and areas such as auth, routes, and data. `/brain` shows the
map, `/brain refresh` rebuilds it, and `/brain where is auth handled` answers from the map plus a
quick check that each named file still exists. Write and edit changes update the map without a full
rescan.

## Explain any file

`/explain <file or area>` and plain asks give a short map in plain words: what it does, main parts
with line numbers, and risky spots. It is short by default; `/explain --full <target>` adds more.
Named areas such as `auth` resolve through the codebase brain.

## Review before commit

Before every commit, and on `/review`, AUREL reads its changed diff a second time and attacks it for
real secrets, injection, merge conflict markers, and risky edge cases. Only a real blocker finding
blocks a commit (agent `git commit` calls and goal steps both check); warnings are shown but never
block. The built-in review skill makes this happen without being asked.

## Docs that keep up

After a behavior change, AUREL updates README, CHANGELOG and relevant docs in plain words. The
`docsEagerness` setting controls it: `off`, `minimal` (one CHANGELOG line), `normal` (default:
README, CHANGELOG and relevant docs when behavior changes), or `eager` (after every change). It is
in `/settings` and `.aurel/settings.json`.

## Static-site UI check

The built-in static-site UI playbook says themes use CSS variables only with no hardcoded colors,
the chosen theme is saved in `localStorage` and defaults to `prefers-color-scheme`, and the theme
applies to every section. The hamburger menu is a real button with `aria-label`, `aria-expanded`,
visible links, a real background, and proper layering.

`aurel ui-check` serves the page, opens it at phone width (390x844), clicks the menu and confirms
links are visible, then clicks the theme toggle and confirms colors changed across sections. An
interactive reply that changed static-site UI files runs this check automatically before the reply
can count as done. Without a headless Chromium/Chrome/Edge browser, the check is recorded as skipped
and the proof names the skipped checks (`mobile menu`, `theme toggle`). Set `AUREL_BROWSER_PATH` or
`--browser <path>` to choose a browser.

## Scheduled work

Saved jobs live in `.aurel/schedules.json` and run headless on a local timer, with no server. `/schedule add "every night" "check for broken deps and run the tests"`, `/schedule list`, and `/schedule remove <id>` manage the list; `aurel schedule run <id>`, `tick`, and `start` run jobs now or in a foreground timer. Each run writes proof and a short report in `.aurel/schedules/`. The `scheduledWork` setting (off by default, also in `/settings`) blocks every job until enabled. Hard caps always apply: at most 15 minutes per run and 5 runs per day, a bounded tick, and a bounded job list.

## Plain-English commands

Plain asks map to real actions: "undo my last change" -> `/rewind last`, "find where this breaks" -> search, "make the tests faster" -> timed test profiling, and "explain this file" -> `/explain`. The mapping and safe examples are in the built-in guidance.

## Multi-repo hands

`/multi <second-folder> <task>` and `aurel multi <folder> "<task>"` work one task across the current folder and a second folder. AUREL asks for or takes the second folder, works each one with its own verify command, and reports per folder in `.aurel/multi-report.md`. In safe mode, touching a folder outside the current repo needs confirmation; the CLI requires `--allow-outside` after you confirm.

## Crash watch

`/watch` and `aurel watch` run the app before you do: static sites reuse the `ui-check` headless browser path and also collect page and console errors; projects with a smoke/UI script run it and read the logs. When something breaks, `/watch` sends a fix pass and `aurel watch --fix` runs the headless fix. The check writes `.aurel/watch-report.md`, uses only its own temp profile/process, and never closes, restarts, or kills an app the user has open.

## Share a run

`/export-run [path]` writes the whole session (messages, commands, results, diffs, proofs) to `.aurel/runs/run-<time>.json` and a readable `.md`, with secrets scrubbed before writing. Open one with `/replay <file>` or `aurel replay <file>`.

## Windows shell and never-kill safety

AUREL detects the real OS and shell and puts it in the system prompt. On Windows, the bash tool runs Git Bash (POSIX), so PowerShell cmdlets and python heredocs are blocked up front; the powershell tool is for PowerShell. A command that just failed with "command not found" is not retried. A hard built-in rule says never close, restart, or kill a program the user has open (browser, editor, terminal); use a fresh headless browser or temp profile. `Stop-Process`, `taskkill`, `pkill`, and `kill` are in the safe-mode approval list.

## Cards

A passing verify card shows the verdict, the criteria, the evidence, the pass time, and the check
command that ran:

![verify pass card](screenshots/verify-pass.svg)

A failing verify card shows which criteria failed, the gaps, and the same check footer:

![verify fail card](screenshots/verify-fail.svg)

`aurel doctor` prints the last verdict and its time for the current project, along with the config
directory, Node version, visible provider names, and project trust state.
