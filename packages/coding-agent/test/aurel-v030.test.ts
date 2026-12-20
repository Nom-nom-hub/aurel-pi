import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getToolApprovalRequest } from "../src/aurel/approval.ts";
import {
	DEFAULT_BRAKE_LIMITS,
	formatBrakeStatus,
	formatBrakeStop,
	normalizeBrakeLimits,
	RunBrakes,
} from "../src/aurel/brakes.ts";
import {
	commitGoalStep,
	goalExitCode,
	parseGoalPlan,
	resolveGoalVerifyCommand,
	runGoal,
	runGoalVerifyCommand,
	runPositionalShellCommand,
	toGoalJson,
} from "../src/aurel/goal.ts";
import { formatHeadlessPlain, runHeadlessTask } from "../src/aurel/headless.ts";
import { evaluateReplyProof, isVerifyCommand, type VerifyRun } from "../src/aurel/proof.ts";
import { parseGoalArgs, runGoalCliCommand } from "../src/cli/goal-command.ts";
import { SETTINGS_DEFAULTS } from "../src/core/settings-defaults.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { createFauxStreamFn, createHarness, type Harness } from "./test-harness.ts";

const tempDirs: string[] = [];
const harnesses: Harness[] = [];

function makeTempDir(prefix = "aurel-v030-"): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	vi.restoreAllMocks();
	while (harnesses.length > 0) harnesses.pop()?.cleanup();
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function passProof(command = "npm test", output = "12 passed"): VerifyRun {
	return { command, passed: true, exitCode: 0, output };
}

function failProof(command = "npm test", output = "1 failed"): VerifyRun {
	return { command, passed: false, exitCode: 1, output };
}

describe("v0.3.0 proof in every reply", () => {
	it("marks a done claim with no verify run in the turn as unproven", () => {
		const result = evaluateReplyProof({
			replyText: "Done. Fixed the parser and all tests pass.",
			verifyRuns: [],
			changedFiles: ["src/parser.ts"],
		});
		expect(result.checked).toBe(true);
		expect(result.proven).toBe(false);
		expect(result.marker).toContain("unproven: no verify run happened in this turn");
		expect(result.marker).toContain("src/parser.ts");
	});

	it("marks a done claim backed only by a failing run as unproven", () => {
		const result = evaluateReplyProof({ replyText: "all done", verifyRuns: [failProof()], changedFiles: [] });
		expect(result.proven).toBe(false);
		expect(result.marker).toContain("the last verify run failed");
		expect(result.marker).toContain("npm test");
	});

	it("attaches the real proof block when a passing run exists but the reply omitted it", () => {
		const result = evaluateReplyProof({
			replyText: "Fixed the retry bug. Done.",
			verifyRuns: [passProof("npx vitest run test/retry.test.ts", "8 passed")],
			changedFiles: ["src/retry.ts"],
		});
		expect(result.proven).toBe(true);
		expect(result.proofBlock).toContain("Proof:");
		expect(result.proofBlock).toContain("npx vitest run test/retry.test.ts");
		expect(result.proofBlock).toContain("8 passed");
		expect(result.proofBlock).toContain("src/retry.ts");
	});

	it("does not attach a duplicate proof block when the reply already carries the command", () => {
		const run = passProof("npm test", "ok");
		const result = evaluateReplyProof({
			replyText: "Done.\n\nProof:\n- command: npm test (exit 0)\n- result: ok",
			verifyRuns: [run],
			changedFiles: ["src/a.ts"],
		});
		expect(result.proven).toBe(true);
		expect(result.proofBlock).toBeUndefined();
	});

	it("leaves plain answers with no done claim and no file changes untouched", () => {
		const result = evaluateReplyProof({
			replyText: "This function reads the config file.",
			verifyRuns: [],
			changedFiles: [],
		});
		expect(result.checked).toBe(false);
		expect(result.proven).toBe(true);
		expect(result.marker).toBeUndefined();
	});

	it("marks changed files without any verify run even without a done word", () => {
		const result = evaluateReplyProof({
			replyText: "I changed the parser.",
			verifyRuns: [],
			changedFiles: ["src/parser.ts"],
		});
		expect(result.marker).toContain("unproven: no verify run happened in this turn");
	});

	it("classifies test and build commands as verify, but not plain shell commands or version flags", () => {
		expect(isVerifyCommand("npm test")).toBe(true);
		expect(isVerifyCommand("npx vitest run test/retry.test.ts")).toBe(true);
		expect(isVerifyCommand("tsc --noEmit")).toBe(true);
		expect(isVerifyCommand("python -m pytest -q")).toBe(true);
		expect(isVerifyCommand("aurel verify")).toBe(true);
		expect(isVerifyCommand("echo hello")).toBe(false);
		expect(isVerifyCommand("git status")).toBe(false);
		expect(isVerifyCommand("tsc --version")).toBe(false);
	});
});

