import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { getToolApprovalRequest } from "../src/aurel/approval.ts";
import { AUREL_CLI_COMMANDS } from "../src/aurel/command-surface.ts";
import { AUREL_INSTRUCTIONS } from "../src/aurel/instructions.ts";
import { parseMultiArgs, resolveFolderVerifyCommand, runMultiRepoTask } from "../src/aurel/multi-repo.ts";
import {
	formatTestProfile,
	matchPlainEnglish,
	PLAIN_ENGLISH_GUIDANCE,
	renderPlainEnglishMatch,
	runTestProfile,
} from "../src/aurel/plain-english.ts";
import {
	commandSignature,
	detectPlatformShell,
	isCommandNotFoundOutput,
	NEVER_KILL_USER_APPS_RULE,
	renderPlatformShellSection,
	SHELL_SAFETY_GUIDANCE,
	ShellRetryGuard,
	shellMismatchWarning,
} from "../src/aurel/platform-shell.ts";
import {
	clampMaxMinutes,
	clampMaxRunsPerDay,
	computeNextRun,
	parseScheduleSpec,
	runScheduledJob,
	runScheduleLoop,
	SCHEDULE_HARD_MAX_MINUTES,
	SCHEDULE_HARD_MAX_RUNS_PER_DAY,
	ScheduleStore,
	splitScheduleAdd,
	tickSchedules,
} from "../src/aurel/schedules.ts";
import {
	buildRunExport,
	parseRunExport,
	readRunExport,
	renderRunExport,
	writeRunExport,
} from "../src/aurel/share-run.ts";
import { buildWatchFixPrompt, formatWatchReport, runWatch } from "../src/aurel/watch.ts";
import { runMultiCliCommand } from "../src/cli/multi-command.ts";
import { runReplayCliCommand } from "../src/cli/replay-command.ts";
import { runScheduleCliCommand } from "../src/cli/schedule-command.ts";
import { runWatchCliCommand } from "../src/cli/watch-command.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { BUILTIN_SLASH_COMMANDS } from "../src/core/slash-commands.ts";
import {
	AurelMultiRepoCard,
	AurelRunCard,
	AurelScheduleCard,
	AurelWatchCard,
} from "../src/modes/interactive/aurel/batch4-cards.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

