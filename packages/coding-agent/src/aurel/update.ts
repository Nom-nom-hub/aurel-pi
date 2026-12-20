/** In-app update checks and verified install planning for AUREL releases. */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join, win32 } from "node:path";
import { getPiUserAgent } from "../utils/pi-user-agent.ts";
import { comparePackageVersions } from "../utils/version-check.ts";

export const UPDATE_CHECK_INITIAL_DELAY_MS = 2500;
export const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
export const DEFAULT_UPDATE_API_URL = "https://api.github.com/repos/Nom-nom-hub/aurel-pi/releases/latest";
export const DEFAULT_UPDATE_TIMEOUT_MS = 10_000;

export interface UpdateAsset {
	name: string;
	url: string;
	size?: number;
}

export interface UpdateRelease {
	version: string;
	tagName: string;
	title?: string;
	notes?: string;
	/** One short line that says what changed. */
	note: string;
	assets: UpdateAsset[];
	htmlUrl?: string;
}

export type UpdateCheckResult =
	| { status: "available"; currentVersion: string; release: UpdateRelease }
	| { status: "up-to-date"; currentVersion: string; version?: string }
	| { status: "offline"; currentVersion: string }
	| { status: "error"; currentVersion: string; message: string };

export interface UpdateTargetPlan {
	kind: "windows-installer" | "unix-tarball";
	assetName: string;
	archiveMember: string;
	binaryName: string;
}

export type UpdateTargetResult = { ok: true; plan: UpdateTargetPlan } | { ok: false; message: string };

export interface PreparedUpdate {
	ok: true;
	release: UpdateRelease;
	plan: UpdateTargetPlan;
	assetName: string;
	filePath: string;
	tempDir: string;
	cleanup: () => void;
}

export interface UpdateFailure {
	ok: false;
	message: string;
}

export type RestartPlan =
	| { kind: "spawn"; command: string; args: string[]; cwd: string }
	| {
			kind: "windows-installer";
			installerPath: string;
			command: string;
			args: string[];
			cwd: string;
			tempDir: string;
			currentPid: number;
	  };

export type InstallUpdateResult = { ok: true; restart: RestartPlan; message?: string } | UpdateFailure;

export interface UpdateCheckOptions {
	fetchImpl?: typeof fetch;
	apiUrl?: string;
	timeoutMs?: number;
	offline?: boolean;
}

export interface DownloadUpdateOptions {
	fetchImpl?: typeof fetch;
	timeoutMs?: number;
	platform?: NodeJS.Platform;
	arch?: string;
	tempRoot?: string;
}

export interface InstallUpdateOptions {
	execPath?: string;
	platform?: NodeJS.Platform;
	arch?: string;
	cwd?: string;
	sessionArgs?: string[];
	env?: NodeJS.ProcessEnv;
	extractArchive?: (archivePath: string, destination: string) => Promise<void>;
}

function envFlag(name: string): boolean {
	const value = process.env[name];
	if (!value) return false;
	const normalized = value.trim().toLowerCase();
	return normalized !== "0" && normalized !== "false" && normalized !== "off";
}

/** True when the process is in explicit offline mode. */
export function isAurelOffline(): boolean {
	return envFlag("AUREL_OFFLINE") || envFlag("PI_OFFLINE");
}

/** True when update checks must stay off because of the environment. */
export function areUpdateChecksDisabledByEnv(): boolean {
	return (
		isAurelOffline() ||
		envFlag("AUREL_SKIP_VERSION_CHECK") ||
		envFlag("PI_SKIP_VERSION_CHECK") ||
		envFlag("AUREL_DISABLE_UPDATE_CHECK")
	);
}

export function normalizeReleaseVersion(value: string): string {
	return value.trim().replace(/^v/i, "");
}

function oneLine(value: string): string {
	return value.replace(/\s+/g, " ").trim();
}

