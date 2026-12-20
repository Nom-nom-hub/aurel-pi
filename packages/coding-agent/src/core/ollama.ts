/** Plain status text and offline probes for the built-in ollama provider. */
import type { ProviderDiscoveryStatus } from "@earendil-works/pi-ai";
import type { ModelRuntime } from "./model-runtime.ts";

export const OLLAMA_PROVIDER_ID = "ollama";
export const OLLAMA_NOT_RUNNING_TEXT = "ollama is not running here, start it.";
export const OLLAMA_NO_MODELS_TEXT = "no models installed, run `ollama pull <name>`.";

type OllamaStatusSource = Pick<ModelRuntime, "getProvider" | "getModels">;

export function getOllamaStatus(runtime: OllamaStatusSource): ProviderDiscoveryStatus | undefined {
	return runtime.getProvider(OLLAMA_PROVIDER_ID)?.getStatus?.();
}

export function ollamaStatusText(status: ProviderDiscoveryStatus | undefined): string | undefined {
	if (status?.state === "not-running") return OLLAMA_NOT_RUNNING_TEXT;
	if (status?.state === "no-models") return OLLAMA_NO_MODELS_TEXT;
	return undefined;
}

/** Plain status when ollama is present and lists no models; undefined when ready or absent. */
export function getOllamaMessage(runtime: OllamaStatusSource): string | undefined {
	if (!runtime.getProvider(OLLAMA_PROVIDER_ID)) return undefined;
	if (runtime.getModels(OLLAMA_PROVIDER_ID).length > 0) return undefined;
	return ollamaStatusText(getOllamaStatus(runtime));
}

/**
 * Probe the local server once for the model picker and /setup. Uses the
 * provider's own network phase with a short timeout and never throws; the
 * targeted provider list keeps other catalogs untouched.
 */
export async function refreshOllama(runtime: Pick<ModelRuntime, "getProvider" | "refresh">, signal?: AbortSignal): Promise<void> {
	if (!runtime.getProvider(OLLAMA_PROVIDER_ID) || typeof runtime.refresh !== "function") return;
	if (signal?.aborted) return;
	const timeout = AbortSignal.timeout(1500);
	const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
	try {
		await runtime.refresh({ providers: [OLLAMA_PROVIDER_ID], allowNetwork: true, signal: combined });
	} catch {
		// The provider status carries the failure; the picker stays usable.
	}
}
