/** OS and shell detection, matching command guidance, and the command-not-found retry guard. */

export type ShellFamily = "bash" | "sh" | "powershell" | "cmd";

export interface PlatformShell {
	os: string;
	platform: NodeJS.Platform;
	isWindows: boolean;
	family: ShellFamily;
	name: string;
	/** Suggested syntax for shell commands in this environment. */
	syntax: "posix" | "powershell" | "cmd";
}

export interface DetectPlatformShellOptions {
	platform?: NodeJS.Platform;
	env?: Record<string, string | undefined>;
	/** The shell family used by the bash tool, when known. */
	bashFamily?: ShellFamily;
}

/** Detect the real OS and the shell that runs bash-tool commands. */
export function detectPlatformShell(options: DetectPlatformShellOptions = {}): PlatformShell {
	const platform = options.platform ?? process.platform;
	const env = options.env ?? process.env;
	const isWindows = platform === "win32";
	const os = isWindows ? "Windows" : platform === "darwin" ? "macOS" : platform === "linux" ? "Linux" : platform;
	if (!isWindows) {
		const family: ShellFamily = options.bashFamily ?? "bash";
		return { os, platform, isWindows, family, name: family, syntax: "posix" };
	}
	// On Windows the bash tool uses Git Bash / POSIX sh unless explicitly told otherwise.
	let family: ShellFamily = options.bashFamily ?? "bash";
	const shellPath = `${env.AUREL_SHELL ?? ""} ${env.SHELL ?? ""}`.toLowerCase();
	if (!options.bashFamily && /powershell|pwsh/.test(shellPath)) family = "powershell";
	else if (!options.bashFamily && /cmd\.exe/.test(shellPath) && !/bash/.test(shellPath)) family = "cmd";
	const name =
		family === "bash"
			? env.MSYSTEM
				? "Git Bash (bash)"
				: "bash"
			: family === "powershell"
				? "PowerShell"
				: family === "cmd"
					? "cmd.exe"
					: "sh";
	return { os, platform, isWindows, family, name, syntax: family === "bash" || family === "sh" ? "posix" : family };
}

const POWERSHELL_CMDLETS = new Set([
	"get-item",
	"get-childitem",
	"get-content",
	"get-location",
	"get-process",
	"get-service",
	"get-command",
	"get-filehash",
	"get-date",
	"set-content",
	"set-location",
	"set-item",
	"copy-item",
	"move-item",
	"remove-item",
	"rename-item",
	"new-item",
	"start-process",
	"stop-process",
	"start-service",
	"stop-service",
	"invoke-webrequest",
	"invoke-restmethod",
	"write-output",
	"write-host",
	"select-object",
	"where-object",
	"foreach-object",
	"test-path",
	"join-path",
	"resolve-path",
	"out-file",
	"add-content",
	"expand-archive",
	"compress-archive",
]);

const POSIX_ONLY = new Set([
	"ls",
	"cat",
	"cp",
	"mv",
	"rm",
	"grep",
	"sed",
	"awk",
	"touch",
	"chmod",
	"pwd",
	"head",
	"tail",
	"find",
	"xargs",
]);

