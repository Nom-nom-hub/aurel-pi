/** Crash watch: run the app check (UI browser path or smoke script), read logs/console errors, report issues. */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { aurelDir, ensureAurelIgnored } from "./evidence.ts";
import { isStaticSite, runStaticSiteUiCheck, type StaticSiteCheckResult } from "./static-site.ts";

export const WATCH_REPORT_FILE = "watch-report.md";
export const WATCH_MAX_LOG_LINES = 40;

export type WatchMode = "ui" | "smoke" | "none";
export type WatchStatus = "clean" | "issues" | "skipped";

export interface WatchSmokeResult {
	command: string;
	exitCode: number | null;
	output: string;
	timedOut?: boolean;
}

export interface WatchReport {
	checkedAt: string;
	cwd: string;
	mode: WatchMode;
	status: WatchStatus;
	steps: string[];
	issues: string[];
	skipped: string[];
	logs: string[];
	script?: string;
	reportPath?: string;
}

export interface WatchOptions {
	cwd: string;
	/** Skip headless browser discovery (tests). */
	noBrowser?: boolean;
	/** Inject a static-site check result (tests). */
	driver?: () => Promise<Omit<StaticSiteCheckResult, "checkedAt" | "url"> | undefined>;
	/** Inject smoke runner (tests). */
	runSmoke?: (script: string, cwd: string) => WatchSmokeResult;
	/** Skip writing .aurel/watch-report.md (tests). */
	writeReport?: boolean;
	now?: () => Date;
	timeoutMs?: number;
}

const SMOKE_SCRIPT_ORDER = ["smoke", "smoke:ui", "test:smoke", "test:ui", "ui:smoke", "e2e", "test:e2e"];

export function watchReportPath(cwd: string): string {
	return join(aurelDir(cwd), WATCH_REPORT_FILE);
}

export function detectSmokeScript(cwd: string): string | undefined {
	const packagePath = join(cwd, "package.json");
	if (!existsSync(packagePath)) return undefined;
	try {
		const pkg = JSON.parse(readFileSync(packagePath, "utf8")) as { scripts?: Record<string, string> };
		for (const name of SMOKE_SCRIPT_ORDER) {
			if (typeof pkg.scripts?.[name] === "string" && pkg.scripts[name]!.trim()) return name;
		}
	} catch {
		return undefined;
	}
	return undefined;
}

function clipLines(text: string, max = WATCH_MAX_LOG_LINES): string[] {
	return text
		.split(/\r?\n/)
		.map((line) => line.trimEnd())
		.filter((line) => line.trim().length > 0)
		.slice(-max);
}

function smokeIssues(result: WatchSmokeResult): string[] {
	const issues: string[] = [];
	if (result.timedOut) issues.push(`smoke check timed out: ${result.command}`);
	if (result.exitCode !== 0)
		issues.push(`smoke check failed (exit ${result.exitCode ?? "timeout"}): ${result.command}`);
	for (const line of clipLines(result.output, 200)) {
		if (/\b(error|failed|failure|exception|uncaught|traceback|fatal)\b/i.test(line) && !/\b0 errors?\b/i.test(line)) {
			issues.push(`log: ${line.trim().slice(0, 300)}`);
		}
		if (issues.length >= 8) break;
	}
	return [...new Set(issues)].slice(0, 8);
}

