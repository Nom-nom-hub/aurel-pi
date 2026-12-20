import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { splitShellSegments } from "../src/aurel/approval.ts";
import { askBrain, BrainStore, buildBrain, renderBrainPromptSection } from "../src/aurel/brain.ts";
import {
	isBehaviorChange,
	planDocUpdates,
	renderDocsPromptSection,
	renderDocsStandingSection,
} from "../src/aurel/docs.ts";
import { detectErrorReport, renderErrorFixSection } from "../src/aurel/error-fix.ts";
import { explainFile, explainTarget, formatExplanation, renderExplainSection } from "../src/aurel/explain.ts";
import { commitGoalStep } from "../src/aurel/goal.ts";
import { AUREL_INSTRUCTIONS } from "../src/aurel/instructions.ts";
import {
	evaluateReplyProof,
	formatProofBlock,
	formatUiCheckSkippedLine,
	isVerifyCommand,
	readProof,
	recordProofUiCheck,
	type UiCheckProof,
} from "../src/aurel/proof.ts";
import { formatReviewResult, isGitCommitCommand, reviewDiffText, runReview } from "../src/aurel/review.ts";
import {
	detectHeadlessBrowser,
	formatStaticSiteCheck,
	isStaticSite,
	runAndRecordStaticSiteCheck,
	runStaticSiteUiCheck,
	STATIC_SITE_UI_PLAYBOOK,
	startStaticServer,
	uiFilesChanged,
} from "../src/aurel/static-site.ts";
import { runUiCheckCliCommand, UI_CHECK_USAGE } from "../src/cli/ui-check-command.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { AurelBrainCard, AurelExplainCard, AurelReviewCard } from "../src/modes/interactive/aurel/batch3-cards.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";
import { createHarness, type Harness } from "./test-harness.ts";

const dirs: string[] = [];
const harnesses: Harness[] = [];

function tempDir(prefix = "aurel-v050-"): string {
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
	const cwd = tempDir("aurel-v050-git-");
	git(cwd, ["init", "-q"]);
	git(cwd, ["config", "user.name", "Teck"]);
	git(cwd, ["config", "user.email", "ftwenty903@gmail.com"]);
	writeFileSync(join(cwd, "base.txt"), "base\n", "utf8");
	git(cwd, ["add", "base.txt"]);
	git(cwd, ["commit", "-q", "-m", "base"]);
	return cwd;
}

function skippedUiCheck(): UiCheckProof {
	return {
		status: "skipped",
		checkedAt: "2026-12-20T22:00:00.000Z",
		skipped: ["mobile menu", "theme toggle"],
		details: ["no headless browser found"],
	};
}

beforeAll(() => {
	initTheme("ember");
});

