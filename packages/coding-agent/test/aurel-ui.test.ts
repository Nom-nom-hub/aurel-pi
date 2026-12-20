import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	type Component,
	Container,
	getCapabilities,
	setCapabilities,
	TuiAltScreen,
	visibleWidth,
} from "@earendil-works/pi-tui";
import { beforeAll, describe, expect, it } from "vitest";
import { VirtualTerminal } from "../../tui/test/virtual-terminal.ts";
import type { TaskPlan, TaskScope, VerificationVerdict } from "../src/aurel/workflow.ts";
import {
	APPROVAL_STRINGS,
	AurelApprovalCard,
	AurelAssistantMessage,
	AurelDiff,
	AurelErrorCard,
	AurelGoalCard,
	AurelHelpCard,
	AurelNotice,
	AurelPanel,
	type AurelPanelItem,
	AurelPlanCard,
	AurelPromptCard,
	type AurelRailState,
	AurelResultCard,
	AurelScopeCard,
	AurelToolLine,
	AurelTopRail,
	AurelUserMessage,
	AurelVerifyCard,
	AurelWelcome,
	createAurelLayout,
	createPermissionCard,
	createPlanCard,
	formatAurelDiff,
	MENU_STRINGS,
	NOTICE_STRINGS,
} from "../src/modes/interactive/aurel/index.ts";
import {
	DEFAULT_THEME_NAME,
	getAvailableThemes,
	getThemeByName,
	initTheme,
	theme,
} from "../src/modes/interactive/theme/theme.ts";

process.env.COLORTERM = "truecolor";
setCapabilities({ ...getCapabilities(), trueColor: true });
const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const SNAPSHOT_DIR = join(ROOT, "docs", "ui-snapshots");

interface Cell {
	char: string;
	fg: string | null;
	bg: string | null;
	bold: boolean;
	italic: boolean;
}

interface Span {
	start: number;
	end: number;
	fg: string | null;
	bg: string | null;
	text: string;
}

function hex(parts: string[]): string {
	const [r, g, b] = parts.map((part) => Number.parseInt(part, 10));
	return `#${[r, g, b].map((value) => (value ?? 0).toString(16).padStart(2, "0")).join("")}`;
}

/** Parse an ANSI line into one cell per visible column and non-overlapping spans. */
function parseAnsi(line: string): { cells: Cell[]; spans: Span[] } {
	const cells: Cell[] = [];
	let fg: string | null = null;
	let bg: string | null = null;
	let bold = false;
	let italic = false;
	let index = 0;
	while (index < line.length) {
		if (line.charCodeAt(index) === 0x1b) {
			if (line.startsWith("\x1b[", index)) {
				let end = index + 2;
				while (end < line.length) {
					const code = line.charCodeAt(end);
					if (code >= 0x40 && code <= 0x7e) break;
					end += 1;
				}
				if (end >= line.length) break;
				if (line[end] !== "m") {
					index = end + 1;
					continue;
				}
				const params = line
					.slice(index + 2, end)
					.split(";")
					.map((part) => part.trim());
				let cursor = 0;
				while (cursor < params.length) {
					const code = Number.parseInt(params[cursor] ?? "0", 10);
					if (code === 0) {
						fg = null;
						bg = null;
						bold = false;
						italic = false;
					} else if (code === 1) bold = true;
					else if (code === 3) italic = true;
					else if (code === 22) bold = false;
					else if (code === 23) italic = false;
					else if (code === 39) fg = null;
					else if (code === 49) bg = null;
					else if (code === 38 && params[cursor + 1] === "2") {
						fg = hex(params.slice(cursor + 2, cursor + 5));
						cursor += 4;
					} else if (code === 48 && params[cursor + 1] === "2") {
						bg = hex(params.slice(cursor + 2, cursor + 5));
						cursor += 4;
					}
					cursor += 1;
				}
				index = end + 1;
				continue;
			}
			if (line.startsWith("\x1b]", index)) {
				const bel = line.indexOf("\x07", index + 2);
				const st = line.indexOf("\x1b\\", index + 2);
				if (bel === -1 && st === -1) {
					index += 1;
				} else if (bel !== -1 && (st === -1 || bel < st)) {
					index = bel + 1;
				} else {
					index = st + 2;
				}
				continue;
			}
			index += 1;
			continue;
		}
		const codePoint = line.codePointAt(index);
		if (codePoint === undefined) break;
		const char = String.fromCodePoint(codePoint);
		index += char.length;
		const width = Math.max(1, visibleWidth(char));
		for (let column = 0; column < width; column++) {
			cells.push({ char: column === 0 ? char : "", fg, bg, bold, italic });
		}
	}
	const spans: Span[] = [];
	for (let column = 0; column < cells.length; column++) {
		const cell = cells[column];
		if (!cell) continue;
		const last = spans[spans.length - 1];
		if (last && last.end === column && last.fg === cell.fg && last.bg === cell.bg) {
			last.end = column + 1;
			last.text += cell.char;
		} else {
			if (last) expect(last.end).toBe(column);
			spans.push({ start: column, end: column + 1, fg: cell.fg, bg: cell.bg, text: cell.char });
		}
	}
	if (spans.length > 0) expect(spans[spans.length - 1]?.end).toBe(cells.length);
	for (let i = 1; i < spans.length; i++) {
		expect(spans[i]?.start).toBe(spans[i - 1]?.end);
	}
	return { cells, spans };
}

