/**
 * Proof-first completion record. The last command result and changed file:line are stored under
 * `<project>/.aurel/proof.json` and shown by `/proof`.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { scrubSecrets, scrubSecretsDeep } from "../utils/secret-scrubber.ts";
import { splitShellSegments } from "./approval.ts";
import { AUREL_DIR, ensureAurelIgnored } from "./evidence.ts";

export const PROOF_JSON = "proof.json";

export interface UiCheckProof {
	status: "passed" | "failed" | "skipped";
	checkedAt: string;
	skipped: string[];
	details: string[];
	browser?: string;
	menu?: string;
	theme?: string;
}

export interface ProofRecord {
	updatedAt: string;
	status: "verified" | "unverified";
	command?: string;
	commandResult?: string;
	commandExit?: number;
	file?: string;
	line?: number;
	note?: string;
	verdict?: string;
	uiCheck?: UiCheckProof;
}

export function proofPath(cwd: string): string {
	return join(cwd, AUREL_DIR, PROOF_JSON);
}

export function readProof(cwd: string): ProofRecord | undefined {
	try {
		const parsed = JSON.parse(readFileSync(proofPath(cwd), "utf8")) as ProofRecord;
		return parsed && typeof parsed === "object" ? parsed : undefined;
	} catch {
		return undefined;
	}
}

export function writeProof(cwd: string, record: ProofRecord): ProofRecord {
	mkdirSync(join(cwd, AUREL_DIR), { recursive: true });
	ensureAurelIgnored(cwd);
	const safe = scrubSecretsDeep(record);
	writeFileSync(proofPath(cwd), `${JSON.stringify(safe, null, 2)}\n`, "utf8");
	return safe;
}

function withProof(cwd: string, patch: Partial<ProofRecord>): ProofRecord {
	const previous = readProof(cwd);
	const merged: ProofRecord = {
		updatedAt: new Date().toISOString(),
		status: "unverified",
		...previous,
		...patch,
	};
	return writeProof(cwd, merged);
}

/** A command was executed by bash (or another command runner). */
export function recordProofCommand(
	cwd: string,
	command: string,
	output: string,
	ok: boolean,
	exitCode?: number,
): ProofRecord {
	const clipped = output.trim().slice(0, 2_000);
	return withProof(cwd, {
		command: command.trim(),
		commandResult: clipped || "(no output)",
		commandExit: exitCode ?? (ok ? 0 : 1),
		status: ok ? "verified" : "unverified",
		...(ok ? { note: undefined } : { note: "last command failed" }),
	});
}

/** A file was changed by the agent. `line` is the first changed line (1-based). */
export function recordProofFile(cwd: string, file: string, line?: number): ProofRecord {
	const previous = readProof(cwd);
	return withProof(cwd, {
		file,
		line: line && line > 0 ? Math.floor(line) : 1,
		// A proof stays verified only when a successful command supports it; a file change with no
		// command leaves the task unverified.
		status: previous?.command && previous.status === "verified" ? "verified" : "unverified",
	});
}

/** Record the static-site browser check result without erasing other proof fields. */
export function recordProofUiCheck(cwd: string, uiCheck: UiCheckProof): ProofRecord {
	const failed = uiCheck.status === "failed";
	return withProof(cwd, {
		uiCheck,
		...(failed
			? {
					status: "unverified",
					note: `static-site UI check failed: ${uiCheck.menu ?? uiCheck.theme ?? "see /proof"}`,
				}
			: {}),
	});
}

/** Record a verifier verdict as proof. Only a passing verdict with a command counts as verified. */
export function recordProofVerdict(
	cwd: string,
	verdict: { verdict: string; commands?: string[]; criteria?: Array<{ result: string; evidence: string }> },
	file?: { path: string; line?: number },
): ProofRecord {
	const commands = verdict.commands ?? [];
	const command = commands[0];
	const evidence = verdict.criteria?.find((criterion) => criterion.result === "PASS")?.evidence;
	const verified = verdict.verdict === "VERIFIED" && Boolean(command);
	return withProof(cwd, {
		status: verified ? "verified" : "unverified",
		...(command ? { command, commandResult: evidence ?? verdict.verdict, commandExit: verified ? 0 : 1 } : {}),
		...(file ? { file: file.path, line: file.line && file.line > 0 ? file.line : 1 } : {}),
		verdict: verdict.verdict,
		...(verified ? { note: undefined } : { note: command ? `verdict is ${verdict.verdict}` : "nothing was run" }),
	});
}

