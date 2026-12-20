import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerFauxProvider } from "@earendil-works/pi-ai/compat";
import { Container } from "@earendil-works/pi-tui";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { VerificationWorkflow } from "../src/aurel/workflow.ts";
import {
	type CreateAgentSessionRuntimeFactory,
	createAgentSessionFromServices,
	createAgentSessionRuntime,
	createAgentSessionServices,
} from "../src/core/agent-session-runtime.ts";
import { AuthStorage } from "../src/core/auth-storage.ts";
import { getDefaultSessionDir, SessionManager } from "../src/core/session-manager.ts";
import { hasAurelMd, resolveFolder, resolveFolderArgument } from "../src/core/working-folder.ts";
import { NOTICE_STRINGS } from "../src/modes/interactive/aurel/strings/notices.ts";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix = "aurel-folder-"): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
	}
});

describe("working folder resolution", () => {
	it("resolves '.', relative folders, and absolute folders", () => {
		const dir = makeTempDir();
		const nested = join(dir, "src");
		mkdirSync(nested);
		expect(resolveFolder(".", dir)).toEqual({ ok: true, path: dir });
		expect(resolveFolder("src", dir)).toEqual({ ok: true, path: nested });
		expect(resolveFolder(nested, dir)).toEqual({ ok: true, path: nested });
	});

	it("reports a wrong path and a file plainly", () => {
		const dir = makeTempDir();
		const file = join(dir, "note.txt");
		writeFileSync(file, "hello", "utf8");
		const missing = resolveFolder("./missing", dir);
		expect(missing).toEqual({ ok: false, message: "cannot open ./missing: no such folder." });
		const notFolder = resolveFolder("note.txt", dir);
		expect(notFolder).toEqual({ ok: false, message: "cannot open note.txt: not a folder." });
	});

	it("treats a leading folder argument as the working folder and keeps commands and words", () => {
		const dir = makeTempDir();
		const project = join(dir, "project");
		mkdirSync(project);
		expect(resolveFolderArgument([".", "--model", "x"], project)).toEqual({ cwd: project, args: ["--model", "x"] });
		expect(resolveFolderArgument([project, "hello"], dir)).toEqual({ cwd: project, args: ["hello"] });
		expect(resolveFolderArgument(["init"], dir)).toEqual({ cwd: dir, args: ["init"] });
		expect(resolveFolderArgument(["fix the tests"], dir)).toEqual({ cwd: dir, args: ["fix the tests"] });
		expect(resolveFolderArgument(["./missing"], dir).error).toBe("cannot open ./missing: no such folder.");
	});

	it("detects AUREL.md and writes a starter only when absent", () => {
		const dir = makeTempDir();
		expect(hasAurelMd(dir)).toBe(false);
		expect(NOTICE_STRINGS.noProjectFile).toContain("no AUREL.md");
		expect(NOTICE_STRINGS.noProjectFile).toContain("aurel init");
		expect(NOTICE_STRINGS.noProjectFile).toContain("press i");
	});
});

