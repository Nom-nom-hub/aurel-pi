/**
 * Independent verifier run. Fresh agent, fresh messages, read-only tool
 * registry. The lead's chat history and reasoning are not inputs here.
 */
import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { Agent, type AgentTool } from "@earendil-works/pi-agent-core";
import type { Model } from "@earendil-works/pi-ai/compat";
import { Type } from "typebox";
import { convertToLlm } from "../core/messages.ts";
import type { ModelRuntime } from "../core/model-runtime.ts";
import { createFindTool, createGrepTool, createLsTool, createReadTool } from "../core/tools/index.ts";
import { scrubSecrets } from "../utils/secret-scrubber.ts";
import { getShellEnv } from "../utils/shell.ts";
import { buildVerifierPrompt, type TaskScope } from "./workflow.ts";

const execFileAsync = promisify(execFile);

export const RUN_CHECK_TIMEOUT_MS = 120_000;
const GIT_TIMEOUT_MS = 15_000;
const MAX_TOOL_OUTPUT = 60_000;
const DEFAULT_DIFF_LIMIT = 30_000;

function clip(text: string, limit = MAX_TOOL_OUTPUT): string {
	if (text.length <= limit) return text;
	return `${text.slice(0, limit)}\n[truncated ${text.length - limit} characters]`;
}

function makeTextTool(
	name: string,
	label: string,
	description: string,
	parameters: ReturnType<typeof Type.Object>,
	run: (params: Record<string, any>, signal?: AbortSignal) => Promise<string>,
): AgentTool {
	return {
		name,
		label,
		description,
		parameters,
		execute: async (_toolCallId: string, params: Record<string, any>, signal?: AbortSignal) => {
			const text = await run(params, signal);
			return { content: [{ type: "text", text }], details: undefined };
		},
	} as unknown as AgentTool;
}

async function runGit(cwd: string, args: string[], signal?: AbortSignal): Promise<string> {
	try {
		const result = await execFileAsync("git", args, {
			cwd,
			timeout: GIT_TIMEOUT_MS,
			maxBuffer: 4 * 1024 * 1024,
			signal,
		});
		const stdout = String(result.stdout ?? "");
		const stderr = String(result.stderr ?? "");
		return clip((stdout + (stderr ? `\n${stderr}` : "")).trim() || "(no output)");
	} catch (error: any) {
		const stdout = String(error?.stdout ?? "");
		const stderr = String(error?.stderr ?? error?.message ?? String(error));
		return clip(`${stdout}${stdout && stderr ? "\n" : ""}${stderr}`.trim() || "git command failed");
	}
}

/** Read-only verifier registry. No write, edit, or commit tools exist. */
export function createVerifierTools(cwd: string, scope: TaskScope): AgentTool[] {
	const read = createReadTool(cwd);
	const grep = createGrepTool(cwd);
	const glob = { ...createFindTool(cwd), name: "glob", label: "glob" };
	const list = { ...createLsTool(cwd), name: "list", label: "list" };
	const allowedCommands = new Map<string, string>();
	for (const criterion of scope.criteria) {
		if (criterion.command) allowedCommands.set(criterion.id.toLowerCase(), criterion.command);
	}
	const allowedSet = new Set(allowedCommands.values());

	const gitDiff = makeTextTool(
		"git_diff",
		"git_diff",
		"Show the working tree diff. Optional path, staged flag, and max characters.",
		Type.Object({
			path: Type.Optional(Type.String({ description: "Optional path to limit the diff" })),
			staged: Type.Optional(Type.Boolean({ description: "Show staged changes instead of unstaged" })),
			maxChars: Type.Optional(Type.Number({ description: "Maximum characters to return" })),
		}),
		async (params, signal) => {
			const args = ["diff", "--no-color", ...(params.staged ? ["--cached"] : [])];
			if (params.path) args.push("--", String(params.path));
			const output = await runGit(cwd, args, signal);
			const max = typeof params.maxChars === "number" ? Math.max(1000, params.maxChars) : DEFAULT_DIFF_LIMIT;
			return clip(output, max);
		},
	);

	const gitLog = makeTextTool(
		"git_log",
		"git_log",
		"Show recent commit history, one line per commit.",
		Type.Object({
			limit: Type.Optional(Type.Number({ description: "Number of commits, default 20" })),
		}),
		async (params, signal) => {
			const limit = Math.max(1, Math.min(200, Math.floor(Number(params.limit) || 20)));
			return runGit(cwd, ["log", "--oneline", "--decorate", "-n", String(limit)], signal);
		},
	);

	const gitShow = makeTextTool(
		"git_show",
		"git_show",
		"Show one commit or object with its patch.",
		Type.Object({
			ref: Type.String({ description: "Commit hash, branch, or tag" }),
		}),
		async (params, signal) => {
			const ref = String(params.ref ?? "").trim();
			if (!ref || ref.startsWith("-") || !/^[A-Za-z0-9_./~^@{}-]+$/.test(ref)) {
				return `Invalid git ref: ${ref || "(empty)"}`;
			}
			return runGit(cwd, ["show", "--stat", "--patch", "--no-color", ref], signal);
		},
	);

	const runCheck = makeTextTool(
		"run_check",
		"run_check",
		"Run one check command declared in the scope acceptance criteria, with a timeout, in the project directory.",
		Type.Object({
			criterion: Type.String({ description: "Criterion id whose declared command to run (for example C1)" }),
		}),
		async (params, signal) => {
			const id = String(params.criterion ?? "").trim().toLowerCase();
			const command = allowedCommands.get(id);
			if (!command) {
				const available = [...allowedCommands.entries()].map(([key, value]) => `${key}: ${value}`).join("; ");
				return `No check command declared for ${id || "(empty)"}. Declared checks: ${available || "none"}.`;
			}
			if (!allowedSet.has(command)) return "Command is not declared in the scope.";
			try {
				const result = await execFileAsync("bash", ["-lc", command], {
					cwd,
					timeout: RUN_CHECK_TIMEOUT_MS,
					maxBuffer: 8 * 1024 * 1024,
					signal,
					env: getShellEnv(),
				});
				const stdout = scrubSecrets(String(result.stdout ?? ""));
				const stderr = scrubSecrets(String(result.stderr ?? ""));
				return clip(`$ ${command}\n${stdout}${stderr ? `\n${stderr}` : ""}\nexit 0`.trim());
			} catch (error: any) {
				const stdout = String(error?.stdout ?? "");
				const stderr = String(error?.stderr ?? error?.message ?? String(error));
				const 				timedOut = error?.killed || error?.signal === "SIGTERM";
				const exit = typeof error?.code === "number" ? error.code : "failed";
				return clip(scrubSecrets(
					`$ ${command}\n${stdout}${stdout && stderr ? "\n" : ""}${stderr}\nexit ${exit}${timedOut ? " (timeout)" : ""}`.trim(),
				));
			}
		},
	);

	return [read, glob, grep, list, gitDiff, gitLog, gitShow, runCheck] as unknown as AgentTool[];
}

