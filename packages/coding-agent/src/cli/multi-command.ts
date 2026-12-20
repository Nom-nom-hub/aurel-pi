/** `aurel multi`: work one task across two project folders with per-folder verify and report. */

import {
	formatMultiRepoReport,
	type MultiFolderRunner,
	type RunMultiRepoOptions,
	runMultiRepoTask,
} from "../aurel/multi-repo.ts";
import { APP_NAME } from "../config.ts";
import { SettingsManager } from "../core/settings-manager.ts";

export const MULTI_USAGE = `Usage: ${APP_NAME} multi <second-folder> "<task>" [options]

Works one task across the current folder and a second project folder. Each
folder is worked and verified on its own, then reported per folder in
.aurel/multi-report.md. In safe mode (the default), touching a folder outside
the current one needs confirmation; pass --allow-outside after you confirm.

Options:
  --verify-a <cmd>   Verify command for the current folder (default: its own script)
  --verify-b <cmd>   Verify command for the second folder (default: its own script)
  --allow-outside    Confirm touching the second folder outside the current one
  --json             Print one JSON object
  --help, -h         Show this help

Exit codes:
  0  both folders passed their own verify
  1  at least one folder failed
  2  blocked or bad input`;

export interface MultiCommandOptions {
	cwd: string;
	agentDir?: string;
	stdout?: (line: string) => void;
	stderr?: (line: string) => void;
	offline?: boolean;
	runFolder?: MultiFolderRunner;
	runVerify?: RunMultiRepoOptions["runVerify"];
	writeReport?: boolean;
	now?: () => Date;
	safeMode?: boolean;
}

export async function runMultiCliCommand(args: string[], options: MultiCommandOptions): Promise<number> {
	const out = options.stdout ?? ((line: string) => console.log(line));
	const err = options.stderr ?? ((line: string) => console.error(line));
	let verifyA: string | undefined;
	let verifyB: string | undefined;
	let allowOutside = false;
	let json = false;
	const positional: string[] = [];
	for (let index = 0; index < args.length; index++) {
		const arg = args[index]!;
		if (arg === "--help" || arg === "-h") {
			out(MULTI_USAGE);
			return 0;
		}
		if (arg === "--json") {
			json = true;
			continue;
		}
		if (arg === "--allow-outside") {
			allowOutside = true;
			continue;
		}
		if (arg === "--verify-a" || arg === "--verify-b") {
			const value = args[++index];
			if (!value) {
				err(`multi: ${arg} needs a command`);
				return 2;
			}
			if (arg === "--verify-a") verifyA = value;
			else verifyB = value;
			continue;
		}
		if (arg.startsWith("--verify-a=") || arg.startsWith("--verify-b=")) {
			const [flag, ...rest] = arg.split("=");
			const value = rest.join("=");
			if (!value) {
				err(`multi: ${flag} needs a command`);
				return 2;
			}
			if (flag === "--verify-a") verifyA = value;
			else verifyB = value;
			continue;
		}
		if (arg.startsWith("-")) {
			err(`multi: unknown option ${arg}`);
			return 2;
		}
		positional.push(arg);
	}
	const [secondFolder, ...taskParts] = positional;
	const task = taskParts.join(" ").trim();
	if (!secondFolder || !task) {
		err(`multi: missing second folder or task\n\n${MULTI_USAGE}`);
		return 2;
	}
	let safeMode = options.safeMode;
	if (safeMode === undefined) {
		try {
			safeMode = SettingsManager.create(options.cwd, options.agentDir ?? options.cwd).getSafeMode();
		} catch {
			safeMode = true;
		}
	}
	const report = await runMultiRepoTask({
		cwd: options.cwd,
		secondFolder,
		task,
		safeMode,
		allowOutside,
		...(verifyA ? { verifyCurrent: verifyA } : {}),
		...(verifyB ? { verifySecond: verifyB } : {}),
		...(options.runFolder ? { runFolder: options.runFolder } : {}),
		...(options.runVerify ? { runVerify: options.runVerify } : {}),
		...(options.agentDir ? { agentDir: options.agentDir } : {}),
		...(options.writeReport === false ? { writeReport: false } : {}),
		...(options.now ? { now: options.now } : {}),
	});
	if (json) out(JSON.stringify(report));
	else for (const line of formatMultiRepoReport(report).split("\n")) out(line);
	if (report.blocked) return 2;
	return report.ok ? 0 : 1;
}
