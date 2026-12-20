import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Container, visibleWidth, TuiAltScreen, getCapabilities, setCapabilities } from "@earendil-works/pi-tui";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import {
	DEFAULT_HEADLESS_MAX_STEPS,
	formatHeadlessPlain,
	HeadlessStartError,
	headlessExitCode,
	runHeadlessTask,
} from "../src/aurel/headless.ts";
import type { TaskScope, VerificationVerdict } from "../src/aurel/workflow.ts";
import { parseRunArgs, runHeadlessCliCommand } from "../src/cli/run-command.ts";
import {
	AurelApprovalCard,
	AurelDiff,
	AurelResultCard,
	AurelUserMessage,
	AurelVerifyCard,
	aurelCardWidth,
	CenteredDocument,
	CenteredWidth,
	createAurelLayout,
	formatAurelDiff,
} from "../src/modes/interactive/aurel/index.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { VirtualTerminal } from "../../tui/test/virtual-terminal.ts";
import { createFauxStreamFn, createHarness, type FauxResponseInput, type Harness } from "./test-harness.ts";

process.env.COLORTERM = "truecolor";
setCapabilities({ ...getCapabilities(), trueColor: true });

const harnesses: Harness[] = [];
const tempDirs: string[] = [];

function strip(line: string): string {
	return line
		.replace(/\x1b\[[0-9;]*m/g, "")
		.replace(/\x1b_pi:c\x07/g, "")
		.replace(/\s+$/g, "");
}

function makeTempDir(prefix = "aurel-stage10-"): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

const SCOPE_RESPONSE = `objective: write done into note.txt

in scope:
- note.txt

out of scope: all other files

criteria:
- C1: note.txt contains done | check: node check.mjs
- C2: note.txt exists | check: node check.mjs`;

const PLAN_RESPONSE = `1. write the note file -> C1, C2`;

const VERIFIED_RESPONSE = `VERDICT: VERIFIED
C1: PASS
evidence: note.txt:1 has done
C2: PASS
evidence: note.txt exists
GAPS:
- none`;

const FAILED_RESPONSE = `VERDICT: FAILED
C1: FAIL
evidence: note.txt:1 does not have done
C2: FAIL
evidence: note.txt is missing owner
GAPS:
- done is missing
- owner is missing`;

function scriptRuntime(harness: Harness, responses: FauxResponseInput[]): ReturnType<typeof createFauxStreamFn>["state"] {
	const script = createFauxStreamFn(responses);
	(harness.session.modelRuntime as unknown as { streamSimple: typeof script.streamFn }).streamSimple = script.streamFn;
	return script.state;
}

function sampleScope(): TaskScope {
	return {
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
}

function sampleVerdictPass(): VerificationVerdict {
	const scope = sampleScope();
	return {
		verdict: "VERIFIED",
		timestamp: "2026-12-20T21:14:05.000Z",
		commands: ["npx vitest run test/aurel-workflow.test.ts"],
		criteria: [
			{
				id: "C1",
				statement: scope.criteria[0]!.statement,
				result: "PASS",
				evidence: "src/aurel/workflow.ts:214 rejects criteria.length < 2",
			},
			{
				id: "C2",
				statement: scope.criteria[1]!.statement,
				result: "PASS",
				evidence: "npx vitest run test/aurel-workflow.test.ts -> 14 passed",
			},
		],
		gaps: [],
	};
}

beforeAll(() => {
	initTheme("ember");
});

afterEach(() => {
	while (harnesses.length > 0) harnesses.pop()?.cleanup();
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("stage 10 wide cards", () => {
	it("keeps the text width at 108 and grows cards to min(128, cols - 16) at 160 columns and up", () => {
		expect(aurelCardWidth(159)).toBe(108);
		expect(aurelCardWidth(160)).toBe(128);
		expect(aurelCardWidth(190)).toBe(128);
		expect(aurelCardWidth(120)).toBe(108);
	});

		it("aligns result, diff, verify and approval cards on the turn rail at 190 columns", () => {
		const document = new Container();
		document.addChild(new AurelUserMessage("read note.txt"));
		document.addChild(new AurelResultCard({ title: "result · read_file", lines: ["1  done"], lineCount: 1 }));
		document.addChild(new AurelDiff(formatAurelDiff(["let quiet = false;"], ["let quiet = true;"])));
		document.addChild(new AurelVerifyCard(sampleVerdictPass()));
		const centered = new CenteredDocument(document).render(190).map(strip);
		const textLines = centered.filter((line) => line.includes("you") || line.includes("read note.txt"));
		expect(textLines.length).toBeGreaterThan(0);
		for (const line of textLines) expect(line.indexOf("▌")).toBe(41);

		const cardLines = centered.filter((line) => line.startsWith(" ".repeat(41) + "▌ "));
		expect(cardLines.length).toBeGreaterThan(10);
		for (const line of cardLines) {
			expect(line.indexOf("▌")).toBe(41);
			expect(visibleWidth(line)).toBeLessThanOrEqual(41 + 128);
		}
		const borders = cardLines.filter((line) => visibleWidth(line) === 41 + 128);
		expect(borders.length).toBeGreaterThanOrEqual(6);
		for (const line of borders) expect(190 - visibleWidth(line)).toBe(21);

		expect(cardLines.some((line) => line.includes("result · read_file"))).toBe(true);
		expect(cardLines.some((line) => line.includes("diff · src/main.rs"))).toBe(true);
		expect(cardLines.some((line) => line.includes("verify   VERIFIED"))).toBe(true);

		const approval = new CenteredWidth(
			new AurelApprovalCard({
				action: "delete files with a shell command",
				target: "rm -rf /work/aurel-pi/dist",
			}),
		)
			.render(190)
			.map(strip);
		for (const line of approval) {
			expect(line.indexOf("┌") >= 0 ? line.indexOf("┌") : line.indexOf("│") >= 0 ? line.indexOf("│") : line.indexOf("└")).toBe(41);
			expect(visibleWidth(line)).toBe(41 + 128);
			expect(190 - visibleWidth(line)).toBe(21);
		}
	});

	it("keeps every card's left edge on the turn rail at 80, 120 and 190 columns", () => {
		for (const width of [80, 120, 190]) {
			const document = new Container();
			document.addChild(new AurelUserMessage("read note.txt"));
			document.addChild(new AurelResultCard({ title: "result · read_file", lines: ["1  done"], lineCount: 1 }));
			document.addChild(new AurelDiff(formatAurelDiff(["let quiet = false;"], ["let quiet = true;"])));
			document.addChild(new AurelVerifyCard(sampleVerdictPass()));
			const lines = new CenteredDocument(document).render(width).map(strip);
			const rail = lines.find((line) => line.includes("▌ you"))!.indexOf("▌");
			const cardLines = lines.filter((line) => visibleWidth(line) > rail && line[rail] === "▌");
			for (const line of cardLines) expect(line.indexOf("▌")).toBe(rail);
			expect(cardLines.some((line) => line.includes("result · read_file"))).toBe(true);
			expect(cardLines.some((line) => line.includes("diff · src/main.rs"))).toBe(true);
			expect(cardLines.some((line) => line.includes("verify   VERIFIED"))).toBe(true);

			const approval = new CenteredWidth(
				new AurelApprovalCard({
					action: "delete files with a shell command",
					target: "rm -rf /work/aurel-pi/dist",
				}),
			)
				.render(width)
				.map(strip);
			for (const line of approval) {
				const edge = line.search(/[┌│└]/);
				expect(edge).toBe(rail);
			}
		}
	});

	it("renders the 190x50 verify-pass screen with widened card edges and no wrapping", async () => {
		const scope = sampleScope();
		const document = new Container();
		document.addChild(new AurelUserMessage("verify the lead and verifier workflow"));
		document.addChild(new AurelVerifyCard(sampleVerdictPass()));
		const terminal = new VirtualTerminal(190, 50);
		const ui = new TuiAltScreen(terminal, false, undefined, { mouse: false, copyOnSelect: false });
		const layout = createAurelLayout({
			rail: {
				invalidate() {},
				render: (width) => [" ".repeat(width), "─".repeat(width)],
			},
			document,
			prompt: {
				invalidate() {},
				render: (width: number) => [`┌${"─".repeat(Math.max(0, width - 2))}┐`],
			},
		});
		ui.setLayoutRoot(layout.root);
		ui.start();
		try {
			await terminal.waitForRender();
			ui.renderNow(true);
			await terminal.waitForRender();
			const viewport = terminal.getViewport().map(strip);
			const text = viewport.join("\n");
			expect(text).toContain("verify the lead and verifier workflow");
			expect(text).toContain("verify   VERIFIED");
			expect(text).toContain("2/2 passed");
			expect(text).toContain("passed at 21:14:05 UTC · check: npx vitest run test/aurel-workflow.test.ts");
			expect(text).toContain("C1  scope parsing rejects a task with fewer than two criteria");
			expect(text).toContain("npx vitest run test/aurel-workflow.test.ts -> 14 passed");

			const cardTop = viewport.find((line) => line.includes("verify   VERIFIED"));
			expect(cardTop).toBeDefined();
			const left = cardTop!.indexOf("▌");
			expect(left).toBe(41);
			expect(visibleWidth(cardTop!)).toBe(41 + 128);
			expect(190 - visibleWidth(cardTop!)).toBe(21);
			const promptLine = viewport.find((line) => line.trimStart().startsWith("┌") && line.trimEnd().endsWith("┐"));
			expect(promptLine).toBeDefined();
			expect(promptLine!.indexOf("┌")).toBe(41);
			expect(visibleWidth(promptLine!)).toBe(41 + 108);
			expect(190 - visibleWidth(promptLine!)).toBe(41);
			const c1 = viewport.find((line) => line.includes("C1  scope parsing rejects"));
			expect(c1).toBeDefined();
			expect(c1!.indexOf("▌")).toBe(41);
			expect(visibleWidth(c1!)).toBeLessThanOrEqual(41 + 128);
			for (const line of viewport) expect(visibleWidth(line)).toBeLessThanOrEqual(190);
		} finally {
			ui.stop();
		}
		expect(scope.criteria).toHaveLength(2);
	});
});

describe("stage 10 headless mode", () => {
	it("runs the verified path with the scripted provider", async () => {
		const harness = await createHarness({
			responses: [
				{ toolCalls: [{ name: "write", args: { path: "note.txt", content: "done\n" } }] },
				"wrote note.txt",
			],
		});
		harnesses.push(harness);
		const backend = scriptRuntime(harness, [SCOPE_RESPONSE, PLAN_RESPONSE, VERIFIED_RESPONSE]);

		const result = await runHeadlessTask({
			task: "write done into note.txt",
			cwd: harness.tempDir,
			session: harness.session,
			model: harness.session.model,
			modelRuntime: harness.session.modelRuntime,
		});

		expect(result.verdict).toBe("VERIFIED");
		expect(headlessExitCode(result.verdict)).toBe(0);
		expect(readFileSync(join(harness.tempDir, "note.txt"), "utf8")).toBe("done\n");
		expect(result.filesChanged).toEqual(["note.txt"]);
		expect(result.checkCommands).toEqual(["node check.mjs"]);
		expect(result.capped).toBe(false);
		expect(result.denied).toEqual([]);
		expect(result.lines).toEqual([
			"scope: write done into note.txt",
			"plan: 1 steps",
			"step 1  write note.txt",
			"step 2  reply",
		]);
		const plain = formatHeadlessPlain(result);
		expect(plain[plain.length - 1]).toBe("verdict: VERIFIED");
		expect(plain.some((line) => line.includes(": FAIL"))).toBe(false);
		expect(harness.faux.callCount).toBe(2);
		expect(backend.callCount).toBe(3);
	});

	it("runs the failed path and returns exit code 1", async () => {
		const harness = await createHarness({
			responses: [
				{ toolCalls: [{ name: "write", args: { path: "note.txt", content: "todo\n" } }] },
				"wrote note.txt",
			],
		});
		harnesses.push(harness);
		scriptRuntime(harness, [SCOPE_RESPONSE, PLAN_RESPONSE, FAILED_RESPONSE]);

		const result = await runHeadlessTask({
			task: "write done into note.txt",
			cwd: harness.tempDir,
			session: harness.session,
			model: harness.session.model,
			modelRuntime: harness.session.modelRuntime,
		});

		expect(result.verdict).toBe("FAILED");
		expect(headlessExitCode(result.verdict)).toBe(1);
		expect(headlessExitCode("PARTIAL")).toBe(1);
		const plain = formatHeadlessPlain(result);
		expect(plain).toContain("verdict: FAILED");
		expect(plain.some((line) => line.startsWith("C1: FAIL  note.txt contains done: note.txt:1 does not have done"))).toBe(true);
		expect(plain.some((line) => line.startsWith("C2: FAIL  note.txt exists: note.txt is missing owner"))).toBe(true);
	});

	it("caps the loop with --max-steps, forces PARTIAL, and says the cap was reached", async () => {
		const harness = await createHarness({
			responses: [
				{ toolCalls: [{ name: "write", args: { path: "cap.txt", content: "one\n" } }] },
				{ toolCalls: [{ name: "write", args: { path: "second.txt", content: "two\n" } }] },
				"unused",
			],
		});
		harnesses.push(harness);
		scriptRuntime(harness, [SCOPE_RESPONSE, PLAN_RESPONSE, VERIFIED_RESPONSE]);

		const result = await runHeadlessTask({
			task: "write done into note.txt",
			cwd: harness.tempDir,
			session: harness.session,
			model: harness.session.model,
			modelRuntime: harness.session.modelRuntime,
			maxSteps: 1,
		});

		expect(result.capped).toBe(true);
		expect(result.maxSteps).toBe(1);
		expect(result.verdict).toBe("PARTIAL");
		expect(headlessExitCode(result.verdict)).toBe(1);
		expect(existsSync(join(harness.tempDir, "cap.txt"))).toBe(true);
		expect(existsSync(join(harness.tempDir, "second.txt"))).toBe(false);
		expect(harness.faux.callCount).toBe(1);
		expect(result.lines.filter((line) => line.startsWith("step "))).toEqual(["step 1  write cap.txt"]);
		const plain = formatHeadlessPlain(result);
		expect(plain).toContain("cap reached: max steps 1");
		expect(plain).toContain("verdict: PARTIAL");
	});

	it("never prompts: an approval action becomes a deny with one plain line", async () => {
		const outside = makeTempDir("aurel-stage10-outside-");
		const target = join(outside, "blocked.txt");
		const harness = await createHarness({
			responses: [
				{ toolCalls: [{ name: "write", args: { path: target, content: "no\n" } }] },
				"carried on",
			],
		});
		harnesses.push(harness);
		scriptRuntime(harness, [SCOPE_RESPONSE, PLAN_RESPONSE, FAILED_RESPONSE]);

		const result = await runHeadlessTask({
			task: "write done into note.txt",
			cwd: harness.tempDir,
			session: harness.session,
			model: harness.session.model,
			modelRuntime: harness.session.modelRuntime,
		});

		const notice = `not done: no file was written to ${target}.`;
		expect(existsSync(target)).toBe(false);
		expect(result.denied).toEqual([notice]);
		expect(result.lines).toContain(`denied: ${notice}`);
		expect(formatHeadlessPlain(result)).toContain(`denied: ${notice}`);
	});

	it("returns exit code 2 on the no-key path without calling the provider", async () => {
		const harness = await createHarness({ responses: ["unused"] });
		harnesses.push(harness);
		harness.session.modelRuntime.getAuth = async () => undefined;
		const stdout: string[] = [];
		const stderr: string[] = [];
		const exitCode = await runHeadlessCliCommand(["write done into note.txt"], {
			cwd: harness.tempDir,
			agentDir: harness.tempDir,
			stdout: (line) => stdout.push(line),
			stderr: (line) => stderr.push(line),
			createHost: async () => ({
				session: harness.session,
				model: harness.session.model,
				modelRuntime: harness.session.modelRuntime,
				dispose: () => {},
			}),
		});
		expect(exitCode).toBe(2);
		expect(harness.faux.callCount).toBe(0);
		expect(stdout).toEqual([]);
		expect(stderr).toHaveLength(1);
		expect(stderr[0]).toContain("could not start:");
		expect(stderr[0]).toContain("no key or credential");

		const jsonOut: string[] = [];
		const jsonExit = await runHeadlessCliCommand(["write done into note.txt", "--json"], {
			cwd: harness.tempDir,
			agentDir: harness.tempDir,
			stdout: (line) => jsonOut.push(line),
			stderr: () => {},
			createHost: async () => ({
				session: harness.session,
				model: harness.session.model,
				modelRuntime: harness.session.modelRuntime,
				dispose: () => {},
			}),
		});
		expect(jsonExit).toBe(2);
		expect(jsonOut).toHaveLength(1);
		expect(JSON.parse(jsonOut[0]!)).toMatchObject({
			task: "write done into note.txt",
			error: expect.stringContaining("no key or credential"),
		});
	});

	it("gives a single JSON object with task, verdict, criteria, files changed, and check commands", async () => {
		const harness = await createHarness({
			responses: [
				{ toolCalls: [{ name: "write", args: { path: "note.txt", content: "done\n" } }] },
				"wrote note.txt",
			],
		});
		harnesses.push(harness);
		scriptRuntime(harness, [SCOPE_RESPONSE, PLAN_RESPONSE, VERIFIED_RESPONSE]);
		const stdout: string[] = [];
		const exitCode = await runHeadlessCliCommand(["write done into note.txt", "--json"], {
			cwd: harness.tempDir,
			agentDir: harness.tempDir,
			stdout: (line) => stdout.push(line),
			stderr: () => {},
			createHost: async () => ({
				session: harness.session,
				model: harness.session.model,
				modelRuntime: harness.session.modelRuntime,
				dispose: () => {},
			}),
		});
		expect(exitCode).toBe(0);
		expect(stdout).toHaveLength(1);
		expect(JSON.parse(stdout[0]!)).toEqual({
			task: "write done into note.txt",
			verdict: "VERIFIED",
			criteria: [
				{
					id: "C1",
					statement: "note.txt contains done",
					result: "PASS",
					evidence: "note.txt:1 has done",
				},
				{
					id: "C2",
					statement: "note.txt exists",
					result: "PASS",
					evidence: "note.txt exists",
				},
			],
			filesChanged: ["note.txt"],
			checkCommands: ["node check.mjs"],
		});
	});

	it("parses flags, defaults max steps to 30, and rejects bad tasks", async () => {
		expect(DEFAULT_HEADLESS_MAX_STEPS).toBe(30);
		const parsed = parseRunArgs(["fix", "the", "test", "--json", "--max-steps", "4"]);
		expect(parsed).toEqual({
			ok: true,
			args: {
				task: "fix the test",
				json: true,
				maxSteps: 4,
				help: false,
				provider: undefined,
				model: undefined,
				apiKey: undefined,
				offline: false,
			},
		});
		expect(parseRunArgs(["task", "--max-steps=2"]).ok).toBe(true);
		expect(parseRunArgs([])).toEqual({ ok: false, error: "bad task: missing task" });
		expect(parseRunArgs(["task", "--max-steps", "0"]).ok).toBe(false);
		expect(parseRunArgs(["task", "--bogus"]).ok).toBe(false);
		const stderr: string[] = [];
		const exitCode = await runHeadlessCliCommand([], {
			cwd: makeTempDir(),
			agentDir: makeTempDir(),
			stdout: () => {},
			stderr: (line) => stderr.push(line),
			createHost: async () => {
				throw new Error("should not create a session");
			},
		});
		expect(exitCode).toBe(2);
		expect(stderr[0]).toContain("bad task");

		const harness = await createHarness({ responses: ["unused"] });
		harnesses.push(harness);
		await expect(
			runHeadlessTask({
				task: "   ",
				cwd: harness.tempDir,
				session: harness.session,
				model: harness.session.model,
				modelRuntime: harness.session.modelRuntime,
			}),
		).rejects.toBeInstanceOf(HeadlessStartError);
	});

	it("builds the cap JSON flag and exits 1 for PARTIAL", async () => {
		const harness = await createHarness({
			responses: [
				{ toolCalls: [{ name: "write", args: { path: "cap.txt", content: "one\n" } }] },
				"unused",
			],
		});
		harnesses.push(harness);
		scriptRuntime(harness, [SCOPE_RESPONSE, PLAN_RESPONSE, VERIFIED_RESPONSE]);
		const stdout: string[] = [];
		const exitCode = await runHeadlessCliCommand(["write done into note.txt", "--json", "--max-steps", "1"], {
			cwd: harness.tempDir,
			agentDir: harness.tempDir,
			stdout: (line) => stdout.push(line),
			stderr: () => {},
			createHost: async () => ({
				session: harness.session,
				model: harness.session.model,
				modelRuntime: harness.session.modelRuntime,
				dispose: () => {},
			}),
		});
		expect(exitCode).toBe(1);
		expect(stdout).toHaveLength(1);
		const json = JSON.parse(stdout[0]!);
		expect(json).toMatchObject({ task: "write done into note.txt", verdict: "PARTIAL", capped: true });
	});
});