const root = mkdtempSync(join(tmpdir(), "aurel-v060-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function sampleEntries() {
	return [
		{
			type: "message",
			timestamp: "2026-01-01T00:00:00.000Z",
			message: {
				role: "assistant",
				content: [
					{ type: "text", text: "Running the test with token sk-abcdefghijklmnop1234" },
					{
						type: "toolCall",
						id: "call-1",
						name: "bash",
						arguments: { command: "curl -H 'Authorization: Bearer abcdefghijklmnop' https://example.test" },
					},
				],
			},
		},
		{
			type: "message",
			timestamp: "2026-01-01T00:00:01.000Z",
			message: {
				role: "toolResult",
				toolCallId: "call-1",
				content: [{ type: "text", text: "API_KEY=supersecretvalue123 and ghp_123456789012345678901234567890" }],
				isError: false,
			},
		},
	];
}

function folder(name: string): string {
	const dir = join(root, name);
	mkdirSync(dir, { recursive: true });
	return dir;
}

function lines(): { out: string[]; err: string[]; stdout: (line: string) => void; stderr: (line: string) => void } {
	const out: string[] = [];
	const err: string[] = [];
	return { out, err, stdout: (line) => out.push(line), stderr: (line) => err.push(line) };
}

describe("v0.6.0 platform shell and Windows fixes", () => {
	it("detects Windows running Git Bash and warns on PowerShell cmdlets and python heredocs", () => {
		const shell = detectPlatformShell({ platform: "win32", env: { MSYSTEM: "MINGW64", SHELL: "/usr/bin/bash" } });
		expect(shell.isWindows).toBe(true);
		expect(shell.family).toBe("bash");
		expect(shell.syntax).toBe("posix");
		expect(shell.name).toContain("Git Bash");
		expect(shellMismatchWarning("Get-Item .\\package.json", shell)).toContain("shell mismatch");
		expect(shellMismatchWarning("Copy-Item a b", shell)).toContain("PowerShell");
		expect(shellMismatchWarning("python - <<'PY'\nprint(1)\nPY", shell)).toContain("python heredoc");
		expect(shellMismatchWarning("ls -la && cat package.json", shell)).toBe("");
		expect(shellMismatchWarning("node -e 'console.log(1)'", shell)).toBe("");
		const section = renderPlatformShellSection(shell);
		expect(section).toContain("Windows");
		expect(section).toContain("POSIX");
		expect(section).toContain("Stop-Process");
	});

	it("stops retrying an exact command that just failed with command not found", () => {
		const shell = detectPlatformShell({ platform: "linux", env: {} });
		expect(isCommandNotFoundOutput("bash: Get-Item: command not found")).toBe(true);
		expect(isCommandNotFoundOutput("'Copy-Item' is not recognized as the name of a cmdlet")).toBe(true);
		expect(isCommandNotFoundOutput("all tests passed")).toBe(false);
		const guard = new ShellRetryGuard();
		expect(guard.recordFailure("Get-Item  .", "bash: Get-Item: command not found", shell)).toBe(true);
		expect(commandSignature("Get-Item  .")).toBe("Get-Item .");
		const blocked = guard.check("Get-Item .", shell);
		expect(blocked).toContain("do not retry");
		expect(blocked).toContain("command not found");
		expect(guard.check("ls -la", shell)).toBeUndefined();
		expect(guard.size).toBe(1);
		// A different failure (not command-not-found) must not block a retry.
		guard.recordFailure("npm test", "1 test failed", shell);
		expect(guard.check("npm test", shell)).toBeUndefined();
	});

	it("puts the no-kill rule and safe-mode process-kill approval in place", () => {
		const request = getToolApprovalRequest("bash", { command: "Get-Process firefox | Stop-Process -Force" }, root);
		expect(request?.kind).toBe("bash-kill-process");
		expect(request?.action).toContain("close or kill a running program");
		expect(request?.action).toContain("never close or kill a program the user has open");
		expect(getToolApprovalRequest("bash", { command: "taskkill /IM firefox.exe /F" }, root)?.kind).toBe(
			"bash-kill-process",
		);
		expect(getToolApprovalRequest("powershell", { command: "Stop-Process -Name firefox" }, root)?.kind).toBe(
			"bash-kill-process",
		);
		expect(getToolApprovalRequest("bash", { command: "ls -la" }, root)).toBeUndefined();
		expect(NEVER_KILL_USER_APPS_RULE).toContain("Never close, restart, or kill a program the user has open");
		expect(AUREL_INSTRUCTIONS).toContain("Never close, restart, or kill a program the user has open");
		expect(AUREL_INSTRUCTIONS).toContain("never retry command not found");
		expect(SHELL_SAFETY_GUIDANCE).toContain("Never retry");
	});
});

describe("v0.6.0 plain-English commands", () => {
	it("maps the four safe asks to real actions and leaves other asks alone", () => {
		expect(matchPlainEnglish("undo my last change")).toMatchObject({ action: "rewind", command: "/rewind last" });
		expect(matchPlainEnglish("find where this breaks")).toMatchObject({ action: "search" });
		expect(matchPlainEnglish("make the tests faster")).toMatchObject({ action: "test-profile" });
		expect(matchPlainEnglish("explain this file")).toMatchObject({ action: "explain", command: "/explain" });
		expect(matchPlainEnglish("explain src/app.ts")).toMatchObject({
			action: "explain",
			command: "/explain src/app.ts",
			file: "src/app.ts",
		});
		expect(matchPlainEnglish("fix the header color to match the mockup")).toBeUndefined();
		expect(PLAIN_ENGLISH_GUIDANCE).toContain("undo my last change -> /rewind last");
		expect(AUREL_INSTRUCTIONS).toContain("find where this breaks");
		expect(AUREL_INSTRUCTIONS).toContain("explain this file");
		expect(renderPlainEnglishMatch(matchPlainEnglish("make the tests faster")!)).toContain("test-profile");
	});

	it("profiles the test command with real timings and formats slow lines", () => {
		const dir = folder("profile");
		writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { test: "vitest run" } }));
		let calls = 0;
		const result = runTestProfile({
			cwd: dir,
			runs: 2,
			run: () => {
				calls += 1;
				return { ms: calls === 1 ? 120 : 100, exitCode: 0, output: "✓ slow.test.ts (900ms)" };
			},
		});
		expect(result.command).toBe("npm test");
		expect(result.runs).toHaveLength(2);
		expect(result.averageMs).toBe(110);
		expect(result.slowest).toContain("900ms");
		expect(formatTestProfile(result)).toContain("average 110 ms");
	});
});