describe("v0.3.0 spend and time brakes", () => {
	it("ships the documented defaults and treats 0 as off", () => {
		expect(SETTINGS_DEFAULTS.maxSteps).toBe(30);
		expect(SETTINGS_DEFAULTS.maxMinutes).toBe(120);
		expect(SETTINGS_DEFAULTS.maxTokens).toBe(0);
		expect(SETTINGS_DEFAULTS.maxCost).toBe(0);
		expect(normalizeBrakeLimits({ maxSteps: 0, maxMinutes: 0, maxTokens: 0, maxCost: 0 })).toEqual({
			maxSteps: 0,
			maxMinutes: 0,
			maxTokens: 0,
			maxCost: 0,
		});
		expect(DEFAULT_BRAKE_LIMITS.maxSteps).toBe(30);
	});

	it("stops at the first cap: steps, minutes, tokens, or cost", () => {
		let now = 1_000;
		const steps = new RunBrakes({ maxSteps: 2, maxMinutes: 0, maxTokens: 0, maxCost: 0 }, { now: () => now });
		steps.addStep();
		expect(steps.check()).toBeUndefined();
		steps.addStep();
		expect(steps.check()).toBe("steps");

		const minutes = new RunBrakes({ maxSteps: 0, maxMinutes: 5, maxTokens: 0, maxCost: 0 }, { now: () => now });
		now += 5 * 60_000;
		expect(minutes.check()).toBe("minutes");

		const tokens = new RunBrakes({ maxSteps: 0, maxMinutes: 0, maxTokens: 500, maxCost: 0 });
		tokens.addUsage({ tokens: 501 });
		expect(tokens.check()).toBe("tokens");

		const cost = new RunBrakes({ maxSteps: 0, maxMinutes: 0, maxTokens: 0, maxCost: 2 });
		cost.addUsage({ cost: 2.5 });
		expect(cost.check()).toBe("cost");
	});

	it("formats a readable cap status and a clean stop line saying what is kept and left", () => {
		const brakes = new RunBrakes({ maxSteps: 30, maxMinutes: 120, maxTokens: 1000, maxCost: 5 });
		brakes.addStep(3);
		brakes.addUsage({ tokens: 250, cost: 0.5 });
		expect(formatBrakeStatus(brakes.snapshot())).toContain("brakes 3/30 steps · 0/120m · 250/1k tok · $0.5/$5.00");
		brakes.addUsage({ tokens: 750 });
		expect(brakes.check()).toBe("tokens");
		const line = formatBrakeStop("tokens", brakes.snapshot());
		expect(line).toContain("token cap reached");
		expect(line).toContain("stopped cleanly; work is kept");
		expect(line).toContain("finished:");
		expect(line).toContain("left:");
		expect(brakes.stopLine()).toBe(line);
	});

	it("persists brake and safe mode settings through SettingsManager", async () => {
		const root = makeTempDir();
		const project = join(root, "project");
		const agentDir = join(root, "agent");
		const manager = SettingsManager.create(project, agentDir);
		manager.setMaxSteps(12);
		manager.setMaxMinutes(45);
		manager.setMaxTokens(250000);
		manager.setMaxCost(3.5);
		manager.setSafeMode(false);
		await manager.flush();
		const reloaded = SettingsManager.create(project, agentDir);
		expect(reloaded.getMaxSteps()).toBe(12);
		expect(reloaded.getMaxMinutes()).toBe(45);
		expect(reloaded.getMaxTokens()).toBe(250000);
		expect(reloaded.getMaxCost()).toBe(3.5);
		expect(reloaded.getSafeMode()).toBe(false);
		const saved = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8"));
		expect(saved.maxSteps).toBe(12);
		expect(saved.safeMode).toBe(false);
	});

	it("stops headless runs at a brake cap with PARTIAL and a clear brake line", async () => {
		const scopeResponse = `objective: write done into note.txt\n\nin scope:\n- note.txt\n\nout of scope: all other files\n\ncriteria:\n- C1: note.txt contains done | check: node check.mjs\n- C2: note.txt exists | check: node check.mjs`;
		const planResponse = `1. write the note file -> C1, C2`;
		const harness = await createHarness({ responses: ["done"] });
		harnesses.push(harness);
		const script = createFauxStreamFn([scopeResponse, planResponse]);
		(harness.session.modelRuntime as unknown as { streamSimple: typeof script.streamFn }).streamSimple =
			script.streamFn;
		const result = await runHeadlessTask({
			task: "write done into note.txt",
			cwd: harness.tempDir,
			session: harness.session,
			model: harness.session.model,
			modelRuntime: harness.session.modelRuntime,
			maxSteps: 5,
			maxTokens: 150,
			maxMinutes: 0,
			maxCost: 0,
		});
		expect(result.verdict).toBe("PARTIAL");
		expect(result.capped).toBe(true);
		expect(result.brake).toBe("tokens");
		expect(result.brakeLine).toContain("token cap reached");
		expect(formatHeadlessPlain(result).at(-1)).toContain("token cap reached");
		expect(harness.faux.callCount).toBeGreaterThanOrEqual(1);
	});

	it("lets safe mode be turned off globally in settings", () => {
		const manager = SettingsManager.create(makeTempDir(), makeTempDir());
		expect(manager.getSafeMode()).toBe(true);
		manager.setSafeMode(false);
		expect(manager.getSafeMode()).toBe(false);
	});
});

