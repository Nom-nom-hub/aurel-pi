import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	buildWindowsUpdateHelperScript,
	checkForAurelUpdate,
	downloadAndVerifyUpdate,
	installPreparedUpdate,
	parseChecksums,
	parseUpdateRelease,
	selectUpdateAsset,
	sha256Hex,
	type UpdateRelease,
} from "../src/aurel/update.ts";
import { AuthStorage } from "../src/core/auth-storage.ts";
import { createAgentSession } from "../src/core/sdk.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { AurelUpdateCard } from "../src/modes/interactive/aurel/self-card.ts";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";
import { createModelRegistry, getModelRuntime } from "./model-runtime-test-utils.ts";
import { allowNetwork } from "./test-network-env.ts";
import { createTestResourceLoader } from "./utilities.ts";

const dirs: string[] = [];

function tempDir(prefix = "aurel-v021-"): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	dirs.push(dir);
	return dir;
}

beforeEach(() => {
	allowNetwork();
});

afterEach(() => {
	vi.restoreAllMocks();
	while (dirs.length > 0) {
		const dir = dirs.pop();
		if (dir) rmSync(dir, { recursive: true, force: true });
	}
});

const MODELS_JSON = JSON.stringify({
	providers: {
		ollama: {
			baseUrl: "http://127.0.0.1:11434/v1",
			api: "openai-completions",
			apiKey: "ollama",
			models: [{ id: "qwen2.5-coder:7b", name: "Qwen Coder" }],
		},
		"local-gw": {
			baseUrl: "https://gateway.example.invalid/v1",
			api: "openai-completions",
			apiKey: "local-key",
			models: [{ id: "my-model", name: "My Model" }],
		},
	},
});

async function openSession(root: string, cwd: string, modelsPath: string) {
	const authStorage = AuthStorage.inMemory({ anthropic: { type: "api_key", key: "test-key" } });
	const runtime = getModelRuntime(await createModelRegistry(authStorage, modelsPath));
	const settingsManager = SettingsManager.create(cwd, root);
	const created = await createAgentSession({
		cwd,
		agentDir: root,
		modelRuntime: runtime,
		settingsManager,
		sessionManager: SessionManager.inMemory(cwd),
		resourceLoader: createTestResourceLoader(),
	});
	return { ...created, runtime, settingsManager };
}

describe("saved default model", () => {
	it("restores a chosen ollama and custom models.json model after quit and reopen, including a new folder", async () => {
		for (const [provider, id] of [
			["ollama", "qwen2.5-coder:7b"],
			["local-gw", "my-model"],
		] as const) {
			const root = tempDir();
			const project1 = join(root, "project-a");
			const project2 = join(root, "project-b");
			mkdirSync(project1, { recursive: true });
			mkdirSync(project2, { recursive: true });
			const modelsPath = join(root, "models.json");
			writeFileSync(modelsPath, MODELS_JSON);

			const first = await openSession(root, project1, modelsPath);
			const chosen = first.runtime.getModel(provider, id);
			expect(chosen, `${provider}/${id} should be available`).toBeDefined();
			await first.session.setModel(chosen!, { persist: true });
			await first.settingsManager.flush();
			expect(first.settingsManager.getDefaultProvider()).toBe(provider);
			expect(first.settingsManager.getDefaultModel()).toBe(id);
			first.session.dispose();
			await first.runtime.dispose();

			// Quit and reopen: fresh settings manager, runtime, and a different working folder (like /cd or aurel <folder>).
			const second = await openSession(root, project2, modelsPath);
			expect(second.session.model?.provider).toBe(provider);
			expect(second.session.model?.id).toBe(id);
			expect(second.modelFallbackMessage).toBeUndefined();

			// A one-session model pick must not overwrite the saved default.
			const other = second.runtime.getModel(
				provider === "ollama" ? "local-gw" : "ollama",
				provider === "ollama" ? "my-model" : "qwen2.5-coder:7b",
			);
			expect(other).toBeDefined();
			await second.session.setModel(other!, { persist: false });
			await second.settingsManager.flush();
			expect(second.settingsManager.getDefaultProvider()).toBe(provider);
			expect(second.settingsManager.getDefaultModel()).toBe(id);
			second.session.dispose();
			await second.runtime.dispose();

			const third = await openSession(root, project1, modelsPath);
			expect(third.session.model?.provider).toBe(provider);
			expect(third.session.model?.id).toBe(id);
			third.session.dispose();
			await third.runtime.dispose();
		}
	});

	it("persists the exact /model <provider/model> command choice", async () => {
		initTheme("ember");
		const model = {
			provider: "local-gw",
			id: "my-model",
			name: "My Model",
			api: "openai-completions" as const,
			baseUrl: "https://gateway.example.invalid/v1",
			reasoning: false,
			input: ["text" as const],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 1000,
			maxTokens: 100,
		};
		const setModel = vi.fn(async () => {});
		const context = {
			session: {
				scopedModels: [],
				modelRuntime: { getAvailableSnapshot: () => [model] },
				setModel,
			},
			findExactModelMatch: async (term: string) => (term === "local-gw/my-model" ? model : undefined),
			showStatus: vi.fn(),
			footer: { invalidate: vi.fn() },
			updateEditorBorderColor: vi.fn(),
			maybeWarnAboutAnthropicSubscriptionAuth: vi.fn(),
		};
		await (
			InteractiveMode.prototype as unknown as { runModelCommand(this: typeof context, term: string): Promise<void> }
		).runModelCommand.call(context, "local-gw/my-model");
		expect(setModel).toHaveBeenCalledWith(expect.objectContaining({ provider: "local-gw", id: "my-model" }), {
			persist: true,
		});
	});
});

