/**
 * Render AUREL screens through the real pi-tui alt-screen renderer and write
 * plain text and raw truecolor ANSI frames to docs/ui-snapshots/.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Component, Container, getCapabilities, setCapabilities, Spacer, TuiAltScreen, visibleWidth } from "@earendil-works/pi-tui";
import { VirtualTerminal } from "../../tui/test/virtual-terminal.ts";
import {
	AurelApprovalCard,
	AurelAssistantMessage,
	AurelBrainCard,
	AurelExplainCard,
	AurelMultiRepoCard,
	AurelReviewCard,
	AurelRunCard,
	AurelScheduleCard,
	AurelWatchCard,
	AurelDiff,
	AurelErrorCard,
	AurelGoalCard,
	AurelHelpCard,
	AurelNotesCard,
	AurelNotice,
	AurelPanel,
	type AurelPanelItem,
	AurelPlanCard,
	AurelPromptCard,
	AurelResultCard,
	AurelScopeCard,
	AurelSetupCard,
	AurelToolLine,
	AurelTopRail,
	type AurelRailState,
	AurelUserMessage,
	AurelVerifyCard,
	AurelWelcome,
	AurelProofCard,
	AurelRaceCard,
	AurelRewindCard,
	AurelSelfCard,
	AurelSkillCard,
	AurelUpdateCard,
	APPROVAL_STRINGS,
	createAurelLayout,
	createPermissionCard,
	createPlanCard,
	formatAurelDiff,
	MENU_STRINGS,
} from "../src/modes/interactive/aurel/index.ts";
import { SETUP_PROVIDERS } from "../src/aurel/setup.ts";
import type { TaskPlan, TaskScope, VerificationVerdict } from "../src/aurel/workflow.ts";
import { SETUP_STRINGS } from "../src/modes/interactive/aurel/strings/setup.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const OUT_DIR = join(ROOT, "docs", "ui-snapshots");
const SCREENSHOT_DIR = join(ROOT, "docs", "screenshots");
const SCREENSHOT_SCENES = new Set(["welcome", "active-turn", "verify-pass", "verify-fail", "setup", "setup-connected", "help", "self", "rewind", "race", "learn", "notes", "brain", "explain", "review", "schedule", "watch", "multi", "replay", "goal", "brakes", "unproven", "update", "update-prompt"]);
const SCREENSHOT_FRAMES = [
	{ scene: "welcome", width: 190, height: 50 },
	{ scene: "verify-pass", width: 190, height: 50 },
	{ scene: "active-turn", width: 80, height: 24 },
	{ scene: "help", width: 80, height: 24 },
] as const;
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

function makePrompt(options: {
	text?: string;
	state?: typeof promptData.state;
	elapsed?: string;
	spinnerFrame?: number;
	focused?: boolean;
	verification?: typeof promptData.verification | "verified" | "stale";
	setupNeeded?: boolean;
	maskInput?: boolean;
	placeholder?: string;
	brakeStatus?: string;
} = {}): AurelPromptCard {
	return new AurelPromptCard({
		text: options.text ?? "",
		focused: options.focused ?? false,
		data: () => ({
			...promptData,
			state: options.state ?? "idle",
			verification: options.verification ?? "unverified",
			busyElapsed: options.elapsed,
			spinnerFrame: options.spinnerFrame,
			setupNeeded: options.setupNeeded,
			maskInput: options.maskInput,
			...(options.placeholder ? { placeholder: options.placeholder } : {}),
			...(options.brakeStatus ? { brakeStatus: options.brakeStatus } : {}),
		}),
	});
}

function commandItems(): AurelPanelItem[] {
	return [
		{ name: "scope", description: "write or edit the task scope", hint: "enter", group: "workflow" },
		{ name: "plan", description: "order steps and map criteria", hint: "enter", group: "workflow" },
		{ name: "verify", description: "run the independent verifier", hint: "enter", group: "workflow" },
		{ name: "setup", description: "connect a model provider and save its key", hint: "enter", group: "session" },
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


const sampleSelf = {
	root: "/home/teck/.aurel/self",
	tools: [
		{
			name: "word_count",
			description: "Count words in the arguments",
			usage: "word_count one two three",
			runtime: "node" as const,
			file: "/home/teck/.aurel/self/tools/word_count.mjs",
			check: "node {tool} hello world",
			reason: "count words without a shell pipeline",
			createdAt: "2026-12-20T19:40:00.000Z",
			scope: "user" as const,
		},
	],
	skills: [
		{
			slug: "publish-a-next-js-site-on-pages",
			title: "Publish a Next.js site on Pages",
			description: "Static export and upload",
			body: "1. Configure output: export.\n2. Run the build.\n3. Publish the output folder.",
			file: "/home/teck/.aurel/self/skills/publish-a-next-js-site-on-pages.md",
			reason: "learned the hard way",
			createdAt: "2026-12-20T19:52:00.000Z",
			scope: "user" as const,
		},
	],
	edits: [
		{
			id: "edit-m4k2-a1b2",
			target: "system-prompt",
			before: "Keep replies short.",
			after: "Keep replies short and concrete.",
			reason: "shorter replies were vague",
			status: "applied" as const,
			createdAt: "2026-12-20T20:02:00.000Z",
			decidedAt: "2026-12-20T20:03:00.000Z",
		},
		{
			id: "edit-m4k3-c3d4",
			target: "system-prompt",
			before: "Be concise in your responses",
			after: "Be concise and name the file you changed",
			reason: "make proof easy to find",
			status: "proposed" as const,
			createdAt: "2026-12-20T20:06:00.000Z",
		},
	],
	log: [
		{ time: "2026-12-20T19:40:00.000Z", action: "added tool", name: "word_count", reason: "count words without a shell pipeline", line: "2026-12-20T19:40:00.000Z added tool word_count | count words without a shell pipeline" },
		{ time: "2026-12-20T20:02:00.000Z", action: "proposed edit", name: "edit-m4k2-a1b2", reason: "shorter replies were vague", line: "2026-12-20T20:02:00.000Z proposed edit edit-m4k2-a1b2 | shorter replies were vague" },
	],
};

const sampleGoal = {
	goal: "add retries to the fetch client",
	startedAt: "2026-12-20T22:00:00.000Z",
	endedAt: "2026-12-20T22:08:00.000Z",
	status: "stopped" as const,
	stopReason: "step failed after one fix attempt",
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

const sampleRewind = [
	{ id: 1, timestamp: "2026-12-20T20:10:00.000Z", tool: "write", path: "/work/aurel-pi/src/note.ts", displayPath: "src/note.ts", existedBefore: false, before: null, after: "export const note = 1;\n", diff: "--- /dev/null\n+++ b/src/note.ts\n+export const note = 1;" },
	{ id: 2, timestamp: "2026-12-20T20:12:00.000Z", tool: "edit", path: "/work/aurel-pi/src/note.ts", displayPath: "src/note.ts", existedBefore: true, before: "export const note = 1;\n", after: "export const note = 2;\n", diff: "--- a/src/note.ts\n+++ b/src/note.ts\n-export const note = 1;\n+export const note = 2;", proof: { command: "npm test", exitCode: 0, passed: true, output: "12 passed", at: "2026-12-20T20:12:30.000Z" } },
	{ id: 3, timestamp: "2026-12-20T20:13:00.000Z", tool: "commit", kind: "commit" as const, path: "/work/aurel-pi", displayPath: "commit a1b2c3d4e5 · goal: step 1 - note fix", existedBefore: true, before: null, after: null, diff: "" },
	{ id: 4, timestamp: "2026-12-20T20:14:00.000Z", tool: "self_add_tool", path: "/home/teck/.aurel/self/tools/word_count.mjs", displayPath: "~/.aurel/self/tools/word_count.mjs", existedBefore: false, before: null, after: "const text = ...", diff: "--- /dev/null\n+++ b/~/.aurel/self/tools/word_count.mjs\n+const text = ..." },
];

const sampleSkill = {
	slug: "add-retry-backoff",
	title: "Add retry backoff",
	description: "How to add retries to the fetch client",
	body: "## When to use\n\nA task touches the fetch client retry path.\n\n## Exact steps\n\n1. Edit `src/fetch.ts` (edit)\n\n   ```diff\n   -const retry = 1;\n   +const retry = 3;\n   ```\n\n## Proof\n\n- `npm test` -> exit 0 (passed)",
	file: "/home/teck/.aurel/self/skills/add-retry-backoff.md",
	reason: "learned from recent changes",
	createdAt: "2026-12-20T20:30:00.000Z",
	scope: "user" as const,
};

const sampleNotes = {
	path: "/work/aurel-pi/.aurel/notes.md",
	notes: [
		{ id: "note-1", text: "user prefers `const retry = 3;` over `const retry = 1;` in src/fetch.ts", createdAt: "2026-12-20T20:32:00.000Z", source: "src/fetch.ts · after step 2" },
		{ id: "note-2", text: "user prefers pnpm over npm", createdAt: "2026-12-20T20:35:00.000Z", source: "user added" },
	],
};

const sampleBrain = {
	version: 1 as const,
	project: "aurel-pi",
	root: "/work/aurel-pi",
	generatedAt: "2026-12-20T20:00:00.000Z",
	updatedAt: "2026-12-20T20:40:00.000Z",
	languages: { TypeScript: 412, Markdown: 28, JSON: 19 },
	entryPoints: ["src/cli.ts", "src/main.ts", "packages/coding-agent/src/main.ts"],
	keyFiles: ["package.json", "README.md", "CHANGELOG.md", "AUREL.md"],
	areas: [
		{ name: "auth", description: "login, sessions, and provider keys", files: ["src/auth/login.ts", "src/auth/session.ts"] },
		{ name: "routes", description: "HTTP and slash command routes", files: ["src/routes/index.ts", "src/core/slash-commands.ts"] },
		{ name: "data", description: "storage and migrations", files: ["src/data/store.ts", "src/data/migrate.ts"] },
	],
	testCommands: ["npm test"],
	filesIndexed: 459,
	truncated: false,
};

const sampleExplanation = {
	target: "src/auth/session.ts",
	kind: "file" as const,
	title: "src/auth/session.ts",
	language: "TypeScript",
	lines: 184,
	what: "Creates, reads, and expires login sessions for signed-in users.",
	parts: [
		{ kind: "function", name: "createSession", line: 24 },
		{ kind: "function", name: "verifySession", line: 58 },
		{ kind: "function", name: "revokeSession", line: 96 },
		{ kind: "type", name: "Session", line: 8 },
	],
	risks: [
		{ line: 63, text: "exec(`rm ${tokenPath}`)", why: "runs an external command; pass fixed arguments and check input" },
	],
	truncated: false,
};

const sampleReview = {
	cwd: "/work/aurel-pi",
	reviewedAt: "2026-12-20T20:42:00.000Z",
	base: "HEAD",
	files: ["src/auth/session.ts", "src/auth/session.test.ts"],
	findings: [
		{
			severity: "blocker" as const,
			kind: "secret" as const,
			title: "hardcoded API key",
			detail: "Move the key to an environment variable or secret store.",
			file: "src/auth/session.ts",
			line: 18,
		},
		{
			severity: "warning" as const,
			kind: "bug" as const,
			title: "empty catch hides errors",
			detail: "Handle the error or record why it is safe to ignore.",
			file: "src/auth/session.ts",
			line: 44,
		},
	],
	blocked: true,
	summary: "2 findings (1 blocker, 1 warning) across 2 files. Commit is blocked until the blocker is fixed.",
	diff: "",
};

const sampleScheduleJob = {
	id: "job-1",
	task: "check for broken deps and run the tests",
	spec: { kind: "daily" as const, label: "nightly at 02:00", minuteOfDay: 120 },
	nextRunAt: "2026-12-21T02:00:00.000Z",
	createdAt: "2026-12-20T09:00:00.000Z",
	maxMinutes: 10,
	maxRunsPerDay: 3,
	lastRunAt: "2026-12-20T02:00:12.000Z",
	lastStatus: "success" as const,
	runs: [{ at: "2026-12-20T02:00:12.000Z", status: "success" as const, durationMs: 72000, summary: "tests passed" }],
};

const sampleWatchReport = {
	checkedAt: "2026-12-20T21:10:00.000Z",
	cwd: "/work/aurel-pi",
	mode: "ui" as const,
	status: "issues" as const,
	steps: ["opened app in headless browser (chromium) with a fresh temp profile; never touched open apps", "clicked mobile menu: failed - links stayed hidden", "clicked theme toggle: passed - colors changed across sections"],
	issues: ["mobile menu broke: links stayed hidden", "console error: TypeError: menu is undefined"],
	skipped: [],
	logs: ["TypeError: menu is undefined"],
	reportPath: "/work/aurel-pi/.aurel/watch-report.md",
};

const sampleMultiReport = {
	task: "add the pricing note to the server and the landing page together",
	startedAt: "2026-12-20T21:20:00.000Z",
	endedAt: "2026-12-20T21:24:10.000Z",
	cwd: "/work/aurel-pi",
	secondFolder: "/work/landing",
	ok: true,
	folders: [
		{
			folder: "/work/aurel-pi",
			role: "current" as const,
			task: "add the pricing note",
			verifyCommand: "npm run verify",
			verify: { command: "npm run verify", exitCode: 0, output: "tsc ok", passed: true },
			agentExit: 0,
			ok: true,
			summary: "added the pricing note to the API response",
		},
		{
			folder: "/work/landing",
			role: "second" as const,
			task: "add the pricing note",
			verifyCommand: "npm test",
			verify: { command: "npm test", exitCode: 0, output: "12 passed", passed: true },
			agentExit: 0,
			ok: true,
			summary: "updated the pricing card on the landing page",
		},
	],
	reportPath: "/work/aurel-pi/.aurel/multi-report.md",
};

const sampleRunExport = {
	format: "aurel-run" as const,
	version: 1 as const,
	exportedAt: "2026-12-20T21:30:00.000Z",
	sessionId: "session-4f2a",
	name: "fix login redirect",
	cwd: "/work/aurel-pi",
	messages: [
		{ role: "user", content: "fix the login redirect loop" },
		{ role: "assistant", content: "Updated src/auth/session.ts and ran npm test." },
	],
	commands: [{ tool: "bash", command: "npm test", result: "Test Files 1 passed · Tests 18 passed", isError: false }],
	diffs: [{ path: "src/auth/session.ts", tool: "edit", diff: "-return redirect('/login')\n+return redirect(next)" }],
	proofs: { proof: { verified: true, verifyRuns: [{ command: "npm test", exitCode: 0, passed: true }] } as never },
	summary: { messages: 1, commands: 1, diffs: 1, hasProof: true },
};

const sampleRace = {
	task: "make the prompt card report the last verification",
	runId: "m4k9-x2z1",
	baseDir: "/work/aurel-pi/.aurel/race",
	startedAt: "2026-12-20T20:20:00.000Z",
	finishedAt: "2026-12-20T20:23:10.000Z",
	winner: "A" as const,
	winnerReason: "proof passed; B failed proof",
	loserDropped: true,
	keptCopyDir: "/work/aurel-pi/.aurel/race/m4k9-x2z1-a",
	verifyCommand: "npm test",
	contenders: [
		{
			id: "A" as const,
			label: "current",
			model: { provider: "anthropic", id: "claude-sonnet-4", name: "Claude Sonnet 4" },
			copyDir: "/work/aurel-pi/.aurel/race/m4k9-x2z1-a",
			durationMs: 142000,
			changes: { added: [], modified: ["src/modes/interactive/aurel/prompt.ts"], deleted: [] },
			testStatus: "passed" as const,
			verdict: "VERIFIED",
			proof: "npx vitest run test/aurel-workflow.test.ts -> 14 passed",
			cost: 0.18,
		},
		{
			id: "B" as const,
			label: "challenger",
			model: { provider: "openai", id: "gpt-5.2-codex", name: "GPT-5.2 Codex" },
			copyDir: "/work/aurel-pi/.aurel/race/m4k9-x2z1-b",
			durationMs: 188000,
			changes: { added: ["src/aurel/prompt-state.ts"], modified: ["src/modes/interactive/aurel/prompt.ts"], deleted: [] },
			testStatus: "failed" as const,
			verdict: "PARTIAL",
			proof: "npx vitest run test/aurel-workflow.test.ts -> 1 failed, 13 passed",
			cost: 0.09,
		},
	] as [any, any],
	warnings: [],
};

const sampleProof = {
	updatedAt: "2026-12-20T20:16:00.000Z",
	status: "verified" as const,
	command: "npx vitest run test/aurel-v020.test.ts",
	commandResult: "Test Files 1 passed (1) · Tests 13 passed (13)",
	commandExit: 0,
	file: "src/aurel/proof.ts",
	line: 70,
	verdict: "VERIFIED",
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
	build: (width: number, height: number) => {
		document: Component[];
		prompt: Component;
		panel?: Component;
		railState?: AurelRailState;
	};
};

const longOutput = Array.from({ length: 14 }, (_, index) => `src/core/engine.ts:${index + 41}  const value${index + 1} = readCell(context);`);

const scenarios: Scenario[] = [
	{
		name: "welcome",
		build: (width, height) => ({
			document: [
				new AurelWelcome(
					{ project: "aurel-pi", branch: "main", model: "sonnet-4" },
					{
						availableRows: () => height - 2 - 5 - 1,
						terminalWidth: width,
						lastCheck: { text: "last check passed 2 hours ago. nothing changed since.", tone: "success" },
					},
				),
			],
			prompt: makePrompt({ verification: "verified" }),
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
						text: "## entry point\nThe entry point is `fn main()` in **src/main.rs**.\n\n> it parses the arguments, then starts the agent loop.\n\n- arguments are checked first\n- configuration loads before the session",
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
		name: "approval",
		build: () => ({
			document: [
				new AurelUserMessage("delete the old build output"),
				new AurelToolLine({ toolName: "bash", arg: "rm -rf dist", status: "working" }),
			],
			prompt: new AurelApprovalCard({
				action: APPROVAL_STRINGS.actions["bash-delete"],
				target: "rm -rf /work/aurel-pi/dist",
			}),
			railState: "waiting",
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
		name: "setup",
		build: () => ({
			document: [new AurelSetupCard({ mode: "providers", providers: SETUP_PROVIDERS })],
			prompt: makePrompt({
				text: "sk-ant-example-key",
				focused: true,
				setupNeeded: true,
				maskInput: true,
				placeholder: SETUP_STRINGS.keyPlaceholder("anthropic", "ANTHROPIC_API_KEY"),
			}),
		}),
	},
	{
		name: "setup-connected",
		build: () => ({
			document: [
				new AurelSetupCard({ mode: "providers", providers: SETUP_PROVIDERS }),
				new AurelNotice(SETUP_STRINGS.connected("claude-opus-5-5")),
			],
			prompt: makePrompt(),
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
		name: "self",
		build: () => ({
			document: [new AurelUserMessage("/self"), new AurelSelfCard(sampleSelf)],
			prompt: makePrompt(),
		}),
	},
	{
		name: "rewind",
		build: () => ({
			document: [new AurelUserMessage("/rewind"), new AurelRewindCard(sampleRewind)],
			prompt: makePrompt(),
		}),
	},
	{
		name: "race",
		build: () => ({
			document: [new AurelUserMessage("/race make the prompt card report the last verification"), new AurelRaceCard(sampleRace)],
			prompt: makePrompt({ state: "waiting" }),
		}),
	},
	{
		name: "learn",
		build: () => ({
			document: [new AurelUserMessage("/learn add retry backoff"), new AurelSkillCard(sampleSkill)],
			prompt: makePrompt(),
		}),
	},
	{
		name: "notes",
		build: () => ({
			document: [new AurelUserMessage("/notes"), new AurelNotesCard(sampleNotes.path, sampleNotes.notes)],
			prompt: makePrompt(),
		}),
	},
	{
		name: "brain",
		build: () => ({
			document: [new AurelUserMessage("/brain"), new AurelBrainCard({ brain: sampleBrain })],
			prompt: makePrompt(),
		}),
	},
	{
		name: "explain",
		build: () => ({
			document: [new AurelUserMessage("/explain src/auth/session.ts"), new AurelExplainCard(sampleExplanation)],
			prompt: makePrompt(),
		}),
	},
	{
		name: "review",
		build: () => ({
			document: [new AurelUserMessage("/review"), new AurelReviewCard(sampleReview)],
			prompt: makePrompt(),
		}),
	},
	{
		name: "schedule",
		build: () => ({
			document: [new AurelUserMessage("/schedule list"), new AurelScheduleCard({ jobs: [sampleScheduleJob], enabled: true })],
			prompt: makePrompt(),
		}),
	},
	{
		name: "watch",
		build: () => ({
			document: [new AurelUserMessage("/watch"), new AurelWatchCard(sampleWatchReport)],
			prompt: makePrompt(),
		}),
	},
	{
		name: "multi",
		build: () => ({
			document: [new AurelUserMessage('/multi ../landing "add the pricing note"'), new AurelMultiRepoCard(sampleMultiReport)],
			prompt: makePrompt(),
		}),
	},
	{
		name: "replay",
		build: () => ({
			document: [
				new AurelUserMessage('/replay .aurel/runs/run-2026-12-20T21-30-00-000Z.json'),
				new AurelRunCard({ run: sampleRunExport, path: ".aurel/runs/run-2026-12-20T21-30-00-000Z.json", title: "replay" }),
			],
			prompt: makePrompt(),
		}),
	},
	{
		name: "goal",
		build: () => ({
			document: [new AurelUserMessage("/goal add retries to the fetch client"), new AurelGoalCard(sampleGoal)],
			prompt: makePrompt({ brakeStatus: "brakes 3/30 steps · 8/120m" }),
		}),
	},
	{
		name: "brakes",
		build: () => ({
			document: [
				new AurelUserMessage("refactor the retry layer"),
				new AurelNotice("brakes: token cap reached (100k/100k tok). stopped cleanly; work is kept. finished: work up to 3 steps. left: the rest of the run."),
			],
			prompt: makePrompt({ state: "working", elapsed: "4:12", brakeStatus: "brakes 3/30 steps · 4/120m · 100k/100k tok" }),
		}),
	},
	{
		name: "unproven",
		build: () => ({
			document: [
				new AurelUserMessage("fix the retry test"),
				new AurelAssistantMessage([{ kind: "text", text: "Fixed the retry test. All tests pass now." }]),
				new AurelNotice("unproven: no verify run happened in this turn. run /verify or a test command before calling it done."),
			],
			prompt: makePrompt(),
		}),
	},
	{
		name: "proof",
		build: () => ({
			document: [new AurelUserMessage("/proof"), new AurelProofCard(sampleProof)],
			prompt: makePrompt({ verification: "verified" }),
		}),
	},
	{
		name: "update",
		build: () => ({
			document: [
				new AurelUserMessage("/update"),
				new AurelUpdateCard({
					state: "available",
					currentVersion: "0.2.0",
					release: { version: "0.2.1", note: "saved model restore and in-app updates" },
				}),
			],
			prompt: makePrompt(),
		}),
	},
	{
		name: "update-prompt",
		build: () => ({
			document: [],
			prompt: new AurelUpdateCard({
				state: "available",
				currentVersion: "0.2.0",
				release: { version: "0.2.1", note: "saved model restore and in-app updates" },
				onDecision: () => {},
			}),
		}),
	},
	{
		name: "update-up-to-date",
		build: () => ({
			document: [new AurelUserMessage("/update"), new AurelUpdateCard({ state: "up-to-date", currentVersion: "0.2.1" })],
			prompt: makePrompt(),
		}),
	},
	{
		name: "help",
		build: () => ({
			document: [new AurelHelpCard()],
			prompt: makePrompt(),
		}),
	},
	{
		name: "esc-cleared",
		build: () => ({
			document: [],
			prompt: makePrompt({ focused: true }),
		}),
	},
	{
		name: "ctrl-c",
		build: () => ({
			document: [
				new AurelUserMessage("run the focused tests"),
				new AurelToolLine({ toolName: "bash", arg: "npm test", status: "stopped" }),
				new AurelNotice("ctrl+c again to exit"),
			],
			prompt: makePrompt(),
		}),
	},
	{
		name: "slash-complete",
		build: () => ({
			document: [],
			prompt: makePrompt({ text: "/plan", focused: true }),
		}),
	},
	{
		name: "result-expanded",
		build: () => ({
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
		}),
	},
	{
		name: "slash-menu",
		build: (width, height) => ({
			document: [
				new AurelWelcome(
					{ project: "aurel-pi", branch: "main", model: "sonnet-4" },
					{ availableRows: () => height - 2 - 5 - 12 - 1, terminalWidth: width },
				),
				new Spacer(1),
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

interface AnsiSpan {
	start: number;
	end: number;
	fg: string | null;
	bg: string | null;
	bold: boolean;
	italic: boolean;
	text: string;
}

function hexColor(parts: string[]): string {
	const [r, g, b] = parts.map((part) => Number.parseInt(part, 10));
	return `#${[r, g, b].map((value) => (value ?? 0).toString(16).padStart(2, "0")).join("")}`;
}

/** Parse one truecolor ANSI line into aligned, non-overlapping spans. */
function parseAnsiLine(line: string): AnsiSpan[] {
	const spans: AnsiSpan[] = [];
	let fg: string | null = null;
	let bg: string | null = null;
	let bold = false;
	let italic = false;
	let column = 0;
	const push = (char: string) => {
		const width = Math.max(1, visibleWidth(char));
		const last = spans[spans.length - 1];
		if (last && last.end === column && last.fg === fg && last.bg === bg && last.bold === bold && last.italic === italic) {
			last.end += width;
			last.text += char;
		} else {
			spans.push({ start: column, end: column + width, fg, bg, bold, italic, text: char });
		}
		column += width;
	};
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
				const params = line.slice(index + 2, end).split(";");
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
						fg = hexColor(params.slice(cursor + 2, cursor + 5));
						cursor += 4;
					} else if (code === 48 && params[cursor + 1] === "2") {
						bg = hexColor(params.slice(cursor + 2, cursor + 5));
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
				if (bel === -1 && st === -1) index += 1;
				else if (bel !== -1 && (st === -1 || bel < st)) index = bel + 1;
				else index = st + 2;
				continue;
			}
			index += 1;
			continue;
		}
		const codePoint = line.codePointAt(index);
		if (codePoint === undefined) break;
		const char = String.fromCodePoint(codePoint);
		index += char.length;
		push(char);
	}
	return spans;
}

