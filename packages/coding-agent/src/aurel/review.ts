/** Review mode: a second pass over the diff for real bugs, secrets, injection, and broken edges. */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

export type ReviewSeverity = "blocker" | "warning";
export type ReviewKind = "secret" | "injection" | "bug" | "edge-case";

export interface ReviewFinding {
	severity: ReviewSeverity;
	kind: ReviewKind;
	title: string;
	detail: string;
	file?: string;
	line?: number;
}

export interface ReviewResult {
	cwd: string;
	reviewedAt: string;
	base: string;
	files: string[];
	findings: ReviewFinding[];
	/** True only when a real blocker was found. Warnings never block. */
	blocked: boolean;
	summary: string;
	diff: string;
}

export interface ReviewOptions {
	cwd: string;
	/** Explicit diff text (tests and callers that already captured a diff). */
	diff?: string;
	/** git diff base. Default HEAD so staged and unstaged changes are both covered. */
	base?: string;
	/** Optional second-pass reviewer (for example a separate model pass). */
	reviewer?: (diff: string, files: string[]) => Promise<ReviewFinding[]> | ReviewFinding[];
}

export function reviewBlockMessage(result: ReviewResult): string {
	if (!result.blocked) return "";
	const blockers = result.findings.filter((finding) => finding.severity === "blocker");
	const first = blockers[0];
	const where = first?.file ? ` in ${first.file}${first.line ? `:${first.line}` : ""}` : "";
	return `commit blocked by review: ${first?.title ?? "real finding"}${where}. ${first?.detail ?? ""}`.trim();
}

function gitOutput(cwd: string, args: string[]): string | undefined {
	try {
		return execFileSync("git", args, {
			cwd,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
			maxBuffer: 4 * 1024 * 1024,
		});
	} catch {
		return undefined;
	}
}

/** Collect the diff against HEAD plus untracked text files, capped so a huge tree stays quick. */
export function getReviewDiff(cwd: string, base = "HEAD", maxChars = 120_000): { diff: string; files: string[] } {
	let diff = gitOutput(cwd, ["diff", "--no-color", "--unified=2", base]) ?? "";
	const untracked = (gitOutput(cwd, ["ls-files", "--others", "--exclude-standard"]) ?? "")
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean);
	const seen = new Set<string>();
	for (const file of untracked) {
		if (existsSync(join(cwd, file))) {
			try {
				const content = readFileSync(join(cwd, file), "utf8");
				if (content.includes("\0")) continue;
				diff += `\n--- /dev/null\n+++ b/${file}\n@@ -0,0 +1,${content.split(/\r?\n/).length} @@\n${content
					.split(/\r?\n/)
					.map((line) => `+${line}`)
					.join("\n")}\n`;
			} catch {
				// Skip unreadable files.
			}
		}
	}
	const files: string[] = [];
	for (const line of diff.split(/\r?\n/)) {
		const match = line.match(/^\+\+\+\s+(?:b\/)?(.+)$/);
		if (match && match[1] !== "/dev/null" && !seen.has(match[1]!)) {
			seen.add(match[1]!);
			files.push(match[1]!);
		}
	}
	return { diff: diff.slice(0, maxChars), files };
}

interface AddedLine {
	file: string;
	line: number;
	text: string;
}

function addedLines(diff: string): AddedLine[] {
	const out: AddedLine[] = [];
	let file = "";
	let line = 0;
	for (const raw of diff.split(/\r?\n/)) {
		const header = raw.match(/^\+\+\+\s+(?:b\/)?(.+)$/);
		if (header) {
			file = header[1] === "/dev/null" ? "" : header[1]!;
			continue;
		}
		const hunk = raw.match(/^@@\s+-\d+(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/);
		if (hunk) {
			line = Number(hunk[1]);
			continue;
		}
		if (!file || raw.startsWith("---") || raw.startsWith("diff --git") || raw.startsWith("index ")) continue;
		if (raw.startsWith("+")) {
			out.push({ file, line, text: raw.slice(1) });
			line += 1;
		} else if (!raw.startsWith("-")) {
			line += 1;
		}
	}
	return out;
}

const SECRET_RULES: Array<{ pattern: RegExp; title: string; detail: string }> = [
	{
		pattern: /\bAKIA[0-9A-Z]{16}\b/,
		title: "AWS access key in diff",
		detail: "Remove the key and load it from the environment or a secret store.",
	},
	{
		pattern: /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/,
		title: "private key in diff",
		detail: "Never commit a private key. Remove it and rotate it.",
	},
	{
		pattern:
			/\b(?:sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,})\b/,
		title: "API token in diff",
		detail: "Remove the token, load it from env, and rotate the leaked value.",
	},
	{
		pattern: /\b(?:api[_-]?key|secret|password|passwd|token)\s*[:=]\s*["'][^"']{6,}["']/i,
		title: "hardcoded secret in diff",
		detail: "Move the value to an environment variable or secret store. Do not commit credentials.",
	},
];

