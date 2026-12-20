/** `aurel race "<task>"`: run one task twice with two models and keep the winner. */
import { createInterface } from "node:readline";
import type { Model } from "@earendil-works/pi-ai/compat";
import {
	formatRaceModel,
	formatRaceResult,
	parseRaceArgs,
	RaceError,
	type RaceModelPair,
	type RaceRunner,
	type RaceRunResult,
	RaceUnavailableError,
	runRace,
} from "../aurel/race.ts";
import { createHeadlessRaceRunner, resolveRaceModels } from "../aurel/race-runner.ts";
import { APP_NAME } from "../config.ts";
import { createAgentSessionServices } from "../core/agent-session-services.ts";
import { applyHttpProxySettings, configureHttpDispatcher } from "../core/http-dispatcher.ts";
import { findInitialModel, resolveCliModel } from "../core/model-resolver.ts";
import type { ModelRuntime } from "../core/model-runtime.ts";
import { SettingsManager } from "../core/settings-manager.ts";

export const RACE_USAGE = `Usage: ${APP_NAME} race "<task>" [options]

Runs the same task twice in two isolated copies of this folder: once with the
current model (A) and once with a second model (B). Both copies run the project's
verify command. The attempt whose proof passes wins; if both pass, the smaller
diff wins and the reason is shown. If both fail, both copies are kept and reported.
The comparison shows changes, proof, time and cost. If no second model is available
it says so before starting.

Options:
  --second <provider/model>  Pick the second model (default: next available)
  --model <provider/model>   Pick the current model for run A
  --winner A|B               Pick the winner without asking
  --keep-loser               Compare without dropping either copy
  --max-steps N              Cap each work loop at N steps (default 30)
  --json                     Print one JSON object
  --help, -h                 Show this help

Exit codes:
  0  race finished
  1  race failed
  2  could not start (bad arguments, no second model, no provider or key)`;

export interface RaceCommandOptions {
	cwd: string;
	agentDir: string;
	offline?: boolean;
	stdout?: (line: string) => void;
	stderr?: (line: string) => void;
	/** Test hooks: skip service creation and use these instead. */
	modelRuntime?: ModelRuntime;
	currentModel?: Model<any>;
	runner?: RaceRunner;
	models?: RaceModelPair;
	promptWinner?: (result: RaceRunResult) => Promise<"A" | "B" | undefined>;
}

function askWinner(result: RaceRunResult, output: NodeJS.WritableStream): Promise<"A" | "B" | undefined> {
	if (!process.stdin.isTTY) return Promise.resolve(undefined);
	return new Promise((resolve) => {
		const rl = createInterface({ input: process.stdin, output });
		rl.question(
			`keep [a] ${result.contenders[0].id} or [b] ${result.contenders[1].id} (esc/enter keeps both): `,
			(answer) => {
				rl.close();
				const value = answer.trim().toUpperCase();
				resolve(value === "A" || value === "B" ? value : undefined);
			},
		);
	});
}

