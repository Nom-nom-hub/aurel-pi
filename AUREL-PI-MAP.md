# AUREL-PI setup and interface map

Setup and map only. No interface redesign in this change.

## Repository and base

- Repository: https://github.com/Nom-nom-hub/aurel-pi
- Base: https://github.com/earendil-works/pi (MIT). Upstream remote is `upstream`; `origin` is the fork.
- Base commit cloned: `7357c4d6fc0df4237806e3b18483bd3e3b9edb79` (`main`, Pi v1.10.0).
- License headers and attribution stay as in the base. Product name stays AUREL.
- `Nom-nom-hub/aurel` and the old `aurel` folder were not changed.

## Build and run

Node version: `>=22.19.0` (Node 22.19 or newer; tested here with Node v24.22.1, npm 11.19.1). Some optional workspace packages print engine warnings for a newer Node; the CLI and its packages need 22.19+.

1. Install (all systems, from the repository root):

   ```sh
   npm ci --ignore-scripts
   ```

2. Build (all systems):

   ```sh
   npm run hydrate:model-data   # needed once per fresh clone, uses the network
   npm run build:offline        # rebuilds with existing model data, no network
   ```

   `npm run build:offline` failed on a fresh clone until `hydrate:model-data` ran. The build checks the model-data JSON files that git ignores. After they exist, `build:offline` works without network. `npm run build` refreshes model data and then builds.

3. Run the built CLI (all systems):

   ```sh
   node packages/coding-agent/dist/bundle/cli.js
   ```

   The package binary name is `pi` (`packages/coding-agent/package.json` `"bin": {"pi": "dist/bundle/cli.js"}`). Link or install it to use `pi`.

4. Run from source checkout without building:

   - macOS / Linux / Git Bash / WSL: `./pi-test.sh`
   - Windows PowerShell: `.\pi-test.ps1`
   - Windows cmd: `pi-test.bat`
   - You can also run the bundle directly: `node packages/coding-agent/dist/bundle/cli.js`.

Verified on Linux here: the built CLI starts, shows the "Trust project folder?" picker on first run, then the startup banner, editor, footer, and the `/` slash-command menu.

## Interface map

All paths are under `packages/coding-agent/src` unless shown otherwise.

### Entry, renderer and layout

| Area | File | Lines | Notes |
|---|---|---:|---|
| CLI entry | `cli.ts` | 6 | Calls `setupCli()` and `main()`. |
| Main startup | `main.ts` | 1098 | Parses flags, loads settings, picks print / RPC / interactive mode. |
| Interactive mode | `modes/interactive/interactive-mode.ts` | 7548 | `InteractiveMode` owns all screens. Constructor starts line 584. |
| Renderer choice | `modes/interactive/tui-renderer.ts` | 81 | `createInteractiveTui()` chooses `TuiAltScreen` when `tuiMode === "fullscreen"`, else `TuiMainScreen`. |
| Fullscreen layout | `modes/interactive/chat-viewport.ts` | 46 | ScrollView transcript plus fixed input dock. |
| TUI core | `../../tui/src/tui.ts` | 1968 | Base TUI, differential render, focus, overlays. |
| Alt-screen TUI | `../../tui/src/tui-alt-screen.ts` | 1815 | Alternate screen, mouse and keyboard scroll, synchronized output. |
| Main-screen TUI | `../../tui/src/tui-main-screen.ts` | 755 | Inline renderer. |

`tuiMode` defaults to `"fullscreen"` (`core/settings-defaults.ts` line 67). In fullscreen, `interactive-mode.ts` lines 1131-1155 build the tree:

- Scrolling transcript: `ScrollView` (`packages/tui/src/components/scroll-view.ts`, 273 lines) with `follow: "end"`, `primary: true`, `overscroll: "chain"`.
- Fixed dock (bottom, does not scroll): pending messages, status container, widgets above editor, editor (minimum 3 rows), widgets below editor, footer.
- The startup header is added to `headerContainer` inside `documentContainer` (lines 787-791, 1248-1250). So the header scrolls with the transcript; it is not a fixed header. Only the dock is fixed.
- Switching modes at runtime is `switchTuiMode()` (`interactive-mode.ts` line 1061). Fullscreen settings: `fullscreenExitOutput`, `fullscreenScrollbar`, `fullscreenCopyOnSelect`, `fullscreenWheelScrollLines`.
- In `"regular"` mode the same component tree is mounted in the main-screen TUI.

