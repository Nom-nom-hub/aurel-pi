/** Overnight goal builder: small steps, a real check after each step, commits only passing steps, and a morning report. */
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Model } from "@earendil-works/pi-ai/compat";
import type { ModelRuntime } from "../core/model-runtime.ts";
import { scrubSecrets } from "../utils/secret-scrubber.ts";
import { getShellEnv } from "../utils/shell.ts";
import {
	type BrakeKind,
	type BrakeLimits,
	type BrakeUsage,
	formatBrakeStatus,
	normalizeBrakeLimits,
	RunBrakes,
} from "./brakes.ts";
import { AUREL_DIR, ensureAurelIgnored } from "./evidence.ts";
import { completeText, stripCodeFence } from "./headless.ts";
import { recordProofCommand } from "./proof.ts";
import { reviewBlockMessage, runReview } from "./review.ts";
import { RewindStore } from "./rewind.ts";

const execFileAsync = promisify(execFile);

export const GOAL_REPORT_MD = "goal-report.md";
export const GOAL_MAX_PLAN_STEPS = 12;
export const GOAL_DEFAULT_VERIFY_TIMEOUT_MS = 10 * 60_000;

export type GoalStopReason =
	| "complete"
	| "step-cap"
	| "time-cap"
	| "token-cap"
	| "cost-cap"
	| "failed-step"
	| "aborted"
	| "error";

export type GoalStepStatus = "done" | "failed" | "stopped";

export interface GoalStepProof {
	command: string;
	exitCode: number;
	passed: boolean;
	output: string;
	durationMs: number;
	attempt: number;
	at: string;
}

export interface GoalStepRecord {
	index: number;
	step: string;
	status: GoalStepStatus;
	attempts: number;
	proofs: GoalStepProof[];
	commit?: string;
	note?: string;
}

export interface GoalFailedStep {
	index: number;
	step: string;
	attempts: number;
	reason: string;
	proofs: GoalStepProof[];
}

export interface GoalReport {
	goal: string;
	startedAt: string;
	endedAt: string;
	status: "complete" | "stopped";
	stopReason: GoalStopReason;
	verifyCommand: string;
	limits: BrakeLimits;
	usage: {
		steps: number;
		minutes: number;
		tokens: number;
		cost: number;
	};
	/** Steps that passed their check. */
	stepsDone: GoalStepRecord[];
	/** Every attempted step in order, including failed or stopped ones. */
	steps: GoalStepRecord[];
	failed: GoalFailedStep[];
	/** Work that was not finished when the run stopped. */
	left: string[];
	reportPath: string;
}

export interface GoalStepExecution {
	text?: string;
	denied?: string[];
}

export interface GoalStepContext {
	goal: string;
	cwd: string;
	step: string;
	index: number;
	total: number;
	attempt: number;
	previousFailure?: GoalStepProof;
	verifyCommand: string;
	signal: AbortSignal;
	/** Report token and cost usage while the step runs so caps can stop it mid-step. */
	reportUsage: (usage: BrakeUsage) => void;
}

export type GoalStepRunner = (context: GoalStepContext) => Promise<GoalStepExecution | undefined>;

export interface GoalVerifyResult {
	command: string;
	exitCode: number;
	passed: boolean;
	output: string;
	durationMs: number;
}

export type GoalVerifyRunner = (command: string, cwd: string, signal?: AbortSignal) => Promise<GoalVerifyResult>;

export interface GoalCommitResult {
	ok: boolean;
	hash?: string;
	message?: string;
	/** True when there is no git repository or nothing to commit. */
	skipped?: boolean;
}

export type GoalCommitRunner = (message: string, cwd: string) => Promise<GoalCommitResult>;

export interface GoalRunOptions {
	goal: string;
	cwd: string;
	plan: string[];
	verifyCommand: string;
	maxSteps?: number;
	maxMinutes?: number;
	maxTokens?: number;
	maxCost?: number;
	runStep: GoalStepRunner;
	runVerify: GoalVerifyRunner;
	commit?: GoalCommitRunner;
	now?: () => number;
	signal?: AbortSignal;
	onLine?: (line: string) => void;
	onUpdate?: (report: GoalReport) => void;
	writeReport?: boolean;
}

