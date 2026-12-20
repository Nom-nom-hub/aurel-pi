import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Container } from "@earendil-works/pi-tui";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { parseAurelMdCommands, readAurelMdCommands, VerificationWorkflow } from "../src/aurel/workflow.ts";
import { SETUP_PROVIDERS, testSetupConnection } from "../src/aurel/setup.ts";
import { runInitCommand, STARTER_AUREL_MD } from "../src/cli/init-command.ts";
import { formatDoctorReport } from "../src/cli/doctor-command.ts";
import { ENV_AGENT_DIR } from "../src/config.ts";
import { getSetupKeysPath, readSetupKeys, saveSetupKey, SetupKeyCredentialStore } from "../src/core/setup-keys.ts";
import { ModelRuntime } from "../src/core/model-runtime.ts";
import { AurelPromptCard, AurelPromptEditor, AurelScopeCard, AurelSetupCard } from "../src/modes/interactive/aurel/index.ts";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

const tempDirs: string[] = [];
function makeTempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "aurel-setup-"));
	tempDirs.push(dir);
	return dir;
}
const originalAgentDir = process.env[ENV_AGENT_DIR];
let tempAgentDir = "";
const originalExitCode = process.exitCode;

beforeAll(() => {
	initTheme("ember");
});

afterEach(() => {
	vi.restoreAllMocks();
	process.exitCode = originalExitCode;
	if (originalAgentDir === undefined) delete process.env[ENV_AGENT_DIR];
	else process.env[ENV_AGENT_DIR] = originalAgentDir;
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function stripAnsi(text: string): string {
	return text
		.replace(/\x1b\[[0-9;]*m/g, "")
		.replace(/\x1b_pi:c\x07/g, "")
		.replace(/\s+$/g, "");
}

function allFiles(dir: string): string[] {
	if (!existsSync(dir)) return [];
	const out: string[] = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) out.push(...allFiles(path));
		else out.push(path);
	}
	return out;
}

function assistant(stopReason: "stop" | "error"): any {
	return {
		role: "assistant",
		content: stopReason === "error" ? [] : [{ type: "text", text: "OK" }],
		api: "anthropic-messages",
		provider: "anthropic",
		model: "claude-opus-5-5",
		usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		stopReason,
		...(stopReason === "error" ? { errorMessage: "invalid key sk-secret-01" } : {}),
		timestamp: Date.now(),
	};
}

function modelFor(provider: string, id: string): any {
	return {
		id,
		name: id,
		api: "anthropic-messages",
		provider,
		baseUrl: "http://localhost:0",
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 128000,
		maxTokens: 1024,
	};
}

function createFakeRuntime(options: { configured?: boolean; connect?: () => Promise<any>; cwd?: string } = {}) {
	let configured = options.configured ?? false;
	const models: Record<string, any> = {
		ollama: modelFor("ollama", "qwen2.5-coder:7b"),
		anthropic: modelFor("anthropic", "claude-opus-5-5"),
		openai: modelFor("openai", "gpt-6.2-sol"),
		google: modelFor("google", "gemini-4-argon"),
		openrouter: modelFor("openrouter", "moonshotai/kimi-k2.7-code"),
		xai: modelFor("xai", "grok-4.7"),
		groq: modelFor("groq", "openai/gpt-oss-120b"),
	};
	const completeSimple = vi.fn(options.connect ?? (async () => assistant("stop")));
	const setRuntimeApiKey = vi.fn(async (_providerId: string, _key: string) => {
		configured = true;
	});
	const runtime = {
		get configured() {
			return configured;
		},
		getProviders: () => SETUP_PROVIDERS.map((provider) => ({ id: provider.id })),
		getProvider: (id: string) =>
			models[id]
				? {
						id,
						name: id,
						getDefaultModelId: () => models[id].id,
						getModels: () => [models[id]],
					}
				: undefined,
		getProviderAuthStatus: (id: string) => ({ configured: configured && id === "anthropic" }),
		getModels: (id: string) => (models[id] ? [models[id]] : []),
		getAvailableSnapshot: () => (configured ? [models.anthropic] : []),
		setRuntimeApiKey,
		completeSimple,
	};
	return { runtime, completeSimple, setRuntimeApiKey };
}

function createModeContext(options: {
	runtime: any;
	cwd?: string;
	editorResponses?: string[];
	sessionModel?: any;
} = { runtime: undefined }) {
	const cwd = options.cwd ?? makeTempDir();
	const chatContainer = new Container();
	const errors: string[] = [];
	const warnings: string[] = [];
	const editorState = { text: "", history: [] as string[] };
	const session: any = {
		modelRuntime: options.runtime,
		state: { model: options.sessionModel },
		isStreaming: false,
		isCompacting: false,
		getContextUsage: () => null,
		setModel: vi.fn(async (model: any) => {
			session.state.model = model;
		}),
	};
	const sessionManager: any = {
		getCwd: () => cwd,
		getSessionName: () => "aurel/session",
		getEntries: () => [],
		appendCustomEntry: vi.fn(() => "entry-id"),
	};
	const context: any = {
		setupFlow: undefined,
		session,
		sessionManager,
		settingsManager: {},
		workflow: new VerificationWorkflow(),
		chatContainer,
		ui: { requestRender: vi.fn(), terminal: { setProgress: vi.fn() } },
		footer: { invalidate: vi.fn() },
		programStatus: { handleEvent: vi.fn() },
		programResume: undefined,
		isInitialized: true,
		extensionDialogs: [],
		pendingTools: new Map(),
		aurelBusySince: undefined,
		verificationInFlight: false,
		staleOfferShown: false,
		lastAutoVerifyEntryId: undefined,
		version: "0.1.0",
		editor: {
			setText: vi.fn((text: string) => {
				editorState.text = text;
			}),
			getText: () => editorState.text,
			addToHistory: vi.fn((text: string) => {
				editorState.history.push(text);
			}),
		},
		defaultEditor: { onSubmit: async (_text: string) => {} },
		showWarning: (message: string) => warnings.push(message),
		showError: (message: string) => errors.push(message),
		showExtensionEditor: async () => options.editorResponses?.shift(),
	};
	const methods = [
		"setupEditorSubmitHandler",
		"handleSetupCommand",
		"handleSetupInput",
		"addSetupNotice",
		"addSetupCard",
		"getConfiguredSetupInfo",
		"getAurelPromptData",
		"getAurelState",
		"getOriginalUserRequest",
		"addWorkflowNotice",
		"addWorkflowCard",
		"appendWorkflowEntry",
		"handleScopeCommand",
	];
	for (const name of methods) {
		context[name] = (InteractiveMode.prototype as unknown as Record<string, (...args: any[]) => any>)[name]!.bind(context);
	}
	context.setupEditorSubmitHandler();
	const submit = async (text: string) => {
		editorState.text = "";
		await context.defaultEditor.onSubmit(text);
	};
	const chatLines = () => chatContainer.children.flatMap((child: any) => child.render(108)).map(stripAnsi);
	const promptEditor = () => {
		const fakeEditor = {
			focused: true,
			getText: () => editorState.text,
			render: () => {
				throw new Error("raw editor render must not run for a masked prompt");
			},
			invalidate: () => {},
			isShowingAutocomplete: () => false,
			getAutocompleteSnapshot: () => null,
		};
		return new AurelPromptEditor(fakeEditor as any, () => context.getAurelPromptData());
	};
	const promptLines = () => promptEditor().render(108).map(stripAnsi);
	const promptBottom = () => promptLines().at(-1) ?? "";
	return { context, submit, chatLines, promptLines, promptBottom, errors, warnings, editorState, chatContainer, cwd, promptEditor };
}

function collectLeakSurface(context: ReturnType<typeof createModeContext>): string {
	const parts = [
		...context.chatLines(),
		...context.promptLines(),
		JSON.stringify(context.editorState.history),
		JSON.stringify(context.context.sessionManager.getEntries?.() ?? []),
		...context.errors,
		...context.warnings,
		JSON.stringify(context.context.session.state ?? {}),
	];
	return parts.join("\n");
}

function assertNoKeyAnywhere(key: string, surfaces: string[], files: string[], allowedPath: string): void {
	for (const surface of surfaces) expect(surface).not.toContain(key);
	for (const file of files) {
		if (file === allowedPath) continue;
		expect(readFileSync(file, "utf8"), file).not.toContain(key);
	}
}

describe("setup keys store", () => {
	it("writes ~/.aurel/keys.json with mode 600 and preserves other providers", () => {
		const dir = makeTempDir();
		process.env[ENV_AGENT_DIR] = dir;
		expect(getSetupKeysPath()).toBe(join(dir, "keys.json"));
		saveSetupKey("anthropic", "sk-ant-first");
		saveSetupKey("openai", "sk-openai-second");
		const path = join(dir, "keys.json");
		expect(statSync(path).mode & 0o777).toBe(0o600);
		expect(readSetupKeys(path)).toEqual({ anthropic: "sk-ant-first", openai: "sk-openai-second" });
	});

	it("resolves saved keys through the model runtime and never exposes them in doctor output", async () => {
		const dir = makeTempDir();
		const keysPath = join(dir, "keys.json");
		const secret = "sk-ant-runtime-secret-9371";
		saveSetupKey("anthropic", secret, keysPath);
		const runtime = await ModelRuntime.create({
			authPath: join(dir, "auth.json"),
			modelsPath: null,
			allowModelNetwork: false,
		});
		try {
			expect(runtime.getProviderAuthStatus("anthropic").configured).toBe(true);
			const auth = await runtime.getAuth("anthropic");
			expect(auth?.auth.apiKey).toBe(secret);
		} finally {
			await runtime.dispose();
		}
		const report = formatDoctorReport({
			configDir: dir,
			nodeVersion: "v22.0.0",
			providers: ["anthropic"],
			projectTrusted: true,
		});
		expect(report).toContain("providers: anthropic");
		expect(report).not.toContain(secret);
	});

	it("wraps a credential store with keys.json reads and deletes", async () => {
		const dir = makeTempDir();
		const keysPath = join(dir, "keys.json");
		saveSetupKey("anthropic", "sk-overlay", keysPath);
		const delegate = {
			read: vi.fn(async () => undefined),
			list: vi.fn(async () => []),
			modify: vi.fn(async () => undefined),
			delete: vi.fn(async () => {}),
		};
		const store = new SetupKeyCredentialStore(delegate, keysPath);
		expect(await store.read("anthropic")).toEqual({ type: "api_key", key: "sk-overlay" });
		expect(await store.list()).toEqual([{ providerId: "anthropic", type: "api_key" }]);
		await store.delete("anthropic");
		expect(delegate.delete).toHaveBeenCalledWith("anthropic", undefined);
		expect(readSetupKeys(keysPath)).toEqual({});
	});

	it("returns an error result without leaking the provider error text", async () => {
		const { runtime } = createFakeRuntime({ configured: true, connect: async () => assistant("error") });
		const result = await testSetupConnection(runtime as any, "anthropic");
		expect(result.ok).toBe(false);
		expect(JSON.stringify(result)).not.toContain("sk-secret-01");
	});
});

describe("setup card and prompt states", () => {
	it("shows providers one per line with their expected key and saves with mode 600", async () => {
		tempAgentDir = makeTempDir();
		process.env[ENV_AGENT_DIR] = tempAgentDir;
		const { runtime, setRuntimeApiKey, completeSimple } = createFakeRuntime();
		const mode = createModeContext({ runtime });
		const logs: string[] = [];
		vi.spyOn(console, "log").mockImplementation((...args) => logs.push(args.map(String).join(" ")));
		vi.spyOn(console, "error").mockImplementation((...args) => logs.push(args.map(String).join(" ")));
		vi.spyOn(console, "warn").mockImplementation((...args) => logs.push(args.map(String).join(" ")));

		// First run: status strip and placeholder point at /setup.
		expect(mode.promptBottom()).toContain(" setup needed ");
		expect(mode.promptLines().join("\n")).toContain("run /setup to connect a model");

		await mode.submit("/setup");
		const setupCardLines = mode.chatLines();
		for (const provider of SETUP_PROVIDERS) {
			expect(setupCardLines).toContain(`▌  ${String(SETUP_PROVIDERS.indexOf(provider) + 1).padStart(2)}  ${provider.id.padEnd(14)}  ${provider.envKey}`);
		}
		expect(mode.promptLines().join("\n")).toContain("pick a provider by number");

		// Pick anthropic by number, then type a key. Only dots appear.
		await mode.submit(String(SETUP_PROVIDERS.findIndex((provider) => provider.id === "anthropic") + 1));
		expect(mode.promptLines().join("\n")).toContain("enter anthropic key (ANTHROPIC_API_KEY)");
		const secret = "sk-ant-very-secret-4242";
		mode.editorState.text = secret;
		const masked = mode.promptLines().join("\n");
		expect(masked).toContain("•".repeat(secret.length));
		expect(masked).not.toContain(secret);
		expect(masked).not.toContain("sk-ant");

		await mode.context.defaultEditor.onSubmit(secret);
		expect(setRuntimeApiKey).toHaveBeenCalledWith("anthropic", secret);
		expect(completeSimple).toHaveBeenCalledTimes(1);
		const keysPath = join(tempAgentDir, "keys.json");
		expect(readSetupKeys(keysPath)).toEqual({ anthropic: secret });
		expect(statSync(keysPath).mode & 0o777).toBe(0o600);
		expect(mode.chatLines()).toContain("▌ connected. claude-opus-5-5 is ready.");
		expect(mode.promptBottom()).toContain(" idle ");
		expect(mode.promptBottom()).not.toContain("setup needed");
		expect(mode.promptLines().join("\n")).not.toContain("enter anthropic key");
		expect(mode.context.session.setModel).toHaveBeenCalledWith(
			expect.objectContaining({ provider: "anthropic", id: "claude-opus-5-5" }),
			{ persist: true },
		);

		// Leak check: every rendered output path and every file except keys.json.
		const surface = [collectLeakSurface(mode), ...logs].join("\n");
		const files = allFiles(tempAgentDir);
		expect(files).toContain(keysPath);
		assertNoKeyAnywhere(secret, [surface], files, keysPath);
	});

	it("shows one plain failure line and keeps the key saved", async () => {
		tempAgentDir = makeTempDir();
		process.env[ENV_AGENT_DIR] = tempAgentDir;
		const secret = "sk-ant-bad-secret-8877";
		const { runtime } = createFakeRuntime({ connect: async () => assistant("error") });
		const mode = createModeContext({ runtime });
		const logs: string[] = [];
		vi.spyOn(console, "log").mockImplementation((...args) => logs.push(args.map(String).join(" ")));
		vi.spyOn(console, "error").mockImplementation((...args) => logs.push(args.map(String).join(" ")));

		await mode.submit("/setup");
		await mode.submit(String(SETUP_PROVIDERS.findIndex((provider) => provider.id === "anthropic") + 1));
		mode.editorState.text = secret;
		await mode.context.defaultEditor.onSubmit(secret);
		expect(mode.chatLines()).toContain(
			"▌ could not connect. check: wrong key, no network, or the model is not allowed on this key.",
		);
		const keysPath = join(tempAgentDir, "keys.json");
		expect(readSetupKeys(keysPath)).toEqual({ anthropic: secret });
		expect(statSync(keysPath).mode & 0o777).toBe(0o600);
		const surface = [collectLeakSurface(mode), ...logs].join("\n");
		assertNoKeyAnywhere(secret, [surface], allFiles(tempAgentDir), keysPath);
	});

	it("shows provider and model with change key and add another when configured", async () => {
		tempAgentDir = makeTempDir();
		process.env[ENV_AGENT_DIR] = tempAgentDir;
		const runtime = createFakeRuntime({ configured: true }).runtime;
		const sessionModel = modelFor("anthropic", "claude-opus-5-5");
		const mode = createModeContext({ runtime, sessionModel });
		expect(mode.promptBottom()).toContain(" idle ");
		await mode.submit("/setup");
		const lines = mode.chatLines();
		expect(lines.some((line) => line.includes("setup") && line.includes("anthropic"))).toBe(true);
		expect(lines.some((line) => line.includes("model") && line.includes("claude-opus-5-5"))).toBe(true);
		expect(lines.some((line) => line.includes("change key"))).toBe(true);
		expect(lines.some((line) => line.includes("add another"))).toBe(true);
		expect(mode.promptLines().join("\n")).toContain("type 1 to change key or 2 to add another");

		await mode.submit("change key");
		expect(mode.context.getAurelPromptData().maskInput).toBe(true);
		expect(mode.promptLines().join("\n")).toContain("enter anthropic key (ANTHROPIC_API_KEY)");
	});

	it("supports add another from the configured view", async () => {
		tempAgentDir = makeTempDir();
		process.env[ENV_AGENT_DIR] = tempAgentDir;
		const runtime = createFakeRuntime({ configured: true }).runtime;
		const mode = createModeContext({ runtime, sessionModel: modelFor("anthropic", "claude-opus-5-5") });
		await mode.submit("/setup");
		await mode.submit("add another");
		expect(mode.chatLines().some((line) => line.includes("choose a provider by number"))).toBe(true);
		expect(mode.promptLines().join("\n")).toContain("pick a provider by number to add");
		await mode.submit(String(SETUP_PROVIDERS.findIndex((provider) => provider.id === "openai") + 1));
		expect(mode.promptLines().join("\n")).toContain("enter openai key (OPENAI_API_KEY)");
	});
});

describe("aurel init and AUREL.md scope commands", () => {
	it("writes the starter AUREL.md, prints the path, and refuses when it exists", () => {
		const dir = makeTempDir();
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			const first = runInitCommand(["init"], dir);
			expect(first.handled).toBe(true);
			const target = join(dir, "AUREL.md");
			expect(existsSync(target)).toBe(true);
			expect(log.mock.calls.flat().join(" ")).toContain(target);
			const content = readFileSync(target, "utf8");
			expect(content).toBe(STARTER_AUREL_MD);
			for (const heading of ["What this project is", "The commands that must pass", "The rules", "What done means"]) {
				expect(content).toContain(heading);
			}
			process.exitCode = 0;

			const second = runInitCommand(["init"], dir);
			expect(second.handled).toBe(true);
			expect(process.exitCode).toBe(1);
			expect(error.mock.calls.flat().join(" ")).toContain(target);
			expect(readFileSync(target, "utf8")).toBe(STARTER_AUREL_MD);
		} finally {
			process.exitCode = originalExitCode;
		}
	});

	it("parses code fences and list commands from the commands section", () => {
		expect(parseAurelMdCommands(STARTER_AUREL_MD)).toEqual(["npm run build", "npm test"]);
		expect(
			parseAurelMdCommands(`# AUREL.md\n\n## The commands that must pass\n\n- \`npx vitest run\`\n- npm run typecheck\n\n## The rules\n\n- not a command\n`),
		).toEqual(["npx vitest run", "npm run typecheck"]);
		const dir = makeTempDir();
		expect(readAurelMdCommands(dir)).toBeUndefined();
		writeFileSync(join(dir, "AUREL.md"), STARTER_AUREL_MD);
		expect(readAurelMdCommands(dir)?.commands).toEqual(["npm run build", "npm test"]);
	});

	it("takes /scope proving commands from AUREL.md and says so in the card", async () => {
		const dir = makeTempDir();
		writeFileSync(
			join(dir, "AUREL.md"),
			`# AUREL.md\n\n## The commands that must pass\n\n\`\`\`sh\nnpx vitest run test/aurel-workflow.test.ts\n\`\`\`\n`,
		);
		const { runtime } = createFakeRuntime({ configured: true });
		const scopeInput = `objective: ship the setup flow\n\nin scope:\n- src/aurel/setup.ts\n\nout of scope: nothing\n\ncriteria:\n- C1: setup saves the key | check: old command\n- C2: setup tests pass`;
		const mode = createModeContext({ runtime, cwd: dir, editorResponses: [scopeInput] });
		await mode.context.handleScopeCommand(false);
		const scope = mode.context.workflow.scope;
		expect(scope?.commandSource).toBe("AUREL.md");
		expect(scope?.criteria.every((criterion: any) => criterion.command === "npx vitest run test/aurel-workflow.test.ts")).toBe(true);
		const lines = mode.chatLines();
		expect(lines.some((line) => line.includes("proving commands from AUREL.md"))).toBe(true);
		expect(lines.some((line) => line.includes("check: npx vitest run test/aurel-workflow.test.ts"))).toBe(true);
		expect(new AurelScopeCard(scope!).render(108).map(stripAnsi).join("\n")).toContain("proving commands from AUREL.md");
	});

	it("renders the setup card and second frame copy", () => {
		const card = new AurelSetupCard({ mode: "providers", providers: SETUP_PROVIDERS });
		const text = card.render(116).map(stripAnsi).join("\n");
		expect(text).toContain("anthropic");
		expect(text).toContain("ANTHROPIC_API_KEY");
		expect(text).toContain("~/.aurel/keys.json");
		const masked = new AurelPromptCard({
			text: "sk-ant-secret",
			data: () => ({
				state: "idle",
				themeName: "ember",
				sessionName: "aurel/session",
				contextPercent: null,
				setupNeeded: true,
				maskInput: true,
			}),
		});
		const prompt = masked.render(116).map(stripAnsi).join("\n");
		expect(prompt).toContain("•".repeat("sk-ant-secret".length));
		expect(prompt).not.toContain("sk-ant-secret");
		expect(prompt).toContain("setup needed");
	});
});
