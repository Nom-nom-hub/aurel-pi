/** Share a whole run as one scrubbed file that anyone can replay and read. */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { scrubSecrets, scrubSecretsDeep } from "../utils/secret-scrubber.ts";
import { aurelDir, ensureAurelIgnored, readVerificationEvidence, type VerificationEvidence } from "./evidence.ts";
import type { ProofRecord } from "./proof.ts";
import { readProof } from "./proof.ts";

export const RUN_EXPORT_FORMAT = "aurel-run";
export const RUN_EXPORT_VERSION = 1;
export const RUNS_DIR = "runs";

export interface RunExportCommand {
	tool: string;
	command: string;
	result?: string;
	isError?: boolean;
	at?: string;
}

export interface RunExportDiff {
	path: string;
	tool?: string;
	at?: string;
	diff: string;
}

export interface RunExportMessage {
	role: string;
	content: string;
	timestamp?: string;
	toolName?: string;
	isError?: boolean;
}

export interface RunExport {
	format: typeof RUN_EXPORT_FORMAT;
	version: typeof RUN_EXPORT_VERSION;
	exportedAt: string;
	sessionId?: string;
	name?: string;
	cwd: string;
	messages: RunExportMessage[];
	commands: RunExportCommand[];
	diffs: RunExportDiff[];
	proofs: {
		proof?: ProofRecord;
		verification?: VerificationEvidence;
	};
	summary: {
		messages: number;
		commands: number;
		diffs: number;
		hasProof: boolean;
	};
}

export interface BuildRunExportOptions {
	cwd: string;
	entries: readonly unknown[];
	sessionId?: string;
	name?: string;
	rewindSteps?: ReadonlyArray<{
		displayPath?: string;
		path?: string;
		tool?: string;
		timestamp?: string;
		diff?: string;
	}>;
	proof?: ProofRecord;
	verification?: VerificationEvidence;
	now?: Date;
	/** Skip reading proof files from disk (tests). */
	skipReadProof?: boolean;
}

function textOfContent(content: unknown): string {
	if (typeof content === "string") return content;
	if (Array.isArray(content)) {
		const parts: string[] = [];
		for (const part of content) {
			if (typeof part === "string") parts.push(part);
			else if (part && typeof part === "object") {
				const block = part as Record<string, unknown>;
				if (block.type === "text" && typeof block.text === "string") parts.push(block.text);
				else if (block.type === "thinking" && typeof block.thinking === "string") parts.push(block.thinking);
				else if (block.type === "toolCall") {
					parts.push(`[tool call ${String(block.name ?? "tool")} ${clipJson(block.arguments)}]`);
				} else if (block.type === "toolResult") {
					parts.push(textOfContent(block.content));
				}
			}
		}
		return parts.join("\n");
	}
	if (content === null || content === undefined) return "";
	try {
		return JSON.stringify(content);
	} catch {
		return String(content);
	}
}

function clipJson(value: unknown, max = 1200): string {
	try {
		const text = JSON.stringify(value);
		return text.length <= max ? text : `${text.slice(0, max)}...`;
	} catch {
		return "{}";
	}
}

function toolCommandFromBlock(block: Record<string, unknown>): string | undefined {
	const args = block.arguments ?? block.input ?? block.args;
	if (!args || typeof args !== "object") return undefined;
	const record = args as Record<string, unknown>;
	if (typeof record.command === "string") return record.command;
	if (typeof record.script === "string") return record.script;
	if (typeof record.cmd === "string") return record.cmd;
	return undefined;
}

