/**
 * Proof-first completion record. The last command result and changed file:line are stored under
 * `<project>/.aurel/proof.json` and shown by `/proof`.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scrubSecretsDeep } from "../utils/secret-scrubber.ts";
import { AUREL_DIR, ensureAurelIgnored } from "./evidence.ts";

export const PROOF_JSON = "proof.json";

export interface ProofRecord {
	updatedAt: string;
	status: "verified" | "unverified";
	command?: string;
	commandResult?: string;
	commandExit?: number;
	file?: string;
	line?: number;
	note?: string;
	verdict?: string;
}

export function proofPath(cwd: string): string {
	return join(cwd, AUREL_DIR, PROOF_JSON);
}

export function readProof(cwd: string): ProofRecord | undefined {
	try {
		const parsed = JSON.parse(readFileSync(proofPath(cwd), "utf8")) as ProofRecord;
		return parsed && typeof parsed === "object" ? parsed : undefined;
	} catch {
		return undefined;
	}
}

export function writeProof(cwd: string, record: ProofRecord): ProofRecord {
	mkdirSync(join(cwd, AUREL_DIR), { recursive: true });
	ensureAurelIgnored(cwd);
	const safe = scrubSecretsDeep(record);
	writeFileSync(proofPath(cwd), `${JSON.stringify(safe, null, 2)}\n`, "utf8");
	return safe;
}

function withProof(cwd: string, patch: Partial<ProofRecord>): ProofRecord {
	const previous = readProof(cwd);
	const merged: ProofRecord = {
		updatedAt: new Date().toISOString(),
		status: "unverified",
		...previous,
		...patch,
	};
	return writeProof(cwd, merged);
}

/** A command was executed by bash (or another command runner). */
export function recordProofCommand(cwd: string, command: string, output: string, ok: boolean, exitCode?: number): ProofRecord {
	const clipped = output.trim().slice(0, 2_000);
	return withProof(cwd, {
		command: command.trim(),
		commandResult: clipped || "(no output)",
		commandExit: exitCode ?? (ok ? 0 : 1),
		status: ok ? "verified" : "unverified",
		...(ok ? { note: undefined } : { note: "last command failed" }),
	});
}

/** A file was changed by the agent. `line` is the first changed line (1-based). */
export function recordProofFile(cwd: string, file: string, line?: number): ProofRecord {
	const previous = readProof(cwd);
	return withProof(cwd, {
		file,
		line: line && line > 0 ? Math.floor(line) : 1,
		// A proof stays verified only when a successful command supports it; a file change with no
		// command leaves the task unverified.
		status: previous?.command && previous.status === "verified" ? "verified" : "unverified",
	});
}

/** Record a verifier verdict as proof. Only a passing verdict with a command counts as verified. */
export function recordProofVerdict(
	cwd: string,
	verdict: { verdict: string; commands?: string[]; criteria?: Array<{ result: string; evidence: string }> },
	file?: { path: string; line?: number },
): ProofRecord {
	const commands = verdict.commands ?? [];
	const command = commands[0];
	const evidence = verdict.criteria?.find((criterion) => criterion.result === "PASS")?.evidence;
	const verified = verdict.verdict === "VERIFIED" && Boolean(command);
	return withProof(cwd, {
		status: verified ? "verified" : "unverified",
		...(command ? { command, commandResult: evidence ?? verdict.verdict, commandExit: verified ? 0 : 1 } : {}),
		...(file ? { file: file.path, line: file.line && file.line > 0 ? file.line : 1 } : {}),
		verdict: verdict.verdict,
		...(verified ? { note: undefined } : { note: command ? `verdict is ${verdict.verdict}` : "nothing was run" }),
	});
}

export function proofIsVerified(record: ProofRecord | undefined): boolean {
	return Boolean(record && record.status === "verified" && record.command);
}

/** Short proof block that a done reply must end with. */
export function formatProofBlock(record: ProofRecord | undefined): string {
	if (!record || !record.command) {
		const reason = record?.note ?? "nothing was run";
		return `Proof: unverified — ${reason}. No command was run.`;
	}
	const lines = [
		"Proof:",
		`- command: ${record.command}${record.commandExit !== undefined ? ` (exit ${record.commandExit})` : ""}`,
		`- result: ${(record.commandResult ?? "(no output)").replace(/\s+/g, " ").slice(0, 240)}`,
		`- file: ${record.file ? `${record.file}${record.line ? `:${record.line}` : ""}` : "none changed"}`,
	];
	if (record.status !== "verified") lines.push(`- unverified${record.note ? `: ${record.note}` : ""}`);
	return lines.join("\n");
}
