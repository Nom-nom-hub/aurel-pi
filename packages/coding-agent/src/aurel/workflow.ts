/**
 * AUREL Lead/Verifier workflow: scope and plan parsing, verifier prompt
 * construction, verdict parsing, state machine, completion guard, and
 * session-log restore. Pure module: no UI or provider dependencies.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { SessionEntry } from "../core/session-manager.ts";

export const AUREL_ENTRY_TYPES = {
	scope: "aurel.scope",
	plan: "aurel.plan",
	verdict: "aurel.verdict",
	edit: "aurel.edit",
} as const;

export type VerificationState = "unverified" | "verified" | "stale";
export type VerificationMode = "auto" | "always" | "off";
export type CriterionResult = "PASS" | "FAIL" | "MISSING";
export type OverallVerdict = "VERIFIED" | "FAILED" | "PARTIAL";

export interface AcceptanceCriterion {
	id: string;
	statement: string;
	/** Command that proves the criterion, when one exists. */
	command?: string;
}

export interface TaskScope {
	objective: string;
	inScope: string[];
	outOfScope: string;
	criteria: AcceptanceCriterion[];
	/** The user request that started this task, kept for the verifier. */
	originalRequest?: string;
	/** File that supplied the proving commands, when they came from AUREL.md. */
	commandSource?: string;
}

export interface PlanStep {
	step: string;
	criteria: string[];
}

export interface TaskPlan {
	steps: PlanStep[];
}

export interface CriterionVerdict {
	id: string;
	statement?: string;
	result: CriterionResult;
	evidence: string;
}

export interface VerificationVerdict {
	verdict: OverallVerdict;
	criteria: CriterionVerdict[];
	gaps: string[];
	/** Check commands declared in the scope when the verdict was produced. */
	commands?: string[];
	raw?: string;
	timestamp?: string;
	/** Working-tree fingerprint captured when this verdict was produced. */
	treeState?: string;
}

export interface ScopeParseResult {
	ok: boolean;
	scope?: TaskScope;
	errors: string[];
	warnings: string[];
}

export interface PlanParseResult {
	ok: boolean;
	plan?: TaskPlan;
	errors: string[];
}

export interface VerdictParseResult {
	ok: boolean;
	verdict?: VerificationVerdict;
	errors: string[];
}

export interface CompletionGuard {
	allowed: boolean;
	message: string;
}

export const SCOPE_CRITERIA_MIN = 2;
export const SCOPE_CRITERIA_MAX = 6;

/** Read the proving commands from AUREL.md when it exists in the project root. */
export function readAurelMdCommands(cwd: string): { path: string; commands: string[] } | undefined {
	const path = join(cwd, "AUREL.md");
	if (!existsSync(path)) return undefined;
	try {
		return { path, commands: parseAurelMdCommands(readFileSync(path, "utf8")) };
	} catch {
		return { path, commands: [] };
	}
}

