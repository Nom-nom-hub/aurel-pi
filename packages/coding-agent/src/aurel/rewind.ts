/**
 * Rewind history. Every agent file change is stored as a step under `<project>/.aurel/rewind.json`,
 * including changes to the self folder. Commit steps let `/rewind` undo commits too. A backup ref
 * is created before every restore so nothing is lost. History survives restarts and is capped.
 */
import { execFileSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	statSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { AUREL_DIR, ensureAurelIgnored } from "./evidence.ts";

export const REWIND_JSON = "rewind.json";
export const MAX_REWIND_STEPS = 100;
export const MAX_REWIND_BYTES = 5 * 1024 * 1024;

export interface RewindProof {
	command: string;
	exitCode: number;
	passed: boolean;
	output?: string;
	at?: string;
}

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
	/** File changes are the default. Commit steps undo git commits. */
	kind?: "file" | "commit";
	proof?: RewindProof;
	headBefore?: string;
	commitBefore?: string;
	commitAfter?: string;
	message?: string;
	userEditNoted?: boolean;
}

export interface RewindState {
	nextId: number;
	steps: RewindStep[];
}

export interface RewindRestoreResult {
	restored: Array<{
		id: number;
		path: string;
		displayPath: string;
		action: "restored" | "deleted" | "kept-user-edit";
	}>;
	warnings: string[];
	removedSteps: number[];
	/** Backup ref (`refs/aurel/...`) in git, or a backup folder outside git. */
	backupRef?: string;
	backupCommit?: string;
	undoneCommits: string[];
}

export interface RewindPlan {
	target: number;
	steps: RewindStep[];
	files: Array<{ path: string; displayPath: string; action: "restore" | "delete" }>;
	commits: Array<{ id: number; message?: string; before?: string; after?: string }>;
	desiredCommit?: string;
}

export function rewindPath(cwd: string): string {
	return join(cwd, AUREL_DIR, REWIND_JSON);
}

