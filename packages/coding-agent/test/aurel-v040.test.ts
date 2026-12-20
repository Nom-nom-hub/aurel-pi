import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { learnSkill, parseLearnInput } from "../src/aurel/learn.ts";
import { describeUserEdit, NotesStore } from "../src/aurel/notes.ts";
import { formatRaceResult, type RaceRunner, runRace } from "../src/aurel/race.ts";
import { RewindStore } from "../src/aurel/rewind.ts";
import { SelfStore } from "../src/aurel/self.ts";
import { runRaceCliCommand } from "../src/cli/race-command.ts";
import { AurelNotesCard, AurelSkillCard } from "../src/modes/interactive/aurel/learn-card.ts";
import { AurelRaceCard, AurelRewindCard } from "../src/modes/interactive/aurel/self-card.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";
import { createHarness, type Harness } from "./test-harness.ts";

const dirs: string[] = [];
const harnesses: Harness[] = [];

function tempDir(prefix = "aurel-v040-"): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	dirs.push(dir);
	return dir;
}

function git(cwd: string, args: string[]): string {
	return execFileSync("git", ["-c", "user.name=Teck", "-c", "user.email=ftwenty903@gmail.com", ...args], {
		cwd,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	}).trim();
}

function initRepo(): string {
	const cwd = tempDir("aurel-v040-git-");
	git(cwd, ["init", "-q"]);
	writeFileSync(join(cwd, "base.txt"), "base\n", "utf8");
	git(cwd, ["add", "base.txt"]);
	git(cwd, ["commit", "-q", "-m", "base"]);
	return cwd;
}