function escapeXml(text: string): string {
	return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Turn a truecolor snapshot frame into a crisp monospace SVG image. */
function ansiFrameToSvg(ansiLines: string[], width: number, height: number): string {
	const fontSize = 14;
	const lineHeight = 18;
	const charWidth = 8.5;
	const padding = 12;
	const svgWidth = Math.round(width * charWidth + padding * 2);
	const svgHeight = height * lineHeight + padding * 2;
	const parts: string[] = [
		`<svg xmlns="http://www.w3.org/2000/svg" width="${svgWidth}" height="${svgHeight}" viewBox="0 0 ${svgWidth} ${svgHeight}" font-family="'DejaVu Sans Mono','Liberation Mono',Menlo,Consolas,monospace" font-size="${fontSize}">`,
		`<rect width="100%" height="100%" fill="#0b0c10"/>`,
	];
	for (let row = 0; row < height; row++) {
		const spans = parseAnsiLine(ansiLines[row] ?? "");
		const yTop = padding + row * lineHeight;
		for (const span of spans) {
			if (!span.bg) continue;
			parts.push(
				`<rect x="${padding + span.start * charWidth}" y="${yTop}" width="${(span.end - span.start) * charWidth}" height="${lineHeight}" fill="${span.bg}"/>`,
			);
		}
		const tspans = spans
			.map((span) => {
				const attrs = [
					span.fg ? `fill="${span.fg}"` : "",
					span.bold ? 'font-weight="bold"' : "",
					span.italic ? 'font-style="italic"' : "",
				]
					.filter(Boolean)
					.join(" ");
				return `<tspan${attrs ? ` ${attrs}` : ""}>${escapeXml(span.text)}</tspan>`;
			})
			.join("");
		parts.push(`<text x="${padding}" y="${yTop + lineHeight - 4}" xml:space="preserve" fill="#c8ccd6">${tspans}</text>`);
	}
	parts.push("</svg>");
	return `${parts.join("\n")}\n`;
}

async function renderScenario(scenario: Scenario, width: number, height: number): Promise<{ text: string; ansi: string }> {
	initTheme("ember");
	const terminal = new RecordingTerminal(width, height);
	const ui = new TuiAltScreen(terminal, false, undefined, { mouse: false, copyOnSelect: false });
	const parts = scenario.build(width, height);
	const rail = new AurelTopRail({ data: () => ({ ...railData, state: parts.railState ?? "idle" }) });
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
	mkdirSync(SCREENSHOT_DIR, { recursive: true });
	let written = 0;
	let screenshots = 0;
	for (const [width, height] of SIZES) {
		for (const scenario of scenarios) {
			const frame = await renderScenario(scenario, width, height);
			const base = join(OUT_DIR, `${width}x${height}-${scenario.name}`);
			writeFileSync(`${base}.txt`, `${frame.text}\n`, "utf8");
			writeFileSync(`${base}.ansi`, frame.ansi, "utf8");
			written += 2;
			if (width === 120 && height === 40 && SCREENSHOT_SCENES.has(scenario.name)) {
				const ansiLines = frame.ansi.split("\n");
				writeFileSync(join(SCREENSHOT_DIR, `${scenario.name}.svg`), ansiFrameToSvg(ansiLines, width, height), "utf8");
				screenshots += 1;
			}
		}
	}
	for (const frame of SCREENSHOT_FRAMES) {
		const scenario = scenarios.find((entry) => entry.name === frame.scene);
		if (!scenario) continue;
		const rendered = await renderScenario(scenario, frame.width, frame.height);
		writeFileSync(
			join(SCREENSHOT_DIR, `${frame.width}x${frame.height}-${frame.scene}.svg`),
			ansiFrameToSvg(rendered.ansi.split("\n"), frame.width, frame.height),
			"utf8",
		);
		screenshots += 1;
	}
	writeFileSync(join(OUT_DIR, "init.txt"), "$ aurel init\nWrote /work/my-project/AUREL.md\n", "utf8");
	console.log(`wrote ${written} snapshot files and init.txt to ${OUT_DIR}, and ${screenshots} screenshots to ${SCREENSHOT_DIR}`);
}

await main();