describe("v0.6.0 scheduled work", () => {
	it("parses schedules and splits add commands", () => {
		expect(parseScheduleSpec("every 30 minutes")).toMatchObject({ kind: "interval", minutes: 30 });
		expect(parseScheduleSpec("hourly")).toMatchObject({ kind: "interval", minutes: 60 });
		expect(parseScheduleSpec("nightly")).toMatchObject({ kind: "daily", minuteOfDay: 120 });
		expect(parseScheduleSpec("daily 09:15")).toMatchObject({ kind: "daily", minuteOfDay: 555 });
		expect(parseScheduleSpec("whenever")).toBeUndefined();
		expect(splitScheduleAdd("every night check for broken deps and run the tests")).toEqual({
			spec: "every night",
			task: "check for broken deps and run the tests",
		});
		expect(splitScheduleAdd("every 15 minutes run lint")).toEqual({ spec: "every 15 minutes", task: "run lint" });
		expect(splitScheduleAdd("daily 02:00 run tests")).toEqual({ spec: "daily 02:00", task: "run tests" });
		expect(splitScheduleAdd("run tests")).toBeUndefined();
		const next = computeNextRun({ kind: "daily", label: "daily", minuteOfDay: 120 }, new Date(2026, 0, 1, 3, 0, 0));
		expect(next.getDate()).toBe(2);
		expect(next.getHours()).toBe(2);
	});

	it("adds, lists, removes jobs and clamps caps to the hard limit", () => {
		const dir = folder("schedule-store");
		const store = new ScheduleStore(dir);
		const job = store.add("check deps and run tests", "every night", {
			maxMinutes: 999,
			maxRunsPerDay: 999,
			now: new Date("2026-01-01T00:00:00Z"),
		});
		expect(job.id).toBe("job-1");
		expect(job.maxMinutes).toBe(SCHEDULE_HARD_MAX_MINUTES);
		expect(job.maxRunsPerDay).toBe(SCHEDULE_HARD_MAX_RUNS_PER_DAY);
		expect(clampMaxMinutes(0)).toBe(1);
		expect(clampMaxRunsPerDay(0)).toBe(1);
		expect(store.list()).toHaveLength(1);
		expect(readFileSync(join(dir, ".aurel", "schedules.json"), "utf8")).toContain("check deps");
		const removed = store.remove("job-1");
		expect(removed?.id).toBe("job-1");
		expect(store.list()).toHaveLength(0);
		expect(() => store.add("x", "whenever")).toThrow(/bad schedule/);
	});

	it("blocks runs until enabled, writes proof and a short report, and enforces the daily cap", async () => {
		const dir = folder("schedule-run");
		const store = new ScheduleStore(dir);
		const start = new Date(2026, 0, 5, 1, 0, 0);
		const job = store.add("check deps", "every 30 minutes", { maxMinutes: 1, maxRunsPerDay: 1, now: start });
		const proof = { verifyRuns: [{ command: "npm test", exitCode: 0, passed: true }], verified: true };
		const blocked = await runScheduledJob(job, {
			cwd: dir,
			enabled: false,
			runTask: async () => ({ ok: true, output: "should not run" }),
			now: () => new Date(2026, 0, 5, 1, 5, 0),
			loadProof: () => proof as never,
		});
		expect(blocked.status).toBe("blocked");
		expect(blocked.output).toBe("");
		expect(blocked.message).toContain("scheduledWork");

		const stored = store.get(job.id)!;
		const ran = await runScheduledJob(stored, {
			cwd: dir,
			enabled: true,
			runTask: async () => ({ ok: true, exitCode: 0, output: "5 tests passed" }),
			now: () => new Date(2026, 0, 5, 1, 31, 0),
			loadProof: () => proof as never,
		});
		expect(ran.status).toBe("success");
		expect(ran.output).toContain("5 tests passed");
		expect(ran.reportPath).toBeTruthy();
		const markdown = readFileSync(ran.reportPath!, "utf8");
		expect(markdown).toContain("check deps");
		expect(markdown).toContain("npm test -> exit 0");
		expect(markdown).toContain("1 minute per run, 1 run per day");

		const capped = await runScheduledJob(store.get(job.id)!, {
			cwd: dir,
			enabled: true,
			runTask: async () => ({ ok: true, output: "must not run twice" }),
			now: () => new Date(2026, 0, 5, 2, 0, 0),
			loadProof: () => proof as never,
		});
		expect(capped.status).toBe("capped");
		expect(capped.output).toBe("");
		expect(capped.message).toContain("daily cap");
	});

	it("runs only due jobs on tick and stops a foreground loop after maxTicks", async () => {
		const dir = folder("schedule-tick");
		const store = new ScheduleStore(dir);
		store.add("due job", "every 30 minutes", { now: new Date("2026-01-01T00:00:00Z") });
		store.add("later job", "daily 23:59", { now: new Date("2026-01-01T00:00:00Z") });
		let calls = 0;
		const reports = await tickSchedules(dir, {
			cwd: dir,
			enabled: true,
			now: () => new Date("2026-01-01T00:31:00Z"),
			runTask: async () => {
				calls += 1;
				return { ok: true, exitCode: 0, output: "ok" };
			},
			loadProof: () => undefined,
		});
		expect(reports).toHaveLength(1);
		expect(reports[0]!.task).toBe("due job");
		expect(calls).toBe(1);
		const looped = await runScheduleLoop({
			cwd: dir,
			enabled: true,
			intervalMs: 1000,
			maxTicks: 2,
			now: () => new Date("2026-01-01T00:00:00Z"),
			runTask: async () => ({ ok: true, output: "ok" }),
		});
		expect(looped).toHaveLength(0);
	});

	it("runs the schedule CLI for add/list/remove/run with caps and blocked state", async () => {
		const dir = folder("schedule-cli");
		const io = lines();
		const add = await runScheduleCliCommand(["add", "every 30 minutes", "run", "lint", "--max-minutes", "999"], {
			cwd: dir,
			agentDir: join(dir, ".agent"),
			enabled: false,
			...io,
		});
		expect(add).toBe(0);
		expect(io.out.join("\n")).toContain("saved job-1");
		expect(io.out.join("\n")).toContain(`max ${SCHEDULE_HARD_MAX_MINUTES}m`);
		expect(io.out.join("\n")).toContain("blocked");
		const list = lines();
		expect(
			await runScheduleCliCommand(["list"], { cwd: dir, agentDir: join(dir, ".agent"), enabled: true, ...list }),
		).toBe(0);
		expect(list.out.join("\n")).toContain("job-1");
		expect(list.out.join("\n")).toContain("run lint");
		const runBlocked = lines();
		expect(
			await runScheduleCliCommand(["run", "job-1"], {
				cwd: dir,
				agentDir: join(dir, ".agent"),
				enabled: false,
				runTask: async () => ({ ok: true }),
				...runBlocked,
			}),
		).toBe(1);
		expect(runBlocked.out.join("\n")).toContain("blocked");
		const runOk = lines();
		expect(
			await runScheduleCliCommand(["run", "job-1"], {
				cwd: dir,
				agentDir: join(dir, ".agent"),
				enabled: true,
				runTask: async () => ({ ok: true, exitCode: 0, output: "lint clean" }),
				...runOk,
			}),
		).toBe(0);
		expect(runOk.out.join("\n")).toContain("lint clean");
		const remove = lines();
		expect(
			await runScheduleCliCommand(["remove", "job-1"], { cwd: dir, agentDir: join(dir, ".agent"), ...remove }),
		).toBe(0);
		expect(remove.out.join("\n")).toContain("removed job-1");
	});

	it("keeps scheduledWork off by default and toggles it in settings", () => {
		const dir = folder("schedule-settings");
		const manager = SettingsManager.create(dir, join(dir, ".agent"));
		expect(manager.getScheduledWork()).toBe(false);
		manager.setScheduledWork(true);
		expect(manager.getScheduledWork()).toBe(true);
		manager.setScheduledWork(false);
		expect(manager.getScheduledWork()).toBe(false);
	});
});

