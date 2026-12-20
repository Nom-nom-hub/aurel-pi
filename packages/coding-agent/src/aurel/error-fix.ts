/** Paste an error and get a fix: recognize stack traces, test failures, and bug reports. */

export type ErrorReportKind = "stack-trace" | "test-output" | "bug-report";

export interface ErrorReport {
	detected: boolean;
	kind?: ErrorReportKind;
	summary: string;
	evidence: string[];
}

const STACK_PATTERNS = [
	/^\s*at\s+(?:async\s+)?[^\n]+\(?[^)\n]*:\d+:\d+\)?/m,
	/^\s*at\s+[^\n]+:\d+/m,
	/Traceback \(most recent call last\)/,
	/^\s*File ".*", line \d+/m,
	/^\s*(?:panic:|goroutine \d+ \[)/m,
	/^\s*#\d+\s+0x[0-9a-f]+\s+/m,
	/^\s*Caused by:\s+/m,
	/^\s*Exception in thread "/m,
];

const TEST_PATTERNS = [
	/\bFAIL(?:ED)?\b/,
	/AssertionError|AssertionFailedError|assert(?:ion)? failed/i,
	/^\s*(?:✕|✗|×|not ok \d+)/m,
	/\bTests?:\s*(?:\d+\s+failed|failed)/i,
	/\bTest Files?\s+\d+\s+failed/i,
	/\bexpect\([^\n]*\)\.(?:toBe|toEqual|toContain|toThrow|toHaveLength|toMatch)/,
	/npm ERR!|exit code [1-9]\d*/i,
	/PASS\s+\S+\s+FAIL|FAIL\s+\S+\.(?:test|spec)\./,
];

const BUG_REPORT_PATTERN =
	/\b(?:bug|broken|doesn'?t work|does not work|not working|fails?|failing|crash(?:es|ed)?|blank|wrong|regression|stuck|nothing happens|stays the same|stays blank|opens? but)\b/i;

function stripNoise(lines: string[]): string[] {
	return lines.map((line) => line.replace(/\x1b\[[0-9;]*m/g, "").trimEnd()).filter((line) => line.trim().length > 0);
}

function firstMatch(lines: string[], patterns: RegExp[]): string | undefined {
	for (const pattern of patterns) {
		const found = lines.find((line) => pattern.test(line));
		if (found) return found.trim();
	}
	return undefined;
}

function summarize(kind: ErrorReportKind, lines: string[]): string {
	const stack = firstMatch(lines, [
		/^[A-Za-z_$][\w.$]*(?:Error|Exception)\b[^\n]*/,
		/Traceback \(most recent call last\)/,
		/panic:[^\n]*/,
		/^\s*at\s+[^\n]+:\d+/,
	]);
	const test = firstMatch(lines, [
		/^\s*(?:FAIL|✕|✗|×|not ok)\b[^\n]*/,
		/AssertionError[^\n]*/,
		/Expected[^\n]*Received[^\n]*/,
	]);
	const chosen = (kind === "test-output" ? test : stack) ?? test ?? stack ?? lines[0] ?? kind;
	return chosen.replace(/\s+/g, " ").trim().slice(0, 180);
}

/** Recognize text pasted from a terminal, a test run, or a short bug report. */
export function detectErrorReport(text: string): ErrorReport {
	const raw = String(text ?? "");
	const lines = stripNoise(raw.split(/\r?\n/));
	if (lines.length === 0) return { detected: false, summary: "", evidence: [] };
	const stackHits = STACK_PATTERNS.filter((pattern) => pattern.test(raw));
	const testHits = TEST_PATTERNS.filter((pattern) => pattern.test(raw));
	const hasBugWords = BUG_REPORT_PATTERN.test(raw);
	const codeFence = /```(?:[a-z]+)?\s*\n/i.test(raw);
	let kind: ErrorReportKind | undefined;
	if (stackHits.length > 0 || /Traceback|Exception in thread|panic:/.test(raw)) kind = "stack-trace";
	if (testHits.length > 0) kind = kind === "stack-trace" ? "stack-trace" : "test-output";
	if (
		!kind &&
		((hasBugWords && lines.length >= 3 && !codeFence) ||
			(hasBugWords && /(?:although|but|however|stays|blank|broken|not working|does not work)/i.test(raw)))
	)
		kind = "bug-report";
	if (!kind) return { detected: false, summary: "", evidence: [] };
	const evidence = lines
		.filter(
			(line) =>
				STACK_PATTERNS.some((p) => p.test(line)) ||
				TEST_PATTERNS.some((p) => p.test(line)) ||
				/error|exception|expected|received/i.test(line),
		)
		.slice(0, 5);
	return {
		detected: true,
		kind,
		summary: summarize(kind, lines),
		evidence: (evidence.length > 0 ? evidence : lines.slice(0, 3)).map((line) => line.trim().slice(0, 200)),
	};
}

/** Prompt section that makes the agent reproduce with a failing test before fixing. */
export function renderErrorFixSection(report: ErrorReport): string {
	if (!report.detected) return "";
	const kind =
		report.kind === "stack-trace"
			? "stack trace"
			: report.kind === "test-output"
				? "failing test output"
				: "bug report";
	const lines = [
		"## Fix a pasted error",
		`The user pasted a ${kind}: ${report.summary}`,
		...(report.evidence.length > 0 ? ["Captured lines:", ...report.evidence.map((line) => `- ${line}`)] : []),
		"",
		"Do this in order:",
		"1. Find the cause in the repository. Read the files in the stack or the code behind the failing behavior before you change it.",
		"2. Reproduce the bug with a failing regression test FIRST. Run it and keep the failing output as proof of reproduction.",
		"3. Make the smallest fix that turns that test green. Keep the regression test in the repo so the bug stays fixed.",
		"4. Run the regression test and the project's check. Commit the fix and the test together as the user, with no AI trailer.",
		"5. If you cannot fix it, leave the failing test in place and report its path, the failing output, and why the fix could not be made.",
		"Do not call the bug fixed without a passing regression test.",
	];
	return lines.join("\n");
}
