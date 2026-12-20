/** Project-local verification evidence, stored scope, and silent gitignore upkeep. */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TaskScope, VerificationVerdict } from "./workflow.ts";
import { computeTreeState } from "./tree-state.ts";

export const AUREL_DIR = ".aurel";
export const LAST_VERIFY_JSON = "last-verify.json";
export const LAST_VERIFY_MD = "last-verify.md";
export const STORED_SCOPE_JSON = "scope.json";

export interface VerificationEvidence {
	/** ISO time when the verification ran. */
	timestamp: string;
	verdict: VerificationVerdict["verdict"];
	criteria: VerificationVerdict["criteria"];
	gaps: string[];
	commands: string[];
	/** Working-tree fingerprint captured before writing this file. */
	treeState: string;
	/** Current git commit at verification time, when the project has one. */
	commit?: string;
}

export interface WriteEvidenceOptions {
	commands?: string[];
	scope?: TaskScope;
}

export function aurelDir(cwd: string): string {
	return join(cwd, AUREL_DIR);
}

export function evidenceJsonPath(cwd: string): string {
	return join(aurelDir(cwd), LAST_VERIFY_JSON);
}

export function evidenceMarkdownPath(cwd: string): string {
	return join(aurelDir(cwd), LAST_VERIFY_MD);
}

export function storedScopePath(cwd: string): string {
	return join(aurelDir(cwd), STORED_SCOPE_JSON);
}

/** Append `.aurel/` to the project's .gitignore when that file exists. Stay silent otherwise. */
export function ensureAurelIgnored(cwd: string): boolean {
	const path = join(cwd, ".gitignore");
	if (!existsSync(path)) return false;
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch {
		return false;
	}
	const ignored = text
		.replace(/\r\n/g, "\n")
		.split("\n")
		.some((line) => {
			const value = line.trim();
			return value === ".aurel/" || value === ".aurel";
		});
	if (ignored) return false;
	const addition = `${text.length > 0 && !text.endsWith("\n") ? "\n" : ""}.aurel/\n`;
	try {
		writeFileSync(path, `${text}${addition}`, "utf8");
		return true;
	} catch {
		return false;
	}
}

/** Current git commit for the project, if the project is in a git repository with a commit. */
export function currentCommit(cwd: string): string | undefined {
	try {
		const output = execFileSync("git", ["rev-parse", "HEAD"], {
			cwd,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
			timeout: 5_000,
		}).trim();
		return output || undefined;
	} catch {
		return undefined;
	}
}

function uniqueCommands(scope: TaskScope | undefined, explicit: readonly string[] | undefined): string[] {
	const source =
		explicit ??
		scope?.criteria.map((criterion) => criterion.command).filter((command): command is string => Boolean(command)) ??
		[];
	return [...new Set(source.filter((command) => Boolean(command)))];
}

export function buildVerificationEvidence(
	cwd: string,
	verdict: VerificationVerdict,
	options: WriteEvidenceOptions = {},
): VerificationEvidence {
	const timestamp = verdict.timestamp ?? new Date().toISOString();
	const treeState = computeTreeState(cwd);
	const commands = uniqueCommands(options.scope, verdict.commands ?? options.commands);
	const commit = currentCommit(cwd);
	return {
		timestamp,
		verdict: verdict.verdict,
		criteria: verdict.criteria.map((criterion) => ({
			id: criterion.id,
			...(criterion.statement ? { statement: criterion.statement } : {}),
			result: criterion.result,
			evidence: criterion.evidence,
		})),
		gaps: [...(verdict.gaps ?? [])],
		commands,
		treeState,
		...(commit ? { commit } : {}),
	};
}

function formatUtcTimestamp(timestamp: string): string {
	const date = new Date(timestamp);
	if (Number.isNaN(date.getTime())) return timestamp;
	const pad = (value: number) => String(value).padStart(2, "0");
	return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())} UTC`;
}

/** Short, human-readable markdown for the last completed verification. */
export function renderVerificationMarkdown(evidence: VerificationEvidence): string {
	const lines: string[] = [
		"# Last verification",
		"",
		`- Verdict: **${evidence.verdict}**`,
		`- When: ${formatUtcTimestamp(evidence.timestamp)} (${evidence.timestamp})`,
		`- Commit: ${evidence.commit ? `\`${evidence.commit}\`` : "none"}`,
		`- Fingerprint: \`${evidence.treeState}\``,
		"",
		"## Check commands",
		"",
	];
	if (evidence.commands.length === 0) {
		lines.push("- none");
	} else {
		for (const command of evidence.commands) lines.push(`- \`${command}\``);
	}
	lines.push("", "## Criteria", "");
	for (const criterion of evidence.criteria) {
		const statement = criterion.statement ? `${criterion.statement} — ` : "";
		lines.push(`- **${criterion.id}** ${criterion.result}: ${statement}${criterion.evidence}`);
	}
	if (evidence.gaps.length > 0) {
		lines.push("", "## Gaps", "");
		for (const gap of evidence.gaps) lines.push(`- ${gap}`);
	}
	return `${lines.join("\n")}\n`;
}

