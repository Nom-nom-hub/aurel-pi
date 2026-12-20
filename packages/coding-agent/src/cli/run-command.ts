import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { Model } from "@earendil-works/pi-ai/compat";
import { normalizeBrakeLimits } from "../aurel/brakes.ts";
import {
	formatHeadlessPlain,
	HeadlessStartError,
	headlessExitCode,
	runHeadlessTask,
	toHeadlessJson,
} from "../aurel/headless.ts";
import { APP_NAME } from "../config.ts";
import type { AgentSession } from "../core/agent-session.ts";
import { createAgentSessionFromServices, createAgentSessionServices } from "../core/agent-session-services.ts";
import { applyHttpProxySettings, configureHttpDispatcher } from "../core/http-dispatcher.ts";
import { resolveCliModel } from "../core/model-resolver.ts";
import type { ModelRuntime } from "../core/model-runtime.ts";
import { SessionManager } from "../core/session-manager.ts";
import { SettingsManager } from "../core/settings-manager.ts";

export const RUN_USAGE = `Usage: ${APP_NAME} run "<task>" [--json] [--max-steps N]

Runs one whole job without the interface: sets a scope from the task, plans,
does the work, runs the verifier, then exits.

Options:
  --json            Print one JSON object instead of plain lines
  --max-steps N     Cap the work loop at N steps (default 30)
  --help, -h        Show this help

Exit codes:
  0  the verdict is VERIFIED
  1  the verdict is FAILED or PARTIAL
  2  the run could not start (no provider, no key, bad task)`;

export interface ParsedRunArgs {
	task: string;
	json: boolean;
	maxSteps: number;
	help: boolean;
	provider?: string;
	model?: string;
	apiKey?: string;
	offline?: boolean;
}

export type RunArgsParseResult = { ok: true; args: ParsedRunArgs } | { ok: false; error: string };