describe("v0.6.0 multi-repo hands", () => {
	it("parses args and picks each folder's own verify command", () => {
		expect(parseMultiArgs('"../landing" update hero copy')).toEqual({
			secondFolder: "../landing",
			task: "update hero copy",
		});
		expect(parseMultiArgs("./server fix route")).toEqual({ secondFolder: "./server", task: "fix route" });
		expect(parseMultiArgs("just a task")).toEqual({ task: "just a task" });
		const dir = folder("multi-verify");
		const landing = join(dir, "landing");
		mkdirSync(landing, { recursive: true });
		expect(parseMultiArgs("landing update hero", dir)).toEqual({ secondFolder: "landing", task: "update hero" });
		expect(parseMultiArgs("just a task", dir)).toEqual({ task: "just a task" });
		const a = join(dir, "a");
		const b = join(dir, "b");
		mkdirSync(a, { recursive: true });
		mkdirSync(b, { recursive: true });
		writeFileSync(join(a, "package.json"), JSON.stringify({ scripts: { verify: "tsc --noEmit" } }));
		writeFileSync(join(b, "package.json"), JSON.stringify({ scripts: { test: "vitest run" } }));
		expect(resolveFolderVerifyCommand(a)).toBe("npm run verify");
		expect(resolveFolderVerifyCommand(b)).toBe("npm test");
		expect(resolveFolderVerifyCommand(a, "node check.js")).toBe("node check.js");
	});

	it("blocks outside folders in safe mode and reports per folder after confirmation", async () => {
		const dir = folder("multi-run");
		const a = join(dir, "server");
		const b = join(dir, "landing");
		mkdirSync(a, { recursive: true });
		mkdirSync(b, { recursive: true });
		writeFileSync(join(a, "package.json"), JSON.stringify({ scripts: { verify: "node -e 0" } }));
		writeFileSync(join(b, "package.json"), JSON.stringify({ scripts: { test: "node -e 0" } }));
		const work: string[] = [];
		const runner = async (context: { folder: string; role: string }) => {
			work.push(`${context.role}:${context.folder}`);
			return { ok: true, agentExit: 0, summary: `changed ${context.role}` };
		};
		const verifyCalls: string[] = [];
		const runVerify = (command: string, cwd: string) => {
			verifyCalls.push(`${cwd}:${command}`);
			return { command, exitCode: 0, output: "ok", passed: true };
		};
		const blocked = await runMultiRepoTask({
			cwd: a,
			secondFolder: b,
			task: "change the server and the landing page together",
			safeMode: true,
			runFolder: runner,
			runVerify,
			writeReport: false,
		});
		expect(blocked.blocked).toBe(true);
		expect(blocked.needsConfirmation).toBe(true);
		expect(blocked.message).toContain("safe mode");
		expect(work).toHaveLength(0);

		const report = await runMultiRepoTask({
			cwd: a,
			secondFolder: b,
			task: "change the server and the landing page together",
			safeMode: true,
			allowOutside: true,
			runFolder: runner,
			runVerify,
		});
		expect(report.ok).toBe(true);
		expect(report.folders).toHaveLength(2);
		expect(report.folders.map((item) => item.role)).toEqual(["current", "second"]);
		expect(report.folders[0]!.verifyCommand).toBe("npm run verify");
		expect(report.folders[1]!.verifyCommand).toBe("npm test");
		expect(report.folders[0]!.folder).toBe(a);
		expect(report.folders[1]!.folder).toBe(b);
		expect(verifyCalls).toHaveLength(2);
		expect(work).toEqual([`current:${a}`, `second:${b}`]);
		const markdown = readFileSync(report.reportPath!, "utf8");
		expect(markdown).toContain(`## ${a} (current)`);
		expect(markdown).toContain(`## ${b} (second)`);
		expect(markdown).toContain("changed second");
	});

	it("CLI multi refuses outside folders without --allow-outside and passes with it", async () => {
		const dir = folder("multi-cli");
		const a = join(dir, "a");
		const b = join(dir, "b");
		mkdirSync(a, { recursive: true });
		mkdirSync(b, { recursive: true });
		writeFileSync(join(a, "package.json"), JSON.stringify({ scripts: { verify: "node -e 0" } }));
		writeFileSync(join(b, "package.json"), JSON.stringify({ scripts: { test: "node -e 0" } }));
		const runner = async () => ({ ok: true, agentExit: 0, summary: "done" });
		const verify = (command: string) => ({ command, exitCode: 0, output: "ok", passed: true });
		const blocked = lines();
		const codeBlocked = await runMultiCliCommand([b, "do both"], {
			cwd: a,
			safeMode: true,
			runFolder: runner,
			runVerify: verify,
			writeReport: false,
			...blocked,
		});
		expect(codeBlocked).toBe(2);
		expect(blocked.out.join("\n")).toContain("safe mode");
		const allowed = lines();
		const codeAllowed = await runMultiCliCommand([b, "do both", "--allow-outside", "--json"], {
			cwd: a,
			safeMode: true,
			runFolder: runner,
			runVerify: verify,
			writeReport: false,
			...allowed,
		});
		expect(codeAllowed).toBe(0);
		const report = JSON.parse(allowed.out.join("\n"));
		expect(report.ok).toBe(true);
		expect(report.folders).toHaveLength(2);
	});
});