export function createDiff(path: string, before: string | null, after: string | null): string {
	const oldLines = before === null ? [] : before.split(/\r?\n/);
	const newLines = after === null ? [] : after.split(/\r?\n/);
	const lines: string[] = [
		`--- ${before === null ? "/dev/null" : `a/${path}`}`,
		`+++ ${after === null ? "/dev/null" : `b/${path}`}`,
	];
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

function gitOutput(cwd: string, args: string[], env?: NodeJS.ProcessEnv): string | undefined {
	try {
		const output = execFileSync("git", args, {
			cwd,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
			timeout: 15_000,
			maxBuffer: 4 * 1024 * 1024,
			...(env ? { env } : {}),
		}).trim();
		return output || undefined;
	} catch {
		return undefined;
	}
}

function isGitRepo(cwd: string): boolean {
	return gitOutput(cwd, ["rev-parse", "--is-inside-work-tree"]) === "true";
}

export class RewindStore {
	readonly cwd: string;

	constructor(cwd: string) {
		this.cwd = resolve(cwd);
	}

	readState(): RewindState {
		try {
			const parsed = JSON.parse(readFileSync(rewindPath(this.cwd), "utf8")) as Partial<RewindState>;
			const steps = Array.isArray(parsed.steps)
				? parsed.steps.filter((step) => step && typeof step.path === "string")
				: [];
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

	maxStepId(): number {
		return this.listSteps().reduce((max, step) => Math.max(max, step.id), 0);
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
	recordChange(
		tool: string,
		filePath: string,
		before: string | null,
		after: string | null,
		proof?: RewindProof,
	): RewindStep {
		const path = isAbsolute(filePath) ? resolve(filePath) : resolve(this.cwd, filePath);
		const displayPath = this.displayPath(path);
		const state = this.readState();
		const head = isGitRepo(this.cwd) ? gitOutput(this.cwd, ["rev-parse", "HEAD"]) : undefined;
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
			...(head ? { headBefore: head } : {}),
			...(proof ? { proof } : {}),
		};
		state.nextId += 1;
		state.steps.push(step);
		this.writeState(state);
		return step;
	}

	/** Record a write/edit tool result from its arguments and post-execution content. */
	recordToolChange(
		tool: string,
		args: Record<string, unknown>,
		before: string | null,
		after: string | null,
	): RewindStep | undefined {
		const rawPath = args.path;
		if (typeof rawPath !== "string" || !rawPath.trim()) return undefined;
		if (before === after) return undefined;
		return this.recordChange(tool, rawPath, before, after);
	}

	/** Record a commit the agent made so `/rewind` can undo it. */
	recordCommit(message: string, proof?: RewindProof): RewindStep | undefined {
		if (!isGitRepo(this.cwd)) return undefined;
		const after = gitOutput(this.cwd, ["rev-parse", "HEAD"]);
		if (!after) return undefined;
		const state = this.readState();
		const lastCommit = [...state.steps].reverse().find((step) => step.kind === "commit");
		if (lastCommit?.commitAfter === after) return undefined;
		const before = gitOutput(this.cwd, ["rev-parse", "HEAD^"]);
		const short = after.slice(0, 10);
		const step: RewindStep = {
			id: state.nextId,
			timestamp: new Date().toISOString(),
			tool: "commit",
			kind: "commit",
			path: this.cwd,
			displayPath: `commit ${short}${message ? ` · ${message.replace(/\s+/g, " ").slice(0, 80)}` : ""}`,
			existedBefore: true,
			before: null,
			after: null,
			diff: "",
			commitAfter: after,
			...(before ? { commitBefore: before } : {}),
			...(message ? { message } : {}),
			...(proof ? { proof } : {}),
		};
		state.nextId += 1;
		state.steps.push(step);
		this.writeState(state);
		return step;
	}

	/** Attach a proof to file steps recorded after `afterId`. */
	annotateProofSince(afterId: number, proof: RewindProof): number {
		const state = this.readState();
		let count = 0;
		for (const step of state.steps) {
			if (step.id <= afterId || step.kind === "commit" || step.proof) continue;
			step.proof = { ...proof };
			count += 1;
		}
		if (count > 0) this.writeState(state);
		return count;
	}

	markUserEditNoted(id: number): void {
		const state = this.readState();
		const step = state.steps.find((item) => item.id === id);
		if (!step || step.userEditNoted) return;
		step.userEditNoted = true;
		this.writeState(state);
	}

	/** What a rewind to before `target` will undo, without changing anything. */
	planRewind(target: number): RewindPlan {
		const steps = this.listSteps();
		const selected = steps.filter((step) => step.id >= target);
		if (selected.length === 0) {
			const ids = steps.map((step) => step.id);
			const range = ids.length > 0 ? `${Math.min(...ids)}-${Math.max(...ids)}` : "none";
			throw new Error(`no rewind step ${target} (available steps: ${range})`);
		}
		const files = new Map<string, { path: string; displayPath: string; action: "restore" | "delete" }>();
		const commits: RewindPlan["commits"] = [];
		for (const step of selected) {
			if (step.kind === "commit") {
				commits.push({
					id: step.id,
					...(step.message ? { message: step.message } : {}),
					...(step.commitBefore ? { before: step.commitBefore } : {}),
					...(step.commitAfter ? { after: step.commitAfter } : {}),
				});
				continue;
			}
			if (!files.has(step.path)) {
				files.set(step.path, {
					path: step.path,
					displayPath: step.displayPath,
					action: step.before === null ? "delete" : "restore",
				});
			}
		}
		// The earliest commit step in the selection decides which commit to return to.
		const firstCommit = commits.find((commit) => commit.before);
		return {
			target,
			steps: selected,
			files: [...files.values()],
			commits,
			...(firstCommit?.before ? { desiredCommit: firstCommit.before } : {}),
		};
	}

	/** Create a backup ref (in git) or a backup folder (outside git) before restoring. */
	private createBackup(): { ref?: string; commit?: string; warnings: string[] } {
		const warnings: string[] = [];
		const stamp = `${new Date()
			.toISOString()
			.replace(/[-:.TZ]/g, "")
			.slice(0, 14)}-${Math.random().toString(36).slice(2, 6)}`;
		if (isGitRepo(this.cwd)) {
			const head = gitOutput(this.cwd, ["rev-parse", "HEAD"]);
			mkdirSync(join(this.cwd, AUREL_DIR), { recursive: true });
			const tempIndex = join(this.cwd, AUREL_DIR, `rewind-backup-${stamp}.index`);
			const env = { ...process.env, GIT_INDEX_FILE: tempIndex };
			try {
				if (head) gitOutput(this.cwd, ["read-tree", "HEAD"], env);
				gitOutput(this.cwd, ["add", "-A"], env);
				const tree = gitOutput(this.cwd, ["write-tree"], env);
				if (!tree) throw new Error("git write-tree failed");
				const message = `aurel rewind backup ${stamp}`;
				const commit = gitOutput(
					this.cwd,
					[
						"-c",
						"user.name=AUREL",
						"-c",
						"user.email=aurel@local",
						"commit-tree",
						tree,
						...(head ? ["-p", head] : []),
						"-m",
						message,
					],
					env,
				);
				if (!commit) throw new Error("git commit-tree failed");
				const ref = `refs/aurel/rewind-backup/${stamp}`;
				const updated = gitOutput(this.cwd, ["update-ref", ref, commit]);
				if (!updated && !gitOutput(this.cwd, ["show-ref", "--verify", ref]))
					throw new Error("git update-ref failed");
				return { ref, commit, warnings };
			} catch (error) {
				warnings.push(`could not create git backup ref: ${error instanceof Error ? error.message : String(error)}`);
			} finally {
				try {
					rmSync(tempIndex, { force: true });
				} catch {
					// Best-effort cleanup.
				}
			}
		}
		// Outside git: copy every file a rewind touches into .aurel/rewind-backups/<stamp>.
		const backupDir = join(this.cwd, AUREL_DIR, "rewind-backups", stamp);
		try {
			for (const step of this.listSteps()) {
				if (step.kind === "commit") continue;
				if (!existsSync(step.path) || !statSync(step.path).isFile()) continue;
				const target = join(backupDir, relative(this.cwd, step.path).replace(/^\.\./, "external"));
				mkdirSync(dirname(target), { recursive: true });
				copyFileSync(step.path, target);
			}
			return { ref: backupDir, warnings };
		} catch (error) {
			warnings.push(`could not create backup folder: ${error instanceof Error ? error.message : String(error)}`);
			return { warnings };
		}
	}

	/**
	 * Restore the project to before step `target`.
	 * File steps restore only files the agent touched. If the current file differs from the step's
	 * `after`, the user edited it in the meantime: keep the user's version and warn. Commit steps
	 * in the selection reset git to the commit before the first selected commit and use the backup
	 * ref to preserve anything that was in the working tree.
	 */
	restoreBefore(target: number): RewindRestoreResult {
		const state = this.readState();
		const steps = state.steps;
		const plan = this.planRewind(target);
		const selected = plan.steps;
		const backup = this.createBackup();
		const warnings = [...backup.warnings];
		const undoneCommits: string[] = [];
		const files = plan.files;

		const currentByPath = new Map<string, string | null>();
		for (const file of files) currentByPath.set(file.path, readTextOrNull(file.path));

		const restoreFiles = (force: boolean): { restored: RewindRestoreResult["restored"]; changed: string[] } => {
			const restored: RewindRestoreResult["restored"] = [];
			const changed: string[] = [];
			const latestAfter = new Map<string, string | null>();
			const firstStep = new Map<string, RewindStep>();
			for (const step of selected) {
				if (step.kind === "commit") continue;
				latestAfter.set(step.path, step.after);
				if (!firstStep.has(step.path)) firstStep.set(step.path, step);
			}
			for (const file of files) {
				const first = firstStep.get(file.path)!;
				const current = currentByPath.get(file.path) ?? null;
				const expected = latestAfter.get(file.path) ?? null;
				if (!force && current !== expected) {
					warnings.push(`${file.displayPath} has edits made after step ${first.id}; left untouched`);
					restored.push({
						id: first.id,
						path: file.path,
						displayPath: file.displayPath,
						action: "kept-user-edit",
					});
					continue;
				}
				if (first.before === null) {
					try {
						if (existsSync(file.path)) {
							unlinkSync(file.path);
							changed.push(file.path);
						}
					} catch {
						// Warned below if it still exists.
					}
					if (existsSync(file.path)) {
						warnings.push(`${file.displayPath} could not be deleted`);
						continue;
					}
					restored.push({ id: first.id, path: file.path, displayPath: file.displayPath, action: "deleted" });
				} else {
					mkdirSync(dirname(file.path), { recursive: true });
					writeFileSync(file.path, first.before, "utf8");
					changed.push(file.path);
					restored.push({ id: first.id, path: file.path, displayPath: file.displayPath, action: "restored" });
				}
			}
			return { restored, changed };
		};

		// Undo commits first so the tree is clean; the backup ref keeps every working-tree edit.
		if (plan.desiredCommit) {
			const reset = gitOutput(this.cwd, ["reset", "--hard", plan.desiredCommit]);
			if (reset === undefined && gitOutput(this.cwd, ["rev-parse", "HEAD"]) !== plan.desiredCommit) {
				throw new Error(`could not reset git to ${plan.desiredCommit.slice(0, 10)}; nothing was changed`);
			}
			for (const commit of plan.commits) {
				if (commit.after) undoneCommits.push(commit.after);
			}
		}

		let restored: RewindRestoreResult["restored"];
		let changed: string[] = [];
		try {
			const result = restoreFiles(Boolean(plan.desiredCommit));
			restored = result.restored;
			changed = result.changed;
		} catch (error) {
			// Put back any files already written so a failure never leaves a half state.
			for (const path of changed) {
				const original = currentByPath.get(path) ?? null;
				try {
					if (original === null) {
						if (existsSync(path)) unlinkSync(path);
					} else {
						mkdirSync(dirname(path), { recursive: true });
						writeFileSync(path, original, "utf8");
					}
				} catch {
					// Best-effort rollback.
				}
			}
			if (plan.desiredCommit && backup.commit) {
				gitOutput(this.cwd, ["reset", "--hard", backup.commit]);
			}
			throw error;
		}

		const removedIds = new Set(selected.map((step) => step.id));
		this.writeState({ nextId: state.nextId, steps: steps.filter((step) => !removedIds.has(step.id)) });
		return {
			restored,
			warnings,
			removedSteps: [...removedIds],
			...(backup.ref ? { backupRef: backup.ref } : {}),
			...(backup.commit ? { backupCommit: backup.commit } : {}),
			undoneCommits,
		};
	}

	/** Undo the last N steps, including commit steps, back to before the oldest one. */
	restoreLast(count: number): RewindRestoreResult {
		if (!Number.isInteger(count) || count < 1) throw new Error("usage: /rewind last <number>");
		const steps = this.listSteps();
		if (steps.length === 0)
			throw new Error("no rewind steps yet. the agent has not run commit or changed any files.");
		const target = steps[Math.max(0, steps.length - count)]!.id;
		return this.restoreBefore(target);
	}

	renderListText(): string {
		const steps = this.listSteps();
		if (steps.length === 0) return "no rewind steps yet. the agent has not changed any files.";
		const lines = ["rewind steps (newest last)"];
		for (const step of steps) {
			const time = step.timestamp.replace("T", " ").slice(0, 19);
			if (step.kind === "commit") {
				lines.push(`  ${String(step.id).padStart(3, " ")}  ${step.displayPath}  ${time}  commit`);
			} else {
				lines.push(
					`  ${String(step.id).padStart(3, " ")}  ${step.displayPath}  ${step.tool}  ${time}  ${step.existedBefore ? "edited" : "created"}`,
				);
			}
			if (step.proof) {
				lines.push(
					`       proof: ${step.proof.command} -> exit ${step.proof.exitCode} (${step.proof.passed ? "passed" : "failed"})`,
				);
			}
		}
		lines.push(`run /rewind <step> or /rewind last <n> to go back.`);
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
