import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Container } from "@earendil-works/pi-tui";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
	evidenceJsonPath,
	evidenceMarkdownPath,
	readStoredScope,
	readVerificationEvidence,
	renderVerificationMarkdown,
	writeStoredScope,
	writeVerificationEvidence,
} from "../src/aurel/evidence.ts";
import { findLatestProjectScope, findLatestProjectVerdict } from "../src/aurel/session-return.ts";
import { computeTreeState } from "../src/aurel/tree-state.ts";
import { VerificationWorkflow, type TaskScope, type VerificationVerdict } from "../src/aurel/workflow.ts";
import { runVerifyCliCommand } from "../src/cli/verify-command.ts";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { createHarness, type Harness } from "./test-harness.ts";

const SCOPE: TaskScope = {
	objective: "update note.txt with a verified status",
	inScope: ["note.txt"],
	outOfScope: "all other files",
	criteria: [
		{ id: "C1", statement: "note.txt has a done status", command: "node check.mjs" },
		{ id: "C2", statement: "note.txt has a fixed owner", command: "node check.mjs" },
	],
};

const PASS_OUTPUT = `VERDICT: VERIFIED
C1: PASS
evidence: note.txt:1 has status done
C2: PASS
evidence: note.txt:2 has owner: fixed
GAPS:
- none`;

const FAIL_OUTPUT = `VERDICT: PARTIAL
C1: PASS
evidence: note.txt:1 has status done
C2: FAIL
evidence: note.txt:2 still says owner: none
GAPS:
- owner is not fixed`;

const VERDICT: VerificationVerdict = {
	verdict: "VERIFIED",
	timestamp: "2026-12-20T21:16:30.000Z",
	commands: ["node check.mjs"],
	criteria: [
		{ id: "C1", statement: SCOPE.criteria[0]!.statement, result: "PASS", evidence: "note.txt:1 has status done" },
		{ id: "C2", statement: SCOPE.criteria[1]!.statement, result: "PASS", evidence: "note.txt:2 has owner: fixed" },
	],
	gaps: [],
	treeState: "fingerprint-before-write",
};

const tempDirs: string[] = [];
const harnesses: Harness[] = [];

function makeTempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "aurel-stage13-"));
	tempDirs.push(dir);
	return dir;
}

function mockContext(harness: Harness, workflow = new VerificationWorkflow(), sessionManager = harness.sessionManager): any {
	const context: any = {
		workflow,
		session: harness.session,
		sessionManager,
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
		verificationRestored: false,
		staleOfferShown: false,
		lastAutoVerifyEntryId: undefined,
		previousProjectVerdict: undefined,
		version: "0.1.0",
		editor: { setText: vi.fn() },
		showError: vi.fn(),
		showWarning: vi.fn(),
		showExtensionEditor: vi.fn(),
		flushPendingBashComponents: vi.fn(),
		checkShutdownRequested: async () => {},
	};
	const methods = [
		"applyVerifierOutput",
		"appendWorkflowEntry",
		"addWorkflowCard",
		"addWorkflowNotice",
		"restoreWorkflowState",
		"getReturnCheck",
		"markWorkflowStale",
		"getOriginalUserRequest",
	];
	for (const name of methods) {
		context[name] = (InteractiveMode.prototype as unknown as Record<string, (...args: any[]) => any>)[name]!.bind(context);
	}
	return context;
}

beforeAll(() => {
	initTheme("ember");
});

