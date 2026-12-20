import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Container } from "@earendil-works/pi-tui";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { VerificationWorkflow } from "../src/aurel/workflow.ts";
import { AurelPromptCard } from "../src/modes/interactive/aurel/index.ts";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { createFauxStreamFn, createHarness, type Harness } from "./test-harness.ts";

const SCOPE_TEXT = `objective: update note.txt with a verified status

in scope:
- note.txt

out of scope: all other files

criteria:
- C1: note.txt has a done status | check: node check.mjs
- C2: note.txt has a fixed owner | check: node check.mjs`;

const PLAN_TEXT = `1. set status done -> C1
2. set owner fixed -> C1, C2`;

const FAIL_OUTPUT = `VERDICT: PARTIAL
C1: PASS
evidence: note.txt:1 has status done
C2: FAIL
evidence: note.txt:2 still says owner: none
GAPS:
- owner is not fixed`;

const PASS_OUTPUT = `VERDICT: VERIFIED
C1: PASS
evidence: note.txt:1 has status done
C2: PASS
evidence: note.txt:2 has owner: fixed
GAPS:
- none`;

function stripAnsi(text: string): string {
	return text
		.replace(/\x1b\[[0-9;]*m/g, "")
		.replace(/\x1b_pi:c\x07/g, "")
		.replace(/\s+$/g, "");
}

function chatLines(context: any): string[] {
	return context.chatContainer.children.flatMap((child: any) => child.render(108)).map(stripAnsi);
}

function promptBottom(context: any): string {
	const card = new AurelPromptCard({ data: () => context.getAurelPromptData() });
	return stripAnsi(card.render(108)[4] ?? "").trim();
}

function createModeContext(harness: Harness, editorResponses: string[]) {
	const errors: string[] = [];
	const warnings: string[] = [];
	const context: any = {
		workflow: new VerificationWorkflow(),
		session: harness.session,
		sessionManager: harness.sessionManager,
		settingsManager: harness.settingsManager,
		chatContainer: new Container(),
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
		editor: { setText: vi.fn() },
		defaultEditor: { onSubmit: async (_text: string) => {} },
		showExtensionEditor: async () => {
			const next = editorResponses.shift();
			if (next === undefined) throw new Error("unexpected editor open");
			return next;
		},
		showError: (message: string) => errors.push(message),
		showWarning: (message: string) => warnings.push(message),
		flushPendingBashComponents: vi.fn(),
		checkShutdownRequested: async () => {},
		maybeShowInstallChangeWarning: vi.fn(),
	};
	const methods = [
		"setupEditorSubmitHandler",
		"handleScopeCommand",
		"handlePlanCommand",
		"markWorkflowStale",
		"runVerification",
		"applyVerifierOutput",
		"onAgentSettledWorkflow",
		"getAurelState",
		"getAurelPromptData",
		"getOriginalUserRequest",
		"addWorkflowNotice",
		"addWorkflowCard",
		"appendWorkflowEntry",
		"handleEvent",
	];
	for (const name of methods) {
		context[name] = (InteractiveMode.prototype as unknown as Record<string, (...args: any[]) => any>)[name]!.bind(context);
	}
	context.setupEditorSubmitHandler();
	return { context, errors, warnings };
}

describe("lead and verifier workflow end to end", () => {
	const harnesses: Harness[] = [];

	beforeAll(() => {
		initTheme("ember");
	});

	afterEach(() => {
		vi.useRealTimers();
		while (harnesses.length > 0) harnesses.pop()?.cleanup();
	});

	it("runs scope, plan, stale edit, failed verify, fix, and passing verify with exact user lines", async () => {
		const harness = await createHarness({
			responses: [
				{
					toolCalls: [
						{
							name: "edit",
							args: { path: "note.txt", edits: [{ oldText: "status: todo", newText: "status: done" }] },
						},
					],
				},
				"updated note.txt",
				{
					toolCalls: [
						{
							name: "edit",
							args: { path: "note.txt", edits: [{ oldText: "owner: none", newText: "owner: fixed" }] },
						},
					],
				},
				"fixed note.txt",
			],
		});
		harnesses.push(harness);
		writeFileSync(join(harness.tempDir, "note.txt"), "status: todo\nowner: none\n", "utf8");

		const { context, errors, warnings } = createModeContext(harness, [SCOPE_TEXT, PLAN_TEXT]);
		const verifier = createFauxStreamFn([FAIL_OUTPUT, PASS_OUTPUT]);
		(harness.session.modelRuntime as unknown as { streamSimple: typeof verifier.streamFn }).streamSimple = verifier.streamFn;

		// Route the production workflow events through the real InteractiveMode handlers.
		const pendingEvents: Promise<void>[] = [];
		harness.session.subscribe((event) => {
			if (event.type === "tool_execution_end" || event.type === "agent_settled") {
				pendingEvents.push(context.handleEvent(event));
			}
		});
		const flushEvents = async () => {
			while (pendingEvents.length > 0) await pendingEvents.shift();
		};
		const submit = async (text: string) => {
			await context.defaultEditor.onSubmit(text);
			await flushEvents();
		};

		await submit("/scope");
		expect(errors).toEqual([]);
		expect(warnings).toEqual([]);
		expect(context.workflow.state).toBe("unverified");
		expect(promptBottom(context)).toContain(" idle · ember · aurel/session · unverified · ctx ");
		let lines = chatLines(context);
		expect(lines.some((line: string) => line.startsWith("▌ ─ scope ") && line.includes("2 criteria"))).toBe(true);
		expect(lines).toContain("▌  update note.txt with a verified status");
		expect(lines).toContain("▌  C1  note.txt has a done status");
		expect(lines).toContain("▌  C2  note.txt has a fixed owner");
		expect(lines.filter((line: string) => line === "▌      check: node check.mjs")).toHaveLength(2);

		await submit("/plan");
		expect(context.workflow.state).toBe("unverified");
		lines = chatLines(context);
		expect(lines.some((line: string) => line.startsWith("▌ ─ plan ") && line.includes("2 steps"))).toBe(true);
		expect(lines).toContain("▌  1. set status done");
		expect(lines).toContain("▌     advances C1");
		expect(lines).toContain("▌  2. set owner fixed");
		expect(lines).toContain("▌     advances C1, C2");
		expect(promptBottom(context)).toContain(" idle · ember · aurel/session · unverified · ctx ");

		// The lead edits the file through the real edit tool; the real handler marks it stale.
		await harness.session.prompt("set the status to done");
		await flushEvents();
		expect(readFileSync(join(harness.tempDir, "note.txt"), "utf8")).toBe("status: done\nowner: none\n");
		expect(context.workflow.state).toBe("stale");
		lines = chatLines(context);
		expect(lines).toContain("▌ run /verify to check this");
		expect(lines).toContain("▌ not done: changes since the last verification are unverified. run /verify to check this.");
		expect(promptBottom(context)).toContain(" idle · ember · aurel/session · stale · ctx ");

		// First verification fails one criterion and names C2 in the completion guard.
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date("2026-12-20T21:14:05.000Z"));
		await submit("/verify");
		expect(errors).toEqual([]);
		expect(verifier.state.callCount).toBe(1);
		expect(context.workflow.state).toBe("unverified");
		lines = chatLines(context);
		expect(lines).toContain("▌ verifying · fresh context · read-only tools");
		expect(lines).toContain("▌  checked at 21:14:05 UTC · check: node check.mjs");
		expect(lines.some((line: string) => line.includes(" verify   PARTIAL ") && line.includes("1 of 2 failed"))).toBe(true);
		expect(lines.some((line: string) => line.includes("verify") && line.includes("· ─"))).toBe(false);
		expect(context.workflow.canComplete()).toEqual({
			allowed: false,
			message: "not done: C2 failed verification. run /verify to check this.",
		});
		await context.onAgentSettledWorkflow();
		expect(chatLines(context)).toContain("▌ not done: C2 failed verification. run /verify to check this.");
		expect(promptBottom(context)).toContain(" idle · ember · aurel/session · unverified · ctx ");

		// The lead fixes the failed criterion; the edit turns the state stale again.
		await harness.session.prompt("fix the owner line");
		await flushEvents();
		expect(readFileSync(join(harness.tempDir, "note.txt"), "utf8")).toBe("status: done\nowner: fixed\n");
		expect(context.workflow.state).toBe("stale");
		lines = chatLines(context);
		expect(lines.filter((line: string) => line === "▌ run /verify to check this")).toHaveLength(2);
		expect(lines).toContain("▌ not done: changes since the last verification are unverified. run /verify to check this.");
		expect(promptBottom(context)).toContain(" idle · ember · aurel/session · stale · ctx ");

		// Second verification passes both criteria; completion is now allowed.
		vi.setSystemTime(new Date("2026-12-20T21:16:30.000Z"));
		await submit("/verify");
		expect(errors).toEqual([]);
		expect(verifier.state.callCount).toBe(2);
		expect(context.workflow.state).toBe("verified");
		lines = chatLines(context);
		expect(lines).toContain("▌  passed at 21:16:30 UTC · check: node check.mjs");
		expect(lines.some((line: string) => line.includes(" verify   VERIFIED ") && line.includes("2/2 passed"))).toBe(true);
		expect(lines.some((line: string) => line.includes("verify") && line.includes("· ─"))).toBe(false);
		expect(promptBottom(context)).toContain(" idle · ember · aurel/session · verified · ctx ");
		expect(context.workflow.canComplete()).toEqual({ allowed: true, message: "" });
		const beforeSettled = chatLines(context);
		await context.onAgentSettledWorkflow();
		expect(chatLines(context)).toEqual(beforeSettled);
		expect(errors).toEqual([]);
	});
});