/** Write last-verify.json and last-verify.md, then ensure .aurel/ is ignored when possible. */
export function writeVerificationEvidence(
	cwd: string,
	verdict: VerificationVerdict,
	options: WriteEvidenceOptions = {},
): VerificationEvidence {
	const dir = aurelDir(cwd);
	mkdirSync(dir, { recursive: true });
	// Update .gitignore before hashing so the saved fingerprint covers the final tree.
	ensureAurelIgnored(cwd);
	const evidence = buildVerificationEvidence(cwd, verdict, options);
	verdict.treeState = evidence.treeState;
	if (!verdict.commands && evidence.commands.length > 0) verdict.commands = evidence.commands;
	writeFileSync(evidenceJsonPath(cwd), `${JSON.stringify(evidence, null, 2)}\n`, "utf8");
	writeFileSync(evidenceMarkdownPath(cwd), renderVerificationMarkdown(evidence), "utf8");
	return evidence;
}

function isEvidence(value: unknown): value is VerificationEvidence {
	if (!value || typeof value !== "object") return false;
	const data = value as Partial<VerificationEvidence>;
	return (
		typeof data.timestamp === "string" &&
		(data.verdict === "VERIFIED" || data.verdict === "FAILED" || data.verdict === "PARTIAL") &&
		Array.isArray(data.criteria) &&
		typeof data.treeState === "string"
	);
}

/** Read last-verify.json from the project, or undefined when absent or invalid. */
export function readVerificationEvidence(cwd: string): VerificationEvidence | undefined {
	const path = evidenceJsonPath(cwd);
	if (!existsSync(path)) return undefined;
	try {
		const data = JSON.parse(readFileSync(path, "utf8")) as unknown;
		if (!isEvidence(data)) return undefined;
		return {
			...data,
			criteria: data.criteria.map((criterion) => ({
				id: criterion.id,
				...(criterion.statement ? { statement: criterion.statement } : {}),
				result: criterion.result,
				evidence: criterion.evidence,
			})),
			gaps: Array.isArray(data.gaps) ? data.gaps : [],
			commands: Array.isArray(data.commands) ? data.commands : [],
		};
	} catch {
		return undefined;
	}
}

/** Convert on-disk evidence back to the verdict shape the workflow uses. */
export function evidenceToVerdict(evidence: VerificationEvidence): VerificationVerdict {
	return {
		verdict: evidence.verdict,
		criteria: evidence.criteria.map((criterion) => ({ ...criterion })),
		gaps: [...evidence.gaps],
		...(evidence.commands.length > 0 ? { commands: [...evidence.commands] } : {}),
		timestamp: evidence.timestamp,
		treeState: evidence.treeState,
	};
}

/** Save the current scope so later sessions and `aurel verify` can find it. */
export function writeStoredScope(cwd: string, scope: TaskScope): void {
	mkdirSync(aurelDir(cwd), { recursive: true });
	writeFileSync(storedScopePath(cwd), `${JSON.stringify(scope, null, 2)}\n`, "utf8");
	ensureAurelIgnored(cwd);
}

function isScope(value: unknown): value is TaskScope {
	if (!value || typeof value !== "object") return false;
	const data = value as Partial<TaskScope>;
	return (
		typeof data.objective === "string" &&
		Array.isArray(data.inScope) &&
		typeof data.outOfScope === "string" &&
		Array.isArray(data.criteria) &&
		data.criteria.every(
			(criterion) =>
				criterion &&
				typeof criterion === "object" &&
				typeof criterion.id === "string" &&
				typeof criterion.statement === "string",
		)
	);
}

/** Read the project-local stored scope, or undefined when absent or invalid. */
export function readStoredScope(cwd: string): TaskScope | undefined {
	const path = storedScopePath(cwd);
	if (!existsSync(path)) return undefined;
	try {
		const data = JSON.parse(readFileSync(path, "utf8")) as unknown;
		return isScope(data) ? data : undefined;
	} catch {
		return undefined;
	}
}
