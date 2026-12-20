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

## Cards

A passing verify card shows the verdict, the criteria, the evidence, the pass time, and the check
command that ran:

![verify pass card](screenshots/verify-pass.svg)

A failing verify card shows which criteria failed, the gaps, and the same check footer:

![verify fail card](screenshots/verify-fail.svg)

`aurel doctor` prints the last verdict and its time for the current project, along with the config
directory, Node version, visible provider names, and project trust state.
