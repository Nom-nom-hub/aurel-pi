/**
 * Render AUREL screens through the real pi-tui alt-screen renderer and write
 * plain text and raw truecolor ANSI frames to docs/ui-snapshots/.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Component, Container, getCapabilities, setCapabilities, TuiAltScreen } from "@earendil-works/pi-tui";
import { VirtualTerminal } from "../../tui/test/virtual-terminal.ts";
import {
	AurelAssistantMessage,
	AurelDiff,
	AurelErrorCard,
	AurelNotice,
	AurelPanel,
	type AurelPanelItem,
	AurelPlanCard,
	AurelPromptCard,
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
} from "../src/modes/interactive/aurel/index.ts";
import type { TaskPlan, TaskScope, VerificationVerdict } from "../src/aurel/workflow.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const OUT_DIR = join(ROOT, "docs", "ui-snapshots");
const SIZES = [
	[80, 24],
	[120, 40],
	[190, 50],
] as const;

class RecordingTerminal extends VirtualTerminal {
	readonly writes: string[] = [];
	override write(data: string): void {
		this.writes.push(data);
		super.write(data);
	}
}

const railData = {
	version: "0.1.0",
	project: "aurel-pi",
	branch: "main",
	model: "sonnet-4",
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

function makeDocument(components: Component[]): Container {
	const container = new Container();
	for (const component of components) container.addChild(component);
	return container;
}

function makePrompt(options: { text?: string; state?: typeof promptData.state; elapsed?: string; spinnerFrame?: number; focused?: boolean; verification?: typeof promptData.verification | "verified" | "stale" } = {}): AurelPromptCard {
	return new AurelPromptCard({
		text: options.text ?? "",
		focused: options.focused ?? false,
		data: () => ({
			...promptData,
			state: options.state ?? "idle",
			verification: options.verification ?? "unverified",
			busyElapsed: options.elapsed,
			spinnerFrame: options.spinnerFrame,
		}),
	});
}

function commandItems(): AurelPanelItem[] {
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

function modelItems(): AurelPanelItem[] {
	return [
		{ name: "claude-sonnet-4", description: "anthropic", hint: "current" },
		{ name: "claude-opus-4", description: "anthropic", hint: "reasoning" },
		{ name: "gpt-5.2-codex", description: "openai", hint: "reasoning" },
		{ name: "gemini-2.5-pro", description: "google", hint: "reasoning" },
		{ name: "qwen3-coder", description: "local", hint: "local" },
		{ name: "glm-4.6", description: "openrouter", hint: "cheap" },
	];
}

function themeItems(): AurelPanelItem[] {
	return [
		{ name: "ember", description: "warm amber on deep ink", hint: "current" },
		{ name: "graphite", description: "neutral dark", hint: "dark" },
		{ name: "parchment", description: "warm paper", hint: "light" },
	];
}

type Scenario = {
	name: string;
	build: (width: number, height: number) => { document: Component[]; prompt: AurelPromptCard; panel?: Component };
};

const longOutput = Array.from({ length: 14 }, (_, index) => `src/core/engine.ts:${index + 41}  const value${index + 1} = readCell(context);`);

const scenarios: Scenario[] = [
	{
		name: "welcome",
		build: (_width, height) => ({
			document: [
				new AurelWelcome(
					{ project: "aurel-pi", branch: "main", model: "sonnet-4" },
					{ availableRows: () => height - 2 - 5, wordmark: "a" },
				),
			],
			prompt: makePrompt(),
		}),
	},
	{
		name: "welcome-hero-a",
		build: (_width, height) => ({
			document: [
				new AurelWelcome(
					{ project: "aurel-pi", branch: "main", model: "sonnet-4" },
					{ availableRows: () => height - 2 - 5, wordmark: "a" },
				),
			],
			prompt: makePrompt(),
		}),
	},
	{
		name: "welcome-hero-b",
		build: (_width, height) => ({
			document: [
				new AurelWelcome(
					{ project: "aurel-pi", branch: "main", model: "sonnet-4" },
					{ availableRows: () => height - 2 - 5, wordmark: "b" },
				),
			],
			prompt: makePrompt(),
		}),
	},
	{
		name: "active-turn",
		build: () => ({
			document: [
				new AurelUserMessage("read src/main.rs and show me the entry point"),
				new AurelAssistantMessage([
					{ kind: "thinking", text: "Find the main function, then read the surrounding lines before writing anything." },
					{
						kind: "text",
						text: "## entry point\nThe entry point is `fn main()` in **src/main.rs**.\n\n> it parses the arguments, then starts the agent loop.\n\n- arguments are checked first\n- configuration loads before the session\n\nSee [the loader](https://example.invalid/loader) for details.",
					},
				]),
				new AurelToolLine({ toolName: "read_file", arg: "src/main.rs", status: "done" }),
				new AurelResultCard({
					title: "result · read_file",
					lines: ["1  fn main() -> Result<()> {", "2      let args = Args::parse()?;", "3      run(args)", "4  }"],
					lineCount: 4,
				}),
				new AurelDiff(formatAurelDiff(["let quiet = false;"], ["let quiet = true;", "let ember = Theme::default();"])),
			],
			prompt: makePrompt({ state: "working", elapsed: "0:12", spinnerFrame: 2 }),
		}),
	},
	{
		name: "long-result",
		build: () => ({
			document: [
				new AurelUserMessage("scan the engine for read sites"),
				new AurelToolLine({ toolName: "grep", arg: "readCell", status: "done" }),
				new AurelResultCard({ title: "result · grep", lines: longOutput, lineCount: longOutput.length }),
				new AurelNotice("result is capped at 8 lines. ctrl+o opens the full card."),
			],
			prompt: makePrompt(),
		}),
	},
	{
		name: "permission",
		build: () => ({
			document: [new AurelUserMessage("run the focused tests"), new AurelToolLine({ toolName: "bash", arg: "npm run test -- ui", status: "working" })],
			prompt: makePrompt({ state: "waiting", focused: false }),
			panel: createPermissionCard("bash", "npm run test -- ui\nin /work/aurel-pi"),
		}),
	},
	{
		name: "plan",
		build: () => ({
			document: [new AurelUserMessage("move the prompt card to a five-row layout")],
			prompt: makePrompt({ state: "waiting" }),
			panel: createPlanCard("1. add the grid helpers\n2. build the prompt card\n3. wire the status strip\n4. render snapshots and tests"),
		}),
	},
	{
		name: "scope",
		build: () => ({
			document: [new AurelUserMessage("add the lead and verifier workflow to the interactive shell"), new AurelScopeCard(sampleScope)],
			prompt: makePrompt({ state: "waiting" }),
		}),
	},
	{
		name: "plan-card",
		build: () => ({
			document: [new AurelUserMessage("plan the lead and verifier workflow"), new AurelPlanCard(samplePlan)],
			prompt: makePrompt({ state: "waiting" }),
		}),
	},
	{
		name: "verify-pass",
		build: () => ({
			document: [new AurelUserMessage("verify the lead and verifier workflow"), new AurelVerifyCard(sampleVerdictPass)],
			prompt: makePrompt({ verification: "verified" }),
		}),
	},
	{
		name: "verify-fail",
		build: () => ({
			document: [new AurelUserMessage("verify the lead and verifier workflow"), new AurelVerifyCard(sampleVerdictFail)],
			prompt: makePrompt({ state: "error", verification: "stale" }),
		}),
	},
	{
		name: "error",
		build: () => ({
			document: [
				new AurelUserMessage("run the build"),
				new AurelErrorCard("build failed: src/ui/prompt.ts:42: unused binding `fit`\nsee the compiler output above."),
			],
			prompt: makePrompt({ state: "error" }),
		}),
	},
	{
		name: "slash-menu",
		build: (_width, height) => ({
			document: [
				new AurelWelcome(
					{ project: "aurel-pi", branch: "main", model: "sonnet-4" },
					{ availableRows: () => height - 2 - 5 - 12 },
				),
				new AurelNotice("welcome back. session restored."),
			],
			prompt: makePrompt({ text: "/" }),
			panel: new AurelPanel({ title: MENU_STRINGS.titles.commands, items: commandItems(), selectedIndex: 1 }),
		}),
	},
	{
		name: "model-picker",
		build: () => ({
			document: [new AurelNotice("choose a model for this session.")],
			prompt: makePrompt(),
			panel: new AurelPanel({ title: MENU_STRINGS.titles.models, items: modelItems(), selectedIndex: 0 }),
		}),
	},
	{
		name: "theme-picker",
		build: () => ({
			document: [new AurelNotice("preview follows the selected row.")],
			prompt: makePrompt(),
			panel: new AurelPanel({ title: MENU_STRINGS.titles.themes, items: themeItems(), selectedIndex: 0 }),
		}),
	},
];

async function renderScenario(scenario: Scenario, width: number, height: number): Promise<{ text: string; ansi: string }> {
	initTheme("ember");
	const terminal = new RecordingTerminal(width, height);
	const ui = new TuiAltScreen(terminal, false, undefined, { mouse: false, copyOnSelect: false });
	const parts = scenario.build(width, height);
	const rail = new AurelTopRail({ data: () => railData });
	const layout = createAurelLayout({
		rail,
		document: makeDocument(parts.document),
		prompt: parts.prompt,
		panel: parts.panel,
	});
	ui.setLayoutRoot(layout.root);
	ui.start();
	try {
		await terminal.waitForRender();
		ui.renderNow(true);
		await terminal.waitForRender();
		const viewport = terminal.getViewport();
		const text = viewport.map((line) => line.replace(/\s+$/g, "")).join("\n");
		const ansiLines = ui.getScreenLines().map((line) => line.replace(/\x1b_pi:c\x07/g, ""));
		while (ansiLines.length < height) ansiLines.push("");
		const ansi = `${ansiLines.slice(0, height).join("\n")}\x1b[0m\n`;
		return { text, ansi };
	} finally {
		ui.stop();
	}
}

async function main(): Promise<void> {
	const caps = getCapabilities();
	setCapabilities({ ...caps, trueColor: true });
	process.env.COLORTERM = "truecolor";
	mkdirSync(OUT_DIR, { recursive: true });
	let written = 0;
	for (const [width, height] of SIZES) {
		for (const scenario of scenarios) {
			const frame = await renderScenario(scenario, width, height);
			const base = join(OUT_DIR, `${width}x${height}-${scenario.name}`);
			writeFileSync(`${base}.txt`, `${frame.text}\n`, "utf8");
			writeFileSync(`${base}.ansi`, frame.ansi, "utf8");
			written += 2;
		}
	}
	console.log(`wrote ${written} snapshot files to ${OUT_DIR}`);
}

await main();