afterEach(() => {
	while (harnesses.length > 0) harnesses.pop()?.cleanup();
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("v0.5.0 paste an error, get a fix", () => {
	it("recognizes stack traces, failing test output, bug reports, and normal chatter", () => {
		const trace = "TypeError: boom\n    at run (/repo/src/app.ts:12:5)\n    at main (/repo/src/main.ts:3:1)";
		const stack = detectErrorReport(trace);
		expect(stack.detected).toBe(true);
		expect(stack.kind).toBe("stack-trace");
		expect(stack.summary.length).toBeGreaterThan(0);
		expect(stack.evidence.length).toBeGreaterThan(0);
		expect(renderErrorFixSection(stack)).toContain("failing regression test");
		expect(renderErrorFixSection(stack)).toContain("Commit the fix and the test");
		expect(renderErrorFixSection(stack)).toContain("could not be made");

		const testOut = "FAIL src/theme.test.ts\nTests: 1 failed, 2 passed\nAssertionError: expected dark, got light";
		const failing = detectErrorReport(testOut);
		expect(failing.detected).toBe(true);
		expect(failing.kind).toBe("test-output");
		expect(failing.evidence.some((line) => /FAIL|AssertionError/.test(line))).toBe(true);

		const bug = detectErrorReport(
			"The mobile menu opens but stays blank and the theme toggle does not work on the page.",
		);
		expect(bug.detected).toBe(true);
		expect(bug.kind).toBe("bug-report");

		const plain = detectErrorReport("Please add a small section about backups to the docs.");
		expect(plain.detected).toBe(false);
		expect(renderErrorFixSection(plain)).toBe("");
	});

	it("injects the error-fix guidance into the prompt only when an error is pasted", async () => {
		const harness = await createHarness({ responses: ["ok", "ok", "ok"] });
		harnesses.push(harness);
		await harness.session.prompt("TypeError: boom\n    at run (/repo/src/app.ts:12:5)");
		expect(harness.session.errorReport?.detected).toBe(true);
		expect(harness.session.systemPrompt).toContain("Fix a pasted error");
		expect(harness.session.systemPrompt).toContain("failing regression test FIRST");
		await harness.session.prompt("now update the readme");
		expect(harness.session.errorReport).toBeUndefined();
		expect(harness.session.systemPrompt).not.toContain("Fix a pasted error");
	});

	it("adds the pasted-error rules to the prompt when an error is pasted", () => {
		const report = detectErrorReport("TypeError: boom\n    at run (/repo/src/app.ts:12:5)");
		const section = renderErrorFixSection(report);
		expect(section).toContain("failing regression test FIRST");
		expect(section).toContain("Commit the fix and the test");
	});
});

describe("v0.5.0 codebase brain", () => {
	function setupProject(): string {
		const cwd = tempDir("aurel-v050-brain-");
		mkdirSync(join(cwd, "src", "auth"), { recursive: true });
		mkdirSync(join(cwd, "src", "routes"), { recursive: true });
		mkdirSync(join(cwd, "src", "data"), { recursive: true });
		writeFileSync(
			join(cwd, "package.json"),
			JSON.stringify({ name: "demo-app", scripts: { test: "vitest" } }),
			"utf8",
		);
		writeFileSync(join(cwd, "README.md"), "# Demo\n", "utf8");
		writeFileSync(join(cwd, "src", "index.ts"), "import './auth/login';\nconsole.log('start');\n", "utf8");
		writeFileSync(join(cwd, "src", "auth", "login.ts"), "export function login() { return true; }\n", "utf8");
		writeFileSync(join(cwd, "src", "routes", "users.ts"), "export const usersRoute = '/users';\n", "utf8");
		writeFileSync(join(cwd, "src", "data", "store.ts"), "export const store = new Map();\n", "utf8");
		return cwd;
	}

	it("builds and persists a small map under .aurel/brain.json with languages, entry points, key files and areas", () => {
		const cwd = setupProject();
		const brain = buildBrain(cwd);
		expect(brain.project).toBe("demo-app");
		expect(brain.languages.TypeScript).toBeGreaterThanOrEqual(3);
		expect(brain.entryPoints.some((file) => file.includes("src/index.ts"))).toBe(true);
		expect(brain.keyFiles).toContain("package.json");
		expect(brain.keyFiles).toContain("README.md");
		const auth = brain.areas.find((area) => area.name === "auth");
		expect(auth?.files).toContain("src/auth/login.ts");
		expect(brain.areas.some((area) => area.name === "routes")).toBe(true);
		expect(brain.areas.some((area) => area.name === "data")).toBe(true);

		const store = new BrainStore(cwd);
		expect(store.exists()).toBe(false);
		const saved = store.ensure();
		expect(existsSync(join(cwd, ".aurel", "brain.json"))).toBe(true);
		expect(store.exists()).toBe(true);
		expect(new BrainStore(cwd).load()?.filesIndexed).toBe(saved.filesIndexed);
		expect(renderBrainPromptSection(saved)).toContain("Codebase brain");
	});

	it("answers where is auth handled from the map plus a quick check on disk", () => {
		const cwd = setupProject();
		const store = new BrainStore(cwd);
		store.ensure();
		const answer = askBrain(store.load()!, "where is auth handled");
		expect(answer.area).toBe("auth");
		expect(answer.answer).toContain("src/auth/login.ts");
		expect(answer.answer).toContain("Quick check: all mapped files exist");
		expect(answer.files.find((file) => file.path === "src/auth/login.ts")?.exists).toBe(true);

		rmSync(join(cwd, "src", "auth", "login.ts"));
		const stale = store.ask("where is auth handled");
		expect(stale.answer).toContain("missing");
		expect(stale.files.find((file) => file.path === "src/auth/login.ts")?.exists).toBe(false);
	});

	it("keeps the map current after a change and refreshes on demand", () => {
		const cwd = setupProject();
		const store = new BrainStore(cwd);
		const before = store.ensure();
		const countBefore = before.filesIndexed;
		writeFileSync(join(cwd, "src", "auth", "session.ts"), "export function session() {}\n", "utf8");
		const updated = store.updateAfterChange(["src/auth/session.ts"]);
		expect(updated?.filesIndexed).toBe(countBefore + 1);
		expect(updated?.areas.find((area) => area.name === "auth")?.files).toContain("src/auth/session.ts");
		const refreshed = store.refresh();
		expect(refreshed.filesIndexed).toBeGreaterThanOrEqual(countBefore + 1);
		const card = stripAnsi(new AurelBrainCard({ brain: refreshed }).render(120).join("\n"));
		expect(card).toContain("codebase brain");
		expect(card).toContain("/brain refresh");
		expect(card).toContain("auth:");
		const answerCard = stripAnsi(
			new AurelBrainCard({ answer: store.ask("where is auth handled") }).render(120).join("\n"),
		);
		expect(answerCard).toContain("src/auth/login.ts");
	});

	it("builds the map on first session open and includes it in the prompt", async () => {
		const harness = await createHarness({ responses: ["ok"] });
		harnesses.push(harness);
		const cwd = harness.tempDir;
		expect(existsSync(join(cwd, ".aurel", "brain.json"))).toBe(true);
		expect(harness.session.brainStore.load()?.version).toBe(1);
		writeFileSync(join(cwd, "app.ts"), "export const ready = true;\n", "utf8");
		harness.session.brainStore.refresh();
		harness.session.refreshSelfExtensions();
		expect(harness.session.systemPrompt).toContain("Codebase brain");
	});
});

describe("v0.5.0 explain any file", () => {
	it("explains a file in plain words with parts and risky spots, short by default", () => {
		const cwd = tempDir("aurel-v050-explain-");
		mkdirSync(join(cwd, "src"), { recursive: true });
		const source = [
			"/** Creates and checks login sessions for signed-in users. */",
			"export interface Session { id: string }",
			"export function createSession(id: string) { return { id }; }",
			"export function verifySession(session: Session) { return Boolean(session.id); }",
			"export function revokeSession(id: string) {",
			"  try { eval(id); } catch {}",
			"}",
			"export function render(name: string) { document.body.innerHTML = name; }",
			"export function a1() {}",
			"export function a2() {}",
			"export function a3() {}",
			"export function a4() {}",
			"export function a5() {}",
		].join("\n");
		writeFileSync(join(cwd, "src", "session.ts"), source, "utf8");

		const explanation = explainFile(cwd, "src/session.ts");
		expect(explanation.kind).toBe("file");
		expect(explanation.language).toBe("TypeScript");
		expect(explanation.what).toContain("Creates and checks login sessions");
		expect(explanation.parts.map((part) => part.name)).toContain("createSession");
		expect(explanation.parts.map((part) => part.name)).toContain("verifySession");
		expect(explanation.parts.length).toBeLessThanOrEqual(6);
		expect(explanation.truncated).toBe(true);
		expect(explanation.risks.some((risk) => risk.why.includes("runs text as code"))).toBe(true);
		expect(explanation.risks.some((risk) => risk.why.includes("raw HTML"))).toBe(true);
		expect(explanation.risks.length).toBeLessThanOrEqual(3);

		const full = explainFile(cwd, "src/session.ts", { full: true });
		expect(full.parts.length).toBeGreaterThan(6);

		const lines = formatExplanation(explanation).join("\n");
		expect(lines).toContain("What it does:");
		expect(lines).toContain("Main parts:");
		expect(lines).toContain("Risky spots:");
		expect(renderExplainSection()).toContain("plain words");

		const card = stripAnsi(new AurelExplainCard(explanation).render(120).join("\n"));
		expect(card).toContain("explain");
		expect(card).toContain("src/session.ts");
		expect(card).toContain("Main parts:");
	});

	it("explains an area through the brain and handles unknown targets", () => {
		const cwd = tempDir("aurel-v050-explain-area-");
		mkdirSync(join(cwd, "auth"), { recursive: true });
		writeFileSync(join(cwd, "auth", "login.ts"), "export function login() {}\n", "utf8");
		writeFileSync(join(cwd, "auth", "session.ts"), "export function session() {}\n", "utf8");
		new BrainStore(cwd).refresh();
		const area = explainTarget(cwd, "auth");
		expect(area.kind).toBe("area");
		expect(area.parts.map((part) => part.name)).toContain("auth/login.ts");
		const missing = explainTarget(cwd, "nonexistent-area-xyz");
		expect(missing.what).toContain("No file or mapped area matches");
		expect(formatExplanation(missing).join("\n")).toContain("Known areas");
	});
});

describe("v0.5.0 review mode", () => {
	it("blocks on secrets, injection and conflict markers but not on warnings", () => {
		const secret = reviewDiffText(
			'--- a/app.ts\n+++ b/app.ts\n@@ -1,0 +1,1 @@\n+const apiKey = "sk-abcdefghijklmnopqrstuvwxyz123456";\n',
		);
		expect(secret.some((finding) => finding.kind === "secret" && finding.severity === "blocker")).toBe(true);
		const injection = reviewDiffText("--- a/app.ts\n+++ b/app.ts\n@@ -1,0 +1,1 @@\n+el.innerHTML = userInput;\n");
		expect(injection.some((finding) => finding.kind === "injection" && finding.severity === "blocker")).toBe(true);
		const conflict = reviewDiffText("--- a/app.ts\n+++ b/app.ts\n@@ -1,0 +1,1 @@\n+<<<<<<< HEAD\n");
		expect(
			conflict.some((finding) => finding.title === "merge conflict marker" && finding.severity === "blocker"),
		).toBe(true);
		const warnings = reviewDiffText("--- a/app.ts\n+++ b/app.ts\n@@ -1,0 +1,2 @@\n+debugger;\n+JSON.parse(input);\n");
		expect(warnings.length).toBeGreaterThan(0);
		expect(warnings.every((finding) => finding.severity === "warning")).toBe(true);
		expect(
			reviewDiffText(
				"--- a/app.ts\n+++ b/app.ts\n@@ -1,0 +1,1 @@\n+const total = items.reduce((sum, item) => sum + item, 0);\n",
			),
		).toEqual([]);
	});

	it("runs on a real git diff, shows findings, and blocks only on blockers", async () => {
		const cwd = initRepo();
		writeFileSync(join(cwd, "app.ts"), "export const greeting = 'hello';\n", "utf8");
		const clean = await runReview({ cwd });
		expect(clean.files).toContain("app.ts");
		expect(clean.blocked).toBe(false);
		expect(clean.findings).toEqual([]);
		expect(formatReviewResult(clean).join("\n")).toContain("no real findings");

		writeFileSync(join(cwd, "app.ts"), "export const password = 'hunter2-secret';\n", "utf8");
		const blocked = await runReview({ cwd });
		expect(blocked.blocked).toBe(true);
		expect(blocked.findings.some((finding) => finding.kind === "secret")).toBe(true);
		expect(formatReviewResult(blocked).join("\n")).toContain("BLOCK");
		const card = stripAnsi(new AurelReviewCard(blocked).render(120).join("\n"));
		expect(card).toContain("review");
		expect(card).toContain("blocked");

		expect(isGitCommitCommand("git commit -m 'x'", splitShellSegments)).toBe(true);
		expect(isGitCommitCommand("npm test && git -c user.name=Teck commit -m x", splitShellSegments)).toBe(true);
		expect(isGitCommitCommand("git status", splitShellSegments)).toBe(false);
	});

	it("blocks goal commits on a real finding and leaves git history clean", async () => {
		const cwd = initRepo();
		writeFileSync(join(cwd, "leak.ts"), "const token = 'ghp_abcdefghijklmnopqrstuvwxyz1234567890';\n", "utf8");
		const before = git(cwd, ["rev-parse", "HEAD"]);
		const blocked = await commitGoalStep("add leak", cwd);
		expect(blocked.ok).toBe(false);
		expect(blocked.message).toContain("commit blocked by review");
		expect(git(cwd, ["rev-parse", "HEAD"])).toBe(before);

		writeFileSync(join(cwd, "leak.ts"), "export const tokenName = 'AUTH_TOKEN';\n", "utf8");
		const ok = await commitGoalStep("add token name", cwd);
		expect(ok.ok).toBe(true);
		expect(git(cwd, ["rev-parse", "HEAD"])).not.toBe(before);
	});

	it("blocks agent bash git commits through the session tool gate", async () => {
		const harness = await createHarness({ responses: ["ok"] });
		harnesses.push(harness);
		const cwd = harness.tempDir;
		git(cwd, ["init", "-q"]);
		git(cwd, ["config", "user.name", "Teck"]);
		git(cwd, ["config", "user.email", "ftwenty903@gmail.com"]);
		writeFileSync(join(cwd, "base.txt"), "base\n", "utf8");
		git(cwd, ["add", "base.txt"]);
		git(cwd, ["commit", "-q", "-m", "base"]);
		writeFileSync(join(cwd, "leak.ts"), "const apiKey = 'sk-abcdefghijklmnopqrstuvwxyz123456';\n", "utf8");
		const before = git(cwd, ["rev-parse", "HEAD"]);
		const result = await (
			harness.session as unknown as {
				_beforeToolCall: (context: unknown) => Promise<{ block?: boolean; reason?: string } | undefined>;
			}
		)._beforeToolCall({
			toolCall: { name: "bash", id: "t1" },
			args: { command: "git add -A && git commit -m 'add leak'" },
		});
		expect(result?.block).toBe(true);
		expect(result?.reason).toContain("commit blocked by review");
		expect(git(cwd, ["rev-parse", "HEAD"])).toBe(before);
		expect(AUREL_INSTRUCTIONS).toContain("Review mode");
		expect(AUREL_INSTRUCTIONS).toContain("without being asked");
	});
});

describe("v0.5.0 docs writing and eagerness", () => {
	it("plans README, CHANGELOG and docs updates based on behavior change and eagerness", () => {
		const cwd = tempDir("aurel-v050-docs-");
		mkdirSync(join(cwd, "docs"), { recursive: true });
		writeFileSync(join(cwd, "README.md"), "# Demo\n", "utf8");
		writeFileSync(join(cwd, "CHANGELOG.md"), "# Changelog\n", "utf8");
		writeFileSync(join(cwd, "docs", "workflow.md"), "# Workflow\n", "utf8");

		expect(isBehaviorChange(["src/routes/users.ts"])).toBe(true);
		expect(isBehaviorChange(["README.md"])).toBe(false);
		expect(isBehaviorChange(["src/app.test.ts"])).toBe(false);

		const normal = planDocUpdates(cwd, ["src/routes/users.ts"], "normal");
		expect(normal.required).toBe(true);
		expect(normal.targets).toEqual(expect.arrayContaining(["README.md", "CHANGELOG.md", "docs/workflow.md"]));
		expect(normal.note).toContain("plain words");

		const normalDocsOnly = planDocUpdates(cwd, ["README.md"], "normal");
		expect(normalDocsOnly.required).toBe(false);

		const minimal = planDocUpdates(cwd, ["src/routes/users.ts"], "minimal");
		expect(minimal.targets).toEqual(["CHANGELOG.md"]);
		expect(minimal.note).toContain("one short CHANGELOG line");

		const eager = planDocUpdates(cwd, ["README.md"], "eager");
		expect(eager.required).toBe(true);
		expect(eager.note).toContain("every change");

		const off = planDocUpdates(cwd, ["src/routes/users.ts"], "off");
		expect(off.targets).toEqual([]);
		expect(off.required).toBe(false);
		expect(off.note).toContain("off");
	});

	it("renders docs prompt sections and persists docsEagerness in settings", async () => {
		const cwd = tempDir("aurel-v050-docs-settings-");
		writeFileSync(join(cwd, "README.md"), "# Demo\n", "utf8");
		const standing = renderDocsStandingSection("normal");
		expect(standing).toContain("in plain words");
		const prompt = renderDocsPromptSection({ cwd, changedFiles: ["src/app.ts"], eagerness: "normal" });
		expect(prompt).toContain("Docs writing");
		expect(prompt).toContain("README.md");
		expect(renderDocsPromptSection({ cwd, changedFiles: ["src/app.ts"], eagerness: "off" })).toBe("");

		const project = tempDir("aurel-v050-docs-project-");
		const agentDir = tempDir("aurel-v050-docs-agent-");
		const manager = SettingsManager.create(project, agentDir);
		expect(manager.getDocsEagerness()).toBe("normal");
		manager.setDocsEagerness("eager");
		expect(manager.getDocsEagerness()).toBe("eager");
		await manager.flush();
		expect(SettingsManager.create(project, agentDir).getDocsEagerness()).toBe("eager");
		manager.setDocsEagerness("off");
		await manager.flush();
		expect(SettingsManager.create(project, agentDir).getDocsEagerness()).toBe("off");
	});

	it("adds the docs update section to the session prompt when behavior changed", async () => {
		const harness = await createHarness({ responses: ["ok"], settings: { docsEagerness: "eager" } });
		harnesses.push(harness);
		expect(harness.session.systemPrompt).toContain("Docs writing");
		expect(harness.session.systemPrompt).toContain("eager");
	});
});

describe("v0.5.0 static-site UI playbook and real browser check", () => {
	function site(): string {
		const cwd = tempDir("aurel-v050-site-");
		writeFileSync(
			join(cwd, "index.html"),
			'<!doctype html><html><head><style>:root{--bg:#fff;--text:#111}body{background:var(--bg);color:var(--text)}</style></head><body><header><button id="theme-toggle" aria-label="Toggle theme">theme</button><button id="menu-toggle" aria-label="Open menu" aria-controls="menu">menu</button></header><nav id="menu"><a href="#a">A</a></nav><main><section>one</section><section>two</section></main></body></html>',
			"utf8",
		);
		return cwd;
	}

	it("keeps the static-site playbook in the built-in guidance", () => {
		expect(STATIC_SITE_UI_PLAYBOOK).toContain("CSS variables");
		expect(STATIC_SITE_UI_PLAYBOOK).toContain("Never hardcode colors");
		expect(STATIC_SITE_UI_PLAYBOOK).toContain("localStorage");
		expect(STATIC_SITE_UI_PLAYBOOK).toContain("prefers-color-scheme");
		expect(STATIC_SITE_UI_PLAYBOOK).toContain("aria-expanded");
		expect(STATIC_SITE_UI_PLAYBOOK).toContain("z-index");
		expect(STATIC_SITE_UI_PLAYBOOK).toContain("aurel ui-check");
		expect(AUREL_INSTRUCTIONS).toContain("Static-site UI playbook");
		expect(AUREL_INSTRUCTIONS).toContain("prefers-color-scheme");
	});

	it("detects a static site and changed UI files", () => {
		const cwd = site();
		expect(isStaticSite(cwd)).toBe(true);
		expect(isStaticSite(tempDir("aurel-v050-empty-"))).toBe(false);
		expect(uiFilesChanged(["index.html"])).toBe(true);
		expect(uiFilesChanged(["styles/theme.css"])).toBe(true);
		expect(uiFilesChanged(["src/auth/login.ts"])).toBe(true);
		expect(uiFilesChanged(["README.md", "data.json"])).toBe(false);
	});

	it("serves the page on loopback for the check", async () => {
		const cwd = site();
		const server = await startStaticServer(cwd);
		try {
			expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/index\.html$/);
			const response = await fetch(server.url);
			expect(response.status).toBe(200);
			const body = await response.text();
			expect(body).toContain("theme-toggle");
			expect(body).toContain("menu-toggle");
		} finally {
			await server.close();
		}
	});

	it("reports skipped checks by name when no headless browser is available", async () => {
		const cwd = site();
		expect(detectHeadlessBrowser("/definitely/not/a/browser")).toBeUndefined();
		const result = await runStaticSiteUiCheck({ cwd, noBrowser: true });
		expect(result.status).toBe("skipped");
		expect(result.skipped).toEqual(["mobile menu", "theme toggle"]);
		expect(result.notes[0]).toContain("no headless");
		const lines = formatStaticSiteCheck(result).join("\n");
		expect(lines).toContain("skipped: mobile menu, theme toggle");
		const record = await runAndRecordStaticSiteCheck({ cwd, noBrowser: true });
		expect(record.status).toBe("skipped");
		const saved = readProof(cwd);
		expect(saved?.uiCheck?.status).toBe("skipped");
		expect(saved?.uiCheck?.skipped).toEqual(["mobile menu", "theme toggle"]);
		expect(formatProofBlock(saved)).toContain("skipped: static-site UI check (mobile menu, theme toggle)");
		expect(formatUiCheckSkippedLine(skippedUiCheck())).toContain("mobile menu, theme toggle");
	});

	it("passes and fails based on the menu and theme checks driven by a browser", async () => {
		const cwd = site();
		const passed = await runStaticSiteUiCheck({
			cwd,
			driver: async () => ({
				status: "passed",
				browser: "/usr/bin/chromium",
				skipped: [],
				menu: { status: "passed", detail: "2 menu link(s) visible after click", links: 2, visibleLinks: 2 },
				theme: {
					status: "passed",
					detail: "colors changed across 4 section(s)",
					changedSections: 4,
					storage: true,
				},
				notes: ["menu: 2 menu link(s) visible after click", "theme: colors changed across 4 section(s)"],
			}),
		});
		expect(passed.status).toBe("passed");
		expect(formatStaticSiteCheck(passed).join("\n")).toContain("mobile menu: passed");
		expect(formatStaticSiteCheck(passed).join("\n")).toContain("theme toggle: passed");

		const failed = await runStaticSiteUiCheck({
			cwd,
			driver: async () => ({
				status: "failed",
				browser: "/usr/bin/chromium",
				skipped: [],
				menu: { status: "failed", detail: "menu clicked but no links are visible" },
				theme: { status: "failed", detail: "colors changed in only 1 place(s); sections kept hardcoded colors" },
				notes: [],
			}),
		});
		expect(failed.status).toBe("failed");
		const record = await runAndRecordStaticSiteCheck({
			cwd,
			driver: async () => ({
				status: "failed",
				browser: "/usr/bin/chromium",
				skipped: [],
				menu: { status: "failed", detail: "menu clicked but no links are visible" },
				theme: { status: "failed", detail: "sections kept hardcoded colors" },
				notes: [],
			}),
		});
		expect(record.status).toBe("failed");
		expect(readProof(cwd)?.uiCheck?.status).toBe("failed");
		expect(formatProofBlock(readProof(cwd))).toContain("static-site UI check failed");
	});

	it("runs the ui-check CLI with human, JSON, skipped and failed exits", async () => {
		const cwd = site();
		expect(UI_CHECK_USAGE).toContain("aurel ui-check");
		expect(isVerifyCommand("aurel ui-check")).toBe(true);
		const out: string[] = [];
		const code = await runUiCheckCliCommand(["--json", "--no-browser"], { cwd, stdout: (line) => out.push(line) });
		expect(code).toBe(0);
		const parsed = JSON.parse(out[0]!) as { status: string; skipped: string[] };
		expect(parsed.status).toBe("skipped");
		expect(parsed.skipped).toEqual(["mobile menu", "theme toggle"]);

		const passOut: string[] = [];
		const passCode = await runUiCheckCliCommand([], {
			cwd,
			stdout: (line) => passOut.push(line),
			driver: async () => ({
				status: "passed",
				browser: "/usr/bin/chromium",
				skipped: [],
				menu: { status: "passed", detail: "links visible" },
				theme: { status: "passed", detail: "colors changed" },
				notes: [],
			}),
		});
		expect(passCode).toBe(0);
		expect(passOut.join("\n")).toContain("passed");

		const failOut: string[] = [];
		const failCode = await runUiCheckCliCommand([], {
			cwd,
			stdout: (line) => failOut.push(line),
			driver: async () => ({
				status: "failed",
				browser: "/usr/bin/chromium",
				skipped: [],
				menu: { status: "failed", detail: "no links visible" },
				theme: { status: "failed", detail: "colors did not change" },
				notes: [],
			}),
		});
		expect(failCode).toBe(1);
		expect(failOut.join("\n")).toContain("failed");

		const help: string[] = [];
		expect(await runUiCheckCliCommand(["--help"], { cwd, stdout: (line) => help.push(line) })).toBe(0);
		expect(help.join("\n")).toContain("--browser");
		expect(await runUiCheckCliCommand(["--bogus"], { cwd, stderr: () => {} })).toBe(2);
	});

	it("promotes or blocks a done reply on static-site UI changes using the browser proof", () => {
		const run = { command: "aurel ui-check", passed: true, exitCode: 0, output: "menu and theme passed" };
		const skipped = evaluateReplyProof({
			replyText: "Fixed the mobile menu and theme.",
			verifyRuns: [run],
			changedFiles: ["index.html", "styles.css"],
			staticSiteUiChanged: true,
			uiCheck: skippedUiCheck(),
		});
		expect(skipped.proven).toBe(true);
		expect(skipped.proofBlock).toContain("skipped: static-site UI check (mobile menu, theme toggle)");

		const missing = evaluateReplyProof({
			replyText: "Fixed the mobile menu and theme.",
			verifyRuns: [run],
			changedFiles: ["index.html"],
			staticSiteUiChanged: true,
		});
		expect(missing.proven).toBe(false);
		expect(missing.marker).toContain("no browser check ran");

		const failed = evaluateReplyProof({
			replyText: "Fixed the mobile menu and theme.",
			verifyRuns: [run],
			changedFiles: ["index.html"],
			staticSiteUiChanged: true,
			uiCheck: {
				status: "failed",
				checkedAt: "2026-12-20T22:00:00.000Z",
				skipped: [],
				details: [],
				menu: "menu clicked but no links are visible",
			},
		});
		expect(failed.proven).toBe(false);
		expect(failed.marker).toContain("static-site UI check failed");
		expect(failed.marker).toContain("menu clicked but no links are visible");

		const noRun = evaluateReplyProof({
			replyText: "Fixed the mobile menu and theme.",
			verifyRuns: [],
			changedFiles: ["index.html"],
			staticSiteUiChanged: true,
			uiCheck: skippedUiCheck(),
		});
		expect(noRun.proven).toBe(false);
		expect(noRun.marker).toContain("no verify run happened");
		expect(noRun.marker).toContain("Skipped: static-site UI check");

		const cwd = tempDir("aurel-v050-proof-");
		recordProofUiCheck(cwd, skippedUiCheck());
		expect(readProof(cwd)?.uiCheck?.status).toBe("skipped");
	});
});
