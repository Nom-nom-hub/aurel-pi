# Quickstart

aurel runs in your terminal and works with files on your machine. To use it, you need access to a model through a supported provider. This can be a subscription, an API key, or a local model.

For native Windows setup, read [Windows Setup](windows.md). For Android, read [Termux Setup](termux.md).

## 1. Install aurel

Install aurel with the installer on macOS, Linux, or Windows:

```bash tab="macOS / Linux"
curl -fsSL https://raw.githubusercontent.com/Nom-nom-hub/aurel-pi/main/install.sh | sh
```

```powershell tab="Windows"
powershell -c "irm https://raw.githubusercontent.com/Nom-nom-hub/aurel-pi/main/install.ps1 | iex"
```

Both installers install a release archive and verify its checksum. The npm package is not published yet; use a release archive or run from a checkout. Running from a checkout requires Node.js 22.19 or newer.

With Nix on macOS or Linux, install aurel from its flake. Nix builds aurel from source:

```bash
nix profile add github:Nom-nom-hub/aurel-pi/main
```

Older Nix versions use `nix profile install` instead. Update with `nix profile upgrade aurel`; `aurel update` cannot update a Nix installation. To pin a release, use a tag such as `github:Nom-nom-hub/aurel-pi/v1.0.0` when one is published.

Verify the installation:

```bash
aurel --version
```

## 2. Start aurel

Change to the folder you want aurel to work with, then start it:

```bash
cd /path/to/folder
aurel
```

The working folder helps aurel discover relevant files, instructions, and configuration. aurel also uses it to group saved sessions.

<p align="center"><img src="images/interactive-mode.png" alt="aurel running in a terminal with a conversation, input editor, and status footer" width="750"></p>

The interface shows your conversation, an editor for prompts and commands, and a footer with the current folder, model, and session status. See [Use aurel in the terminal](usage.md) to learn how to add files, run commands, direct ongoing work, and manage results.

## 3. Choose a model

A **model** generates aurel's responses. A **provider** is the service or account aurel uses to access that model.

In aurel, run:

```text
/login
```

Choose a provider, then follow the prompts to use a subscription or store an API key. Run `/model` afterward if you want to select a different available model.

See [Choose a model and provider](models.md) for supported providers, environment-variable authentication, local models, and custom endpoints.

## 4. Give aurel a task

aurel shows each file read, search, command, and edit it performs. It does not ask before every tool call.

Enter a task that matches your work, for example:

```text
Summarize @meeting-notes.md and save the action items to action-items.md.
```

```text
Explain how this repository is structured and how to run its checks.
```

```text
Compare @previous.csv with @current.csv and summarize the important changes.
```

Type `@` in the editor to search for a file instead of entering its full path. When aurel finishes, review its response and any changed files. Use version control or backups for important work. For untrusted or unattended work, use a container or another sandbox. See [Security](security.md).

## Continue later

aurel saves sessions automatically. Exit aurel, then resume the most recent session for the same working folder with:

```bash
aurel --continue
```

Use `/resume` to choose another saved session. See [Continue or branch a session](sessions.md) for session naming, branching, compaction, export, and sharing.

## Next steps

- [Use aurel interactively](usage.md) to learn input, commands, shortcuts, and queued messages.
- [Add instructions](configuration.md#context-files) that aurel should follow whenever it works in a folder.
- [Choose a model and provider](models.md).

### Choose how to customize aurel

Start with the least powerful mechanism that meets your need:

| Need | Start with |
|---|---|
| Give aurel persistent instructions for a folder | [`AGENTS.md`](configuration.md#context-files) |
| Reuse a prompt from the `/` menu | [Prompt template](prompt-templates.md) |
| Add task-specific instructions and supporting files | [Skill](skills.md) |
| Add executable tools, commands, or event handlers | [Extension](extensions.md) |
| Build a custom terminal component | [Terminal UI](tui.md) |
| Connect an unsupported model service | [Custom provider](custom-provider.md) |
| Install or distribute several resources | [aurel package](packages.md) |

## Uninstall aurel

If you used the installer, remove the install directory (`~/.local/share/aurel` on Linux and macOS, or `%LOCALAPPDATA%\Programs\aurel` on Windows) and the matching PATH line or user PATH entry.

Removing aurel does not remove configuration, credentials, sessions, or installed aurel packages from `~/.aurel/`.