function clip(text: string, limit = 2_000): string {
	const clean = scrubSecrets(text).trim();
	if (clean.length <= limit) return clean;
	return `${clean.slice(0, limit)}\n[truncated ${clean.length - limit} characters]`;
}

function stopReasonForKind(kind: BrakeKind): GoalStopReason {
	if (kind === "steps") return "step-cap";
	if (kind === "minutes") return "time-cap";
	if (kind === "tokens") return "token-cap";
	return "cost-cap";
}

/** Parse a planner reply into an ordered list of small steps. */
export function parseGoalPlan(text: string, goal: string): string[] {
	const cleaned = stripCodeFence(text);
	const steps: string[] = [];
	for (const rawLine of cleaned.replace(/\r\n/g, "\n").split("\n")) {
		const match = rawLine.match(/^\s*(?:\d+[.)]|[-*])\s+(.+)$/);
		if (!match) continue;
		const step = match[1]!.replace(/\s+/g, " ").trim();
		if (!step) continue;
		if (/\b(?:step|steps|plan)\s*:\s*$/i.test(step)) continue;
		if (steps.includes(step)) continue;
		steps.push(step);
		if (steps.length >= GOAL_MAX_PLAN_STEPS) break;
	}
	return steps.length > 0 ? steps : [goal.trim()];
}

const GOAL_PLAN_SYSTEM_PROMPT = `You plan an overnight coding job for AUREL. Break the goal into 2 to 8 small, ordered steps.
Each step must leave the project in a state that can be checked. Reply only with numbered lines:
1. <one small step>
2. <next small step>`;

/** Ask the model for a short ordered plan. Falls back to one step named after the goal. */
export async function createGoalPlan(options: {
	goal: string;
	model: Model<any>;
	modelRuntime: ModelRuntime;
	signal?: AbortSignal;
}): Promise<string[]> {
	try {
		const text = await completeText({
			model: options.model,
			modelRuntime: options.modelRuntime,
			systemPrompt: GOAL_PLAN_SYSTEM_PROMPT,
			userPrompt: `Goal:\n${options.goal}`,
			signal: options.signal,
		});
		return parseGoalPlan(text, options.goal);
	} catch {
		return [options.goal.trim()];
	}
}

/** Prompt for one small step. The step must not commit; the builder commits only after the check passes. */
export function buildGoalStepPrompt(context: GoalStepContext): string {
	const lines = [
		`Goal: ${context.goal}`,
		`Step ${context.index + 1} of ${context.total}: ${context.step}`,
		"",
		"Work on only this step. Make the smallest change that completes it. Do not run git commit.",
		`When you stop, the builder will run this check: ${context.verifyCommand}`,
		"The step counts as done only when that check exits 0.",
	];
	if (context.previousFailure) {
		lines.push(
			"",
			`Your last attempt failed this check (exit ${context.previousFailure.exitCode}). Fix it in this one retry.`,
			"Check output:",
			context.previousFailure.output.slice(0, 1_500) || "(no output)",
		);
	}
	lines.push("", "Reply with one short line saying what changed.");
	return lines.join("\n");
}

/** Run one shell command through the platform shell and return its exit code and output. */
export async function runPositionalShellCommand(
	command: string,
	cwd: string,
	options: { signal?: AbortSignal; timeoutMs?: number; env?: NodeJS.ProcessEnv } = {},
): Promise<{ exitCode: number; output: string; durationMs: number }> {
	const started = Date.now();
	const platform = process.platform;
	const file = platform === "win32" ? process.env.ComSpec || "cmd.exe" : "bash";
	const args = platform === "win32" ? ["/d", "/s", "/c", command] : ["-lc", command];
	try {
		const result = await execFileAsync(file, args, {
			cwd,
			timeout: options.timeoutMs ?? GOAL_DEFAULT_VERIFY_TIMEOUT_MS,
			maxBuffer: 8 * 1024 * 1024,
			signal: options.signal,
			env: options.env ?? getShellEnv(),
		});
		return {
			exitCode: 0,
			output: scrubSecrets(`${String(result.stdout ?? "")}${result.stderr ? `\n${result.stderr}` : ""}`).trim(),
			durationMs: Date.now() - started,
		};
	} catch (error: any) {
		const stdout = String(error?.stdout ?? "");
		const stderr = String(error?.stderr ?? error?.message ?? String(error));
		const exitCode = typeof error?.code === "number" ? error.code : 1;
		const timedOut = error?.killed || error?.signal === "SIGTERM";
		return {
			exitCode,
			output: scrubSecrets(
				`${stdout}${stdout && stderr ? "\n" : ""}${stderr}${timedOut ? "\n(timeout)" : ""}`,
			).trim(),
			durationMs: Date.now() - started,
		};
	}
}

