/** `aurel build "<goal>"`: overnight goal builder with checks, commits and a morning report. */
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { Model } from "@earendil-works/pi-ai/compat";
import { formatApprovalNotDone, getToolApprovalRequest } from "../aurel/approval.ts";
import { normalizeBrakeLimits } from "../aurel/brakes.ts";
import {
	buildGoalStepPrompt,
	commitGoalStep,
	createGoalPlan,
	type GoalReport,
	goalExitCode,
	resolveGoalVerifyCommand,
	runGoal,
	runGoalVerifyCommand,
	toGoalJson,
} from "../aurel/goal.ts";
import { APP_NAME } from "../config.ts";
import type { AgentSession } from "../core/agent-session.ts";
import type { ModelRuntime } from "../core/model-runtime.ts";
import { SettingsManager } from "../core/settings-manager.ts";
import {
	createDefaultHeadlessHost,
	type HeadlessRunCommandOptions,
	type HeadlessSessionHost,
	type ParsedRunArgs,
} from "./run-command.ts";

export const GOAL_USAGE = `Usage: ${APP_NAME} build "<goal>" [options]

Works a goal in small steps without prompts. After each step it runs the project's
check command (tests or verify). It commits only steps that pass, tries once to fix
a failed step, and writes .aurel/goal-report.md with done steps, proof, failures
and what is left.

Options:
  --verify-command "<cmd>"  Check command to run after each step
  --max-steps N             Step cap for this run (0 disables; default from settings)
  --max-minutes N           Time cap in minutes (0 disables; default from settings)
  --max-tokens N            Token cap (0 disables; default from settings)
  --max-cost USD            Estimated cost cap in USD (0 disables; default from settings)
  --provider <name>         Provider for --model
  --model <pattern>         Model pattern or id
  --api-key <key>           Inline API key
  --offline                 Offline mode
  --json                    Print one JSON object at the end
  --help, -h                Show this help

Exit codes:
  0  every step passed and was checked
  1  stopped early (failed step, cap, or abort); work is kept
  2  the run could not start`;

export interface ParsedGoalArgs {
	goal: string;
	json: boolean;
	help: boolean;
	verifyCommand?: string;
	maxSteps?: number;
	maxMinutes?: number;
	maxTokens?: number;
	maxCost?: number;
	provider?: string;
	model?: string;
	apiKey?: string;
	offline?: boolean;
}

export type GoalArgsParseResult = { ok: true; args: ParsedGoalArgs } | { ok: false; error: string };

function parseNonNegativeNumber(value: string, flag: string, integer: boolean): number | { error: string } {
	if (!/^\d+(?:\.\d+)?$/.test(value)) return { error: `${flag} must be a non-negative number` };
	const parsed = Number(value);
	if (integer && !Number.isInteger(parsed)) return { error: `${flag} must be a whole number` };
	if (!Number.isFinite(parsed) || parsed < 0) return { error: `${flag} must be a non-negative number` };
	return parsed;
}