const INJECTION_RULES: Array<{ pattern: RegExp; title: string; detail: string }> = [
	{
		pattern: /\beval\s*\(/,
		title: "eval on changed code",
		detail: "eval runs arbitrary code. Parse or dispatch explicitly instead.",
	},
	{
		pattern: /\bnew\s+Function\s*\(/,
		title: "dynamic Function constructor",
		detail: "The Function constructor runs arbitrary code. Use a fixed function or parser.",
	},
	{
		pattern: /\.innerHTML\s*=|dangerouslySetInnerHTML/,
		title: "raw HTML injection sink",
		detail: "Unescaped HTML can run script. Use textContent or sanitize the value first.",
	},
	{
		pattern: /(?:exec|execSync|spawn|spawnSync)\s*\([^\n]*(?:\$\{|\+\s*[A-Za-z_$])/,
		title: "shell command built from dynamic input",
		detail: "Pass arguments as an array to execFile/spawn without a shell, and validate user input.",
	},
	{
		pattern: /(?:query|execute|raw)\s*\(\s*[`'"][^\n]*(?:\$\{|\+\s*[A-Za-z_$])/,
		title: "SQL built from dynamic input",
		detail: "Use parameter placeholders instead of string concatenation.",
	},
];

const BUG_RULES: Array<{ pattern: RegExp; title: string; detail: string; severity?: ReviewSeverity }> = [
	{
		pattern: /^(?:<{7}|={7}|>{7})(?:\s|$)/,
		title: "merge conflict marker",
		detail: "Resolve the conflict before committing.",
	},
	{
		pattern: /\bdebugger\s*;/,
		title: "debugger statement",
		detail: "Remove debugger before committing; it pauses execution.",
		severity: "warning",
	},
	{
		pattern: /catch\s*(?:\([^)]*\))?\s*\{\s*\}/,
		title: "empty catch hides errors",
		detail: "Handle the error or record why it is safe to ignore.",
		severity: "warning",
	},
	{
		pattern: /\bwhile\s*\(\s*true\s*\)\s*\{/,
		title: "loop without a visible exit",
		detail: "Check that every path can break or return; otherwise the run can hang.",
		severity: "warning",
	},
	{
		pattern: /\bJSON\.parse\s*\(/,
		title: "unchecked JSON.parse",
		detail: "Wrap JSON.parse in try/catch or validate the input so bad data cannot crash the caller.",
		severity: "warning",
	},
];

function ruleFinding(
	rule: { pattern: RegExp; title: string; detail: string; severity?: ReviewSeverity },
	kind: ReviewKind,
	entry: AddedLine,
): ReviewFinding | undefined {
	if (!rule.pattern.test(entry.text)) return undefined;
	return {
		severity: rule.severity ?? "blocker",
		kind,
		title: rule.title,
		detail: rule.detail,
		file: entry.file,
		line: entry.line,
	};
}

/** Attack a diff for real findings. Only blockers (secrets, injection, conflict markers) block a commit. */
export function reviewDiffText(diff: string, files?: string[]): ReviewFinding[] {
	const entries = addedLines(diff);
	const findings: ReviewFinding[] = [];
	const seen = new Set<string>();
	const push = (finding: ReviewFinding | undefined) => {
		if (!finding) return;
		const key = `${finding.kind}:${finding.file}:${finding.line}:${finding.title}`;
		if (seen.has(key)) return;
		seen.add(key);
		findings.push(finding);
	};
	for (const entry of entries) {
		const trimmed = entry.text.trim();
		if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("#") || trimmed.startsWith("*")) continue;
		for (const rule of SECRET_RULES) push(ruleFinding(rule, "secret", entry));
		for (const rule of INJECTION_RULES) push(ruleFinding(rule, "injection", entry));
		for (const rule of BUG_RULES) push(ruleFinding(rule, "bug", entry));
	}
	if (files && files.length === 0 && findings.length > 0) {
		// Caller supplied files; keep findings as is.
	}
	return findings;
}

export async function runReview(options: ReviewOptions): Promise<ReviewResult> {
	const base = options.base ?? "HEAD";
	const collected =
		options.diff !== undefined ? { diff: options.diff, files: [] as string[] } : getReviewDiff(options.cwd, base);
	if (options.diff !== undefined) {
		const seen = new Set<string>();
		for (const line of options.diff.split(/\r?\n/)) {
			const match = line.match(/^\+\+\+\s+(?:b\/)?(.+)$/);
			if (match && match[1] !== "/dev/null" && !seen.has(match[1]!)) {
				seen.add(match[1]!);
				collected.files.push(match[1]!);
			}
		}
	}
	const findings = reviewDiffText(collected.diff, collected.files);
	if (options.reviewer) {
		try {
			const extra = await options.reviewer(collected.diff, collected.files);
			for (const item of Array.isArray(extra) ? extra : []) {
				if (item?.title) findings.push({ ...item, severity: item.severity === "warning" ? "warning" : "blocker" });
			}
		} catch {
			// A broken optional reviewer must not block on a guess.
		}
	}
	const blockers = findings.filter((finding) => finding.severity === "blocker");
	const warnings = findings.filter((finding) => finding.severity === "warning");
	const blocked = blockers.length > 0;
	const summary =
		collected.files.length === 0
			? "nothing changed; no findings"
			: blocked
				? `${blockers.length} real ${blockers.length === 1 ? "finding blocks" : "findings block"} the commit${warnings.length ? `, ${warnings.length} warning${warnings.length === 1 ? "" : "s"}` : ""}`
				: findings.length === 0
					? `no real findings in ${collected.files.length} changed ${collected.files.length === 1 ? "file" : "files"}`
					: `no blocking findings; ${warnings.length} warning${warnings.length === 1 ? "" : "s"}`;
	return {
		cwd: options.cwd,
		reviewedAt: new Date().toISOString(),
		base,
		files: collected.files,
		findings,
		blocked,
		summary,
		diff: collected.diff,
	};
}

/** True when a shell command contains `git commit` (including after && or ;). */
export function isGitCommitCommand(command: string, split: (command: string) => string[][]): boolean {
	for (const tokens of split(command)) {
		let index = 0;
		while (index < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[index]!)) index += 1;
		const first = tokens[index] ? basename(tokens[index]!) : "";
		if (first !== "git") continue;
		let cursor = index + 1;
		while (cursor < tokens.length) {
			const token = tokens[cursor]!;
			if (["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env", "--exec-path"].includes(token)) {
				cursor += 2;
				continue;
			}
			if (token.startsWith("-")) {
				cursor += 1;
				continue;
			}
			break;
		}
		if (tokens[cursor]?.toLowerCase() === "commit") return true;
	}
	return false;
}

/** Plain-text review report for CLI and notices. */
export function formatReviewResult(result: ReviewResult): string[] {
	const lines = [`review: ${result.summary}`];
	for (const finding of result.findings) {
		const where = finding.file ? ` ${finding.file}${finding.line ? `:${finding.line}` : ""}` : "";
		lines.push(
			`- ${finding.severity === "blocker" ? "BLOCK" : "warn"} ${finding.kind}${where}: ${finding.title}. ${finding.detail}`,
		);
	}
	return lines;
}

/** Short line for the proof record after a clean review. */
export function reviewProofLine(result: ReviewResult): string {
	return result.blocked ? `review blocked commit: ${result.summary}` : `review passed: ${result.summary}`;
}

/** Helper used by tests and goal commit code. */
export function reviewCwd(cwd: string, options: Omit<ReviewOptions, "cwd"> = {}): Promise<ReviewResult> {
	return runReview({ cwd, ...options });
}

/** The built-in review skill text, also part of the system prompt. */
export const REVIEW_SKILL = `## Review mode
Before each commit, read your diff for secrets, injection, conflict markers. Block only real findings;
show file and line; never commit around a blocker. Runs without being asked.`;