/** Default check runner for goal steps and unused-parameter-tolerant tests. */
export async function runGoalVerifyCommand(
	command: string,
	cwd: string,
	signal?: AbortSignal,
): Promise<GoalVerifyResult> {
	const result = await runPositionalShellCommand(command, cwd, { signal });
	return {
		command,
		exitCode: result.exitCode,
		passed: result.exitCode === 0,
		output: result.output,
		durationMs: result.durationMs,
	};
}

async function git(cwd: string, args: string[]): Promise<{ ok: boolean; output: string }> {
	try {
		const result = await execFileAsync("git", args, { cwd, timeout: 20_000, maxBuffer: 4 * 1024 * 1024 });
		return { ok: true, output: `${String(result.stdout ?? "")}${result.stderr ? String(result.stderr) : ""}`.trim() };
	} catch (error: any) {
		return {
			ok: false,
			output: `${String(error?.stdout ?? "")}${String(error?.stderr ?? error?.message ?? "")}`.trim(),
		};
	}
}

/** Stage the working tree and commit it with the supplied message. Never makes an empty commit. */
export async function commitGoalStep(message: string, cwd: string): Promise<GoalCommitResult> {
	ensureAurelIgnored(cwd);
	const inside = await git(cwd, ["rev-parse", "--is-inside-work-tree"]);
	if (!inside.ok || inside.output.trim() !== "true") {
		return {
			ok: false,
			skipped: true,
			message: "not a git repository; the passing step is kept in the working tree",
		};
	}
	const add = await git(cwd, ["add", "-A"]);
	if (!add.ok) return { ok: false, message: `git add failed: ${add.output || "unknown error"}` };
	const review = await runReview({ cwd });
	if (review.blocked) {
		return { ok: false, message: `${reviewBlockMessage(review)} Fix the blocker, then run /goal continue.` };
	}
	const staged = await git(cwd, ["diff", "--cached", "--name-only"]);
	if (!staged.ok) return { ok: false, message: `git diff failed: ${staged.output || "unknown error"}` };
	if (!staged.output.trim()) return { ok: true, skipped: true, message: "no file changes to commit" };
	const committed = await git(cwd, ["commit", "-m", message]);
	if (!committed.ok) return { ok: false, message: `git commit failed: ${committed.output || "unknown error"}` };
	const hash = await git(cwd, ["rev-parse", "--short", "HEAD"]);
	return { ok: true, ...(hash.ok && hash.output.trim() ? { hash: hash.output.trim() } : {}), message: "committed" };
}

export function goalReportPath(cwd: string): string {
	return join(cwd, AUREL_DIR, GOAL_REPORT_MD);
}

function formatReportTime(iso: string): string {
	return iso.replace("T", " ").replace(/\.\d+Z$/, " UTC");
}