describe("settings update controls", () => {
	it("defaults update checks on and persists the off switch and last notice version", async () => {
		const root = tempDir();
		const settings = SettingsManager.create(root, root);
		expect(settings.getCheckForUpdates()).toBe(true);
		settings.setCheckForUpdates(false);
		settings.setUpdateNoticeVersion("0.2.1");
		await settings.flush();

		const fresh = SettingsManager.create(root, root);
		expect(fresh.getCheckForUpdates()).toBe(false);
		expect(fresh.getUpdateNoticeVersion()).toBe("0.2.1");
	});
});

function releaseFixture(version = "0.2.1"): UpdateRelease {
	return {
		version,
		tagName: `v${version}`,
		note: "saved model restore and in-app updates",
		assets: [
			{ name: "SHA256SUMS", url: "https://example.invalid/SHA256SUMS" },
			{ name: `aurel-setup-${version}.exe`, url: `https://example.invalid/aurel-setup-${version}.exe` },
			{ name: `aurel-linux-x64.tar.gz`, url: `https://example.invalid/aurel-linux-x64.tar.gz` },
			{ name: `aurel-macos-arm64.tar.gz`, url: `https://example.invalid/aurel-macos-arm64.tar.gz` },
		],
	};
}

function fakeFetch(bodies: Record<string, Buffer | string | object>, status = 200): typeof fetch {
	return vi.fn(async (input: string | URL | Request) => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
		const body = bodies[url];
		if (body === undefined) return new Response("missing", { status: 404 });
		if (status !== 200) return new Response("failed", { status });
		if (typeof body === "object" && !Buffer.isBuffer(body)) {
			return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
		}
		return new Response(typeof body === "string" ? body : body.toString("utf8"), { status: 200 });
	}) as unknown as typeof fetch;
}

