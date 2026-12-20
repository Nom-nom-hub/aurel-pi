/** Approval rules for writes outside the project and destructive shell commands. */
import { basename } from "node:path";
import { APPROVAL_STRINGS } from "../modes/interactive/aurel/strings/approval.ts";
import { isPathWithin, resolvePath } from "../utils/paths.ts";

export type ApprovalKind =
	| "write-outside"
	| "edit-outside"
	| "bash-delete"
	| "bash-move"
	| "bash-force-push"
	| "bash-reset-hard"
	| "bash-install"
	| "bash-overwrite"
	| "bash-kill-process"
	| "tool-unclassified";
export type ApprovalChoice = "allow-once" | "allow-session" | "deny";

export interface ApprovalRequest {
	kind: ApprovalKind;
	/** One plain line describing what the action does. */
	action: string;
	/** Exact file target or shell command. */
	target: string;
	/** Session-memory key: exact kind plus exact target. */
	key: string;
}

const DELETE_COMMANDS = new Set([
	"rm",
	"rmdir",
	"unlink",
	"shred",
	"srm",
	"trash",
	"del",
	"erase",
	"rd",
	"remove-item",
	"ri",
]);
const MOVE_COMMANDS = new Set(["mv", "move", "ren", "rename", "move-item", "mi"]);
// Closing or killing a running program can lose the user's work; always ask in safe mode.
const KILL_PROCESS_COMMANDS = new Set([
	"kill",
	"pkill",
	"killall",
	"taskkill",
	"tskill",
	"stop-process",
	"spps",
	"kill-process",
	"stop-service",
]);
const OVERWRITE_COMMANDS = new Set([
	"cp",
	"copy",
	"copy-item",
	"cpi",
	"rsync",
	"robocopy",
	"tee",
	"dd",
	"truncate",
	"install",
	"scp",
	"set-content",
	"add-content",
	"out-file",
]);
const PACKAGE_INSTALLERS = new Set([
	"npm",
	"pnpm",
	"yarn",
	"bun",
	"pip",
	"pip3",
	"pipx",
	"uv",
	"poetry",
	"pipenv",
	"conda",
	"mamba",
	"apt",
	"apt-get",
	"dnf",
	"yum",
	"apk",
	"pacman",
	"zypper",
	"brew",
	"port",
	"choco",
	"winget",
	"scoop",
	"cargo",
	"go",
	"gem",
	"composer",
	"dotnet",
	"nuget",
]);
const INSTALL_SUBCOMMANDS = new Set(["install", "i", "add", "ci", "require", "upgrade", "update"]);
const SHELL_WRAPPERS = new Set(["sudo", "doas", "env", "command", "builtin", "nohup", "time", "exec", "xargs"]);
const WRAPPER_OPTIONS_WITH_VALUE = new Set(["-u", "-g", "-C", "-h", "-p", "-n", "-I", "-L", "-P", "-s"]);

function commandName(token: string): string {
	return basename(token)
		.toLowerCase()
		.replace(/\.exe$/, "");
}

/** Split a shell command into simple command token lists. */
export function splitShellSegments(command: string): string[][] {
	const segments: string[][] = [];
	let tokens: string[] = [];
	let word = "";
	let quote: "'" | '"' | null = null;
	let escaped = false;
	const pushWord = () => {
		if (word.length > 0) {
			tokens.push(word);
			word = "";
		}
	};
	const pushSegment = () => {
		pushWord();
		if (tokens.length > 0) {
			segments.push(tokens);
			tokens = [];
		}
	};
	for (const char of command) {
		if (escaped) {
			word += char;
			escaped = false;
			continue;
		}
		if (quote) {
			if (char === quote) {
				quote = null;
				continue;
			}
			if (char === "\\" && quote === '"') {
				escaped = true;
				continue;
			}
			word += char;
			continue;
		}
		if (char === "\\") {
			escaped = true;
			continue;
		}
		if (char === "'" || char === '"') {
			quote = char;
			continue;
		}
		if (/\s/.test(char)) {
			pushWord();
			continue;
		}
		if (";|&\n()".includes(char)) {
			pushSegment();
			continue;
		}
		word += char;
	}
	pushSegment();
	return segments;
}