/** Markdown morning report: goal, steps done, proof for each step, what failed, what is left. */
export function renderGoalReport(report: GoalReport): string {
	const lines: string[] = ["# Goal report", ""];
	lines.push(`- Goal: ${report.goal}`);
	lines.push(`- Started: ${formatReportTime(report.startedAt)}`);
	lines.push(`- Ended: ${formatReportTime(report.endedAt)}`);
	lines.push(`- Status: **${report.status}**`);
	lines.push(`- Stop reason: ${report.stopReason}`);
	lines.push(`- Check command: \`${report.verifyCommand}\``);
	lines.push(
		`- Caps: steps ${report.limits.maxSteps || "off"}, minutes ${report.limits.maxMinutes || "off"}, tokens ${report.limits.maxTokens || "off"}, cost ${report.limits.maxCost ? `$${report.limits.maxCost}` : "off"}`,
	);
	lines.push(
		`- Used: ${report.usage.steps} steps, ${report.usage.minutes} min, ${Math.round(report.usage.tokens)} tokens, $${report.usage.cost.toFixed(4)}`,
	);
	lines.push(`- Report: \`.aurel/${GOAL_REPORT_MD}\``);
	lines.push("");
	lines.push("## Steps done");
	lines.push("");
	if (report.stepsDone.length === 0) {
		lines.push("- none");
	} else {
		for (const step of report.stepsDone) {
			lines.push(`### ${step.index + 1}. ${step.step}`);
			lines.push("");
			lines.push(`- Status: done`);
			if (step.commit) lines.push(`- Commit: \`${step.commit}\``);
			else lines.push(`- Commit: none${step.note ? ` (${step.note})` : ""}`);
			for (const proof of step.proofs) {
				lines.push(
					`- Proof (attempt ${proof.attempt}): \`${proof.command}\` -> exit ${proof.exitCode} (${proof.passed ? "passed" : "failed"}) in ${(proof.durationMs / 1000).toFixed(1)}s`,
				);
				if (proof.output) {
					for (const outLine of proof.output.split(/\r?\n/).slice(-8)) lines.push(`  > ${outLine}`);
				}
			}
			lines.push("");
		}
	}
	lines.push("## What failed");
	lines.push("");
	if (report.failed.length === 0) {
		lines.push("- none");
	} else {
		for (const failure of report.failed) {
			lines.push(
				`- Step ${failure.index + 1}: ${failure.step} — ${failure.reason} after ${failure.attempts} ${failure.attempts === 1 ? "attempt" : "attempts"}. Changes are kept in the working tree, not committed.`,
			);
			const last = failure.proofs[failure.proofs.length - 1];
			if (last) {
				lines.push(`  - Last proof: \`${last.command}\` -> exit ${last.exitCode}`);
				if (last.output) {
					for (const outLine of last.output.split(/\r?\n/).slice(-5)) lines.push(`    > ${outLine}`);
				}
			}
		}
	}
	lines.push("");
	lines.push("## What is left");
	lines.push("");
	if (report.left.length === 0) {
		lines.push("- nothing");
	} else {
		for (const item of report.left) lines.push(`- ${item}`);
	}
	for (const step of report.steps.filter((entry) => entry.status === "stopped")) {
		if (!report.left.includes(step.step)) continue;
		if (step.note) lines.push(`  - Step ${step.index + 1} note: ${step.note}`);
	}
	if (report.stopReason === "failed-step" || report.stopReason === "aborted") {
		lines.push("- uncommitted changes from the unfinished step stay in the working tree");
	}
	return `${lines.join("\n")}\n`;
}

export function writeGoalReport(cwd: string, report: GoalReport): GoalReport {
	mkdirSync(join(cwd, AUREL_DIR), { recursive: true });
	ensureAurelIgnored(cwd);
	writeFileSync(goalReportPath(cwd), renderGoalReport(report), "utf8");
	return report;
}

function linkAbort(controller: AbortController, outer?: AbortSignal): () => void {
	if (!outer) return () => {};
	if (outer.aborted) {
		controller.abort();
		return () => {};
	}
	const onAbort = () => controller.abort();
	outer.addEventListener("abort", onAbort, { once: true });
	return () => outer.removeEventListener("abort", onAbort);
}

