/** First-run provider setup catalog and connection check. */
import type { Api, AssistantMessage, Model } from "@earendil-works/pi-ai";
import { defaultModelPerProvider } from "../core/model-resolver.ts";
import type { ModelRuntime } from "../core/model-runtime.ts";

export interface SetupProviderOption {
	id: string;
	envKey: string;
}

/** Short list of API-key providers shown by /setup, in display order. */
export const SETUP_PROVIDERS: readonly SetupProviderOption[] = [
	{ id: "ollama", envKey: "no key needed" },
	{ id: "anthropic", envKey: "ANTHROPIC_API_KEY" },
	{ id: "openai", envKey: "OPENAI_API_KEY" },
	{ id: "google", envKey: "GEMINI_API_KEY" },
	{ id: "openrouter", envKey: "OPENROUTER_API_KEY" },
	{ id: "xai", envKey: "XAI_API_KEY" },
	{ id: "groq", envKey: "GROQ_API_KEY" },
];

export function getSetupProviders(runtime: Pick<ModelRuntime, "getProvider">): SetupProviderOption[] {
	return SETUP_PROVIDERS.filter((provider) => Boolean(runtime.getProvider(provider.id)));
}

export function findSetupProvider(
	runtime: Pick<ModelRuntime, "getProvider">,
	providerId: string,
): SetupProviderOption | undefined {
	if (!runtime.getProvider(providerId)) return undefined;
	const known = SETUP_PROVIDERS.find((provider) => provider.id === providerId);
	if (known) return known;
	const envKey = `${providerId.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_API_KEY`;
	return { id: providerId, envKey };
}

export function getSetupModel(runtime: ModelRuntime, providerId: string): Model<Api> | undefined {
	const available = runtime.getAvailableSnapshot().filter((model) => model.provider === providerId);
	const all = runtime.getModels(providerId);
	const candidates = available.length > 0 ? available : all;
	const recommended = (() => {
		try {
			return runtime.getProvider(providerId)?.getDefaultModelId?.();
		} catch {
			return undefined;
		}
	})();
	return (
		candidates.find((model) => model.id === recommended) ??
		candidates.find((model) => model.id === defaultModelPerProvider[providerId as keyof typeof defaultModelPerProvider]) ??
		candidates[0]
	);
}

export interface SetupConnectionResult {
	ok: boolean;
	modelId: string;
	model?: Model<Api>;
}

/**
 * Run one tiny request against the provider default model. The error text is
 * intentionally discarded: callers show a fixed checklist line and never echo
 * anything that could contain the key.
 */
export async function testSetupConnection(
	runtime: ModelRuntime,
	providerId: string,
	signal?: AbortSignal,
): Promise<SetupConnectionResult> {
	const model = getSetupModel(runtime, providerId);
	const fallbackId = defaultModelPerProvider[providerId as keyof typeof defaultModelPerProvider] ?? providerId;
	if (!model) return { ok: false, modelId: fallbackId };
	let response: AssistantMessage;
	try {
		const timeout = AbortSignal.timeout?.(15_000);
		const combined = signal && timeout ? AbortSignal.any([signal, timeout]) : (signal ?? timeout);
		response = await runtime.completeSimple(
			model,
			{ messages: [{ role: "user", content: "Reply with OK.", timestamp: Date.now() }] },
			{ maxTokens: 8, ...(combined ? { signal: combined } : {}) },
		);
	} catch {
		return { ok: false, modelId: model.id };
	}
	const ok = response.stopReason !== "error" && response.stopReason !== "aborted";
	return ok ? { ok: true, modelId: model.id, model } : { ok: false, modelId: model.id };
}
