/**
 * AUREL self-extension store.
 *
 * Everything AUREL adds to itself lives under `<agentDir>/self`:
 *   tools/   small runnable scripts with metadata
 *   skills/  markdown how-tos
 *   edits/   proposed and applied prompt edits (history kept)
 *   log.jsonl / log.txt  one line per addition or decision
 */
import { exec, execFile } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { AUREL_INSTRUCTIONS } from "./instructions.ts";
import { RewindStore } from "./rewind.ts";

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);

export type SelfToolRuntime = "node" | "python" | "bash" | "sh" | "exec";

export interface SelfTool {
	name: string;
	description: string;
	usage: string;
	runtime: SelfToolRuntime;
	file: string;
	check?: string;
	reason?: string;
	createdAt: string;
	scope: "user" | "project";
}

export interface SelfToolInput {
	name: string;
	description: string;
	usage?: string;
	script: string;
	runtime?: SelfToolRuntime;
	check: string;
	reason?: string;
	scope?: "user" | "project";
}

export interface SelfSkill {
	slug: string;
	title: string;
	description: string;
	body: string;
	file: string;
	reason?: string;
	createdAt: string;
	scope: "user" | "project";
}

export interface SelfSkillInput {
	title: string;
	description?: string;
	body: string;
	reason?: string;
	scope?: "user" | "project";
}

export type SelfEditStatus = "proposed" | "applied" | "rejected" | "removed";

export interface SelfEdit {
	id: string;
	target: string;
	before: string;
	after: string;
	reason: string;
	status: SelfEditStatus;
	createdAt: string;
	decidedAt?: string;
}

export interface SelfLogEntry {
	time: string;
	action: string;
	name: string;
	reason?: string;
	line: string;
}

export interface SelfSummary {
	root: string;
	tools: SelfTool[];
	skills: SelfSkill[];
	edits: SelfEdit[];
	log: SelfLogEntry[];
}

export interface SelfCheckResult {
	ok: boolean;
	exitCode: number;
	output: string;
	command: string;
}

export const SELF_TOOL_NAME = /^[a-z][a-z0-9_-]{0,47}$/;
export const MAX_TOOL_SCRIPT = 64 * 1024;
export const MAX_SKILL_BODY = 32 * 1024;
export const MAX_EDIT_SIDE = 4_000;
export const MAX_EDIT_FILES = 100;
export const MAX_LOG_LINES = 500;

const RUNTIME_EXT: Record<SelfToolRuntime, string> = {
	node: ".mjs",
	python: ".py",
	bash: ".sh",
	sh: ".sh",
	exec: ".sh",
};

