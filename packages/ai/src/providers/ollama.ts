import { openAICompletionsApi } from "../api/openai-completions.lazy.ts";
import type { ApiKeyAuth } from "../auth/types.ts";
import type { Provider, ProviderDiscoveryStatus } from "../models.ts";
import type { Model, OpenAICompletionsCompat } from "../types.ts";
import { isModelType } from "../utils/model-operations.ts";

export const OLLAMA_PROVIDER_ID = "ollama";
export const OLLAMA_DEFAULT_HOST = "http://localhost:11434";
/** Ollama ignores the bearer token, but the OpenAI-compatible client still sends one. */
export const OLLAMA_DUMMY_API_KEY = "ollama";
/** Short timeout so a silent port never holds up the UI. */
export const OLLAMA_PROBE_TIMEOUT_MS = 1000;

const OLLAMA_CONTEXT_WINDOW = 32768;
const OLLAMA_MAX_TOKENS = 8192;
const OLLAMA_COMPAT: OpenAICompletionsCompat = {
	// Ollama accepts system messages and ignores reasoning_effort. Tools still go through
	// OpenAI function calling, so the agent loop and /verify work with every discovered model.
	supportsDeveloperRole: false,
	supportsReasoningEffort: false,
};

export type OllamaDiscoveryState = "ready" | "no-models" | "not-running";

export interface OllamaDiscoveryResult {
	state: OllamaDiscoveryState;
	host: string;
	tags: string[];
}

export interface OllamaProviderOptions {
	env?: Record<string, string | undefined>;
	timeoutMs?: number;
	fetch?: typeof fetch;
}

export interface OllamaDiscoverOptions {
	host?: string;
	signal?: AbortSignal;
	timeoutMs?: number;
	fetch?: typeof fetch;
}

/** Normalize OLLAMA_HOST, accepting `host:port`, `http://host:port`, and trailing slashes. */
export function normalizeOllamaHost(raw?: string): string {
	const trimmed = (raw ?? "").trim();
	if (!trimmed) return OLLAMA_DEFAULT_HOST;
	const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
	try {
		const url = new URL(withScheme);
		const path = url.pathname.replace(/\/+$/u, "");
		return `${url.origin}${path}`;
	} catch {
		return OLLAMA_DEFAULT_HOST;
	}
}