/** Run `aurel race`. */
export async function runRaceCliCommand(args: string[], options: RaceCommandOptions): Promise<number> {
	const out = options.stdout ?? ((line: string) => console.log(line));
	const err = options.stderr ?? ((line: string) => console.error(line));
	const parsed = parseRaceArgs(args);
	const wantsJson = args.includes("--json");
	const failStart = (message: string): number => {
		if (wantsJson) out(JSON.stringify({ task: "", error: message }));
		else err(`could not start: ${message}`);
		return 2;
	};
	if (!parsed.ok) return failStart(parsed.error);
	const raceArgs = parsed.args;
	if (raceArgs.help) {
		out(RACE_USAGE);
		return 0;
	}

	let ownedRuntime: ModelRuntime | undefined;
	let disposeOwned: (() => Promise<void> | void) | undefined;
	try {
		let modelRuntime = options.modelRuntime;
		let currentModel = options.currentModel;
		let models = options.models;
		if (!modelRuntime && !models) {
			const settingsManager = SettingsManager.create(options.cwd, options.agentDir);
			applyHttpProxySettings(settingsManager.getGlobalSettings().httpProxy);
			configureHttpDispatcher(settingsManager.getHttpIdleTimeoutMs());
			const services = await createAgentSessionServices({
				cwd: options.cwd,
				agentDir: options.agentDir,
				settingsManager,
				modelRuntimeSignal: AbortSignal.timeout(15_000),
				resourceLoaderOptions: { packageCommandOutput: "capture", noExtensions: true },
			});
			modelRuntime = services.modelRuntime;
			ownedRuntime = modelRuntime;
			disposeOwned = () => modelRuntime?.dispose();
			if (!currentModel) {
				if (raceArgs.model) {
					const slash = raceArgs.model.indexOf("/");
					const resolved = resolveCliModel({
						cliProvider: slash > 0 ? raceArgs.model.slice(0, slash) : undefined,
						cliModel: slash > 0 ? raceArgs.model.slice(slash + 1) : raceArgs.model,
						modelRuntime,
						inlineApiKey: Boolean(raceArgs.apiKey),
					});
					if (resolved.error) return failStart(resolved.error);
					currentModel = resolved.model;
				} else {
					const settings = services.settingsManager;
					const result = await findInitialModel({
						scopedModels: [],
						isContinuing: false,
						defaultProvider: settings.getDefaultProvider(),
						defaultModelId: settings.getDefaultModel(),
						defaultThinkingLevel: settings.getDefaultThinkingLevel(),
						modelThinkingLevels: settings.getAllModelThinkingLevels(),
						modelRuntime,
					});
					currentModel = result.model;
				}
			}
			if (!currentModel) return failStart("no provider or model configured");
			if (raceArgs.apiKey && raceArgs.model && modelRuntime) {
				await modelRuntime.setRuntimeApiKey(currentModel.provider, raceArgs.apiKey);
			}
		}
		if (!modelRuntime && !models) return failStart("no model runtime available");
		if (!models) {
			if (!currentModel) return failStart("no current model available");
			models = await resolveRaceModels({
				currentModel,
				modelRuntime: modelRuntime!,
				agentDir: options.agentDir,
				second: raceArgs.second,
			});
		}
		const runner =
			options.runner ??
			createHeadlessRaceRunner({
				agentDir: options.agentDir,
				modelRuntime: modelRuntime!,
				models,
				maxSteps: raceArgs.maxSteps,
			});
		if (!wantsJson) err(`race: A ${formatRaceModel(models.current)} vs B ${formatRaceModel(models.second)}`);
		let promptWinner = options.promptWinner;
		if (!promptWinner && !raceArgs.keepLoser) {
			promptWinner = (result) => askWinner(result, process.stderr);
		}
		const result = await runRace({
			cwd: options.cwd,
			task: raceArgs.task,
			models,
			runner,
			onLine: wantsJson ? undefined : (line) => err(line),
			keepLoser: raceArgs.keepLoser,
			pickWinner: async (raceResult) => {
				if (raceArgs.winner) return raceArgs.winner;
				if (raceArgs.keepLoser) return undefined;
				return promptWinner ? promptWinner(raceResult) : undefined;
			},
		});
		if (wantsJson) out(JSON.stringify(result));
		else for (const line of formatRaceResult(result)) out(line);
		for (const warning of result.warnings) err(`warning: ${warning}`);
		return 0;
	} catch (error) {
		if (error instanceof RaceUnavailableError) return failStart(error.message);
		if (error instanceof RaceError) {
			if (wantsJson) out(JSON.stringify({ task: raceArgs.task, error: error.message }));
			else err(`race failed: ${error.message}`);
			return 1;
		}
		if (wantsJson)
			out(JSON.stringify({ task: raceArgs.task, error: error instanceof Error ? error.message : String(error) }));
		else err(`race failed: ${error instanceof Error ? error.message : String(error)}`);
		return 1;
	} finally {
		if (ownedRuntime) await disposeOwned?.();
	}
}