/** Run a goal until complete, a cap is hit, a step fails after one retry, or aborted. */
export async function runGoal(options: GoalRunOptions): Promise<GoalReport> {
	const goal = options.goal.trim();
	if (!goal) throw new Error("goal is empty");
	const now = options.now ?? (() => Date.now());
	const plan = options.plan.map((step) => step.trim()).filter(Boolean);
	if (plan.length === 0) plan.push(goal);
	const limits = normalizeBrakeLimits({
		maxSteps: options.maxSteps,
		maxMinutes: options.maxMinutes,
		maxTokens: options.maxTokens,
		maxCost: options.maxCost,
	});
	const brakes = new RunBrakes(limits, { now });
	const startedAt = new Date(brakes.startedAt).toISOString();
	const steps: GoalStepRecord[] = [];
	const failed: GoalFailedStep[] = [];
	let stopReason: GoalStopReason = "complete";
	let left: string[] = [];
	let report: GoalReport;

	const emitLine = (line: string) => options.onLine?.(line);
	const buildReport = (): GoalReport => {
		const endedAt = new Date(now()).toISOString();
		const snapshot = brakes.snapshot(now());
		report = {
			goal,
			startedAt,
			endedAt,
			status: stopReason === "complete" ? "complete" : "stopped",
			stopReason,
			verifyCommand: options.verifyCommand,
			limits,
			usage: {
				steps: snapshot.steps,
				minutes: Math.floor(snapshot.elapsedMs / 60_000),
				tokens: snapshot.tokens,
				cost: snapshot.cost,
			},
			stepsDone: steps.filter((step) => step.status === "done"),
			steps,
			failed,
			left,
			reportPath: join(AUREL_DIR, GOAL_REPORT_MD),
		};
		if (options.writeReport !== false) writeGoalReport(options.cwd, report);
		return report;
	};

	const checkpoint = () => {
		const current = buildReport();
		options.onUpdate?.(current);
		return current;
	};

	emitLine(`goal: ${goal}`);
	emitLine(`plan: ${plan.length} ${plan.length === 1 ? "step" : "steps"} · check: ${options.verifyCommand}`);

	for (let index = 0; index < plan.length; index++) {
		const step = plan[index]!;
		const cap = brakes.check(now());
		if (cap) {
			stopReason = stopReasonForKind(cap);
			left = plan.slice(index);
			emitLine(brakes.stopLine(now()) ?? `goal stopped: ${stopReason}`);
			break;
		}
		if (options.signal?.aborted) {
			stopReason = "aborted";
			left = plan.slice(index);
			emitLine("goal stopped: aborted");
			break;
		}

		brakes.addStep(1);
		const rewindStore = new RewindStore(options.cwd);
		const rewindStart = rewindStore.maxStepId();
		const proofs: GoalStepProof[] = [];
		let stepDone = false;
		let stoppedByCap: BrakeKind | undefined;
		let stoppedByAbort = false;
		let note: string | undefined;
		const denied: string[] = [];

		for (let attempt = 1; attempt <= 2; attempt++) {
			const controller = new AbortController();
			const unlink = linkAbort(controller, options.signal);
			let timer: ReturnType<typeof setTimeout> | undefined;
			if (limits.maxMinutes > 0) {
				const remaining = limits.maxMinutes * 60_000 - brakes.elapsedMs(now());
				timer = setTimeout(
					() => {
						brakes.hit = "minutes";
						controller.abort();
					},
					Math.max(0, remaining),
				);
				timer.unref?.();
			}
			const previousFailure = proofs[proofs.length - 1];
			try {
				const execution = await options.runStep({
					goal,
					cwd: options.cwd,
					step,
					index,
					total: plan.length,
					attempt,
					...(previousFailure ? { previousFailure } : {}),
					verifyCommand: options.verifyCommand,
					signal: controller.signal,
					reportUsage: (usage) => {
						brakes.addUsage(usage);
						const hit = brakes.check(now());
						if (hit && !controller.signal.aborted) controller.abort();
					},
				});
				if (execution?.denied?.length) denied.push(...execution.denied);
			} catch (error) {
				note = `step run failed: ${error instanceof Error ? error.message : String(error)}`;
			} finally {
				if (timer) clearTimeout(timer);
				unlink();
			}
			if (brakes.hit) {
				stoppedByCap = brakes.hit;
				break;
			}
			if (options.signal?.aborted) {
				stoppedByAbort = true;
				break;
			}

			let verification: GoalVerifyResult;
			try {
				verification = await options.runVerify(options.verifyCommand, options.cwd, options.signal);
			} catch (error) {
				verification = {
					command: options.verifyCommand,
					exitCode: 1,
					passed: false,
					output: `check could not run: ${error instanceof Error ? error.message : String(error)}`,
					durationMs: 0,
				};
			}
			const proof: GoalStepProof = {
				command: verification.command || options.verifyCommand,
				exitCode: verification.exitCode,
				passed: verification.passed && verification.exitCode === 0,
				output: clip(verification.output),
				durationMs: verification.durationMs,
				attempt,
				at: new Date(now()).toISOString(),
			};
			proofs.push(proof);
			try {
				recordProofCommand(options.cwd, proof.command, proof.output, proof.passed, proof.exitCode);
				rewindStore.annotateProofSince(rewindStart, {
					command: proof.command,
					exitCode: proof.exitCode,
					passed: proof.passed,
					output: proof.output.slice(0, 200),
					at: proof.at,
				});
			} catch {
				// Proof bookkeeping is best-effort.
			}
			if (proof.passed) {
				stepDone = true;
				break;
			}
			if (attempt === 2) break;
			emitLine(`step ${index + 1}/${plan.length} failed check (attempt ${attempt}); trying one fix`);
			const capAfterFail = brakes.check(now());
			if (capAfterFail) {
				stoppedByCap = capAfterFail;
				break;
			}
		}

		if (stepDone) {
			let commitHash: string | undefined;
			let commitNote: string | undefined;
			if (options.commit) {
				const message = `goal: step ${index + 1} - ${step}`.replace(/\s+/g, " ").slice(0, 72);
				try {
					const committed = await options.commit(message, options.cwd);
					if (committed.ok && !committed.skipped && committed.hash) {
						commitHash = committed.hash;
						const latestProof = proofs[proofs.length - 1];
						try {
							rewindStore.recordCommit(
								message,
								latestProof
									? {
											command: latestProof.command,
											exitCode: latestProof.exitCode,
											passed: latestProof.passed,
											output: latestProof.output.slice(0, 200),
											at: latestProof.at,
										}
									: undefined,
							);
						} catch {
							// Rewind bookkeeping is best-effort.
						}
					}
					if (committed.message) commitNote = committed.message;
					if (!committed.ok) {
						commitNote = committed.skipped
							? committed.message
							: `not committed: ${committed.message ?? "git failed"}`;
					}
				} catch (error) {
					commitNote = `not committed: ${error instanceof Error ? error.message : String(error)}`;
				}
			} else {
				commitNote = "no commit runner";
			}
			const record: GoalStepRecord = {
				index,
				step,
				status: "done",
				attempts: proofs.length,
				proofs,
				...(commitHash ? { commit: commitHash } : {}),
				...(commitNote ? { note: commitNote } : {}),
			};
			steps.push(record);
			const proof = proofs[proofs.length - 1]!;
			emitLine(
				`done: step ${index + 1}/${plan.length} ${step} · ${proof.command} exit 0${commitHash ? ` · commit ${commitHash}` : commitNote ? ` · ${commitNote}` : ""}`,
			);
			checkpoint();
			// Token or cost caps may have crossed during the step; stop before the next step.
			const capNow = brakes.check(now());
			if (capNow) {
				stopReason = stopReasonForKind(capNow);
				left = plan.slice(index + 1);
				emitLine(brakes.stopLine(now()) ?? `goal stopped: ${stopReason}`);
				break;
			}
			continue;
		}

		const combinedNote = [note, ...denied].filter(Boolean).join("; ");
		const record: GoalStepRecord = {
			index,
			step,
			status: stoppedByCap || stoppedByAbort || brakes.hit ? "stopped" : "failed",
			attempts: proofs.length,
			proofs,
			...(combinedNote ? { note: combinedNote } : {}),
		};
		steps.push(record);
		if (stoppedByCap || stoppedByAbort || brakes.hit) {
			const kind = stoppedByCap ?? brakes.hit;
			stopReason = stoppedByAbort ? "aborted" : kind ? stopReasonForKind(kind) : "aborted";
			// The unfinished step stays in the working tree and is listed as left.
			left = plan.slice(index);
			record.note = [
				record.note,
				stopReason === "aborted"
					? "aborted before the check"
					: "stopped by brake; changes are kept in the working tree",
			]
				.filter(Boolean)
				.join("; ");
			emitLine(
				stopReason === "aborted"
					? "goal stopped: aborted"
					: (brakes.stopLine(now()) ?? `goal stopped: ${stopReason}`),
			);
		} else {
			const last = proofs[proofs.length - 1];
			const reason = last
				? `check still failed (exit ${last.exitCode})`
				: (note ?? "step did not produce a passing check");
			record.status = "failed";
			failed.push({ index, step, attempts: Math.max(1, proofs.length), reason, proofs });
			stopReason = "failed-step";
			left = plan.slice(index);
			emitLine(`failed: step ${index + 1}/${plan.length} ${step} · ${reason}; removed from commits and stopped`);
		}
		checkpoint();
		break;
	}

	if (stopReason === "complete" && left.length === 0) {
		left = [];
	}
	const finalReport = buildReport();
	options.onUpdate?.(finalReport);
	emitLine(
		`goal ${finalReport.status}: ${finalReport.stepsDone.length}/${plan.length} steps done · stop: ${finalReport.stopReason} · report: .aurel/${GOAL_REPORT_MD}`,
	);
	return finalReport;
}

