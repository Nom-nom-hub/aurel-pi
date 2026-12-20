# Changelog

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