function parseGitCommand(args: string[]): { subcommand?: string; rest: string[] } {
	let index = 0;
	const optionsWithValue = new Set([
		"-C",
		"-c",
		"--git-dir",
		"--work-tree",
		"--namespace",
		"--config-env",
		"--exec-path",
	]);
	while (index < args.length) {
		const arg = args[index]!;
		if (arg === "--") {
			index += 1;
			break;
		}
		if (!arg.startsWith("-")) break;
		index += optionsWithValue.has(arg) ? 2 : 1;
	}
	const subcommand = args[index];
	return { subcommand, rest: args.slice(index + 1) };
}

function isForcePushFlag(arg: string): boolean {
	if (
		arg === "--force" ||
		arg === "--force-with-lease" ||
		arg.startsWith("--force-with-lease=") ||
		arg === "--force-if-includes" ||
		arg === "--mirror"
	) {
		return true;
	}
	return /^-[^-]/.test(arg) && arg.includes("f");
}

function isForcePush(gitArgs: string[]): boolean {
	return gitArgs.some((arg) => isForcePushFlag(arg) || (arg.startsWith("+") && arg.length > 1));
}

function isPackageInstall(command: string, args: string[]): boolean {
	if (!PACKAGE_INSTALLERS.has(command)) return false;
	const first = args.find((arg) => !arg.startsWith("-"))?.toLowerCase();
	if (command === "dotnet")
		return args.some((arg) => arg.toLowerCase() === "add") && args.some((arg) => arg.toLowerCase() === "package");
	if (command === "uv")
		return first === "pip" ? args.includes("install") : first === "add" || first === "sync" || first === "install";
	if (command === "python" || command === "python3") return false;
	if (command === "pacman") return args.some((arg) => arg === "-S" || arg === "--sync");
	if (command === "apk") return first === "add";
	if (command === "go") return first === "install" || first === "get";
	if (command === "npm" || command === "pnpm" || command === "yarn" || command === "bun") {
		return Boolean(first && INSTALL_SUBCOMMANDS.has(first));
	}
	return Boolean(first && INSTALL_SUBCOMMANDS.has(first));
}

function isInlineEdit(command: string, _args: string[], rawTokens: string[]): boolean {
	if (command === "sed" || command === "perl") {
		return rawTokens.some(
			(arg) => arg === "-i" || arg.startsWith("-i") || arg === "--in-place" || arg.startsWith("--in-place="),
		);
	}
	return false;
}

/** True when an unquoted `>` or `>>` redirect writes to a real file rather than a device or fd. */
function hasFileRedirect(command: string): boolean {
	let quote: "'" | '"' | null = null;
	let escaped = false;
	for (let index = 0; index < command.length; index++) {
		const char = command[index]!;
		if (escaped) {
			escaped = false;
			continue;
		}
		if (quote) {
			if (char === "\\" && quote === '"') {
				escaped = true;
				continue;
			}
			if (char === quote) quote = null;
			continue;
		}
		if (char === "\\") {
			escaped = true;
			continue;
		}
		if (char === "'" || char === '"') {
			quote = char;
			continue;
		}
		if (char !== ">") continue;
		// Skip >>, >&, >|, and compare operators like 2>&1.
		let cursor = index + 1;
		if (command[cursor] === ">") cursor += 1;
		while (cursor < command.length && /\s/.test(command[cursor]!)) cursor += 1;
		const rest = command.slice(cursor);
		const target = rest.split(/[\s;|&()]/)[0] ?? "";
		if (!target || target.startsWith("&") || target.startsWith("|")) {
			index = cursor - 1;
			continue;
		}
		if (/^(?:\/dev\/(?:null|stdout|stderr|tty)|\$null|nul|con)$/i.test(target)) {
			index = cursor - 1;
			continue;
		}
		return true;
	}
	return false;
}