### Screens and components

| Screen / part | Files | Lines | How it draws |
|---|---|---:|---|
| Startup banner and header | `interactive-mode.ts` (lines 1177-1255), `components/pi-logo.ts`, `components/themed-text.ts` | 40, 32 | `BuiltInHeader` with half-block logo (`▀▀█`, `█▀ █`), version, key hints (compact or expanded), `dim` colour for hints. `supportsPiLogo()` falls back to a "Pi vX" wordmark on terminals that cannot draw the logo. |
| First-run notices | `components/first-time-setup.ts`, `components/earendil-announcement.ts`, `components/trust-selector.ts` | 115, 53, 134 | Setup dialog, announcement notice, project trust picker. |
| Transcript container | `interactive-mode.ts` `addMessageToChat` 4160, `renderSessionItems` 4295, `renderSessionEntries` 4405 | — | Adds message components into `documentContainer`. |
| User turns | `components/user-message.ts` | 89 | `Container` + Markdown; `userMessageBg`, `userMessageText`; OSC 133 shell zones. |
| Assistant replies | `components/assistant-message.ts` | 265 | Markdown text; thinking block in `thinkingText` (italic) or hidden label; errors use `theme.fg("error", ...)`. |
| Thinking block | part of `assistant-message.ts`; label from `setHiddenThinkingLabel`; `components/status-indicator.ts` | 123 | Working, retry, compaction and branch-summary loaders; drawn inside the editor top border. |
| Tool calls and results | `components/tool-execution.ts`, `components/bash-execution.ts`, `components/diff.ts` | 427, 232, 155 | `Box` with `toolPendingBg`, `toolSuccessBg`, `toolErrorBg`; fallback text `toolTitle`, `toolOutput`; output cut at 10 lines until expanded; per-tool renderers; diff colours `toolDiffAdded`, `toolDiffRemoved`, `toolDiffContext`. |
| Notices and status messages | `interactive-mode.ts` `showStatus` 4105, `addMessageToChat` 4160; `components/compacted-history-notice.ts`, `compaction-summary-message.ts`, `branch-summary-message.ts`, `custom-message.ts`, `custom-entry.ts`, `skill-invocation-message.ts` | 33, 100, 99, 138, 70, 96 | Status text uses `dim`; notices are added to the transcript. |
| Markdown | `../../tui/src/components/markdown.ts`, `components/mermaid.ts`, `components/markdown-transform.ts` | 1269, 110, 36 | Markdown renderer uses `MarkdownTheme` from the active theme. |
| Editor input box | `../../tui/src/components/editor.ts`, `components/custom-editor.ts`, `components/dynamic-border.ts` | 2576, 173, 25 | `CustomEditor` extends `Editor`; app key actions, autocomplete keys, image paste, border colour change. Border wraps editor and the working indicator. |
| Footer / status line | `components/footer.ts`, `components/keybinding-hints.ts` | 298, 48 | Two lines: working directory, git branch, session name; token counts, cost, context percent, model and thinking level. Extension statuses add a third line. Colours: `dim`; context above 70% `warning`, above 90% `error`. |
| Working indicator | `components/status-indicator.ts`, `components/bordered-loader.ts`, `components/countdown-timer.ts` | 123, 68, 39 | Loader sits in the top border of the editor. |
| Autocomplete and slash menu | `../../tui/src/autocomplete.ts`, `../../tui/src/components/editor.ts`, `../../tui/src/components/select-list.ts`, `core/slash-commands.ts` | 881, 2576, 281, 44 | `CombinedAutocompleteProvider` completes slash commands, `@` files, and paths (uses `fd`). `BUILTIN_SLASH_COMMANDS` holds 26 commands. The editor draws a SelectList style menu above the input. `setupAutocompleteProvider` 975, `createBaseAutocompleteProvider` 879 in `interactive-mode.ts`. |
| Model picker | `components/model-selector.ts`, `interactive-mode.ts` `showModelSelector` 5720 | 447 | Own `Container` + `Input` search + list (not `SelectList`). Arrow keys wrap, page keys, Enter selects, Esc cancels, Ctrl+S saves default, Tab toggles scope. Hardcoded markers `→`, `✓`. |
| Provider / login pickers | `components/oauth-selector.ts`, `components/login-dialog.ts`, `components/provider-brand.ts`, `interactive-mode.ts` 6278-6666 | 275, 330, 73 | Login auth type, provider picker, ambient auth dialog, login device-code flow. |
| Settings / theme | `components/settings-selector.ts`, `components/settings-submenu.ts`, `components/theme-selector.ts`, `components/scoped-models-selector.ts` | 1051, 263, 67, 422 | `SettingsList` based; theme submenu previews on change. |
| Session / tree pickers | `components/session-selector.ts`, `session-selector-search.ts`, `components/tree-selector.ts`, `components/user-message-selector.ts` | 1069, 260, 1447, 170 | `/resume`, `/session`, `/tree`, `/fork`. |
| Other pickers | `components/thinking-selector.ts`, `trust-selector.ts`, `config-selector.ts`, `show-images-selector.ts`, `extension-selector.ts` | 157, 134, 940, 50, 131 | Thinking level, project trust, resource config, image display, extension dialogs. |
| Extension dialogs | `components/extension-input.ts`, `components/extension-editor.ts`, `interactive-mode.ts` 2988-3190 | 94, 145 | `select`, `confirm`, `input`, `notify`, multi-line editor. |
| Selector host | `interactive-mode.ts` `showSelector` 5253 | — | Replaces the editor in `editorContainer` while a picker is open. |

