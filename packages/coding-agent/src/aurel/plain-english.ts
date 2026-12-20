/** Map plain-English asks to real AUREL actions instead of guessing. */

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type PlainEnglishAction = "rewind" | "search" | "test-profile" | "explain";

export interface PlainEnglishMatch {
	action: PlainEnglishAction;
	/** The real action or command to use. */
	command: string;
	/** One-line explanation for the user. */
	summary: string;
	/** What the agent should do next. */
	instruction: string;
	/** A file mentioned in the ask, when one is present. */
	file?: string;
}

const EXPLAIN_TARGET =
	/(?:this|that|the|a|an)\s+(file|code|function|module|file `?[\w./-]+`?|class|component|script|folder)|`?([\w./-]+\.(?:ts|tsx|js|jsx|py|go|rs|rb|java|css|html|json|md|sh))`?/i;

function extractFile(text: string): string | undefined {
	const match = text.match(/`?([\w./-]+\.(?:ts|tsx|js|jsx|py|go|rs|rb|java|css|html|json|md|sh))`?/i);
	return match?.[1];
}

/** Recognize a small set of safe plain-English asks. Returns undefined when the ask is not one of them. */
export function matchPlainEnglish(text: string): PlainEnglishMatch | undefined {
	const trimmed = text.trim();
	if (!trimmed) return undefined;
	const lower = trimmed.toLowerCase().replace(/\s+/g, " ");
	const file = extractFile(trimmed);

	if (
		/\bundo\b.*\b(last|my|that|recent)\b.*\b(change|changes|edit|commit|step)\b/.test(lower) ||
		/\b(revert|roll ?back)\b.*\b(last|my|that|recent)\b.*\b(change|changes|edit|commit)\b/.test(lower) ||
		/^(please\s+)?undo (that|it|my last change|the last change|last change)\.?$/.test(lower)
	) {
		return {
			action: "rewind",
			command: "/rewind last",
			summary: "undo the last change with the rewind action",
			instruction: "Use the rewind action to undo the last change. Do not edit files by hand to fake an undo.",
		};
	}

	if (
		/\b(find|show|locate|track|search)\b.*\bwhere\b.*\b(breaks?|fails?|failing|bug|error|broke|breaking)\b/.test(
			lower,
		) ||
		/\bwhere (does|do) (this|it|the [\w-]+) (break|breaks|fail|fails)\b/.test(lower) ||
		/\bfind where this breaks\b/.test(lower) ||
		/\bwhere is (this|it) break(?:ing)?\b/.test(lower)
	) {
		return {
			action: "search",
			command: "grep / find / search + read",
			summary: "search the code and tests for the failure site",
			instruction:
				"Search the code, tests, and recent changes for the failure site (grep, find, read), reproduce the failure, and point to path:line. Do not guess.",
		};
	}

	if (
		/\b(make|makes|making|speed up|accelerate)\b.*\btests?\b.*\bfaster\b/.test(lower) ||
		/\btests?\b.*\b(slow|slower|slowest|taking too long)\b/.test(lower) ||
		/\b(profile|profiling)\b.*\btests?\b/.test(lower) ||
		/\btests?\b.*\bprofil(e|ing)\b/.test(lower)
	) {
		return {
			action: "test-profile",
			command: "profile test run (timed test command)",
			summary: "profile the test run to find the slow files",
			instruction:
				"Profile the test suite: run the project test command with timing, find the slowest files or tests, and optimize the real bottleneck. Show before and after timings.",
		};
	}

	if (
		/^(please\s+)?explain\b/.test(lower) &&
		(EXPLAIN_TARGET.test(lower) || /\bexplain (this|that|it)\b/.test(lower) || file !== undefined)
	) {
		return {
			action: "explain",
			command: file ? `/explain ${file}` : "/explain",
			summary: "explain the code with the explain action",
			instruction:
				"Use the explain action: read the file, then explain what it does, its inputs, outputs, and risks with path:line references.",
			...(file ? { file } : {}),
		};
	}
	return undefined;
}