function commandTokens(command: string): string[] {
	return command
		.trim()
		.split(/\s+/)
		.map((token) => token.replace(/^["'(]+|["')]+$/g, ""))
		.filter(Boolean);
}

function commandName(token: string): string {
	return token.replace(/\\/g, "/").split("/").pop()?.toLowerCase() ?? "";
}

/** First command word of every shell segment, including pipeline segments. */
export function shellSegmentCommands(command: string): string[] {
	const names: string[] = [];
	for (const part of command.split(/&&|\|\||[;|\n]/)) {
		const tokens = commandTokens(part);
		for (const token of tokens) {
			if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) continue;
			if (token === "sudo" || token === "&") continue;
			names.push(commandName(token));
			break;
		}
	}
	return names;
}

/** A clear warning when a command uses another shell's syntax. Empty string when it matches. */
export function shellMismatchWarning(command: string, shell: PlatformShell): string {
	const names = shellSegmentCommands(command);
	if (shell.syntax === "posix") {
		const cmdlet = names.find((name) => POWERSHELL_CMDLETS.has(name));
		if (cmdlet) {
			return `shell mismatch: ${shell.name} on ${shell.os} runs POSIX commands, not PowerShell cmdlet ${cmdlet}. Use the powershell tool for PowerShell, or POSIX commands (ls, cat, cp, mv, sed, grep, node -e) in bash.`;
		}
		if (/<<-?\s*['"]?(python|python3|py)\b|python[23]?\s+-\s*<</i.test(command)) {
			return `shell mismatch: do not use a python heredoc in ${shell.name}. Use node -e, or write a script file and run it.`;
		}
		if (/(^|\s)cmd(?:\.exe)?\s+\/[ck]\b/i.test(command)) {
			return `shell mismatch: ${shell.name} on ${shell.os} does not run cmd.exe commands directly. Use POSIX commands or the powershell tool.`;
		}
		return "";
	}
	if (shell.syntax === "powershell") {
		const posix = names.find((name) => POSIX_ONLY.has(name));
		if (posix) {
			return `shell mismatch: PowerShell on ${shell.os} does not use POSIX command ${posix}. Use PowerShell cmdlets (Get-ChildItem, Copy-Item, Get-Content) or the bash tool.`;
		}
	}
	return "";
}

const COMMAND_NOT_FOUND =
	/command not found|not recognized as (?:the name of )?(?:a )?cmdlet|is not recognized as an internal or external command|CommandNotFoundException|No such file or directory.*(?:command|executable)|Executable not found/i;

/** True when tool output says the shell could not find the command itself. */
export function isCommandNotFoundOutput(output: string): boolean {
	return COMMAND_NOT_FOUND.test(output);
}

/** Normalize a command so spacing-only retries count as the same command. */
export function commandSignature(command: string): string {
	return command.trim().replace(/\s+/g, " ");
}

/** Remember commands that just failed with "command not found" and refuse exact retries. */
export class ShellRetryGuard {
	private readonly failed = new Map<string, { shell: string; output: string }>();

	/** Record a failed shell call. Returns true when it was a command-not-found failure. */
	recordFailure(command: string, output: string, shell?: PlatformShell): boolean {
		if (!isCommandNotFoundOutput(output)) return false;
		const signature = commandSignature(command);
		this.failed.set(signature, { shell: shell?.name ?? "the shell", output: output.slice(0, 200) });
		return true;
	}

	/** A block reason when this exact command already failed with command not found. */
	check(command: string, shell?: PlatformShell): string | undefined {
		const hit = this.failed.get(commandSignature(command));
		if (!hit) return undefined;
		const target = shell ?? undefined;
		const hint = target
			? `The active shell is ${target.name} on ${target.os} (${target.syntax === "posix" ? "POSIX syntax" : target.syntax === "powershell" ? "PowerShell syntax" : "cmd syntax"}).`
			: `The command failed in ${hit.shell}.`;
		return `blocked: this exact command just failed with "command not found"; do not retry it. ${hint} Use commands that match the shell, switch tools, or write a script file.`;
	}

	clear(): void {
		this.failed.clear();
	}

	get size(): number {
		return this.failed.size;
	}
}

/** Short system-prompt section telling the model its real OS and shell. */
export function renderPlatformShellSection(shell: PlatformShell = detectPlatformShell()): string {
	if (shell.isWindows) {
		if (shell.syntax === "posix") {
			return `Environment: Windows. bash runs ${shell.name} (POSIX), not PowerShell or cmd: use ls, cat, grep, sed, node -e; no PowerShell cmdlets (Get-Item, Copy-Item, Stop-Process), no python heredoc. Use powershell tool only for PowerShell.`;
		}
		if (shell.syntax === "powershell") {
			return `Environment: ${shell.os}. The shell is ${shell.name}. Use PowerShell cmdlets, not POSIX commands or python heredocs.`;
		}
		return `Environment: ${shell.os}. The shell is ${shell.name}. Use cmd.exe syntax, not POSIX commands or PowerShell cmdlets.`;
	}
	return `Shell: ${shell.name} (${shell.os}). Use POSIX commands; never retry command not found.`;
}

/** Plain guidance line for built-in instructions. */
export const SHELL_SAFETY_GUIDANCE =
	"Match the real shell and OS: use POSIX commands in bash, PowerShell only in powershell. Never retry a command that just failed with command not found.";

/** Hard rule line for built-in instructions and the safe-mode list. */
export const NEVER_KILL_USER_APPS_RULE =
	"Never close, restart, or kill a program the user has open (browser, editor, terminal). Never run Stop-Process, taskkill, pkill, or kill on apps you did not start. Use a fresh headless browser or a temp profile instead.";