describe("fresh session in another folder", () => {
	it("switches cwd, starts a new session there, and reads that folder's AUREL.md", async () => {
		const root = makeTempDir();
		const baseDir = join(root, "base");
		const targetDir = join(root, "target");
		mkdirSync(baseDir);
		mkdirSync(targetDir);
		writeFileSync(join(baseDir, "AUREL.md"), "# AUREL\nBASE_ONLY_RULES\n", "utf8");
		writeFileSync(join(targetDir, "AUREL.md"), "# AUREL\nTARGET_ONLY_RULES\n", "utf8");

		const faux = registerFauxProvider({ models: [{ id: "faux-1", reasoning: false }] });
		const authStorage = AuthStorage.inMemory();
		await authStorage.modify(faux.getModel().provider, async () => ({ type: "api_key", key: "faux-key" }));
		const agentDir = join(root, "agent");
		const runtimeOptions = {
			agentDir,
			authStorage,
			model: faux.getModel(),
			resourceLoaderOptions: {
				extensionFactories: [
					(pi: any) => {
						pi.registerProvider(faux.getModel().provider, {
							baseUrl: faux.getModel().baseUrl,
							apiKey: "faux-key",
							api: faux.api,
							models: faux.models.map((model: any) => ({
								id: model.id,
								name: model.name,
								api: model.api,
								reasoning: model.reasoning,
								input: model.input,
								cost: model.cost,
								contextWindow: model.contextWindow,
								maxTokens: model.maxTokens,
							})),
						});
					},
				],
				noSkills: true,
				noPromptTemplates: true,
				noThemes: true,
			},
		};
		const createRuntime: CreateAgentSessionRuntimeFactory = async ({ cwd, sessionManager, sessionStartEvent }) => {
			const services = await createAgentSessionServices({ ...runtimeOptions, cwd });
			return {
				...(await createAgentSessionFromServices({
					services,
					sessionManager,
					sessionStartEvent,
					model: runtimeOptions.model,
				})),
				services,
				diagnostics: services.diagnostics,
			};
		};
		const runtime = await createAgentSessionRuntime(createRuntime, {
			cwd: baseDir,
			agentDir,
			sessionManager: SessionManager.create(baseDir),
		});
		try {
			await runtime.session.bindExtensions({});
			const baseFiles = runtime.session.resourceLoader.getAgentsFiles().agentsFiles;
			expect(baseFiles.some((file) => file.content.includes("BASE_ONLY_RULES"))).toBe(true);
			const baseSessionDir = runtime.session.sessionManager.getSessionDir();
			const baseSession = runtime.session;

			const result = await runtime.newSession({ cwd: targetDir });
			expect(result).toEqual({ cancelled: false });
			expect(runtime.cwd).toBe(targetDir);
			expect(runtime.session.sessionManager.getCwd()).toBe(targetDir);
			expect(runtime.session).not.toBe(baseSession);
			expect(runtime.session.sessionManager.getSessionDir()).toBe(getDefaultSessionDir(targetDir));
			expect(runtime.session.sessionManager.getSessionDir()).not.toBe(baseSessionDir);

			const targetFiles = runtime.session.resourceLoader.getAgentsFiles().agentsFiles;
			expect(targetFiles.some((file) => file.content.includes("TARGET_ONLY_RULES"))).toBe(true);
			expect(targetFiles.some((file) => file.content.includes("BASE_ONLY_RULES"))).toBe(false);
			expect(runtime.session.systemPrompt).toContain("TARGET_ONLY_RULES");
			expect(runtime.session.systemPrompt).toContain(targetDir);
		} finally {
			await runtime.dispose();
			faux.unregister();
		}
	});
});