/** Built-in guidance line and safe examples. */
export const PLAIN_ENGLISH_GUIDANCE =
	"Plain asks map to real actions: undo my last change -> /rewind last; find where this breaks -> search code and tests; make the tests faster -> profile slow tests; explain this file -> /explain. Map to the real action; do not guess.";

/** Dynamic prompt line when the current ask matched a plain-English pattern. */
export function renderPlainEnglishMatch(match: PlainEnglishMatch): string {
	return `Plain-English ask -> ${match.action} (${match.command}). ${match.instruction}`;
}

export interface TestProfileRun {
	ms: number;
	exitCode: number | null;
	output: string;
}

export interface TestProfileResult {
	command: string;
	runs: TestProfileRun[];
	totalMs: number;
	averageMs: number;
	slowest?: string;
}

export interface RunTestProfileOptions {
	cwd: string;
	command?: string;
	runs?: number;
	/** Injectable runner for tests. */
	run?: (command: string, cwd: string) => TestProfileRun;
	now?: () => number;
}

function detectTestCommand(cwd: string): string | undefined {
	const packagePath = join(cwd, "package.json");
	if (!existsSync(packagePath)) return undefined;
	try {
		const pkg = JSON.parse(readFileSync(packagePath, "utf8")) as { scripts?: Record<string, string> };
		if (pkg.scripts?.test) return "npm test";
		if (pkg.scripts?.["test:unit"]) return "npm run test:unit";
	} catch {
		return undefined;
	}
	return undefined;
}

function slowestLine(output: string): string | undefined {
	const lines = output
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean);
	const timed = lines
		.map((line) => {
			const match = line.match(/(\d+(?:\.\d+)?)\s*(ms|s)\b/i);
			if (!match) return undefined;
			const value = Number(match[1]) * (match[2]!.toLowerCase() === "s" ? 1000 : 1);
			return { line, value };
		})
		.filter((item): item is { line: string; value: number } => item !== undefined)
		.sort((a, b) => b.value - a.value);
	return timed[0]?.line;
}

function defaultTestRun(command: string, cwd: string): TestProfileRun {
	const start = Date.now();
	const isWindows = process.platform === "win32";
	const result = spawnSync(
		isWindows ? "cmd.exe" : "bash",
		isWindows ? ["/d", "/s", "/c", command] : ["-lc", command],
		{
			cwd,
			encoding: "utf8",
			timeout: 5 * 60_000,
			stdio: ["ignore", "pipe", "pipe"],
		},
	);
	const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
	return { ms: Date.now() - start, exitCode: result.status, output: output.slice(-8000) };
}

/** Time the project test command so "make the tests faster" starts from real numbers. */
export function runTestProfile(options: RunTestProfileOptions): TestProfileResult {
	const command = options.command ?? detectTestCommand(options.cwd);
	if (!command) throw new Error("no test script found in package.json; pass a test command");
	const count = Math.max(1, Math.min(5, Math.floor(options.runs ?? 1)));
	const run = options.run ?? defaultTestRun;
	const runs: TestProfileRun[] = [];
	for (let index = 0; index < count; index++) runs.push(run(command, options.cwd));
	const totalMs = runs.reduce((sum, item) => sum + item.ms, 0);
	const slowest = slowestLine(runs.map((item) => item.output).join("\n"));
	return {
		command,
		runs,
		totalMs,
		averageMs: Math.round(totalMs / runs.length),
		...(slowest ? { slowest } : {}),
	};
}

export function formatTestProfile(result: TestProfileResult): string {
	const lines = [
		`test profile: ${result.command}`,
		`runs: ${result.runs.length} · average ${result.averageMs} ms · total ${result.totalMs} ms`,
	];
	for (const [index, run] of result.runs.entries()) {
		lines.push(`run ${index + 1}: ${run.ms} ms · exit ${run.exitCode ?? "timeout"}`);
	}
	if (result.slowest) lines.push(`slowest line: ${result.slowest}`);
	return lines.join("\n");
}
