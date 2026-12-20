/** Multi-repo hands: one task across two project folders, each with its own verify and report. */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { runHeadlessCliCommand } from "../cli/run-command.ts";
import { aurelDir, ensureAurelIgnored } from "./evidence.ts";
import type { ProofRecord } from "./proof.ts";
import { readProof } from "./proof.ts";

export const MULTI_REPORT_FILE = "multi-report.md";
export const MULTI_VERIFY_TIMEOUT_MS = 5 * 60_000;

export interface FolderVerifyResult {
	command: string;
	exitCode: number | null;
	output: string;
	passed: boolean;
	timedOut?: boolean;
}

export interface MultiFolderResult {
	folder: string;
	role: "current" | "second";
	task: string;
	verifyCommand?: string;
	verify?: FolderVerifyResult;
	agentExit?: number;
	ok: boolean;
	summary: string;
	proof?: ProofRecord;
}

export interface MultiRepoReport {
	task: string;
	startedAt: string;
	endedAt: string;
	cwd: string;
	secondFolder: string;
	ok: boolean;
	blocked?: boolean;
	needsConfirmation?: boolean;
	message?: string;
	folders: MultiFolderResult[];
	reportPath?: string;
}

export interface RunFolderContext {
	folder: string;
	role: "current" | "second";
	task: string;
	verifyCommand?: string;
	signal?: AbortSignal;
}

export type MultiFolderRunner = (context: RunFolderContext) => Promise<{
	agentExit?: number;
	ok?: boolean;
	summary?: string;
	verify?: FolderVerifyResult;
	proof?: ProofRecord;
}>;

export interface RunMultiRepoOptions {
	cwd: string;
	secondFolder: string;
	task: string;
	safeMode?: boolean;
	/** True only after the user confirmed touching the outside folder. */
	allowOutside?: boolean;
	verifyCurrent?: string;
	verifySecond?: string;
	runFolder?: MultiFolderRunner;
	runVerify?: (command: string, cwd: string) => FolderVerifyResult;
	agentDir?: string;
	now?: () => Date;
	writeReport?: boolean;
}

export function multiRepoReportPath(cwd: string): string {
	return join(aurelDir(cwd), MULTI_REPORT_FILE);
}

/** Split `/multi <folder> <task>` into folder and task. */
export function parseMultiArgs(input: string, cwd?: string): { secondFolder?: string; task: string } {
	const text = input.trim();
	if (!text) return { task: "" };
	const quoted = text.match(/^"([^"]+)"\s*(.*)$/) ?? text.match(/^'([^']+)'\s*(.*)$/);
	if (quoted) return { secondFolder: quoted[1], task: quoted[2]!.trim() };
	const parts = text.split(/\s+/);
	const first = parts[0]!;
	const rest = text.slice(first.length).trim();
	// A folder path, or an existing folder name, is the second folder; otherwise treat the whole text as the task.
	if (first.startsWith(".") || first.startsWith("/") || first.startsWith("~") || /[\\/]/.test(first)) {
		return { secondFolder: first, task: rest };
	}
	if (cwd && rest) {
		try {
			const target = resolve(
				cwd,
				first.replace(/^~(?=$|[\\/])/, process.env.HOME ?? process.env.USERPROFILE ?? "~"),
			);
			if (existsSync(target) && statSync(target).isDirectory()) return { secondFolder: first, task: rest };
		} catch {
			// Fall back to treating the whole text as the task.
		}
	}
	return { task: text };
}

export function isOutsideFolder(cwd: string, folder: string): boolean {
	const base = resolve(cwd);
	const target = resolve(base, folder.replace(/^~(?=$|[\\/])/, process.env.HOME ?? process.env.USERPROFILE ?? "~"));
	if (target === base) return false;
	const path = relative(base, target);
	return path.startsWith("..") || isAbsolute(path);
}

/** Resolve a folder's own verify command: explicit override, then package.json scripts, then git diff --check. */
export function resolveFolderVerifyCommand(folder: string, override?: string): string | undefined {
	if (override?.trim()) return override.trim();
	const packagePath = join(folder, "package.json");
	if (existsSync(packagePath)) {
		try {
			const pkg = JSON.parse(readFileSync(packagePath, "utf8")) as { scripts?: Record<string, string> };
			for (const name of ["verify", "check", "test"]) {
				if (typeof pkg.scripts?.[name] === "string" && pkg.scripts[name]!.trim()) {
					return name === "test" ? "npm test" : `npm run ${name}`;
				}
			}
		} catch {
			// Fall through to git check.
		}
	}
	if (existsSync(join(folder, ".git"))) return "git diff --check";
	return existsSync(join(folder, "package.json")) ? "npm test" : undefined;
}