function messageText(message: Record<string, unknown>, role: string): string {
	if (role === "toolResult") return textOfContent(message.content ?? message.result ?? message.output ?? "");
	if (role === "tool" || role === "function") return textOfContent(message.content ?? message.result ?? "");
	if (role === "user" || role === "assistant") {
		const parts = [textOfContent(message.content)];
		if (Array.isArray(message.toolCalls)) {
			for (const rawCall of message.toolCalls as Array<Record<string, unknown>>) {
				const fn =
					rawCall.function && typeof rawCall.function === "object"
						? (rawCall.function as Record<string, unknown>)
						: undefined;
				const name = String(rawCall.name ?? fn?.name ?? "tool");
				const args = rawCall.arguments ?? fn?.arguments ?? rawCall.input;
				parts.push(`[tool call ${name} ${clipJson(args)}]`);
			}
		}
		return parts.join("\n");
	}
	return textOfContent(message.content ?? message.message ?? message);
}

/** Build a complete, secret-scrubbed run export from session entries, rewind steps, and proofs. */
export function buildRunExport(options: BuildRunExportOptions): RunExport {
	const messages: RunExportMessage[] = [];
	const commands: RunExportCommand[] = [];
	const pendingCommands = new Map<string, RunExportCommand>();
	const pushCommandResult = (callId: string | undefined, result: string, isError: boolean) => {
		const command = callId ? pendingCommands.get(callId) : undefined;
		if (command) {
			command.result = result;
			command.isError = isError;
		}
	};

	for (const entry of options.entries) {
		if (!entry || typeof entry !== "object") continue;
		const record = entry as Record<string, unknown>;
		const type = typeof record.type === "string" ? record.type : undefined;
		const timestamp = typeof record.timestamp === "string" ? record.timestamp : undefined;
		if (type === "message" && record.message && typeof record.message === "object") {
			const message = record.message as Record<string, unknown>;
			const role = typeof message.role === "string" ? message.role : "unknown";
			const text = messageText(message, role);
			const toolName = typeof message.toolName === "string" ? message.toolName : undefined;
			const isError = message.isError === true;
			messages.push({ role, content: text, timestamp, toolName, isError });
			if (role === "toolResult") {
				const callId = typeof message.toolCallId === "string" ? message.toolCallId : undefined;
				pushCommandResult(callId, text, isError);
			}
			if (role === "assistant" && Array.isArray(message.content)) {
				for (const block of message.content as Array<Record<string, unknown>>) {
					if (!block || block.type !== "toolCall") continue;
					const name = String(block.name ?? "tool");
					const command = toolCommandFromBlock(block);
					if (!command) continue;
					const record: RunExportCommand = {
						tool: name,
						command,
						...(typeof block.id === "string" ? {} : {}),
						at: timestamp,
					};
					commands.push(record);
					if (typeof block.id === "string") pendingCommands.set(block.id, record);
				}
			}
		} else if (type === "message" || type === "custom_message") {
			messages.push({ role: "system", content: textOfContent(record.content ?? record.message), timestamp });
		}
	}

	const diffs: RunExportDiff[] = [];
	for (const step of options.rewindSteps ?? []) {
		const diff = typeof step.diff === "string" ? step.diff : "";
		const path = step.displayPath ?? step.path ?? "(unknown path)";
		if (!diff && !path) continue;
		diffs.push({
			path,
			tool: step.tool,
			at: step.timestamp,
			diff: diff || "(no diff text stored for this step)",
		});
	}

	let proof = options.proof;
	let verification = options.verification;
	if (!options.skipReadProof) {
		try {
			proof ??= readProof(options.cwd);
		} catch {
			proof = undefined;
		}
		try {
			verification ??= readVerificationEvidence(options.cwd);
		} catch {
			verification = undefined;
		}
	}

	const run: RunExport = {
		format: RUN_EXPORT_FORMAT,
		version: RUN_EXPORT_VERSION,
		exportedAt: (options.now ?? new Date()).toISOString(),
		...(options.sessionId ? { sessionId: options.sessionId } : {}),
		...(options.name ? { name: options.name } : {}),
		cwd: options.cwd,
		messages,
		commands,
		diffs,
		proofs: {
			...(proof ? { proof } : {}),
			...(verification ? { verification } : {}),
		},
		summary: {
			messages: messages.length,
			commands: commands.length,
			diffs: diffs.length,
			hasProof: Boolean(proof || verification),
		},
	};
	return scrubRunExport(run);
}

