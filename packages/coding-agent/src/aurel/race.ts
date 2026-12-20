/**
 * Race mode: run one task twice in isolated copies of the project, each with its own model, then
 * compare changes, checks, proof, time and cost. The user picks the winner and the loser copy is
 * dropped.
 */
import { createHash } from "node:crypto";
import {
	copyFileSync,
	type Dirent,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	rmSync,
	statSync,
	symlinkSync,
} from "node:fs";
import { join, relative, resolve } from "node:path";
import { AUREL_DIR, ensureAurelIgnored } from "./evidence.ts";
import { resolveGoalVerifyCommand, runGoalVerifyCommand } from "./goal.ts";
import { recordProofCommand } from "./proof.ts";

export interface RaceModelRef {
	provider: string;
	id: string;
	name?: string;
}

export interface RaceModelPair {
	current: RaceModelRef;
	second: RaceModelRef;
}

export interface RaceContender {
	id: "A" | "B";
	label: string;
	model: RaceModelRef;
	copyDir: string;
	durationMs: number;
	changes: { added: string[]; modified: string[]; deleted: string[] };
	testStatus: "passed" | "failed" | "not-run";
	proof: string;
	verdict?: string;
	cost?: number;
	error?: string;
	resultText?: string;
	/** Number of changed files; used to compare passing attempts. */
	diffCount?: number;
}

export interface RaceRunResult {
	task: string;
	runId: string;
	baseDir: string;
	startedAt: string;
	finishedAt: string;
	contenders: [RaceContender, RaceContender];
	winner?: "A" | "B";
	winnerReason?: string;
	bothFailed?: boolean;
	loserDropped?: boolean;
	keptCopyDir?: string;
	verifyCommand?: string;
	warnings: string[];
}

export interface RaceRunOutput {
	verdict?: string;
	testStatus?: RaceContender["testStatus"];
	proof?: string;
	cost?: number;
	resultText?: string;
}

export interface RaceRunnerContext {
	task: string;
	copyDir: string;
	model: RaceModelRef;
	contender: "A" | "B";
	signal?: AbortSignal;
	onLine?: (line: string) => void;
}

export type RaceRunner = (context: RaceRunnerContext) => Promise<RaceRunOutput>;

export class RaceError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "RaceError";
	}
}

export class RaceUnavailableError extends RaceError {
	constructor(message: string) {
		super(message);
		this.name = "RaceUnavailableError";
	}
}

export interface ParsedRaceArgs {
	help: boolean;
	task: string;
	second?: string;
	model?: string;
	winner?: "A" | "B";
	json: boolean;
	keepLoser: boolean;
	apiKey?: string;
	maxSteps?: number;
}

export type RaceArgsParseResult = { ok: true; args: ParsedRaceArgs } | { ok: false; error: string };

/** Parse the arguments after `aurel race`. */
export function parseRaceArgs(args: string[]): RaceArgsParseResult {
	let help = false;
	let winner: "A" | "B" | undefined;
	let second: string | undefined;
	let model: string | undefined;
	let apiKey: string | undefined;
	let maxSteps: number | undefined;
	let json = false;
	let keepLoser = false;
	const taskParts: string[] = [];
	for (let index = 0; index < args.length; index++) {
		const arg = args[index]!;
		if (arg === "--help" || arg === "-h") {
			help = true;
			continue;
		}
		if (arg === "--json") {
			json = true;
			continue;
		}
		if (arg === "--keep-loser") {
			keepLoser = true;
			continue;
		}
		if (
			arg === "--second" ||
			arg === "--model" ||
			arg === "--winner" ||
			arg === "--api-key" ||
			arg === "--max-steps"
		) {
			const value = args[index + 1];
			if (value === undefined || (arg !== "--api-key" && value.startsWith("-")))
				return { ok: false, error: `${arg} requires a value` };
			index += 1;
			if (arg === "--second") second = value;
			else if (arg === "--model") model = value;
			else if (arg === "--api-key") apiKey = value;
			else if (arg === "--winner") {
				const upper = value.toUpperCase();
				if (upper !== "A" && upper !== "B") return { ok: false, error: "--winner must be A or B" };
				winner = upper;
			} else {
				const parsed = Number.parseInt(value, 10);
				if (!Number.isFinite(parsed) || parsed < 1)
					return { ok: false, error: "--max-steps must be a positive integer" };
				maxSteps = parsed;
			}
			continue;
		}
		if (arg.startsWith("-")) return { ok: false, error: `unknown option ${arg}` };
		taskParts.push(arg);
	}
	const task = taskParts.join(" ").trim();
	if (!help && !task) return { ok: false, error: "a task is required" };
	if (apiKey && !model) return { ok: false, error: "--api-key requires --model" };
	return { ok: true, args: { help, task, second, model, winner, json, keepLoser, apiKey, maxSteps } };
}