/** Parse the arguments after `aurel run`. */
export function parseRunArgs(args: string[]): RunArgsParseResult {
	let json = false;
	let help = false;
	let maxSteps = 30;
	let provider: string | undefined;
	let model: string | undefined;
	let apiKey: string | undefined;
	let offline = false;
	const taskParts: string[] = [];
	let optionsEnded = false;

	const takeValue = (index: number, flag: string): string | { error: string } => {
		const value = args[index];
		if (value === undefined || value.startsWith("-")) return { error: `${flag} requires a value` };
		return value;
	};

	for (let index = 0; index < args.length; index++) {
		const arg = args[index]!;
		if (optionsEnded) {
			taskParts.push(arg);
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
		if (arg === "--max-steps" || arg.startsWith("--max-steps=")) {
			let value: string;
			if (arg.startsWith("--max-steps=")) {
				value = arg.slice("--max-steps=".length);
			} else {
				const taken = takeValue(index + 1, "--max-steps");
				if (typeof taken !== "string") return { ok: false, error: taken.error };
				value = taken;
				index += 1;
			}
			if (!/^\d+$/.test(value) || Number(value) < 1) {
				return { ok: false, error: "--max-steps must be a positive integer" };
			}
			maxSteps = Number(value);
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
		if (arg.startsWith("-")) {
			return { ok: false, error: `unknown option ${arg}` };
		}
		taskParts.push(arg);
	}

	if (help) {
		return {
			ok: true,
			args: { task: taskParts.join(" ").trim(), json, maxSteps, help, provider, model, apiKey, offline },
		};
	}
	const task = taskParts.join(" ").trim();
	if (!task) return { ok: false, error: "bad task: missing task" };
	return {
		ok: true,
		args: { task, json, maxSteps, help, provider, model, apiKey, offline },
	};
}

export interface HeadlessSessionHost {
	session: AgentSession;
	model?: Model<any>;
	modelRuntime?: ModelRuntime;
	dispose: () => Promise<void> | void;
}

export interface HeadlessRunCommandOptions {
	cwd: string;
	agentDir: string;
	offline?: boolean;
	stdout?: (line: string) => void;
	stderr?: (line: string) => void;
	createHost?: (
		args: ParsedRunArgs,
		options: HeadlessRunCommandOptions,
	) => Promise<HeadlessSessionHost | { error: string }>;
}

export async function createDefaultHeadlessHost(
	args: ParsedRunArgs,
	options: HeadlessRunCommandOptions,
): Promise<HeadlessSessionHost | { error: string }> {
	if (args.provider && !args.model) return { error: "--provider requires --model" };
	const settingsManager = SettingsManager.create(options.cwd, options.agentDir);
	applyHttpProxySettings(settingsManager.getGlobalSettings().httpProxy);
	configureHttpDispatcher(settingsManager.getHttpIdleTimeoutMs());
	const services = await createAgentSessionServices({
		cwd: options.cwd,
		agentDir: options.agentDir,
		settingsManager,
		modelRuntimeSignal: AbortSignal.timeout(15_000),
		resourceLoaderOptions: {
			packageCommandOutput: "capture",
			noExtensions: true,
		},
	});
	let model: Model<any> | undefined;
	let thinkingLevel: ThinkingLevel | undefined;
	try {
		if (args.model) {
			const resolved = resolveCliModel({
				cliProvider: args.provider,
				cliModel: args.model,
				modelRuntime: services.modelRuntime,
				inlineApiKey: Boolean(args.apiKey),
			});
			if (resolved.error) {
				await services.modelRuntime.dispose();
				return { error: resolved.error };
			}
			model = resolved.model;
			thinkingLevel = resolved.thinkingLevel;
		}
		if (args.apiKey) {
			if (!model) {
				await services.modelRuntime.dispose();
				return { error: "--api-key requires --model" };
			}
			await services.modelRuntime.setRuntimeApiKey(model.provider, args.apiKey);
		}
		const sessionManager = SessionManager.inMemory(options.cwd);
		const created = await createAgentSessionFromServices({
			services,
			sessionManager,
			model,
			thinkingLevel,
		});
		return {
			session: created.session,
			model: created.session.model,
			modelRuntime: services.modelRuntime,
			dispose: async () => {
				created.session.dispose();
				await services.modelRuntime.dispose();
			},
		};
	} catch (error) {
		await services.modelRuntime.dispose();
		throw error;
	}
}

/** Run `aurel run`: one full headless job with exit codes 0, 1, or 2. */
export async function runHeadlessCliCommand(args: string[], options: HeadlessRunCommandOptions): Promise<number> {
	const out = options.stdout ?? ((line: string) => console.log(line));
	const err = options.stderr ?? ((line: string) => console.error(line));
	const parsed = parseRunArgs(args);
	const wantsJson = args.includes("--json");
	const failStart = (message: string, task = ""): number => {
		if (wantsJson) out(JSON.stringify({ task, error: message }));
		else err(`could not start: ${message}`);
		return 2;
	};
	if (!parsed.ok) return failStart(parsed.error);
	const runArgs = parsed.args;
	if (runArgs.help) {
		out(RUN_USAGE);
		return 0;
	}

	let host: HeadlessSessionHost | { error: string };
	try {
		host =
			options.createHost !== undefined
				? await options.createHost(runArgs, options)
				: await createDefaultHeadlessHost(runArgs, options);
	} catch (error) {
		return failStart(error instanceof Error ? error.message : String(error), runArgs.task);
	}
	if ("error" in host) return failStart(host.error, runArgs.task);

	try {
		const settings = SettingsManager.create(options.cwd, options.agentDir);
		const limits = normalizeBrakeLimits({
			maxSteps: settings.getMaxSteps(),
			maxMinutes: settings.getMaxMinutes(),
			maxTokens: settings.getMaxTokens(),
			maxCost: settings.getMaxCost(),
		});
		const explicitMaxSteps = args.some((arg) => arg === "--max-steps" || arg.startsWith("--max-steps="));
		const result = await runHeadlessTask({
			task: runArgs.task,
			cwd: options.cwd,
			session: host.session,
			model: host.model,
			modelRuntime: host.modelRuntime,
			maxSteps: explicitMaxSteps ? runArgs.maxSteps : limits.maxSteps,
			maxMinutes: limits.maxMinutes,
			maxTokens: limits.maxTokens,
			maxCost: limits.maxCost,
		});
		if (runArgs.json) out(JSON.stringify(toHeadlessJson(result)));
		else for (const line of formatHeadlessPlain(result)) out(line);
		return headlessExitCode(result.verdict);
	} catch (error) {
		if (error instanceof HeadlessStartError) return failStart(error.message, runArgs.task);
		err(`run failed: ${error instanceof Error ? error.message : String(error)}`);
		return 1;
	} finally {
		await host.dispose();
	}
}
