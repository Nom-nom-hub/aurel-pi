/** Scheduled work, crash watch, multi-repo, and shared-run cards in the ember window language. */
import type { Component } from "@earendil-works/pi-tui";
import { formatMultiRepoReport, type MultiRepoReport } from "../../../aurel/multi-repo.ts";
import { formatScheduleJob, type ScheduledJob } from "../../../aurel/schedules.ts";
import { type RunExport, summarizeRunExport } from "../../../aurel/share-run.ts";
import { formatWatchReport, type WatchReport } from "../../../aurel/watch.ts";
import { theme } from "../theme/theme.ts";
import { cardBottom, cardRow, RAIL_WIDTH, titledBorder, wrapText } from "./grid.ts";

function railPrefix(): string {
	return theme.fg("accent2", "▌ ");
}

function finish(out: string[], width: number): string[] {
	const safeWidth = Math.max(8, Math.floor(width)) - RAIL_WIDTH;
	out.push(cardBottom(safeWidth, "borderStrong", "surface"));
	const prefix = railPrefix();
	return out.map((line) => `${prefix}${line}`);
}

function head(title: string, right: string, width: number): string[] {
	const safeWidth = Math.max(8, Math.floor(width)) - RAIL_WIDTH;
	return [
		titledBorder({
			title: theme.fg("accent", theme.bold(title)),
			right: theme.fg("dim", right),
			width: safeWidth,
			border: "borderStrong",
			bg: "surface",
		}),
	];
}

function addWrapped(out: string[], width: number, text: string, token: Parameters<typeof theme.fg>[0] = "text"): void {
	const safeWidth = Math.max(8, Math.floor(width)) - RAIL_WIDTH;
	for (const row of wrapText(theme.fg(token, text), Math.max(1, safeWidth - 4)))
		out.push(cardRow(row, safeWidth, "surface"));
}

/** `/schedule`: local saved jobs, next run, caps, and last status. */
export class AurelScheduleCard implements Component {
	readonly aurelWideCard = true;
	private readonly jobs: ScheduledJob[];
	private readonly enabled: boolean;
	private readonly now: Date;

	constructor(options: { jobs: ScheduledJob[]; enabled?: boolean; now?: Date }) {
		this.jobs = options.jobs;
		this.enabled = options.enabled ?? false;
		this.now = options.now ?? new Date();
	}

	invalidate(): void {}

	render(width: number): readonly string[] {
		const safeWidth = Math.max(8, Math.floor(width)) - RAIL_WIDTH;
		const out = head("scheduled work", `${this.jobs.length} ${this.jobs.length === 1 ? "job" : "jobs"}`, width);
		addWrapped(
			out,
			width,
			this.enabled ? "allowed · local timer · no server" : "blocked · enable scheduledWork in /settings to run jobs",
			this.enabled ? "success" : "warning",
		);
		out.push(cardRow("", safeWidth, "surface"));
		if (this.jobs.length === 0) {
			addWrapped(
				out,
				width,
				'no jobs yet · /schedule add "every night" "check for broken deps and run the tests"',
				"muted",
			);
		} else {
			for (const job of this.jobs) {
				addWrapped(out, width, `${job.id} · ${job.spec.label}`, "accent2");
				addWrapped(out, width, job.task, "text");
				addWrapped(
					out,
					width,
					`next ${job.nextRunAt.replace("T", " ").slice(0, 16)} · max ${job.maxMinutes}m/run · ${job.maxRunsPerDay}/day · ${formatScheduleJob(job, this.now).split(" · ").at(-2) ?? "not run yet"}`,
					"muted",
				);
				out.push(cardRow("", safeWidth, "surface"));
			}
		}
		addWrapped(out, width, "caps: 15m per run · 5 runs/day hard max · reports in .aurel/schedules/", "dim");
		addWrapped(out, width, "/schedule add|list|remove · aurel schedule start", "dim");
		return finish(out, width);
	}
}

/** `/watch`: crash watch result with issues, skipped checks, and the fix action. */
export class AurelWatchCard implements Component {
	readonly aurelWideCard = true;
	private readonly report: WatchReport;

	constructor(report: WatchReport) {
		this.report = report;
	}

	invalidate(): void {}

