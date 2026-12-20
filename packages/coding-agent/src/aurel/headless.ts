/** Headless one-task run: scope, plan, work, verify, then a verdict. Never prompts. */
import { execFile } from "node:child_process";
import { relative } from "node:path";
import { promisify } from "node:util";
import { Agent, type AgentTool } from "@earendil-works/pi-agent-core";
import { type AssistantMessage, createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { Model } from "@earendil-works/pi-ai/compat";
import type { AgentSession, AgentSessionEvent } from "../core/agent-session.ts";
import { convertToLlm } from "../core/messages.ts";
import type { ModelRuntime } from "../core/model-runtime.ts";
import { resolvePath } from "../utils/paths.ts";
import { formatApprovalNotDone, getToolApprovalRequest } from "./approval.ts";
import { type BrakeKind, RunBrakes } from "./brakes.ts";
import { writeStoredScope, writeVerificationEvidence } from "./evidence.ts";
import { recordProofVerdict } from "./proof.ts";
import { runIndependentVerifier } from "./verify-runner.ts";
import {
	type CriterionVerdict,
	type OverallVerdict,
	parsePlan,
	parseScope,
	parseVerificationVerdict,
	readAurelMdCommands,
	type TaskPlan,
	type TaskScope,
	toPlanText,
	toScopeText,
	type VerificationVerdict,
} from "./workflow.ts";

const execFileAsync = promisify(execFile);

export const DEFAULT_HEADLESS_MAX_STEPS = 30;

export class HeadlessStartError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "HeadlessStartError";
	}
}

export interface HeadlessRunOptions {
	task: string;
	cwd: string;
	session: AgentSession;
	model?: Model<any>;
	modelRuntime?: ModelRuntime;
	maxSteps?: number;
	maxMinutes?: number;
	maxTokens?: number;
	maxCost?: number;
	now?: () => number;
	signal?: AbortSignal;
	onLine?: (line: string) => void;
}

export interface HeadlessRunResult {
	task: string;
	verdict: OverallVerdict;
	criteria: CriterionVerdict[];
	filesChanged: string[];
	checkCommands: string[];
	capped: boolean;
	maxSteps: number;
	/** Which spend or time brake stopped the run, when one did. */
	brake?: BrakeKind;
	/** One line explaining a brake stop. */
	brakeLine?: string;
	lines: string[];
	denied: string[];
	/** What is still open when the run is not VERIFIED. */
	open: string[];
	scope: TaskScope;
	plan: TaskPlan;
}

const SCOPE_SYSTEM_PROMPT = `You turn a coding task into a task scope for AUREL. Reply only with scope text in this exact format:
objective: <one sentence: what this task must achieve>

in scope:
- <project file>

out of scope: <what must not change>

criteria:
- C1: <checkable statement> | check: <command that proves it>
- C2: <checkable statement> | check: <command that proves it>

Use 2 to 6 criteria. Each criterion needs a command that can prove it in the project directory.`;

const PLAN_SYSTEM_PROMPT = `You turn an AUREL task scope into an ordered plan. Reply only with numbered steps in this exact format:
1. <step> -> C1
2. <step> -> C1, C2

Every step must map to one or more criterion ids from the scope.`;

export function stripCodeFence(text: string): string {
	const lines = text.replace(/\r\n/g, "\n").split("\n");
	if (lines.length > 0 && lines[0]!.trim().startsWith("```")) lines.shift();
	if (lines.length > 0 && lines[lines.length - 1]!.trim() === "```") lines.pop();
	return lines.join("\n").trim();
}

function assistantText(message: AssistantMessage | undefined): string {
	if (!message || !Array.isArray(message.content)) return "";
	return message.content
		.filter(
			(block): block is { type: "text"; text: string } =>
				block.type === "text" && typeof (block as any).text === "string",
		)
		.map((block) => block.text)
		.join("\n")
		.trim();
}

export async function completeText(options: {
	model: Model<any>;
	modelRuntime: ModelRuntime;
	systemPrompt: string;
	userPrompt: string;
	signal?: AbortSignal;
}): Promise<string> {
	const agent = new Agent({
		initialState: {
			systemPrompt: options.systemPrompt,
			model: options.model,
			thinkingLevel: "off",
			tools: [] as AgentTool[],
			messages: [],
		},
		convertToLlm: convertToLlm as any,
		streamFn: async (requestModel, context, requestOptions) =>
			options.modelRuntime.streamSimple(requestModel, context, { ...requestOptions, signal: options.signal }),
		sessionId: `aurel-headless-${Date.now()}-${Math.random().toString(36).slice(2)}`,
	});
	await agent.prompt(options.userPrompt);
	await agent.waitForIdle();
	const messages = agent.state.messages.filter((message) => message.role === "assistant") as AssistantMessage[];
	const last = messages[messages.length - 1];
	if (last && (last.stopReason === "error" || last.stopReason === "aborted")) {
		throw new Error(last.errorMessage || `model request ${last.stopReason}`);
	}
	return assistantText(last);
}

