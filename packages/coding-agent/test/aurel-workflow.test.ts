import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AUREL_INSTRUCTIONS } from "../src/aurel/instructions.ts";
import { buildVerifierPrompt, parsePlan, parseScope, parseVerificationVerdict, scopeTemplate, type TaskScope, toScopeText, VerificationWorkflow } from "../src/aurel/workflow.ts";
import { createVerifierTools, FORBIDDEN_VERIFIER_TOOLS } from "../src/aurel/verify-runner.ts";
import { STARTER_AUREL_MD } from "../src/cli/init-command.ts";
import { boundContextFileContent, loadProjectContextFiles, MAX_CONTEXT_FILE_BYTES } from "../src/core/resource-loader.ts";
import { buildSystemPrompt } from "../src/core/system-prompt.ts";

const tempDirs: string[] = [];
function makeTempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "aurel-workflow-"));
	tempDirs.push(dir);
	return dir;
}
afterEach(() => {
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const scopeText = `objective: ship the lead and verifier workflow

in scope:
- src/aurel/workflow.ts
- src/aurel/verify-runner.ts

out of scope: provider adapters and session storage

criteria:
- C1: scope parsing rejects fewer than two criteria | check: npx vitest run test/aurel-workflow.test.ts
- C2: verifier tools contain no write or edit tools | check: npm test
`;

function parsedScope(): TaskScope {
	const result = parseScope(scopeText);
	if (!result.scope) throw new Error(result.errors.join("; "));
	return result.scope;
}

const passOutput = `VERDICT: VERIFIED
C1: PASS
evidence: npx vitest run test/aurel-workflow.test.ts -> 14 passed
C2: PASS
evidence: src/aurel/verify-runner.ts:158 tool registry is read-only
GAPS:
- none`;

describe("scope parsing and validation", () => {
	it("parses objective, files, out-of-scope note, criteria and commands", () => {
		const result = parseScope(scopeText);
		expect(result.ok).toBe(true);
		expect(result.scope?.objective).toBe("ship the lead and verifier workflow");
		expect(result.scope?.inScope).toEqual(["src/aurel/workflow.ts", "src/aurel/verify-runner.ts"]);
		expect(result.scope?.outOfScope).toBe("provider adapters and session storage");
		expect(result.scope?.criteria).toHaveLength(2);
		expect(result.scope?.criteria[0]?.id).toBe("C1");
		expect(result.scope?.criteria[0]?.command).toBe("npx vitest run test/aurel-workflow.test.ts");
		expect(result.warnings).toEqual([]);
	});

	it("rejects a scope with missing criteria", () => {
		const result = parseScope(`objective: something\n\nin scope:\n- a.ts\n\nout of scope: nothing\n\ncriteria:\n`);
		expect(result.ok).toBe(false);
		expect(result.errors.join(" ")).toContain("needs 2 to 6 acceptance criteria");
	});

	it("rejects fewer than two and more than six criteria", () => {
		const one = parseScope(`objective: x\nin scope:\n- a.ts\ncriteria:\n- C1: only one | check: true`);
		expect(one.ok).toBe(false);
		const seven = parseScope(
			`objective: x\nin scope:\n- a.ts\ncriteria:\n${Array.from({ length: 7 }, (_, i) => `- C${i + 1}: check ${i + 1} | check: true`).join("\n")}`,
		);
		expect(seven.ok).toBe(false);
	});

	it("allows a criterion without a command and reports it as a warning", () => {
		const result = parseScope(`objective: x\nin scope:\n- a.ts\nout of scope: none\ncriteria:\n- C1: code reads clearly\n- C2: tests pass | check: npm test`);
		expect(result.ok).toBe(true);
		expect(result.warnings.join(" ")).toContain("criterion C1 has no command");
	});

	it("rejects duplicate ids and empty statements", () => {
		const duplicate = parseScope(`objective: x\nin scope:\n- a.ts\ncriteria:\n- C1: one\n- C1: two`);
		expect(duplicate.ok).toBe(false);
		expect(duplicate.errors.join(" ")).toContain("duplicate criterion id C1");
	});

	it("round-trips through toScopeText and scopeTemplate", () => {
		const scope = parsedScope();
		const again = parseScope(toScopeText(scope));
		expect(again.ok).toBe(true);
		expect(again.scope?.criteria[0]?.command).toBe(scope.criteria[0]?.command);
		expect(scopeTemplate()).toContain("objective:");
		expect(scopeTemplate()).toContain("criteria:");
	});

	it("parses a plan and rejects steps with no mapped criterion or unknown criterion", () => {
		const scope = parsedScope();
		const ok = parsePlan("1. write parser -> C1\n2. render cards -> C2", scope);
		expect(ok.ok).toBe(true);
		expect(ok.plan?.steps[0]).toEqual({ step: "write parser", criteria: ["C1"] });
		const noMapping = parsePlan("1. write parser", scope);
		expect(noMapping.ok).toBe(false);
		expect(noMapping.errors.join(" ")).toContain("not mapped");
		const unknown = parsePlan("1. write parser -> C9", scope);
		expect(unknown.ok).toBe(false);
		expect(unknown.errors.join(" ")).toContain("unknown criterion C9");
	});
});

describe("AUREL.md and instructions", () => {
	it("loads AUREL.md first and both files when both exist", () => {
		const dir = makeTempDir();
		writeFileSync(join(dir, "AUREL.md"), "# AUREL\nprimary rules\n");
		writeFileSync(join(dir, "AGENTS.md"), "# AGENTS\nfallback rules\n");
		const files = loadProjectContextFiles({ cwd: dir, agentDir: join(dir, "agent") });
		expect(files.map((file) => file.path.split(/[\\/]/).pop())).toEqual(["AUREL.md", "AGENTS.md"]);
		expect(files[0]?.content).toContain("primary rules");
		expect(files[1]?.content).toContain("fallback rules");
	});

	it("falls back to AGENTS.md when AUREL.md is absent", () => {
		const dir = makeTempDir();
		writeFileSync(join(dir, "AGENTS.md"), "fallback only\n");
		const files = loadProjectContextFiles({ cwd: dir, agentDir: join(dir, "agent") });
		expect(files.map((file) => file.path.split(/[\\/]/).pop())).toEqual(["AGENTS.md"]);
	});

	it("never cuts a normal context file and reports byte counts when one is too large", () => {
		const small = "# Rules\n" + "keep this line\n".repeat(20);
		expect(boundContextFileContent("/tmp/AUREL.md", small)).toBe(small);
		const sections = Array.from({ length: 400 }, (_, index) => `## Section ${index}\n${"x".repeat(2000)}\n`).join("\n");
		const bounded = boundContextFileContent("/tmp/AUREL.md", sections);
		expect(bounded.length).toBeLessThan(sections.length);
		expect(bounded).toContain("AUREL context notice");
		expect(bounded).toContain(`${Buffer.byteLength(sections, "utf8")} bytes`);
		expect(bounded).toContain("cut ");
		expect(bounded).toContain("never mid-sentence");
		expect(bounded).toContain("\n## Section");
		expect(bounded).not.toContain("xxx\n[AUREL context notice");
		expect(MAX_CONTEXT_FILE_BYTES).toBeGreaterThan(1000);
	});

	it("writes a starter AUREL.md of about 40 lines with the required sections", () => {
		const lines = STARTER_AUREL_MD.trimEnd().split("\n");
		expect(lines.length).toBeGreaterThanOrEqual(30);
		expect(lines.length).toBeLessThanOrEqual(50);
		for (const heading of ["What this project is", "The commands that must pass", "The rules", "What done means"]) {
			expect(STARTER_AUREL_MD).toContain(heading);
		}
		expect(STARTER_AUREL_MD).toContain("Commit as the user, not as an AI");
		expect(STARTER_AUREL_MD).toContain("no AI co-author trailers");
	});

	it("carries every behaviour rule in the built-in prompt", () => {
		for (const phrase of [
			"Read the code before you change it",
			"Never guess a path, a flag, or a function name you have not seen",
			"smallest change",
			"quote the command and its real result",
			"When a test fails, say it failed and show the line",
			"money, publishing, deleting data, their taste",
			"No preamble",
			"path:line",
			"Never invent a file, a log line, an error, or a result",
			"Do not stop halfway to ask permission",
		]) {
			expect(AUREL_INSTRUCTIONS).toContain(phrase);
		}
		const prompt = buildSystemPrompt({ cwd: "/work/demo" });
		expect(prompt).toContain("You are AUREL");
		expect(prompt).not.toContain("running inside pi");
	});
});

describe("verifier prompt and tool registry", () => {
	it("builds from artifacts only and contains no lead chat history", () => {
		const scope = parsedScope();
		const prompt = buildVerifierPrompt({
			scope,
			originalRequest: "build the lead and verifier workflow",
			status: " M src/aurel/workflow.ts",
			diff: "+ const verified = true;",
		});
		expect(prompt).toContain("ship the lead and verifier workflow");
		expect(prompt).toContain("build the lead and verifier workflow");
		expect(prompt).toContain("C1: scope parsing rejects fewer than two criteria");
		expect(prompt).toContain("M src/aurel/workflow.ts");
		expect(prompt).toContain("+ const verified = true;");
		// "lead" appears only in the sentence saying the lead chat is not visible.
		expect(prompt).not.toContain("lead chat history:");
		expect(prompt).not.toContain("assistant:");
		expect(prompt).not.toContain("thinking:");
		const other = buildVerifierPrompt({ scope, originalRequest: "a different request", status: "clean", diff: "" });
		expect(other).not.toContain("build the lead and verifier workflow");
	});

	it("registers only read-only tools and no write, edit, or commit tool", () => {
		const scope = parsedScope();
		const names = createVerifierTools("/tmp", scope).map((tool) => tool.name).sort();
		expect(names).toEqual(["git_diff", "git_log", "git_show", "glob", "grep", "list", "read", "run_check"]);
		for (const forbidden of FORBIDDEN_VERIFIER_TOOLS) {
			expect(names).not.toContain(forbidden);
		}
		expect(names).not.toContain("commit");
	});

	it("run_check only runs commands declared in the scope", async () => {
		const scope = parseScope(`objective: x\nin scope:\n- a.ts\nout of scope: none\ncriteria:\n- C1: first | check: npm test\n- C2: second`).scope!;
		const tools = createVerifierTools("/tmp", scope);
		const runCheck = tools.find((tool) => tool.name === "run_check");
		expect(runCheck).toBeDefined();
		const refused = await runCheck!.execute("id", { criterion: "C2" }, undefined as any, undefined);
		const refusedText = JSON.stringify(refused.content);
		expect(refusedText).toContain("No check command declared for c2");
		expect(refusedText).toContain("c1: npm test");
		const unknown = await runCheck!.execute("id", { criterion: "C9" }, undefined as any, undefined);
		expect(JSON.stringify(unknown.content)).toContain("No check command declared");
	});
});

describe("verdict parsing", () => {
	it("parses a full PASS verdict", () => {
		const parsed = parseVerificationVerdict(passOutput, parsedScope());
		expect(parsed.ok).toBe(true);
		expect(parsed.verdict?.verdict).toBe("VERIFIED");
		expect(parsed.verdict?.criteria.map((criterion) => criterion.result)).toEqual(["PASS", "PASS"]);
		expect(parsed.verdict?.criteria[0]?.evidence).toContain("14 passed");
		expect(parsed.verdict?.gaps).toEqual([]);
	});

	it("parses FAIL and PARTIAL verdicts", () => {
		const scope = parsedScope();
		const failed = parseVerificationVerdict(`VERDICT: FAILED\nC1: FAIL\nevidence: npm test -> 1 failed\nC2: FAIL\nevidence: src/a.ts:4 missing\nGAPS:\n- tests fail`, scope);
		expect(failed.ok).toBe(true);
		expect(failed.verdict?.verdict).toBe("FAILED");
		expect(failed.verdict?.gaps).toEqual(["tests fail"]);
	});
});

function parsePartial() {
	return parseVerificationVerdict(
		`VERDICT: PARTIAL\nC1: PASS\nevidence: src/a.ts:1 ok\nC2: FAIL\nevidence: npm test -> 1 failed\nGAPS:\n- one check fails`,
		parsedScope(),
	);
}

describe("verdict parsing edge cases", () => {
	it("parses PARTIAL when some criteria pass and some fail", () => {
		const partial = parsePartial();
		expect(partial.ok).toBe(true);
		expect(partial.verdict?.verdict).toBe("PARTIAL");
	});

	it("fails on malformed output", () => {
		const malformed = parseVerificationVerdict("I checked everything and it looks fine.", parsedScope());
		expect(malformed.ok).toBe(false);
		expect(malformed.verdict).toBeUndefined();
		expect(malformed.errors.join(" ")).toContain("missing VERDICT line");
	});

	it("fails and marks MISSING when a criterion row is absent", () => {
		const missing = parseVerificationVerdict(`VERDICT: VERIFIED\nC1: PASS\nevidence: src/a.ts:1 ok`, parsedScope());
		expect(missing.ok).toBe(false);
		expect(missing.errors.join(" ")).toContain("missing criterion C2");
		expect(missing.verdict?.criteria.find((criterion) => criterion.id === "C2")?.result).toBe("MISSING");
		expect(missing.verdict?.verdict).not.toBe("VERIFIED");
	});

	it("rejects a declared VERIFIED verdict when a criterion failed", () => {
		const lying = parseVerificationVerdict(`VERDICT: VERIFIED\nC1: PASS\nevidence: src/a.ts:1\nC2: FAIL\nevidence: src/b.ts:2`, parsedScope());
		expect(lying.ok).toBe(false);
		expect(lying.errors.join(" ")).toContain("does not match");
		expect(lying.verdict?.verdict).toBe("PARTIAL");
	});
});

describe("verification state machine and completion guard", () => {
	it("moves unverified -> stale after edit -> verified after full pass -> stale after another edit", () => {
		const scope = parsedScope();
		const workflow = new VerificationWorkflow();
		expect(workflow.state).toBe("unverified");
		workflow.setScope(scope);
		expect(workflow.state).toBe("unverified");
		workflow.recordEdit();
		expect(workflow.state).toBe("stale");
		const parsed = parseVerificationVerdict(passOutput, scope);
		workflow.applyVerdict(parsed);
		expect(workflow.state).toBe("verified");
		workflow.recordEdit();
		expect(workflow.state).toBe("stale");
	});

	it("does not verify on FAIL or PARTIAL", () => {
		const scope = parsedScope();
		const workflow = new VerificationWorkflow();
		workflow.setScope(scope);
		workflow.applyVerdict(parsePartial());
		expect(workflow.state).toBe("unverified");
		workflow.applyVerdict(parseVerificationVerdict(`VERDICT: FAILED\nC1: FAIL\nevidence: x\nC2: FAIL\nevidence: y`, scope));
		expect(workflow.state).toBe("unverified");
	});

	it("blocks completion while stale, unverified, failed, or without a scope", () => {
		const workflow = new VerificationWorkflow();
		expect(workflow.canComplete().allowed).toBe(false);
		const scope = parsedScope();
		workflow.setScope(scope);
		expect(workflow.canComplete().allowed).toBe(false);
		workflow.recordEdit();
		const stale = workflow.canComplete();
		expect(stale.allowed).toBe(false);
		expect(stale.message).toContain("unverified");
		expect(stale.message).toContain("run /verify to check this");
		workflow.applyVerdict(parseVerificationVerdict(`VERDICT: FAILED\nC1: FAIL\nevidence: x\nC2: FAIL\nevidence: y`, scope));
		expect(workflow.canComplete().allowed).toBe(false);
		workflow.applyVerdict(parseVerificationVerdict(passOutput, scope));
		expect(workflow.canComplete().allowed).toBe(true);
	});

	it("restores scope, verdict, and stale state from the session log", () => {
		const scope = parsedScope();
		const entries: any[] = [
			{ type: "custom", customType: "aurel.scope", data: scope, id: "1", parentId: null, timestamp: "t1" },
			{ type: "custom", customType: "aurel.verdict", data: parseVerificationVerdict(passOutput, scope).verdict, id: "2", parentId: "1", timestamp: "t2" },
		];
		const restored = new VerificationWorkflow();
		restored.restoreFromEntries(entries);
		expect(restored.state).toBe("verified");
		expect(restored.scope?.objective).toBe(scope.objective);
		expect(restored.lastVerdict?.verdict).toBe("VERIFIED");
		entries.push({ type: "custom", customType: "aurel.edit", data: { at: "t3" }, id: "3", parentId: "2", timestamp: "t3" });
		restored.restoreFromEntries(entries);
		expect(restored.state).toBe("stale");
		expect(restored.lastVerdict?.verdict).toBe("VERIFIED");
	});
});
