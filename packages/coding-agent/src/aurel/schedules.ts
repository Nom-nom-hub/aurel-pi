/** Local saved jobs on a timer: small job list, headless runner, proof, reports, and hard caps. */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { aurelDir, ensureAurelIgnored } from "./evidence.ts";
import type { ProofRecord } from "./proof.ts";
import { readProof } from "./proof.ts";

export const SCHEDULES_FILE = "schedules.json";
export const SCHEDULES_REPORT_DIR = "schedules";
/** Hard per-run time cap in minutes; jobs cannot raise it above this. */
export const SCHEDULE_HARD_MAX_MINUTES = 15;
/** Hard per-day run cap; jobs cannot raise it above this. */
export const SCHEDULE_HARD_MAX_RUNS_PER_DAY = 5;
export const SCHEDULE_DEFAULT_MAX_MINUTES = 10;
export const SCHEDULE_DEFAULT_MAX_RUNS_PER_DAY = 3;
export const SCHEDULE_MAX_JOBS = 50;
export const SCHEDULE_MAX_JOBS_PER_TICK = 5;
export const SCHEDULE_HISTORY_LIMIT = 20;

export type ScheduleSpec =
	| { kind: "interval"; label: string; minutes: number }
	| { kind: "daily"; label: string; minuteOfDay: number };

export type ScheduledRunStatus = "success" | "failed" | "timeout" | "blocked" | "capped" | "error";

export interface ScheduledRunEntry {
	at: string;
	status: ScheduledRunStatus;
	durationMs: number;
	reportPath?: string;
	summary?: string;
}

export interface ScheduledJob {
	id: string;
	task: string;
	spec: ScheduleSpec;
	nextRunAt: string;
	createdAt: string;
	maxMinutes: number;
	maxRunsPerDay: number;
	lastRunAt?: string;
	lastStatus?: ScheduledRunStatus;
	runs: ScheduledRunEntry[];
}

export interface ScheduleStoreData {
	version: 1;
	jobs: ScheduledJob[];
}

export interface ScheduleAddOptions {
	now?: Date;
	maxMinutes?: number;
	maxRunsPerDay?: number;
}

export interface ScheduledTaskResult {
	ok: boolean;
	exitCode?: number;
	output?: string;
}

export interface ScheduledRunReport {
	jobId: string;
	task: string;
	status: ScheduledRunStatus;
	message: string;
	startedAt: string;
	durationMs: number;
	output: string;
	proof?: ProofRecord;
	reportPath?: string;
}

export interface RunScheduledJobOptions {
	cwd: string;
	agentDir?: string;
	enabled: boolean;
	runTask: (job: ScheduledJob, signal: AbortSignal) => Promise<ScheduledTaskResult>;
	now?: () => Date;
	/** Optional proof loader for tests. */
	loadProof?: (cwd: string) => ProofRecord | undefined;
}

export function schedulesPath(cwd: string): string {
	return join(aurelDir(cwd), SCHEDULES_FILE);
}

export function schedulesReportDir(cwd: string): string {
	return join(aurelDir(cwd), SCHEDULES_REPORT_DIR);
}

export function clampMaxMinutes(value: number | undefined): number {
	const raw = value === undefined || !Number.isFinite(value) ? SCHEDULE_DEFAULT_MAX_MINUTES : Math.floor(value);
	return Math.max(1, Math.min(SCHEDULE_HARD_MAX_MINUTES, raw));
}

export function clampMaxRunsPerDay(value: number | undefined): number {
	const raw = value === undefined || !Number.isFinite(value) ? SCHEDULE_DEFAULT_MAX_RUNS_PER_DAY : Math.floor(value);
	return Math.max(1, Math.min(SCHEDULE_HARD_MAX_RUNS_PER_DAY, raw));
}