describe("/cd command and first-start key", () => {
	beforeAll(() => initTheme("ember"));

	function createCdMode(cwd: string) {
		let currentCwd = cwd;
		const warnings: string[] = [];
		const errors: string[] = [];
		const chatContainer = new Container();
		const session: any = { isStreaming: false, isCompacting: false, isBashRunning: false };
		const sessionManager: any = {
			getCwd: () => currentCwd,
			getSessionDir: () => cwd,
			buildContextEntries: () => [],
		};
		const runtimeHost = {
			newSession: vi.fn(async (options: any) => {
				if (options?.cwd) {
					currentCwd = options.cwd;
					options.projectTrustContextFactory?.(options.cwd);
				}
				return { cancelled: false };
			}),
		};
		const context: any = {
			session,
			sessionManager,
			runtimeHost,
			workflow: new VerificationWorkflow(),
			previousProjectVerdict: undefined,
			setupFlow: undefined,
			helpCard: undefined,
			chatContainer,
			ui: { requestRender: vi.fn(), terminal: { rows: 40, columns: 120 } },
			footerDataProvider: { getGitBranch: () => "main" },
			builtInHeader: undefined,
			headerContainer: new Container(),
			renderer: { mode: "regular" },
			defaultEditor: { onSubmit: async (_text: string) => {} },
			editor: { setText: vi.fn() },
			showWarning: (message: string) => warnings.push(message),
			showError: (message: string) => errors.push(message),
			clearStatusIndicator: vi.fn(),
			createProjectTrustContext: vi.fn((folder: string) => ({ folder })),
			restoreWorkflowState: vi.fn(),
			refreshAurelWelcome: vi.fn(),
			maybeShowMissingProjectNotice: vi.fn(),
			addSetupNotice: vi.fn(),
			applyRuntimeSettings: vi.fn(),
			setupAutocompleteProvider: vi.fn(),
			showLoadedResources: vi.fn(),
		};
		for (const name of [
			"setupEditorSubmitHandler",
			"handleCdCommand",
			"addWorkflowNotice",
			"handleInitProjectKey",
			"createStarterProjectFile",
		]) {
			context[name] = (InteractiveMode.prototype as any)[name].bind(context);
		}
		context.setupEditorSubmitHandler();
		return { context, warnings, errors, chatContainer, runtimeHost, getCwd: () => currentCwd };
	}

	it("switches folder and starts a fresh session there", async () => {
		const root = makeTempDir();
		const start = join(root, "start");
		const target = join(root, "target");
		mkdirSync(start);
		mkdirSync(target);
		const mode = createCdMode(start);

		await mode.context.defaultEditor.onSubmit(`/cd ${target}`);
		expect(mode.runtimeHost.newSession).toHaveBeenCalledWith(
			expect.objectContaining({ cwd: target, projectTrustContextFactory: expect.any(Function) }),
		);
		expect(mode.context.createProjectTrustContext).toHaveBeenCalledWith(target);
		expect(mode.getCwd()).toBe(target);
		expect(mode.warnings).toEqual([]);
		const lines = mode.chatContainer.children.flatMap((child: any) => child.render(108)).map(stripAnsi);
		expect(lines.join("\n")).toContain(`now in ${target}. fresh session started.`);
	});

	it("says plainly when the folder is wrong", async () => {
		const dir = makeTempDir();
		const mode = createCdMode(dir);
		await mode.context.defaultEditor.onSubmit("/cd ./missing");
		expect(mode.warnings).toEqual(["cannot open ./missing: no such folder."]);
		expect(mode.runtimeHost.newSession).not.toHaveBeenCalled();
	});

	it("refuses cleanly while a turn is running", async () => {
		const dir = makeTempDir();
		const target = makeTempDir();
		const mode = createCdMode(dir);
		mode.context.session.isStreaming = true;
		await mode.context.defaultEditor.onSubmit(`/cd ${target}`);
		expect(mode.warnings).toEqual([NOTICE_STRINGS.folderBusy]);
		expect(mode.runtimeHost.newSession).not.toHaveBeenCalled();
	});

	it("shows usage for /cd without a path", async () => {
		const mode = createCdMode(makeTempDir());
		await mode.context.defaultEditor.onSubmit("/cd");
		expect(mode.warnings).toEqual([NOTICE_STRINGS.folderUsage]);
		expect(mode.runtimeHost.newSession).not.toHaveBeenCalled();
	});

	it("creates AUREL.md when i is pressed in a folder with none", async () => {
		const dir = makeTempDir();
		const mode = createCdMode(dir);
		const reload = vi.fn(async () => {});
		mode.context.session.reload = reload;
		expect(mode.context.handleInitProjectKey()).toBe(true);
		await vi.waitFor(() => expect(reload).toHaveBeenCalled());
		const file = join(dir, "AUREL.md");
		expect(existsSync(file)).toBe(true);
		expect(readFileSync(file, "utf8")).toContain("# AUREL.md");
		expect(mode.context.addSetupNotice).toHaveBeenCalledWith(NOTICE_STRINGS.projectFileCreated);
		expect(mode.context.handleInitProjectKey()).toBe(false);
	});
});