export function goalExitCode(report: GoalReport): number {
	return report.stopReason === "complete" ? 0 : 1;
}

export function toGoalJson(report: GoalReport): Record<string, unknown> {
	return {
		goal: report.goal,
		status: report.status,
		stopReason: report.stopReason,
		verifyCommand: report.verifyCommand,
		stepsDone: report.stepsDone.map((step) => ({
			index: step.index,
			step: step.step,
			commit: step.commit,
			proofs: step.proofs.map((proof) => ({
				command: proof.command,
				exitCode: proof.exitCode,
				passed: proof.passed,
				attempt: proof.attempt,
			})),
		})),
		failed: report.failed.map((failure) => ({
			index: failure.index,
			step: failure.step,
			attempts: failure.attempts,
			reason: failure.reason,
		})),
		left: report.left,
		limits: report.limits,
		usage: report.usage,
		reportPath: report.reportPath,
	};
}

/** Pick the project's check command: explicit, AUREL.md commands, or package.json scripts. */
export function resolveGoalVerifyCommand(cwd: string, explicit?: string): string | undefined {
	if (explicit?.trim()) return explicit.trim();
	const aurelMd = join(cwd, "AUREL.md");
	if (existsSync(aurelMd)) {
		const text = safeRead(aurelMd);
		const commands = text ? extractAurelMdCommands(text) : [];
		if (commands.length > 0) {
			const tests = commands.find((command) => /test|verify|check|vitest|jest|pytest/i.test(command));
			return tests ?? commands[0];
		}
	}
	const pkgPath = join(cwd, "package.json");
	if (existsSync(pkgPath)) {
		try {
			const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { scripts?: Record<string, string> };
			const scripts = pkg.scripts ?? {};
			for (const name of ["verify", "test", "check", "build"]) {
				if (typeof scripts[name] === "string" && scripts[name]!.trim()) {
					return name === "test" ? "npm test" : `npm run ${name}`;
				}
			}
		} catch {
			// Fall through to no command.
		}
	}
	return undefined;
}