/** Tool names that must never exist in the verifier registry. */
export const FORBIDDEN_VERIFIER_TOOLS = ["write", "edit", "bash", "powershell", "commit", "git_commit"] as const;

export interface IndependentVerifierOptions {
	cwd: string;
	scope: TaskScope;
	originalRequest?: string;
	status?: string;
	diff?: string;
	model: Model<any>;
	modelRuntime: ModelRuntime;
	timeoutMs?: number;
	agentDir?: string;
}

export interface IndependentVerifierResult {
	output: string;
	prompt: string;
	toolNames: string[];
}

export interface BuildVerifierArtifactsOptions {
	cwd: string;
	scope: TaskScope;
	originalRequest?: string;
}

/** Capture working tree status and diff for the verifier prompt. */
export async function collectVerifierArtifacts(options: BuildVerifierArtifactsOptions): Promise<{ status: string; diff: string }> {
	const [status, diff] = await Promise.all([
		runGit(options.cwd, ["status", "--short"]),
		runGit(options.cwd, ["diff", "--no-color", "--stat", "HEAD"]),
	]);
	return { status, diff };
}

/** Run a fresh verifier agent and return its structured output. */
export async function runIndependentVerifier(options: IndependentVerifierOptions): Promise<IndependentVerifierResult> {
	const { cwd, scope, model, modelRuntime } = options;
	const [status, diff] = await Promise.all([
		options.status !== undefined ? Promise.resolve(options.status) : runGit(cwd, ["status", "--short"]),
		options.diff !== undefined
			? Promise.resolve(options.diff)
			: runGit(cwd, ["diff", "--no-color", "--stat", "HEAD"]).then((stat) =>
					runGit(cwd, ["diff", "--no-color", "HEAD"]).then((full) => {
						const combined = `${stat}\n\n${full}`;
						return combined.length > DEFAULT_DIFF_LIMIT
							? `${combined.slice(0, DEFAULT_DIFF_LIMIT)}\n[working tree diff truncated; use git_diff for the rest]`
							: combined;
					}),
				),
	]);
	const prompt = buildVerifierPrompt({
		scope,
		originalRequest: options.originalRequest ?? scope.originalRequest,
		status,
		diff,
	});
	const tools = createVerifierTools(cwd, scope);
	const timeoutMs = options.timeoutMs ?? 180_000;
	const agent = new Agent({
		initialState: {
			systemPrompt: prompt,
			model,
			thinkingLevel: "low",
			tools,
			messages: [],
		},
		convertToLlm: convertToLlm as any,
		streamFn: async (requestModel, context, requestOptions) =>
			modelRuntime.streamSimple(requestModel, context, requestOptions),
		sessionId: `aurel-verify-${Date.now()}`,
	});
	let timedOut = false;
	const timer = setTimeout(() => {
		timedOut = true;
		agent.abort();
	}, timeoutMs);
	try {
		await agent.prompt("Verify the scope against the working tree now. Use tools as needed. Return only the structured verdict.");
		await agent.waitForIdle();
		if (timedOut) throw new Error(`verifier timed out after ${Math.round(timeoutMs / 1000)}s`);
	} finally {
		clearTimeout(timer);
	}
	const assistantMessages = agent.state.messages.filter((message) => message.role === "assistant");
	const last = assistantMessages[assistantMessages.length - 1];
	const text =
		last && Array.isArray(last.content)
			? last.content
					.filter((block): block is { type: "text"; text: string } => block.type === "text" && typeof (block as any).text === "string")
					.map((block) => block.text)
					.join("\n")
			: "";
	return { output: text, prompt, toolNames: tools.map((tool) => tool.name) };
}

export function verifierAgentDir(agentDir: string): string {
	return join(agentDir);
}