/** Scrub every string in the export so tokens, keys, and passwords never leave the machine. */
export function scrubRunExport(run: RunExport): RunExport {
	return scrubSecretsDeep(run);
}

export function runsDir(cwd: string): string {
	return join(aurelDir(cwd), RUNS_DIR);
}

export function defaultRunExportPath(cwd: string, now: Date = new Date(), format: "json" | "md" = "json"): string {
	const slug = now.toISOString().replace(/[:.]/g, "-");
	return join(runsDir(cwd), `run-${slug}.${format === "json" ? "json" : "md"}`);
}

export interface WriteRunExportResult {
	path: string;
	run: RunExport;
}

/** Write one scrubbed JSON run file (and optional readable markdown twin). */
export function writeRunExport(
	cwd: string,
	run: RunExport,
	options: { path?: string; now?: Date; alsoMarkdown?: boolean } = {},
): WriteRunExportResult {
	const safeRun = scrubRunExport(run);
	const target = options.path
		? isAbsolute(options.path)
			? options.path
			: resolve(cwd, options.path)
		: defaultRunExportPath(cwd, options.now ?? new Date(), "json");
	mkdirSync(dirname(target), { recursive: true });
	writeFileSync(target, `${JSON.stringify(safeRun, null, 2)}\n`, "utf8");
	if (options.alsoMarkdown !== false) {
		const mdPath = target.replace(/\.json$/i, ".md");
		const mdTarget = mdPath === target ? `${target}.md` : mdPath;
		writeFileSync(mdTarget, `${renderRunExport(safeRun)}\n`, "utf8");
	}
	if (target.startsWith(resolve(cwd))) ensureAurelIgnored(cwd);
	return { path: target, run: safeRun };
}

export function parseRunExport(text: string): RunExport {
	let data: unknown;
	try {
		data = JSON.parse(text);
	} catch {
		throw new Error("not a run file: invalid JSON");
	}
	if (!data || typeof data !== "object") throw new Error("not a run file: expected a JSON object");
	const record = data as Record<string, unknown>;
	if (record.format !== RUN_EXPORT_FORMAT) throw new Error("not a run file: missing format aurel-run");
	if (record.version !== RUN_EXPORT_VERSION)
		throw new Error(`unsupported run file version: ${String(record.version)}`);
	if (!Array.isArray(record.messages)) throw new Error("not a run file: messages must be an array");
	if (!Array.isArray(record.commands)) throw new Error("not a run file: commands must be an array");
	if (!Array.isArray(record.diffs)) throw new Error("not a run file: diffs must be an array");
	const run = record as unknown as RunExport;
	run.cwd = typeof run.cwd === "string" ? run.cwd : "";
	run.exportedAt = typeof run.exportedAt === "string" ? run.exportedAt : "";
	run.proofs = run.proofs && typeof run.proofs === "object" ? run.proofs : {};
	run.summary = {
		messages: run.messages.length,
		commands: run.commands.length,
		diffs: run.diffs.length,
		hasProof: Boolean(run.proofs.proof || run.proofs.verification),
	};
	return scrubRunExport(run);
}

export function readRunExport(path: string): RunExport {
	if (!existsSync(path)) throw new Error(`run file not found: ${path}`);
	return parseRunExport(readFileSync(path, "utf8"));
}

function indent(text: string, prefix = "  "): string {
	return text
		.split(/\r?\n/)
		.map((line) => `${prefix}${line}`)
		.join("\n");
}