/** Short description of the release: first one or two meaningful release-note lines. */
export function summarizeReleaseNote(body: string | undefined, title?: string): string {
	const items: string[] = [];
	for (const raw of (body ?? "").split(/\r?\n/)) {
		const trimmed = raw.trim();
		if (!trimmed) continue;
		if (/^#+\s/.test(trimmed)) continue;
		if (/^(what'?s changed|full changelog)/i.test(trimmed)) continue;
		let line = trimmed.replace(/^[*\-+]\s+/, "").replace(/^#+\s*/, "");
		line = line
			.replace(/\s+by\s+@[^\s]+\s+in\s+https?:\/\/\S+/i, "")
			.replace(/\s+\(#\d+\)\s*$/i, "")
			.trim();
		if (!line) continue;
		if (/^full changelog/i.test(line)) continue;
		items.push(oneLine(line));
		if (items.length >= 2) break;
	}
	let note = items.join(" · ");
	if (!note && title) note = oneLine(title);
	if (!note) note = "bug fixes and small improvements";
	if (note.length > 88) {
		const cut = note.slice(0, 85);
		const space = cut.lastIndexOf(" ");
		note = `${(space > 40 ? cut.slice(0, space) : cut).trimEnd()}…`;
	}
	return note;
}

function readString(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** Parse a GitHub release payload (or a compatible JSON release feed). */
export function parseUpdateRelease(payload: unknown): UpdateRelease | undefined {
	if (typeof payload !== "object" || payload === null) return undefined;
	const data = payload as Record<string, unknown>;
	const rawTag = readString(data.tag_name) ?? readString(data.tagName) ?? readString(data.version);
	if (!rawTag) return undefined;
	const version = normalizeReleaseVersion(rawTag);
	const tagName = rawTag;
	const title = readString(data.name) ?? undefined;
	const notes = readString(data.body) ?? readString(data.notes) ?? readString(data.note);
	const assetsRaw = Array.isArray(data.assets) ? data.assets : [];
	const assets: UpdateAsset[] = [];
	for (const entry of assetsRaw) {
		if (typeof entry !== "object" || entry === null) continue;
		const asset = entry as Record<string, unknown>;
		const name = readString(asset.name);
		const url = readString(asset.browser_download_url) ?? readString(asset.downloadUrl) ?? readString(asset.url);
		if (!name || !url) continue;
		assets.push({
			name,
			url,
			...(typeof asset.size === "number" ? { size: asset.size } : {}),
		});
	}
	return {
		version,
		tagName,
		...(title ? { title } : {}),
		...(notes ? { notes } : {}),
		note: summarizeReleaseNote(notes, title),
		assets,
		...(readString(data.html_url) ? { htmlUrl: readString(data.html_url) } : {}),
	};
}

function formatError(error: unknown, prefix: string): string {
	const message = error instanceof Error && error.message ? error.message : String(error);
	const code =
		typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
			? error.code
			: undefined;
	return `${prefix}: ${message}${code && !message.includes(code) ? ` (${code})` : ""}`;
}

function fetchWithTimeout(
	fetchImpl: typeof fetch,
	url: string,
	currentVersion: string,
	timeoutMs: number,
): Promise<Response> {
	return fetchImpl(url, {
		headers: {
			accept: "application/vnd.github+json, application/json",
			"User-Agent": getPiUserAgent(currentVersion),
			"X-GitHub-Api-Version": "2022-11-28",
		},
		signal: AbortSignal.timeout(timeoutMs),
	});
}

/** Check the latest release. Never throws; offline and errors are returned as quiet states. */
export async function checkForAurelUpdate(
	currentVersion: string,
	options: UpdateCheckOptions = {},
): Promise<UpdateCheckResult> {
	if (options.offline ?? isAurelOffline()) {
		return { status: "offline", currentVersion };
	}
	const fetchImpl = options.fetchImpl ?? fetch;
	const apiUrl = options.apiUrl ?? process.env.AUREL_UPDATE_API_URL ?? DEFAULT_UPDATE_API_URL;
	const timeoutMs = options.timeoutMs ?? DEFAULT_UPDATE_TIMEOUT_MS;
	try {
		const response = await fetchWithTimeout(fetchImpl, apiUrl, currentVersion, timeoutMs);
		if (!response.ok) {
			return {
				status: "error",
				currentVersion,
				message: `could not check for updates (HTTP ${response.status})`,
			};
		}
		const release = parseUpdateRelease(await response.json());
		if (!release) {
			return { status: "error", currentVersion, message: "could not read the latest AUREL release" };
		}
		const comparison = comparePackageVersions(release.version, currentVersion);
		if (comparison === undefined) {
			return {
				status: "error",
				currentVersion,
				message: `latest release version "${release.tagName}" is not valid`,
			};
		}
		if (comparison <= 0) {
			return { status: "up-to-date", currentVersion, version: release.version };
		}
		return { status: "available", currentVersion, release };
	} catch (error) {
		return {
			status: "error",
			currentVersion,
			message: formatError(error, "could not check for updates"),
		};
	}
}

/** Pick the release asset and install method for this platform. */
export function selectUpdateAsset(
	version: string,
	platform: NodeJS.Platform = process.platform,
	arch: string = process.arch,
): UpdateTargetResult {
	const normalized = normalizeReleaseVersion(version);
	if (platform === "win32") {
		if (arch !== "x64") {
			return { ok: false, message: `no AUREL update package is available for Windows ${arch}` };
		}
		return {
			ok: true,
			plan: {
				kind: "windows-installer",
				assetName: `aurel-setup-${normalized}.exe`,
				archiveMember: "",
				binaryName: "aurel.exe",
			},
		};
	}
	let label: string | undefined;
	if (platform === "darwin") {
		if (arch === "arm64") label = "macos-arm64";
		else if (arch === "x64") label = "macos-x64";
	} else if (platform === "linux") {
		if (arch === "x64") label = "linux-x64";
		else if (arch === "arm64") label = "linux-arm64";
	}
	if (!label) {
		return { ok: false, message: `no AUREL update package is available for ${platform} ${arch}` };
	}
	return {
		ok: true,
		plan: {
			kind: "unix-tarball",
			assetName: `aurel-${label}.tar.gz`,
			archiveMember: "aurel/aurel",
			binaryName: "aurel",
		},
	};
}

/** Parse the release's SHA256SUMS file into filename -> hex digest. */
export function parseChecksums(text: string): Map<string, string> {
	const sums = new Map<string, string>();
	for (const raw of text.split(/\r?\n/)) {
		const match = raw.trim().match(/^([a-fA-F0-9]{64})\s+[* ]?(.+?)\s*$/);
		if (!match) continue;
		const digest = match[1]!.toLowerCase();
		const name = match[2]!.replace(/^\.\//, "").trim();
		if (name) sums.set(name, digest);
	}
	return sums;
}

export function sha256Hex(data: Buffer): string {
	return createHash("sha256").update(data).digest("hex");
}

async function fetchBytes(
	fetchImpl: typeof fetch,
	url: string,
	currentVersion: string,
	timeoutMs: number,
): Promise<Buffer> {
	const response = await fetchWithTimeout(fetchImpl, url, currentVersion, timeoutMs);
	if (!response.ok) throw new Error(`HTTP ${response.status}`);
	return Buffer.from(await response.arrayBuffer());
}

/**
 * Download the selected package and SHA256SUMS, and verify the package. Nothing is executed here.
 * The caller must keep the returned cleanup function or hand it to the install helper.
 */
export async function downloadAndVerifyUpdate(
	release: UpdateRelease,
	options: DownloadUpdateOptions = {},
): Promise<PreparedUpdate | UpdateFailure> {
	const platform = options.platform ?? process.platform;
	const arch = options.arch ?? process.arch;
	const target = selectUpdateAsset(release.version, platform, arch);
	if (!target.ok) return { ok: false, message: target.message };
	const plan = target.plan;
	const sumsAsset = release.assets.find((asset) => asset.name === "SHA256SUMS" || asset.name === "SHA256SUMS.txt");
	if (!sumsAsset) {
		return {
			ok: false,
			message: `could not verify AUREL ${release.version}: the release has no SHA256SUMS, so nothing was installed.`,
		};
	}
	const artifact = release.assets.find((asset) => asset.name === plan.assetName);
	if (!artifact) {
		return {
			ok: false,
			message: `AUREL ${release.version} has no ${plan.assetName} for ${platform} ${arch}, so nothing was installed.`,
		};
	}
	const fetchImpl = options.fetchImpl ?? fetch;
	const timeoutMs = options.timeoutMs ?? DEFAULT_UPDATE_TIMEOUT_MS;
	let tempDir: string | undefined;
	try {
		let checksumsText: string;
		try {
			checksumsText = (await fetchBytes(fetchImpl, sumsAsset.url, release.version, timeoutMs)).toString("utf8");
		} catch (error) {
			return { ok: false, message: formatError(error, "could not download SHA256SUMS; nothing was installed") };
		}
		const expected = parseChecksums(checksumsText).get(plan.assetName);
		if (!expected) {
			return {
				ok: false,
				message: `could not verify AUREL ${release.version}: SHA256SUMS has no entry for ${plan.assetName}, so nothing was installed.`,
			};
		}
		let bytes: Buffer;
		try {
			bytes = await fetchBytes(fetchImpl, artifact.url, release.version, timeoutMs);
		} catch (error) {
			return {
				ok: false,
				message: formatError(error, `could not download ${plan.assetName}; nothing was installed`),
			};
		}
		const actual = sha256Hex(bytes);
		if (actual !== expected) {
			return {
				ok: false,
				message: `could not verify AUREL ${release.version}: checksum mismatch for ${plan.assetName}; nothing was installed.`,
			};
		}
		tempDir = mkdtempSync(join(options.tempRoot ?? tmpdir(), "aurel-update-"));
		const filePath = join(tempDir, plan.assetName);
		writeFileSync(filePath, bytes);
		const dir = tempDir;
		return {
			ok: true,
			release,
			plan,
			assetName: plan.assetName,
			filePath,
			tempDir: dir,
			cleanup: () => rmSync(dir, { recursive: true, force: true }),
		};
	} catch (error) {
		if (tempDir) rmSync(tempDir, { recursive: true, force: true });
		return { ok: false, message: formatError(error, "update download failed; nothing was installed") };
	}
}

async function extractTarGz(archivePath: string, destination: string): Promise<void> {
	await new Promise<void>((resolve, reject) => {
		const child = spawn("tar", ["-xzf", archivePath, "-C", destination], { stdio: "ignore" });
		child.on("error", reject);
		child.on("exit", (code) => {
			if (code === 0) resolve();
			else reject(new Error(`tar exited with code ${code ?? "unknown"}`));
		});
	});
}

function defaultWindowsExecutable(execPath: string, env: NodeJS.ProcessEnv): string {
	if (basename(execPath).toLowerCase() === "aurel.exe") return execPath;
	const localAppData = env.LOCALAPPDATA || win32.join(env.USERPROFILE || homedir(), "AppData", "Local");
	return win32.join(localAppData, "Programs", "aurel", "aurel.exe");
}

/** Install or stage a verified package. Does not wait for the user's UI or exit the process. */
export async function installPreparedUpdate(
	prepared: PreparedUpdate,
	options: InstallUpdateOptions = {},
): Promise<InstallUpdateResult> {
	const platform = options.platform ?? process.platform;
	const env = options.env ?? process.env;
	const execPath = options.execPath ?? process.execPath;
	const cwd = options.cwd ?? process.cwd();
	const args = [...(options.sessionArgs ?? [])];
	if (platform === "win32") {
		const command = defaultWindowsExecutable(execPath, env);
		return {
			ok: true,
			restart: {
				kind: "windows-installer",
				installerPath: prepared.filePath,
				command,
				args,
				cwd,
				tempDir: prepared.tempDir,
				currentPid: process.pid,
			},
			message: "The Windows installer runs after AUREL exits, then AUREL starts again in the same folder.",
		};
	}

	const extract = options.extractArchive ?? extractTarGz;
	const extractDir = join(prepared.tempDir, "extract");
	try {
		mkdirSync(extractDir, { recursive: true });
		await extract(prepared.filePath, extractDir);
	} catch (error) {
		prepared.cleanup();
		return { ok: false, message: formatError(error, "could not unpack the update archive; nothing was installed") };
	}
	const source = join(extractDir, ...prepared.plan.archiveMember.split("/"));
	if (!existsSync(source)) {
		prepared.cleanup();
		return {
			ok: false,
			message: `the update archive did not contain ${prepared.plan.archiveMember}; nothing was installed.`,
		};
	}
	if (basename(execPath) !== prepared.plan.binaryName) {
		prepared.cleanup();
		return {
			ok: false,
			message:
				"AUREL is not running from a packaged binary, so it cannot replace itself; use the release archive or npm.",
		};
	}
	const staged = `${execPath}.aurel-update-${process.pid}`;
	try {
		copyFileSync(source, staged);
		chmodSync(staged, 0o755);
		renameSync(staged, execPath);
	} catch (error) {
		try {
			rmSync(staged, { force: true });
		} catch {
			// Best effort cleanup.
		}
		prepared.cleanup();
		return {
			ok: false,
			message: formatError(error, `could not replace ${execPath}; nothing was installed`),
		};
	}
	prepared.cleanup();
	return { ok: true, restart: { kind: "spawn", command: execPath, args, cwd } };
}

function powershellQuote(value: string): string {
	return `'${value.replace(/'/g, "''")}'`;
}

/** PowerShell script that waits for the old process, runs the installer quietly, then starts AUREL again. */
export function buildWindowsUpdateHelperScript(plan: Extract<RestartPlan, { kind: "windows-installer" }>): string {
	const installerArgs = "/S";
	const appArgs =
		plan.args.length > 0 ? ` -ArgumentList @(${plan.args.map((arg) => powershellQuote(arg)).join(", ")})` : "";
	const lines = [
		`$ErrorActionPreference = 'SilentlyContinue'`,
		`Wait-Process -Id ${plan.currentPid} -ErrorAction SilentlyContinue`,
		`$p = Start-Process -FilePath ${powershellQuote(plan.installerPath)} -ArgumentList ${powershellQuote(installerArgs)} -Wait -PassThru`,
		`if ($p.ExitCode -eq 0 -and (Test-Path ${powershellQuote(plan.command)})) {`,
		`  Start-Process -FilePath ${powershellQuote(plan.command)}${appArgs} -WorkingDirectory ${powershellQuote(plan.cwd)}`,
		`}`,
		`Remove-Item -LiteralPath ${powershellQuote(plan.tempDir)} -Recurse -Force -ErrorAction SilentlyContinue`,
	];
	return lines.join("\r\n");
}

/** Start the restart or the post-exit Windows updater. Resolves with an exit code for the current process. */
export async function runUpdateRestart(plan: RestartPlan): Promise<number> {
	if (plan.kind === "windows-installer") {
		const script = buildWindowsUpdateHelperScript(plan);
		const encoded = Buffer.from(script, "utf16le").toString("base64");
		return new Promise((resolve) => {
			try {
				const helper = spawn(
					"powershell.exe",
					[
						"-NoProfile",
						"-NonInteractive",
						"-ExecutionPolicy",
						"Bypass",
						"-WindowStyle",
						"Hidden",
						"-EncodedCommand",
						encoded,
					],
					{ detached: true, stdio: "ignore", windowsHide: true },
				);
				let settled = false;
				const finish = (code: number) => {
					if (settled) return;
					settled = true;
					resolve(code);
				};
				helper.once("error", (error) => {
					process.stderr.write(`could not start the update helper: ${error.message}\n`);
					finish(1);
				});
				helper.once("spawn", () => {
					helper.unref();
					finish(0);
				});
			} catch (error) {
				process.stderr.write(
					`could not start the update helper: ${error instanceof Error ? error.message : String(error)}\n`,
				);
				resolve(1);
			}
		});
	}
	return new Promise((resolve) => {
		let settled = false;
		const finish = (code: number) => {
			if (settled) return;
			settled = true;
			resolve(code);
		};
		try {
			const child = spawn(plan.command, plan.args, { cwd: plan.cwd, stdio: "inherit", env: process.env });
			child.once("error", (error) => {
				process.stderr.write(`could not restart AUREL: ${error.message}\n`);
				finish(1);
			});
			child.once("exit", (code, signal) => {
				finish(code ?? (signal ? 1 : 0));
			});
		} catch (error) {
			process.stderr.write(`could not restart AUREL: ${error instanceof Error ? error.message : String(error)}\n`);
			finish(1);
		}
	});
}