function safeRead(path: string): string | undefined {
	try {
		return readFileSync(path, "utf8");
	} catch {
		return undefined;
	}
}

/** Local copy of the AUREL.md command extraction to keep goal planning independent of workflow parsing. */
function extractAurelMdCommands(markdown: string): string[] {
	const lines = markdown.replace(/\r\n/g, "\n").split("\n");
	const commands: string[] = [];
	let inSection = false;
	let inFence = false;
	const add = (value: string) => {
		const command = value
			.trim()
			.replace(/^`+|`+$/g, "")
			.trim();
		if (command && !command.startsWith("#") && !commands.includes(command)) commands.push(command);
	};
	for (const rawLine of lines) {
		const line = rawLine.trim();
		if (/^#{1,6}\s+/.test(line)) {
			inFence = false;
			inSection = /^(?:the\s+)?commands that must pass$/i.test(
				line
					.replace(/^#{1,6}\s+/, "")
					.replace(/\s+#+\s*$/, "")
					.trim(),
			);
			continue;
		}
		if (!inSection) continue;
		if (line.startsWith("```")) {
			inFence = !inFence;
			continue;
		}
		if (inFence) {
			add(line);
			continue;
		}
		const list = line.match(/^(?:[-*]|\d+[.)])\s+(.+)$/);
		if (!list) continue;
		const item = list[1]!.trim();
		const code = item.match(/^`([^`]+)`/);
		add(code ? code[1]! : item);
	}
	return commands;
}

export { formatBrakeStatus };
