import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	Container,
	getCapabilities,
	setCapabilities,
	setKeybindings,
	TuiAltScreen,
	TuiMainScreen,
	visibleWidth,
} from "@earendil-works/pi-tui";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { defaultEditorTheme } from "../../tui/test/test-themes.ts";
import { VirtualTerminal } from "../../tui/test/virtual-terminal.ts";
import { evaluateReturnCheck, findLatestProjectVerdict, formatLastCheckLine } from "../src/aurel/session-return.ts";
import { computeTreeState } from "../src/aurel/tree-state.ts";
import {
	AUREL_ENTRY_TYPES,
	type TaskScope,
	type VerificationVerdict,
	VerificationWorkflow,
} from "../src/aurel/workflow.ts";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import {
	AurelHelpCard,
	AurelLivePanel,
	AurelNotice,
	AurelPromptDock,
	AurelResultCard,
	AurelTopRail,
	createAurelLayout,
} from "../src/modes/interactive/aurel/index.ts";
import type { AurelPromptData } from "../src/modes/interactive/aurel/prompt.ts";
import { CustomEditor } from "../src/modes/interactive/components/custom-editor.ts";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

process.env.COLORTERM = "truecolor";
setCapabilities({ ...getCapabilities(), trueColor: true });

const tempDirs: string[] = [];
function makeTempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "aurel-stage8-"));
	tempDirs.push(dir);
	return dir;
}