/** The OpenAI-compatible base URL for an Ollama host. */
export function ollamaApiBase(host?: string): string {
	return `${normalizeOllamaHost(host)}/v1`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Read installed model tags from `GET /api/tags` (`models[].name`) or the
 * OpenAI-compatible `GET /v1/models` (`data[].id`). Keeps Ollama's tag spelling
 * (for example `qwen2.5-coder:7b`), ignores blanks, and removes duplicates.
 */
export function parseOllamaTags(payload: unknown): string[] {
	if (!isRecord(payload)) return [];
	const list = Array.isArray(payload.models)
		? payload.models
		: Array.isArray(payload.data)
			? payload.data
			: [];
	const tags: string[] = [];
	for (const entry of list) {
		if (!isRecord(entry)) continue;
		const raw =
			typeof entry.name === "string"
				? entry.name
				: typeof entry.model === "string"
					? entry.model
					: typeof entry.id === "string"
						? entry.id
						: undefined;
		const tag = raw?.trim();
		if (tag && !tags.includes(tag)) tags.push(tag);
	}
	return tags;
}

async function readTags(
	url: string,
	fetchImpl: typeof fetch,
	signal: AbortSignal,
): Promise<{ ok: boolean; tags: string[] }> {
	try {
		const response = await fetchImpl(url, { signal, headers: { accept: "application/json" } });
		if (!response.ok) return { ok: false, tags: [] };
		return { ok: true, tags: parseOllamaTags(await response.json()) };
	} catch {
		return { ok: false, tags: [] };
	}
}

/** Probe a local Ollama server. Never throws; failures become `not-running`. */
export async function discoverOllama(options: OllamaDiscoverOptions = {}): Promise<OllamaDiscoveryResult> {
	const host = normalizeOllamaHost(options.host);
	const fetchImpl = options.fetch ?? fetch;
	const timeout = AbortSignal.timeout(options.timeoutMs ?? OLLAMA_PROBE_TIMEOUT_MS);
	const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
	const tagsResponse = await readTags(`${host}/api/tags`, fetchImpl, signal);
	if (tagsResponse.ok) {
		return tagsResponse.tags.length > 0
			? { state: "ready", host, tags: tagsResponse.tags }
			: { state: "no-models", host, tags: [] };
	}
	if (timeout.aborted || signal.aborted) return { state: "not-running", host, tags: [] };
	const modelsResponse = await readTags(`${host}/v1/models`, fetchImpl, signal);
	if (modelsResponse.ok) {
		return modelsResponse.tags.length > 0
			? { state: "ready", host, tags: modelsResponse.tags }
			: { state: "no-models", host, tags: [] };
	}
	return { state: "not-running", host, tags: [] };
}

function toOllamaModel(host: string, tag: string): Model<"openai-completions"> {
	return {
		id: tag,
		name: tag,
		api: "openai-completions",
		provider: OLLAMA_PROVIDER_ID,
		baseUrl: `${host}/v1`,
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: OLLAMA_CONTEXT_WINDOW,
		maxTokens: OLLAMA_MAX_TOKENS,
		compat: OLLAMA_COMPAT,
	};
}

function statusFromResult(result: OllamaDiscoveryResult): ProviderDiscoveryStatus {
	return {
		state: result.state,
		host: result.host,
		...(result.state === "ready" ? { modelCount: result.tags.length } : {}),
	};
}

/**
 * Built-in Ollama provider. It needs no API key: requests use a dummy bearer
 * token and the OpenAI-compatible `/v1` endpoint. Every catalog refresh probes
 * the local server once, respects `OLLAMA_HOST`, and replaces the model list.
 */
export function ollamaProvider(options: OllamaProviderOptions = {}): Provider<"openai-completions"> {
	const streams = openAICompletionsApi();
	const env = options.env ?? process.env;
	const timeoutMs = options.timeoutMs ?? OLLAMA_PROBE_TIMEOUT_MS;
	let models: Model<"openai-completions">[] = [];
	let status: ProviderDiscoveryStatus | undefined;

	const readHost = () => normalizeOllamaHost(env.OLLAMA_HOST);
	const applyResult = (result: OllamaDiscoveryResult): void => {
		models = result.tags.map((tag) => toOllamaModel(result.host, tag));
		status = statusFromResult(result);
	};
	const probe = (signal: AbortSignal): Promise<OllamaDiscoveryResult> =>
		discoverOllama({ host: readHost(), signal, timeoutMs, fetch: options.fetch });

	const apiKey: ApiKeyAuth = {
		name: "ollama",
		login: async (interaction) => {
			interaction.signal.throwIfAborted();
			return { type: "api_key", key: OLLAMA_DUMMY_API_KEY };
		},
		// Configured only while the latest probe (or restored catalog) has models. No network here:
		// the provider's own refresh owns probing, so offline auth checks stay offline.
		check: async ({ signal }) => {
			if (signal.aborted) return undefined;
			if (status?.state !== "ready" || status.host !== readHost()) return undefined;
			return { type: "api_key", source: "ollama" };
		},
		resolve: async ({ credential, signal }) => {
			signal.throwIfAborted();
			return { auth: { apiKey: credential?.key || OLLAMA_DUMMY_API_KEY }, source: "ollama" };
		},
	};

	return {
		id: OLLAMA_PROVIDER_ID,
		name: "Ollama",
		baseUrl: `${OLLAMA_DEFAULT_HOST}/v1`,
		auth: { apiKey },
		getModels: () => models,
		getAllModels: () => models,
		getDefaultModelId: () => models[0]?.id,
		getStatus: () => status,
		refreshModels: async (context) => {
			if (context.signal.aborted) return;
			if (!context.allowNetwork) {
				// Restore a cached catalog without touching the network; a later refresh probes fresh.
				const host = readHost();
				const stored = context.stored?.models.filter(
					(model): model is Model<"openai-completions"> =>
						model.provider === OLLAMA_PROVIDER_ID && isModelType(model, "chat") && model.api === "openai-completions",
				);
				if (stored && stored.length > 0) {
					await context.publish({
						update: () => {
							models = stored;
							status = { state: "ready", host, modelCount: stored.length };
						},
					});
				}
				return;
			}
			const result = await probe(context.signal);
			if (context.signal.aborted) return;
			const refreshed = result.tags.map((tag) => toOllamaModel(result.host, tag));
			await context.publish({
				persist: { models: refreshed, checkedAt: Date.now() },
				update: () => {
					applyResult(result);
				},
			});
		},
		chatApis: ["openai-completions"],
		stream: (model, context, streamOptions) => streams.stream(model, context, streamOptions),
		streamSimple: (model, context, streamOptions) => streams.streamSimple(model, context, streamOptions),
	};
}