describe("v0.3.0 safe mode", () => {
	it("asks for hard reset, package installs, and broad shell overwrites", () => {
		const cwd = makeTempDir();
		expect(getToolApprovalRequest("bash", { command: "git reset --hard HEAD~1" }, cwd)?.kind).toBe("bash-reset-hard");
		expect(getToolApprovalRequest("bash", { command: "npm install left-pad" }, cwd)?.kind).toBe("bash-install");
		expect(getToolApprovalRequest("bash", { command: "pip install requests" }, cwd)?.kind).toBe("bash-install");
		expect(getToolApprovalRequest("bash", { command: "echo hi > src/app.ts" }, cwd)?.kind).toBe("bash-overwrite");
		expect(getToolApprovalRequest("bash", { command: "sed -i 's/a/b/' src/app.ts" }, cwd)?.kind).toBe(
			"bash-overwrite",
		);
		expect(getToolApprovalRequest("bash", { command: "cp new.ts src/app.ts" }, cwd)?.kind).toBe("bash-overwrite");
		const request = getToolApprovalRequest("bash", { command: "npm install left-pad" }, cwd);
		expect(request?.target).toBe("npm install left-pad");
		expect(request?.action).toContain("install");
	});

	it("does not ask for read-only or ordinary test commands", () => {
		const cwd = makeTempDir();
		expect(getToolApprovalRequest("bash", { command: "npm test" }, cwd)).toBeUndefined();
		expect(getToolApprovalRequest("bash", { command: "git status" }, cwd)).toBeUndefined();
		expect(getToolApprovalRequest("bash", { command: "echo hello" }, cwd)).toBeUndefined();
	});
});