afterEach(() => {
	while (harnesses.length > 0) harnesses.pop()?.cleanup();
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("v0.4.0 teach by watching", () => {
	it("turns recent changes into a named skill with when to use, exact steps, proof and a card", () => {
		initTheme("ember");
		const cwd = tempDir();
		const agentDir = tempDir("aurel-v040-agent-");
		const rewind = new RewindStore(cwd);
		rewind.recordChange("write", "src/fetch.ts", null, "export const retry = 1;\n");
		rewind.recordChange("edit", "src/fetch.ts", "export const retry = 1;\n", "export const retry = 3;\n", {
			command: "npm test",
			exitCode: 0,
			passed: true,
			output: "12 passed",
			at: "2026-12-20T22:00:00.000Z",
		});
		const skill = learnSkill({ cwd, agentDir, name: "Add retry backoff" });
		expect(skill.slug).toBe("add-retry-backoff");
		expect(existsSync(join(agentDir, "self", "skills", "add-retry-backoff.md"))).toBe(true);
		const file = readFileSync(skill.file, "utf8");
		expect(file).toContain("title: Add retry backoff");
		expect(file).toContain("## When to use");
		expect(file).toContain("## Exact steps");
		expect(file).toContain("src/fetch.ts");
		expect(file).toContain("-export const retry = 1;");
		expect(file).toContain("+export const retry = 3;");
		expect(file).toContain("npm test");
		expect(file).toContain("exit 0 (passed)");

		// A fresh store loads it, lists it in /self and the prompt section.
		const fresh = new SelfStore(agentDir, cwd);
		expect(fresh.findSkill("Add retry backoff")?.body).toContain("## Exact steps");
		expect(fresh.renderPromptSection()).toContain("Add retry backoff [add-retry-backoff]");
		const selfText = stripAnsi(fresh.renderSummaryText());
		expect(selfText).toContain("Add retry backoff");
		expect(selfText).toContain("skills (1)");

		const card = stripAnsi(new AurelSkillCard(skill).render(120).join("\n"));
		expect(card).toContain("learned skill");
		expect(card).toContain("Add retry backoff");
		expect(card).toContain("When to use");
		expect(card).toContain("Exact steps");
		expect(card).toContain("/self edit add-retry-backoff");

		// Editing keeps the slug and is visible on a fresh load.
		const updated = fresh.updateSkill("add-retry-backoff", { body: "## Exact steps\n\n1. Updated body." });
		expect(updated.slug).toBe("add-retry-backoff");
		expect(new SelfStore(agentDir, cwd).findSkill("add-retry-backoff")?.body).toContain("Updated body.");
	});

	it("accepts words without recent changes, scrubs secrets, and parses /learn name: words", () => {
		expect(parseLearnInput("deploy checklist: run tests, then build")).toEqual({
			name: "deploy checklist",
			words: "run tests, then build",
		});
		expect(parseLearnInput("")).toEqual({});
		const cwd = tempDir();
		const agentDir = tempDir("aurel-v040-agent-");
		const skill = learnSkill({
			cwd,
			agentDir,
			name: "release steps: run npm test with token=sk-secret12345678 then build",
		});
		expect(skill.title).toBe("release steps");
		expect(skill.body).toContain("run npm test");
		expect(readFileSync(skill.file, "utf8")).not.toContain("sk-secret12345678");
		expect(readFileSync(skill.file, "utf8")).toContain("[REDACTED]");
	});
});

describe("v0.4.0 learn from edits", () => {
	it("records a user edit pattern in .aurel/notes.md, dedupes it, and never stores secrets", () => {
		const cwd = tempDir();
		const rewind = new RewindStore(cwd);
		const first = rewind.recordChange("write", "src/note.ts", null, "const retry = 1;\n");
		const step = rewind.recordChange("edit", "src/note.ts", "const retry = 1;\n", "const retry = 2;\n");
		mkdirSync(join(cwd, "src"), { recursive: true });
		writeFileSync(step.path, "const retry = 3;\n", "utf8");
		const notes = new NotesStore(cwd);
		const added = notes.detectFromUserEdits(rewind);
		expect(added).toHaveLength(1);
		expect(added[0]!.text).toContain("user prefers");
		expect(added[0]!.text).toContain("const retry = 3;");
		expect(added[0]!.text).toContain("const retry = 2;");
		expect(added[0]!.text).not.toContain("const retry = 1;");
		expect(added[0]!.source).toContain(`after step ${step.id}`);
		expect(first.id).toBeLessThan(step.id);
		expect(existsSync(join(cwd, ".aurel", "notes.md"))).toBe(true);
		expect(readFileSync(join(cwd, ".aurel", "notes.md"), "utf8")).toContain("src/note.ts");
		expect(notes.detectFromUserEdits(rewind)).toHaveLength(0);
		expect(notes.list()).toHaveLength(1);

		const secret = notes.add('api_key = "sk-abcdefgh12345678" from env');
		expect(secret.text).not.toContain("sk-abcdefgh12345678");
		expect(readFileSync(join(cwd, ".aurel", "notes.md"), "utf8")).not.toContain("sk-abcdefgh12345678");
		notes.edit(secret.id, "user prefers pnpm over npm");
		expect(notes.list().find((note) => note.id === secret.id)?.text).toBe("user prefers pnpm over npm");
		expect(notes.renderPromptSection()).toContain("Project notes");
		expect(notes.renderPromptSection()).toContain("user prefers pnpm over npm");
		notes.delete(secret.id);
		expect(notes.list().some((note) => note.id === secret.id)).toBe(false);
		expect(describeUserEdit(step, readFileSync(step.path, "utf8"))).toContain("user prefers");

		const card = stripAnsi(new AurelNotesCard(notes.path, notes.list()).render(120).join("\n"));
		expect(card).toContain("project notes");
		expect(card).toContain("user prefers");
		expect(card).toContain("/notes edit");
	});

	it("adds learned notes to the prompt before the next turn", async () => {
		const harness = await createHarness({ responses: ["ok", "ok"] });
		harnesses.push(harness);
		const rewind = harness.session.rewindStore;
		const step = rewind.recordChange("write", "app.ts", null, "const mode = 'agent';\n");
		writeFileSync(step.path, "const mode = 'user';\n", "utf8");
		await harness.session.prompt("continue");
		expect(harness.session.notesStore.list().length).toBeGreaterThan(0);
		expect(harness.session.systemPrompt).toContain("Project notes");
		expect(harness.session.systemPrompt).toContain("user prefers");
	});
});

describe("v0.4.0 race proof and winner", () => {
	function setupRaceProject(): string {
		const cwd = tempDir("aurel-v040-race-");
		writeFileSync(
			join(cwd, "package.json"),
			JSON.stringify({ name: "race-fixture", version: "1.0.0", scripts: { test: "node check.mjs" } }),
			"utf8",
		);
		writeFileSync(
			join(cwd, "check.mjs"),
			"import { readFileSync, existsSync } from 'node:fs';\nprocess.exit(existsSync('result.txt') && readFileSync('result.txt','utf8').trim() === 'good' ? 0 : 1);\n",
			"utf8",
		);
		writeFileSync(join(cwd, "result.txt"), "base\n", "utf8");
		return cwd;
	}

	const models = { current: { provider: "p1", id: "m1" }, second: { provider: "p2", id: "m2" } };

	it("runs the project verify command in both copies and lets the proven attempt win", async () => {
		initTheme("ember");
		const cwd = setupRaceProject();
		const runner: RaceRunner = async (context) => {
			writeFileSync(join(context.copyDir, "result.txt"), context.contender === "A" ? "good\n" : "bad\n", "utf8");
			return { verdict: "VERIFIED", testStatus: "passed", proof: "agent claimed ok" };
		};
		const result = await runRace({ cwd, task: "make the check pass", models, runner });
		expect(result.verifyCommand).toBe("npm test");
		expect(result.contenders[0].testStatus).toBe("passed");
		expect(result.contenders[1].testStatus).toBe("failed");
		expect(result.contenders[0].proof).toContain("npm test");
		expect(result.contenders[1].proof).toContain("exit 1");
		expect(result.winner).toBe("A");
		expect(result.winnerReason).toContain("proof passed");
		expect(result.loserDropped).toBe(true);
		expect(existsSync(result.contenders[0].copyDir)).toBe(true);
		expect(existsSync(result.contenders[1].copyDir)).toBe(false);
		const card = stripAnsi(new AurelRaceCard(result).render(120).join("\n"));
		expect(card).toContain("winner A");
		expect(card).toContain("why: proof passed");
		expect(card).toContain("check: npm test");
	});

	it("picks the smaller diff when both attempts pass and says why", async () => {
		const cwd = setupRaceProject();
		const runner: RaceRunner = async (context) => {
			writeFileSync(join(context.copyDir, "result.txt"), "good\n", "utf8");
			if (context.contender === "B") {
				writeFileSync(join(context.copyDir, "extra1.txt"), "one\n", "utf8");
				writeFileSync(join(context.copyDir, "extra2.txt"), "two\n", "utf8");
			}
			return { verdict: "VERIFIED", testStatus: "passed", proof: "ok" };
		};
		const result = await runRace({ cwd, task: "pass both ways", models, runner });
		expect(result.contenders[0].testStatus).toBe("passed");
		expect(result.contenders[1].testStatus).toBe("passed");
		expect(result.winner).toBe("A");
		expect(result.winnerReason).toContain("smaller diff");
		expect(result.winnerReason).toContain("1 vs 3 files");
	});

	it("keeps both copies and reports when both attempts fail", async () => {
		initTheme("ember");
		const cwd = setupRaceProject();
		const stdout: string[] = [];
		const runner: RaceRunner = async (context) => {
			writeFileSync(join(context.copyDir, "result.txt"), "bad\n", "utf8");
			return { verdict: "VERIFIED", testStatus: "passed", proof: "agent claimed ok" };
		};
		const result = await runRace({ cwd, task: "fail both ways", models, runner });
		expect(result.winner).toBeUndefined();
		expect(result.bothFailed).toBe(true);
		expect(result.winnerReason).toContain("both attempts failed proof");
		expect(existsSync(result.contenders[0].copyDir)).toBe(true);
		expect(existsSync(result.contenders[1].copyDir)).toBe(true);
		const lines = formatRaceResult(result).join("\n");
		expect(lines).toContain("both attempts failed proof");
		expect(lines).toContain("kept A:");
		expect(lines).toContain("kept B:");
		const card = stripAnsi(new AurelRaceCard(result).render(120).join("\n"));
		expect(card).toContain("both failed");
		expect(card).toContain("kept A:");
		expect(card).toContain("kept B:");

		const code = await runRaceCliCommand(["fail both ways"], {
			cwd,
			agentDir: tempDir(),
			models,
			runner,
			stdout: (line) => stdout.push(line),
			stderr: () => {},
		});
		expect(code).toBe(0);
		expect(stdout.join("\n")).toContain("both attempts failed proof");
	});
});

describe("v0.4.0 full rewind", () => {
	it("undoes file changes and a commit, keeps a backup ref, and restores cleanly", () => {
		const cwd = initRepo();
		const store = new RewindStore(cwd);
		const base = git(cwd, ["rev-parse", "HEAD"]);
		writeFileSync(join(cwd, "feature.txt"), "one\n", "utf8");
		const fileStep = store.recordChange("write", "feature.txt", null, "one\n");
		git(cwd, ["add", "feature.txt"]);
		git(cwd, ["commit", "-q", "-m", "agent step one"]);
		const commitStep = store.recordCommit("agent step one", {
			command: "npm test",
			exitCode: 0,
			passed: true,
			output: "ok",
			at: "2026-12-20T22:00:00.000Z",
		})!;
		expect(commitStep.kind).toBe("commit");
		expect(commitStep.proof?.passed).toBe(true);
		expect(store.listSteps().map((step) => step.id)).toEqual([fileStep.id, commitStep.id]);
		const plan = store.planRewind(fileStep.id);
		expect(plan.files).toEqual([{ path: join(cwd, "feature.txt"), displayPath: "feature.txt", action: "delete" }]);
		expect(plan.commits).toHaveLength(1);
		expect(plan.desiredCommit).toBe(base);
		expect(store.renderListText()).toContain("npm test -> exit 0 (passed)");
		expect(stripAnsi(new AurelRewindCard(store.listSteps()).render(120).join("\n"))).toContain("proof: npm test");

		const result = store.restoreLast(2);
		expect(result.backupRef).toMatch(/^refs\/aurel\/rewind-backup\//);
		expect(result.undoneCommits).toHaveLength(1);
		expect(result.restored.some((item) => item.displayPath === "feature.txt" && item.action === "deleted")).toBe(
			true,
		);
		expect(git(cwd, ["rev-parse", "HEAD"])).toBe(base);
		expect(existsSync(join(cwd, "feature.txt"))).toBe(false);
		expect(store.listSteps()).toHaveLength(0);
		const refs = git(cwd, ["show-ref"]);
		expect(refs).toContain("refs/aurel/rewind-backup/");
		expect(git(cwd, ["show", `${result.backupCommit}:feature.txt`])).toBe("one");
	});

	it("undoes only the last steps in a multi-step history and keeps earlier commits", () => {
		const cwd = initRepo();
		const store = new RewindStore(cwd);
		writeFileSync(join(cwd, "a.txt"), "a1\n", "utf8");
		store.recordChange("write", "a.txt", null, "a1\n");
		git(cwd, ["add", "a.txt"]);
		git(cwd, ["commit", "-q", "-m", "step a"]);
		store.recordCommit("step a");
		const commitA = git(cwd, ["rev-parse", "HEAD"]);

		writeFileSync(join(cwd, "b.txt"), "b1\n", "utf8");
		store.recordChange("write", "b.txt", null, "b1\n");
		git(cwd, ["add", "b.txt"]);
		git(cwd, ["commit", "-q", "-m", "step b"]);
		store.recordCommit("step b");
		const commitB = git(cwd, ["rev-parse", "HEAD"]);
		expect(commitB).not.toBe(commitA);

		const result = store.restoreLast(2);
		expect(git(cwd, ["rev-parse", "HEAD"])).toBe(commitA);
		expect(existsSync(join(cwd, "b.txt"))).toBe(false);
		expect(readFileSync(join(cwd, "a.txt"), "utf8")).toBe("a1\n");
		expect(store.listSteps().map((step) => step.tool)).toEqual(["write", "commit"]);
		expect(result.backupRef).toMatch(/^refs\/aurel\/rewind-backup\//);
	});
});