export function formatRaceModel(model: RaceModelRef): string {
	return `${model.provider}/${model.id}`;
}

const COPY_SKIP = new Set([
	".git",
	"node_modules",
	AUREL_DIR,
	".next",
	"dist",
	"coverage",
	".turbo",
	".cache",
	".DS_Store",
]);

function copyTree(src: string, dst: string, skipAbs: string): void {
	mkdirSync(dst, { recursive: true });
	for (const entry of readdirSync(src, { withFileTypes: true })) {
		if (COPY_SKIP.has(entry.name)) continue;
		const from = join(src, entry.name);
		const to = join(dst, entry.name);
		if (resolve(from) === skipAbs) continue;
		if (entry.isDirectory()) {
			copyTree(from, to, skipAbs);
			continue;
		}
		if (entry.isSymbolicLink()) {
			try {
				const target = readlinkSync(from);
				if (!existsSync(to)) symlinkSync(target, to);
			} catch {
				// Skip unreadable links.
			}
			continue;
		}
		if (entry.isFile()) {
			try {
				copyFileSync(from, to);
			} catch {
				// Skip files that vanish or cannot be read.
			}
		}
	}
}

/** Copy a project into an isolated race directory. `.git`, `.aurel` and node_modules are left out. */
export function createRaceCopy(source: string, destination: string): void {
	const src = resolve(source);
	const dst = resolve(destination);
	copyTree(src, dst, dst);
	const modules = join(src, "node_modules");
	const targetModules = join(dst, "node_modules");
	if (existsSync(modules) && !existsSync(targetModules)) {
		try {
			symlinkSync(modules, targetModules, process.platform === "win32" ? "junction" : "dir");
		} catch {
			// Read-only dependency sharing is best-effort; the copy still works without it.
		}
	}
}

function hashFile(path: string, size: number): string {
	if (size > 4 * 1024 * 1024) return `size:${size}`;
	try {
		return createHash("sha1").update(readFileSync(path)).digest("hex");
	} catch {
		return `unreadable:${size}`;
	}
}

/** Relative path -> content hash for every project file, excluding self bookkeeping and dependencies. */
export function snapshotTree(root: string): Map<string, string> {
	const snapshot = new Map<string, string>();
	const walk = (dir: string) => {
		let entries: Dirent[];
		try {
			entries = readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			if (COPY_SKIP.has(entry.name)) continue;
			const full = join(dir, entry.name);
			if (entry.isDirectory()) {
				walk(full);
				continue;
			}
			if (!entry.isFile()) continue;
			let size = 0;
			try {
				size = statSync(full).size;
			} catch {
				continue;
			}
			snapshot.set(relative(root, full).replace(/\\/g, "/"), hashFile(full, size));
		}
	};
	walk(root);
	return snapshot;
}

export function diffSnapshots(
	before: Map<string, string>,
	after: Map<string, string>,
): { added: string[]; modified: string[]; deleted: string[] } {
	const added: string[] = [];
	const modified: string[] = [];
	const deleted: string[] = [];
	for (const [path, hash] of after) {
		const old = before.get(path);
		if (old === undefined) added.push(path);
		else if (old !== hash) modified.push(path);
	}
	for (const path of before.keys()) {
		if (!after.has(path)) deleted.push(path);
	}
	return { added: added.sort(), modified: modified.sort(), deleted: deleted.sort() };
}

function formatDuration(ms: number): string {
	if (ms < 1000) return `${Math.round(ms)}ms`;
	if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
	const minutes = Math.floor(ms / 60_000);
	const seconds = Math.round((ms % 60_000) / 1000);
	return `${minutes}m ${seconds}s`;
}

function formatCost(cost: number | undefined): string {
	if (cost === undefined || !Number.isFinite(cost)) return "cost unknown";
	if (cost === 0) return "$0.00";
	if (cost < 0.01) return `$${cost.toFixed(4)}`;
	return `$${cost.toFixed(2)}`;
}

