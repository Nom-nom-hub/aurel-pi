/** `aurel schedule`: local saved jobs, headless runs, proof and reports, and a foreground timer. */

import { normalizeBrakeLimits } from "../aurel/brakes.ts";
import { formatHeadlessPlain, headlessExitCode, runHeadlessTask } from "../aurel/headless.ts";
import {
	clampMaxMinutes,
	formatScheduledReport,
	formatScheduleList,
	runScheduledJob,
	runScheduleLoop,
	SCHEDULE_HARD_MAX_MINUTES,
	SCHEDULE_HARD_MAX_RUNS_PER_DAY,
	type ScheduledJob,
	type ScheduledRunReport,
	type ScheduledTaskResult,
	ScheduleStore,
	scheduledTaskPrompt,
	splitScheduleAdd,
	tickSchedules,
} from "../aurel/schedules.ts";
import { APP_NAME } from "../config.ts";
import { SettingsManager } from "../core/settings-manager.ts";
import { createDefaultHeadlessHost } from "./run-command.ts";

export const SCHEDULE_USAGE = `Usage: ${APP_NAME} schedule <command> [options]

Run a saved task on a local timer. No server is needed; jobs live in .aurel/schedules.json.
Caps are always enforced: at most ${SCHEDULE_HARD_MAX_MINUTES} minutes per run and ${SCHEDULE_HARD_MAX_RUNS_PER_DAY} runs per day.

Commands:
  add "<schedule>" "<task>"   Save a job (every 30 minutes, hourly, daily 09:00, nightly, every night)
  list                        List saved jobs, next run, caps, and last status
  remove <id>                 Remove a saved job
  run <id>                    Run one job now (headless, with proof and a short report)
  tick                        Run due jobs once, then exit
  start                       Run a foreground local timer until Ctrl+C (no server)

Options:
  --max-minutes N   Cap one run at N minutes (max ${SCHEDULE_HARD_MAX_MINUTES}, default 10)
  --max-runs N      Cap runs per day (max ${SCHEDULE_HARD_MAX_RUNS_PER_DAY}, default 3)
  --every-seconds N Timer interval for start (default 60)
  --json            Print JSON for list results
  --help, -h        Show this help

Scheduled work is blocked until the scheduledWork setting is enabled in /settings.`;

export type ScheduleTaskRunner = (job: ScheduledJob, signal: AbortSignal) => Promise<ScheduledTaskResult>;

export interface ScheduleCommandOptions {
	cwd: string;
	agentDir: string;
	offline?: boolean;
	stdout?: (line: string) => void;
	stderr?: (line: string) => void;
	/** Test hook: run a job without starting a provider/model session. */
	runTask?: ScheduleTaskRunner;
	now?: () => Date;
	enabled?: boolean;
	signal?: AbortSignal;
	/** Test hook: stop the foreground loop after N ticks. */
	maxTicks?: number;
}

function defaultRunner(cwd: string, agentDir: string, offline?: boolean): ScheduleTaskRunner {
	return async (job, signal) => {
		const task = scheduledTaskPrompt(job);
		const parsed = { task, json: true, maxSteps: 30, help: false, offline };
		const host = await createDefaultHeadlessHost(parsed, { cwd, agentDir, offline });
		if ("error" in host) return { ok: false, exitCode: 2, output: host.error };
		try {
			const settings = SettingsManager.create(cwd, agentDir);
			const limits = normalizeBrakeLimits({
				maxSteps: settings.getMaxSteps(),
				maxMinutes: Math.min(settings.getMaxMinutes() || job.maxMinutes, clampMaxMinutes(job.maxMinutes)),
				maxTokens: settings.getMaxTokens(),
				maxCost: settings.getMaxCost(),
			});
			const result = await runHeadlessTask({
				task,
				cwd,
				session: host.session,
				model: host.model,
				modelRuntime: host.modelRuntime,
				maxSteps: limits.maxSteps,
				maxMinutes: limits.maxMinutes,
				maxTokens: limits.maxTokens,
				maxCost: limits.maxCost,
				signal,
			});
			const lines = formatHeadlessPlain(result);
			const code = headlessExitCode(result.verdict);
			return { ok: code === 0 && !result.capped, exitCode: code, output: lines.join("\n") };
		} finally {
			await host.dispose();
		}
	};
}

function readEnabled(cwd: string, agentDir: string, override?: boolean): boolean {
	if (override !== undefined) return override;
	try {
		return SettingsManager.create(cwd, agentDir).getScheduledWork();
	} catch {
		return false;
	}
}