export function proofIsVerified(record: ProofRecord | undefined): boolean {
	return Boolean(record && record.status === "verified" && record.command);
}

/** Short proof block that a done reply must end with. */
export function formatProofBlock(record: ProofRecord | undefined): string {
	const uiLines: string[] = [];
	if (record?.uiCheck) {
		if (record.uiCheck.status === "skipped") {
			uiLines.push(`- skipped: static-site UI check (${record.uiCheck.skipped.join(", ") || "all checks"})`);
			if (record.uiCheck.details[0]) uiLines.push(`- skipped because: ${record.uiCheck.details[0].slice(0, 200)}`);
		} else {
			uiLines.push(`- static-site UI check: ${record.uiCheck.status}`);
		}
	}
	if (!record || !record.command) {
		const reason = record?.note ?? "nothing was run";
		return [`Proof: unverified — ${reason}. No command was run.`, ...uiLines].join("\n");
	}
	const lines = [
		"Proof:",
		`- command: ${record.command}${record.commandExit !== undefined ? ` (exit ${record.commandExit})` : ""}`,
		`- result: ${(record.commandResult ?? "(no output)").replace(/\s+/g, " ").slice(0, 240)}`,
		`- file: ${record.file ? `${record.file}${record.line ? `:${record.line}` : ""}` : "none changed"}`,
	];
	if (record.status !== "verified") lines.push(`- unverified${record.note ? `: ${record.note}` : ""}`);
	lines.push(...uiLines);
	return lines.join("\n");
}

// ============================================================================
// Proof gate for replies
// ============================================================================

export interface VerifyRun {
	command: string;
	passed: boolean;
	exitCode: number;
	output: string;
}

export interface ProofGateResult {
	/** True when no marker is needed: no done claim, or a passing verify run backs it. */
	proven: boolean;
	/** True when the check applies (a done claim or file changes exist in the turn). */
	checked: boolean;
	/** Clear marker text to show under the reply when no passing verify run backs a done claim. */
	marker?: string;
	/** Actual proof block to attach when a passing verify run exists but the reply omitted it. */
	proofBlock?: string;
	/** The passing verify run that supports the reply, when one exists. */
	run?: VerifyRun;
}

const TEST_COMMANDS = new Set([
	"vitest",
	"jest",
	"pytest",
	"mocha",
	"ava",
	"tap",
	"rspec",
	"phpunit",
	"ctest",
	"tox",
	"nox",
	"tsc",
	"eslint",
	"biome",
	"ruff",
	"mypy",
	"pyright",
	"shellcheck",
]);

const PACKAGE_MANAGERS = new Set(["npm", "pnpm", "yarn", "bun"]);
const VALIDATION_SCRIPTS = new Set([
	"test",
	"verify",
	"check",
	"lint",
	"typecheck",
	"type-check",
	"build",
	"ci",
	"smoke",
]);
const SHELL_WRAPPERS = new Set(["sudo", "doas", "env", "command", "builtin", "nohup", "time", "exec", "xargs"]);

function commandBase(token: string): string {
	return basename(token)
		.toLowerCase()
		.replace(/\.(?:exe|cmd|bat)$/, "");
}

function isValidationArgs(args: string[]): boolean {
	for (let index = 0; index < args.length; index++) {
		const arg = args[index]!.toLowerCase();
		if (arg === "--") continue;
		if (arg === "--test" || arg.startsWith("--test=")) return true;
		if (arg.startsWith("-")) {
			if (arg === "-m" || arg === "-c" || arg === "-e") {
				index += 1;
				const next = args[index]?.toLowerCase() ?? "";
				if (next === "pytest" || next === "unittest") return true;
			}
			continue;
		}
		if (VALIDATION_SCRIPTS.has(arg)) return true;
		if (arg.includes("test") || arg.includes("check") || arg.includes("verify") || arg.includes("smoke")) return true;
	}
	return false;
}