/** Extract commands from the `The commands that must pass` section of AUREL.md. */
export function parseAurelMdCommands(markdown: string): string[] {
	const lines = markdown.replace(/\r\n/g, "\n").split("\n");
	const commands: string[] = [];
	const seen = new Set<string>();
	let inSection = false;
	let inFence = false;
	const add = (value: string) => {
		const command = value.trim().replace(/^`+|`+$/g, "").trim();
		if (!command || command.startsWith("#")) return;
		if (seen.has(command)) return;
		seen.add(command);
		commands.push(command);
	};
	for (const rawLine of lines) {
		const line = rawLine.trim();
		if (/^#{1,6}\s+/.test(line)) {
			inFence = false;
			const heading = line.replace(/^#{1,6}\s+/, "").replace(/\s+#+\s*$/, "").trim().toLowerCase();
			inSection = /^(?:the\s+)?commands that must pass$/.test(heading);
			continue;
		}
		if (!inSection) continue;
		if (line.startsWith("```")) {
			inFence = !inFence;
			continue;
		}
		if (inFence) {
			add(line);
			continue;
		}
		const listMatch = line.match(/^(?:[-*]|\d+[.)])\s+(.+)$/);
		if (!listMatch) continue;
		const item = listMatch[1].trim();
		const codeMatch = item.match(/^`([^`]+)`/);
		if (codeMatch) add(codeMatch[1]);
		else add(item);
	}
	return commands;
}

export function scopeTemplate(): string {
	return `objective: <one sentence: what this task must achieve>

in scope:
- path/to/file.ts
- path/to/other.ts

out of scope: <what must not change>

criteria:
- C1: <checkable statement> | check: <command that proves it>
- C2: <checkable statement>`;
}

export function planTemplate(): string {
	return `1. <first step> -> C1
2. <second step> -> C1, C2`;
}

function stripListMarker(line: string): string {
	return line.replace(/^\s*(?:[-*]|\d+[.)])\s+/, "").trim();
}

function splitCriterionLine(line: string, index: number): { criterion?: AcceptanceCriterion; error?: string } {
	const raw = stripListMarker(line).replace(/^\[[ xX]\]\s*/, "").trim();
	if (!raw) return { error: `criterion ${index} is empty` };
	const commandMatch = raw.match(/\s*\|\s*(?:check|run|command)\s*:\s*(.+)$/i);
	const body = commandMatch ? raw.slice(0, commandMatch.index).trim() : raw;
	const command = commandMatch ? commandMatch[1].trim() : undefined;
	const idMatch = body.match(/^([A-Za-z]+\d+|C\d+|\d+)\s*[:.)-]\s*(.+)$/i);
	if (idMatch) {
		const normalizedId = /^c?\d+$/i.test(idMatch[1]) ? `C${idMatch[1].replace(/^c/i, "")}` : idMatch[1];
		return {
			criterion: {
				id: normalizedId,
				statement: idMatch[2].trim(),
				...(command ? { command } : {}),
			},
		};
	}
	return {
		criterion: {
			id: `C${index}`,
			statement: body,
			...(command ? { command } : {}),
		},
	};
}

/**
 * Parse the editable scope text into a validated scope.
 * Errors: missing objective, no in-scope files, wrong criteria count, empty or
 * duplicate criteria. A criterion without a command is allowed and warned.
 */
export function parseScope(input: string): ScopeParseResult {
	const errors: string[] = [];
	const warnings: string[] = [];
	const lines = input.replace(/\r\n/g, "\n").split("\n");
	let objective = "";
	let outOfScope = "";
	const inScope: string[] = [];
	const criterionLines: string[] = [];
	let section: "objective" | "inScope" | "outOfScope" | "criteria" | undefined;

	for (const rawLine of lines) {
		const line = rawLine.trim();
		if (!line) continue;
		const normalized = line.toLowerCase().replace(/^#+\s*/, "").replace(/^\*\*|\*\*$/g, "");
		if (/^objective\s*:/.test(normalized)) {
			objective = line.replace(/^[^:]*:\s*/, "").trim();
			section = "objective";
			continue;
		}
		if (/^(in[- ]scope|in-scope files|files in scope)\s*:/.test(normalized)) {
			section = "inScope";
			const inline = line.replace(/^[^:]*:\s*/, "").trim();
			if (inline) {
				for (const item of inline.split(/[,;]/)) {
					const value = item.trim();
					if (value) inScope.push(value);
				}
			}
			continue;
		}
		if (/^(out[- ]of[- ]scope|out of scope|not in scope)\s*:/.test(normalized)) {
			section = "outOfScope";
			outOfScope = line.replace(/^[^:]*:\s*/, "").trim();
			continue;
		}
		if (/^(acceptance\s+)?criteria\s*:/.test(normalized) || normalized === "acceptance criteria") {
			section = "criteria";
			const inline = line.replace(/^[^:]*:\s*/, "").trim();
			if (inline && /^[:\s]*$/.test(line.slice(line.indexOf(":") + 1))) continue;
			if (inline && line.includes(":") && !/^acceptance\s+criteria$/i.test(normalized)) {
				const rest = line.slice(line.indexOf(":") + 1).trim();
				if (rest) criterionLines.push(rest);
			}
			continue;
		}
		if (section === "objective") {
			objective = `${objective} ${line}`.trim();
			continue;
		}
		if (section === "inScope") {
			const item = stripListMarker(line);
			if (item) inScope.push(item);
			continue;
		}
		if (section === "outOfScope") {
			outOfScope = `${outOfScope} ${line}`.trim();
			continue;
		}
		if (section === "criteria") {
			criterionLines.push(line);
		}
	}

	const criteria: AcceptanceCriterion[] = [];
	const seenIds = new Set<string>();
	for (const line of criterionLines) {
		if (!line.trim()) continue;
		const parsed = splitCriterionLine(line, criteria.length + 1);
		if (parsed.error) {
			errors.push(parsed.error);
			continue;
		}
		if (!parsed.criterion) continue;
		const criterion = parsed.criterion;
		if (!criterion.statement) {
			errors.push(`criterion ${criterion.id} has no statement`);
			continue;
		}
		if (seenIds.has(criterion.id)) {
			errors.push(`duplicate criterion id ${criterion.id}`);
			continue;
		}
		seenIds.add(criterion.id);
		criteria.push(criterion);
	}

	if (!objective) errors.push("missing objective");
	if (inScope.length === 0) errors.push("missing in-scope files");
	if (criteria.length < SCOPE_CRITERIA_MIN || criteria.length > SCOPE_CRITERIA_MAX) {
		errors.push(`scope needs ${SCOPE_CRITERIA_MIN} to ${SCOPE_CRITERIA_MAX} acceptance criteria (found ${criteria.length})`);
	}
	for (const criterion of criteria) {
		if (!criterion.command) {
			warnings.push(`criterion ${criterion.id} has no command; verification will rely on file evidence`);
		}
	}
	if (!outOfScope.trim()) warnings.push("out-of-scope note is empty");

	if (errors.length > 0) return { ok: false, errors, warnings };
	return {
		ok: true,
		errors,
		warnings,
		scope: { objective, inScope, outOfScope, criteria },
	};
}

export function toScopeText(scope: TaskScope): string {
	const lines: string[] = [`objective: ${scope.objective}`, "", "in scope:"];
	for (const file of scope.inScope) lines.push(`- ${file}`);
	lines.push("", `out of scope: ${scope.outOfScope}`, "", "criteria:");
	for (const criterion of scope.criteria) {
		const command = criterion.command ? ` | check: ${criterion.command}` : "";
		lines.push(`- ${criterion.id}: ${criterion.statement}${command}`);
	}
	return `${lines.join("\n")}\n`;
}

/** Parse ordered plan steps. Each step must map to at least one known criterion. */
export function parsePlan(input: string, scope?: TaskScope): PlanParseResult {
	const errors: string[] = [];
	const steps: PlanStep[] = [];
	const known = new Set((scope?.criteria ?? []).map((criterion) => criterion.id.toLowerCase()));
	const lines = input.replace(/\r\n/g, "\n").split("\n");
	for (const rawLine of lines) {
		const line = rawLine.trim();
		if (!line) continue;
		const cleaned = stripListMarker(line);
		const mappingMatch = cleaned.match(/^(.*?)(?:\s*(?:->|=>|→)\s*)(.+)$/);
		const stepText = (mappingMatch ? mappingMatch[1] : cleaned).trim();
		const mappingText = mappingMatch ? mappingMatch[2].trim() : "";
		if (!stepText) {
			errors.push("empty plan step");
			continue;
		}
		const ids = mappingText
			.split(/[,\s]+/)
			.map((part) => part.trim().replace(/^\[|\]$/g, ""))
			.filter(Boolean)
			.map((id) => (/^c?\d+$/i.test(id) ? `C${id.replace(/^c/i, "")}` : id));
		if (ids.length === 0) {
			errors.push(`step "${stepText}" is not mapped to a criterion`);
			continue;
		}
		for (const id of ids) {
			if (scope && !known.has(id.toLowerCase())) {
				errors.push(`step "${stepText}" maps to unknown criterion ${id}`);
			}
		}
		steps.push({ step: stepText, criteria: ids });
	}
	if (steps.length === 0 && errors.length === 0) errors.push("plan has no steps");
	if (errors.length > 0) return { ok: false, errors };
	return { ok: true, plan: { steps }, errors };
}

export function toPlanText(plan: TaskPlan): string {
	return `${plan.steps.map((step, index) => `${index + 1}. ${step.step} -> ${step.criteria.join(", ")}`).join("\n")}\n`;
}

export interface VerifierPromptInput {
	scope: TaskScope;
	originalRequest?: string;
	status?: string;
	diff?: string;
}

/**
 * Build the verifier prompt from artifacts only. The function has no access to
 * lead messages, reasoning, or chat history by construction.
 */
export function buildVerifierPrompt(input: VerifierPromptInput): string {
	const { scope } = input;
	const request = input.originalRequest ?? scope.originalRequest ?? "(not recorded)";
	const criteria = scope.criteria
		.map((criterion) => {
			const command = criterion.command ? `\n  check command: ${criterion.command}` : "\n  check command: (none declared)";
			return `- ${criterion.id}: ${criterion.statement}${command}`;
		})
		.join("\n");
	const status = input.status?.trim() || "(not provided; use git_diff and read tools)";
	const diff = input.diff?.trim() || "(no diff captured; inspect the working tree with git_diff, git_log, git_show, read, glob, grep, list)";
	return `You are AUREL's independent verifier. You run in a fresh context. You do not see the lead agent's chat, reasoning, or prior messages. Judge only the artifacts below and the repository through your tools.

You have read-only tools: read, glob, grep, list, git_diff, git_log, git_show, and run_check. run_check runs only commands declared in the acceptance criteria. You have no write, edit, or commit tools.

Do not trust claims. Check each acceptance criterion against the code and the command output.
Reading code alone is not proof: a PASS needs the command result that shows the result works. If nothing ran, say so and do not return PASS from reading code.

## Objective
${scope.objective}

## In scope
${scope.inScope.map((file) => `- ${file}`).join("\n")}

## Out of scope
${scope.outOfScope || "(none stated)"}

## Original user request
${request}

## Acceptance criteria
${criteria}

## Working tree status
${status}

## Working tree diff
${diff}

## Rules
- For each criterion, return PASS or FAIL. Never return PASS without one evidence line: a file:line reference, or the command and its decisive output.
- A criterion that cannot be checked is FAIL.
- Verdict is VERIFIED only when every criterion is PASS. PARTIAL when some pass and some fail. FAILED when none pass.
- List only gaps that matter.

## Output format (exactly these lines)
VERDICT: VERIFIED | PARTIAL | FAILED
C1: PASS | FAIL
evidence: <file:line or command and decisive output>
C2: PASS | FAIL
evidence: <file:line or command and decisive output>
GAPS:
- <gap, or "none">`;
}

function cleanEvidence(text: string): string {
	return text.replace(/^[\s—–:-]+/, "").trim();
}

function computeOverall(criteria: CriterionVerdict[]): OverallVerdict {
	const passed = criteria.filter((criterion) => criterion.result === "PASS").length;
	if (criteria.length > 0 && passed === criteria.length) return "VERIFIED";
	if (passed > 0) return "PARTIAL";
	return "FAILED";
}

/**
 * Parse the verifier's structured output. PASS/FAIL/PARTIAL are accepted;
 * malformed output fails with errors; missing criteria become MISSING rows
 * and fail the parse.
 */
export function parseVerificationVerdict(output: string, scope?: TaskScope): VerdictParseResult {
	const errors: string[] = [];
	const lines = output.replace(/\r\n/g, "\n").split("\n");
	let declared: OverallVerdict | undefined;
	const found = new Map<string, { result: "PASS" | "FAIL"; evidence: string }>();
	const gaps: string[] = [];
	let currentId: string | undefined;
	let inGaps = false;
	const knownIds = scope?.criteria.map((criterion) => criterion.id);
	const idPattern = /^([A-Za-z][A-Za-z0-9_-]*|\d+)\s*(?::|=|-|—|\s)\s*(PASS|FAIL)\b(.*)$/i;

	for (const rawLine of lines) {
		const line = rawLine.trim();
		if (!line) continue;
		const verdictMatch = line.match(/^VERDICT\s*:\s*(VERIFIED|FAILED|PARTIAL)\b/i);
		if (verdictMatch) {
			declared = verdictMatch[1].toUpperCase() as OverallVerdict;
			inGaps = false;
			currentId = undefined;
			continue;
		}
		if (/^GAPS\s*:/i.test(line)) {
			inGaps = true;
			currentId = undefined;
			const inline = line.replace(/^GAPS\s*:\s*/i, "").trim();
			if (inline && !/^none\.?$/i.test(inline)) gaps.push(cleanEvidence(inline));
			continue;
		}
		const evidenceMatch = line.match(/^evidence\s*:\s*(.*)$/i);
		if (evidenceMatch) {
			if (currentId) {
				const entry = found.get(currentId);
				if (entry) {
					const addition = evidenceMatch[1].trim();
					if (addition) entry.evidence = entry.evidence ? `${entry.evidence} ${addition}` : addition;
				}
			}
			continue;
		}
		const criterionMatch = line.match(idPattern);
		if (criterionMatch) {
			let id = criterionMatch[1];
			if (/^\d+$/.test(id)) id = `C${id}`;
			const normalizedId = knownIds?.find((known) => known.toLowerCase() === id.toLowerCase()) ?? id;
			if (scope && !knownIds?.some((known) => known.toLowerCase() === id.toLowerCase())) {
				errors.push(`unknown criterion ${id}`);
				continue;
			}
			const result = criterionMatch[2].toUpperCase() as "PASS" | "FAIL";
			const evidence = cleanEvidence(criterionMatch[3] ?? "");
			found.set(normalizedId, { result, evidence });
			currentId = normalizedId;
			inGaps = false;
			continue;
		}
		if (inGaps) {
			const gap = stripListMarker(line);
			if (gap && !/^none\.?$/i.test(gap)) gaps.push(gap);
		}
	}

	if (!declared) errors.push("malformed output: missing VERDICT line");
	if (found.size === 0) errors.push("malformed output: no criterion rows");
	if (!declared) return { ok: false, errors, verdict: undefined };
	if (!scope && found.size === 0) return { ok: false, errors, verdict: undefined };

	const criteria: CriterionVerdict[] = [];
	const expected = scope?.criteria ?? [];
	if (expected.length > 0) {
		for (const criterion of expected) {
			const row = found.get(criterion.id);
			if (!row) {
				errors.push(`missing criterion ${criterion.id}`);
				criteria.push({
					id: criterion.id,
					statement: criterion.statement,
					result: "MISSING",
					evidence: "no verdict row returned for this criterion",
				});
				continue;
			}
			if (!row.evidence) errors.push(`criterion ${criterion.id} has no evidence`);
			criteria.push({
				id: criterion.id,
				statement: criterion.statement,
				result: row.result,
				evidence: row.evidence || "no evidence given",
			});
		}
	} else {
		for (const [id, row] of found) {
			if (!row.evidence) errors.push(`criterion ${id} has no evidence`);
			criteria.push({ id, result: row.result, evidence: row.evidence || "no evidence given" });
		}
	}

	const computed = computeOverall(criteria);
	if (declared && declared !== computed) {
		errors.push(`VERDICT ${declared} does not match criteria results (${computed})`);
	}
	const commands = scope ? [...new Set(scope.criteria.map((criterion) => criterion.command).filter((command): command is string => Boolean(command)))] : [];
	const verdict: VerificationVerdict = {
		verdict: computed,
		criteria,
		gaps,
		...(commands.length > 0 ? { commands } : {}),
		raw: output,
		timestamp: new Date().toISOString(),
	};
	return { ok: errors.length === 0, verdict, errors };
}

/**
 * Lead/Verifier state machine. `verified` only after a full PASS on every
 * criterion. Any lead edit makes the state `stale` until the next full PASS.
 */
export class VerificationWorkflow {
	private _state: VerificationState = "unverified";
	private _scope?: TaskScope;
	private _plan?: TaskPlan;
	private _lastVerdict?: VerificationVerdict;

	get state(): VerificationState {
		return this._state;
	}

	get scope(): TaskScope | undefined {
		return this._scope;
	}

	get plan(): TaskPlan | undefined {
		return this._plan;
	}

	get lastVerdict(): VerificationVerdict | undefined {
		return this._lastVerdict;
	}

	setScope(scope: TaskScope): void {
		this._scope = scope;
		this._state = "unverified";
		this._lastVerdict = undefined;
	}

	setPlan(plan: TaskPlan): void {
		this._plan = plan;
	}

	recordEdit(): void {
		this._state = "stale";
	}

	/** Apply a parsed verdict. Only full PASS on every criterion verifies. */
	applyVerdict(parsed: VerdictParseResult): void {
		if (!parsed.verdict) {
			this._state = "unverified";
			return;
		}
		this._lastVerdict = parsed.verdict;
		const criteria = parsed.verdict.criteria;
		const fullPass =
			parsed.ok &&
			parsed.verdict.verdict === "VERIFIED" &&
			criteria.length > 0 &&
			criteria.every((criterion) => criterion.result === "PASS");
		this._state = fullPass ? "verified" : "unverified";
	}

	canComplete(): CompletionGuard {
		if (this._state === "verified") return { allowed: true, message: "" };
		if (!this._scope) {
			return {
				allowed: false,
				message: "not done: no scope or accepted criteria yet. run /scope, then /verify to check this.",
			};
		}
		if (this._state === "stale") {
			return {
				allowed: false,
				message: "not done: changes since the last verification are unverified. run /verify to check this.",
			};
		}
		const failed = this._lastVerdict?.verdict === "FAILED" || this._lastVerdict?.verdict === "PARTIAL";
		if (failed) {
			const missing = this._lastVerdict?.criteria
				.filter((criterion) => criterion.result !== "PASS")
				.map((criterion) => criterion.id);
			return {
				allowed: false,
				message:
					missing && missing.length > 0
						? `not done: ${missing.join(", ")} failed verification. run /verify to check this.`
						: "not done: verification failed. run /verify to check this.",
			};
		}
		return {
			allowed: false,
			message: "not done: acceptance criteria are unverified. run /verify to check this.",
		};
	}

	/** Seed a previous project verdict when this session has no workflow history yet. */
	adoptReturnedVerdict(verdict: VerificationVerdict, replace = false): void {
		if (this._lastVerdict && !replace) return;
		this._lastVerdict = verdict;
		const fullPass =
			verdict.verdict === "VERIFIED" &&
			verdict.criteria.length > 0 &&
			verdict.criteria.every((criterion) => criterion.result === "PASS");
		this._state = fullPass ? "verified" : "unverified";
	}

	/**
	 * Re-check a verified verdict against the current working tree. A missing
	 * fingerprint keeps the restored state; a mismatch makes the verdict stale.
	 */
	reconcileTreeState(treeState: string | undefined): VerificationState {
		if (this._lastVerdict?.verdict === "VERIFIED" && treeState && this._lastVerdict.treeState) {
			this._state = this._lastVerdict.treeState === treeState ? "verified" : "stale";
		}
		return this._state;
	}

	/** Rebuild state from session-log entries (custom entries only). */
	restoreFromEntries(entries: readonly SessionEntry[]): void {
		this._state = "unverified";
		this._scope = undefined;
		this._plan = undefined;
		this._lastVerdict = undefined;
		for (const entry of entries) {
			if (entry.type !== "custom") continue;
			if (entry.customType === AUREL_ENTRY_TYPES.scope) {
				const data = entry.data as TaskScope | undefined;
				if (data && Array.isArray(data.criteria)) {
					this._scope = data;
					this._lastVerdict = undefined;
					this._state = "unverified";
				}
			} else if (entry.customType === AUREL_ENTRY_TYPES.plan) {
				const data = entry.data as TaskPlan | undefined;
				if (data && Array.isArray(data.steps)) this._plan = data;
			} else if (entry.customType === AUREL_ENTRY_TYPES.edit) {
				this._state = "stale";
			} else if (entry.customType === AUREL_ENTRY_TYPES.verdict) {
				const data = entry.data as VerificationVerdict | undefined;
				if (!data || !Array.isArray(data.criteria)) continue;
				this._lastVerdict = data;
				const fullPass =
					data.verdict === "VERIFIED" &&
					data.criteria.length > 0 &&
					data.criteria.every((criterion) => criterion.result === "PASS");
				this._state = fullPass ? "verified" : "unverified";
			}
		}
	}
}

/** State label shown in the prompt status strip. */
export function verificationStateLabel(state: VerificationState): string {
	return state;
}