describe("update check and install decisions", () => {
	it("finds a newer release, shortens the note, and stays quiet for an up-to-date version", async () => {
		const payload = {
			tag_name: "v0.2.1",
			name: "v0.2.1",
			body: "What's Changed\n* Save the chosen model across restarts by @teck in https://github.com/Nom-nom-hub/aurel-pi/pull/12\n* Add in-app updates by @teck in https://github.com/Nom-nom-hub/aurel-pi/pull/13\n\nFull Changelog: https://github.com/Nom-nom-hub/aurel-pi/compare/v0.2.0...v0.2.1",
			assets: [{ name: "SHA256SUMS", browser_download_url: "https://example.invalid/SHA256SUMS" }],
		};
		const fetchImpl = fakeFetch({ "https://api.test/latest": payload });
		const newer = await checkForAurelUpdate("0.2.0", { fetchImpl, apiUrl: "https://api.test/latest" });
		expect(newer.status).toBe("available");
		if (newer.status === "available") {
			expect(newer.release.version).toBe("0.2.1");
			expect(newer.release.note).toContain("Save the chosen model across restarts");
			expect(newer.release.note).toContain("Add in-app updates");
			expect(newer.release.note).not.toContain("https://");
			expect(newer.release.note.length).toBeLessThanOrEqual(88);
		}
		const same = await checkForAurelUpdate("0.2.1", { fetchImpl, apiUrl: "https://api.test/latest" });
		expect(same.status).toBe("up-to-date");
	});

	it("returns quiet offline and clear error states without throwing", async () => {
		const never = vi.fn() as unknown as typeof fetch;
		const offline = await checkForAurelUpdate("0.2.0", { offline: true, fetchImpl: never });
		expect(offline).toEqual({ status: "offline", currentVersion: "0.2.0" });
		expect(never).not.toHaveBeenCalled();

		const failed = await checkForAurelUpdate("0.2.0", {
			fetchImpl: fakeFetch({ "https://api.test/latest": "bad gateway" }, 503),
			apiUrl: "https://api.test/latest",
		});
		expect(failed.status).toBe("error");
		if (failed.status === "error") expect(failed.message).toContain("HTTP 503");

		const badVersion = parseUpdateRelease({ tag_name: "release-latest" });
		expect(badVersion?.version).toBe("release-latest");
		const invalid = await checkForAurelUpdate("0.2.0", {
			fetchImpl: fakeFetch({ "https://api.test/latest": { tag_name: "release-latest", assets: [] } }),
			apiUrl: "https://api.test/latest",
		});
		expect(invalid.status).toBe("error");
	});

	it("selects the platform package and verifies it against SHA256SUMS before install", async () => {
		expect(selectUpdateAsset("0.2.1", "win32", "x64")).toEqual({
			ok: true,
			plan: {
				kind: "windows-installer",
				assetName: "aurel-setup-0.2.1.exe",
				archiveMember: "",
				binaryName: "aurel.exe",
			},
		});
		expect(selectUpdateAsset("v0.2.1", "darwin", "arm64")).toMatchObject({
			ok: true,
			plan: { kind: "unix-tarball", assetName: "aurel-macos-arm64.tar.gz" },
		});
		expect(selectUpdateAsset("0.2.1", "linux", "x64")).toMatchObject({
			ok: true,
			plan: { kind: "unix-tarball", assetName: "aurel-linux-x64.tar.gz" },
		});
		expect(selectUpdateAsset("0.2.1", "linux", "ia32").ok).toBe(false);

		const release = releaseFixture();
		const packageBytes = Buffer.from("verified package bytes");
		const checksums = `${"0".repeat(64)}  other.tar.gz\n${sha256Hex(packageBytes)}  aurel-linux-x64.tar.gz\n`;
		expect(parseChecksums(checksums).get("aurel-linux-x64.tar.gz")).toBe(sha256Hex(packageBytes));
		const tempRoot = tempDir();
		const goodFetch = fakeFetch({
			"https://example.invalid/SHA256SUMS": checksums,
			"https://example.invalid/aurel-linux-x64.tar.gz": packageBytes,
		});
		const prepared = await downloadAndVerifyUpdate(release, {
			fetchImpl: goodFetch,
			platform: "linux",
			arch: "x64",
			tempRoot,
		});
		expect(prepared.ok).toBe(true);
		if (prepared.ok) {
			expect(readFileSync(prepared.filePath)).toEqual(packageBytes);
			prepared.cleanup();
			expect(existsSync(prepared.tempDir)).toBe(false);
		}

		const mismatch = await downloadAndVerifyUpdate(release, {
			fetchImpl: fakeFetch({
				"https://example.invalid/SHA256SUMS": `${"f".repeat(64)}  aurel-linux-x64.tar.gz\n`,
				"https://example.invalid/aurel-linux-x64.tar.gz": packageBytes,
			}),
			platform: "linux",
			arch: "x64",
			tempRoot,
		});
		expect(mismatch.ok).toBe(false);
		if (!mismatch.ok) {
			expect(mismatch.message).toContain("checksum mismatch");
			expect(mismatch.message).toContain("nothing was installed");
		}

		const unsigned = releaseFixture();
		unsigned.assets = unsigned.assets.filter((asset) => asset.name !== "SHA256SUMS");
		const missing = await downloadAndVerifyUpdate(unsigned, {
			fetchImpl: goodFetch,
			platform: "linux",
			arch: "x64",
			tempRoot,
		});
		expect(missing.ok).toBe(false);
		if (!missing.ok) expect(missing.message).toContain("SHA256SUMS");

		const downloadFail = await downloadAndVerifyUpdate(release, {
			fetchImpl: fakeFetch({ "https://example.invalid/SHA256SUMS": checksums }),
			platform: "linux",
			arch: "x64",
			tempRoot,
		});
		expect(downloadFail.ok).toBe(false);
		if (!downloadFail.ok) expect(downloadFail.message).toContain("could not download aurel-linux-x64.tar.gz");
	});

	it("plans a Windows silent installer and a Unix binary replacement without running a real install", async () => {
		const root = tempDir();
		const release = releaseFixture();
		const windowsBytes = Buffer.from("windows installer");
		const windowsChecksums = `${sha256Hex(windowsBytes)}  aurel-setup-0.2.1.exe\n`;
		const preparedWindows = await downloadAndVerifyUpdate(release, {
			fetchImpl: fakeFetch({
				"https://example.invalid/SHA256SUMS": windowsChecksums,
				"https://example.invalid/aurel-setup-0.2.1.exe": windowsBytes,
			}),
			platform: "win32",
			arch: "x64",
			tempRoot: root,
		});
		expect(preparedWindows.ok).toBe(true);
		if (preparedWindows.ok) {
			const installed = await installPreparedUpdate(preparedWindows, {
				platform: "win32",
				execPath: "C:\\Users\\teck\\AppData\\Local\\Programs\\aurel\\aurel.exe",
				env: { LOCALAPPDATA: "C:\\Users\\teck\\AppData\\Local" },
				cwd: "C:\\work\\project",
				sessionArgs: ["--session", "session-123"],
			});
			expect(installed.ok).toBe(true);
			if (installed.ok) {
				expect(installed.restart.kind).toBe("windows-installer");
				if (installed.restart.kind === "windows-installer") {
					expect(installed.restart.installerPath).toBe(preparedWindows.filePath);
					expect(installed.restart.command).toBe("C:\\Users\\teck\\AppData\\Local\\Programs\\aurel\\aurel.exe");
					expect(installed.restart.args).toEqual(["--session", "session-123"]);
					expect(installed.restart.cwd).toBe("C:\\work\\project");
					const script = buildWindowsUpdateHelperScript(installed.restart);
					expect(script).toContain("Wait-Process");
					expect(script).toContain("/S");
					expect(script).toContain("Start-Process");
					expect(script).toContain("--session");
					expect(script).toContain("session-123");
				}
			}
			preparedWindows.cleanup();
		}

		const binDir = join(root, "bin");
		mkdirSync(binDir, { recursive: true });
		const target = join(binDir, "aurel");
		writeFileSync(target, "old binary");
		chmodSync(target, 0o755);
		const archiveBytes = Buffer.from("fake tarball");
		const archiveChecksum = `${sha256Hex(archiveBytes)}  aurel-linux-x64.tar.gz\n`;
		const preparedUnix = await downloadAndVerifyUpdate(release, {
			fetchImpl: fakeFetch({
				"https://example.invalid/SHA256SUMS": archiveChecksum,
				"https://example.invalid/aurel-linux-x64.tar.gz": archiveBytes,
			}),
			platform: "linux",
			arch: "x64",
			tempRoot: root,
		});
		expect(preparedUnix.ok).toBe(true);
		if (preparedUnix.ok) {
			const installed = await installPreparedUpdate(preparedUnix, {
				platform: "linux",
				arch: "x64",
				execPath: target,
				cwd: root,
				sessionArgs: ["--session", "session-456"],
				extractArchive: async (_archive, destination) => {
					mkdirSync(join(destination, "aurel"), { recursive: true });
					writeFileSync(join(destination, "aurel", "aurel"), "new binary");
				},
			});
			expect(installed.ok).toBe(true);
			if (installed.ok) {
				expect(installed.restart).toEqual({
					kind: "spawn",
					command: target,
					args: ["--session", "session-456"],
					cwd: root,
				});
			}
			expect(readFileSync(target, "utf8")).toBe("new binary");
		}
	});
});

describe("update card", () => {
	it("renders the short note in the ember card style and installs only on yes", () => {
		initTheme("ember");
		const decisions: boolean[] = [];
		const card = new AurelUpdateCard({
			state: "available",
			currentVersion: "0.2.0",
			release: { version: "0.2.1", note: "saved model restore and in-app updates" },
			onDecision: (install) => decisions.push(install),
		});
		const text = stripAnsi(card.render(120).join("\n"));
		expect(text).toContain("update");
		expect(text).toContain("v0.2.1");
		expect(text).toContain("saved model restore and in-app updates");
		expect(text).toContain("SHA256SUMS");
		expect(text).toContain("[y] install and restart");
		card.handleInput("y");
		card.handleInput("\x1b");
		card.handleInput("n");
		expect(decisions).toEqual([true, false, false]);

		const upToDate = stripAnsi(
			new AurelUpdateCard({ state: "up-to-date", currentVersion: "0.2.1" }).render(120).join("\n"),
		);
		expect(upToDate).toContain("latest version");
	});
});