async function createScopeFromTask(options: {
	task: string;
	cwd: string;
	model: Model<any>;
	modelRuntime: ModelRuntime;
	signal?: AbortSignal;
}): Promise<TaskScope> {
	let text: string;
	try {
		text = await completeText({
			model: options.model,
			modelRuntime: options.modelRuntime,
			systemPrompt: SCOPE_SYSTEM_PROMPT,
			userPrompt: `Task:\n${options.task}`,
			signal: options.signal,
		});
	} catch (error) {
		throw new HeadlessStartError(`could not set scope: ${error instanceof Error ? error.message : String(error)}`);
	}
	const cleaned = stripCodeFence(text);
	const start = cleaned.search(/^objective\s*:/im);
	const input = start > 0 ? cleaned.slice(start) : cleaned;
	const parsed = parseScope(input);
	if (!parsed.ok || !parsed.scope) {
		throw new HeadlessStartError(`could not set scope: ${parsed.errors.join("; ") || "invalid scope output"}`);
	}
	let scope: TaskScope = { ...parsed.scope, originalRequest: options.task };
	const aurelMd = readAurelMdCommands(options.cwd);
	if (aurelMd && aurelMd.commands.length > 0) {
		scope = {
			...scope,
			criteria: scope.criteria.map((criterion, index) => ({
				...criterion,
				command: aurelMd.commands[index % aurelMd.commands.length],
			})),
			commandSource: "AUREL.md",
		};
	}
	return scope;
}

async function createPlanFromScope(options: {
	scope: TaskScope;
	model: Model<any>;
	modelRuntime: ModelRuntime;
	signal?: AbortSignal;
}): Promise<TaskPlan> {
	let text: string;
	try {
		text = await completeText({
			model: options.model,
			modelRuntime: options.modelRuntime,
			systemPrompt: PLAN_SYSTEM_PROMPT,
			userPrompt: `Scope:\n${toScopeText(options.scope)}`,
			signal: options.signal,
		});
	} catch (error) {
		throw new HeadlessStartError(`could not set plan: ${error instanceof Error ? error.message : String(error)}`);
	}
	const cleaned = stripCodeFence(text);
	const start = cleaned.search(/^\s*(?:\d+[.)]|[-*])\s+/m);
	const input = start > 0 ? cleaned.slice(start) : cleaned;
	const parsed = parsePlan(input, options.scope);
	if (!parsed.ok || !parsed.plan) {
		throw new HeadlessStartError(`could not set plan: ${parsed.errors.join("; ") || "invalid plan output"}`);
	}
	return parsed.plan;
}

function pathFromArgs(args: unknown): string | undefined {
	if (!args || typeof args !== "object") return undefined;
	const input = args as Record<string, unknown>;
	const raw = input.path ?? input.file_path ?? input.filePath;
	return typeof raw === "string" && raw.trim().length > 0 ? raw : undefined;
}

function summarizeToolCall(name: string, args: unknown): string {
	if (args && typeof args === "object") {
		const input = args as Record<string, unknown>;
		const path = pathFromArgs(input);
		if (path) return `${name} ${path}`;
		if (typeof input.command === "string") {
			const command = input.command.trim().replace(/\s+/g, " ");
			return `${name} ${command.length > 60 ? `${command.slice(0, 57)}...` : command}`;
		}
	}
	return name;
}

function createCapAbortedStream(model: Model<any>, reason: string) {
	const stream = createAssistantMessageEventStream();
	const message: AssistantMessage = {
		role: "assistant",
		content: [{ type: "text", text: "" }],
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "aborted",
		errorMessage: reason,
		timestamp: Date.now(),
	};
	queueMicrotask(() => {
		stream.push({ type: "start", partial: message });
		stream.push({ type: "error", reason: "aborted", error: message });
	});
	return stream;
}