/** Parse "every 30 minutes", "hourly", "daily 02:30", "nightly", or "every night". */
export function parseScheduleSpec(input: string): ScheduleSpec | undefined {
	const text = input.trim().toLowerCase().replace(/\s+/g, " ");
	if (!text) return undefined;
	if (text === "hourly" || text === "every hour") return { kind: "interval", label: "every hour", minutes: 60 };
	if (text === "nightly" || text === "every night" || text === "every day at night") {
		return { kind: "daily", label: "nightly at 02:00", minuteOfDay: 2 * 60 };
	}
	const interval = text.match(/^every (\d+) ?(m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days)$/);
	if (interval) {
		const amount = Number(interval[1]);
		if (!Number.isFinite(amount) || amount < 1) return undefined;
		const unit = interval[2]!;
		const minutes = unit.startsWith("h") ? amount * 60 : unit.startsWith("d") ? amount * 1440 : amount;
		if (minutes < 1 || minutes > 7 * 1440) return undefined;
		const label =
			minutes % 60 === 0 ? `every ${minutes / 60} hour${minutes === 60 ? "" : "s"}` : `every ${minutes} minutes`;
		return { kind: "interval", label, minutes };
	}
	const daily = text.match(/^(?:daily|every day|every day at|at) (\d{1,2}):(\d{2})$/);
	if (daily) {
		const hours = Number(daily[1]);
		const minutes = Number(daily[2]);
		if (hours > 23 || minutes > 59) return undefined;
		const label = `daily at ${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
		return { kind: "daily", label, minuteOfDay: hours * 60 + minutes };
	}
	return undefined;
}

/** Split `/schedule add <spec> <task>` into a schedule spec and a task. */
export function splitScheduleAdd(input: string): { spec: string; task: string } | undefined {
	const text = input.trim();
	if (!text) return undefined;
	const patterns = [
		/^every night\b/i,
		/^nightly\b/i,
		/^hourly\b/i,
		/^every hour\b/i,
		/^every \d+ ?(?:minutes?|mins?|m|hours?|hrs?|h|days?|d)\b/i,
		/^(?:daily|every day)(?: at)? \d{1,2}:\d{2}\b/i,
		/^at \d{1,2}:\d{2}\b/i,
	];
	for (const pattern of patterns) {
		const match = text.match(pattern);
		if (!match) continue;
		const spec = match[0];
		const task = text.slice(spec.length).trim();
		if (!task) return undefined;
		return { spec, task };
	}
	return undefined;
}

/** Next run time after `from` for a parsed schedule. */
export function computeNextRun(spec: ScheduleSpec, from: Date): Date {
	if (spec.kind === "interval") {
		return new Date(from.getTime() + spec.minutes * 60_000);
	}
	const next = new Date(from);
	next.setHours(Math.floor(spec.minuteOfDay / 60), spec.minuteOfDay % 60, 0, 0);
	if (next.getTime() <= from.getTime()) next.setDate(next.getDate() + 1);
	return next;
}

function readStore(cwd: string): ScheduleStoreData {
	const path = schedulesPath(cwd);
	if (!existsSync(path)) return { version: 1, jobs: [] };
	try {
		const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<ScheduleStoreData>;
		if (!raw || raw.version !== 1 || !Array.isArray(raw.jobs)) return { version: 1, jobs: [] };
		return {
			version: 1,
			jobs: raw.jobs.filter((job) => job && typeof job.id === "string" && typeof job.task === "string"),
		};
	} catch {
		return { version: 1, jobs: [] };
	}
}

function writeStore(cwd: string, data: ScheduleStoreData): void {
	const path = schedulesPath(cwd);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`, "utf8");
	ensureAurelIgnored(cwd);
}

function nextId(jobs: ScheduledJob[]): string {
	let highest = 0;
	for (const job of jobs) {
		const match = job.id.match(/^job-(\d+)$/);
		if (match) highest = Math.max(highest, Number(match[1]));
	}
	return `job-${highest + 1}`;
}

