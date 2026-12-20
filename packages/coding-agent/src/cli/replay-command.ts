/** `aurel replay`: open and read one shared AUREL run file. */

import { existsSync, readdirSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { readRunExport, renderRunExport, runsDir } from "../aurel/share-run.ts";
import { APP_NAME } from "../config.ts";

export const REPLAY_USAGE = `Usage: ${APP_NAME} replay [<run-file>] [--json]

Opens one shared run file (created by /export-run, a sane JSON file with
messages, commands, results, diffs, and proofs). Prints a readable replay, or
the raw JSON with --json. Without a file, lists run files in .aurel/runs/.

Options:
  --json            Print the run JSON instead of the readable replay
  --help, -h        Show this help`;

export interface ReplayCommandOptions {
	cwd: string;
	stdout?: (line: string) => void;
	stderr?: (line: string) => void;
}

export async function runReplayCliCommand(args: string[], options: ReplayCommandOptions): Promise<number> {
	const out = options.stdout ?? ((line: string) => console.log(line));
	const err = options.stderr ?? ((line: string) => console.error(line));
	let json = false;
	let file: string | undefined;
	for (const arg of args) {
		if (arg === "--help" || arg === "-h") {
			out(REPLAY_USAGE);
			return 0;
		}
		if (arg === "--json") {
			json = true;
			continue;
		}
		if (arg.startsWith("-")) {
			err(`replay: unknown option ${arg}`);
			return 2;
		}
		if (file) {
			err("replay: give one run file");
			return 2;
		}
		file = arg;
	}
	if (!file) {
		const dir = runsDir(options.cwd);
		if (!existsSync(dir)) {
			out("no run files yet; create one with /export-run");
			return 0;
		}
		const files = readdirSync(dir)
			.filter((name) => name.endsWith(".json"))
			.sort()
			.map((name) => join(dir, name));
		if (files.length === 0) out("no run files yet; create one with /export-run");
		else for (const path of files) out(path);
		return 0;
	}
	const path = isAbsolute(file) ? file : resolve(options.cwd, file);
	if (!existsSync(path)) {
		err(`replay: run file not found: ${path}`);
		return 2;
	}
	try {
		const run = readRunExport(path);
		if (json) out(JSON.stringify(run, null, 2));
		else for (const line of renderRunExport(run).split("\n")) out(line);
		return 0;
	} catch (error) {
		err(`replay: ${error instanceof Error ? error.message : String(error)}`);
		return 2;
	}
}
