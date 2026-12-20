# changelog

## 0.1.0

First AUREL release, built on the pi engine.

### identity

- Product name and wordmark: AUREL. Command and binary: `aurel`. npm package: `@aurel/cli`.
- Config, data and sessions move to `~/.aurel`. No migration from pi.
- `AUREL_*` environment variables are primary; old `PI_*` names work as fallbacks where practical.
- New `NOTICE` credits pi (earendil-works/pi, MIT); the MIT license and original file headers stay.

### ember interface

- New fullscreen shell: top rail, transcript centered at a 108-column cap, five-row prompt card with the status strip in its bottom border.
- Themes: `ember` (default dark), `graphite` (neutral dark), `parchment` (light).
- AUREL transcript parts: `you`, `aurel` and `thinking` turn rails, compact tool lines, result cards capped at 8 lines, red error cards, one-line dim notices.
- One floating panel component for commands and pickers; one card style for permission, plan and confirm dialogs.
- AUREL markdown, diff and welcome hero styles.
- Startup project trust dialog removed. Projects with `.aurel` resources start untrusted with a one-time line; `/trust` saves a decision.

### proof

- `npm run ui:snapshots` renders 80x24, 120x40 and 190x50 frames as plain text and raw truecolor ANSI in `docs/ui-snapshots/`.
- Focused UI tests cover span cells, line widths, the five-row prompt card, placeholder and cursor separation, selected picker rows and top-rail chip spans.