/** Parse arguments after `aurel build`. */
export function parseGoalArgs(args: string[]): GoalArgsParseResult {
	let json = false;
	let help = false;
	let verifyCommand: string | undefined;
	let maxSteps: number | undefined;
	let maxMinutes: number | undefined;
	let maxTokens: number | undefined;
	let maxCost: number | undefined;
	let provider: string | undefined;
	let model: string | undefined;
	let apiKey: string | undefined;
	let offline: boolean | undefined;
	const goalParts: string[] = [];
	let optionsEnded = false;

	const takeValue = (index: number, flag: string): string | { error: string } => {
		const value = args[index];
		if (value === undefined || value.startsWith("-")) return { error: `${flag} requires a value` };
		return value;
	};

	for (let index = 0; index < args.length; index++) {
		const arg = args[index]!;
		if (optionsEnded) {
			goalParts.push(arg);
			continue;
		}
		if (arg === "--") {
			optionsEnded = true;
			continue;
		}
		if (arg === "--help" || arg === "-h") {
			help = true;
			continue;
		}
		if (arg === "--json") {
			json = true;
			continue;
		}
		if (arg === "--offline") {
			offline = true;
			continue;
		}
		if (arg === "--verify-command" || arg.startsWith("--verify-command=")) {
			if (arg.startsWith("--verify-command=")) {
				verifyCommand = arg.slice("--verify-command=".length);
				if (!verifyCommand.trim()) return { ok: false, error: "--verify-command requires a value" };
			} else {
				const taken = takeValue(index + 1, "--verify-command");
				if (typeof taken !== "string") return { ok: false, error: taken.error };
				verifyCommand = taken;
				index += 1;
			}
			continue;
		}
		if (
			arg === "--max-steps" ||
			arg.startsWith("--max-steps=") ||
			arg === "--max-minutes" ||
			arg.startsWith("--max-minutes=") ||
			arg === "--max-tokens" ||
			arg.startsWith("--max-tokens=") ||
			arg === "--max-cost" ||
			arg.startsWith("--max-cost=")
		) {
			const flag = arg.split("=")[0]!;
			let value: string;
			if (arg.startsWith(`${flag}=`)) {
				value = arg.slice(flag.length + 1);
			} else {
				const taken = takeValue(index + 1, flag);
				if (typeof taken !== "string") return { ok: false, error: taken.error };
				value = taken;
				index += 1;
			}
			const parsed = parseNonNegativeNumber(value, flag, flag === "--max-steps" || flag === "--max-tokens");
			if (typeof parsed !== "number") return { ok: false, error: parsed.error };
			if (flag === "--max-steps") maxSteps = parsed;
			else if (flag === "--max-minutes") maxMinutes = parsed;
			else if (flag === "--max-tokens") maxTokens = parsed;
			else maxCost = parsed;
			continue;
		}
		if (arg === "--provider" || arg === "--model" || arg === "--api-key") {
			const taken = takeValue(index + 1, arg);
			if (typeof taken !== "string") return { ok: false, error: taken.error };
			index += 1;
			if (arg === "--provider") provider = taken;
			else if (arg === "--model") model = taken;
			else apiKey = taken;
			continue;
		}
		if (arg.startsWith("-")) return { ok: false, error: `unknown option ${arg}` };
		goalParts.push(arg);
	}

	const goal = goalParts.join(" ").trim();
	if (!help && !goal) return { ok: false, error: "bad goal: missing goal" };
	if (provider && !model) return { ok: false, error: "--provider requires --model" };
	if (apiKey && !model) return { ok: false, error: "--api-key requires --model" };
	return {
		ok: true,
		args: {
			goal,
			json,
			help,
			...(verifyCommand ? { verifyCommand } : {}),
			...(maxSteps !== undefined ? { maxSteps } : {}),
			...(maxMinutes !== undefined ? { maxMinutes } : {}),
			...(maxTokens !== undefined ? { maxTokens } : {}),
			...(maxCost !== undefined ? { maxCost } : {}),
			...(provider ? { provider } : {}),
			...(model ? { model } : {}),
			...(apiKey ? { apiKey } : {}),
			...(offline !== undefined ? { offline } : {}),
		},
	};
}

export interface GoalCommandOptions {
	cwd: string;
	agentDir: string;
	offline?: boolean;
	stdout?: (line: string) => void;
	stderr?: (line: string) => void;
	createHost?: (
		args: ParsedRunArgs,
		options: HeadlessRunCommandOptions,
	) => Promise<HeadlessSessionHost | { error: string }>;
	onReport?: (report: GoalReport) => void;
	signal?: AbortSignal;
}

async function hasModelAuth(model: Model<any>, modelRuntime: ModelRuntime): Promise<boolean> {
	try {
		return Boolean(await modelRuntime.getAuth(model));
	} catch {
		return false;
	}
}

function attachGoalApproval(session: AgentSession, cwd: string): { denied: string[]; dispose: () => void } {
	const denied: string[] = [];
	const safeMode =
		typeof session.settingsManager?.getSafeMode === "function" ? session.settingsManager.getSafeMode() : true;
	if (!safeMode) return { denied, dispose: () => {} };
	session.setToolApprovalHandler(async (context) => {
		const request = getToolApprovalRequest(context.toolCall.name, context.args, cwd);
		if (!request) return undefined;
		const notice = formatApprovalNotDone(request);
		denied.push(notice);
		return { block: true, reason: notice };
	});
	return { denied, dispose: () => session.setToolApprovalHandler(undefined) };
}

