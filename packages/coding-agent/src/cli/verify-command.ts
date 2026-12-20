/** `aurel verify`: run only the independent verifier against the current tree and stored scope. */
import type { Model } from "@earendil-works/pi-ai/compat";
import { APP_NAME } from "../config.ts";
import type { AgentSession } from "../core/agent-session.ts";
import type { ModelRuntime } from "../core/model-runtime.ts";
import { computeTreeState } from "../aurel/tree-state.ts";
import { writeVerificationEvidence } from "../aurel/evidence.ts";
import { findLatestProjectScope } from "../aurel/session-return.ts";
import { runIndependentVerifier } from "../aurel/verify-runner.ts";
import {
	parseVerificationVerdict,
	type TaskScope,
	type VerificationVerdict,
} from "../aurel/workflow.ts";
import { AurelVerifyCard } from "../modes/interactive/aurel/workflow-cards.ts";
import { initTheme } from "../modes/interactive/theme/theme.ts";
import { stripAnsi } from "../utils/ansi.ts";
import {
	createDefaultHeadlessHost,
	type HeadlessRunCommandOptions,
	type HeadlessSessionHost,
	type ParsedRunArgs,
} from "./run-command.ts";

export const VERIFY_USAGE = `Usage: ${APP_NAME} verify [--provider <name> --model <name>] [--offline]

Runs only the independent verifier against the current tree and the stored scope.
It never starts the lead and never edits source files.

Exit codes:
  0  the verdict is VERIFIED
  1  the verdict is FAILED or PARTIAL
  2  the command could not start (no stored scope, no provider or key, bad arguments)`;

export interface ParsedVerifyArgs {
	help: boolean;
	provider?: string;
	model?: string;
	apiKey?: string;
	offline?: boolean;
}

export type VerifyArgsParseResult =
	| { ok: true; args: ParsedVerifyArgs }
	| { ok: false; error: string };

/** Parse the arguments after `aurel verify`. */
export function parseVerifyArgs(args: string[]): VerifyArgsParseResult {
	let help = false;
	let provider: string | undefined;
	let model: string | undefined;
	let apiKey: string | undefined;
	let offline = false;
	for (let index = 0; index < args.length; index++) {
		const arg = args[index]!;
		if (arg === "--help" || arg === "-h") {
			help = true;
			continue;
		}
		if (arg === "--offline") {
			offline = true;
			continue;
		}
		if (arg === "--provider" || arg === "--model" || arg === "--api-key") {
			const value = args[index + 1];
			if (value === undefined || value.startsWith("-")) return { ok: false, error: `${arg} requires a value` };
			index += 1;
			if (arg === "--provider") provider = value;
			else if (arg === "--model") model = value;
			else apiKey = value;
			continue;
		}
		if (arg.startsWith("-")) return { ok: false, error: `unknown option ${arg}` };
		return { ok: false, error: `unexpected argument ${arg}` };
	}
	if (provider && !model) return { ok: false, error: "--provider requires --model" };
	if (apiKey && !model) return { ok: false, error: "--api-key requires --model" };
	return { ok: true, args: { help, provider, model, apiKey, offline } };
}

export interface VerifyCommandOptions {
	cwd: string;
	agentDir: string;
	offline?: boolean;
	stdout?: (line: string) => void;
	stderr?: (line: string) => void;
	sessionDir?: string;
	scope?: TaskScope;
	createHost?: (
		args: ParsedRunArgs,
		options: HeadlessRunCommandOptions,
	) => Promise<HeadlessSessionHost | { error: string }>;
	runVerifier?: typeof runIndependentVerifier;
}

function fallbackVerdict(scope: TaskScope, message: string, commands: string[]): VerificationVerdict {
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

async function hasModelAuth(model: Model<any>, modelRuntime: ModelRuntime): Promise<boolean> {
	try {
		return Boolean(await modelRuntime.getAuth(model));
	} catch {
		return false;
	}
}

/** Render the verify card as plain text, matching the interface card. */
export function renderVerifyCardText(verdict: VerificationVerdict, commands?: readonly string[]): string[] {
	initTheme("ember");
	return new AurelVerifyCard(verdict, { commands: commands ?? verdict.commands ?? [] })
		.render(108)
		.map((line) => stripAnsi(line).trimEnd());
}

/** Run `aurel verify`: verifier only, no lead, exit 0 pass, 1 fail, 2 cannot start. */
export async function runVerifyCliCommand(args: string[], options: VerifyCommandOptions): Promise<number> {
	const out = options.stdout ?? ((line: string) => console.log(line));
	const err = options.stderr ?? ((line: string) => console.error(line));
	const parsed = parseVerifyArgs(args);
	const failStart = (message: string): number => {
		err(`could not start: ${message}`);
		return 2;
	};
	if (!parsed.ok) return failStart(parsed.error);
	const verifyArgs = parsed.args;
	if (verifyArgs.help) {
		out(VERIFY_USAGE);
		return 0;
	}

	const scope = options.scope ?? (await findLatestProjectScope(options.cwd, options.sessionDir));
	if (!scope) {
		err("no stored scope. run /scope first.");
		return 2;
	}

	const runArgs: ParsedRunArgs = {
		task: "",
		json: false,
		maxSteps: 30,
		help: false,
		provider: verifyArgs.provider,
		model: verifyArgs.model,
		apiKey: verifyArgs.apiKey,
		offline: verifyArgs.offline ?? options.offline,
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
		host = options.createHost ? await options.createHost(runArgs, hostOptions) : await createDefaultHeadlessHost(runArgs, hostOptions);
	} catch (error) {
		return failStart(error instanceof Error ? error.message : String(error));
	}
	if ("error" in host) return failStart(host.error);

	try {
		const model = host.model ?? host.session.model;
		if (!model) return failStart("no provider or model configured");
		const modelRuntime = host.modelRuntime ?? host.session.modelRuntime;
		if (!(await hasModelAuth(model, modelRuntime))) {
			return failStart(`no key or credential for provider ${model.provider}`);
		}

		const commands = [
			...new Set(
				scope.criteria
					.map((criterion) => criterion.command)
					.filter((command): command is string => Boolean(command)),
			),
		];
		let verdict: VerificationVerdict;
		const runVerifier = options.runVerifier ?? runIndependentVerifier;
		try {
			const result = await runVerifier({
				cwd: options.cwd,
				scope,
				originalRequest: scope.originalRequest,
				model,
				modelRuntime,
			});
			const parsedVerdict = parseVerificationVerdict(result.output, scope);
			verdict =
				parsedVerdict.verdict ??
				fallbackVerdict(
					scope,
					parsedVerdict.errors.length > 0 ? parsedVerdict.errors.join("; ") : "verifier returned no structured verdict",
					commands,
				);
			if (!parsedVerdict.ok && parsedVerdict.verdict) {
				verdict.gaps = [
					...new Set([...verdict.gaps, ...parsedVerdict.errors.map((error) => `verifier output: ${error}`)]),
				];
			}
		} catch (error) {
			verdict = fallbackVerdict(scope, `verifier failed: ${error instanceof Error ? error.message : String(error)}`, commands);
		}
		if (!verdict.commands && commands.length > 0) verdict.commands = commands;
		verdict.treeState = computeTreeState(options.cwd);
		writeVerificationEvidence(options.cwd, verdict, { commands, scope });
		for (const line of renderVerifyCardText(verdict, verdict.commands ?? commands)) out(line);
		return verdict.verdict === "VERIFIED" ? 0 : 1;
	} finally {
		await host.dispose();
	}
}

/** Alias with the shorter name used by some callers. */
export const runVerifyCommand = runVerifyCliCommand;