function summarizeAssistantStep(message: AssistantMessage): { text: string; hasToolCalls: boolean } {
	const toolCalls = message.content.filter((block) => block.type === "toolCall") as Array<{
		type: "toolCall";
		name: string;
		arguments: any;
	}>;
	if (toolCalls.length === 0) return { text: "reply", hasToolCalls: false };
	return {
		text: toolCalls.map((call) => summarizeToolCall(call.name, call.arguments)).join(", "),
		hasToolCalls: true,
	};
}

async function collectGitChangedFiles(cwd: string): Promise<string[]> {
	try {
		const result = await execFileAsync("git", ["status", "--porcelain"], {
			cwd,
			timeout: 10_000,
			maxBuffer: 2 * 1024 * 1024,
		});
		const files: string[] = [];
		for (const line of String(result.stdout ?? "").split(/\r?\n/)) {
			if (line.length < 4) continue;
			let path = line.slice(3).trim();
			const rename = path.indexOf(" -> ");
			if (rename >= 0) path = path.slice(rename + 4);
			if (path.startsWith('"') && path.endsWith('"')) path = path.slice(1, -1);
			if (path) files.push(path.replace(/\\/g, "/"));
		}
		return files;
	} catch {
		return [];
	}
}

function fallbackVerdict(scope: TaskScope, message: string): VerificationVerdict {
	const commands = [
		...new Set(
			scope.criteria.map((criterion) => criterion.command).filter((command): command is string => Boolean(command)),
		),
	];
	return {
		verdict: "FAILED",
		criteria: scope.criteria.map((criterion) => ({
			id: criterion.id,
			statement: criterion.statement,
			result: "MISSING" as const,
			evidence: message,
		})),
		gaps: [message],
		...(commands.length > 0 ? { commands } : {}),
		timestamp: new Date().toISOString(),
	};
}