describe("v0.3.0 overnight builder", () => {
	it("parses build arguments, rejects bad goals, and documents help", () => {
		expect(parseGoalArgs(["add", "retries"]).ok).toBe(true);
		const parsed = parseGoalArgs([
			"fix the parser",
			"--verify-command",
			"npm test",
			"--max-steps",
			"12",
			"--max-minutes=30",
			"--max-tokens",
			"50000",
			"--max-cost",
			"2.5",
			"--json",
		]);
		expect(parsed.ok).toBe(true);
		if (parsed.ok) {
			expect(parsed.args.goal).toBe("fix the parser");
			expect(parsed.args.verifyCommand).toBe("npm test");
			expect(parsed.args.maxSteps).toBe(12);
			expect(parsed.args.maxMinutes).toBe(30);
			expect(parsed.args.maxTokens).toBe(50000);
			expect(parsed.args.maxCost).toBe(2.5);
			expect(parsed.args.json).toBe(true);
		}
		expect(parseGoalArgs([]).ok).toBe(false);
		expect(parseGoalArgs(["--max-steps", "-1", "goal"]).ok).toBe(false);
		expect(parseGoalArgs(["--unknown", "goal"]).ok).toBe(false);
		const help = parseGoalArgs(["--help"]);
		expect(help.ok && help.args.help).toBe(true);
	});

	it("parses a planner reply into small ordered steps with a fallback to the goal", () => {
		expect(parseGoalPlan("1. add types\n2. wire the client\n3. run tests", "add retries")).toEqual([
			"add types",
			"wire the client",
			"run tests",
		]);
		expect(parseGoalPlan("no list here", "add retries")).toEqual(["add retries"]);
		expect(parseGoalPlan("```\n1. first\n2. second\n```", "goal")).toEqual(["first", "second"]);
	});

	it("resolves the project check command from explicit input, AUREL.md, or package scripts", async () => {
		const dir = makeTempDir();
		expect(resolveGoalVerifyCommand(dir)).toBeUndefined();
		expect(resolveGoalVerifyCommand(dir, "npm test")).toBe("npm test");
		writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { test: "vitest run" } }));
		expect(resolveGoalVerifyCommand(dir)).toBe("npm test");
		expect(await runGoalCliCommand(["--help"], { cwd: dir, agentDir: makeTempDir() })).toBe(0);
	});

	it("runs each step, retries one failure, commits only passing steps, and writes the morning report", async () => {
		const dir = makeTempDir();
		const commits: string[] = [];
		const order: string[] = [];
		const report = await runGoal({
			goal: "add retries",
			cwd: dir,
			plan: ["add types", "wire backoff", "run tests"],
			verifyCommand: "npm test",
			maxSteps: 10,
			maxMinutes: 60,
			runStep: async (context) => {
				order.push(`run:${context.step}:${context.attempt}`);
				if (context.step === "wire backoff" && context.attempt === 2)
					expect(context.previousFailure?.passed).toBe(false);
			},
			runVerify: async () => {
				const step = order.at(-1)!;
				if (step.includes("wire backoff") && step.endsWith(":1")) {
					return {
						command: "npm test",
						exitCode: 1,
						passed: false,
						output: "backoff test failed",
						durationMs: 12,
					};
				}
				return { command: "npm test", exitCode: 0, passed: true, output: "12 passed", durationMs: 10 };
			},
			commit: async (message) => {
				commits.push(message);
				return { ok: true, hash: `hash${commits.length}` };
			},
			now: () => Date.UTC(2026, 11, 20, 22, 0),
		});
		expect(report.status).toBe("complete");
		expect(report.stopReason).toBe("complete");
		expect(goalExitCode(report)).toBe(0);
		expect(report.stepsDone).toHaveLength(3);
		expect(report.failed).toEqual([]);
		expect(report.left).toEqual([]);
		expect(report.stepsDone[1]!.attempts).toBe(2);
		expect(commits).toHaveLength(3);
		expect(commits[0]).toBe("goal: step 1 - add types");
		expect(order).toContain("run:wire backoff:1");
		expect(order).toContain("run:wire backoff:2");
		const reportFile = join(dir, ".aurel", "goal-report.md");
		expect(existsSync(reportFile)).toBe(true);
		const markdown = readFileSync(reportFile, "utf8");
		expect(markdown).toContain("# Goal report");
		expect(markdown).toContain("add retries");
		expect(markdown).toContain("add types");
		expect(markdown).toContain("npm test");
		expect(markdown).toContain("12 passed");
		expect(markdown).toContain("What failed");
		expect(markdown).toContain("What is left");
		expect(markdown).toContain("nothing");
		const json = toGoalJson(report);
		expect(json.status).toBe("complete");
		expect(json.stepsDone).toHaveLength(3);
	});

	it("tries once to fix a failed step, then records the failure, commits nothing for it, and stops", async () => {
		const dir = makeTempDir();
		const commits: string[] = [];
		let runCount = 0;
		const report = await runGoal({
			goal: "add retries",
			cwd: dir,
			plan: ["add types", "wire backoff", "run tests"],
			verifyCommand: "npm test",
			runStep: async () => {
				runCount += 1;
			},
			runVerify: async () => {
				runCount += 1;
				return {
					command: "npm test",
					exitCode: 1,
					passed: false,
					output: "expected 3 retries, received 1",
					durationMs: 9,
				};
			},
			commit: async (message) => {
				commits.push(message);
				return { ok: true, hash: "abc123" };
			},
		});
		expect(report.status).toBe("stopped");
		expect(report.stopReason).toBe("failed-step");
		expect(goalExitCode(report)).toBe(1);
		expect(report.stepsDone).toHaveLength(0);
		expect(report.failed).toHaveLength(1);
		expect(report.failed[0]!.step).toBe("add types");
		expect(report.failed[0]!.attempts).toBe(2);
		expect(report.failed[0]!.proofs).toHaveLength(2);
		expect(report.failed[0]!.reason).toContain("check still failed");
		expect(report.left).toEqual(["add types", "wire backoff", "run tests"]);
		expect(commits).toEqual([]);
		expect(runCount).toBe(4);
		const markdown = readFileSync(join(dir, ".aurel", "goal-report.md"), "utf8");
		expect(markdown).toContain("expected 3 retries, received 1");
		expect(markdown).toContain("What is left");
		expect(markdown).toContain("wire backoff");
	});

	it("stops cleanly at the step cap and reports what is left", async () => {
		const dir = makeTempDir();
		const commits: string[] = [];
		const report = await runGoal({
			goal: "add retries",
			cwd: dir,
			plan: ["one", "two", "three"],
			verifyCommand: "npm test",
			maxSteps: 1,
			maxMinutes: 0,
			runStep: async () => {},
			runVerify: async () => ({ command: "npm test", exitCode: 0, passed: true, output: "ok", durationMs: 1 }),
			commit: async (message) => {
				commits.push(message);
				return { ok: true, hash: "h1" };
			},
		});
		expect(report.status).toBe("stopped");
		expect(report.stopReason).toBe("step-cap");
		expect(report.stepsDone.map((step) => step.step)).toEqual(["one"]);
		expect(report.left).toEqual(["two", "three"]);
		expect(commits).toEqual(["goal: step 1 - one"]);
		const markdown = readFileSync(join(dir, ".aurel", "goal-report.md"), "utf8");
		expect(markdown).toContain("step-cap");
	});

	it("stops cleanly mid-step when a token cap is hit and keeps the unfinished step in left", async () => {
		const dir = makeTempDir();
		let aborted = false;
		let verified = false;
		const report = await runGoal({
			goal: "add retries",
			cwd: dir,
			plan: ["one", "two"],
			verifyCommand: "npm test",
			maxSteps: 30,
			maxMinutes: 120,
			maxTokens: 500,
			runStep: async (context) => {
				context.signal.addEventListener("abort", () => {
					aborted = true;
				});
				context.reportUsage({ tokens: 600 });
			},
			runVerify: async () => {
				verified = true;
				return { command: "npm test", exitCode: 0, passed: true, output: "ok", durationMs: 1 };
			},
			commit: async () => ({ ok: true, hash: "h" }),
		});
		expect(aborted).toBe(true);
		expect(verified).toBe(false);
		expect(report.status).toBe("stopped");
		expect(report.stopReason).toBe("token-cap");
		expect(report.stepsDone).toHaveLength(0);
		expect(report.left).toEqual(["one", "two"]);
		expect(report.steps[0]!.status).toBe("stopped");
	});

	it("stops cleanly when the time cap is crossed during a step", async () => {
		const dir = makeTempDir();
		let now = 0;
		const report = await runGoal({
			goal: "add retries",
			cwd: dir,
			plan: ["one", "two"],
			verifyCommand: "npm test",
			maxSteps: 30,
			maxMinutes: 10,
			runStep: async (context) => {
				now = 11 * 60_000;
				context.reportUsage({ tokens: 1 });
			},
			runVerify: async () => ({ command: "npm test", exitCode: 0, passed: true, output: "ok", durationMs: 1 }),
			now: () => now,
		});
		expect(report.stopReason).toBe("time-cap");
		expect(report.left).toEqual(["one", "two"]);
		expect(report.usage.minutes).toBe(11);
	});

	it("runs a real check command and reports progress and failure output", async () => {
		const dir = makeTempDir();
		writeFileSync(join(dir, "check.mjs"), 'console.log("check ok"); process.exit(0);\n');
		const ok = await runGoalVerifyCommand("node check.mjs", dir);
		expect(ok.passed).toBe(true);
		expect(ok.exitCode).toBe(0);
		expect(ok.output).toContain("check ok");
		const positional = await runPositionalShellCommand("node check.mjs", dir);
		expect(positional.exitCode).toBe(0);
		const failed = await runPositionalShellCommand(`node -e 'console.log("bad"); process.exit(3)'`, dir);
		expect(failed.exitCode).toBe(3);
		expect(failed.output).toContain("bad");
	});

	it("commits a passing step to a real git repository and skips repos with no changes", async () => {
		const dir = makeTempDir();
		execFileSync("git", ["init", "-q"], { cwd: dir });
		execFileSync("git", ["config", "user.email", "teck@example.invalid"], { cwd: dir });
		execFileSync("git", ["config", "user.name", "Teck"], { cwd: dir });
		writeFileSync(join(dir, "note.txt"), "one\n");
		execFileSync("git", ["add", "-A"], { cwd: dir });
		execFileSync("git", ["commit", "-q", "-m", "base"], { cwd: dir });
		writeFileSync(join(dir, "note.txt"), "two\n");
		const committed = await commitGoalStep("goal: step 1 - update note", dir);
		expect(committed.ok).toBe(true);
		expect(committed.hash).toBeTruthy();
		const log = execFileSync("git", ["log", "-1", "--pretty=%s"], { cwd: dir, encoding: "utf8" }).trim();
		expect(log).toBe("goal: step 1 - update note");
		const empty = await commitGoalStep("goal: step 2 - nothing", dir);
		expect(empty.ok).toBe(true);
		expect(empty.skipped).toBe(true);
	});

	it("returns exit code 2 with a JSON error when build cannot start", async () => {
		const dir = makeTempDir();
		const out: string[] = [];
		const err: string[] = [];
		const code = await runGoalCliCommand(["add retries", "--json"], {
			cwd: dir,
			agentDir: makeTempDir(),
			stdout: (line) => out.push(line),
			stderr: (line) => err.push(line),
			createHost: async () => ({ error: "no provider or model configured" }),
		});
		expect(code).toBe(2);
		const payload = JSON.parse(out.join("\n"));
		expect(payload.goal).toBe("add retries");
		expect(payload.error).toBe("no provider or model configured");
	});
});