describe("v0.6.0 crash watch", () => {
	it("reports a clean UI check, then issues and console errors, without killing user apps", async () => {
		const dir = folder("watch-static");
		writeFileSync(join(dir, "index.html"), "<html><body><button>menu</button></body></html>");
		const clean = await runWatch({
			cwd: dir,
			driver: async () => ({
				status: "passed",
				browser: "chromium",
				skipped: [],
				menu: { status: "passed", detail: "menu opens" },
				theme: { status: "passed", detail: "theme changes" },
				consoleErrors: [],
				notes: ["opened with a fresh temp profile"],
			}),
		});
		expect(clean.status).toBe("clean");
		expect(clean.mode).toBe("ui");
		expect(clean.steps.join("\n")).toContain("fresh temp profile");
		expect(formatWatchReport(clean)).toContain("open apps were not closed, restarted, or killed");
		expect(readFileSync(clean.reportPath!, "utf8")).toContain("No user app was closed");

		const broken = await runWatch({
			cwd: dir,
			driver: async () => ({
				status: "failed",
				browser: "chromium",
				skipped: [],
				menu: { status: "failed", detail: "links stayed hidden" },
				theme: { status: "passed", detail: "theme changes" },
				consoleErrors: ["TypeError: menu is undefined"],
				notes: ["opened with a fresh temp profile"],
			}),
		});
		expect(broken.status).toBe("issues");
		expect(broken.issues.join("\n")).toContain("mobile menu broke");
		expect(broken.issues.join("\n")).toContain("console error: TypeError: menu is undefined");
		const prompt = buildWatchFixPrompt(broken);
		expect(prompt).toContain("Fix what breaks before the user sees it");
		expect(prompt).toContain("Never close, restart, or kill a program the user has open");
	});

	it("runs the project smoke script and reads logs for errors", async () => {
		const dir = folder("watch-smoke");
		writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { smoke: "node smoke.js" } }));
		const clean = await runWatch({
			cwd: dir,
			runSmoke: () => ({ command: "npm run smoke", exitCode: 0, output: "smoke ok" }),
		});
		expect(clean.mode).toBe("smoke");
		expect(clean.status).toBe("clean");
		const broken = await runWatch({
			cwd: dir,
			runSmoke: () => ({ command: "npm run smoke", exitCode: 1, output: "Error: click failed on /pricing\nstack" }),
		});
		expect(broken.status).toBe("issues");
		expect(broken.issues.join("\n")).toContain("smoke check failed");
		expect(broken.issues.join("\n")).toContain("Error: click failed");
		const none = await runWatch({ cwd: folder("watch-none") });
		expect(none.status).toBe("skipped");
		expect(none.skipped[0]).toContain("no static page or smoke/UI script");
	});

	it("CLI watch reports issues with exit 1 and runs the fix pass only with --fix", async () => {
		const dir = folder("watch-cli");
		const io = lines();
		const code = await runWatchCliCommand(["--json"], {
			cwd: dir,
			driver: async () => ({
				status: "failed",
				skipped: [],
				menu: { status: "failed", detail: "menu hidden" },
				theme: { status: "passed", detail: "fine" },
				consoleErrors: [],
				notes: [],
			}),
			writeReport: false,
			...io,
		});
		expect(code).toBe(1);
		expect(JSON.parse(io.out.join("\n")).issues[0]).toContain("mobile menu broke");
		const fixed = lines();
		const fixCode = await runWatchCliCommand(["--fix"], {
			cwd: dir,
			driver: async () => ({
				status: "failed",
				skipped: [],
				menu: { status: "failed", detail: "menu hidden" },
				theme: { status: "passed", detail: "fine" },
				notes: [],
			}),
			runFix: async (report) => (report.status === "issues" ? 0 : 1),
			writeReport: false,
			...fixed,
		});
		expect(fixCode).toBe(0);
	});
});