function renderProofs(run: RunExport): string[] {
	const lines: string[] = ["## Proofs", ""];
	const proof = run.proofs.proof as unknown as Record<string, unknown> | undefined;
	const verification = run.proofs.verification;
	if (!proof && !verification) return [...lines, "(no proof recorded)", ""];
	if (proof) {
		lines.push("### Proof record", "");
		for (const [key, value] of Object.entries(proof)) {
			if (Array.isArray(value)) lines.push(`- ${key}: ${value.length} item${value.length === 1 ? "" : "s"}`);
			else if (value && typeof value === "object") lines.push(`- ${key}: ${clipJson(value, 600)}`);
			else lines.push(`- ${key}: ${String(value)}`);
		}
		lines.push("");
	}
	if (verification) {
		lines.push("### Verification evidence", "");
		lines.push(`- verdict: ${verification.verdict}`);
		lines.push(`- timestamp: ${verification.timestamp}`);
		if (verification.commands?.length) lines.push(`- commands: ${verification.commands.join(", ")}`);
		for (const criterion of verification.criteria ?? []) {
			lines.push(`- criterion ${criterion.id}: ${criterion.result} · ${criterion.statement}`);
		}
		for (const gap of verification.gaps ?? []) lines.push(`- gap: ${gap}`);
		lines.push("");
	}
	return lines;
}

/** Readable replay of a whole run: messages, commands + results, diffs, and proofs. */
export function renderRunExport(run: RunExport): string {
	const safe = scrubRunExport(run);
	const lines: string[] = [
		`# AUREL run${safe.name ? ` · ${safe.name}` : ""}`,
		"",
		`- exported: ${safe.exportedAt}`,
		`- folder: ${safe.cwd}`,
		...(safe.sessionId ? [`- session: ${safe.sessionId}`] : []),
		`- messages: ${safe.messages.length} · commands: ${safe.commands.length} · diffs: ${safe.diffs.length} · proof: ${safe.summary.hasProof ? "yes" : "no"}`,
		"",
		"## Transcript",
		"",
	];
	if (safe.messages.length === 0) lines.push("(no messages)", "");
	for (const [index, message] of safe.messages.entries()) {
		const meta = [message.timestamp, message.toolName, message.isError ? "error" : undefined]
			.filter(Boolean)
			.join(" · ");
		lines.push(`### ${index + 1}. ${message.role}${meta ? ` (${meta})` : ""}`);
		lines.push("");
		lines.push(indent(scrubSecrets(message.content || "(empty)")));
		lines.push("");
	}
	lines.push("## Commands and results", "");
	if (safe.commands.length === 0) lines.push("(no shell commands)", "");
	for (const [index, command] of safe.commands.entries()) {
		lines.push(`### ${index + 1}. ${command.tool}${command.at ? ` at ${command.at}` : ""}`);
		lines.push("");
		lines.push("```sh");
		lines.push(scrubSecrets(command.command));
		lines.push("```");
		if (command.result !== undefined) {
			lines.push("");
			lines.push(command.isError ? "Result (error):" : "Result:");
			lines.push("");
			lines.push("```text");
			lines.push(scrubSecrets(command.result || "(empty)"));
			lines.push("```");
		}
		lines.push("");
	}
	lines.push("## Diffs", "");
	if (safe.diffs.length === 0) lines.push("(no diffs)", "");
	for (const diff of safe.diffs) {
		lines.push(`### ${diff.path}${diff.tool ? ` (${diff.tool})` : ""}${diff.at ? ` · ${diff.at}` : ""}`);
		lines.push("");
		lines.push("```diff");
		lines.push(scrubSecrets(diff.diff));
		lines.push("```");
		lines.push("");
	}
	lines.push(...renderProofs(safe));
	return `${lines.join("\n").trimEnd()}\n`;
}

/** Small summary used by the interactive cards. */
export function summarizeRunExport(run: RunExport): string[] {
	return [
		`messages: ${run.messages.length}`,
		`commands: ${run.commands.length}`,
		`diffs: ${run.diffs.length}`,
		`proof: ${run.summary.hasProof ? "included" : "none"}`,
		`secrets: scrubbed before writing`,
	];
}