/** Run `aurel build`: goal loop with checks, commits, caps and a morning report. */
export async function runGoalCliCommand(args: string[], options: GoalCommandOptions): Promise<number> {
	const out = options.stdout ?? ((line: string) => console.log(line));
	const err = options.stderr ?? ((line: string) => console.error(line));
	const parsed = parseGoalArgs(args);
	const wantsJson = args.includes("--json");
	const failStart = (message: string, goal = ""): number => {
		if (wantsJson) out(JSON.stringify({ goal, error: message }));
		else err(`could not start: ${message}`);
		return 2;
	};
	if (!parsed.ok) return failStart(parsed.error);
	const goalArgs = parsed.args;
	if (goalArgs.help) {
		out(GOAL_USAGE);
		return 0;
	}

	const settings = SettingsManager.create(options.cwd, options.agentDir);
	const limits = normalizeBrakeLimits({
		maxSteps: goalArgs.maxSteps ?? settings.getMaxSteps(),
		maxMinutes: goalArgs.maxMinutes ?? settings.getMaxMinutes(),
		maxTokens: goalArgs.maxTokens ?? settings.getMaxTokens(),
		maxCost: goalArgs.maxCost ?? settings.getMaxCost(),
	});

	const runArgs: ParsedRunArgs = {
		task: goalArgs.goal,
		json: false,
		maxSteps: limits.maxSteps > 0 ? limits.maxSteps : 30,
		help: false,
		provider: goalArgs.provider,
		model: goalArgs.model,
		apiKey: goalArgs.apiKey,
		offline: goalArgs.offline ?? options.offline,
	};
	const hostOptions: HeadlessRunCommandOptions = {
		cwd: options.cwd,
		agentDir: options.agentDir,
		offline: runArgs.offline,
		stdout: out,
		stderr: err,
	};
	let host: HeadlessSessionHost | { error: string };
	try {
		host = options.createHost
			? await options.createHost(runArgs, hostOptions)
			: await createDefaultHeadlessHost(runArgs, hostOptions);
	} catch (error) {
		return failStart(error instanceof Error ? error.message : String(error), goalArgs.goal);
	}
	if ("error" in host) return failStart(host.error, goalArgs.goal);

	try {
		const model = host.model ?? host.session.model;
		if (!model) return failStart("no provider or model configured", goalArgs.goal);
		const modelRuntime = host.modelRuntime ?? host.session.modelRuntime;
		if (!(await hasModelAuth(model, modelRuntime))) {
			return failStart(`no key or credential for provider ${model.provider}`, goalArgs.goal);
		}
		const verifyCommand = resolveGoalVerifyCommand(options.cwd, goalArgs.verifyCommand);
		if (!verifyCommand) {
			return failStart(
				'no check command found. pass --verify-command "<cmd>" or add a test script or AUREL.md commands.',
				goalArgs.goal,
			);
		}
		const plan = await createGoalPlan({ goal: goalArgs.goal, model, modelRuntime, signal: options.signal });
		const emit = goalArgs.json ? undefined : out;
		emit?.(`check: ${verifyCommand}`);
		const report = await runGoal({
			goal: goalArgs.goal,
			cwd: options.cwd,
			plan,
			verifyCommand,
			maxSteps: limits.maxSteps,
			maxMinutes: limits.maxMinutes,
			maxTokens: limits.maxTokens,
			maxCost: limits.maxCost,
			signal: options.signal,
			onLine: emit,
			onUpdate: options.onReport,
			async runStep(context) {
				const approval = attachGoalApproval(host.session, options.cwd);
				const onAbort = () => {
					void host.session.abort();
				};
				context.signal.addEventListener("abort", onAbort, { once: true });
				const unsubscribe = host.session.subscribe((event) => {
					if (event.type === "message_end" && event.message.role === "assistant") {
						const assistant = event.message as AssistantMessage;
						context.reportUsage({
							tokens: assistant.usage?.totalTokens,
							cost: assistant.usage?.cost?.total,
						});
					}
				});
				try {
					await host.session.prompt(buildGoalStepPrompt(context));
				} finally {
					unsubscribe();
					context.signal.removeEventListener("abort", onAbort);
					approval.dispose();
				}
				return { denied: [...approval.denied] };
			},
			runVerify: (command, cwd, signal) => runGoalVerifyCommand(command, cwd, signal),
			commit: (message, cwd) => commitGoalStep(message, cwd),
		});
		if (goalArgs.json) out(JSON.stringify(toGoalJson(report)));
		return goalExitCode(report);
	} catch (error) {
		if (goalArgs.json)
			out(JSON.stringify({ goal: goalArgs.goal, error: error instanceof Error ? error.message : String(error) }));
		else err(`goal failed: ${error instanceof Error ? error.message : String(error)}`);
		return 1;
	} finally {
		await host.dispose();
	}
}