TUI helper components in `packages/tui/src/components/`: `editor.ts` 2576, `select-list.ts` 281, `settings-list.ts` 335, `scroll-view.ts` 273, `box.ts` 149, `markdown.ts` 1269, `input.ts` 505. Keys live in `packages/tui/src/keys.ts` (1515), `keybindings.ts` (339).

### Themes: interface, registration, selection

| File | Lines | Role |
|---|---:|---|
| `modes/interactive/theme/theme.ts` | 1111 | `Theme` class (~line 195): `fg`, `bg`, `bold`, `italic`, `underline`, `inverse`, `strikethrough`, `getFgAnsi`, `getBgAnsi`, `getColorMode`, border and thinking helpers. Builds `MarkdownTheme`, `EditorTheme`, `SelectListTheme`, `SettingsListTheme` (~1059-1110). Loads built-in, user and project themes; hot-reloads the active file; exposes global `theme` Proxy. |
| `modes/interactive/theme/theme-tokens.ts` | 121 | Metadata for 56 colour roles. |
| `modes/interactive/theme/theme-schema.ts` | 146 | Strict TypeBox schema for theme JSON. |
| `modes/interactive/theme/theme-controller.ts` | 253 | Applies the setting, asks the terminal for its colours (100 ms timeout), follows light/dark changes, previews themes. |
| `modes/interactive/theme/system-theme.ts` | 655 | Builds the `system` theme from the terminal palette with contrast rules. |
| `modes/interactive/theme/dark.json`, `light.json` | 78 each | Built-in themes; fields `$schema`, `name`, `appearance`, `vars`, `colors`, `export`. |

- Built-in themes: `system` (default), `dark`, `light`.
- Custom theme: JSON file at `<agent-dir>/themes/<name>.json` (default `~/.pi/agent/themes/`) or project `.pi/themes/` after trust. `--theme <path>` loads a file or directory; `--use-theme <name>` sets it for one run.
- Selection: `theme` in `settings.json` is `"dark"`, `"light"`, `"light/dark"` (follow terminal), or a custom name. `/settings` > Theme saves it. `onThemeChange()` listeners invalidate and redraw.
- Theme token list (56): `accent`, `border`, `borderAccent`, `borderMuted`, `success`, `error`, `warning`, `muted`, `dim`, `text`, `thinkingText`, `scrollbarTrack`, `scrollbarThumb`, `selectedBg`, `searchMatchBg`, `searchMatchText`, `userMessageBg`, `userMessageText`, `customMessageBg`, `customMessageText`, `customMessageLabel`, `toolPendingBg`, `toolSuccessBg`, `toolErrorBg`, `toolTitle`, `toolOutput`, `mdHeading`, `mdLink`, `mdLinkUrl`, `mdCode`, `mdCodeBlock`, `mdCodeBlockBorder`, `mdQuote`, `mdQuoteBorder`, `mdHr`, `mdListBullet`, `toolDiffAdded`, `toolDiffRemoved`, `toolDiffContext`, `syntaxComment`, `syntaxKeyword`, `syntaxFunction`, `syntaxVariable`, `syntaxString`, `syntaxNumber`, `syntaxType`, `syntaxOperator`, `syntaxPunctuation`, `thinkingOff`, `thinkingMinimal`, `thinkingLow`, `thinkingMedium`, `thinkingHigh`, `thinkingXhigh`, `thinkingMax`, `bashMode`. The `export` section colours HTML export pages.

