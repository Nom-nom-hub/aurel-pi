/**
 * Rewind history. Every agent file change is stored as a step under `<project>/.aurel/rewind.json`,
 * including changes to the self folder. History survives restarts and is capped.
 */
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { AUREL_DIR, ensureAurelIgnored } from "./evidence.ts";

export const REWIND_JSON = "rewind.json";
export const MAX_REWIND_STEPS = 100;
export const MAX_REWIND_BYTES = 5 * 1024 * 1024;

export interface RewindStep {
	id: number;
	timestamp: string;
	tool: string;
	path: string;
	displayPath: string;
	existedBefore: boolean;
	before: string | null;
	after: string | null;
	diff: string;
}

export interface RewindState {
	nextId: number;
	steps: RewindStep[];
}

export interface RewindRestoreResult {
	restored: Array<{ id: number; path: string; displayPath: string; action: "restored" | "deleted" | "kept-user-edit" }>;
	warnings: string[];
	removedSteps: number[];
}

export function rewindPath(cwd: string): string {
	return join(cwd, AUREL_DIR, REWIND_JSON);
}

export function createDiff(path: string, before: string | null, after: string | null): string {
	const oldLines = before === null ? [] : before.split(/\r?\n/);
	const newLines = after === null ? [] : after.split(/\r?\n/);
	const lines: string[] = [`--- ${before === null ? "/dev/null" : `a/${path}`}`, `+++ ${after === null ? "/dev/null" : `b/${path}`}`];
	const max = Math.max(oldLines.length, newLines.length);
	const context = 2;
	const changed: number[] = [];
	for (let i = 0; i < max; i++) {
		if ((oldLines[i] ?? "") !== (newLines[i] ?? "")) changed.push(i);
	}
	if (changed.length === 0) return lines.join("\n");
	const keep = new Set<number>();
	for (const index of changed) {
		for (let i = index - context; i <= index + context; i++) {
			if (i >= 0 && i < max) keep.add(i);
		}
	}
	let pointer = 0;
	for (let i = 0; i < max; i++) {
		if (!keep.has(i)) continue;
		if (i !== pointer && pointer !== 0) lines.push("...");
		const oldLine = oldLines[i];
		const newLine = newLines[i];
		if (oldLine === newLine) {
			lines.push(` ${oldLine ?? ""}`);
		} else {
			if (oldLine !== undefined) lines.push(`-${oldLine}`);
			if (newLine !== undefined) lines.push(`+${newLine}`);
		}
		pointer = i + 1;
	}
	return lines.join("\n");
}

function lineOfChange(before: string | null, after: string | null): number {
	if (before === null || after === null) return 1;
	const oldLines = before.split(/\r?\n/);
	const newLines = after.split(/\r?\n/);
	const max = Math.max(oldLines.length, newLines.length);
	for (let i = 0; i < max; i++) {
		if ((oldLines[i] ?? "") !== (newLines[i] ?? "")) return i + 1;
	}
	return 1;
}

export class RewindStore {
	readonly cwd: string;

	constructor(cwd: string) {
		this.cwd = resolve(cwd);
	}

	readState(): RewindState {
		try {
			const parsed = JSON.parse(readFileSync(rewindPath(this.cwd), "utf8")) as Partial<RewindState>;
			const steps = Array.isArray(parsed.steps) ? parsed.steps.filter((step) => step && typeof step.path === "string") : [];
			const maxId = steps.reduce((max, step) => Math.max(max, Number(step.id) || 0), 0);
			return { nextId: Math.max(Number(parsed.nextId) || 1, maxId + 1), steps };
		} catch {
			return { nextId: 1, steps: [] };
		}
	}

	private writeState(state: RewindState): void {
		mkdirSync(join(this.cwd, AUREL_DIR), { recursive: true });
		ensureAurelIgnored(this.cwd);
		let steps = state.steps;
		// Cap count and size, dropping the oldest steps first.
		while (steps.length > MAX_REWIND_STEPS) steps = steps.slice(1);
		let serialized = `${JSON.stringify({ nextId: state.nextId, steps }, null, 2)}\n`;
		while (steps.length > 1 && Buffer.byteLength(serialized, "utf8") > MAX_REWIND_BYTES) {
			steps = steps.slice(1);
			serialized = `${JSON.stringify({ nextId: state.nextId, steps }, null, 2)}\n`;
		}
		writeFileSync(rewindPath(this.cwd), serialized, "utf8");
	}

	listSteps(): RewindStep[] {
		return this.readState().steps;
	}

	displayPath(path: string): string {
		const abs = resolve(path);
		const rel = relative(this.cwd, abs);
		if (rel && !rel.startsWith("..") && !isAbsolute(rel)) return rel.replace(/\\/g, "/");
		const home = homeDir();
		if (home && abs.startsWith(home)) return `~${abs.slice(home.length).replace(/\\/g, "/")}`;
		return basename(abs);
	}

