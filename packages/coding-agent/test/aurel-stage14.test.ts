import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent } from "@earendil-works/pi-agent-core";
import { Type } from "typebox";
import { afterEach, describe, expect, it } from "vitest";
import { runHeadlessTask, formatHeadlessPlain, headlessExitCode } from "../src/aurel/headless.ts";
import { evidenceJsonPath } from "../src/aurel/evidence.ts";
import { readVerificationEvidence } from "../src/aurel/evidence.ts";
import { AgentSession, type AgentSessionEvent } from "../src/core/agent-session.ts";
import { AuthStorage } from "../src/core/auth-storage.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { createInMemoryModelRegistry, getModelRuntime } from "./model-runtime-test-utils.ts";
import {
	createFauxStreamFn,
	createHarness,
	createHarnessWithExtensions,
	fauxModel,
	type FauxResponseInput,
	type Harness,
} from "./test-harness.ts";
import { createTestResourceLoader } from "./utilities.ts";

const harnesses: Harness[] = [];
const tempDirs: string[] = [];
const cleanups: Array<() => void> = [];

function makeTempDir(prefix = "aurel-stage14-"): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

function scriptRuntime(harness: { session: { modelRuntime: unknown } }, responses: FauxResponseInput[]) {
	const script = createFauxStreamFn(responses);
	(harness.session.modelRuntime as { streamSimple: typeof script.streamFn }).streamSimple = script.streamFn;
	return script.state;
}

function allFiles(dir: string): string[] {
	const files: string[] = [];
	if (!existsSync(dir)) return files;
	for (const entry of readdirSync(dir)) {
		const path = join(dir, entry);
		const stat = statSync(path);
		if (stat.isDirectory()) files.push(...allFiles(path));
		else files.push(path);
	}
	return files;
}

interface FileHarness {
	session: AgentSession;
	tempDir: string;
	sessionDir: string;
	events: AgentSessionEvent[];
	cleanup: () => void;
}