/** Plain text comparison shown by the CLI and `/race` fallback. */
export function formatRaceResult(result: RaceRunResult): string[] {
	const lines: string[] = [`race ${result.runId} · ${result.task}`];
	for (const contender of result.contenders) {
		lines.push(
			`${contender.id} · ${contender.label} (${formatRaceModel(contender.model)}) · ${formatDuration(contender.durationMs)} · ${contender.testStatus} · ${formatCost(contender.cost)}`,
		);
		if (contender.error) {
			lines.push(`  error: ${contender.error.replace(/\s+/g, " ").slice(0, 200)}`);
			continue;
		}
		const changed = [
			...contender.changes.added.map((path) => `+${path}`),
			...contender.changes.modified.map((path) => `~${path}`),
			...contender.changes.deleted.map((path) => `-${path}`),
		];
		lines.push(`  changes: ${changed.length > 0 ? changed.join(", ") : "none"}`);
		lines.push(`  proof: ${contender.proof.replace(/\s+/g, " ").slice(0, 240)}`);
		lines.push(`  copy: ${contender.copyDir}`);
	}
	if (result.winner) {
		lines.push(
			`winner: ${result.winner}${result.winnerReason ? ` · ${result.winnerReason}` : ""}${result.loserDropped ? " · loser copy dropped" : result.warnings.length ? ` · ${result.warnings.join("; ")}` : ""}`,
		);
		if (result.keptCopyDir) lines.push(`kept: ${result.keptCopyDir}`);
	} else if (result.bothFailed) {
		lines.push(`result: both attempts failed proof${result.winnerReason ? ` · ${result.winnerReason}` : ""}`);
		for (const contender of result.contenders) lines.push(`kept ${contender.id}: ${contender.copyDir}`);
	}
	return lines;
}

export interface RunRaceOptions {
	cwd: string;
	task: string;
	models: RaceModelPair;
	runner: RaceRunner;
	signal?: AbortSignal;
	onLine?: (line: string) => void;
	/** Called after both runs finish. Return the winner, or undefined to keep both copies. */
	pickWinner?: (result: RaceRunResult) => Promise<"A" | "B" | undefined>;
	keepLoser?: boolean;
	runId?: string;
	/** Command to run in both copies after the task; defaults to the project verify command. */
	verifyCommand?: string;
}

async function runContender(options: {
	id: "A" | "B";
	model: RaceModelRef;
	copyDir: string;
	task: string;
	runner: RaceRunner;
	verifyCommand?: string;
	signal?: AbortSignal;
	onLine?: (line: string) => void;
}): Promise<RaceContender> {
	const before = snapshotTree(options.copyDir);
	const started = Date.now();
	let output: RaceRunOutput = {};
	let error: string | undefined;
	try {
		output =
			(await options.runner({
				task: options.task,
				copyDir: options.copyDir,
				model: options.model,
				contender: options.id,
				signal: options.signal,
				onLine: options.onLine,
			})) ?? {};
	} catch (caught) {
		error = caught instanceof Error ? caught.message : String(caught);
	}
	let testStatus: RaceContender["testStatus"] = error
		? "not-run"
		: (output.testStatus ?? (output.verdict === "VERIFIED" ? "passed" : output.verdict ? "failed" : "not-run"));
	let proof =
		output.proof ??
		(error
			? `run failed: ${error.replace(/\s+/g, " ").slice(0, 200)}`
			: output.testStatus === "not-run" || (!output.verdict && !output.proof)
				? "unverified — no check was run"
				: `verdict ${output.verdict ?? output.testStatus ?? "unverified"}`);
	if (options.verifyCommand && !error) {
		try {
			const checked = await runGoalVerifyCommand(options.verifyCommand, options.copyDir, options.signal);
			testStatus = checked.passed ? "passed" : "failed";
			proof = `${options.verifyCommand} -> exit ${checked.exitCode} (${checked.passed ? "passed" : "failed"})${checked.output ? ` · ${checked.output.replace(/\s+/g, " ").slice(0, 160)}` : ""}`;
			try {
				recordProofCommand(
					options.copyDir,
					options.verifyCommand,
					checked.output,
					checked.passed,
					checked.exitCode,
				);
			} catch {
				// Proof bookkeeping is best-effort.
			}
		} catch (caught) {
			testStatus = "failed";
			proof = `${options.verifyCommand} -> check could not run: ${caught instanceof Error ? caught.message : String(caught)}`;
		}
	}
	const durationMs = Date.now() - started;
	const after = snapshotTree(options.copyDir);
	const changes = diffSnapshots(before, after);
	const diffCount = changes.added.length + changes.modified.length + changes.deleted.length;
	return {
		id: options.id,
		label: options.id === "A" ? "current" : "challenger",
		model: options.model,
		copyDir: options.copyDir,
		durationMs,
		changes,
		testStatus,
		proof,
		diffCount,
		...(output.verdict ? { verdict: output.verdict } : {}),
		...(output.cost !== undefined ? { cost: output.cost } : {}),
		...(output.resultText ? { resultText: output.resultText } : {}),
		...(error ? { error } : {}),
	};
}