async function runVerifier(options: {
	cwd: string;
	scope: TaskScope;
	task: string;
	model: Model<any>;
	modelRuntime: ModelRuntime;
}): Promise<VerificationVerdict> {
	const commands = [
		...new Set(
			options.scope.criteria
				.map((criterion) => criterion.command)
				.filter((command): command is string => Boolean(command)),
		),
	];
	try {
		const result = await runIndependentVerifier({
			cwd: options.cwd,
			scope: options.scope,
			originalRequest: options.task,
			model: options.model,
			modelRuntime: options.modelRuntime,
		});
		const parsed = parseVerificationVerdict(result.output, options.scope);
		const verdict =
			parsed.verdict ??
			fallbackVerdict(
				options.scope,
				parsed.errors.length > 0 ? parsed.errors.join("; ") : "verifier returned no structured verdict",
			);
		if (!parsed.ok && parsed.verdict) {
			verdict.gaps = [...new Set([...verdict.gaps, ...parsed.errors.map((error) => `verifier output: ${error}`)])];
		}
		if (!verdict.commands && commands.length > 0) verdict.commands = commands;
		return verdict;
	} catch (error) {
		return fallbackVerdict(
			options.scope,
			`verifier failed: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
}

/** Run one task from scope through verifier without any interface or prompt. */
export async function runHeadlessTask(options: HeadlessRunOptions): Promise<HeadlessRunResult> {
	const task = options.task.trim();
	if (!task) throw new HeadlessStartError("bad task: the task is empty");
	const maxSteps = Math.floor(options.maxSteps ?? DEFAULT_HEADLESS_MAX_STEPS);
	if (!Number.isFinite(maxSteps) || maxSteps < 0) {
		throw new HeadlessStartError("bad task: --max-steps must be a positive integer");
	}
	const model = options.model ?? options.session.model;
	const modelRuntime = options.modelRuntime ?? options.session.modelRuntime;
	if (!model) throw new HeadlessStartError("no provider or model configured");
	let hasAuth = false;
	try {
		hasAuth = Boolean(await modelRuntime.getAuth(model, { signal: options.signal }));
	} catch {
		hasAuth = false;
	}
	if (!hasAuth) throw new HeadlessStartError(`no key or credential for provider ${model.provider}`);

	const lines: string[] = [];
	const emit = (line: string) => {
		lines.push(line);
		options.onLine?.(line);
	};

	const scope = await createScopeFromTask({
		task,
		cwd: options.cwd,
		model,
		modelRuntime,
		signal: options.signal,
	});
	writeStoredScope(options.cwd, scope);
	emit(`scope: ${scope.objective}`);

	const plan = await createPlanFromScope({ scope, model, modelRuntime, signal: options.signal });
	emit(`plan: ${plan.steps.length} steps`);

	const denied: string[] = [];
	const openItems: string[] = [];
	const changed = new Set<string>();
	const argsByCall = new Map<string, unknown>();
	let leadSteps = 0;
	let capPending = false;
	let capReached = false;
	let leadActive = false;
	let brakeKind: BrakeKind | undefined;
	let brakeLine: string | undefined;
	const brakes = new RunBrakes(
		{
			maxSteps: 0,
			maxMinutes: options.maxMinutes ?? 0,
			maxTokens: options.maxTokens ?? 0,
			maxCost: options.maxCost ?? 0,
		},
		{ now: options.now },
	);
	const capReason = () => brakeLine ?? `step cap reached at ${maxSteps} steps`;
	const triggerBrake = (kind: BrakeKind) => {
		if (capReached) return;
		capReached = true;
		brakeKind = kind;
		brakeLine = brakes.stopLine() ?? `brakes: ${kind} cap reached`;
		emit(brakeLine);
		options.session.agent.abort();
	};
	let brakeTimer: ReturnType<typeof setTimeout> | undefined;
	if (brakes.limits.maxMinutes > 0) {
		brakeTimer = setTimeout(
			() => {
				const hit = brakes.check() ?? "minutes";
				triggerBrake(hit);
			},
			Math.max(0, brakes.limits.maxMinutes * 60_000),
		);
		brakeTimer.unref?.();
	}

	const safeMode =
		typeof options.session.settingsManager?.getSafeMode === "function"
			? options.session.settingsManager.getSafeMode()
			: true;
	if (safeMode) {
		options.session.setToolApprovalHandler(async (context) => {
			const request = getToolApprovalRequest(context.toolCall.name, context.args, options.cwd);
			if (!request) return undefined;
			const notice = formatApprovalNotDone(request);
			denied.push(notice);
			emit(`denied: ${notice}`);
			return { block: true, reason: notice };
		});
	} else {
		options.session.setToolApprovalHandler(undefined);
	}

	const onEvent = (event: AgentSessionEvent) => {
		if (event.type === "tool_execution_start") {
			argsByCall.set(event.toolCallId, event.args);
			return;
		}
		if (event.type === "tool_execution_end") {
			const args = argsByCall.get(event.toolCallId);
			argsByCall.delete(event.toolCallId);
			if (!event.isError && ["write", "edit", "write_file", "edit_file"].includes(event.toolName)) {
				const raw = pathFromArgs(args);
				if (raw) changed.add(relative(options.cwd, resolvePath(raw, options.cwd)).replace(/\\/g, "/"));
			}
			if (event.isError) openItems.push(describeFailedTool(event.toolName, args, event.result));
			return;
		}
		if (event.type === "message_end" && event.message.role === "assistant") {
			const assistant = event.message as AssistantMessage;
			brakes.addUsage({ tokens: assistant.usage?.totalTokens, cost: assistant.usage?.cost?.total });
			const hit = brakes.check();
			if (hit) triggerBrake(hit);
		}
		if (!leadActive) return;
		if (event.type === "message_end" && event.message.role === "assistant") {
			const assistant = event.message as AssistantMessage;
			if (assistant.stopReason === "aborted" || assistant.stopReason === "error") return;
			leadSteps += 1;
			const summary = summarizeAssistantStep(assistant);
			emit(`step ${leadSteps}  ${summary.text}`);
			if (summary.hasToolCalls && maxSteps > 0 && leadSteps >= maxSteps) capPending = true;
			return;
		}
		if (event.type === "turn_end" && capPending && !capReached) {
			capReached = true;
			capPending = false;
			options.session.agent.abort();
		}
	};
	const unsubscribe = options.session.subscribe(onEvent);
	const originalStreamFunction = options.session.agent.streamFunction;
	options.session.agent.streamFunction = (requestModel, context, requestOptions) => {
		if (capReached) return createCapAbortedStream(requestModel, capReason());
		return originalStreamFunction(requestModel, context, requestOptions);
	};
	leadActive = true;
	const leadPrompt = `Work on this task in the project.

Task:
${task}

Scope:
${toScopeText(scope)}
Plan:
${toPlanText(plan)}
Make the needed changes, run the checks you need, and finish with a short summary. Do not claim a check passed unless you ran it.`;
	try {
		await options.session.prompt(leadPrompt);
	} finally {
		leadActive = false;
		if (brakeTimer) clearTimeout(brakeTimer);
		options.session.agent.streamFunction = originalStreamFunction;
		unsubscribe();
		options.session.setToolApprovalHandler(undefined);
	}

	for (const file of await collectGitChangedFiles(options.cwd)) changed.add(file);

	const verdict = await runVerifier({
		cwd: options.cwd,
		scope,
		task,
		model,
		modelRuntime,
	});
	if (capReached) {
		verdict.verdict = "PARTIAL";
		verdict.gaps = [...new Set([...verdict.gaps, capReason()])];
	}
	// A failed command, tool call, or denied action stays open. A plain "done" from the model cannot close it.
	if (openItems.length > 0) {
		verdict.verdict = "FAILED";
		verdict.gaps = [...new Set([...verdict.gaps, ...openItems])];
	}
	const open = [
		...new Set([
			...verdict.gaps,
			...verdict.criteria
				.filter((criterion) => criterion.result !== "PASS")
				.map((criterion) => `${criterion.id} ${criterion.result}`),
			...openItems,
		]),
	].filter((item) => item.trim().length > 0);
	if (verdict.verdict !== "VERIFIED" && open.length === 0) open.push(`verdict is ${verdict.verdict}`);

	const checkCommands = [
		...new Set(
			scope.criteria.map((criterion) => criterion.command).filter((command): command is string => Boolean(command)),
		),
	];
	writeVerificationEvidence(options.cwd, verdict, { commands: checkCommands, scope });
	const changedFiles = [...changed].sort();
	recordProofVerdict(options.cwd, verdict, changedFiles[0] ? { path: changedFiles[0], line: 1 } : undefined);
	return {
		task,
		verdict: verdict.verdict,
		criteria: verdict.criteria,
		filesChanged: changedFiles,
		checkCommands,
		capped: capReached,
		maxSteps,
		...(brakeKind ? { brake: brakeKind } : {}),
		...(brakeLine ? { brakeLine } : {}),
		lines,
		denied,
		open,
		scope,
		plan,
	};
}

export function formatHeadlessPlain(result: HeadlessRunResult): string[] {
	const lines = [...result.lines];
	if (result.capped) lines.push(result.brakeLine ?? `cap reached: max steps ${result.maxSteps}`);
	lines.push(`verdict: ${result.verdict}`);
	for (const criterion of result.criteria) {
		if (criterion.result === "PASS") continue;
		const statement = criterion.statement ? `${criterion.statement}: ` : "";
		lines.push(`${criterion.id}: ${criterion.result}  ${statement}${criterion.evidence}`);
	}
	if (result.verdict !== "VERIFIED") {
		const open = result.open.length > 0 ? result.open : [`verdict is ${result.verdict}`];
		lines.push(`open: ${open.join("; ")}`);
	}
	return lines;
}

export function toHeadlessJson(result: HeadlessRunResult): Record<string, unknown> {
	return {
		task: result.task,
		verdict: result.verdict,
		criteria: result.criteria.map((criterion) => ({
			id: criterion.id,
			statement: criterion.statement,
			result: criterion.result,
			evidence: criterion.evidence,
		})),
		filesChanged: result.filesChanged,
		checkCommands: result.checkCommands,
		...(result.capped ? { capped: true } : {}),
		...(result.brake ? { brake: result.brake } : {}),
		...(result.denied.length > 0 ? { denied: result.denied } : {}),
		...(result.open.length > 0 ? { open: result.open } : {}),
	};
}

/** One line naming a failed headless tool call and what it left open. */
function describeFailedTool(toolName: string, args: unknown, result: unknown): string {
	const input = (args ?? {}) as Record<string, unknown>;
	if (typeof input.command === "string" && input.command.trim()) {
		const command = input.command.trim().replace(/\s+/g, " ");
		return `${toolName} command failed: ${command.length > 100 ? `${command.slice(0, 97)}...` : command}`;
	}
	const raw = pathFromArgs(args);
	if (raw) {
		const blocks = (result as { content?: Array<{ type?: string; text?: string }> } | undefined)?.content ?? [];
		const firstLine = blocks
			.map((block) => (block.type === "text" && typeof block.text === "string" ? block.text : ""))
			.join("\n")
			.split(/\r?\n/)
			.map((line) => line.trim())
			.find(Boolean);
		if (firstLine) return firstLine;
		return `${toolName} failed: ${raw}`;
	}
	return `${toolName} failed`;
}

export function headlessExitCode(verdict: OverallVerdict): number {
	return verdict === "VERIFIED" ? 0 : 1;
}