describe("v0.6.0 share a run", () => {
	it("exports messages, commands, results, diffs, and proofs with secrets scrubbed", () => {
		const dir = folder("share-run");
		const run = buildRunExport({
			cwd: dir,
			entries: sampleEntries(),
			sessionId: "session-123",
			name: "fix login",
			rewindSteps: [
				{
					displayPath: "src/app.ts",
					tool: "edit",
					timestamp: "2026-01-01T00:00:02.000Z",
					diff: "+const token = 'sk-zzzzzzzzzzzzzzzz';",
				},
			],
			proof: { verified: true, verifyRuns: [{ command: "npm test", exitCode: 0, passed: true }] } as never,
			verification: {
				timestamp: "2026-01-01T00:00:03.000Z",
				verdict: "VERIFIED",
				criteria: [],
				gaps: [],
				commands: ["npm test"],
				treeState: "abc",
			},
			now: new Date("2026-01-01T00:00:04.000Z"),
			skipReadProof: true,
		});
		expect(run.format).toBe("aurel-run");
		expect(run.summary).toMatchObject({ messages: 2, commands: 1, diffs: 1, hasProof: true });
		expect(run.commands[0]!.command).toContain("curl");
		expect(run.commands[0]!.result).toContain("API_KEY");
		const serialized = JSON.stringify(run);
		expect(serialized).not.toContain("sk-abcdefghijklmnop1234");
		expect(serialized).not.toContain("sk-zzzzzzzzzzzzzzzz");
		expect(serialized).not.toContain("supersecretvalue123");
		expect(serialized).not.toContain("ghp_123456789012345678901234567890");
		expect(serialized).not.toContain("abcdefghijklmnop");
		expect(serialized).toContain("[REDACTED]");

		const written = writeRunExport(dir, run, { now: new Date("2026-01-01T00:00:04.000Z") });
		expect(written.path).toContain(join(".aurel", "runs"));
		const fromDisk = readRunExport(written.path);
		expect(fromDisk.sessionId).toBe("session-123");
		const readable = renderRunExport(fromDisk);
		expect(readable).toContain("## Transcript");
		expect(readable).toContain("## Commands and results");
		expect(readable).toContain("## Diffs");
		expect(readable).toContain("## Proofs");
		expect(readable).toContain("npm test");
		expect(readable).not.toContain("supersecretvalue123");
		expect(readFileSync(written.path.replace(/\.json$/, ".md"), "utf8")).toContain("AUREL run · fix login");
	});

	it("parses valid run files, rejects junk, and replays through the CLI", async () => {
		const dir = folder("share-cli");
		expect(() => parseRunExport("not json")).toThrow(/invalid JSON/);
		expect(() => parseRunExport(JSON.stringify({ format: "other" }))).toThrow(/missing format/);
		const run = buildRunExport({ cwd: dir, entries: sampleEntries(), skipReadProof: true });
		const written = writeRunExport(dir, run);
		writeFileSync(join(dir, "shared.json"), JSON.stringify(run));
		const io = lines();
		expect(await runReplayCliCommand(["shared.json"], { cwd: dir, ...io })).toBe(0);
		const text = io.out.join("\n");
		expect(text).toContain("# AUREL run");
		expect(text).toContain("## Commands and results");
		expect(text).not.toContain("supersecretvalue123");
		const jsonOut = lines();
		expect(await runReplayCliCommand([written.path, "--json"], { cwd: dir, ...jsonOut })).toBe(0);
		expect(JSON.parse(jsonOut.out.join("\n")).format).toBe("aurel-run");
		const list = lines();
		expect(await runReplayCliCommand([], { cwd: dir, ...list })).toBe(0);
		expect(list.out.join("\n")).toContain(".aurel/runs/run-");
		const missing = lines();
		expect(await runReplayCliCommand(["nope.json"], { cwd: dir, ...missing })).toBe(2);
		expect(missing.err.join("\n")).toContain("not found");
	});
});