function strip(text: string): string {
	return text
		.replace(/\x1b\[[0-9;]*m/g, "")
		.replace(/\x1b_pi:c\x07/g, "")
		.replace(/\s+$/g, "");
}

const scope: TaskScope = {
	objective: "finish the keyboard behavior",
	inScope: ["src/main.ts"],
	outOfScope: "nothing",
	criteria: [
		{ id: "C1", statement: "escape clears the input", command: "node check.mjs" },
		{ id: "C2", statement: "ctrl+c stops a turn", command: "node check.mjs" },
	],
};

const passVerdict: VerificationVerdict = {
	verdict: "VERIFIED",
	timestamp: "2026-12-20T19:00:00.000Z",
	criteria: [
		{ id: "C1", result: "PASS", evidence: "ok" },
		{ id: "C2", result: "PASS", evidence: "ok" },
	],
	gaps: [],
};

const failVerdict: VerificationVerdict = {
	verdict: "PARTIAL",
	timestamp: "2026-12-20T21:00:00.000Z",
	criteria: [
		{ id: "C1", result: "PASS", evidence: "ok" },
		{ id: "C2", result: "FAIL", evidence: "missing" },
	],
	gaps: ["C2 is open"],
};

const promptData = (): AurelPromptData => ({
	state: "idle",
	themeName: "ember",
	sessionName: "aurel/test",
	contextPercent: 12,
	verification: "unverified",
});

function makeEditor(): CustomEditor {
	return new CustomEditor(new TuiMainScreen(new VirtualTerminal()), defaultEditorTheme, new KeybindingsManager());
}

beforeAll(() => {
	initTheme("ember");
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	setKeybindings(new KeybindingsManager());
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("stage 8 keyboard behavior", () => {
	it("escape clears a typed line and keeps the line empty on a second press", () => {
		const editor = {
			text: "draft prompt",
			getText() {
				return this.text;
			},
			setText(value: string) {
				this.text = value;
			},
		};
		const handlers = new Map<string, () => void>();
		const defaultEditor: any = {
			onAction: (action: string, handler: () => void) => handlers.set(action, handler),
			onChange: undefined,
		};
		const context: any = {
			defaultEditor,
			editor,
			session: { isStreaming: false, isBashRunning: false },
			settingsManager: { getDoubleEscapeAction: () => "none" },
			isBashMode: false,
			lastEscapeTime: 0,
			ui: { requestRender: vi.fn(), onDebug: undefined },
			updateEditorBorderColor: vi.fn(),
			showTreeSelector: vi.fn(),
			showUserMessageSelector: vi.fn(),
		};
		(InteractiveMode.prototype as any).setupKeyHandlers.call(context);

		defaultEditor.onEscape();
		expect(editor.getText()).toBe("");
		defaultEditor.onEscape();
		expect(editor.getText()).toBe("");
		expect(context.showTreeSelector).not.toHaveBeenCalled();
	});

	it("ctrl+c stops a running turn once, exits on the second press, and says what comes next", () => {
		const context: any = {
			lastSigintTime: 0,
			session: { isStreaming: true, isBashRunning: false, abortBash: vi.fn() },
			restoreQueuedMessagesToEditor: vi.fn(),
			clearEditor: vi.fn(),
			showStatus: vi.fn(),
			shutdown: vi.fn(),
		};
		const handleCtrlC = (InteractiveMode.prototype as any).handleCtrlC.bind(context);

		handleCtrlC();
		expect(context.restoreQueuedMessagesToEditor).toHaveBeenCalledWith({ abort: true });
		expect(context.shutdown).not.toHaveBeenCalled();
		expect(context.showStatus).toHaveBeenCalledWith(expect.stringContaining("exit"));
		handleCtrlC();
		expect(context.shutdown).toHaveBeenCalledTimes(1);
	});

	it("slash panel up/down moves, tab completes into the prompt, and esc keeps the typed text", async () => {
		const editor = makeEditor();
		let submitted = 0;
		editor.onSubmit = () => {
			submitted++;
		};
		const commands = [
			{ value: "/scope", label: "scope", description: "write the scope" },
			{ value: "/plan", label: "plan", description: "order steps" },
			{ value: "/verify", label: "verify", description: "run the verifier" },
		];
		editor.setAutocompleteProvider({
			getSuggestions: async (lines, line, col) => {
				const prefix = (lines[line] ?? "").slice(0, col);
				if (!prefix.startsWith("/") || prefix.includes(" ")) return null;
				const items = commands.filter((item) => item.value.startsWith(prefix));
				return items.length > 0 ? { items, prefix } : null;
			},
			applyCompletion: (lines, line, _col, item) => ({
				lines: lines.map((entry, index) => (index === line ? item.value : entry)),
				cursorLine: line,
				cursorCol: item.value.length,
			}),
		});
		const panel = new AurelLivePanel(editor, () => true);
		editor.handleInput("/");
		await vi.waitFor(() => expect(editor.isShowingAutocomplete()).toBe(true));
		expect(panel.render(64).map(strip).join("\n")).toContain("› /scope");

		editor.handleInput("\x1b[B");
		expect(editor.getAutocompleteSnapshot()?.selectedIndex).toBe(1);
		expect(panel.render(64).map(strip).join("\n")).toContain("› /plan");
		editor.handleInput("\x1b[A");
		expect(editor.getAutocompleteSnapshot()?.selectedIndex).toBe(0);
		editor.handleInput("\x1b[B");

		editor.handleInput("\t");
		expect(editor.getText()).toBe("/plan");
		expect(editor.isShowingAutocomplete()).toBe(false);
		expect(panel.render(64)).toEqual([]);
		expect(submitted).toBe(0);

		editor.setText("");
		editor.handleInput("/");
		await vi.waitFor(() => expect(editor.isShowingAutocomplete()).toBe(true));
		editor.handleInput("\x1b");
		expect(editor.isShowingAutocomplete()).toBe(false);
		expect(editor.getText()).toBe("/");
		expect(panel.render(64)).toEqual([]);
		expect(submitted).toBe(0);
	});

	it("ctrl+o expands the last result card and the transcript scrolls while it is expanded", async () => {
		const lines = Array.from({ length: 14 }, (_, index) => `line ${index + 1}: const value = readConfig();`);
		const card = new AurelResultCard({ title: "result · read_file", lines, lineCount: 14 });
		expect(card.isExpanded()).toBe(false);
		expect(card.render(100)).toHaveLength(11);
		const context: any = {
			toolOutputExpanded: false,
			customHeader: undefined,
			builtInHeader: undefined,
			loadedResourcesContainer: { children: [] },
			chatContainer: { children: [card] },
			pendingMessagesContainer: { children: [] },
			ui: { requestRender: vi.fn() },
			showStatus: vi.fn(),
		};
		(InteractiveMode.prototype as any).setToolsExpanded.call(context, true);
		expect(card.isExpanded()).toBe(true);
		const expanded = card.render(100).map(strip);
		expect(expanded).toHaveLength(16);
		expect(expanded[0]).toContain("ctrl+o close");
		expect(expanded.join("\n")).toContain("line 14");
		expect(context.showStatus).toHaveBeenCalledWith("Tool output: expanded");

		const terminal = new VirtualTerminal(80, 24);
		const ui = new TuiAltScreen(terminal, false, undefined, { mouse: false, copyOnSelect: false });
		const document = new Container();
		for (let index = 0; index < 20; index++) {
			document.addChild(new AurelNotice(`notice ${index + 1}: long transcript row`));
		}
		document.addChild(card);
		const scrollEditor = makeEditor();
		const scrollEditorContainer = new Container();
		scrollEditorContainer.addChild(scrollEditor);
		const promptCard = new AurelPromptDock(scrollEditor, scrollEditorContainer, promptData);
		const sized = createAurelLayout({
			rail: new AurelTopRail({
				data: () => ({
					version: "0.1.0",
					project: "aurel-pi",
					branch: "main",
					model: "sonnet-4",
					provider: "anthropic",
					contextPercent: 12,
					state: "idle",
				}),
			}),
			document,
			prompt: promptCard,
		});
		ui.setLayoutRoot(sized.root);
		ui.setFocus(scrollEditor);
		ui.start();
		try {
			await terminal.waitForRender();
			ui.renderNow(true);
			await terminal.waitForRender();
			const bottomScroll = sized.transcript.scrollTop;
			expect(bottomScroll).toBeGreaterThan(0);
			const beforeScroll = terminal.getViewport().map(strip);
			terminal.sendInput("\x1b[5~");
			ui.renderNow(true);
			await terminal.waitForRender();
			expect(sized.transcript.scrollTop).toBeLessThan(bottomScroll);
			expect(terminal.getViewport().map(strip)).not.toEqual(beforeScroll);
			terminal.sendInput("\x1b[6~");
			ui.renderNow(true);
			await terminal.waitForRender();
			expect(sized.transcript.scrollTop).toBe(bottomScroll);
			expect(terminal.getViewport().some((line) => strip(line).includes("line 14: const value"))).toBe(true);
		} finally {
			ui.stop();
		}
	});

	it("resizing 190x50 to 80x24 and back keeps the transcript in place and the cursor in the prompt card", async () => {
		const terminal = new VirtualTerminal(190, 50);
		const ui = new TuiAltScreen(terminal, false, undefined, { mouse: false, copyOnSelect: false });
		const editor = makeEditor();
		const editorContainer = new Container();
		editorContainer.addChild(editor);
		const document = new Container();
		for (let index = 0; index < 60; index++) {
			document.addChild(new AurelNotice(`sentinel-${String(index).padStart(2, "0")}`));
		}
		const layout = createAurelLayout({
			rail: new AurelTopRail({
				data: () => ({
					version: "0.1.0",
					project: "aurel-pi",
					branch: "main",
					model: "sonnet-4",
					provider: "anthropic",
					contextPercent: 12,
					state: "idle",
				}),
			}),
			document,
			prompt: new AurelPromptDock(editor, editorContainer, promptData),
		});
		ui.setLayoutRoot(layout.root);
		ui.setFocus(editor);
		ui.start();
		const firstSentinel = () =>
			terminal
				.getViewport()
				.map((line) => strip(line).trim())
				.map((line) => /sentinel-\d+/.exec(line)?.[0])
				.find((line): line is string => Boolean(line));
		const promptIsWhole = (width: number) => {
			const viewport = terminal.getViewport();
			const prompt = viewport.slice(-5).map((line) => strip(line).trim());
			expect(prompt).toHaveLength(5);
			expect(prompt[0]).toMatch(/^┌─+┐$/);
			expect(prompt[4]).toMatch(/^└─.*┘$/);
			for (const line of viewport) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
		};
		try {
			await terminal.waitForRender();
			ui.renderNow(true);
			await terminal.waitForRender();
			layout.transcript.scrollTo(10);
			ui.renderNow(true);
			await terminal.waitForRender();
			const before = firstSentinel();
			expect(before).toBe("sentinel-10");
			expect(editor.focused).toBe(true);
			promptIsWhole(190);

			terminal.resize(80, 24);
			await terminal.waitForRender();
			ui.renderNow(true);
			await terminal.waitForRender();
			expect(firstSentinel()).toBe(before);
			expect(ui.getFocusedComponent()).toBe(editor);
			expect(editor.focused).toBe(true);
			promptIsWhole(80);

			terminal.resize(190, 50);
			await terminal.waitForRender();
			ui.renderNow(true);
			await terminal.waitForRender();
			expect(firstSentinel()).toBe(before);
			expect(ui.getFocusedComponent()).toBe(editor);
			promptIsWhole(190);
		} finally {
			ui.stop();
		}
	});

	it("question mark opens help from an empty prompt and escape closes the card", () => {
		const editor = makeEditor();
		const opened = vi.fn();
		editor.onHelp = opened;
		editor.handleInput("?");
		expect(opened).toHaveBeenCalledTimes(1);
		expect(editor.getText()).toBe("");
		editor.setText("what?");
		editor.handleInput("?");
		expect(opened).toHaveBeenCalledTimes(1);
		expect(editor.getText()).toBe("what??");

		const help = new AurelHelpCard();
		const chat = new Container();
		const context: any = {
			helpCard: undefined,
			chatContainer: chat,
			ui: { requestRender: vi.fn() },
		};
		(InteractiveMode.prototype as any).openHelp.call(context);
		expect(chat.children).toHaveLength(1);
		(InteractiveMode.prototype as any).openHelp.call(context);
		expect(chat.children).toHaveLength(1);
		(InteractiveMode.prototype as any).closeHelp.call(context);
		expect(chat.children).toHaveLength(0);
		expect(help.render(80).length).toBeGreaterThan(0);
	});
});

describe("stage 8 help card design", () => {
	it("has command, CLI and key sections, the same card frame, and a right-aligned esc in the title row", () => {
		const card = new AurelHelpCard();
		for (const width of [80, 120, 190]) {
			const lines = card.render(width);
			expect(lines.length).toBeLessThanOrEqual(24);
			for (const line of lines) expect(visibleWidth(line)).toBe(width);
			const title = strip(lines[0] ?? "");
			expect(title).toMatch(/^▌ ─ help /);
			expect(title).toMatch(/ esc ─$/);
			const text = lines.map(strip).join("\n");
			for (const heading of ["commands", "cli", "keys"]) {
				expect(text).toContain(heading);
			}
			for (const command of [
				"/cd <folder>",
				"/scope",
				"/plan",
				"/verify",
				"/setup",
				"/model",
				"/resume",
				"/new",
				"/settings",
				"/init",
				"/help",
				"/quit",
			]) {
				expect(text).toContain(command);
			}
			for (const key of ["esc", "ctrl+c", "tab", "ctrl+o", "?"]) expect(text).toContain(key);
			expect(strip(lines[lines.length - 1] ?? "")).toMatch(/^▌ ─+$/);
		}
	});
});

describe("stage 8 coming back", () => {
	it("formats verified, stale, failed, and unverified welcome lines in plain words", () => {
		const now = new Date("2026-12-20T21:00:00.000Z").getTime();
		const verified: VerificationVerdict = { ...passVerdict, timestamp: "2026-12-20T19:00:00.000Z" };
		expect(formatLastCheckLine(verified, "verified", now)).toBe(
			"last check passed 2 hours ago. nothing changed since.",
		);
		expect(formatLastCheckLine(verified, "stale", now)).toBe("last check passed 2 hours ago. files changed since.");
		expect(formatLastCheckLine(failVerdict, "unverified", now)).toBe("last check failed. 1 criterion is open.");
		expect(formatLastCheckLine(undefined, "unverified", now)).toBe("no check yet. run /scope to start.");
		const check = evaluateReturnCheck(failVerdict, "unverified", now);
		expect(check.state).toBe("unverified");
		expect(check.tone).toBe("warning");
	});

	it("marks a returned verdict stale as soon as a file changes", () => {
		const dir = makeTempDir();
		writeFileSync(join(dir, "note.txt"), "status: done\n");
		const saved = computeTreeState(dir);
		const verdict: VerificationVerdict = { ...passVerdict, treeState: saved };
		const workflow = new VerificationWorkflow();
		workflow.adoptReturnedVerdict(verdict);
		expect(workflow.state).toBe("verified");
		expect(workflow.reconcileTreeState(computeTreeState(dir))).toBe("verified");

		writeFileSync(join(dir, "note.txt"), "status: changed\n");
		const current = computeTreeState(dir);
		expect(current).not.toBe(saved);
		expect(workflow.reconcileTreeState(current)).toBe("stale");
		const check = evaluateReturnCheck(verdict, workflow.state, new Date("2026-12-20T21:00:00.000Z").getTime());
		expect(check.state).toBe("stale");
		expect(check.text).toContain("files changed since.");
	});

	it("shows unverified when there was never a check and restores the last failed verdict", () => {
		const workflow = new VerificationWorkflow();
		const unverified = evaluateReturnCheck(workflow.lastVerdict, workflow.state);
		expect(unverified.state).toBe("unverified");
		expect(unverified.text).toBe("no check yet. run /scope to start.");
		workflow.adoptReturnedVerdict(failVerdict);
		expect(workflow.lastVerdict?.verdict).toBe("PARTIAL");
		const failed = evaluateReturnCheck(workflow.lastVerdict, workflow.state);
		expect(failed.state).toBe("unverified");
		expect(failed.text).toBe("last check failed. 1 criterion is open.");
	});

	it("finds the latest verdict in a project's saved sessions", async () => {
		const dir = makeTempDir();
		const sessionDir = makeTempDir();
		const session = SessionManager.create(dir, sessionDir);
		session.appendMessage({ role: "user", content: "finish stage 8", timestamp: Date.now() } as any);
		session.appendCustomEntry(AUREL_ENTRY_TYPES.scope, scope);
		session.appendCustomEntry(AUREL_ENTRY_TYPES.verdict, { ...passVerdict, treeState: "tree-1" });
		const found = await findLatestProjectVerdict(dir, sessionDir);
		expect(found?.verdict).toBe("VERIFIED");
		expect(found?.treeState).toBe("tree-1");
		expect(await findLatestProjectVerdict(makeTempDir(), makeTempDir())).toBeUndefined();
	});
});