function strip(line: string): string {
	return line
		.replace(/\x1b\[[0-9;]*m/g, "")
		.replace(/\x1b_pi:c\x07/g, "")
		.replace(/\s+$/g, "");
}

function groupsOfBackground(cells: Cell[], target: string): Array<{ start: number; end: number; text: string }> {
	const groups: Array<{ start: number; end: number; text: string }> = [];
	let current: { start: number; end: number; text: string } | null = null;
	for (let column = 0; column < cells.length; column++) {
		const cell = cells[column];
		if (cell.bg === target) {
			if (!current) current = { start: column, end: column + 1, text: cell.char };
			else {
				current.end = column + 1;
				current.text += cell.char;
			}
		} else if (current) {
			groups.push(current);
			current = null;
		}
	}
	if (current) groups.push(current);
	return groups;
}

const railData = {
	version: "0.1.0",
	project: "aurel-pi",
	branch: "main",
	model: "claude-sonnet-4",
	provider: "anthropic",
	contextPercent: 12,
	state: "idle" as const,
};

const promptData = {
	state: "idle" as const,
	themeName: "ember",
	sessionName: "aurel/board",
	contextPercent: 12,
	verification: "unverified" as const,
};

function makePrompt(
	options: {
		text?: string;
		state?: AurelRailState;
		elapsed?: string;
		spinnerFrame?: number;
		focused?: boolean;
		verification?: typeof promptData.verification | "verified" | "stale";
		brakeStatus?: string;
	} = {},
): AurelPromptCard {
	return new AurelPromptCard({
		text: options.text ?? "",
		focused: options.focused ?? false,
		data: () => ({
			...promptData,
			state: options.state ?? "idle",
			verification: options.verification ?? "unverified",
			busyElapsed: options.elapsed,
			spinnerFrame: options.spinnerFrame,
			...(options.brakeStatus ? { brakeStatus: options.brakeStatus } : {}),
		}),
	});
}

function makePanel(title: string, items: AurelPanelItem[], selectedIndex: number): AurelPanel {
	return new AurelPanel({ title, items, selectedIndex });
}

function commands(): AurelPanelItem[] {
	return [
		{ name: "scope", description: "write or edit the task scope", hint: "enter", group: "workflow" },
		{ name: "plan", description: "order steps and map criteria", hint: "enter", group: "workflow" },
		{ name: "verify", description: "run the independent verifier", hint: "enter", group: "workflow" },
		{ name: "settings", description: "open settings menu", hint: "enter", group: "session" },
		{ name: "model", description: "select a model", hint: "enter", group: "session" },
		{ name: "tree", description: "navigate the session tree", hint: "enter", group: "session" },
		{ name: "thinking", description: "set the thinking level", hint: "enter", group: "session" },
		{ name: "scoped-models", description: "choose models for ctrl+p cycling", hint: "enter", group: "session" },
		{ name: "export", description: "export this session", hint: "enter", group: "session" },
	];
}

const sampleScope: TaskScope = {
	objective: "add the lead and verifier workflow to the interactive shell",
	inScope: ["src/aurel/workflow.ts", "src/modes/interactive/aurel/workflow-cards.ts"],
	outOfScope: "provider adapters and session storage format",
	criteria: [
		{
			id: "C1",
			statement: "scope parsing rejects a task with fewer than two criteria",
			command: "npx vitest run test/aurel-workflow.test.ts",
		},
		{
			id: "C2",
			statement: "the verify card shows the verdict badge and per-criterion evidence",
			command: "npx vitest run test/aurel-workflow.test.ts",
		},
	],
};

const samplePlan: TaskPlan = {
	steps: [
		{ step: "parse scope, plan, and verdict output", criteria: ["C1"] },
		{ step: "render the scope, plan, and verify cards", criteria: ["C2"] },
		{ step: "wire /scope, /plan, and /verify into the prompt state", criteria: ["C2"] },
	],
};

const sampleVerdictPass: VerificationVerdict = {
	verdict: "VERIFIED",
	timestamp: "2026-12-20T21:14:05.000Z",
	commands: ["npx vitest run test/aurel-workflow.test.ts"],
	criteria: [
		{
			id: "C1",
			statement: sampleScope.criteria[0]!.statement,
			result: "PASS",
			evidence: "src/aurel/workflow.ts:214 rejects criteria.length < 2",
		},
		{
			id: "C2",
			statement: sampleScope.criteria[1]!.statement,
			result: "PASS",
			evidence: "npx vitest run test/aurel-workflow.test.ts -> 14 passed",
		},
	],
	gaps: [],
};

const sampleVerdictFail: VerificationVerdict = {
	verdict: "FAILED",
	timestamp: "2026-12-20T21:20:41.000Z",
	commands: ["npx vitest run test/aurel-workflow.test.ts"],
	criteria: [
		{
			id: "C1",
			statement: sampleScope.criteria[0]!.statement,
			result: "FAIL",
			evidence: "src/aurel/workflow.ts:214 accepts a single criterion; expected a validation error",
		},
		{
			id: "C2",
			statement: sampleScope.criteria[1]!.statement,
			result: "FAIL",
			evidence: "npx vitest run test/aurel-workflow.test.ts -> 2 failed, 12 passed",
		},
	],
	gaps: ["completion guard still reports done after a failed verify"],
};

function models(): AurelPanelItem[] {
	return [
		{ name: "claude-sonnet-4", description: "anthropic", hint: "current" },
		{ name: "claude-opus-4", description: "anthropic", hint: "reasoning" },
		{ name: "gpt-5.2-codex", description: "openai", hint: "reasoning" },
		{ name: "gemini-2.5-pro", description: "google", hint: "reasoning" },
		{ name: "qwen3-coder", description: "local", hint: "local" },
		{ name: "glm-4.6", description: "openrouter", hint: "cheap" },
	];
}

function themes(): AurelPanelItem[] {
	return [
		{ name: "ember", description: "warm amber on deep ink", hint: "current" },
		{ name: "graphite", description: "neutral dark", hint: "dark" },
		{ name: "parchment", description: "warm paper", hint: "light" },
	];
}

const sampleGoal = {
	goal: "add retries to the fetch client",
	startedAt: "2026-12-20T22:00:00.000Z",
	endedAt: "2026-12-20T22:08:00.000Z",
	status: "stopped" as const,
	stopReason: "failed-step" as const,
	verifyCommand: "npx vitest run test/fetch.test.ts",
	limits: { maxSteps: 30, maxMinutes: 120, maxTokens: 0, maxCost: 0 },
	usage: { steps: 3, minutes: 8, tokens: 48000, cost: 0.12 },
	stepsDone: [
		{
			index: 0,
			step: "add retry option types and defaults",
			status: "done" as const,
			attempts: 1,
			proofs: [
				{
					command: "npx vitest run test/fetch.test.ts",
					exitCode: 0,
					passed: true,
					output: "Test Files 1 passed (1), Tests 8 passed (8)",
					durationMs: 640,
					attempt: 1,
					at: "2026-12-20T22:02:00.000Z",
				},
			],
			commit: "a1b2c3d4e5f6",
		},
	],
	steps: [],
	failed: [
		{
			index: 1,
			step: "retry 429 and 503 responses with backoff",
			attempts: 2,
			reason: "tests failed after one fix attempt",
			proofs: [
				{
					command: "npx vitest run test/fetch.test.ts",
					exitCode: 1,
					passed: false,
					output: "FAIL test/fetch.test.ts: expected 3 retries, received 1",
					durationMs: 700,
					attempt: 2,
					at: "2026-12-20T22:08:00.000Z",
				},
			],
		},
	],
	left: ["retry 429 and 503 responses with backoff", "add a test for timeout retries"],
	reportPath: ".aurel/goal-report.md",
};

interface Scenario {
	name: string;
	document: Component[];
	prompt: Component;
	panel?: Component;
	railState?: AurelRailState;
}

function scenarios(): Scenario[] {
	const long = Array.from({ length: 14 }, (_, index) => `line ${index + 1}: const value = readCell(context);`);
	return [
		{
			name: "welcome",
			document: [new AurelWelcome({ project: "aurel-pi", branch: "main", model: "claude-sonnet-4" })],
			prompt: makePrompt(),
		},
		{
			name: "active-turn",
			document: [
				new AurelUserMessage("read src/main.rs and show me the entry point"),
				new AurelAssistantMessage([
					{ kind: "thinking", text: "Find the main function first." },
					{
						kind: "text",
						text: "The entry point is `fn main()` in **src/main.rs**.\n\n- arguments are checked first\n\nSee [the loader](https://example.invalid/loader).",
					},
				]),
				new AurelToolLine({ toolName: "read_file", arg: "src/main.rs", status: "done" }),
				new AurelResultCard({
					title: "result · read_file",
					lines: ["1  fn main() {", "2      run()", "3  }"],
					lineCount: 3,
				}),
				new AurelDiff(formatAurelDiff(["let quiet = false;"], ["let quiet = true;"])),
			],
			prompt: makePrompt({ state: "working", elapsed: "0:12", spinnerFrame: 2 }),
		},
		{
			name: "long-result",
			document: [
				new AurelUserMessage("scan the engine for read sites"),
				new AurelToolLine({ toolName: "grep", arg: "readCell", status: "done" }),
				new AurelResultCard({ title: "result · grep", lines: long, lineCount: long.length }),
				new AurelNotice("result is capped at 8 lines. ctrl+o opens the full card."),
			],
			prompt: makePrompt(),
		},
		{
			name: "permission",
			document: [new AurelUserMessage("run the focused tests")],
			prompt: makePrompt({ state: "waiting" }),
			panel: createPermissionCard("bash", "npm run test -- ui\nin /work/aurel-pi"),
		},
		{
			name: "approval",
			document: [
				new AurelUserMessage("delete the old build output"),
				new AurelToolLine({ toolName: "bash", arg: "rm -rf dist", status: "working" }),
			],
			prompt: new AurelApprovalCard({
				action: APPROVAL_STRINGS.actions["bash-delete"],
				target: "rm -rf /work/aurel-pi/dist",
			}),
			railState: "waiting",
		},
		{
			name: "plan",
			document: [new AurelUserMessage("move the prompt card")],
			prompt: makePrompt({ state: "waiting" }),
			panel: createPlanCard("1. grid\n2. prompt\n3. tests"),
		},
		{
			name: "scope",
			document: [
				new AurelUserMessage("add the lead and verifier workflow to the interactive shell"),
				new AurelScopeCard(sampleScope),
			],
			prompt: makePrompt({ state: "waiting" }),
		},
		{
			name: "plan-card",
			document: [new AurelUserMessage("plan the lead and verifier workflow"), new AurelPlanCard(samplePlan)],
			prompt: makePrompt({ state: "waiting" }),
		},
		{
			name: "verify-pass",
			document: [
				new AurelUserMessage("verify the lead and verifier workflow"),
				new AurelVerifyCard(sampleVerdictPass),
			],
			prompt: makePrompt({ verification: "verified" }),
		},
		{
			name: "verify-fail",
			document: [
				new AurelUserMessage("verify the lead and verifier workflow"),
				new AurelVerifyCard(sampleVerdictFail),
			],
			prompt: makePrompt({ state: "error" }),
		},
		{
			name: "goal",
			document: [new AurelUserMessage("/goal add retries to the fetch client"), new AurelGoalCard(sampleGoal)],
			prompt: makePrompt(),
		},
		{
			name: "brakes",
			document: [
				new AurelUserMessage("refactor the retry layer"),
				new AurelNotice(
					"brakes: token cap reached (100k/100k tok). stopped cleanly; work is kept. finished: work up to 3 steps. left: the rest of the run.",
				),
			],
			prompt: makePrompt({
				state: "working",
				elapsed: "4:12",
				brakeStatus: "brakes 3/30 steps · 4/120m · 100k/100k tok",
			}),
		},
		{
			name: "unproven",
			document: [
				new AurelUserMessage("fix the retry test"),
				new AurelAssistantMessage([{ kind: "text", text: "Fixed the retry test. All tests pass now." }]),
				new AurelNotice(
					"unproven: no verify run happened in this turn. run /verify or a test command before calling it done.",
				),
			],
			prompt: makePrompt(),
		},
		{
			name: "error",
			document: [
				new AurelUserMessage("run the build"),
				new AurelErrorCard("build failed: prompt.ts:42: unused binding"),
			],
			prompt: makePrompt({ state: "error" }),
		},
		{
			name: "slash-menu",
			document: [new AurelNotice("welcome back. session restored.")],
			prompt: makePrompt({ text: "/" }),
			panel: makePanel(MENU_STRINGS.titles.commands, commands(), 1),
		},
		{
			name: "model-picker",
			document: [new AurelNotice("choose a model.")],
			prompt: makePrompt(),
			panel: makePanel(MENU_STRINGS.titles.models, models(), 0),
		},
		{
			name: "theme-picker",
			document: [new AurelNotice("preview follows the selected row.")],
			prompt: makePrompt(),
			panel: makePanel(MENU_STRINGS.titles.themes, themes(), 0),
		},
		{ name: "help", document: [new AurelHelpCard()], prompt: makePrompt() },
		{ name: "esc-cleared", document: [], prompt: makePrompt({ focused: true }) },
		{
			name: "ctrl-c",
			document: [
				new AurelUserMessage("run the focused tests"),
				new AurelToolLine({ toolName: "bash", arg: "npm test", status: "stopped" }),
				new AurelNotice("ctrl+c again to exit"),
			],
			prompt: makePrompt(),
		},
		{ name: "slash-complete", document: [], prompt: makePrompt({ text: "/plan", focused: true }) },
		{
			name: "result-expanded",
			document: [
				new AurelUserMessage("read the config loader"),
				new AurelToolLine({ toolName: "read_file", arg: "src/config.ts", status: "done" }),
				new AurelResultCard({
					title: "result · read_file",
					lines: Array.from({ length: 10 }, (_, index) => `${index + 1}  const value${index + 1} = readConfig();`),
					lineCount: 10,
					expanded: true,
				}),
			],
			prompt: makePrompt(),
		},
	];
}

class TestTerminal extends VirtualTerminal {}

async function renderScene(
	scene: Scenario,
	width: number,
	height: number,
): Promise<{ text: string[]; ansi: string[] }> {
	initTheme("ember");
	const terminal = new TestTerminal(width, height);
	const ui = new TuiAltScreen(terminal, false, undefined, { mouse: false, copyOnSelect: false });
	const container = new Container();
	for (const component of scene.document) container.addChild(component);
	const layout = createAurelLayout({
		rail: new AurelTopRail({ data: () => ({ ...railData, state: scene.railState ?? "idle" }) }),
		document: container,
		prompt: scene.prompt,
		panel: scene.panel,
	});
	ui.setLayoutRoot(layout.root);
	ui.start();
	try {
		await terminal.waitForRender();
		ui.renderNow(true);
		await terminal.waitForRender();
		return { text: terminal.getViewport(), ansi: ui.getScreenLines() };
	} finally {
		ui.stop();
	}
}

beforeAll(() => {
	initTheme("ember");
});

describe("AUREL ember tokens and themes", () => {
	it("defaults to ember with the specified palette", () => {
		expect(DEFAULT_THEME_NAME).toBe("ember");
		const ember = getThemeByName("ember");
		expect(ember?.name).toBe("ember");
		expect(ember?.fg("accent", "x")).toContain("38;2;240;180;95");
		expect(ember?.bg("selectedBg", "x")).toContain("48;2;42;36;22");
		expect(ember?.fg("accent2", "x")).toContain("38;2;90;210;208");
	});

	it("ships ember, graphite and parchment themes", () => {
		const available = getAvailableThemes();
		for (const name of ["ember", "graphite", "parchment"]) {
			expect(available).toContain(name);
			expect(getThemeByName(name)?.name).toBe(name);
		}
		expect(available.indexOf("ember")).toBeLessThan(available.indexOf("graphite"));
		expect(available.indexOf("graphite")).toBeLessThan(available.indexOf("parchment"));
		initTheme("ember");
	});
});

describe("top rail", () => {
	it("gives each chip its own surface2 span", () => {
		const rail = new AurelTopRail({ data: () => railData });
		for (const width of [190, 120, 80]) {
			const lines = rail.render(width);
			expect(lines).toHaveLength(2);
			for (const line of lines) expect(visibleWidth(line)).toBe(width);
			const first = parseAnsi(lines[0] ?? "");
			expect(first.cells).toHaveLength(width);
			// No cell is covered by two spans.
			expect(first.spans.reduce((sum, span) => sum + (span.end - span.start), 0)).toBe(width);
			const groups = groupsOfBackground(first.cells, "#171a23");
			expect(groups).toHaveLength(3);
			const text = groups.map((group) => group.text).join("|");
			expect(text).toContain("project");
			expect(text).toContain("main");
			expect(text).toContain("claude-sonnet-4");
			expect(text).not.toContain("provider");
			expect(strip(first.cells.map((cell) => cell.char).join(""))).not.toContain("▏");
			expect(strip(first.cells.map((cell) => cell.char).join(""))).not.toContain("▕");
			for (let i = 1; i < groups.length; i++) {
				expect(groups[i]!.start).toBeGreaterThan(groups[i - 1]!.end);
			}
		}
	});

	it("shows the wordmark, version, context and state at the right", () => {
		const rail = new AurelTopRail({ data: () => railData });
		const line = strip(rail.render(190)[0] ?? "");
		expect(line.startsWith(" aurel 0.1.0 ")).toBe(true);
		expect(line.endsWith("ctx 12% ◇")).toBe(true);
		const parsed = parseAnsi(rail.render(190)[0] ?? "");
		const wordmark = parsed.cells
			.slice(1, 6)
			.map((cell) => cell.char)
			.join("");
		expect(wordmark).toBe("aurel");
		expect(parsed.cells[1]?.fg).toBe("#f0b45f");
		expect(parsed.cells[1]?.bold).toBe(true);
		expect(parsed.cells[1]?.italic).toBe(true);
	});

	it("keeps the right side visible at narrow widths", () => {
		const rail = new AurelTopRail({ data: () => railData });
		for (const width of [80, 60, 44]) {
			const lines = rail.render(width);
			for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
			expect(strip(lines[0] ?? "")).toContain("ctx 12%");
		}
	});
});

describe("prompt card", () => {
	it("is always 5 rows with a stable border for one input line", () => {
		for (const width of [80, 120, 190]) {
			const card = makePrompt({ text: "", focused: false });
			const lines = card.render(width);
			expect(lines).toHaveLength(5);
			for (const line of lines) expect(visibleWidth(line)).toBe(width);
			const top = strip(lines[0] ?? "");
			const bottom = strip(lines[4] ?? "");
			expect(top).toMatch(/^┌─+┐$/);
			expect(bottom.startsWith("└─ idle · ember · aurel/board · unverified · ctx 12% · ? help ")).toBe(true);
			expect(bottom.endsWith("┘")).toBe(true);
			for (const line of [lines[1], lines[2], lines[3]]) {
				const text = strip(line ?? "");
				expect(text.startsWith("│")).toBe(true);
				expect(text.endsWith("│")).toBe(true);
			}
			// Every row is filled with the surface background.
			for (const line of lines) {
				const cells = parseAnsi(line).cells;
				expect(cells).toHaveLength(width);
				expect(cells.every((cell) => cell.bg === "#12141b")).toBe(true);
			}
		}
	});

	it("grows upward for multiline input while keeping the status on the bottom border", () => {
		const card = makePrompt({ text: "first line\nsecond line", focused: false });
		const lines = card.render(80);
		expect(lines).toHaveLength(6);
		for (const line of lines) expect(visibleWidth(line)).toBe(80);
		expect(strip(lines[0] ?? "")).toMatch(/^┌─+┐$/);
		expect(strip(lines[5] ?? "")).toContain(" idle · ember · aurel/board · unverified · ctx 12% · ? help ");
	});

	it("never overlaps the placeholder and the cursor", () => {
		const card = makePrompt({ text: "", focused: true });
		const lines = card.render(80);
		const input = lines[2] ?? "";
		const cursorIndex = input.indexOf("\x1b_pi:c\x07");
		expect(cursorIndex).toBeGreaterThanOrEqual(0);
		const placeholderIndex = input.indexOf("ask aurel to read, change, or explain your code");
		expect(placeholderIndex).toBeGreaterThan(cursorIndex);
		const cursorColumn = visibleWidth(input.slice(0, cursorIndex));
		const placeholderColumn = visibleWidth(input.slice(0, placeholderIndex));
		expect(cursorColumn).toBe(3);
		expect(placeholderColumn).toBeGreaterThanOrEqual(cursorColumn + 1);
		const placeholderCells = parseAnsi(input).cells.slice(placeholderColumn, placeholderColumn + 10);
		expect(placeholderCells.every((cell) => cell.bg === "#12141b")).toBe(true);
	});

	it("shows a braille spinner and elapsed time in amber while busy", () => {
		const card = makePrompt({ text: "working on it", state: "working", elapsed: "0:12", spinnerFrame: 2 });
		const lines = card.render(120);
		expect(lines).toHaveLength(5);
		const bottom = lines[4] ?? "";
		expect(strip(bottom)).toContain("⠹ working 0:12 · ember · aurel/board · unverified · ctx 12% · ? help");
		const cells = parseAnsi(bottom).cells;
		const spinner = cells.find((cell) => cell.char === "⠹");
		expect(spinner?.fg).toBe("#f0b45f");
	});
});

describe("pickers", () => {
	const pickers: Array<{ title: string; items: AurelPanelItem[]; index: number }> = [
		{ title: MENU_STRINGS.titles.commands, items: commands(), index: 1 },
		{ title: MENU_STRINGS.titles.models, items: models(), index: 2 },
		{ title: MENU_STRINGS.titles.themes, items: themes(), index: 0 },
	];

	it("fills the selected row with selection background and amber text", () => {
		for (const picker of pickers) {
			const panel = makePanel(picker.title, picker.items, picker.index);
			for (const width of [64, 72]) {
				const lines = panel.render(width);
				for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
				const item = picker.items[picker.index]!;
				const selectedLine = lines.find((line) => strip(line).includes(`› ${item.name}`));
				expect(selectedLine).toBeDefined();
				const { cells } = parseAnsi(selectedLine ?? "");
				expect(cells).toHaveLength(width);
				const selectedCells = cells.filter((cell) => cell.bg === "#2a2416");
				// The full inner row is filled.
				expect(selectedCells.length).toBe(width - 2);
				const marker = cells.find((cell) => cell.char === "›");
				expect(marker?.fg).toBe("#f0b45f");
				expect(marker?.bg).toBe("#2a2416");
				const nameStart = cells.findIndex(
					(cell, index) =>
						cells
							.slice(index, index + item.name.length)
							.map((entry) => entry.char)
							.join("") === item.name && cell.bg === "#2a2416",
				);
				expect(nameStart).toBeGreaterThanOrEqual(0);
				for (let i = 0; i < item.name.length; i++) expect(cells[nameStart + i]?.fg).toBe("#f0b45f");
				if (item.hint) {
					const hintStart = cells.findIndex(
						(cell, index) =>
							cells
								.slice(index, index + item.hint!.length)
								.map((entry) => entry.char)
								.join("") === item.hint && cell.bg === "#2a2416",
					);
					expect(hintStart).toBeGreaterThanOrEqual(0);
					expect(cells[hintStart]?.fg).toBe("#f0b45f");
				}
			}
		}
	});

	it("shows scroll indicators inside the border when the list exceeds the visible window", () => {
		const items = Array.from({ length: 10 }, (_, index) => ({
			name: `model-${index + 1}`,
			description: "test",
			hint: "enter",
		}));
		const panel = new AurelPanel({ title: MENU_STRINGS.titles.models, items, selectedIndex: 5, maxVisible: 6 });
		const lines = panel.render(64);
		const text = lines.map((line) => strip(line)).join("\n");
		expect(text).toContain("↑ 2 more");
		expect(text).toContain("↓ 2 more");
		for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(64);
	});
});

describe("transcript components", () => {
	it("caps result cards at 8 lines with a more row and aligns inside the transcript", () => {
		const lines = Array.from({ length: 14 }, (_, index) => `line ${index + 1}`);
		const card = new AurelResultCard({ title: "result · read_file", lines, lineCount: 14 });
		for (const width of [80, 120, 190]) {
			const rendered = card.render(width);
			expect(rendered).toHaveLength(1 + 8 + 1 + 1);
			for (const line of rendered) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
			expect(strip(rendered[0] ?? "")).toContain("result · read_file");
			expect(strip(rendered[0] ?? "")).toContain("14 lines · ctrl+o");
			expect(strip(rendered[rendered.length - 2] ?? "")).toContain("… 6 more lines");
		}
	});

	it("shows the pass count in the verify title and time plus check command under the criteria", () => {
		const passLines = new AurelVerifyCard(sampleVerdictPass).render(120).map((line) => strip(line));
		expect(passLines[0]).toContain("verify   VERIFIED");
		expect(passLines[0]).toContain("2/2 passed");
		expect(passLines[0]).not.toContain("· ─");
		expect(passLines).toContain("▌  passed at 21:14:05 UTC · check: npx vitest run test/aurel-workflow.test.ts");

		const partial: VerificationVerdict = {
			verdict: "PARTIAL",
			timestamp: "2026-12-20T21:20:41.000Z",
			commands: ["node check.mjs"],
			criteria: [
				{ id: "C1", statement: "first", result: "PASS", evidence: "ok" },
				{ id: "C2", statement: "second", result: "FAIL", evidence: "no" },
			],
			gaps: ["second fails"],
		};
		const failLines = new AurelVerifyCard(partial).render(120).map((line) => strip(line));
		expect(failLines[0]).toContain("verify   PARTIAL");
		expect(failLines[0]).toContain("1 of 2 failed");
		expect(failLines[0]).not.toContain("· ─");
		expect(failLines).toContain("▌  checked at 21:20:41 UTC · check: node check.mjs");
	});

	it("renders errors as a red bordered card", () => {
		const lines = new AurelErrorCard("build failed: prompt.ts:42").render(100);
		expect(strip(lines[0] ?? "")).toContain("error");
		for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(100);
		const cells = parseAnsi(lines[0] ?? "").cells;
		expect(cells.some((cell) => cell.fg === "#f0727f")).toBe(true);
	});

	it("renders tool lines, notices, markdown and diff without exceeding width", () => {
		const blocks: Component[] = [
			new AurelUserMessage("read src/main.rs"),
			new AurelAssistantMessage([
				{ kind: "thinking", text: "check the entry point first" },
				{
					kind: "text",
					text: "## entry\nUse `fn main()` in **src/main.rs**.\n\n> reads before it writes\n\n- one\n- two\n\nSee [docs](https://example.invalid).",
				},
			]),
			new AurelToolLine({ toolName: "read_file", arg: "src/main.rs", status: "done" }),
			new AurelDiff(formatAurelDiff(["let quiet = false;"], ["let quiet = true;", "let ember = true;"])),
			new AurelNotice("one dim line, no box"),
		];
		for (const width of [80, 120, 190]) {
			for (const block of blocks) {
				const lines = block.render(width);
				for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
				for (const line of lines) {
					const { cells, spans } = parseAnsi(line);
					expect(spans.reduce((sum, span) => sum + (span.end - span.start), 0)).toBe(cells.length);
				}
			}
		}
		const tool = strip(blocks[2]!.render(80)[0] ?? "");
		expect(tool).toContain("▌ ✓ read_file  src/main.rs");
		expect(tool.endsWith("done")).toBe(true);
		const assistant = blocks[1]!.render(80).map((line) => strip(line));
		const heading = assistant.find((line) => line.startsWith("▌ ▌"));
		expect(heading).toBeDefined();
		expect(heading).not.toContain("#");
		expect(heading?.startsWith("▌ ▌ entry")).toBe(true);
		const linkIndex = assistant.findIndex((line) => line.includes("See docs"));
		expect(assistant[linkIndex + 1]).toBe("▌   https://example.invalid");
		// Tool line, result card, diff card and notice all align at rail + 2.
		for (const block of blocks.slice(2)) {
			const line = strip(block.render(80)[0] ?? "");
			expect(visibleWidth(line.slice(0, 2))).toBe(2);
			expect(line.startsWith("▌ ")).toBe(true);
			if (!line.startsWith("▌ ✓") && !line.startsWith("▌ one")) expect(line.slice(2).startsWith("─")).toBe(true);
		}
	});

	it("renders the welcome hero with the tagline and three suggestion chips", () => {
		const lines = new AurelWelcome({ project: "aurel-pi", branch: "main", model: "claude-sonnet-4" }).render(100);
		const text = lines.map((line) => strip(line)).join("\n");
		expect(text).toContain("point it at your code. it reads before it writes.");
		expect(text).toContain("aurel-pi · main · claude-sonnet-4");
		expect((text.match(/│/g) ?? []).length).toBe(6);
		for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(100);
	});

	it("renders the first-start notice as one dim notice line in the theme", () => {
		initTheme("ember");
		const notice = new AurelNotice(NOTICE_STRINGS.noProjectFile);
		const raw = notice.render(100).join("\n");
		const text = strip(raw);
		expect(text).toContain("this folder has no AUREL.md. run `aurel init`, or press i to make one.");
		expect(text.startsWith("▌ ")).toBe(true);
		expect(raw).toContain(theme.fg("dim", NOTICE_STRINGS.noProjectFile));
		for (const line of notice.render(40)) expect(visibleWidth(line)).toBeLessThanOrEqual(40);
	});

	it("renders the single-row wordmark and centers one row of three chips at 120 and up", () => {
		const wide = new AurelWelcome(
			{ project: "aurel-pi", branch: "main", model: "sonnet-4" },
			{ availableRows: 33, terminalWidth: 120 },
		).render(108);
		expect(wide.slice(0, 12).every((line) => strip(line) === "")).toBe(true);
		const content = wide.slice(12);
		expect(content).toHaveLength(8);
		const wordmark = strip(content[0] ?? "").trim();
		expect(wordmark).toBe("a u r e l");
		const wordmarkCells = parseAnsi(content[0] ?? "").cells.filter((cell) => cell.char !== " ");
		expect(wordmarkCells.length).toBe(5);
		expect(wordmarkCells.every((cell) => cell.fg === "#f0b45f" && cell.bold)).toBe(true);
		expect(strip(content[1] ?? "")).toBe("");
		expect(strip(content[2] ?? "").trim()).toBe("point it at your code. it reads before it writes.");
		expect(strip(content[3] ?? "").trim()).toBe("aurel-pi · main · sonnet-4");
		expect(strip(content[4] ?? "")).toBe("");
		const chipRows = content.slice(5);
		expect(chipRows).toHaveLength(3);
		for (const row of chipRows) expect(strip(row).trim()).toHaveLength(106);
		const top = strip(chipRows[0] ?? "").trim();
		expect((top.match(/┌/g) ?? []).length).toBe(3);
		expect((top.match(/┐/g) ?? []).length).toBe(3);
		const middle = strip(chipRows[1] ?? "").trim();
		expect((middle.match(/│/g) ?? []).length).toBe(6);
		const bottom = strip(chipRows[2] ?? "").trim();
		expect((bottom.match(/└/g) ?? []).length).toBe(3);
		const topCells = parseAnsi(chipRows[0] ?? "").cells;
		const corners = topCells.filter((cell) => cell.char === "┌");
		expect(corners).toHaveLength(3);
		expect(corners[0]?.fg).toBe("#f0b45f");
		expect(corners[1]?.fg).toBe("#262a36");
		expect(corners[2]?.fg).toBe("#262a36");
		expect(corners[1]?.char ? topCells.indexOf(corners[1]) - topCells.indexOf(corners[0]!) : 0).toBe(36);

		const narrow = new AurelWelcome(
			{ project: "aurel-pi", branch: "main", model: "sonnet-4" },
			{ availableRows: 33, terminalWidth: 80 },
		).render(72);
		expect(narrow.slice(0, 9).every((line) => strip(line) === "")).toBe(true);
		const stacked = narrow.slice(9);
		expect(stacked).toHaveLength(14);
		const stackedChips = stacked.slice(5);
		for (let index = 0; index < 3; index++) {
			const chip = stackedChips.slice(index * 3, index * 3 + 3).map((line) => strip(line).trim());
			expect(chip[0]).toMatch(/^┌─+┐$/);
			expect(chip[1]).toMatch(/^│ .+ │$/);
			expect(chip[2]).toMatch(/^└─+┘$/);
			for (const line of chip) expect(visibleWidth(line)).toBe(34);
		}
	});
});

describe("full screens through the real renderer", () => {
	it("keeps every line inside the width and never overlaps spans", async () => {
		for (const [width, height] of [
			[80, 24],
			[120, 40],
			[190, 50],
		] as const) {
			for (const scene of scenarios()) {
				const { text, ansi } = await renderScene(scene, width, height);
				expect(ansi.length).toBeLessThanOrEqual(height);
				expect(text.length).toBeLessThanOrEqual(height);
				expect(ansi.join("\n")).toMatch(/\x1b\[(38|48);2;\d+;\d+;\d+m/);
				for (const line of ansi) {
					expect(visibleWidth(line)).toBeLessThanOrEqual(width);
					const { cells, spans } = parseAnsi(line);
					expect(spans.reduce((sum, span) => sum + (span.end - span.start), 0)).toBe(cells.length);
					for (let i = 1; i < spans.length; i++) expect(spans[i]!.start).toBe(spans[i - 1]!.end);
				}
				for (const line of text) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
			}
		}
	});

	it("centers the transcript at a 108-column cap", async () => {
		initTheme("ember");
		const terminal = new TestTerminal(190, 50);
		const ui = new TuiAltScreen(terminal, false, undefined, { mouse: false, copyOnSelect: false });
		const container = new Container();
		container.addChild(new AurelNotice("centered?"));
		const layout = createAurelLayout({
			rail: new AurelTopRail({ data: () => railData }),
			document: container,
			prompt: makePrompt(),
		});
		ui.setLayoutRoot(layout.root);
		ui.start();
		try {
			await terminal.waitForRender();
			ui.renderNow(true);
			await terminal.waitForRender();
			const line = ui.getScreenLines().find((entry) => strip(entry).includes("centered?"));
			expect(line).toBeDefined();
			const column = visibleWidth((line ?? "").slice(0, (line ?? "").indexOf("centered?")));
			expect(column).toBe(Math.floor((190 - 108) / 2) + 2);
		} finally {
			ui.stop();
		}
	});
});

describe("snapshot harness output", () => {
	const scenes = [
		"welcome",
		"active-turn",
		"long-result",
		"permission",
		"approval",
		"plan",
		"scope",
		"plan-card",
		"verify-pass",
		"verify-fail",
		"goal",
		"brakes",
		"unproven",
		"self",
		"rewind",
		"race",
		"learn",
		"notes",
		"brain",
		"explain",
		"review",
		"schedule",
		"watch",
		"multi",
		"replay",
		"proof",
		"update",
		"update-prompt",
		"update-up-to-date",
		"error",
		"setup",
		"setup-connected",
		"help",
		"esc-cleared",
		"ctrl-c",
		"slash-complete",
		"result-expanded",
		"slash-menu",
		"model-picker",
		"theme-picker",
	];
	it("writes plain text and truecolor ANSI frames for every size and screen", () => {
		for (const [width, height] of [
			[80, 24],
			[120, 40],
			[190, 50],
		] as const) {
			for (const scene of scenes) {
				const base = join(SNAPSHOT_DIR, `${width}x${height}-${scene}`);
				expect(existsSync(`${base}.txt`), `${base}.txt`).toBe(true);
				expect(existsSync(`${base}.ansi`), `${base}.ansi`).toBe(true);
				const ansi = readFileSync(`${base}.ansi`, "utf8");
				expect(ansi).toMatch(/\x1b\[(38|48);2;\d+;\d+;\d+m/);
				const ansiLines = ansi.split(/\r?\n/).filter((line) => line.length > 0);
				expect(ansiLines.length).toBeLessThanOrEqual(height);
				for (const line of ansiLines) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
			}
		}
		expect(existsSync(join(SNAPSHOT_DIR, "init.txt"))).toBe(true);
	});
});