function classifySimpleCommand(tokens: string[]): ApprovalKind | undefined {
	let index = 0;
	while (index < tokens.length) {
		const token = tokens[index]!;
		if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) {
			index += 1;
			continue;
		}
		const name = commandName(token);
		if (!SHELL_WRAPPERS.has(name)) break;
		index += 1;
		while (index < tokens.length && tokens[index]!.startsWith("-")) {
			const option = tokens[index]!;
			index += WRAPPER_OPTIONS_WITH_VALUE.has(option) ? 2 : 1;
		}
	}
	if (index >= tokens.length) return undefined;
	const command = commandName(tokens[index]!);
	const args = tokens.slice(index + 1);

	if (["bash", "sh", "zsh", "dash", "ksh"].includes(command)) {
		const flagIndex = args.findIndex((arg) => arg === "-c" || arg === "-lc");
		if (flagIndex >= 0 && args[flagIndex + 1]) return classifyShellCommand(args[flagIndex + 1]!);
		return undefined;
	}
	if (command === "git") {
		const { subcommand, rest } = parseGitCommand(args);
		if (subcommand === "push") {
			return isForcePush(rest) ? "bash-force-push" : undefined;
		}
		if (subcommand === "reset" && rest.some((arg) => arg === "--hard")) return "bash-reset-hard";
		if (subcommand === "rm") return "bash-delete";
		if (subcommand === "mv") return "bash-move";
		if (
			subcommand === "clean" &&
			rest.some((arg) => arg === "--force" || (/^-[^-]/.test(arg) && arg.includes("f")))
		) {
			return "bash-delete";
		}
		if (subcommand === "checkout" || subcommand === "restore") {
			if (rest.some((arg) => arg === "." || arg === "--" || arg === "-f" || arg === "--force"))
				return "bash-overwrite";
		}
		return undefined;
	}
	// Python module installs: python -m pip install ...
	if (["python", "python3", "py"].includes(command)) {
		const pipIndex = args.findIndex((arg) => arg === "pip" || arg === "pip3");
		if (pipIndex >= 0 && args.slice(pipIndex + 1).some((arg) => arg.toLowerCase() === "install"))
			return "bash-install";
		return undefined;
	}
	if (KILL_PROCESS_COMMANDS.has(command)) return "bash-kill-process";
	if (command === "wmic" && args.some((arg) => arg.toLowerCase() === "terminate")) return "bash-kill-process";
	if (command === "powershell" || command === "pwsh") {
		const nested = args.findIndex((arg) => arg === "-c" || arg === "-command");
		const script = nested >= 0 ? args.slice(nested + 1).join(" ") : "";
		if (/\b(stop-process|taskkill|spps|stop-service|kill-process)\b/i.test(script)) return "bash-kill-process";
	}
	if (isPackageInstall(command, args)) return "bash-install";
	if (DELETE_COMMANDS.has(command)) return "bash-delete";
	if (MOVE_COMMANDS.has(command)) return "bash-move";
	if (OVERWRITE_COMMANDS.has(command)) return "bash-overwrite";
	if (isInlineEdit(command, args, tokens)) return "bash-overwrite";
	if (command === "find" && args.includes("-delete")) return "bash-delete";
	if (command === "find" && args.some((arg) => arg === "-exec" || arg === "-execdir")) {
		const execIndex = args.findIndex((arg) => arg === "-exec" || arg === "-execdir");
		const nested = args[execIndex + 1];
		if (nested && DELETE_COMMANDS.has(commandName(nested))) return "bash-delete";
	}
	return undefined;
}

function classifyShellCommand(command: string): ApprovalKind | undefined {
	// Hard resets and deletes take priority over a redirect on the same command line.
	let kind: ApprovalKind | undefined;
	for (const segment of splitShellSegments(command)) {
		const next = classifySimpleCommand(segment);
		if (!next) continue;
		if (
			next === "bash-delete" ||
			next === "bash-reset-hard" ||
			next === "bash-force-push" ||
			next === "bash-kill-process"
		)
			return next;
		kind ??= next;
	}
	if (kind) return kind;
	if (hasFileRedirect(command)) return "bash-overwrite";
	return undefined;
}

function actionForKind(kind: ApprovalKind): string {
	return APPROVAL_STRINGS.actions[kind];
}

export function approvalKey(kind: ApprovalKind, target: string): string {
	return `${kind}:${target}`;
}

