import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Container } from "@earendil-works/pi-tui";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { getSetupProviders } from "../src/aurel/setup.ts";
import { VerificationWorkflow } from "../src/aurel/workflow.ts";
import { ModelRuntime } from "../src/core/model-runtime.ts";
import { getOllamaMessage, OLLAMA_NO_MODELS_TEXT, OLLAMA_NOT_RUNNING_TEXT } from "../src/core/ollama.ts";
import { AurelSetupCard } from "../src/modes/interactive/aurel/index.ts";
import { ModelSelectorComponent } from "../src/modes/interactive/components/model-selector.ts";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";
import { initTheme, theme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "aurel-ollama-"));
	tempDirs.push(dir);
	return dir;
}

async function startOllama(tags: string[]): Promise<{ host: string; port: number; close: () => Promise<void> }> {
	const server: Server = createServer((request, response) => {
		if (request.url === "/api/tags") {
			response.writeHead(200, { "content-type": "application/json" });
			response.end(JSON.stringify({ models: tags.map((name) => ({ name, model: name })) }));
			return;
		}
		response.writeHead(404, { "content-type": "application/json" });
		response.end(JSON.stringify({ error: "not found" }));
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("server has no port");
	return {
		host: `127.0.0.1:${address.port}`,
		port: address.port,
		close: () => new Promise<void>((resolve) => server.close(() => resolve())),
	};
}

async function unusedPort(): Promise<number> {
	const probe = await startOllama([]);
	await probe.close();
	return probe.port;
}

async function createRuntime(options: { host?: string; modelsPath?: string | null } = {}) {
	if (options.host !== undefined) vi.stubEnv("OLLAMA_HOST", options.host);
	else vi.stubEnv("OLLAMA_HOST", "");
	const runtime = await ModelRuntime.create({
		authPath: join(makeTempDir(), "auth.json"),
		modelsPath: options.modelsPath ?? null,
		allowModelNetwork: false,
	});
	await runtime.refresh({ providers: ["ollama"], allowNetwork: true });
	return runtime;
}

beforeAll(() => {
	initTheme("ember");
});

afterEach(() => {
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("ollama provider", () => {
	it("is listed in /setup and shows no key needed", () => {
		const runtime = { getProvider: (id: string) => (id === "ollama" ? { id: "ollama" } : undefined) };
		const providers = getSetupProviders(runtime as any);
		expect(providers).toEqual([{ id: "ollama", envKey: "no key needed" }]);
		const card = new AurelSetupCard({ mode: "providers", providers });
		const text = stripAnsi(card.render(116).join("\n"));
		expect(text).toContain("ollama");
		expect(text).toContain("no key needed");
		expect(text).not.toContain("OLLAMA_API_KEY");
	});

	it("lists models from a running server without an API key and applies defaults", async () => {
		const server = await startOllama(["qwen2.5-coder:7b", "llama3.2:3b"]);
		const runtime = await createRuntime({ host: server.host });
		try {
			const provider = runtime.getProvider("ollama");
			expect(provider?.name).toBe("Ollama");
			expect(runtime.getProviderAuthStatus("ollama").configured).toBe(true);
			const models = runtime.getModels("ollama");
			expect(models.map((model) => model.id)).toEqual(["qwen2.5-coder:7b", "llama3.2:3b"]);
			expect(runtime.getAvailableSnapshot().map((model) => model.id)).toEqual(["qwen2.5-coder:7b", "llama3.2:3b"]);
			for (const model of models) {
				expect(model.baseUrl).toBe(`http://${server.host}/v1`);
				expect(model.api).toBe("openai-completions");
				expect(model.contextWindow).toBe(32768);
				expect(model.maxTokens).toBe(8192);
				expect(model.input).toEqual(["text"]);
				const compat = model.compat as
					| { supportsDeveloperRole?: boolean; supportsReasoningEffort?: boolean }
					| undefined;
				expect(compat?.supportsDeveloperRole).toBe(false);
				expect(compat?.supportsReasoningEffort).toBe(false);
			}
			const auth = await runtime.getAuth("ollama");
			expect(auth?.auth.apiKey).toBe("ollama");
			// Login needs no key prompt: the provider hands back the dummy key at once.
			const credential = await provider?.auth.apiKey?.login?.({
				signal: new AbortController().signal,
				prompt: async () => {
					throw new Error("login must not ask for a key");
				},
				notify: () => {},
			} as any);
			expect(credential).toEqual({ type: "api_key", key: "ollama" });
			expect(getOllamaMessage(runtime)).toBeUndefined();
		} finally {
			await runtime.dispose();
			await server.close();
		}
	});

	it("shows a plain offline status when ollama is not running", async () => {
		const port = await unusedPort();
		const started = Date.now();
		const runtime = await createRuntime({ host: `127.0.0.1:${port}` });
		try {
			expect(Date.now() - started).toBeLessThan(2500);
			expect(runtime.getProvider("ollama")).toBeDefined();
			expect(runtime.getModels("ollama")).toEqual([]);
			expect(runtime.getProviderAuthStatus("ollama").configured).toBe(false);
			expect(getOllamaMessage(runtime)).toBe(OLLAMA_NOT_RUNNING_TEXT);
			expect(getOllamaMessage(runtime)).toBe("ollama is not running here, start it.");
		} finally {
			await runtime.dispose();
		}
	});

	it("shows a plain status when no models are installed", async () => {
		const server = await startOllama([]);
		const runtime = await createRuntime({ host: server.host });
		try {
			expect(runtime.getModels("ollama")).toEqual([]);
			expect(getOllamaMessage(runtime)).toBe(OLLAMA_NO_MODELS_TEXT);
			expect(getOllamaMessage(runtime)).toBe("no models installed, run `ollama pull <name>`.");
		} finally {
			await runtime.dispose();
			await server.close();
		}
	});

	it("honours OLLAMA_HOST and defaults to http://localhost:11434", async () => {
		const server = await startOllama(["gemma3:4b"]);
		const runtime = await createRuntime({ host: `http://${server.host}/` });
		try {
			const model = runtime.getModel("ollama", "gemma3:4b");
			expect(model?.baseUrl).toBe(`http://${server.host}/v1`);
		} finally {
			await runtime.dispose();
			await server.close();
		}
		const defaultRuntime = await ModelRuntime.create({
			authPath: join(makeTempDir(), "auth.json"),
			modelsPath: null,
			allowModelNetwork: false,
		});
		try {
			expect(defaultRuntime.getProvider("ollama")?.baseUrl).toBe("http://localhost:11434/v1");
		} finally {
			await defaultRuntime.dispose();
		}
	});

	it("merges discovered models with an ollama entry in models.json without duplicates", async () => {
		const server = await startOllama(["qwen2.5-coder:7b", "llama3.2:3b"]);
		const dir = makeTempDir();
		const modelsPath = join(dir, "models.json");
		writeFileSync(
			modelsPath,
			JSON.stringify({
				providers: {
					ollama: {
						baseUrl: "http://127.0.0.1:9/v1",
						api: "openai-completions",
						apiKey: "ollama",
						models: [{ id: "qwen2.5-coder:7b", name: "Qwen Coder" }, { id: "custom-local:latest" }],
					},
					"local-ollama": {
						baseUrl: "http://127.0.0.1:11434/v1",
						api: "openai-completions",
						apiKey: "ollama",
						models: [{ id: "other:latest" }],
					},
				},
			}),
		);
		const runtime = await createRuntime({ host: server.host, modelsPath });
		try {
			const models = runtime.getModels("ollama");
			expect(models.map((model) => model.id)).toEqual(["qwen2.5-coder:7b", "llama3.2:3b", "custom-local:latest"]);
			expect(models.filter((model) => model.id === "qwen2.5-coder:7b")).toHaveLength(1);
			expect(models.find((model) => model.id === "qwen2.5-coder:7b")?.name).toBe("Qwen Coder");
			expect(models.every((model) => model.baseUrl === "http://127.0.0.1:9/v1")).toBe(true);
			expect(runtime.getModels("local-ollama").map((model) => model.id)).toEqual(["other:latest"]);
			expect(runtime.getError()).toBeUndefined();
		} finally {
			await runtime.dispose();
			await server.close();
		}
	});

	it("renders the offline status line in the model picker with the theme muted color", async () => {
		const port = await unusedPort();
		const runtime = await createRuntime({ host: `127.0.0.1:${port}` });
		try {
			const tui = { requestRender: () => {} } as any;
			const selector = new ModelSelectorComponent(
				tui,
				undefined,
				runtime,
				[],
				() => {},
				() => {},
			);
			const raw = selector.render(100).join("\n");
			const text = stripAnsi(raw);
			expect(text).toContain("ollama is not running here, start it.");
			expect(raw).toContain(theme.fg("muted", `  ${OLLAMA_NOT_RUNNING_TEXT}`));
			selector.dispose();
		} finally {
			await runtime.dispose();
		}
	});
});

describe("ollama in /setup", () => {
	function fakeOllamaRuntime(state: "ready" | "not-running" | "no-models", configured = state === "ready") {
		const models =
			state === "ready"
				? ["qwen2.5-coder:7b", "llama3.2:3b"].map((tag) => ({
						id: tag,
						name: tag,
						provider: "ollama",
						api: "openai-completions",
						baseUrl: "http://localhost:11434/v1",
						reasoning: false,
						input: ["text"],
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
						contextWindow: 32768,
						maxTokens: 8192,
					}))
				: [];
		const provider = {
			id: "ollama",
			name: "Ollama",
			getStatus: () => ({
				state,
				host: "http://localhost:11434",
				...(state === "ready" ? { modelCount: models.length } : {}),
			}),
			getDefaultModelId: () => models[0]?.id,
		};
		return {
			refresh: vi.fn(async () => {}),
			getProvider: (id: string) => (id === "ollama" ? provider : undefined),
			getProviders: () => [provider],
			getModels: (id: string) => (id === "ollama" ? models : []),
			getAvailableSnapshot: () => (state === "ready" ? models : []),
			getProviderAuthStatus: () => ({ configured }),
		};
	}

	function setupMode(runtime: any) {
		const chatContainer = new Container();
		const session: any = {
			modelRuntime: runtime,
			state: { model: undefined },
			setModel: vi.fn(async (model: any) => {
				session.state.model = model;
			}),
		};
		const context: any = {
			setupFlow: undefined,
			session,
			sessionManager: { getCwd: () => makeTempDir(), getSessionName: () => "aurel/session", getEntries: () => [] },
			settingsManager: {},
			workflow: new VerificationWorkflow(),
			chatContainer,
			ui: { requestRender: vi.fn() },
			footer: { invalidate: vi.fn() },
			editor: { setText: vi.fn() },
			defaultEditor: { onSubmit: async (_text: string) => {} },
			showWarning: vi.fn(),
			showError: vi.fn(),
			updateAvailableProviderCount: vi.fn(),
			updateEditorBorderColor: vi.fn(),
			showAurelPanel: vi.fn(),
		};
		for (const name of [
			"setupEditorSubmitHandler",
			"handleSetupCommand",
			"handleSetupInput",
			"setupOllamaModels",
			"refreshOllamaCatalog",
			"getConfiguredSetupInfo",
			"addSetupNotice",
			"addSetupCard",
		]) {
			context[name] = (InteractiveMode.prototype as any)[name].bind(context);
		}
		context.setupEditorSubmitHandler();
		return context;
	}

	it("probes the server, lists installed models, and selects the picked one", async () => {
		const runtime = fakeOllamaRuntime("ready", false);
		const context = setupMode(runtime);
		await context.defaultEditor.onSubmit("/setup");
		const lines = context.chatContainer.children.flatMap((child: any) => child.render(108)).map(stripAnsi);
		const ollamaRow = lines.find((line: string) => line.includes("no key needed"));
		expect(ollamaRow).toContain("ollama");
		await context.defaultEditor.onSubmit("1");
		expect(runtime.refresh).toHaveBeenCalledWith(
			expect.objectContaining({ providers: ["ollama"], allowNetwork: true }),
		);
		expect(context.showAurelPanel).toHaveBeenCalledTimes(1);
		const panel = context.showAurelPanel.mock.calls[0][0];
		expect(panel.title).toBe("ollama models");
		expect(panel.items.map((item: any) => item.name)).toEqual(["qwen2.5-coder:7b", "llama3.2:3b"]);
		panel.onSelect(panel.items[1]);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(context.session.setModel).toHaveBeenCalledWith(
			expect.objectContaining({ provider: "ollama", id: "llama3.2:3b" }),
			{ persist: true },
		);
		const notices = context.chatContainer.children.flatMap((child: any) => child.render(108)).map(stripAnsi);
		expect(notices.join("\n")).toContain("connected. llama3.2:3b is ready.");
	});

	it("shows a plain status instead of crashing when ollama is down", async () => {
		const runtime = fakeOllamaRuntime("not-running");
		const context = setupMode(runtime);
		await context.defaultEditor.onSubmit("/setup");
		await context.defaultEditor.onSubmit("1");
		expect(context.showAurelPanel).not.toHaveBeenCalled();
		const lines = context.chatContainer.children.flatMap((child: any) => child.render(108)).map(stripAnsi);
		expect(lines.join("\n")).toContain("ollama is not running here, start it.");
	});
});