Every component reads the active `Theme` object (directly or through the adapters above). This covers colours, bold/italic and borders.

### Theme colours versus hardcoded layout and characters

Theme colours control: foreground and background colours for all text, panels, tool boxes, diffs, Markdown, syntax, thinking levels, selection, scrollbar, search matches and bash mode. Border colours come from tokens (`border`, `borderAccent`, `borderMuted`, plus thinking/bash mode border helpers).

Hardcoded code controls the layout and characters:

- Box borders, padding and rounding (`packages/tui/src/components/box.ts`); editor box drawing; ScrollView and dock sizes and minimum heights in `chat-viewport.ts` (editor minimum 3 rows); footer fixed two-line layout and third extension status line; truncation limits (tool output 10 lines, `visual-truncate.ts`).
- Logo: half-block characters and "Pi" wordmark in `components/pi-logo.ts`; version and hint text in `interactive-mode.ts`; onboarding and help sentences.
- Key hint strings and separators (`·` in compact hints, `→`, `✓`, bullets in selectors and settings lists). The list marker `→` and checkmark `✓` are literal text in components such as `model-selector.ts`, not theme tokens.
- Text labels: "Working", "Thinking...", "Trust project folder?", slash command descriptions, settings labels, footer labels and percent calculations.
- Picker behaviour and layout: own search/input/list layout in `model-selector.ts`; `SelectList` and `SettingsList` drawing; editor autocomplete menu layout; overlay and dialog placement.
- OSC 133 zones, spinner frames and timings, fullscreen scroll and copy settings.
- Some "layout" colours are theme-token driven through helpers: working/thinking border colours (`getThinkingBorderColor`, `getBashModeBorderColor`), scrollbar colours passed into `ScrollView`, search match colours passed into the renderer.

So a new look needs both: new theme tokens/values for colour, and edits to components/TUI code for shape, spacing, typography, characters, labels and layout. A theme file alone changes colour only.

### Key handling

- App keybindings: `core/keybindings.ts` (377 lines), `APP_KEYBINDINGS`. Defaults: `app.interrupt` Esc, `app.clear` Ctrl+C, `app.exit` Ctrl+D, `app.suspend` Ctrl+Z, `app.thinking.cycle` Shift+Tab, `app.model.cycleForward` Ctrl+P, `app.model.cycleBackward` Shift+Ctrl+P / Alt+P, `app.model.select` Ctrl+L, `app.tools.expand` Ctrl+O, `app.thinking.toggle` Ctrl+T, `app.editor.external` Ctrl+G, `app.message.followUp` Alt+Enter / Ctrl+Q, `app.message.dequeue` Alt+Up / Alt+Q, `app.clipboard.pasteImage` Ctrl+V, `app.models.save` Ctrl+S. Session keys are unset by default. User file: `<agent-dir>/keybindings.json`.
- TUI keybindings: `packages/tui/src/keybindings.ts` (339 lines), `TUI_KEYBINDINGS`. Selection keys: `tui.select.up`, `tui.select.down`, `tui.select.pageUp`, `tui.select.pageDown`, `tui.select.confirm`, `tui.select.cancel`. The editor's autocomplete also uses `tui.select.*`, plus `tui.editor.*` editing keys.
- Slash menu: typing `/` opens the autocomplete list; Up/Down move, PageUp/PageDown page, Enter or Tab accept, Esc closes. The editor handles these keys; completion providers are stacked (`CombinedAutocompleteProvider` plus extension providers via `addAutocompleteProvider`).
- Pickers: `SelectList` and `SettingsList` use `tui.select.*`. The model picker has its own keys: arrows wrap, page keys, Enter select, Esc cancel, Ctrl+S save as default, Tab toggle scope. Session and tree selectors have their own action keys (search, delete, rename, branch actions, Ctrl+D delete session in `/resume`).
- `setupKeyHandlers()` at `interactive-mode.ts` 3319; submit handling at 3451; Ctrl+C/Ctrl+D at 4601/4611.