const READ_ONLY_TOOL_NAMES = new Set(["read", "grep", "find", "ls", "glob", "list"]);

/** Classify a tool call that needs explicit approval. */
export function getToolApprovalRequest(toolName: string, args: unknown, cwd: string): ApprovalRequest | undefined {
	if (READ_ONLY_TOOL_NAMES.has(toolName)) return undefined;
	const input = (args ?? {}) as Record<string, unknown>;
	if (toolName === "write" || toolName === "write_file" || toolName === "edit" || toolName === "edit_file") {
		const rawPath =
			typeof input.path === "string"
				? input.path
				: typeof input.file_path === "string"
					? input.file_path
					: typeof input.filePath === "string"
						? input.filePath
						: undefined;
		if (!rawPath) return undefined;
		const target = resolvePath(rawPath, cwd);
		if (isPathWithin(cwd, target)) return undefined;
		const kind: ApprovalKind = toolName === "write" || toolName === "write_file" ? "write-outside" : "edit-outside";
		return { kind, action: actionForKind(kind), target, key: approvalKey(kind, target) };
	}
	if (toolName === "bash" || toolName === "powershell") {
		const command = typeof input.command === "string" ? input.command.trim() : "";
		if (command) {
			const kind = classifyShellCommand(command);
			if (!kind) return undefined;
			return { kind, action: actionForKind(kind), target: command, key: approvalKey(kind, command) };
		}
	}
	// Any other tool that takes a string argument may wrap shell text or perform an outside write.
	// Refuse to guess from the tool name: require the same approval path instead of auto-allowing it.
	if (hasStringArgument(args)) {
		let target: string;
		try {
			target = `${toolName} ${JSON.stringify(args)}`;
		} catch {
			target = toolName;
		}
		if (target.length > 240) target = `${target.slice(0, 237)}...`;
		return {
			kind: "tool-unclassified",
			action: actionForKind("tool-unclassified"),
			target,
			key: approvalKey("tool-unclassified", target),
		};
	}
	return undefined;
}

/** Whether any nested value in tool arguments is a non-empty string. */
function hasStringArgument(value: unknown, depth = 0): boolean {
	if (depth > 6) return false;
	if (typeof value === "string") return value.trim().length > 0;
	if (Array.isArray(value)) return value.some((item) => hasStringArgument(item, depth + 1));
	if (value && typeof value === "object") {
		return Object.values(value as Record<string, unknown>).some((item) => hasStringArgument(item, depth + 1));
	}
	return false;
}

/** One plain line saying what was not done after a denied approval. */
export function formatApprovalNotDone(request: ApprovalRequest): string {
	if (request.kind === "write-outside") return APPROVAL_STRINGS.notDone.write(request.target);
	if (request.kind === "edit-outside") return APPROVAL_STRINGS.notDone.edit(request.target);
	if (request.kind === "bash-move") return APPROVAL_STRINGS.notDone.move(request.target);
	if (request.kind === "bash-kill-process") return APPROVAL_STRINGS.notDone.killProcess(request.target);
	if (request.kind === "bash-force-push") return APPROVAL_STRINGS.notDone.forcePush(request.target);
	if (request.kind === "bash-reset-hard") return APPROVAL_STRINGS.notDone.resetHard(request.target);
	if (request.kind === "bash-install") return APPROVAL_STRINGS.notDone.install(request.target);
	if (request.kind === "bash-overwrite") return APPROVAL_STRINGS.notDone.overwrite(request.target);
	if (request.kind === "tool-unclassified") return APPROVAL_STRINGS.notDone.unclassified(request.target);
	return APPROVAL_STRINGS.notDone.remove(request.target);
}

/** In-memory session approvals. Never persisted to config. */
export class ApprovalPolicy {
	private readonly allowed = new Set<string>();

	isSessionAllowed(request: ApprovalRequest): boolean {
		return this.allowed.has(request.key);
	}

	remember(request: ApprovalRequest): void {
		this.allowed.add(request.key);
	}

	clear(): void {
		this.allowed.clear();
	}

	get size(): number {
		return this.allowed.size;
	}
}