function defaultRunSmoke(script: string, cwd: string, timeoutMs = 120_000): WatchSmokeResult {
	const command = `npm run ${script}`;
	const isWindows = process.platform === "win32";
	// spawnSync only terminates the child we started; it never closes or kills other apps.
	const result = spawnSync(isWindows ? "npm.cmd" : "npm", ["run", script], {
		cwd,
		encoding: "utf8",
		timeout: timeoutMs,
		stdio: ["ignore", "pipe", "pipe"],
		...(isWindows ? { shell: false } : {}),
	});
	const timedOut = Boolean((result.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT");
	return {
		command,
		exitCode: result.status,
		output: `${result.stdout ?? ""}${result.stderr ?? ""}${result.error ? `\n${result.error.message}` : ""}`,
		...(timedOut ? { timedOut: true } : {}),
	};
}

function writeWatchReportFile(report: WatchReport): string {
	const path = watchReportPath(report.cwd);
	mkdirSync(aurelDir(report.cwd), { recursive: true });
	const lines = [
		"# Crash watch report",
		"",
		`- time: ${report.checkedAt}`,
		`- folder: ${report.cwd}`,
		`- mode: ${report.mode}`,
		`- status: ${report.status}`,
		...(report.script ? [`- script: ${report.script}`] : []),
		"",
		"## Steps",
		"",
		...(report.steps.length > 0 ? report.steps.map((step) => `- ${step}`) : ["- (none)"]),
		"",
		"## Issues",
		"",
		...(report.issues.length > 0 ? report.issues.map((issue) => `- ${issue}`) : ["- none"]),
		"",
		"## Skipped",
		"",
		...(report.skipped.length > 0 ? report.skipped.map((item) => `- ${item}`) : ["- none"]),
		"",
		"## Logs",
		"",
		"```text",
		...(report.logs.length > 0 ? report.logs : ["(no log lines)"]),
		"```",
		"",
		"No user app was closed, restarted, or killed: the check uses only its own temp profile/process.",
		"",
	];
	writeFileSync(path, lines.join("\n"), "utf8");
	ensureAurelIgnored(report.cwd);
	return path;
}

/** Run the project's UI check or smoke check and collect what breaks before the user sees it. */
export async function runWatch(options: WatchOptions): Promise<WatchReport> {
	const cwd = resolve(options.cwd);
	const now = options.now ?? (() => new Date());
	const checkedAt = now().toISOString();
	const base = {
		checkedAt,
		cwd,
		steps: [] as string[],
		issues: [] as string[],
		skipped: [] as string[],
		logs: [] as string[],
	};

	const staticSite = isStaticSite(cwd);
	if (staticSite || options.driver) {
		const result = await runStaticSiteUiCheck({
			cwd,
			...(options.noBrowser ? { noBrowser: true } : {}),
			...(options.driver ? { driver: options.driver } : {}),
			...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
		});
		const steps = [
			...(result.browser
				? [`opened app in headless browser (${result.browser}) with a fresh temp profile; never touched open apps`]
				: []),
			...(result.menu ? [`clicked mobile menu: ${result.menu.status} - ${result.menu.detail}`] : []),
			...(result.theme ? [`clicked theme toggle: ${result.theme.status} - ${result.theme.detail}`] : []),
			...result.notes,
		];
		const issues: string[] = [];
		if (result.menu?.status === "failed") issues.push(`mobile menu broke: ${result.menu.detail}`);
		if (result.theme?.status === "failed") issues.push(`theme toggle broke: ${result.theme.detail}`);
		for (const error of result.consoleErrors ?? []) issues.push(`console error: ${error}`);
		if (result.status === "failed" && issues.length === 0)
			issues.push(`UI check failed: ${result.notes.join("; ") || "unknown failure"}`);
		const report: WatchReport = {
			...base,
			mode: "ui",
			status: result.status === "failed" ? "issues" : result.status === "skipped" ? "skipped" : "clean",
			steps,
			issues: [...new Set(issues)].slice(0, 12),
			skipped: result.skipped,
			logs: (result.consoleErrors ?? []).slice(0, WATCH_MAX_LOG_LINES),
		};
		if (options.writeReport !== false) report.reportPath = writeWatchReportFile(report);
		return report;
	}

	const script = detectSmokeScript(cwd);
	if (script) {
		const runner =
			options.runSmoke ??
			((name: string, folder: string) => defaultRunSmoke(name, folder, options.timeoutMs ?? 120_000));
		const result = runner(script, cwd);
		const issues = smokeIssues(result);
		const report: WatchReport = {
			...base,
			mode: "smoke",
			status: result.exitCode === 0 && !result.timedOut && issues.length === 0 ? "clean" : "issues",
			script,
			steps: [`ran project smoke check: ${result.command}`, `exit ${result.exitCode ?? "timeout"}`],
			issues,
			skipped: [],
			logs: clipLines(result.output),
		};
		if (options.writeReport !== false) report.reportPath = writeWatchReportFile(report);
		return report;
	}

	const report: WatchReport = {
		...base,
		mode: "none",
		status: "skipped",
		steps: [],
		issues: [],
		skipped: ["no static page or smoke/UI script found (add a smoke script or an HTML page)"],
		logs: [],
	};
	if (options.writeReport !== false) report.reportPath = writeWatchReportFile(report);
	return report;
}

export function formatWatchReport(report: WatchReport): string {
	const lines = [
		`watch: ${report.status} (${report.mode})`,
		...report.steps.map((step) => `  ${step}`),
		...report.issues.map((issue) => `issue: ${issue}`),
		...report.skipped.map((item) => `skipped: ${item}`),
	];
	if (report.reportPath) lines.push(`report: ${report.reportPath}`);
	lines.push("open apps were not closed, restarted, or killed");
	return lines.join("\n");
}

/** Prompt for the fix pass when watch finds a broken flow. */
export function buildWatchFixPrompt(report: WatchReport): string {
	const issues =
		report.issues.length > 0
			? report.issues.map((issue) => `- ${issue}`).join("\n")
			: "- watch reported a failed check";
	return `Crash watch found problems in ${report.cwd} (mode: ${report.mode}). Fix what breaks before the user sees it.\n${issues}\n\nRead the stack traces/logs, fix the root cause, then run the same check (aurel ui-check or npm run ${report.script ?? "smoke"}) and show the real result. Never close, restart, or kill a program the user has open; use a fresh headless browser or a temp profile. Do not ask for permission before fixing; stop only when the check passes or you report the real blocker.`;
}