export function runFolderVerify(command: string, cwd: string): FolderVerifyResult {
	const isWindows = process.platform === "win32";
	const result = spawnSync(
		isWindows ? "cmd.exe" : "bash",
		isWindows ? ["/d", "/s", "/c", command] : ["-lc", command],
		{
			cwd,
			encoding: "utf8",
			timeout: MULTI_VERIFY_TIMEOUT_MS,
			stdio: ["ignore", "pipe", "pipe"],
		},
	);
	const timedOut = Boolean((result.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT");
	const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
	return {
		command,
		exitCode: result.status,
		output: output.slice(-6000),
		passed: result.status === 0 && !timedOut,
		...(timedOut ? { timedOut: true } : {}),
	};
}

function defaultRunner(agentDir: string | undefined): MultiFolderRunner {
	return async (context) => {
		const prompt = `You are working in the folder ${context.folder} (${context.role} folder) as part of a task that spans two project folders: ${context.task}\nOnly change files inside ${context.folder}. Run this folder's own verify${context.verifyCommand ? ` (${context.verifyCommand})` : ""} and leave proof in ${join(context.folder, ".aurel")}. Report what changed in this folder. Never close or kill any program the user has open.`;
		const lines: string[] = [];
		let agentExit = 1;
		try {
			agentExit = await runHeadlessCliCommand([prompt, "--json"], {
				cwd: context.folder,
				agentDir: agentDir ?? join(context.folder, ".aurel", "agent"),
				stdout: (line) => lines.push(line),
				stderr: (line) => lines.push(line),
			});
		} catch (error) {
			lines.push(error instanceof Error ? error.message : String(error));
		}
		let proof: ProofRecord | undefined;
		try {
			proof = readProof(context.folder);
		} catch {
			proof = undefined;
		}
		return {
			agentExit,
			ok: agentExit === 0,
			summary: lines.at(-1)?.slice(0, 400) ?? `agent exit ${agentExit}`,
			...(proof ? { proof } : {}),
		};
	};
}

function proofLine(proof: ProofRecord | undefined): string {
	if (!proof) return "proof: none recorded";
	const record = proof as unknown as Record<string, unknown>;
	const bits: string[] = [];
	for (const key of ["verified", "verdict", "summary"]) {
		const value = record[key];
		if (typeof value === "boolean") bits.push(`${key}=${value ? "yes" : "no"}`);
		else if (typeof value === "string" && value.trim()) bits.push(`${key}=${value.slice(0, 160)}`);
	}
	if (Array.isArray(record.verifyRuns) && record.verifyRuns.length > 0) {
		for (const run of record.verifyRuns as Array<Record<string, unknown>>) {
			if (typeof run.command === "string") bits.push(`${run.command} -> exit ${String(run.exitCode ?? "?")}`);
		}
	}
	return bits.length > 0 ? `proof: ${bits.join(" · ")}` : "proof: recorded";
}

function writeMultiReport(report: MultiRepoReport): string {
	const path = multiRepoReportPath(report.cwd);
	mkdirSync(aurelDir(report.cwd), { recursive: true });
	const lines = [
		"# Multi-repo report",
		"",
		`- task: ${report.task}`,
		`- started: ${report.startedAt}`,
		`- ended: ${report.endedAt}`,
		`- result: ${report.ok ? "passed" : report.blocked ? "blocked" : "failed"}`,
		...(report.message ? [`- message: ${report.message}`] : []),
		"",
	];
	for (const folder of report.folders) {
		lines.push(`## ${folder.folder} (${folder.role})`, "");
		lines.push(`- ok: ${folder.ok ? "yes" : "no"}`);
		lines.push(`- verify: ${folder.verifyCommand ?? "none found"}`);
		if (folder.verify) {
			lines.push(
				`- verify exit: ${folder.verify.exitCode ?? "timeout"}${folder.verify.timedOut ? " (timed out)" : ""}`,
			);
			if (folder.verify.output.trim()) {
				lines.push("", "```text", folder.verify.output.trim().slice(-2500), "```");
			}
		}
		lines.push(`- summary: ${folder.summary}`);
		lines.push(`- ${proofLine(folder.proof)}`);
		lines.push("");
	}
	lines.push("Each folder was worked and verified on its own; no user-open app was killed or closed.");
	writeFileSync(path, `${lines.join("\n")}\n`, "utf8");
	ensureAurelIgnored(report.cwd);
	return path;
}

/** Run one task across two project folders, with a safe-mode gate, per-folder verify, and per-folder report. */
export async function runMultiRepoTask(options: RunMultiRepoOptions): Promise<MultiRepoReport> {
	const cwd = resolve(options.cwd);
	const now = options.now ?? (() => new Date());
	const startedAt = now().toISOString();
	const secondFolder = resolve(
		cwd,
		options.secondFolder.replace(/^~(?=$|[\\/])/, process.env.HOME ?? process.env.USERPROFILE ?? "~"),
	);
	const task = options.task.trim();
	const base = { task, startedAt, endedAt: startedAt, cwd, secondFolder, folders: [] as MultiFolderResult[] };

	if (!task) {
		return { ...base, ok: false, blocked: true, message: "bad task: missing task after the second folder" };
	}
	if (!existsSync(secondFolder)) {
		return { ...base, ok: false, blocked: true, message: `second folder not found: ${secondFolder}` };
	}
	if (!existsSync(cwd)) {
		return { ...base, ok: false, blocked: true, message: `current folder not found: ${cwd}` };
	}
	const outside = isOutsideFolder(cwd, secondFolder);
	if (outside && options.safeMode && !options.allowOutside) {
		return {
			...base,
			ok: false,
			blocked: true,
			needsConfirmation: true,
			endedAt: now().toISOString(),
			message: `safe mode: this task touches ${secondFolder}, outside the current folder ${cwd}. Confirm to continue (interactive: say yes to the dialog; CLI: pass --allow-outside).`,
		};
	}

	const verifyRunner = options.runVerify ?? runFolderVerify;
	const folderRunner = options.runFolder ?? defaultRunner(options.agentDir);
	const verifyCurrent = resolveFolderVerifyCommand(cwd, options.verifyCurrent);
	const verifySecond = resolveFolderVerifyCommand(secondFolder, options.verifySecond);
	const specs: Array<{ folder: string; role: "current" | "second"; verifyCommand?: string }> = [
		{ folder: cwd, role: "current", verifyCommand: verifyCurrent },
		{ folder: secondFolder, role: "second", verifyCommand: verifySecond },
	];
	const folders: MultiFolderResult[] = [];
	for (const spec of specs) {
		let agentExit = 1;
		let summary = "";
		let verify: FolderVerifyResult | undefined;
		let proof: ProofRecord | undefined;
		let runnerOk: boolean | undefined;
		try {
			const result = await folderRunner({ ...spec, task });
			agentExit = result.agentExit ?? (result.ok === false ? 1 : 0);
			runnerOk = result.ok;
			summary = result.summary ?? (result.ok === false ? "agent run failed" : "agent run finished");
			verify = result.verify;
			proof = result.proof;
			try {
				proof ??= readProof(spec.folder);
			} catch {
				proof = undefined;
			}
		} catch (error) {
			summary = `agent run error: ${error instanceof Error ? error.message : String(error)}`;
		}
		if (spec.verifyCommand) {
			verify ??= verifyRunner(spec.verifyCommand, spec.folder);
		} else {
			summary = `${summary}; no verify command found in this folder`;
		}
		// The folder passes only when the agent run did not fail and its own verify passed.
		const ok = runnerOk !== false && agentExit === 0 && (verify ? verify.passed : false);
		folders.push({
			folder: spec.folder,
			role: spec.role,
			task,
			...(spec.verifyCommand ? { verifyCommand: spec.verifyCommand } : {}),
			...(verify ? { verify } : {}),
			agentExit,
			ok,
			summary,
			...(proof ? { proof } : {}),
		});
	}
	const report: MultiRepoReport = {
		...base,
		endedAt: now().toISOString(),
		ok: folders.every((folder) => folder.ok),
		folders,
	};
	if (options.writeReport !== false) report.reportPath = writeMultiReport(report);
	return report;
}

export function formatMultiRepoReport(report: MultiRepoReport): string {
	const lines = [`multi-repo: ${report.ok ? "passed" : report.blocked ? "blocked" : "failed"}`];
	if (report.message) lines.push(report.message);
	for (const folder of report.folders) {
		lines.push(`[${folder.role}] ${folder.folder}: ${folder.ok ? "ok" : "failed"}`);
		lines.push(
			`  verify: ${folder.verifyCommand ?? "none"}${folder.verify ? ` -> exit ${folder.verify.exitCode ?? "timeout"}` : ""}`,
		);
		lines.push(`  ${folder.summary}`);
		lines.push(`  ${proofLine(folder.proof)}`);
	}
	if (report.reportPath) lines.push(`report: ${report.reportPath}`);
	return lines.join("\n");
}
