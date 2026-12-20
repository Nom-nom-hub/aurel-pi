import { APP_NAME } from "../config.ts";
import type { SourceInfo } from "./source-info.ts";

export type SlashCommandSource = "extension" | "prompt" | "skill";

export interface SlashCommandInfo {
	name: string;
	description?: string;
	source: SlashCommandSource;
	sourceInfo: SourceInfo;
}

export interface BuiltinSlashCommand {
	name: string;
	description: string;
	argumentHint?: string;
	/** AUREL menu grouping. Built-ins without a group sit in the session group. */
	group?: "workflow" | "session";
}

export const BUILTIN_SLASH_COMMANDS: ReadonlyArray<BuiltinSlashCommand> = [
	{
		name: "scope",
		description: "Write or edit the task scope and acceptance criteria",
		argumentHint: "[edit]",
		group: "workflow",
	},
	{ name: "init", description: "Write a starter AUREL.md in this project", group: "workflow" },
	{ name: "help", description: "Show commands and keys", group: "session" },
	{ name: "plan", description: "Order the steps and map each to acceptance criteria", group: "workflow" },
	{ name: "verify", description: "Run an independent, read-only verifier on the scope", group: "workflow" },
	{ name: "proof", description: "Show the last proof of what ran and changed", group: "workflow" },
	{
		name: "rewind",
		description: "List agent file steps or go back to before a step",
		argumentHint: "[step]",
		group: "workflow",
	},
	{
		name: "race",
		description: "Run a task twice with two models in isolated copies and pick a winner",
		argumentHint: "<task>",
		group: "workflow",
	},
	{
		name: "goal",
		description: "Work a goal in small steps with checks and a morning report",
		argumentHint: "<goal>",
		group: "workflow",
	},
	{
		name: "self",
		description: "List or manage self-added tools, skills, and prompt edits",
		argumentHint: "[test|edit|remove|apply|reject] [name]",
		group: "workflow",
	},
	{
		name: "learn",
		description: "Turn recent changes or your words into a reusable self skill",
		argumentHint: "[name] [: words]",
		group: "workflow",
	},
	{
		name: "notes",
		description: "Review, add, edit, or delete project notes learned from user edits",
		argumentHint: "[add|edit|delete] [text]",
		group: "workflow",
	},
	{
		name: "brain",
		description: "Show, refresh, or ask the persistent project map",
		argumentHint: "[refresh|where <question>]",
		group: "workflow",
	},
	{
		name: "explain",
		description: "Explain a file or area in plain words: what it does, parts, risky spots",
		argumentHint: "<file or area>",
		group: "workflow",
	},
	{
		name: "review",
		description: "Second pass over the diff for real bugs, secrets, and injection",
		argumentHint: "[diff]",
		group: "workflow",
	},
	{
		name: "schedule",
		description: "Run saved tasks on a local timer: add, list, remove, with proof and reports",
		argumentHint: "[add|list|remove]",
		group: "workflow",
	},
	{
		name: "multi",
		description: "Work one task across two project folders with per-folder verify and report",
		argumentHint: "<second-folder> <task>",
		group: "workflow",
	},
	{
		name: "watch",
		description: "Run the app check, read logs and console errors, and fix what breaks",
		group: "workflow",
	},
	{
		name: "export-run",
		description: "Export this whole run as one scrubbed file anyone can replay and read",
		argumentHint: "[path]",
		group: "session",
	},
	{
		name: "replay",
		description: "Open and read a shared run file",
		argumentHint: "<run-file>",
		group: "session",
	},
	{ name: "update", description: "Check for a newer AUREL release and install it", group: "session" },
	{ name: "settings", description: "Open settings menu", group: "session" },
	{ name: "model", description: "Select model (opens selector UI)", argumentHint: "<provider/model>" },
	{ name: "tree", description: "Navigate session tree (switch branches)" },
	{ name: "thinking", description: "Set thinking level", argumentHint: "<level>" },
	{ name: "scoped-models", description: "Enable/disable models for Ctrl+P cycling" },
	{ name: "export", description: "Export session (HTML default, or specify path: .html/.jsonl)" },
	{ name: "import", description: "Import a JSONL session, preserving its ID and working directory" },
	{ name: "share", description: "Share session via a Radius artifact or a GitHub gist" },
	{ name: "bug", description: "Report a bug to the AUREL maintainers", argumentHint: "<description>" },
	{ name: "copy", description: "Copy last agent message to clipboard" },
	{ name: "name", description: "Set session display name" },
	{ name: "session", description: "Show session info and stats" },
	{ name: "changelog", description: "Show changelog entries" },
	{ name: "hotkeys", description: "Show all keyboard shortcuts" },
	{ name: "fork", description: "Create a new fork from a previous user message" },
	{ name: "clone", description: "Duplicate the current session at the current position" },
	{ name: "trust", description: "Save project trust decision for future sessions" },
	{ name: "setup", description: "Connect a model provider and save its key", group: "session" },
	{ name: "login", description: "Configure provider authentication", argumentHint: "<provider>" },
	{ name: "logout", description: "Remove provider authentication" },
	{ name: "new", description: "Start a new session" },
	{ name: "compact", description: "Manually compact the session context" },
	{ name: "resume", description: "Resume another session" },
	{ name: "sessions", description: "Switch to another session", group: "session" },
	{ name: "provider", description: "Select a model provider", group: "session" },
	{
		name: "cd",
		description: "Switch to another folder and start a fresh session there",
		argumentHint: "<folder>",
		group: "session",
	},
	{ name: "theme", description: "Select a theme", argumentHint: "<name>", group: "session" },
	{ name: "reload", description: "Reload keybindings, extensions, skills, prompts, themes, and context files" },
	{ name: "quit", description: `Quit ${APP_NAME}` },
];
