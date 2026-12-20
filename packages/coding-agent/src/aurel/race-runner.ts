/**
 * Real race runner: runs the headless task pipeline in one isolated copy with a chosen model.
 */
import type { Model } from "@earendil-works/pi-ai/compat";
import { SessionManager } from "../core/session-manager.ts";
import { createAgentSession } from "../core/sdk.ts";
import type { ModelRuntime } from "../core/model-runtime.ts";
import { runHeadlessTask } from "./headless.ts";
import { formatProofBlock, readProof } from "./proof.ts";
import type { RaceModelRef, RaceModelPair, RaceRunner, RaceRunOutput } from "./race.ts";
import { RaceUnavailableError, formatRaceModel } from "./race.ts";

export interface ResolveRaceModelsOptions {
	currentModel: Model<any>;
	modelRuntime: ModelRuntime;
	agentDir: string;
	second?: string;
}

function toRef(model: Model<any>): RaceModelRef {
	return { provider: model.provider, id: model.id, name: model.name };
}

async function hasAuth(model: Model<any>, modelRuntime: ModelRuntime): Promise<boolean> {
	try {
		return Boolean(await modelRuntime.getAuth(model));
	} catch {
		return false;
	}
}

function parseModelSpec(spec: string): { provider?: string; id: string } {
	const trimmed = spec.trim();
	const slash = trimmed.indexOf("/");
	if (slash > 0) return { provider: trimmed.slice(0, slash), id: trimmed.slice(slash + 1) };
	return { id: trimmed };
}

/**
 * Resolve the current model and a different second model. If the second model is unavailable this
 * throws RaceUnavailableError before any copy or run starts.
 */
export async function resolveRaceModels(options: ResolveRaceModelsOptions): Promise<RaceModelPair> {
	const current = options.currentModel;
	const available = await options.modelRuntime.getAvailable().catch(() => []);
	const usable = available.filter((model) => formatRaceModel(toRef(model)) !== formatRaceModel(toRef(current)));
	let second: Model<any> | undefined;
	if (options.second) {
		const spec = parseModelSpec(options.second);
		second =
			usable.find((model) => (spec.provider ? model.provider === spec.provider : true) && model.id === spec.id) ??
			(await (async () => {
				const candidate = spec.provider ? options.modelRuntime.getModel(spec.provider, spec.id) : undefined;
				if (candidate && (await hasAuth(candidate, options.modelRuntime))) return candidate;
				for (const provider of new Set(options.modelRuntime.getAllModels().map((model) => model.provider))) {
					const found = options.modelRuntime.getModel(provider, spec.id);
					if (found && (await hasAuth(found, options.modelRuntime))) return found;
				}
				return undefined;
			})());
		if (!second) {
			throw new RaceUnavailableError(
				`second model "${options.second}" is not available (no configured model or credentials); no run was started`,
			);
		}
	} else {
		second = usable.find((model) => model.provider === current.provider) ?? usable[0];
		if (!second) {
			throw new RaceUnavailableError(
				"no second model is available (only the current model is configured); add another provider or model first. no run was started",
			);
		}
	}
	if (formatRaceModel(toRef(second)) === formatRaceModel(toRef(current))) {
		throw new RaceUnavailableError("second model is the same as the current model; pick a different second model. no run was started");
	}
	return { current: toRef(current), second: toRef(second) };
}

function modelFromRef(ref: RaceModelRef, modelRuntime: ModelRuntime): Model<any> | undefined {
	return modelRuntime.getModel(ref.provider, ref.id);
}

/** Create a runner that runs each contender with the existing headless scope/plan/verify pipeline. */
export function createHeadlessRaceRunner(options: {
	agentDir: string;
	modelRuntime: ModelRuntime;
	models: RaceModelPair;
	maxSteps?: number;
}): RaceRunner {
	return async (context): Promise<RaceRunOutput> => {
		const model = modelFromRef(context.model, options.modelRuntime);
		if (!model) throw new Error(`model ${formatRaceModel(context.model)} is not available`);
		const created = await createAgentSession({
			cwd: context.copyDir,
			agentDir: options.agentDir,
			model,
			modelRuntime: options.modelRuntime,
			sessionManager: SessionManager.inMemory(context.copyDir),
		});
		try {
			const result = await runHeadlessTask({
				task: context.task,
				cwd: context.copyDir,
				session: created.session,
				model,
				modelRuntime: options.modelRuntime,
				maxSteps: options.maxSteps,
				signal: context.signal,
				onLine: context.onLine,
			});
			const status = result.verdict === "VERIFIED" ? "passed" : result.checkCommands.length === 0 ? "not-run" : "failed";
			const proofRecord = readProof(context.copyDir);
			const proof =
				proofRecord?.command
					? formatProofBlock(proofRecord).replace(/\n/g, " · ")
					: `${result.verdict} · ${result.checkCommands.length > 0 ? result.checkCommands.join("; ") : "no check command ran"}`;
			let cost: number | undefined;
			try {
				const messages = created.session.state.messages as Array<{ role?: string; usage?: { cost?: { total?: number } } }>;
				const total = messages
					.filter((message) => message.role === "assistant" && message.usage?.cost?.total !== undefined)
					.reduce((sum, message) => sum + (message.usage?.cost?.total ?? 0), 0);
				if (messages.some((message) => message.role === "assistant" && message.usage?.cost?.total !== undefined)) cost = total;
			} catch {
				cost = undefined;
			}
			return {
				verdict: result.verdict,
				testStatus: status,
				proof,
				...(cost !== undefined ? { cost } : {}),
				resultText: result.lines.join("\n"),
			};
		} finally {
			created.session.dispose();
		}
	};
}

/** List available model refs, useful for the second-model picker. */
export async function listRaceModelOptions(modelRuntime: ModelRuntime, current: Model<any>): Promise<RaceModelRef[]> {
	const available = await modelRuntime.getAvailable().catch(() => []);
	return available
		.map(toRef)
		.filter((ref) => formatRaceModel(ref) !== formatRaceModel(toRef(current)));
}