	render(width: number): readonly string[] {
		const safeWidth = Math.max(8, Math.floor(width)) - RAIL_WIDTH;
		const token = this.report.status === "clean" ? "success" : this.report.status === "issues" ? "error" : "warning";
		const out = head("crash watch", `${this.report.status} · ${this.report.mode}`, width);
		addWrapped(
			out,
			width,
			this.report.status === "clean"
				? "app check passed; no crash found"
				: this.report.status === "issues"
					? "issues found; fix before the user sees them"
					: "check skipped; no issue was proven or hidden",
			token,
		);
		out.push(cardRow("", safeWidth, "surface"));
		for (const line of formatWatchReport(this.report).split("\n")) {
			if (!line.trim() || line.startsWith("watch:") || line.startsWith("report:") || line.startsWith("open apps"))
				continue;
			const isIssue = line.startsWith("issue:");
			const isSkipped = line.startsWith("skipped:");
			addWrapped(out, width, line.trim(), isIssue ? "error" : isSkipped ? "warning" : "text");
		}
		out.push(cardRow("", safeWidth, "surface"));
		addWrapped(out, width, "no user app was closed, restarted, or killed · fresh temp browser profile only", "dim");
		if (this.report.reportPath) addWrapped(out, width, `report: ${this.report.reportPath}`, "dim");
		return finish(out, width);
	}
}

/** `/multi`: per-folder result for one task across two project folders. */
export class AurelMultiRepoCard implements Component {
	readonly aurelWideCard = true;
	private readonly report: MultiRepoReport;

	constructor(report: MultiRepoReport) {
		this.report = report;
	}

	invalidate(): void {}

	render(width: number): readonly string[] {
		const safeWidth = Math.max(8, Math.floor(width)) - RAIL_WIDTH;
		const right = this.report.blocked ? "blocked" : this.report.ok ? "passed" : "failed";
		const out = head("multi repo", right, width);
		addWrapped(
			out,
			width,
			this.report.blocked
				? (this.report.message ?? "blocked")
				: this.report.ok
					? "both folders passed their own verify"
					: "one or more folders did not pass verify",
			this.report.blocked ? "warning" : this.report.ok ? "success" : "error",
		);
		addWrapped(out, width, this.report.task, "text");
		if (this.report.folders.length > 0) out.push(cardRow("", safeWidth, "surface"));
		for (const folder of this.report.folders) {
			addWrapped(out, width, `[${folder.role}] ${folder.folder}`, "accent2");
			addWrapped(
				out,
				width,
				`${folder.ok ? "ok" : "failed"} · verify ${folder.verifyCommand ?? "none"}${folder.verify ? ` -> exit ${folder.verify.exitCode ?? "timeout"}` : ""}`,
				folder.ok ? "success" : "error",
			);
			addWrapped(out, width, folder.summary, "muted");
			out.push(cardRow("", safeWidth, "surface"));
		}
		const lines = formatMultiRepoReport(this.report).split("\n");
		const proof = lines.find((line) => line.trim().startsWith("proof:"));
		if (proof) addWrapped(out, width, proof.trim(), "dim");
		if (this.report.reportPath) addWrapped(out, width, `report: ${this.report.reportPath}`, "dim");
		addWrapped(out, width, "/multi <second-folder> <task> · safe mode asks before touching outside folders", "dim");
		return finish(out, width);
	}
}

/** `/export-run` and `/replay`: one scrubbed file anyone can read. */
export class AurelRunCard implements Component {
	readonly aurelWideCard = true;
	private readonly run: RunExport;
	private readonly path?: string;
	private readonly title: string;

	constructor(options: { run: RunExport; path?: string; title?: string }) {
		this.run = options.run;
		this.path = options.path;
		this.title = options.title ?? "shared run";
	}

	invalidate(): void {}

	render(width: number): readonly string[] {
		const safeWidth = Math.max(8, Math.floor(width)) - RAIL_WIDTH;
		const out = head(this.title, "scrubbed", width);
		addWrapped(out, width, this.run.name ?? this.run.sessionId ?? this.run.cwd, "accent2");
		for (const line of summarizeRunExport(this.run)) addWrapped(out, width, line, "text");
		if (this.run.commands.length > 0) {
			out.push(cardRow("", safeWidth, "surface"));
			addWrapped(out, width, "commands:", "muted");
			for (const command of this.run.commands.slice(0, 4)) {
				addWrapped(out, width, `$ ${command.command.split("\n")[0]!.slice(0, 80)}`, "text");
			}
			if (this.run.commands.length > 4) addWrapped(out, width, `... ${this.run.commands.length - 4} more`, "dim");
		}
		out.push(cardRow("", safeWidth, "surface"));
		if (this.path) addWrapped(out, width, `file: ${this.path}`, "dim");
		addWrapped(
			out,
			width,
			this.path ? `open with: aurel replay ${this.path}` : "open with: aurel replay <run-file>",
			"dim",
		);
		return finish(out, width);
	}
}