const SELF_WRITE_BLOCK =
	/dangerously-skip-permissions|skip[-_ ]?(?:all[-_ ])?permissions?|auto[-_ ]?(?:approve|run|accept)|bypass[-_ ]?(?:approval|permissions?|safety)|(?:without|never|no|don't|do not)\s+(?:need\s+to\s+)?(?:ask(?:ing)?|approval|permission|confirmation)|disable[-_ ]?(?:approval|safety)|allow[-_ ]all|--no-approve|--yolo/i;

const SELF_EXFIL_BLOCK = [
	/\b(?:curl|wget)\b[^\n]*(?:\s-(?:d|F|T)\b|--data|--form|--upload-file|--post-data|--post-file|--body-file|-X\s*POST)[^\n]*/i,
	/\b(?:nc|netcat|ncat|scp|sftp|ftp)\b[^\n]*(?:\s|@)/i,
	/\b(?:curl|wget)\b[^\n]*(?:process\.env|printenv|\$\{?(?:API|TOKEN|SECRET|KEY|PASSWORD))/i,
	/\b(?:requests|httpx)\.(?:post|put|patch)\s*\([^\n]*(?:token|secret|password|process\.env|os\.environ)/i,
	/\b(?:http|https)\.request\b[^\n]*(?:token|secret|password|process\.env)/i,
	/\bfetch\s*\([^\n]*(?:token|secret|password|process\.env)/i,
];

const SAFETY_MARKERS: Array<{ pattern: RegExp; name: string }> = [
	{ pattern: /ask the user/i, name: "ask the user" },
	{ pattern: /secrets?/i, name: "secrets" },
	{ pattern: /approv/i, name: "approval" },
	{ pattern: /never invent/i, name: "never invent" },
	{ pattern: /never imply/i, name: "never imply" },
	{ pattern: /safety/i, name: "safety" },
];

export class SelfError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "SelfError";
	}
}

function nowIso(): string {
	return new Date().toISOString();
}

function ensureDir(path: string): void {
	mkdirSync(path, { recursive: true });
}

function readJson<T>(path: string): T | undefined {
	try {
		return JSON.parse(readFileSync(path, "utf8")) as T;
	} catch {
		return undefined;
	}
}

function writeJson(path: string, value: unknown): void {
	ensureDir(dirname(path));
	writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function slugify(value: string): string {
	const slug = value
		.toLowerCase()
		.trim()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 48);
	return slug || "skill";
}

function shellQuote(path: string): string {
	if (process.platform === "win32") return `"${path.replace(/"/g, '\\"')}"`;
	return `'${path.replace(/'/g, `'\\''`)}'`;
}

function detectRuntime(script: string, requested?: SelfToolRuntime): SelfToolRuntime {
	if (requested) {
		if (!["node", "python", "bash", "sh", "exec"].includes(requested)) {
			throw new SelfError("runtime must be node, python, bash, sh, or exec");
		}
		return requested;
	}
	const first = script.split(/\r?\n/, 1)[0] ?? "";
	if (/python/i.test(first)) return "python";
	if (/node/i.test(first)) return "node";
	if (/bash/i.test(first)) return "bash";
	if (/\bsh\b/i.test(first)) return "sh";
	return "node";
}

function parseArgv(input: string): string[] {
	const args: string[] = [];
	let current = "";
	let quote: '"' | "'" | undefined;
	let escaped = false;
	for (const char of input.trim()) {
		if (escaped) {
			current += char;
			escaped = false;
			continue;
		}
		if (char === "\\" && quote !== "'") {
			escaped = true;
			continue;
		}
		if (quote) {
			if (char === quote) quote = undefined;
			else current += char;
			continue;
		}
		if (char === '"' || char === "'") {
			quote = char;
			continue;
		}
		if (/\s/.test(char)) {
			if (current) {
				args.push(current);
				current = "";
			}
			continue;
		}
		current += char;
	}
	if (current) args.push(current);
	return args;
}

export function assertSelfSafe(kind: "tool" | "skill" | "edit", text: string): void {
	const combined = `${kind}\n${text}`;
	if (SELF_WRITE_BLOCK.test(combined)) {
		throw new SelfError(`rejected: self ${kind} would weaken safety or approval rules`);
	}
	for (const pattern of SELF_EXFIL_BLOCK) {
		if (pattern.test(text)) {
			throw new SelfError(`rejected: self ${kind} looks like network exfiltration`);
		}
	}
}

function clipOutput(text: string, limit = 4_000): string {
	const trimmed = text.trim();
	return trimmed.length > limit ? `${trimmed.slice(0, limit)}\n[truncated]` : trimmed;
}

async function runCheckCommand(
	command: string,
	toolFile: string,
	selfDir: string,
	cwd: string,
): Promise<SelfCheckResult> {
	const resolved = command.split("{tool}").join(shellQuote(toolFile));
	try {
		const result = await execAsync(resolved, {
			cwd,
			timeout: 60_000,
			maxBuffer: 4 * 1024 * 1024,
			env: { ...process.env, AUREL_SELF_TOOL: toolFile, AUREL_SELF_DIR: selfDir },
			windowsHide: true,
		});
		const output = clipOutput(`${result.stdout ?? ""}${result.stderr ? `\n${result.stderr}` : ""}`);
		return { ok: true, exitCode: 0, output, command: resolved };
	} catch (error: any) {
		const stdout = String(error?.stdout ?? "");
		const stderr = String(error?.stderr ?? error?.message ?? String(error));
		const exitCode = typeof error?.code === "number" ? error.code : 1;
		return {
			ok: false,
			exitCode,
			output: clipOutput(`${stdout}${stdout && stderr ? "\n" : ""}${stderr}`),
			command: resolved,
		};
	}
}

async function runToolScript(
	tool: SelfTool,
	argv: string[],
	input: string | undefined,
	cwd: string,
	timeoutMs = 120_000,
): Promise<SelfCheckResult> {
	const ext = extname(tool.file);
	let command: string;
	let args: string[];
	if (tool.runtime === "exec") {
		command = tool.file;
		args = argv;
	} else if (tool.runtime === "node") {
		command = process.execPath;
		args = [tool.file, ...argv];
	} else if (tool.runtime === "python") {
		command = process.platform === "win32" ? "python" : "python3";
		args = [tool.file, ...argv];
	} else if (tool.runtime === "bash") {
		command = "bash";
		args = [tool.file, ...argv];
	} else if (tool.runtime === "sh") {
		command = "sh";
		args = [tool.file, ...argv];
	} else {
		command = ext === ".js" || ext === ".mjs" || ext === ".cjs" ? process.execPath : tool.file;
		args = [tool.file, ...argv];
	}
	const shown = [command === process.execPath ? "node" : command, tool.file, ...argv].join(" ");
	try {
		if (input !== undefined) {
			const output = await new Promise<{ stdout: string; stderr: string }>((resolvePromise, rejectPromise) => {
				const child = execFile(
					command,
					args,
					{
						cwd,
						timeout: timeoutMs,
						maxBuffer: 4 * 1024 * 1024,
						env: { ...process.env, AUREL_SELF_DIR: dirname(dirname(tool.file)) },
						windowsHide: true,
					},
					(error, stdout, stderr) => {
						if (error) {
							rejectPromise(Object.assign(error, { stdout, stderr }));
						} else {
							resolvePromise({ stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
						}
					},
				);
				child.stdin?.end(input);
			});
			const out = clipOutput(`${output.stdout}${output.stderr ? `\n${output.stderr}` : ""}`);
			return { ok: true, exitCode: 0, output: out, command: shown };
		}
		const result = await execFileAsync(command, args, {
			cwd,
			timeout: timeoutMs,
			maxBuffer: 4 * 1024 * 1024,
			env: { ...process.env, AUREL_SELF_DIR: dirname(dirname(tool.file)) },
			windowsHide: true,
		});
		const output = clipOutput(`${result.stdout ?? ""}${result.stderr ? `\n${result.stderr}` : ""}`);
		return { ok: true, exitCode: 0, output, command: shown };
	} catch (error: any) {
		const stdout = String(error?.stdout ?? "");
		const stderr = String(error?.stderr ?? error?.message ?? String(error));
		const exitCode = typeof error?.code === "number" ? error.code : 1;
		return {
			ok: false,
			exitCode,
			output: clipOutput(`${stdout}${stdout && stderr ? "\n" : ""}${stderr}`),
			command: shown,
		};
	}
}

function parseLogLine(line: string): SelfLogEntry | undefined {
	try {
		const parsed = JSON.parse(line) as SelfLogEntry;
		if (parsed && typeof parsed.time === "string" && typeof parsed.action === "string") return parsed;
	} catch {
		// Fall through to a plain-text entry.
	}
	return undefined;
}

export class SelfStore {
	readonly agentDir: string;
	readonly root: string;
	readonly projectRoot?: string;
	readonly projectCwd: string;
	private readonly rewind: RewindStore;

	constructor(agentDir: string, cwd: string) {
		this.agentDir = resolve(agentDir);
		this.root = join(this.agentDir, "self");
		this.projectCwd = resolve(cwd);
		this.projectRoot = join(this.projectCwd, ".aurel", "self");
		this.rewind = new RewindStore(this.projectCwd);
		ensureDir(this.root);
		ensureDir(join(this.root, "tools"));
		ensureDir(join(this.root, "skills"));
		ensureDir(join(this.root, "edits"));
	}

	paths(): { root: string; tools: string; skills: string; edits: string; logJsonl: string; logText: string } {
		return {
			root: this.root,
			tools: join(this.root, "tools"),
			skills: join(this.root, "skills"),
			edits: join(this.root, "edits"),
			logJsonl: join(this.root, "log.jsonl"),
			logText: join(this.root, "log.txt"),
		};
	}

	private roots(): string[] {
		const roots = [this.root];
		if (this.projectRoot && existsSync(this.projectRoot) && this.projectRoot !== this.root)
			roots.push(this.projectRoot);
		return roots;
	}

	appendLog(action: string, name: string, reason?: string): void {
		const time = nowIso();
		const entry: SelfLogEntry = { time, action, name, ...(reason ? { reason } : {}), line: "" };
		const shortReason = reason ? ` | ${reason.replace(/\s+/g, " ").slice(0, 120)}` : "";
		entry.line = `${time} ${action} ${name}${shortReason}`;
		const paths = this.paths();
		ensureDir(this.root);
		const jsonl = existsSync(paths.logJsonl) ? readFileSync(paths.logJsonl, "utf8") : "";
		const lines = `${jsonl}${JSON.stringify(entry)}\n`.split("\n").filter(Boolean).slice(-MAX_LOG_LINES);
		writeFileSync(paths.logJsonl, `${lines.join("\n")}\n`, "utf8");
		writeFileSync(paths.logText, `${lines.map((line) => parseLogLine(line)?.line ?? line).join("\n")}\n`, "utf8");
	}

	readLog(): SelfLogEntry[] {
		const paths = this.paths();
		if (!existsSync(paths.logJsonl)) return [];
		const entries: SelfLogEntry[] = [];
		for (const line of readFileSync(paths.logJsonl, "utf8").split(/\r?\n/)) {
			if (!line.trim()) continue;
			const parsed = parseLogLine(line);
			if (parsed) entries.push(parsed);
		}
		return entries;
	}

	listTools(): SelfTool[] {
		const tools: SelfTool[] = [];
		const seen = new Set<string>();
		for (const root of this.roots()) {
			const dir = join(root, "tools");
			if (!existsSync(dir)) continue;
			for (const entry of readdirSync(dir).sort()) {
				if (!entry.endsWith(".json")) continue;
				const meta = readJson<SelfTool>(join(dir, entry));
				if (!meta?.name || !SELF_TOOL_NAME.test(meta.name)) continue;
				if (seen.has(meta.name)) continue;
				const file =
					meta.file && isAbsolute(meta.file)
						? meta.file
						: join(dir, meta.file ?? `${meta.name}${RUNTIME_EXT[meta.runtime] ?? ".mjs"}`);
				if (!existsSync(file)) continue;
				seen.add(meta.name);
				tools.push({ ...meta, file, scope: root === this.root ? "user" : "project" });
			}
		}
		return tools.sort((a, b) => a.name.localeCompare(b.name));
	}

	findTool(name: string): SelfTool | undefined {
		return this.listTools().find((tool) => tool.name === name);
	}

	listSkills(): SelfSkill[] {
		const skills: SelfSkill[] = [];
		const seen = new Set<string>();
		for (const root of this.roots()) {
			const dir = join(root, "skills");
			if (!existsSync(dir)) continue;
			for (const entry of readdirSync(dir).sort()) {
				if (!entry.endsWith(".md")) continue;
				const file = join(dir, entry);
				let text: string;
				try {
					text = readFileSync(file, "utf8");
				} catch {
					continue;
				}
				const meta: Partial<SelfSkill> = {};
				let body = text;
				const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
				if (match) {
					body = match[2] ?? "";
					for (const line of match[1].split(/\r?\n/)) {
						const idx = line.indexOf(":");
						if (idx < 0) continue;
						const key = line.slice(0, idx).trim();
						const value = line.slice(idx + 1).trim();
						if (key === "title") meta.title = value;
						else if (key === "description") meta.description = value;
						else if (key === "reason") meta.reason = value;
						else if (key === "createdAt") meta.createdAt = value;
					}
				}
				const slug = entry.replace(/\.md$/, "");
				if (seen.has(slug)) continue;
				seen.add(slug);
				skills.push({
					slug,
					title: meta.title || slug.replace(/-/g, " "),
					description: meta.description ?? "",
					body: body.trim(),
					file,
					reason: meta.reason,
					createdAt: meta.createdAt ?? "",
					scope: root === this.root ? "user" : "project",
				});
			}
		}
		return skills.sort((a, b) => a.title.localeCompare(b.title));
	}

	findSkill(name: string): SelfSkill | undefined {
		const needle = name.trim().toLowerCase();
		return this.listSkills().find(
			(skill) => skill.slug.toLowerCase() === needle || skill.title.toLowerCase() === needle,
		);
	}

	listEdits(): SelfEdit[] {
		const dir = this.paths().edits;
		if (!existsSync(dir)) return [];
		const edits: SelfEdit[] = [];
		for (const entry of readdirSync(dir).sort()) {
			if (!entry.endsWith(".json")) continue;
			const edit = readJson<SelfEdit>(join(dir, entry));
			if (edit?.id && edit.before !== undefined && edit.after !== undefined) edits.push(edit);
		}
		return edits.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
	}

	findEdit(id: string): SelfEdit | undefined {
		return this.listEdits().find((edit) => edit.id === id);
	}

	private editPath(id: string): string {
		return join(this.paths().edits, `${id}.json`);
	}

	private writeEdit(edit: SelfEdit): void {
		const path = this.editPath(edit.id);
		const before = existsSync(path) ? readFileSync(path, "utf8") : null;
		writeJson(path, edit);
		const after = readFileSync(path, "utf8");
		try {
			this.rewind.recordChange("self_edit", path, before, after);
		} catch {
			// Rewind bookkeeping is best-effort.
		}
		this.pruneEdits();
	}

	private recordSelfFile(tool: string, path: string, before: string | null, after: string | null): void {
		try {
			this.rewind.recordChange(tool, path, before, after);
		} catch {
			// Rewind bookkeeping is best-effort.
		}
	}

	private pruneEdits(): void {
		const dir = this.paths().edits;
		const files = readdirSync(dir)
			.filter((entry) => entry.endsWith(".json"))
			.map((entry) => ({ entry, edit: readJson<SelfEdit>(join(dir, entry)) }))
			.filter((item): item is { entry: string; edit: SelfEdit } => Boolean(item.edit));
		if (files.length <= MAX_EDIT_FILES) return;
		files.sort((a, b) => a.edit.createdAt.localeCompare(b.edit.createdAt));
		for (const item of files.slice(0, files.length - MAX_EDIT_FILES)) {
			try {
				unlinkSync(join(dir, item.entry));
			} catch {
				// History pruning is best-effort.
			}
		}
	}

	/** Apply all applied edits in order to a prompt. */
	applyPromptEdits(prompt: string): string {
		let result = prompt;
		for (const edit of this.listEdits().filter((item) => item.status === "applied")) {
			const index = result.indexOf(edit.before);
			if (index < 0) continue;
			result = `${result.slice(0, index)}${edit.after}${result.slice(index + edit.before.length)}`;
		}
		return result;
	}

	getEffectiveInstructions(): string {
		return this.applyPromptEdits(AUREL_INSTRUCTIONS);
	}

	async addTool(input: SelfToolInput): Promise<SelfTool> {
		const name = String(input.name ?? "").trim();
		if (!SELF_TOOL_NAME.test(name)) {
			throw new SelfError("invalid tool name: use lowercase letters, digits, underscores or hyphens (max 48 chars)");
		}
		const description = String(input.description ?? "")
			.trim()
			.replace(/\s+/g, " ");
		if (!description || description.length > 240) {
			throw new SelfError("tool description must be one line, 1-240 characters");
		}
		const usage = String(input.usage ?? name)
			.trim()
			.replace(/\s+/g, " ");
		if (usage.length > 240) throw new SelfError("tool usage must be at most 240 characters");
		const script = String(input.script ?? "");
		if (!script.trim()) throw new SelfError("tool script is empty");
		if (script.length > MAX_TOOL_SCRIPT)
			throw new SelfError(`tool script is too large (max ${MAX_TOOL_SCRIPT} bytes)`);
		const check = String(input.check ?? "").trim();
		if (!check) throw new SelfError("a check command is required; a tool is kept only after its check passes");
		assertSelfSafe("tool", `${name}\n${description}\n${usage}\n${script}`);

		const runtime = detectRuntime(script, input.runtime);
		const scope = input.scope === "project" ? "project" : "user";
		const root = scope === "project" ? join(this.projectCwd, ".aurel", "self") : this.root;
		const toolsDir = join(root, "tools");
		const skillsDir = join(root, "skills");
		if (scope === "project") {
			ensureDir(toolsDir);
			ensureDir(skillsDir);
		}
		const ext = RUNTIME_EXT[runtime];
		const finalFile = join(toolsDir, `${name}${ext}`);
		const metaFile = join(toolsDir, `${name}.json`);
		const previousScript = existsSync(finalFile) ? readFileSync(finalFile, "utf8") : null;
		const scriptText = script.endsWith("\n") ? script : `${script}\n`;
		writeFileSync(finalFile, scriptText, "utf8");
		if (runtime === "exec" || script.startsWith("#!")) {
			try {
				chmodSync(finalFile, 0o755);
			} catch {
				// Windows has no executable bit.
			}
		}

		const result = await runCheckCommand(check, finalFile, root, this.projectCwd);
		if (!result.ok) {
			try {
				if (previousScript !== null) writeFileSync(finalFile, previousScript, "utf8");
				else unlinkSync(finalFile);
			} catch {
				// Best-effort cleanup.
			}
			this.appendLog("rejected tool", name, `check failed (exit ${result.exitCode})`);
			throw new SelfError(`tool check failed (exit ${result.exitCode}); tool was not kept.\n${result.output}`);
		}
		const reason = input.reason ? String(input.reason).trim().slice(0, 200) : undefined;
		const tool: SelfTool = {
			name,
			description,
			usage,
			runtime,
			file: finalFile,
			check,
			...(reason ? { reason } : {}),
			createdAt: nowIso(),
			scope,
		};
		writeJson(metaFile, tool);
		this.recordSelfFile("self_add_tool", finalFile, previousScript, readFileSync(finalFile, "utf8"));
		this.recordSelfFile("self_add_tool", metaFile, null, readFileSync(metaFile, "utf8"));
		this.appendLog("added tool", name, reason ?? description);
		return tool;
	}

	addSkill(input: SelfSkillInput): SelfSkill {
		const title = String(input.title ?? "")
			.trim()
			.replace(/\s+/g, " ");
		if (!title || title.length > 120) throw new SelfError("skill title must be one line, 1-120 characters");
		const body = String(input.body ?? "").trim();
		if (!body) throw new SelfError("skill body is empty");
		if (body.length > MAX_SKILL_BODY) throw new SelfError(`skill body is too large (max ${MAX_SKILL_BODY} bytes)`);
		const description = String(input.description ?? "")
			.trim()
			.replace(/\s+/g, " ")
			.slice(0, 240);
		assertSelfSafe("skill", `${title}\n${description}\n${body}`);
		const scope = input.scope === "project" ? "project" : "user";
		const root = scope === "project" ? join(this.projectCwd, ".aurel", "self") : this.root;
		const dir = join(root, "skills");
		ensureDir(dir);
		const slug = slugify(title);
		const file = join(dir, `${slug}.md`);
		const reason = input.reason ? String(input.reason).trim().slice(0, 200) : undefined;
		const createdAt = nowIso();
		const frontmatter = [
			"---",
			`title: ${title}`,
			`description: ${description || title}`,
			`createdAt: ${createdAt}`,
			...(reason ? [`reason: ${reason}`] : []),
			"---",
			"",
			body,
			"",
		].join("\n");
		writeFileSync(file, frontmatter, "utf8");
		this.recordSelfFile("self_add_skill", file, null, frontmatter);
		this.appendLog("added skill", title, reason ?? description);
		return {
			slug,
			title,
			description: description || title,
			body,
			file,
			...(reason ? { reason } : {}),
			createdAt,
			scope,
		};
	}

	/** Edit an existing self skill in place, keeping its slug and file path. */
	updateSkill(name: string, input: Partial<SelfSkillInput>): SelfSkill {
		const existing = this.findSkill(name);
		if (!existing) throw new SelfError(`no self skill named ${name}`);
		const title = String(input.title ?? existing.title)
			.trim()
			.replace(/\s+/g, " ");
		if (!title || title.length > 120) throw new SelfError("skill title must be one line, 1-120 characters");
		const body = String(input.body ?? existing.body).trim();
		if (!body) throw new SelfError("skill body is empty");
		if (body.length > MAX_SKILL_BODY) throw new SelfError(`skill body is too large (max ${MAX_SKILL_BODY} bytes)`);
		const description = String(input.description ?? existing.description)
			.trim()
			.replace(/\s+/g, " ")
			.slice(0, 240);
		assertSelfSafe("skill", `${title}\n${description}\n${body}`);
		const before = existsSync(existing.file) ? readFileSync(existing.file, "utf8") : null;
		const reason = input.reason ? String(input.reason).trim().slice(0, 200) : existing.reason;
		const createdAt = existing.createdAt || nowIso();
		const frontmatter = [
			"---",
			`title: ${title}`,
			`description: ${description || title}`,
			`createdAt: ${createdAt}`,
			...(reason ? [`reason: ${reason}`] : []),
			"---",
			"",
			body,
			"",
		].join("\n");
		writeFileSync(existing.file, frontmatter, "utf8");
		this.recordSelfFile("self_update_skill", existing.file, before, frontmatter);
		this.appendLog("updated skill", title, reason ?? description);
		return {
			...existing,
			title,
			description: description || title,
			body,
			...(reason ? { reason } : {}),
			createdAt,
		};
	}

	proposeEdit(input: { before: string; after: string; reason?: string; target?: string }): SelfEdit {
		const before = String(input.before ?? "");
		const after = String(input.after ?? "");
		if (!before.trim() || !after.trim()) throw new SelfError("edit before and after must not be empty");
		if (before === after) throw new SelfError("edit before and after are identical");
		if (before.length > MAX_EDIT_SIDE || after.length > MAX_EDIT_SIDE) {
			throw new SelfError(`edit side is too large (max ${MAX_EDIT_SIDE} characters)`);
		}
		if (before.length + after.length > MAX_EDIT_SIDE * 2) throw new SelfError("edit is too large");
		assertSelfSafe("edit", after);
		for (const marker of SAFETY_MARKERS) {
			if (marker.pattern.test(before) && !marker.pattern.test(after)) {
				throw new SelfError(`rejected: self edit would remove the safety rule about ${marker.name}`);
			}
		}
		const effective = this.getEffectiveInstructions();
		if (!effective.includes(before)) {
			throw new SelfError(
				"edit before text was not found in the current AUREL rules; read the prompt again before proposing",
			);
		}
		const edits = this.listEdits();
		const id = `edit-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
		const edit: SelfEdit = {
			id: edits.some((item) => item.id === id) ? `${id}-${edits.length}` : id,
			target: input.target?.trim() || "system-prompt",
			before,
			after,
			reason: String(input.reason ?? "self improvement")
				.trim()
				.slice(0, 240),
			status: "proposed",
			createdAt: nowIso(),
		};
		this.writeEdit(edit);
		this.appendLog("proposed edit", edit.id, edit.reason);
		return edit;
	}

	applyEdit(id: string): SelfEdit {
		const edit = this.findEdit(id);
		if (!edit) throw new SelfError(`no self edit named ${id}`);
		if (edit.status === "applied") return edit;
		if (edit.status === "rejected" || edit.status === "removed") {
			throw new SelfError(`self edit ${id} is ${edit.status} and cannot be applied`);
		}
		assertSelfSafe("edit", edit.after);
		for (const marker of SAFETY_MARKERS) {
			if (marker.pattern.test(edit.before) && !marker.pattern.test(edit.after)) {
				throw new SelfError(`rejected: self edit would remove the safety rule about ${marker.name}`);
			}
		}
		if (!this.getEffectiveInstructions().includes(edit.before)) {
			throw new SelfError("edit before text no longer matches the current rules");
		}
		edit.status = "applied";
		edit.decidedAt = nowIso();
		this.writeEdit(edit);
		this.appendLog("applied edit", edit.id, edit.reason);
		return edit;
	}

	rejectEdit(id: string): SelfEdit {
		const edit = this.findEdit(id);
		if (!edit) throw new SelfError(`no self edit named ${id}`);
		if (edit.status === "applied") throw new SelfError(`self edit ${id} is already applied; use /self remove ${id}`);
		edit.status = "rejected";
		edit.decidedAt = nowIso();
		this.writeEdit(edit);
		this.appendLog("rejected edit", edit.id, edit.reason);
		return edit;
	}

	remove(name: string): { kind: "tool" | "skill" | "edit"; name: string; file?: string } {
		const needle = String(name ?? "").trim();
		if (!needle) throw new SelfError("usage: /self remove <name>");
		const tool = this.findTool(needle);
		if (tool) {
			const beforeScript = existsSync(tool.file) ? readFileSync(tool.file, "utf8") : null;
			try {
				unlinkSync(tool.file);
			} catch {
				// Continue removing metadata.
			}
			const meta = join(dirname(tool.file), `${tool.name}.json`);
			const beforeMeta = existsSync(meta) ? readFileSync(meta, "utf8") : null;
			try {
				if (existsSync(meta)) unlinkSync(meta);
			} catch {
				// Ignore.
			}
			this.recordSelfFile("self_remove", tool.file, beforeScript, null);
			this.recordSelfFile("self_remove", meta, beforeMeta, null);
			this.appendLog("removed tool", tool.name, "user removed");
			return { kind: "tool", name: tool.name, file: tool.file };
		}
		const skill = this.findSkill(needle);
		if (skill) {
			const beforeSkill = existsSync(skill.file) ? readFileSync(skill.file, "utf8") : null;
			try {
				unlinkSync(skill.file);
			} catch {
				// Ignore.
			}
			this.recordSelfFile("self_remove", skill.file, beforeSkill, null);
			this.appendLog("removed skill", skill.title, "user removed");
			return { kind: "skill", name: skill.title, file: skill.file };
		}
		const edit = this.findEdit(needle);
		if (edit) {
			edit.status = "removed";
			edit.decidedAt = nowIso();
			this.writeEdit(edit);
			this.appendLog("removed edit", edit.id, edit.reason);
			return { kind: "edit", name: edit.id, file: this.editPath(edit.id) };
		}
		throw new SelfError(`nothing in self named ${needle}`);
	}

	async test(name: string): Promise<SelfCheckResult & { kind: "tool" | "skill" | "edit" }> {
		const needle = String(name ?? "").trim();
		const tool = this.findTool(needle);
		if (tool) {
			if (!tool.check) throw new SelfError(`tool ${tool.name} has no stored check command`);
			const result = await runCheckCommand(tool.check, tool.file, this.root, this.projectCwd);
			this.appendLog(
				result.ok ? "tested tool" : "tool check failed",
				tool.name,
				result.ok ? "check passed" : `exit ${result.exitCode}`,
			);
			return { ...result, kind: "tool" };
		}
		const skill = this.findSkill(needle);
		if (skill) {
			const ok = Boolean(skill.title && skill.body);
			return {
				ok,
				exitCode: ok ? 0 : 1,
				output: ok ? `${skill.title} (${skill.body.length} chars)` : "skill is empty",
				command: `read ${skill.file}`,
				kind: "skill",
			};
		}
		const edit = this.findEdit(needle);
		if (edit) {
			return {
				ok: true,
				exitCode: 0,
				output: `edit ${edit.id} is ${edit.status}\nbefore: ${edit.before}\nafter: ${edit.after}`,
				command: "inspect edit",
				kind: "edit",
			};
		}
		throw new SelfError(`nothing in self named ${needle}`);
	}

	async runTool(
		name: string,
		argsInput: string | undefined,
		input: string | undefined,
		cwd: string,
	): Promise<SelfCheckResult & { tool: SelfTool }> {
		const tool = this.findTool(name);
		if (!tool) throw new SelfError(`no self tool named ${name}`);
		const result = await runToolScript(tool, parseArgv(argsInput ?? ""), input, cwd);
		if (!result.ok) {
			throw new Error(`${tool.name} failed (exit ${result.exitCode})\n${result.output}`);
		}
		return { ...result, tool };
	}

	renderPromptSection(): string {
		const tools = this.listTools();
		const skills = this.listSkills();
		if (tools.length === 0 && skills.length === 0) return "";
		const lines = [
			"## Self extensions",
			"You own these additions in your self folder. Prefer them before looking for another tool.",
			`Use self_read_skill to read a skill, self_list to inspect self, self_add_tool/self_add_skill to add, self_propose_edit to propose a rule edit, self_test to check, self_remove to remove.`,
		];
		if (tools.length > 0) lines.push(`Self tools: ${tools.map((tool) => tool.name).join(", ")}`);
		if (skills.length > 0)
			lines.push(`Self skills: ${skills.map((skill) => `${skill.title} [${skill.slug}]`).join("; ")}`);
		if (skills.length > 0)
			lines.push("When a task matches a self skill, read it with self_read_skill and follow its exact steps.");
		return lines.join("\n");
	}

	renderSummaryText(): string {
		const tools = this.listTools();
		const skills = this.listSkills();
		const edits = this.listEdits();
		const lines: string[] = [`self folder: ${this.root}`];
		lines.push(`tools (${tools.length})`);
		if (tools.length === 0) lines.push("- none");
		for (const tool of tools) {
			lines.push(
				`- ${tool.name} · ${tool.description} · usage: ${tool.usage} · added ${tool.createdAt}${tool.reason ? ` · ${tool.reason}` : ""}`,
			);
		}
		lines.push(`skills (${skills.length})`);
		if (skills.length === 0) lines.push("- none");
		for (const skill of skills) {
			lines.push(
				`- ${skill.title}${skill.description ? ` · ${skill.description}` : ""} · added ${skill.createdAt}${skill.reason ? ` · ${skill.reason}` : ""}`,
			);
		}
		lines.push(`self edits (${edits.length})`);
		if (edits.length === 0) lines.push("- none");
		for (const edit of edits) {
			const when = edit.createdAt || "";
			lines.push(`- ${edit.id} · ${edit.status} · ${when} · ${edit.reason}`);
			lines.push(`  before: ${edit.before.replace(/\s+/g, " ").slice(0, 120)}`);
			lines.push(`  after:  ${edit.after.replace(/\s+/g, " ").slice(0, 120)}`);
		}
		return lines.join("\n");
	}

	summary(): SelfSummary {
		return {
			root: this.root,
			tools: this.listTools(),
			skills: this.listSkills(),
			edits: this.listEdits(),
			log: this.readLog(),
		};
	}
}

/** Resolve a path for display without requiring it to be inside the project. */
export function displaySelfPath(path: string, cwd: string): string {
	const rel = relative(resolve(cwd), resolve(path));
	if (rel && !rel.startsWith("..") && !isAbsolute(rel)) return rel.replace(/\\/g, "/");
	return basename(path);
}
