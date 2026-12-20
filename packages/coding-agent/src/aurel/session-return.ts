/** Returning-session state: last verdict, tree match, and the plain welcome line. */
import { SessionManager } from "../core/session-manager.ts";
import { evidenceToVerdict, readStoredScope, readVerificationEvidence } from "./evidence.ts";
import { AUREL_ENTRY_TYPES, type TaskScope, type VerificationState, type VerificationVerdict } from "./workflow.ts";

export type ReturnTone = "success" | "warning" | "error" | "muted";

export interface ReturnCheck {
	state: VerificationState;
	tone: ReturnTone;
	text: string;
	verdict?: VerificationVerdict;
}

function relativeCheckAge(timestamp: string | undefined, now: number): string | undefined {
	if (!timestamp) return undefined;
	const then = new Date(timestamp).getTime();
	if (Number.isNaN(then)) return undefined;
	const seconds = Math.max(0, Math.floor((now - then) / 1000));
	if (seconds < 60) return "just now";
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `${minutes} ${minutes === 1 ? "minute" : "minutes"} ago`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
	const days = Math.floor(hours / 24);
	return `${days} ${days === 1 ? "day" : "days"} ago`;
}

export function countOpenCriteria(verdict: VerificationVerdict): number {
	return verdict.criteria.filter((criterion) => criterion.result !== "PASS").length;
}

/** One plain line describing what AUREL found when it came back. */
export function formatLastCheckLine(
	verdict: VerificationVerdict | undefined,
	state: VerificationState,
	now: number = Date.now(),
): string {
	if (!verdict) return "no check yet. run /scope to start.";
	const age = relativeCheckAge(verdict.timestamp, now);
	if (verdict.verdict === "VERIFIED") {
		const when = age ? ` ${age}` : "";
		return state === "verified"
			? `last check passed${when}. nothing changed since.`
			: `last check passed${when}. files changed since.`;
	}
	const open = countOpenCriteria(verdict);
	if (open > 0) return `last check failed. ${open} ${open === 1 ? "criterion is" : "criteria are"} open.`;
	return "last check failed.";
}

export function evaluateReturnCheck(
	verdict: VerificationVerdict | undefined,
	state: VerificationState,
	now: number = Date.now(),
): ReturnCheck {
	if (!verdict) {
		return {
			state,
			tone: state === "stale" ? "warning" : "muted",
			text: formatLastCheckLine(undefined, state, now),
		};
	}
	const nextState = verdict.verdict === "VERIFIED" ? state : state === "stale" ? "stale" : "unverified";
	const tone: ReturnTone =
		verdict.verdict === "VERIFIED" ? (state === "verified" ? "success" : "warning") : "warning";
	return {
		state: nextState,
		tone,
		text: formatLastCheckLine(verdict, state, now),
		verdict,
	};
}

/** Latest stored scope: project-local first, then the newest saved session. */
export async function findLatestProjectScope(cwd: string, sessionDir?: string): Promise<TaskScope | undefined> {
	const stored = readStoredScope(cwd);
	if (stored) return stored;
	let sessions: Awaited<ReturnType<typeof SessionManager.list>>;
	try {
		sessions = await SessionManager.list(cwd, sessionDir);
	} catch {
		return undefined;
	}
	for (const session of sessions) {
		try {
			const entries = SessionManager.open(session.path).getEntries();
			for (let index = entries.length - 1; index >= 0; index--) {
				const entry = entries[index];
				if (entry?.type !== "custom" || entry.customType !== AUREL_ENTRY_TYPES.scope) continue;
				const data = entry.data as Partial<TaskScope> | undefined;
				if (!data || typeof data.objective !== "string" || !Array.isArray(data.criteria)) continue;
				return data as TaskScope;
			}
		} catch {
			continue;
		}
	}
	return undefined;
}

/** Latest verdict: project-local evidence first, then saved sessions newest first. */
export async function findLatestProjectVerdict(cwd: string, sessionDir?: string): Promise<VerificationVerdict | undefined> {
	const evidence = readVerificationEvidence(cwd);
	if (evidence) return evidenceToVerdict(evidence);
	let sessions: Awaited<ReturnType<typeof SessionManager.list>>;
	try {
		sessions = await SessionManager.list(cwd, sessionDir);
	} catch {
		return undefined;
	}
	for (const session of sessions) {
		try {
			const entries = SessionManager.open(session.path).getEntries();
			for (let index = entries.length - 1; index >= 0; index--) {
				const entry = entries[index];
				if (entry?.type !== "custom" || entry.customType !== AUREL_ENTRY_TYPES.verdict) continue;
				const data = entry.data as Partial<VerificationVerdict> | undefined;
				if (!data || typeof data.verdict !== "string" || !Array.isArray(data.criteria)) continue;
				return {
					...data,
					verdict: data.verdict,
					criteria: data.criteria,
					gaps: Array.isArray(data.gaps) ? data.gaps : [],
					timestamp: typeof data.timestamp === "string" ? data.timestamp : entry.timestamp,
				} as VerificationVerdict;
			}
		} catch {
			continue;
		}
	}
	return undefined;
}