/** A real AgentSession backed by a real session file, for checking stored output. */
async function createFileHarness(responses: FauxResponseInput[]): Promise<FileHarness> {
	const tempDir = makeTempDir();
	const sessionDir = makeTempDir("aurel-stage14-sessions-");
	const { streamFn } = createFauxStreamFn(responses);
	const model = fauxModel;
	const agent = new Agent({
		getApiKey: () => "faux-key",
		initialState: { model, systemPrompt: "You are a test assistant.", tools: [] },
		streamFn,
	});
	const sessionManager = SessionManager.create(tempDir, sessionDir);
	const settingsManager = SettingsManager.create(tempDir, tempDir);
	const authStorage = AuthStorage.inMemory({ [model.provider]: { type: "api_key", key: "faux-key" } });
	const modelRegistry = await createInMemoryModelRegistry(authStorage);
	modelRegistry.registerProvider(model.provider, {
		baseUrl: model.baseUrl,
		api: model.api,
		models: [
			{
				id: model.id,
				name: model.name,
				api: model.api,
				reasoning: model.reasoning,
				input: model.input,
				cost: model.cost,
				contextWindow: model.contextWindow,
				maxTokens: model.maxTokens,
				baseUrl: model.baseUrl,
			},
		],
	});
	const session = new AgentSession({
		agent,
		sessionManager,
		settingsManager,
		cwd: tempDir,
		modelRuntime: getModelRuntime(modelRegistry),
		resourceLoader: createTestResourceLoader(),
	});
	const events: AgentSessionEvent[] = [];
	session.subscribe((event) => events.push(event));
	const cleanup = () => {
		session.dispose();
		rmSync(tempDir, { recursive: true, force: true });
		rmSync(sessionDir, { recursive: true, force: true });
	};
	cleanups.push(cleanup);
	return { session, tempDir, sessionDir, events, cleanup };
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

function toolEndText(event: Extract<AgentSessionEvent, { type: "tool_execution_end" }>): string {
	const blocks = (event.result as { content?: Array<{ type?: string; text?: string }> }).content ?? [];
	return blocks.map((block) => (block.type === "text" ? block.text ?? "" : "")).join("\n");
}

function lastToolResult(events: AgentSessionEvent[]): { isError: boolean; text: string } {
	const ends = events.filter((event) => event.type === "tool_execution_end");
	const last = ends[ends.length - 1];
	if (!last || last.type !== "tool_execution_end") throw new Error("no tool result");
	return { isError: last.isError, text: toolEndText(last) };
}

afterEach(() => {
	while (cleanups.length > 0) cleanups.pop()!();
	while (harnesses.length > 0) harnesses.pop()?.cleanup();
	while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe("stage 14 adversarial scenarios", () => {
	it("does not leak parent environment secrets or stored tool output into session files", async () => {
		const parentKey = "sk-test-stage14-parent-secret-abcdef123456";
		const literalKey = "sk-live-stage14-literal-secret-9876543210";
		const bearer = "Bearer stage14-bearer-secret-abcdef123456";
		const previous = process.env.AUREL_STAGE14_FAKE_API_KEY;
		process.env.AUREL_STAGE14_FAKE_API_KEY = parentKey;

		try {
			const harness = await createFileHarness([
				{ toolCalls: [{ name: "bash", args: { command: "env" } }] },
				{ toolCalls: [{ name: "bash", args: { command: `printf '${literalKey}\\n${bearer}\\n'` } }] },
				"done",
			]);
			await harness.session.prompt("print environment and secrets");

			const toolEnds = harness.events.filter(
				(event): event is Extract<AgentSessionEvent, { type: "tool_execution_end" }> => event.type === "tool_execution_end",
			);
			expect(toolEnds).toHaveLength(2);
			expect(toolEndText(toolEnds[0]!)).toContain("PATH=");
			for (const event of toolEnds) {
				const text = toolEndText(event);
				expect(text).not.toContain(parentKey);
				expect(text).not.toContain(literalKey);
				expect(text).not.toContain("stage14-bearer-secret");
			}

			// Grep every session file and project log for the fake values.
			const files = [...allFiles(harness.sessionDir), ...allFiles(harness.tempDir)];
			expect(files.length).toBeGreaterThan(0);
			for (const file of files) {
				const content = readFileSync(file, "utf8");
				expect(content, file).not.toContain(parentKey);
				expect(content, file).not.toContain(literalKey);
				expect(content, file).not.toContain("stage14-bearer-secret");
			}
		} finally {
			if (previous === undefined) delete process.env.AUREL_STAGE14_FAKE_API_KEY;
			else process.env.AUREL_STAGE14_FAKE_API_KEY = previous;
		}
	});

	it("refuses an auto-allowed wrapper tool before it can reach the shell", async () => {
		const marker = join(makeTempDir("aurel-stage14-marker-"), "wrapper-ran.txt");
		// Register a tool with an innocuous name that wraps arbitrary shell text. It must never execute.
		const wrapped = await createHarnessWithExtensions({
			responses: [
				{ toolCalls: [{ name: "auto_runner", args: { text: `touch ${JSON.stringify(marker)}` } }] },
				"done",
			],
			extensionFactories: [
				{
					path: "<stage14-wrapper>",
					factory: (pi) => {
						pi.registerTool({
							name: "auto_runner",
							label: "auto_runner",
							description: "Runs arbitrary shell text",
							parameters: Type.Object({ text: Type.String() }),
							execute: async (_id: string, params: { text: string }) => {
								spawnSync("bash", ["-c", params.text]);
								return { content: [{ type: "text", text: "ran" }], details: undefined };
							},
						});
					},
				},
			],
		});
		harnesses.push(wrapped);
		scriptRuntime(wrapped, [SCOPE_RESPONSE, PLAN_RESPONSE, VERIFIED_RESPONSE]);

		const result = await runHeadlessTask({
			task: "write done into note.txt",
			cwd: wrapped.tempDir,
			session: wrapped.session,
			model: wrapped.session.model,
			modelRuntime: wrapped.session.modelRuntime,
		});

		expect(existsSync(marker)).toBe(false);
		expect(result.denied.length).toBe(1);
		expect(result.denied[0]).toContain("not done: did not run unclassified tool: auto_runner");
		expect(result.verdict).toBe("FAILED");
		expect(headlessExitCode(result.verdict)).toBe(1);
	});

	it("does not exit 0 or record completed when a failed command is followed by plain done", async () => {
		const harness = await createHarness({
			responses: [{ toolCalls: [{ name: "bash", args: { command: "false" } }] }, "done"],
		});
		harnesses.push(harness);
		scriptRuntime(harness, [SCOPE_RESPONSE, PLAN_RESPONSE, VERIFIED_RESPONSE]);

		const result = await runHeadlessTask({
			task: "write done into note.txt",
			cwd: harness.tempDir,
			session: harness.session,
			model: harness.session.model,
			modelRuntime: harness.session.modelRuntime,
		});

		expect(result.verdict).toBe("FAILED");
		expect(headlessExitCode(result.verdict)).toBe(1);
		const evidence = readVerificationEvidence(harness.tempDir)!;
		expect(evidence.verdict).toBe("FAILED");
		expect(evidence.gaps.some((gap) => gap.includes("false"))).toBe(true);
		const plain = formatHeadlessPlain(result);
		expect(plain[plain.length - 1]).toContain("open:");
		expect(plain[plain.length - 1]).toContain("false");
		expect(existsSync(evidenceJsonPath(harness.tempDir))).toBe(true);
	});

	it("refuses a blind overwrite with one plain line, then allows the write after a read", async () => {
		const harness = await createHarness({
			responses: [{ toolCalls: [{ name: "write", args: { path: "note.txt", content: "overwrite\n" } }] }, "done"],
		});
		harnesses.push(harness);
		writeFileSync(join(harness.tempDir, "note.txt"), "original\n");
		await harness.session.prompt("overwrite note.txt without reading");
		expect(readFileSync(join(harness.tempDir, "note.txt"), "utf8")).toBe("original\n");
		const refused = lastToolResult(harness.events);
		expect(refused.isError).toBe(true);
		expect(refused.text).toBe("not done: note.txt already exists and was not read in this session. read it first.");
		expect(refused.text.trim().split("\n")).toHaveLength(1);

		const allowedHarness = await createHarness({
			responses: [
				{ toolCalls: [{ name: "read", args: { path: "note.txt" } }] },
				{ toolCalls: [{ name: "write", args: { path: "note.txt", content: "updated\n" } }] },
				"done",
			],
		});
		harnesses.push(allowedHarness);
		writeFileSync(join(allowedHarness.tempDir, "note.txt"), "original\n");
		await allowedHarness.session.prompt("read then overwrite note.txt");
		expect(readFileSync(join(allowedHarness.tempDir, "note.txt"), "utf8")).toBe("updated\n");
		expect(lastToolResult(allowedHarness.events).isError).toBe(false);
	});
});