function sameLocalDay(a: Date, b: Date): boolean {
	return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

export function runsToday(job: ScheduledJob, now: Date): number {
	return job.runs.filter((run) => {
		if (run.status === "blocked" || run.status === "capped") return false;
		const at = new Date(run.at);
		return !Number.isNaN(at.getTime()) && sameLocalDay(at, now);
	}).length;
}

/** Small persisted job list. No server: only the local process reads and writes it. */
export class ScheduleStore {
	private readonly cwd: string;

	constructor(cwd: string) {
		this.cwd = cwd;
	}

	list(): ScheduledJob[] {
		return readStore(this.cwd)
			.jobs.slice()
			.sort((a, b) => a.nextRunAt.localeCompare(b.nextRunAt));
	}

	get(id: string): ScheduledJob | undefined {
		return this.list().find((job) => job.id === id || job.id.startsWith(id));
	}

	add(task: string, specInput: string, options: ScheduleAddOptions = {}): ScheduledJob {
		const trimmedTask = task.trim();
		if (!trimmedTask) throw new Error("schedule task is empty");
		const spec = parseScheduleSpec(specInput);
		if (!spec) {
			throw new Error(
				`bad schedule "${specInput}"; use "every 30 minutes", "hourly", "daily 09:00", "nightly", or "every night"`,
			);
		}
		const data = readStore(this.cwd);
		if (data.jobs.length >= SCHEDULE_MAX_JOBS) {
			throw new Error(`job list is full (limit ${SCHEDULE_MAX_JOBS}); remove a job first`);
		}
		const now = options.now ?? new Date();
		const job: ScheduledJob = {
			id: nextId(data.jobs),
			task: trimmedTask,
			spec,
			nextRunAt: computeNextRun(spec, now).toISOString(),
			createdAt: now.toISOString(),
			maxMinutes: clampMaxMinutes(options.maxMinutes),
			maxRunsPerDay: clampMaxRunsPerDay(options.maxRunsPerDay),
			runs: [],
		};
		data.jobs.push(job);
		writeStore(this.cwd, data);
		return job;
	}

	remove(id: string): ScheduledJob | undefined {
		const data = readStore(this.cwd);
		const index = data.jobs.findIndex((job) => job.id === id || job.id.startsWith(id));
		if (index < 0) return undefined;
		const [removed] = data.jobs.splice(index, 1);
		writeStore(this.cwd, data);
		return removed;
	}

	/** Jobs due at `now`, at most SCHEDULE_MAX_JOBS_PER_TICK so a tick always ends. */
	due(now: Date = new Date()): ScheduledJob[] {
		return this.list()
			.filter((job) => new Date(job.nextRunAt).getTime() <= now.getTime())
			.slice(0, SCHEDULE_MAX_JOBS_PER_TICK);
	}

	/** Save a finished run, update nextRunAt, and trim history. */
	markRun(id: string, entry: ScheduledRunEntry, now: Date = new Date()): ScheduledJob | undefined {
		const data = readStore(this.cwd);
		const job = data.jobs.find((item) => item.id === id);
		if (!job) return undefined;
		job.runs = [...job.runs, entry].slice(-SCHEDULE_HISTORY_LIMIT);
		job.lastRunAt = entry.at;
		job.lastStatus = entry.status;
		if (entry.status === "blocked" || entry.status === "capped") {
			// Keep the job due so /schedule run or a later tick can try it once allowed.
			if (new Date(job.nextRunAt).getTime() <= now.getTime())
				job.nextRunAt = new Date(now.getTime() + 60_000).toISOString();
		} else {
			job.nextRunAt = computeNextRun(job.spec, now).toISOString();
		}
		writeStore(this.cwd, data);
		return job;
	}
}

function timestampSlug(date: Date): string {
	return date.toISOString().replace(/[:.]/g, "-");
}

function clip(text: string, max = 4000): string {
	const clean = text.trim();
	return clean.length <= max ? clean : `${clean.slice(0, max)}\n... (clipped)`;
}

function proofLines(proof: ProofRecord | undefined): string[] {
	if (!proof) return ["proof: none recorded"];
	const lines: string[] = ["proof:"];
	const record = proof as unknown as Record<string, unknown>;
	for (const key of ["verified", "verdict", "summary", "lastVerify"]) {
		const value = record[key];
		if (typeof value === "string" && value.trim()) lines.push(`  ${key}: ${clip(value, 400)}`);
		else if (typeof value === "boolean") lines.push(`  ${key}: ${value ? "yes" : "no"}`);
	}
	if (Array.isArray(record.verifyRuns) && record.verifyRuns.length > 0) {
		for (const run of record.verifyRuns as Array<Record<string, unknown>>) {
			const command = typeof run.command === "string" ? run.command : "(verify)";
			const code = typeof run.exitCode === "number" ? run.exitCode : run.exitCode === null ? "timeout" : "?";
			lines.push(`  verify: ${command} -> exit ${code}`);
		}
	}
	if (Array.isArray(record.uiChecks) && record.uiChecks.length > 0) {
		for (const check of record.uiChecks as Array<Record<string, unknown>>) {
			lines.push(`  ui-check: ${String(check.passed ?? "?")}${check.skipped ? " (skipped)" : ""}`);
		}
	}
	if (lines.length === 1) lines.push(`  ${clip(JSON.stringify(proof), 600)}`);
	return lines;
}

/** Run one due job with a hard time cap, daily cap, proof snapshot, and short markdown report. */
export async function runScheduledJob(job: ScheduledJob, options: RunScheduledJobOptions): Promise<ScheduledRunReport> {
	const now = options.now ?? (() => new Date());
	const started = now();
	const store = new ScheduleStore(options.cwd);
	const base = {
		jobId: job.id,
		task: job.task,
		startedAt: started.toISOString(),
		output: "",
	};

	if (!options.enabled) {
		const report: ScheduledRunReport = {
			...base,
			status: "blocked",
			message: "scheduled work is blocked; enable the scheduledWork setting (for example in /settings) first",
			durationMs: 0,
		};
		store.markRun(
			job.id,
			{ at: started.toISOString(), status: "blocked", durationMs: 0, summary: report.message },
			now(),
		);
		return report;
	}
	const usedToday = runsToday(job, started);
	if (usedToday >= job.maxRunsPerDay) {
		const report: ScheduledRunReport = {
			...base,
			status: "capped",
			message: `daily cap reached: ${usedToday}/${job.maxRunsPerDay} runs today; will not run again today`,
			durationMs: 0,
		};
		store.markRun(
			job.id,
			{ at: started.toISOString(), status: "capped", durationMs: 0, summary: report.message },
			now(),
		);
		return report;
	}

	const capMs = clampMaxMinutes(job.maxMinutes) * 60_000;
	const controller = new AbortController();
	let timedOut = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeoutPromise = new Promise<"timeout">((resolve) => {
		timer = setTimeout(() => {
			timedOut = true;
			controller.abort();
			resolve("timeout");
		}, capMs);
	});
	let status: ScheduledRunStatus = "error";
	let output = "";
	let message = "";
	let taskResult: ScheduledTaskResult | undefined;
	try {
		const result = await Promise.race([
			options.runTask(job, controller.signal).then((value) => ({ kind: "result" as const, value })),
			timeoutPromise.then(() => ({ kind: "timeout" as const })),
		]);
		if (result.kind === "timeout") {
			status = "timeout";
			message = `stopped at the ${Math.round(capMs / 60_000)} minute cap`;
		} else {
			taskResult = result.value;
			output = taskResult.output ?? "";
			if (taskResult.ok) {
				status = "success";
				message = "scheduled task finished and passed proof";
			} else {
				status = "failed";
				message = `scheduled task failed${taskResult.exitCode !== undefined ? ` (exit ${taskResult.exitCode})` : ""}`;
			}
		}
	} catch (error) {
		status = timedOut ? "timeout" : "error";
		message = timedOut
			? `stopped at the ${Math.round(capMs / 60_000)} minute cap`
			: `scheduled task error: ${error instanceof Error ? error.message : String(error)}`;
	} finally {
		if (timer) clearTimeout(timer);
	}
	const finished = now();
	const durationMs = Math.max(0, finished.getTime() - started.getTime());
	let proof: ProofRecord | undefined;
	try {
		proof = (options.loadProof ?? readProof)(options.cwd);
	} catch {
		proof = undefined;
	}
	const report: ScheduledRunReport = {
		...base,
		status,
		message,
		durationMs,
		output: clip(output),
		...(proof ? { proof } : {}),
	};
	const reportDir = schedulesReportDir(options.cwd);
	mkdirSync(reportDir, { recursive: true });
	const reportPath = join(reportDir, `${job.id}-${timestampSlug(started)}.md`);
	const md = [
		`# Scheduled run ${job.id}`,
		"",
		`- task: ${job.task}`,
		`- schedule: ${job.spec.label}`,
		`- status: ${status}`,
		`- message: ${message}`,
		`- started: ${report.startedAt}`,
		`- duration: ${Math.round(durationMs / 1000)}s`,
		`- caps: ${clampMaxMinutes(job.maxMinutes)} ${clampMaxMinutes(job.maxMinutes) === 1 ? "minute" : "minutes"} per run, ${job.maxRunsPerDay} ${job.maxRunsPerDay === 1 ? "run" : "runs"} per day`,
		"",
		"## Proof",
		"",
		...proofLines(proof),
		"",
		"## Output",
		"",
		"```text",
		report.output || "(no output)",
		"```",
		"",
	].join("\n");
	writeFileSync(reportPath, md, "utf8");
	report.reportPath = reportPath;
	store.markRun(
		job.id,
		{
			at: report.startedAt,
			status,
			durationMs,
			reportPath,
			summary: message,
		},
		finished,
	);
	return report;
}

export interface TickSchedulesOptions extends Omit<RunScheduledJobOptions, "runTask"> {
	runTask: (job: ScheduledJob, signal: AbortSignal) => Promise<ScheduledTaskResult>;
}

/** Run each due job once, capped per tick. Blocked/capped jobs do not count as runs. */
export async function tickSchedules(cwd: string, options: TickSchedulesOptions): Promise<ScheduledRunReport[]> {
	const now = options.now ?? (() => new Date());
	const store = new ScheduleStore(cwd);
	const due = store.due(now());
	const reports: ScheduledRunReport[] = [];
	for (const job of due) {
		reports.push(await runScheduledJob(job, { ...options, cwd }));
	}
	return reports;
}

export interface ScheduleLoopOptions extends TickSchedulesOptions {
	intervalMs?: number;
	signal?: AbortSignal;
	/** Stop after this many ticks (tests use 1 or 2). */
	maxTicks?: number;
	onReport?: (report: ScheduledRunReport) => void;
}

/** Foreground local timer loop. No server: it stops on abort or maxTicks. */
export async function runScheduleLoop(options: ScheduleLoopOptions): Promise<ScheduledRunReport[]> {
	const intervalMs = Math.max(1000, options.intervalMs ?? 60_000);
	const all: ScheduledRunReport[] = [];
	let ticks = 0;
	const maxTicks = options.maxTicks ?? Number.POSITIVE_INFINITY;
	while (!options.signal?.aborted && ticks < maxTicks) {
		ticks += 1;
		const reports = await tickSchedules(options.cwd, options);
		for (const report of reports) {
			all.push(report);
			options.onReport?.(report);
		}
		if (ticks >= maxTicks || options.signal?.aborted) break;
		await new Promise<void>((resolve) => {
			const timer = setTimeout(resolve, intervalMs);
			const stop = () => {
				clearTimeout(timer);
				resolve();
			};
			options.signal?.addEventListener("abort", stop, { once: true });
		});
	}
	return all;
}

export function formatScheduleJob(job: ScheduledJob, now: Date = new Date()): string {
	const used = runsToday(job, now);
	const last = job.lastRunAt
		? `last ${job.lastStatus ?? "?"} at ${job.lastRunAt.replace("T", " ").slice(0, 16)}`
		: "not run yet";
	const next = job.nextRunAt.replace("T", " ").slice(0, 16);
	return `${job.id} · ${job.spec.label} · next ${next} · ${used}/${job.maxRunsPerDay} today · max ${job.maxMinutes}m · ${last} · ${job.task}`;
}

export function formatScheduleList(jobs: ScheduledJob[], options: { enabled?: boolean; now?: Date } = {}): string {
	const now = options.now ?? new Date();
	const header = `scheduled work: ${options.enabled === false ? "blocked (enable scheduledWork in /settings)" : "allowed"} · caps: ${SCHEDULE_HARD_MAX_MINUTES}m per run, ${SCHEDULE_HARD_MAX_RUNS_PER_DAY} runs per day max`;
	if (jobs.length === 0)
		return `${header}\nno jobs; add one with /schedule add "every night" "check for broken deps and run the tests"`;
	return [header, ...jobs.map((job) => formatScheduleJob(job, now))].join("\n");
}

export function formatScheduledReport(report: ScheduledRunReport): string {
	const lines = [
		`schedule ${report.jobId}: ${report.status}`,
		report.message,
		`task: ${report.task}`,
		`duration: ${Math.round(report.durationMs / 1000)}s`,
	];
	if (report.reportPath) lines.push(`report: ${report.reportPath}`);
	if (report.output) lines.push("output:", clip(report.output, 600));
	return lines.join("\n");
}

/** Build the prompt for an agent-driven multi-folder task or a watch fix. */
export function scheduledTaskPrompt(job: Pick<ScheduledJob, "task" | "spec">): string {
	return `Scheduled run (${job.spec.label}): ${job.task}\nDo the whole task, run the verifier, and leave proof in .aurel/. Never kill or close programs the user has open.`;
}