/** Pick a winner from proof first, then smaller diff. Both failed means no winner and both copies stay. */
async function pickRaceWinner(result: RaceRunResult, options: RunRaceOptions): Promise<"A" | "B" | undefined> {
	const [a, b] = result.contenders;
	const passedA = a.testStatus === "passed" && !a.error;
	const passedB = b.testStatus === "passed" && !b.error;
	if (passedA && !passedB) {
		result.winnerReason = `proof passed; B ${b.testStatus === "not-run" ? "had no check" : "failed proof"}`;
		return "A";
	}
	if (!passedA && passedB) {
		result.winnerReason = `proof passed; A ${a.testStatus === "not-run" ? "had no check" : "failed proof"}`;
		return "B";
	}
	if (!passedA && !passedB) {
		result.bothFailed = true;
		result.winnerReason = "both attempts failed proof; both copies are kept";
		return undefined;
	}
	const diffA = a.diffCount ?? a.changes.added.length + a.changes.modified.length + a.changes.deleted.length;
	const diffB = b.diffCount ?? b.changes.added.length + b.changes.modified.length + b.changes.deleted.length;
	if (diffA < diffB) {
		result.winnerReason = `both passed; A has the smaller diff (${diffA} vs ${diffB} files)`;
		return "A";
	}
	if (diffB < diffA) {
		result.winnerReason = `both passed; B has the smaller diff (${diffB} vs ${diffA} files)`;
		return "B";
	}
	const picked = options.pickWinner ? await options.pickWinner(result) : undefined;
	if (picked) {
		result.winnerReason = `both passed with the same diff size (${diffA} files); you picked ${picked}`;
		return picked;
	}
	result.winnerReason = `both passed with the same diff size (${diffA} files); kept A by default`;
	return "A";
}

/** Run a race: two isolated copies, one model each, proof check in both, then automatic winner. */
export async function runRace(options: RunRaceOptions): Promise<RaceRunResult> {
	const task = options.task.trim();
	if (!task) throw new RaceError("race task is empty");
	if (formatRaceModel(options.models.current) === formatRaceModel(options.models.second)) {
		throw new RaceUnavailableError("second model is the same as the current model; pick a different second model");
	}
	const baseDir = join(resolve(options.cwd), AUREL_DIR, "race");
	mkdirSync(baseDir, { recursive: true });
	ensureAurelIgnored(options.cwd);
	const runId = options.runId ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
	const dirA = join(baseDir, `${runId}-a`);
	const dirB = join(baseDir, `${runId}-b`);
	const verifyCommand = options.verifyCommand ?? resolveGoalVerifyCommand(options.cwd);
	try {
		createRaceCopy(options.cwd, dirA);
		createRaceCopy(options.cwd, dirB);
	} catch (error) {
		// No run should be wasted if copies cannot be made.
		try {
			rmSync(dirA, { recursive: true, force: true });
			rmSync(dirB, { recursive: true, force: true });
		} catch {
			// Ignore cleanup.
		}
		throw new RaceError(
			`could not create isolated race copies: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
	const startedAt = new Date().toISOString();
	let contenders: [RaceContender, RaceContender];
	try {
		contenders = await Promise.all([
			runContender({
				id: "A",
				model: options.models.current,
				copyDir: dirA,
				task,
				runner: options.runner,
				...(verifyCommand ? { verifyCommand } : {}),
				signal: options.signal,
				onLine: options.onLine,
			}),
			runContender({
				id: "B",
				model: options.models.second,
				copyDir: dirB,
				task,
				runner: options.runner,
				...(verifyCommand ? { verifyCommand } : {}),
				signal: options.signal,
				onLine: options.onLine,
			}),
		]);
	} catch (error) {
		throw new RaceError(`race failed: ${error instanceof Error ? error.message : String(error)}`);
	}
	const result: RaceRunResult = {
		task,
		runId,
		baseDir,
		startedAt,
		finishedAt: new Date().toISOString(),
		contenders,
		...(verifyCommand ? { verifyCommand } : {}),
		warnings: [],
	};
	const winner = await pickRaceWinner(result, options);
	if (winner && !options.keepLoser) {
		result.winner = winner;
		const loser = contenders.find((contender) => contender.id !== winner)!;
		const kept = contenders.find((contender) => contender.id === winner)!;
		try {
			rmSync(loser.copyDir, { recursive: true, force: true });
			result.loserDropped = true;
			result.keptCopyDir = kept.copyDir;
		} catch (error) {
			result.warnings.push(
				`could not drop ${loser.id} copy: ${error instanceof Error ? error.message : String(error)}`,
			);
			result.keptCopyDir = kept.copyDir;
		}
	}
	return result;
}