function segmentIsVerify(tokens: string[]): boolean {
	let index = 0;
	while (index < tokens.length) {
		const token = tokens[index]!;
		if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) {
			index += 1;
			continue;
		}
		const name = commandBase(token);
		if (!SHELL_WRAPPERS.has(name)) break;
		index += 1;
		while (index < tokens.length && tokens[index]!.startsWith("-")) {
			const option = tokens[index]!;
			index += /^-[ugChpInILPs]$/.test(option) ? 2 : 1;
		}
	}
	if (index >= tokens.length) return false;
	const command = commandBase(tokens[index]!);
	const args = tokens.slice(index + 1);
	if (PACKAGE_MANAGERS.has(command)) {
		const subcommandIndex = args.findIndex((arg) => !arg.startsWith("-"));
		if (subcommandIndex < 0) return false;
		const subcommand = args[subcommandIndex]!.toLowerCase();
		if (subcommand === "run" || subcommand === "run-script") {
			const script = args.slice(subcommandIndex + 1).find((arg) => !arg.startsWith("-"));
			return Boolean(script && (VALIDATION_SCRIPTS.has(script.toLowerCase()) || /test|check|verify/i.test(script)));
		}
		if (VALIDATION_SCRIPTS.has(subcommand)) return true;
		if (subcommand === "exec") return isValidationArgs(args.slice(subcommandIndex + 1));
		return false;
	}
	if (command === "npx" || command === "pnpx" || command === "bunx") {
		const tool = args.find((arg) => !arg.startsWith("-"));
		if (!tool) return false;
		const toolName = commandBase(tool);
		return (
			TEST_COMMANDS.has(toolName) || toolName === "aurel" || isValidationArgs(args.slice(args.indexOf(tool) + 1))
		);
	}
	if (command === "aurel") return args[0]?.toLowerCase() === "verify" || args[0]?.toLowerCase() === "ui-check";
	if (command === "git") return args[0]?.toLowerCase() === "diff" && args.includes("--check");
	if (command === "node" || command === "deno" || command === "tsx" || command === "ts-node") {
		if (args.includes("--test")) return true;
		const script = args.find((arg) => !arg.startsWith("-"));
		return Boolean(script && /(?:^|[/._-])(?:test|tests|check|verify|smoke)(?:[/._-]|$)/i.test(script));
	}
	if (command === "python" || command === "python3" || command === "py") return isValidationArgs(args);
	if (command === "cargo")
		return ["test", "check", "clippy"].includes((args.find((arg) => !arg.startsWith("-")) ?? "").toLowerCase());
	if (command === "go") return (args.find((arg) => !arg.startsWith("-")) ?? "").toLowerCase() === "test";
	if (command === "dotnet") return (args.find((arg) => !arg.startsWith("-")) ?? "").toLowerCase() === "test";
	if (command === "mvn" || command === "mvnw" || command === "gradle" || command === "gradlew") {
		return args.some((arg) => ["test", "check", "verify", "build"].includes(arg.toLowerCase()));
	}
	if (command === "make") {
		return args.some((arg) => !arg.startsWith("-") && ["test", "check", "verify", "all"].includes(arg.toLowerCase()));
	}
	if (command === "bash" || command === "sh" || command === "zsh") {
		const flagIndex = args.findIndex((arg) => arg === "-c" || arg === "-lc");
		if (flagIndex >= 0 && args[flagIndex + 1]) return isVerifyCommand(args[flagIndex + 1]!);
		const script = args.find((arg) => !arg.startsWith("-"));
		return Boolean(script && /(?:test|check|verify|smoke)/i.test(basename(script)));
	}
	if (command === "tsc") return !args.some((arg) => arg === "--version" || arg === "-v" || arg === "--help");
	if (TEST_COMMANDS.has(command)) return true;
	return /(?:^|[/._-])(?:test|tests|check|verify|smoke)(?:[/._-]|$)/i.test(command);
}

/** True when a shell command runs tests, a build, a lint/typecheck or the AUREL verifier. */
export function isVerifyCommand(command: string): boolean {
	const trimmed = command.trim();
	if (!trimmed) return false;
	return splitShellSegments(trimmed).some((segment) => segmentIsVerify(segment));
}

