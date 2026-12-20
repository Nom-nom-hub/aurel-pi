import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Container, getCapabilities, setCapabilities } from "@earendil-works/pi-tui";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";
import { NOTICE_STRINGS } from "../src/modes/interactive/aurel/strings/notices.ts";
import { getAvailableThemes, initTheme, theme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

const tempDirs: string[] = [];

function makeMissingAgentDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "aurel-missing-themes-"));
	tempDirs.push(dir);
	return join(dir, "no-agent-dir");
}

afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		rmSync(dir, { recursive: true, force: true });
	}
});

beforeAll(() => {
	process.env.COLORTERM = "truecolor";
	setCapabilities({ ...getCapabilities(), trueColor: true });
	initTheme("ember");
});

function createScreenMode() {
	const editor = {
		invalidate: vi.fn(),
		setText: vi.fn(),
		handleInput: vi.fn(),
		render: vi.fn(() => ["editor"]),
	};
	const editorContainer = new Container();
	editorContainer.addChild(editor as any);
	const chatContainer = new Container();
	const errors: string[] = [];
	const warnings: string[] = [];
	const focused: unknown[] = [];
	const ui = {
		requestRender: vi.fn(),
		invalidate: vi.fn(),
		setFocus: vi.fn((component: unknown) => {
			focused.push(component);
		}),
		mode: "regular",
		terminal: { rows: 40, columns: 120 },
	};
	const settingsManager = SettingsManager.inMemory();
	const session = {
		autoCompactionEnabled: false,
		model: undefined,
		modelRuntime: { getAvailableSnapshot: () => [] },
		steeringMode: "all",
		followUpMode: "all",
		isStreaming: false,
		isCompacting: false,
		isBashRunning: false,
	};
	const context: any = {
		session,
		settingsManager,
		themeController: {
			getThemeSelection: () => "ember",
			getTerminalTheme: () => "dark",
			preview: vi.fn(),
			setThemeName: vi.fn(() => ({ success: true })),
			setThemeSetting: vi.fn(),
		},
		hideThinkingBlock: false,
		outputPad: 0,
		chatContainer,
		pendingMessagesContainer: new Container(),
		statusContainer: new Container(),
		editor,
		defaultEditor: editor,
		editorContainer,
		ui,
		footer: { setAutoCompactEnabled: vi.fn(), invalidate: vi.fn() },
		footerDataProvider: { setAvailableProviderCount: vi.fn() },
		setupFlow: undefined,
		helpCard: undefined,
		showError: (message: string) => {
			errors.push(message);
			(InteractiveMode.prototype as any).showError.call(context, message);
		},
		showWarning: (message: string) => warnings.push(message),
		showStatus: vi.fn(),
	};
	for (const name of [
		"setupEditorSubmitHandler",
		"showSettingsSelector",
		"openSettingsSelector",
		"showThemeSelector",
		"openThemeSelector",
		"showModelSelector",
		"openModelSelector",
		"handleSetupCommand",
		"openSetupCommand",
		"showSelector",
		"disposeActiveSelector",
		"handleScreenFailure",
	] as const) {
		context[name] = (InteractiveMode.prototype as any)[name].bind(context);
	}
	context.setupEditorSubmitHandler();
	const submit = async (text: string) => {
		editor.setText.mockClear();
		await context.defaultEditor.onSubmit(text);
	};
	return { context, editor, editorContainer, chatContainer, errors, warnings, focused, ui, submit };
}

describe("screen failure containment", () => {
	it("/settings opens and closes with a missing themes directory", async () => {
		vi.stubEnv("PI_CODING_AGENT_DIR", makeMissingAgentDir());
		const mode = createScreenMode();
		expect(getAvailableThemes()).toContain("ember");

		await mode.submit("/settings");
		expect(mode.errors).toEqual([]);
		const selector = mode.editorContainer.children[0];
		expect(selector).toBeDefined();
		expect(selector).not.toBe(mode.editor);
		const rendered = selector!.render(108).map(stripAnsi).join("\n");
		expect(rendered).toContain("Auto-compact");

		const focus = mode.focused.at(-1) as { handleInput?: (data: string) => void };
		expect(focus?.handleInput).toBeTypeOf("function");
		focus.handleInput!("\x1b");
		expect(mode.editorContainer.children[0]).toBe(mode.editor);
		expect(mode.focused.at(-1)).toBe(mode.editor);
		expect(mode.errors).toEqual([]);
	});

	it("returns to the prompt with an error card when opening settings throws", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {
			throw new Error("process must not exit");
		}) as never);
		const previousExitCode = process.exitCode;
		const mode = createScreenMode();
		mode.context.showSelector = () => {
			throw new Error("simulated settings failure");
		};

		await mode.submit("/settings");
		expect(mode.errors).toEqual([NOTICE_STRINGS.screenError("settings")]);
		expect(mode.errors[0]).toBe("something broke opening settings, the rest still works");
		expect(mode.chatContainer.children.flatMap((child: any) => child.render(108)).map(stripAnsi).join("\n")).toContain(
			"something broke opening settings, the rest still works",
		);
		expect(mode.editorContainer.children[0]).toBe(mode.editor);
		expect(mode.focused.at(-1)).toBe(mode.editor);
		expect(exitSpy).not.toHaveBeenCalled();
		expect(process.exitCode).toBe(previousExitCode);

		// The prompt still accepts input after the failed screen.
		await mode.submit("/settings");
		expect(mode.errors.length).toBeGreaterThanOrEqual(2);
		expect(mode.editorContainer.children[0]).toBe(mode.editor);
	});

	it("returns to the prompt with an error card when an async screen rejects", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const mode = createScreenMode();
		mode.context.refreshOllamaCatalog = async () => {
			throw new Error("simulated model failure");
		};
		await mode.context.showModelSelector();
		expect(mode.errors).toEqual(["something broke opening model, the rest still works"]);
		expect(mode.editorContainer.children[0]).toBe(mode.editor);
		expect(mode.focused.at(-1)).toBe(mode.editor);
		expect(theme.fg("accent", "ok")).toContain("38;2;240;180;95");
	});

	it("contains theme and setup screen failures and returns to the prompt", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const mode = createScreenMode();
		mode.context.showAurelPanel = () => {
			throw new Error("simulated theme failure");
		};
		await mode.submit("/theme");
		expect(mode.errors.at(-1)).toBe("something broke opening theme, the rest still works");
		expect(mode.editorContainer.children[0]).toBe(mode.editor);

		mode.context.addSetupCard = () => {
			throw new Error("simulated setup failure");
		};
		await mode.submit("/setup");
		expect(mode.errors.at(-1)).toBe("something broke opening setup, the rest still works");
		expect(mode.editorContainer.children[0]).toBe(mode.editor);
		expect(mode.focused.at(-1)).toBe(mode.editor);
	});
});
