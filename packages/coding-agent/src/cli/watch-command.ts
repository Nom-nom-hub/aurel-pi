/** `aurel watch`: run the app check, read logs/console errors, report issues, optionally run the fix pass. */

import {
	buildWatchFixPrompt,
	formatWatchReport,
	runWatch,
	type WatchOptions,
	type WatchReport,
} from "../aurel/watch.ts";
import { APP_NAME } from "../config.ts";
import { runHeadlessCliCommand } from "./run-command.ts";

export const WATCH_USAGE = `Usage: ${APP_NAME} watch [options]

Runs the app check and catches crashes before the user sees them:
- static site: serves the page and clicks the main flows in a fresh headless
  browser (mobile menu, theme toggle), using the same browser path as ui-check;
- project with a smoke/UI script: runs it and reads the logs and errors.
It never closes, restarts, or kills an app the user has open.

Options:
  --no-browser      Skip browser discovery (report the UI check as skipped)
  --fix             After finding issues, run a headless fix pass and re-check
  --json            Print one JSON object
  --help, -h        Show this help

Exit codes:
  0  clean, skipped with names, or fixed
  1  issues found (or fix pass failed)
  2  bad input`;

export interface WatchCommandOptions {
	cwd: string;
	agentDir?: string;
	stdout?: (line: string) => void;
	stderr?: (line: string) => void;
	offline?: boolean;
	/** Test hooks. */
	noBrowser?: boolean;
	driver?: WatchOptions["driver"];
	runSmoke?: WatchOptions["runSmoke"];
	runFix?: (report: WatchReport) => Promise<number>;
	/** Skip writing the report file (tests). */
	writeReport?: boolean;
}

export async function runWatchCliCommand(args: string[], options: WatchCommandOptions): Promise<number> {
	const out = options.stdout ?? ((line: string) => console.log(line));
	const err = options.stderr ?? ((line: string) => console.error(line));
	let json = false;
	let fix = false;
	let noBrowser = options.noBrowser ?? false;
	for (const arg of args) {
		if (arg === "--help" || arg === "-h") {
			out(WATCH_USAGE);
			return 0;
		}
		if (arg === "--json") {
			json = true;
			continue;
		}
		if (arg === "--no-browser") {
			noBrowser = true;
			continue;
		}
		if (arg === "--fix") {
			fix = true;
			continue;
		}
		err(`watch: unknown option ${arg}`);
		return 2;
	}
	const report = await runWatch({
		cwd: options.cwd,
		noBrowser,
		...(options.driver ? { driver: options.driver } : {}),
		...(options.runSmoke ? { runSmoke: options.runSmoke } : {}),
		...(options.writeReport === false ? { writeReport: false } : {}),
	});
	if (json) out(JSON.stringify(report));
	else for (const line of formatWatchReport(report).split("\n")) out(line);
	if (report.status !== "issues") return 0;
	if (!fix) return 1;
	const runFix =
		options.runFix ??
		(async (found: WatchReport) => {
			if (!options.agentDir) return 1;
			return runHeadlessCliCommand([buildWatchFixPrompt(found)], {
				cwd: options.cwd,
				agentDir: options.agentDir,
				offline: options.offline,
				stdout: (line) => out(line),
				stderr: (line) => err(line),
			});
		});
	return runFix(report);
}