/** Run `aurel schedule ...`. Exit 0 on success, 1 when a run did not pass, 2 on bad input. */
export async function runScheduleCliCommand(args: string[], options: ScheduleCommandOptions): Promise<number> {
	const out = options.stdout ?? ((line: string) => console.log(line));
	const err = options.stderr ?? ((line: string) => console.error(line));
	const store = new ScheduleStore(options.cwd);
	const now = options.now ?? (() => new Date());
	const enabled = readEnabled(options.cwd, options.agentDir, options.enabled);
	const sub = args[0];

	if (!sub || sub === "help" || sub === "--help" || sub === "-h") {
		out(SCHEDULE_USAGE);
		return 0;
	}

	if (sub === "add") {
		let maxMinutes: number | undefined;
		let maxRunsPerDay: number | undefined;
		const positional: string[] = [];
		for (let index = 1; index < args.length; index++) {
			const arg = args[index]!;
			if (arg === "--max-minutes" || arg === "--max-runs") {
				const value = args[++index];
				if (value === undefined || !/^\d+$/.test(value)) {
					err(`schedule add: ${arg} needs a positive integer`);
					return 2;
				}
				if (arg === "--max-minutes") maxMinutes = Number(value);
				else maxRunsPerDay = Number(value);
				continue;
			}
			if (arg.startsWith("--max-minutes=") || arg.startsWith("--max-runs=")) {
				const [flag, value] = arg.split("=");
				if (!/^\d+$/.test(value ?? "")) {
					err(`schedule add: ${flag} needs a positive integer`);
					return 2;
				}
				if (flag === "--max-minutes") maxMinutes = Number(value);
				else maxRunsPerDay = Number(value);
				continue;
			}
			if (arg === "--json") continue;
			positional.push(arg);
		}
		const joined = positional.join(" ").trim();
		const split = splitScheduleAdd(joined);
		if (!split) {
			err(
				'schedule add: use a schedule like "every night", "every 30 minutes", "hourly", or "daily 09:00", then a task',
			);
			return 2;
		}
		try {
			const job = store.add(split.task, split.spec, { now: now(), maxMinutes, maxRunsPerDay });
			out(`saved ${job.id}: ${job.spec.label} · max ${job.maxMinutes}m per run · ${job.maxRunsPerDay} runs/day`);
			out(`next run: ${job.nextRunAt.replace("T", " ").slice(0, 16)}`);
			if (!enabled) {
				out(
					"scheduled work is blocked: enable scheduledWork in /settings (or set it in settings.json) before jobs can run",
				);
			}
			return 0;
		} catch (error) {
			err(`schedule add: ${error instanceof Error ? error.message : String(error)}`);
			return 2;
		}
	}

	if (sub === "list") {
		const jobs = store.list();
		if (args.includes("--json")) {
			out(
				JSON.stringify(
					{
						enabled,
						hardMaxMinutes: SCHEDULE_HARD_MAX_MINUTES,
						hardMaxRunsPerDay: SCHEDULE_HARD_MAX_RUNS_PER_DAY,
						jobs,
					},
					null,
					2,
				),
			);
		} else {
			out(formatScheduleList(jobs, { enabled, now: now() }));
		}
		return 0;
	}

	if (sub === "remove" || sub === "rm") {
		const id = args[1];
		if (!id) {
			err("schedule remove: missing job id");
			return 2;
		}
		const removed = store.remove(id);
		if (!removed) {
			err(`schedule remove: no job matches ${id}`);
			return 2;
		}
		out(`removed ${removed.id}: ${removed.task}`);
		return 0;
	}

	const runner = options.runTask ?? defaultRunner(options.cwd, options.agentDir, options.offline);

	if (sub === "run") {
		const id = args[1];
		if (!id) {
			err("schedule run: missing job id");
			return 2;
		}
		const job = store.get(id);
		if (!job) {
			err(`schedule run: no job matches ${id}`);
			return 2;
		}
		const report = await runScheduledJob(job, {
			cwd: options.cwd,
			agentDir: options.agentDir,
			enabled,
			runTask: runner,
			now,
		});
		for (const line of formatScheduledReport(report).split("\n")) out(line);
		return report.status === "success" ? 0 : 1;
	}

	if (sub === "tick") {
		const reports = await tickSchedules(options.cwd, {
			cwd: options.cwd,
			agentDir: options.agentDir,
			enabled,
			runTask: runner,
			now,
		});
		if (reports.length === 0) out("schedule tick: no due jobs");
		else for (const report of reports) for (const line of formatScheduledReport(report).split("\n")) out(line);
		return reports.every((report) => report.status === "success") ? 0 : reports.length === 0 ? 0 : 1;
	}

	if (sub === "start") {
		let intervalMs = 60_000;
		for (let index = 1; index < args.length; index++) {
			const arg = args[index]!;
			if (arg === "--every-seconds" || arg === "--interval-seconds") {
				const value = args[++index];
				if (!value || !/^\d+$/.test(value) || Number(value) < 1) {
					err(`schedule start: ${arg} needs a positive integer`);
					return 2;
				}
				intervalMs = Number(value) * 1000;
			} else if (arg.startsWith("--every-seconds=") || arg.startsWith("--interval-seconds=")) {
				const value = arg.split("=")[1] ?? "";
				if (!/^\d+$/.test(value) || Number(value) < 1) {
					err("schedule start: interval needs a positive integer");
					return 2;
				}
				intervalMs = Number(value) * 1000;
			}
		}
		const controller = new AbortController();
		const onAbort = () => controller.abort();
		options.signal?.addEventListener("abort", onAbort, { once: true });
		const onSigint = () => controller.abort();
		process.once("SIGINT", onSigint);
		out(
			`schedule start: local timer every ${Math.round(intervalMs / 1000)}s · ${enabled ? "scheduled work allowed" : "scheduled work blocked"} · Ctrl+C stops`,
		);
		try {
			let failures = 0;
			await runScheduleLoop({
				cwd: options.cwd,
				agentDir: options.agentDir,
				enabled,
				runTask: runner,
				now,
				intervalMs,
				signal: options.signal ?? controller.signal,
				maxTicks: options.maxTicks,
				onReport: (report: ScheduledRunReport) => {
					if (report.status !== "success") failures += 1;
					for (const line of formatScheduledReport(report).split("\n")) out(line);
				},
			});
			return failures === 0 ? 0 : 1;
		} finally {
			process.removeListener("SIGINT", onSigint);
			options.signal?.removeEventListener("abort", onAbort);
		}
	}

	err(`schedule: unknown command ${sub}\n\n${SCHEDULE_USAGE}`);
	return 2;
}