## Extension points

- **Themes**: add a JSON theme at `<agent-dir>/themes/<name>.json` or pass `--theme`; extensions can also return `themePaths` from `resources_discover`. Extensions can call `ctx.ui.getAllThemes()`, `getTheme()`, `setTheme()` and read `ctx.ui.theme`.
- **Extensions**: TypeScript or JavaScript modules that export a default function taking `ExtensionAPI`. Auto-discovered from `~/.pi/agent/extensions/*.ts` (or `.js`), `~/.pi/agent/extensions/*/index.ts` (or `index.js`), subdirectories with `package.json` `pi.extensions`, and the same layouts under project `.pi/extensions/` after trust. Also load with `pi -e <path>` or list in settings `extensions`; packages via `pi install`. Loader: `core/extensions/loader.ts` (936), runner: `runner.ts` (1578), types: `types.ts` (2378), API: `index.ts` (233).
- **Custom UI from an extension**: `ExtensionUIContext` (`core/extensions/types.ts`, line 174) offers:
  - `ctx.ui.custom(factory, { overlay, overlayOptions, onHandle, blocked })` — show a component with keyboard focus, as an inline component or overlay. The factory receives `(tui, theme, keybindings, done)` and returns a `Component`.
  - `ctx.ui.setHeader(factory)` — replace the startup header in the transcript container.
  - `ctx.ui.setFooter(factory)` — replace the footer; factory gets `FooterDataProvider`.
  - `ctx.ui.setWidget(key, content, { placement: "aboveEditor" | "belowEditor" })` — fixed widget in the dock, string lines or component.
  - `ctx.ui.setEditorComponent(factory)` — replace the editor; extend `CustomEditor` and call `super.handleInput()`.
  - `ctx.ui.addAutocompleteProvider(factory)` — wrap the current autocomplete provider.
  - `select`, `confirm`, `input`, `editor`, `notify`, `setStatus`, `setWorkingMessage`, `setWorkingVisible`, `setWorkingIndicator`, `setHiddenThinkingLabel`, `setTitle`, `pasteToEditor`, `setEditorText`, `getEditorText`, `getToolsExpanded`, `setToolsExpanded`.
  - `registerTool()` with `renderCall` / `renderResult` and `renderShell: "default" | "self"` — custom tool row drawing. `registerCommand`, `registerShortcut`, CLI flags and events also exist.
  - Docs: `packages/coding-agent/docs/extensions.md`, `docs/tui.md`, `docs/themes.md`.
- **TUI library**: `Component` (render + handleInput + invalidate), `TUI`, `OverlayHandle`, `OverlayOptions`, `EditorTheme`, `MarkdownTheme`, `SelectListTheme`, `CURSOR_MARKER`.

## At-rest storage

Agent directory defaults to `~/.pi/agent`; change with `PI_CODING_AGENT_DIR`, `--agent-dir`, or `<APP>_CODING_AGENT_DIR`. Project files under `.pi/` load after project trust. Paths defined in `src/config.ts` (697 lines).

| Data | Location | Format |
|---|---|---|
| Settings | `<agent-dir>/settings.json`; project `.pi/settings.json` | JSON. Includes `defaultProvider`, `defaultModel`, `defaultThinkingLevel`, `theme`, `tuiMode`, `fullscreen*`, `extensions`, `enabledModels` and others. Managed by `core/settings-manager.ts` (1485). |
| Provider credentials | `<agent-dir>/auth.json` | JSON map provider → `{ "type": "api_key", "key": "...", "env": "..." }` or `{ "type": "oauth", "access": "...", "refresh": "...", "expires": ... }`. File mode 0600, file-locked. Env vars also work. |
| Custom models and overrides | `<agent-dir>/models.json` | JSON with `providers`, models, `modelOverrides`; supports env interpolation and `!command` values. Validated by schema in `core/model-config.ts`; `core/model-registry.ts` (244) resolves it. |
| Cached model catalog | `<agent-dir>/models-store.json` | JSON cache from `FileModelsStore`. |
| Keybindings | `<agent-dir>/keybindings.json` | JSON key → key list overrides. |
| Themes | `<agent-dir>/themes/<name>.json`; project `.pi/themes/` | Theme JSON (`name`, `appearance`, `vars`, `colors`, `export`). |
| Extensions, skills, prompts, context | `<agent-dir>/extensions/`, `skills/`, `prompts/`, `AGENTS.md`, `SYSTEM.md`; project `.pi/...` | Source files and Markdown. |
| Session transcripts | `<agent-dir>/sessions/--<encoded-cwd>--/<timestamp>_<session-id>.jsonl` | JSON Lines, current version 3 (`CURRENT_SESSION_VERSION = 3` in `core/session-manager.ts`, 2066 lines). First line is a `session` header (`id`, `timestamp`, `cwd`, `version`, optional `parentSession`). Following entries have `type`, `id`, `parentId`, `timestamp`: `message`, `model_change` (`provider`, `modelId`), `thinking_level_change`, `usage`, `compaction`, `context_edit`, `branch_summary`, `custom`, `custom_message`, `label`, `session_info`. Entries form a tree through `parentId`. Docs: `docs/session-format.md`. |