/** True when a reply text says the work is done, complete, fixed, passing, or shipped. */
export function looksLikeDoneClaim(text: string): boolean {
	const normalized = text.toLowerCase().replace(/[`*_#]/g, " ");
	return /\b(?:done|complete|completed|finished|fixed|implemented|shipped|resolved|all set|ready|passed|passes|passing|green|looks good|works now|working now)\b/.test(
		normalized,
	);
}

/** Actual proof block built from one verify run. */
export function formatVerifyRunProof(run: VerifyRun, changedFiles: readonly string[] = []): string {
	const file = changedFiles[0] ? changedFiles[0] : "none changed";
	return [
		"Proof:",
		`- command: ${run.command} (exit ${run.exitCode})`,
		`- result: ${run.output.replace(/\s+/g, " ").trim().slice(0, 240) || "(no output)"}`,
		`- file: ${file}`,
	].join("\n");
}

export function formatUiCheckSkippedLine(uiCheck: UiCheckProof): string {
	const missing = uiCheck.skipped.length > 0 ? uiCheck.skipped.join(", ") : "all checks";
	return `- skipped: static-site UI check (${missing})`;
}

export interface ReplyProofInput {
	replyText: string;
	verifyRuns: readonly VerifyRun[];
	changedFiles: readonly string[];
	/** True when this turn changed static-site UI files and needs the browser check. */
	staticSiteUiChanged?: boolean;
	/** Saved static-site browser check proof for this turn. */
	uiCheck?: UiCheckProof;
}

/**
 * Code-level proof gate for a finished reply. A done claim needs a passing verify run in the
 * same turn. With one, the reply must carry that command; without one, the reply is marked
 * unproven. Plain answers with no done claim and no file changes pass untouched.
 */
export function evaluateReplyProof(input: ReplyProofInput): ProofGateResult {
	const done = looksLikeDoneClaim(input.replyText);
	const changed = input.changedFiles.length > 0;
	if (!done && !changed) return { proven: true, checked: false };
	const runs = input.verifyRuns;
	const last = runs.length > 0 ? runs[runs.length - 1] : undefined;
	const passedRun = [...runs].reverse().find((run) => run.passed);
	const uiCheck = input.uiCheck;
	const skipped = uiCheck?.status === "skipped" ? formatUiCheckSkippedLine(uiCheck) : undefined;
	const staticUiFailed = input.staticSiteUiChanged && uiCheck?.status === "failed";
	const staticUiMissing = input.staticSiteUiChanged && !uiCheck;
	if (staticUiFailed) {
		const marker = `unproven: static-site UI check failed (${uiCheck?.menu ?? uiCheck?.theme ?? "see /proof"}). fix the page and run aurel ui-check.`;
		return { proven: false, checked: true, marker, ...(skipped ? { proofBlock: skipped } : {}) };
	}
	if (staticUiMissing) {
		return {
			proven: false,
			checked: true,
			marker: `unproven: static-site UI changed but no browser check ran. run aurel ui-check (menu + theme toggle) before calling it done.`,
		};
	}
	if (!last || !last.passed) {
		const base = !last
			? `unproven: no verify run happened in this turn. ${changed ? `changed ${input.changedFiles.slice(0, 3).join(", ")}; ` : ""}run /verify or a test command before calling it done.`
			: `unproven: the last verify run failed (${last.command}, exit ${last.exitCode}). fix it and run it again before calling it done.`;
		return {
			proven: false,
			checked: true,
			marker: skipped ? `${base} ${skipped.replace(/^- skipped: /, "Skipped: ")}` : base,
		};
	}
	if (passedRun) {
		const replyHasCommand = /proof\s*:/i.test(input.replyText) && input.replyText.includes(passedRun.command);
		if (replyHasCommand && !skipped) return { proven: true, checked: true, run: passedRun };
		const proofBlock = `${formatVerifyRunProof(passedRun, input.changedFiles)}${skipped ? `\n${skipped}` : ""}`;
		return { proven: true, checked: true, run: passedRun, proofBlock };
	}
	return { proven: true, checked: true };
}

/** One-line result text from a tool result payload. */
export function resultText(result: unknown): string {
	const content = (result as { content?: Array<{ type?: string; text?: string }> } | undefined)?.content;
	if (!Array.isArray(content)) return "";
	return scrubSecrets(
		content
			.map((block) => (block?.type === "text" && typeof block.text === "string" ? block.text : ""))
			.filter(Boolean)
			.join("\n"),
	);
}
