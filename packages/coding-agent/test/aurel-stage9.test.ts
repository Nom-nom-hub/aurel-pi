import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Container } from "@earendil-works/pi-tui";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
	type ApprovalChoice,
	ApprovalPolicy,
	formatApprovalNotDone,
	getToolApprovalRequest,
	splitShellSegments,
} from "../src/aurel/approval.ts";
import { AurelApprovalCard } from "../src/modes/interactive/aurel/approval-card.ts";
import { createAurelLayout } from "../src/modes/interactive/aurel/index.ts";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { createHarness, type Harness } from "./test-harness.ts";

process.env.COLORTERM = "truecolor";

const tempDirs: string[] = [];
const harnesses: Harness[] = [];

function makeTempDir(prefix = "aurel-stage9-"): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

function strip(text: string): string {
	return text
		.replace(/\x1b\[[0-9;]*m/g, "")
		.replace(/\x1b_pi:c\x07/g, "")
		.replace(/\s+$/g, "");
}

function chatLines(context: any): string[] {
	return context.chatContainer.children.flatMap((child: any) => child.render(108)).map(strip);
}

function createApprovalContext(harness: Harness) {
	const editor: any = {
		focused: false,
		invalidate: vi.fn(),
		render: () => [],
		handleInput: vi.fn(),
	};
	const editorContainer = new Container();
	editorContainer.addChild(editor);
	const context: any = {
		session: harness.session,
		sessionManager: harness.sessionManager,
		approvalPolicy: new ApprovalPolicy(),
		approvalSession: undefined,
		extensionDialogs: [],
		editor,
		editorContainer,
		chatContainer: new Container(),
		programStatus: { setBlocked: vi.fn() },
		ui: { requestRender: vi.fn(), setFocus: vi.fn(), invalidate: vi.fn() },
		disposeActiveSelector: vi.fn(),
	};
	const methods = [
		"handleToolApproval",
		"showApprovalDialog",
		"pushExtensionDialog",
		"removeExtensionDialog",
		"showTopExtensionDialog",
		"getAurelState",
	];
	for (const name of methods) {
		context[name] = (InteractiveMode.prototype as unknown as Record<string, (...args: any[]) => any>)[name]!.bind(context);
	}
	const realShow = context.showApprovalDialog;
	context.showApprovalDialog = vi.fn((request, signal) => realShow(request, signal));
	return context;
}

async function answerNextApproval(context: any, key: string): Promise<AurelApprovalCard> {
	await vi.waitFor(() => expect(context.extensionDialogs.length).toBeGreaterThan(0), { timeout: 2000 });
	const card = context.extensionDialogs[context.extensionDialogs.length - 1]!.component;
	expect(card).toBeInstanceOf(AurelApprovalCard);
	expect(context.editorContainer.children[0]).toBe(card);
	expect(context.getAurelState()).toBe("waiting");
	card.handleInput(key);
	await vi.waitFor(() => expect(context.extensionDialogs).toHaveLength(0), { timeout: 2000 });
	expect(context.editorContainer.children[0]).toBe(context.editor);
	return card;
}

async function withTimeout<T>(promise: Promise<T>, label: string, ms = 3000): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			promise,
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => reject(new Error(`timed out: ${label}`)), ms);
			}),
		]);
	} finally {
		if (timer) clearTimeout(timer);
	}
}

beforeAll(() => {
	initTheme("ember");
});