## What a full UI redesign would touch

1. **Theme tokens and files** — `theme/theme-tokens.ts`, `theme-schema.ts`, `dark.json`, `light.json`, `system-theme.ts`, and the helpers at the end of `theme.ts`. Needed for any new palette or named roles.
2. **TUI primitives** — `packages/tui/src`: `box.ts`, `select-list.ts`, `settings-list.ts`, `scroll-view.ts`, `editor.ts`, `markdown.ts`, `input.ts`, `tui-alt-screen.ts`, `tui-main-screen.ts`, `tui.ts` for borders, spacing, symbols, scroll and input look.
3. **Coding-agent components** — `components/pi-logo.ts`, `themed-text.ts`, `user-message.ts`, `assistant-message.ts`, `tool-execution.ts`, `bash-execution.ts`, `footer.ts`, `status-indicator.ts`, `custom-editor.ts`, `keybinding-hints.ts`, and the pickers (`model-selector.ts`, `settings-selector.ts`, `theme-selector.ts`, `session-selector.ts`, `tree-selector.ts`, `oauth-selector.ts`, `login-dialog.ts`, `scoped-models-selector.ts`, and the rest) for their hardcoded layout, text, markers and actions.
4. **InteractiveMode** — `interactive-mode.ts` (7548 lines): header construction (1177-1255), viewport mount (1131-1155), selector slot (5253), status/message rendering (4105, 4160, 4295, 4405), key handlers (3319), submit handling (3451), working indicator wiring, startup and trust flow.
5. **Layout** — `chat-viewport.ts` and the fullscreen/regular choice in `tui-renderer.ts` if the shell changes (fixed header versus scrolling header, dock composition, minimum sizes).
6. **Keys and labels** — `core/keybindings.ts`, `packages/tui/src/keybindings.ts`, `core/slash-commands.ts`, and all user-visible strings.
7. **Extension surface** — keep `ExtensionUIContext` and the theme/search/editor adapters stable if extensions must keep working. `core/extensions/types.ts` defines the contract.
8. **Docs and tests** — `packages/coding-agent/docs/{themes,tui,extensions,keybindings,slash-commands}.md` and the matching tests under `packages/coding-agent/test` and `packages/tui/test`.

## Test suite results on this machine (Linux, Node v24.22.1)

- `./test.sh` (the full suite, isolated home, no API keys) started. `scripts` node:test passed (68/68) and `pi-tui` node:test passed. The vitest run then stopped with an unhandled error: the `packages/env` test setup runs `packages/env/scripts/build-daemon.mjs`, which needs `cargo` (Rust), and `cargo` is not installed here. The complete vitest summary was not produced. No test failure in the coding-agent code was shown.
- A second focused run for the `pi-coding-agent`, `pi-coding-agent-isolated`, `pi-ai` and `pi-agent-core` vitest projects passed: 569 test files passed, 35 skipped (604 total); 5764 tests passed, 962 skipped (6726 total); 139 s. The skipped tests are the ones that opt into network or credentials or are platform-specific.
- `test.sh` needs `rg` and `fd` on PATH. The CLI auto-downloaded `fd` to `<agent-dir>/bin/fd`; it was copied to `/tmp/aurel-bin` for the test PATH.
- LLM-dependent and live-network tests do not run without provider credentials. The repo's suite runs offline with `PI_OFFLINE=1`; `./test.sh` clears API keys. End-to-end tests need real API keys and endpoint variables and are not part of `./test.sh`.