afterEach(() => {
	while (harnesses.length > 0) harnesses.pop()?.cleanup();
	while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe("stage 13 evidence on disk", () => {
	it("writes last-verify.json and last-verify.md, appends .aurel/ to .gitignore once, and stays silent without .gitignore", () => {
		const dir = makeTempDir();
		writeFileSync(join(dir, "note.txt"), "status: done\nowner: fixed\n");
		writeFileSync(join(dir, ".gitignore"), "node_modules\n");

		const evidence = writeVerificationEvidence(dir, { ...VERDICT }, { scope: SCOPE });
		const afterFirst = computeTreeState(dir);
		expect(evidence.treeState).toBe(afterFirst);
		expect(existsSync(evidenceJsonPath(dir))).toBe(true);
		expect(existsSync(evidenceMarkdownPath(dir))).toBe(true);
		const json = JSON.parse(readFileSync(evidenceJsonPath(dir), "utf8"));
		expect(json.timestamp).toBe(VERDICT.timestamp);
		expect(json.verdict).toBe("VERIFIED");
		expect(json.criteria).toHaveLength(2);
		expect(json.criteria[0]).toMatchObject({ id: "C1", result: "PASS", evidence: "note.txt:1 has status done" });
		expect(json.commands).toEqual(["node check.mjs"]);
		expect(json.treeState).toBe(afterFirst);
		expect(json.commit).toBeUndefined();

		const markdown = readFileSync(evidenceMarkdownPath(dir), "utf8");
		expect(markdown).toContain("# Last verification");
		expect(markdown).toContain("**VERIFIED**");
		expect(markdown).toContain("2026-12-20 21:16:30 UTC");
		expect(markdown).toContain("node check.mjs");
		expect(markdown).toContain("**C1** PASS");
		expect(markdown).toContain("note.txt:2 has owner: fixed");
		expect(markdown).toContain(afterFirst);
		expect(readFileSync(join(dir, ".gitignore"), "utf8")).toBe("node_modules\n.aurel/\n");
		expect(renderVerificationMarkdown(evidence)).toBe(markdown);

		// Writing evidence again does not change the fingerprint and does not duplicate the ignore entry.
		writeVerificationEvidence(dir, { ...VERDICT });
		expect(computeTreeState(dir)).toBe(afterFirst);
		expect(readFileSync(join(dir, ".gitignore"), "utf8")).toBe("node_modules\n.aurel/\n");

		const silentDir = makeTempDir();
		writeFileSync(join(silentDir, "note.txt"), "status: done\nowner: fixed\n");
		const silentBefore = computeTreeState(silentDir);
		writeVerificationEvidence(silentDir, { ...VERDICT });
		expect(existsSync(join(silentDir, ".gitignore"))).toBe(false);
		expect(computeTreeState(silentDir)).toBe(silentBefore);
	});

	it("records the commit when the project has one", () => {
		const dir = makeTempDir();
		writeFileSync(join(dir, "note.txt"), "status: done\nowner: fixed\n");
		execFileSync("git", ["init", "-q"], { cwd: dir });
		execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
		execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
		execFileSync("git", ["add", "note.txt"], { cwd: dir });
		execFileSync("git", ["commit", "-q", "-m", "initial"], { cwd: dir });
		const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).trim();
		writeVerificationEvidence(dir, { ...VERDICT });
		const evidence = readVerificationEvidence(dir)!;
		expect(evidence.commit).toBe(head);
		expect(readFileSync(evidenceMarkdownPath(dir), "utf8")).toContain(head);
	});

	it("stores scope for the CLI and can fall back to a saved session", async () => {
		const dir = makeTempDir();
		expect(readStoredScope(dir)).toBeUndefined();
		expect(await findLatestProjectScope(dir)).toBeUndefined();
		writeStoredScope(dir, SCOPE);
		expect(readStoredScope(dir)).toEqual(SCOPE);
		expect(await findLatestProjectScope(dir)).toEqual(SCOPE);

		const sessionDir = makeTempDir();
		const bare = makeTempDir();
		const session = SessionManager.create(bare, sessionDir);
		session.appendMessage({ role: "user", content: "work", timestamp: Date.now() } as any);
		session.appendCustomEntry("aurel.scope", SCOPE);
		expect(await findLatestProjectScope(bare, sessionDir)).toEqual(SCOPE);
	});

	it("reads the fingerprint from last-verify.json for freshness after restart", async () => {
		const harness = await createHarness();
		harnesses.push(harness);
		writeFileSync(join(harness.tempDir, "note.txt"), "status: done\nowner: fixed\n");
		const first = mockContext(harness);
		first.applyVerifierOutput(PASS_OUTPUT, SCOPE);
		expect(first.workflow.state).toBe("verified");
		expect(existsSync(evidenceJsonPath(harness.tempDir))).toBe(true);
		const saved = readVerificationEvidence(harness.tempDir)!;
		expect(saved.treeState).toBe(computeTreeState(harness.tempDir));

		// Restart with a fresh session and no session log entries: freshness comes from the file.
		const restarted = mockContext(harness, new VerificationWorkflow(), SessionManager.inMemory(harness.tempDir));
		restarted.restoreWorkflowState();
		expect(restarted.workflow.state).toBe("verified");
		const fresh = restarted.getReturnCheck();
		expect(fresh.state).toBe("verified");
		expect(fresh.text).toContain("nothing changed since.");
		expect((await findLatestProjectVerdict(harness.tempDir))?.treeState).toBe(saved.treeState);

		writeFileSync(join(harness.tempDir, "note.txt"), "status: done\nowner: changed\n");
		const stale = restarted.getReturnCheck();
		expect(stale.state).toBe("stale");
		expect(stale.text).toContain("files changed since.");
	});
});

describe("stage 13 aurel verify", () => {
	it("prints one actionable line and exits 2 when no scope is stored", async () => {
		const dir = makeTempDir();
		const stdout: string[] = [];
		const stderr: string[] = [];
		const createHost = vi.fn();
		const exit = await runVerifyCliCommand([], {
			cwd: dir,
			agentDir: dir,
			stdout: (line) => stdout.push(line),
			stderr: (line) => stderr.push(line),
			createHost,
		});
		expect(exit).toBe(2);
		expect(createHost).not.toHaveBeenCalled();
		expect(stdout).toEqual([]);
		expect(stderr).toEqual(["no stored scope. run /scope first."]);
	});

	it("runs only the verifier, prints the text card, writes evidence, and maps verdicts to exit 0 and 1", async () => {
		const harness = await createHarness();
		harnesses.push(harness);
		writeStoredScope(harness.tempDir, SCOPE);
		writeFileSync(join(harness.tempDir, "note.txt"), "status: done\nowner: fixed\n");
		let output = PASS_OUTPUT;
		const verifier = vi.fn(async () => ({ output, prompt: "", toolNames: [] }));
		const dispose = vi.fn();
		const createHost = async () => ({
			session: harness.session,
			model: harness.session.model,
			modelRuntime: harness.session.modelRuntime,
			dispose,
		});

		const stdout: string[] = [];
		const stderr: string[] = [];
		const passExit = await runVerifyCliCommand([], {
			cwd: harness.tempDir,
			agentDir: harness.tempDir,
			stdout: (line) => stdout.push(line),
			stderr: (line) => stderr.push(line),
			createHost,
			runVerifier: verifier as any,
		});
		expect(passExit).toBe(0);
		expect(stderr).toEqual([]);
		expect(verifier).toHaveBeenCalledTimes(1);
		expect(dispose).toHaveBeenCalledTimes(1);
		const text = stdout.join("\n");
		expect(text).toContain("verify");
		expect(text).toContain("VERIFIED");
		expect(text).toContain("2/2 passed");
		expect(text).toContain("✓ PASS  C1");
		expect(text).toContain("note.txt:1 has status done");
		const evidence = readVerificationEvidence(harness.tempDir)!;
		expect(evidence.verdict).toBe("VERIFIED");
		expect(evidence.commands).toEqual(["node check.mjs"]);
		expect(evidence.treeState).toBe(computeTreeState(harness.tempDir));

		output = FAIL_OUTPUT;
		stdout.length = 0;
		const failExit = await runVerifyCliCommand([], {
			cwd: harness.tempDir,
			agentDir: harness.tempDir,
			stdout: (line) => stdout.push(line),
			stderr: (line) => stderr.push(line),
			createHost,
			runVerifier: verifier as any,
		});
		expect(failExit).toBe(1);
		expect(stdout.join("\n")).toContain("PARTIAL");
		expect(stdout.join("\n")).toContain("owner is not fixed");
		expect(readVerificationEvidence(harness.tempDir)?.verdict).toBe("PARTIAL");
	});

	it("keeps the CI example short and runs aurel verify", () => {
		const ci = readFileSync(join(import.meta.dirname, "..", "..", "..", "docs", "ci.md"), "utf8");
		expect(ci).toContain("aurel verify");
		expect(ci).toContain("runs-on:");
		expect(ci.match(/runs-on:/g)).toHaveLength(1);
	});
});