afterEach(() => {
	vi.restoreAllMocks();
	while (harnesses.length > 0) harnesses.pop()?.cleanup();
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("stage 9 approval rules", () => {
	it("asks for writes outside the project and for delete, move, and force-push shell commands", () => {
		const project = makeTempDir();
		const outside = makeTempDir("aurel-stage9-outside-");
		const target = join(outside, "note.txt");

		expect(getToolApprovalRequest("write", { path: "src/main.ts" }, project)).toBeUndefined();
		expect(getToolApprovalRequest("edit", { path: join(project, "src/main.ts") }, project)).toBeUndefined();
		const writeOutside = getToolApprovalRequest("write", { path: target, content: "x" }, project);
		expect(writeOutside).toMatchObject({
			kind: "write-outside",
			action: "write a file outside the project folder",
			target,
			key: `write-outside:${target}`,
		});
		const editOutside = getToolApprovalRequest("edit", { path: "../outside/note.txt", edits: [] }, project);
		expect(editOutside?.kind).toBe("edit-outside");
		expect(editOutside?.action).toBe("edit a file outside the project folder");

		expect(getToolApprovalRequest("bash", { command: "npm test" }, project)).toBeUndefined();
		expect(getToolApprovalRequest("bash", { command: "echo rm -rf /tmp/x" }, project)).toBeUndefined();
		expect(getToolApprovalRequest("bash", { command: "grep -R foo src" }, project)).toBeUndefined();

		const remove = getToolApprovalRequest("bash", { command: "rm -rf dist" }, project);
		expect(remove).toMatchObject({
			kind: "bash-delete",
			action: "delete files with a shell command",
			target: "rm -rf dist",
			key: "bash-delete:rm -rf dist",
		});
		expect(getToolApprovalRequest("bash", { command: "cd app && rm -f out.log" }, project)?.kind).toBe("bash-delete");
		expect(getToolApprovalRequest("bash", { command: "mv old.txt new.txt" }, project)?.kind).toBe("bash-move");
		expect(getToolApprovalRequest("bash", { command: "git push --force origin main" }, project)?.kind).toBe(
			"bash-force-push",
		);
		expect(getToolApprovalRequest("bash", { command: "git -C repo push -f origin main" }, project)?.kind).toBe(
			"bash-force-push",
		);
		expect(getToolApprovalRequest("bash", { command: "git push origin +main" }, project)?.kind).toBe(
			"bash-force-push",
		);
		expect(getToolApprovalRequest("bash", { command: "git push origin main" }, project)).toBeUndefined();
	});

	it("splits shell segments without treating quoted words as commands", () => {
		expect(splitShellSegments("echo 'rm -rf /tmp/x' && mv a b")).toEqual([
			["echo", "rm -rf /tmp/x"],
			["mv", "a", "b"],
		]);
	});

	it("writes a plain line saying what was not done", () => {
		const project = makeTempDir();
		const outside = makeTempDir("aurel-stage9-outside-");
		const target = join(outside, "note.txt");
		const write = getToolApprovalRequest("write", { path: target, content: "x" }, project)!;
		expect(formatApprovalNotDone(write)).toBe(`not done: no file was written to ${target}.`);
		const remove = getToolApprovalRequest("bash", { command: "rm -rf dist" }, project)!;
		expect(formatApprovalNotDone(remove)).toBe("not done: did not delete files: rm -rf dist.");
	});
});

describe("stage 9 approval card", () => {
	it("shows what it wants, the exact target under it, three choices on their own lines, and waiting on you", () => {
		const card = new AurelApprovalCard({
			action: "delete files with a shell command",
			target: "rm -rf /work/aurel-pi/dist",
		});
		const lines = card.render(108).map(strip);
		const actionIndex = lines.findIndex((line) => line.includes("delete files with a shell command"));
		expect(actionIndex).toBeGreaterThan(0);
		expect(lines[actionIndex + 1]).toContain("rm -rf /work/aurel-pi/dist");
		for (const label of ["1 allow once", "2 allow in this session", "3 no"]) {
			const matches = lines.filter((line) => line.includes(label));
			expect(matches).toHaveLength(1);
		}
		expect(lines[lines.length - 1]).toContain("waiting on you");
		for (const line of lines) expect(line.length).toBeLessThanOrEqual(108);
	});

	it("maps number keys, arrows, enter, and escape to the three choices", () => {
		const pick = (keys: string[]): ApprovalChoice | undefined => {
			let choice: ApprovalChoice | undefined;
			const card = new AurelApprovalCard({
				action: "write a file outside the project folder",
				target: "/tmp/note.txt",
				onSelect: (value) => {
					choice = value;
				},
			});
			for (const key of keys) card.handleInput(key);
			return choice;
		};
		expect(pick(["1"])).toBe("allow-once");
		expect(pick(["2"])).toBe("allow-session");
		expect(pick(["3"])).toBe("deny");
		expect(pick(["\x1b"])).toBe("deny");
		expect(pick(["\x1b[B", "\r"])).toBe("allow-session");
		expect(pick(["\x1b[B", "\x1b[B", "\r"])).toBe("deny");
	});

	it("replaces the prompt card with the question in a full layout", () => {
		const card = new AurelApprovalCard({
			action: "delete files with a shell command",
			target: "rm -rf /work/aurel-pi/dist",
		});
		const layout = createAurelLayout({
			rail: { invalidate() {}, render: () => ["", ""] },
			document: new Container(),
			prompt: card,
		});
		const rendered = layout.root.render(120).map(strip).join("\n");
		expect(rendered).toContain("delete files with a shell command");
		expect(rendered).toContain("1 allow once");
		expect(rendered).toContain("2 allow in this session");
		expect(rendered).toContain("3 no");
		expect(rendered).toContain("waiting on you");
	});
});

describe("stage 9 approval behavior", () => {
	async function setupHarness(responses: Parameters<typeof createHarness>[0] extends { responses?: infer R } ? R : never) {
		const harness = await createHarness({ responses });
		harnesses.push(harness);
		const context = createApprovalContext(harness);
		harness.session.setToolApprovalHandler((toolContext, signal) => context.handleToolApproval(toolContext, signal));
		return { harness, context };
	}

	it("denies a write outside the project, does not write the file, and lets the turn carry on", async () => {
		const outside = makeTempDir("aurel-stage9-outside-");
		const target = join(outside, "denied.txt");
		const { harness, context } = await setupHarness([
			{ toolCalls: [{ name: "write", args: { path: target, content: "should not exist" } }] },
			"carried on after deny",
		]);

		const prompt = harness.session.prompt("write outside the project");
		await answerNextApproval(context, "3");
		await withTimeout(prompt, "denied write turn");

		expect(existsSync(target)).toBe(false);
		expect(context.approvalPolicy.size).toBe(0);
		expect(harness.faux.callCount).toBe(2);
		expect(harness.eventsOfType("agent_end")).toHaveLength(1);
		expect(chatLines(context)).toContain(`▌ not done: no file was written to ${target}.`);
	});

	it("denies a shell delete, does not run the command, and lets the turn carry on", async () => {
		const target = makeTempDir("aurel-stage9-victim-");
		const victim = join(target, "keep.txt");
		writeFileSync(victim, "still here", "utf8");
		const command = `rm -rf "${target}"`;
		const { harness, context } = await setupHarness([
			{ toolCalls: [{ name: "bash", args: { command } }] },
			"carried on after deny",
		]);

		const prompt = harness.session.prompt("delete the temp folder");
		await answerNextApproval(context, "3");
		await withTimeout(prompt, "denied bash turn");

		expect(existsSync(victim)).toBe(true);
		expect(readFileSync(victim, "utf8")).toBe("still here");
		expect(harness.faux.callCount).toBe(2);
		expect(chatLines(context)).toContain(`▌ not done: did not delete files: ${command}.`);
	});

	it("allow once runs the write once without remembering it", async () => {
		const outside = makeTempDir("aurel-stage9-outside-");
		const target = join(outside, "once.txt");
		const { harness, context } = await setupHarness([
			{ toolCalls: [{ name: "write", args: { path: target, content: "written once" } }] },
			"wrote the file",
		]);

		const prompt = harness.session.prompt("write outside once");
		await answerNextApproval(context, "1");
		await withTimeout(prompt, "allow once turn");

		expect(readFileSync(target, "utf8")).toBe("written once");
		expect(context.approvalPolicy.size).toBe(0);
		expect(context.showApprovalDialog).toHaveBeenCalledTimes(1);
	});

	it("allow in this session remembers the exact action kind and target only in memory", async () => {
		const outside = makeTempDir("aurel-stage9-outside-");
		const first = join(outside, "first.txt");
		const second = join(outside, "second.txt");
		const { harness, context } = await setupHarness([
			{ toolCalls: [{ name: "write", args: { path: first, content: "one" } }] },
			"first written",
			{ toolCalls: [{ name: "read", args: { path: first } }] },
			{ toolCalls: [{ name: "write", args: { path: first, content: "two" } }] },
			"second written",
			{ toolCalls: [{ name: "write", args: { path: second, content: "denied" } }] },
			"third done",
		]);

		const firstTurn = harness.session.prompt("write the first file");
		await answerNextApproval(context, "2");
		await withTimeout(firstTurn, "allow session first turn");
		expect(readFileSync(first, "utf8")).toBe("one");
		expect(context.approvalPolicy.size).toBe(1);
		expect(context.showApprovalDialog).toHaveBeenCalledTimes(1);

		// Same exact kind and target: no new question.
		await withTimeout(harness.session.prompt("write the first file again"), "remembered write");
		expect(readFileSync(first, "utf8")).toBe("two");
		expect(context.showApprovalDialog).toHaveBeenCalledTimes(1);
		expect(context.extensionDialogs).toHaveLength(0);

		// Different target: asks again, and deny does not write the second file.
		const thirdTurn = harness.session.prompt("write the second file");
		await answerNextApproval(context, "3");
		await withTimeout(thirdTurn, "different target turn");
		expect(existsSync(second)).toBe(false);
		expect(context.showApprovalDialog).toHaveBeenCalledTimes(2);
		expect(context.approvalPolicy.size).toBe(1);

		// No approval memory is written into project settings.
		const settingsPath = join(harness.tempDir, "settings.json");
		if (existsSync(settingsPath)) {
			const settings = readFileSync(settingsPath, "utf8");
			expect(settings).not.toContain("first.txt");
			expect(settings).not.toContain("write-outside");
		}
	});
});
