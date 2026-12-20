# @aurel/cli

aurel is a coding agent for the terminal. point it at your code. it reads before it writes.

This package ships the `aurel` command, the ember interface, themes and screen voice.

The npm package is not published yet. Run it from a checkout or from a release archive:

```sh
node dist/bundle/cli.js
```

- Config, data and sessions: `~/.aurel`
- Themes: `ember` (default), `graphite`, `parchment`
- Docs and snapshots: [repository README](https://github.com/Nom-nom-hub/aurel-pi)
- 0.6.0: `/schedule` local saved tasks on a timer with proof, reports and hard caps; plain-English asks mapped to rewind, search, test profiling and explain; `/multi` across two folders with per-folder verify; `/watch` crash watch; `/export-run` and `aurel replay` to share a scrubbed run; Windows shell-mismatch and never-kill-user-apps fixes
- 0.5.0: paste an error for a regression-test-first fix, `/brain` project map, `/explain <file or area>`, `/review` before commit, `docsEagerness` setting, and `aurel ui-check` for real browser checks of static-site menus and themes

MIT. See `LICENSE` and `NOTICE` for license and attribution.