describe("v0.6.0 command surface, cards, and ember snapshots support", () => {
	it("lists the new slash and CLI commands", () => {
		for (const name of ["schedule", "multi", "watch", "export-run", "replay"]) {
			expect(BUILTIN_SLASH_COMMANDS.some((command) => command.name === name)).toBe(true);
		}
		const cli = AUREL_CLI_COMMANDS.map((item) => item.command).join("\n");
		for (const name of ["aurel schedule", "aurel multi", "aurel watch", "aurel replay"]) expect(cli).toContain(name);
	});

	it("renders schedule, watch, multi-repo, and run cards with the ember rail", async () => {
		initTheme("ember");
		const dir = folder("cards");
		const a = join(dir, "a");
		const b = join(dir, "b");
		mkdirSync(a, { recursive: true });
		mkdirSync(b, { recursive: true });
		const store = new ScheduleStore(a);
		store.add("check deps and run tests", "every night");
		const scheduleOut = new AurelScheduleCard({ jobs: store.list(), enabled: true }).render(92).join("\n");
		expect(scheduleOut).toContain("scheduled work");
		expect(scheduleOut).toContain("▌");
		expect(scheduleOut).toContain("job-1");
		expect(scheduleOut).toContain("15m per run");

		const watchOut = new AurelWatchCard({
			checkedAt: "2026-01-01T00:00:00.000Z",
			cwd: a,
			mode: "ui",
			status: "issues",
			steps: ["clicked mobile menu: failed"],
			issues: ["console error: boom"],
			skipped: [],
			logs: ["boom"],
		})
			.render(92)
			.join("\n");
		expect(watchOut).toContain("crash watch");
		expect(watchOut).toContain("issues");
		expect(watchOut).toContain("console error: boom");
		expect(watchOut).toContain("no user app was closed");

		const multiReport = await runMultiRepoTask({
			cwd: a,
			secondFolder: b,
			task: "change both",
			runFolder: async () => ({ ok: true, agentExit: 0, summary: "changed" }),
			runVerify: (command) => ({ command, exitCode: 0, output: "ok", passed: true }),
			writeReport: false,
		});
		const multiOut = new AurelMultiRepoCard(multiReport).render(92).join("\n");
		expect(multiOut).toContain("multi repo");
		expect(multiOut).toContain("current");
		expect(multiOut).toContain("second");

		const run = buildRunExport({
			cwd: a,
			entries: sampleEntries(),
			name: "fix login",
			skipReadProof: true,
		});
		const runOut = new AurelRunCard({ run, path: ".aurel/runs/run.json" }).render(92).join("\n");
		expect(runOut).toContain("shared run");
		expect(runOut).toContain("scrubbed");
		expect(runOut).toContain("aurel replay");
	});
});