	/** Record an agent file change. `before` is null when the file did not exist before. */
	recordChange(tool: string, filePath: string, before: string | null, after: string | null): RewindStep {
		const path = isAbsolute(filePath) ? resolve(filePath) : resolve(this.cwd, filePath);
		const displayPath = this.displayPath(path);
		const state = this.readState();
		const step: RewindStep = {
			id: state.nextId,
			timestamp: new Date().toISOString(),
			tool,
			path,
			displayPath,
			existedBefore: before !== null,
			before,
			after,
			diff: createDiff(displayPath, before, after),
		};
		state.nextId += 1;
		state.steps.push(step);
		this.writeState(state);
		return step;
	}

	/** Record a write/edit tool result from its arguments and post-execution content. */
	recordToolChange(tool: string, args: Record<string, unknown>, before: string | null, after: string | null): RewindStep | undefined {
		const rawPath = args.path;
		if (typeof rawPath !== "string" || !rawPath.trim()) return undefined;
		if (before === after) return undefined;
		return this.recordChange(tool, rawPath, before, after);
	}

	/**
	 * Restore the project to before step `target`.
	 * Only files the agent touched are changed. If the current file differs from the step's `after`,
	 * the user edited it in the meantime: keep the user's version and warn.
	 */
	restoreBefore(target: number): RewindRestoreResult {
		const state = this.readState();
		const steps = state.steps;
		const selected = steps.filter((step) => step.id >= target);
		if (selected.length === 0) {
			const ids = steps.map((step) => step.id);
			const range = ids.length > 0 ? `${Math.min(...ids)}-${Math.max(...ids)}` : "none";
			throw new Error(`no rewind step ${target} (available steps: ${range})`);
		}
		// Build the earliest before-state for every touched file from the selected steps, in order.
		const earliest = new Map<string, { step: RewindStep; before: string | null }>();
		for (const step of selected) {
			if (!earliest.has(step.path)) earliest.set(step.path, { step, before: step.before });
		}
		const currentByPath = new Map<string, string | null>();
		for (const step of selected) {
			const current = readTextOrNull(step.path);
			currentByPath.set(step.path, current);
		}
		// The newest selected step's `after` is what the agent left. If it matches current (or a later
		// step in the selection matches), it is safe to undo even if several steps touched one file.
		const latestAfter = new Map<string, string | null>();
		for (const step of selected) latestAfter.set(step.path, step.after);
		const restored: RewindRestoreResult["restored"] = [];
		const warnings: string[] = [];
		for (const [path, first] of earliest) {
			const current = currentByPath.get(path) ?? null;
			const expected = latestAfter.get(path) ?? null;
			const display = first.step.displayPath;
			if (current !== expected) {
				warnings.push(`${display} has edits made after step ${first.step.id}; left untouched`);
				restored.push({ id: first.step.id, path, displayPath: display, action: "kept-user-edit" });
				continue;
			}
			if (first.before === null) {
									try {
						if (existsSync(path)) unlinkSync(path);
					} catch {
					// File could not be removed; warn below if it still exists.
				}
				if (existsSync(path)) {
					warnings.push(`${display} could not be deleted`);
					continue;
				}
				restored.push({ id: first.step.id, path, displayPath: display, action: "deleted" });
			} else {
				mkdirSync(dirname(path), { recursive: true });
				writeFileSync(path, first.before, "utf8");
				restored.push({ id: first.step.id, path, displayPath: display, action: "restored" });
			}
		}
		const removedIds = new Set(selected.map((step) => step.id));
		this.writeState({ nextId: state.nextId, steps: steps.filter((step) => !removedIds.has(step.id)) });
		return { restored, warnings, removedSteps: [...removedIds] };
	}

	renderListText(): string {
		const steps = this.listSteps();
		if (steps.length === 0) return "no rewind steps yet. the agent has not changed any files.";
		const lines = ["rewind steps (newest last)"];
		for (const step of steps) {
			const time = step.timestamp.replace("T", " ").slice(0, 19);
			lines.push(`  ${String(step.id).padStart(3, " ")}  ${step.displayPath}  ${step.tool}  ${time}  ${step.existedBefore ? "edited" : "created"}`);
		}
		lines.push(`run /rewind <step> to go back to before that step.`);
		return lines.join("\n");
	}
}

function readTextOrNull(path: string): string | null {
	try {
		if (!existsSync(path)) return null;
		if (statSync(path).isDirectory()) return null;
		return readFileSync(path, "utf8");
	} catch {
		return null;
	}
}

function homeDir(): string | undefined {
	return process.env.HOME || process.env.USERPROFILE || undefined;
}

/** First changed line of a write/edit operation, as recorded for proof. */
export function firstChangedLine(before: string | null, after: string | null): number {
	return lineOfChange(before, after);
}
