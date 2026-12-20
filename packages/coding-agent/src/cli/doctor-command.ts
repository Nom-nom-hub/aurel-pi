import { homedir } from "node:os";
import { sep } from "node:path";
import chalk from "chalk";
import { APP_NAME, getAgentDir } from "../config.ts";
import { AUREL_ENTRY_TYPES, type OverallVerdict, type VerificationVerdict } from "../aurel/workflow.ts";
import { ModelRuntime } from "../core/model-runtime.ts";
import { SessionManager } from "../core/session-manager.ts";
import { SettingsManager } from "../core/settings-manager.ts";
import { hasTrustRequiringProjectResources, ProjectTrustStore } from "../core/trust-manager.ts";

export interface DoctorVerdict {
	verdict: OverallVerdict;
	timestamp?: string;
}

export interface DoctorReport {
	configDir: string;
	nodeVersion: string;
	providers: string[];
	projectTrusted: boolean;
	lastVerdict?: DoctorVerdict;
}

export interface DoctorDependencies {
	configDir?: string;
	nodeVersion?: string;
	providers?: () => Promise<string[]> | string[];
	projectTrusted?: () => Promise<boolean> | boolean;
	lastVerdict?: () => Promise<DoctorVerdict | undefined> | DoctorVerdict | undefined;
}

async function collectVisibleProviders(): Promise<string[]> {
	try {
		const runtime = await ModelRuntime.create({ allowModelNetwork: false });
		try {
			return runtime
				.getProviders()
				.map((provider) => provider.id)
				.filter((id) => runtime.getProviderAuthStatus(id).configured)
				.sort();
		} finally {
			await runtime.dispose();
		}
	} catch {
		return [];
	}
}

function collectProjectTrusted(cwd: string, agentDir: string): boolean {
	const decision = new ProjectTrustStore(agentDir).get(cwd);
	if (decision !== null) return decision;
	if (!hasTrustRequiringProjectResources(cwd)) return true;
	const settings = SettingsManager.create(cwd, agentDir, { projectTrusted: false });
	return settings.getDefaultProjectTrust() === "always";
}

async function collectLastVerdict(cwd: string): Promise<DoctorVerdict | undefined> {
	let sessions: Awaited<ReturnType<typeof SessionManager.list>>;
	try {
		sessions = await SessionManager.list(cwd);
	} catch {
		return undefined;
	}
	for (const session of sessions) {
		try {
			const entries = SessionManager.open(session.path).getEntries();
			for (let index = entries.length - 1; index >= 0; index--) {
				const entry = entries[index];
				if (entry?.type !== "custom" || entry.customType !== AUREL_ENTRY_TYPES.verdict) continue;
				const data = entry.data as Partial<VerificationVerdict> | undefined;
				if (!data || typeof data.verdict !== "string") continue;
				return {
					verdict: data.verdict,
					timestamp: typeof data.timestamp === "string" ? data.timestamp : entry.timestamp,
				};
			}
		} catch {
			continue;
		}
	}
	return undefined;
}

export async function collectDoctorReport(
	options: { cwd?: string; agentDir?: string; deps?: DoctorDependencies } = {},
): Promise<DoctorReport> {
	const cwd = options.cwd ?? process.cwd();
	const agentDir = options.agentDir ?? getAgentDir();
	const deps = options.deps ?? {};
	const [providers, projectTrusted, lastVerdict] = await Promise.all([
		deps.providers ? deps.providers() : collectVisibleProviders(),
		deps.projectTrusted !== undefined ? deps.projectTrusted() : collectProjectTrusted(cwd, agentDir),
		deps.lastVerdict !== undefined ? deps.lastVerdict() : collectLastVerdict(cwd),
	]);
	return {
		configDir: deps.configDir ?? agentDir,
		nodeVersion: deps.nodeVersion ?? process.version,
		providers: [...providers].sort(),
		projectTrusted,
		...(lastVerdict ? { lastVerdict } : {}),
	};
}

/** Format an ISO timestamp as a plain UTC date and time. */
export function formatDoctorTime(timestamp?: string): string | undefined {
	if (!timestamp) return undefined;
	const date = new Date(timestamp);
	if (Number.isNaN(date.getTime())) return undefined;
	const pad = (value: number) => String(value).padStart(2, "0");
	return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())} UTC`;
}

function displayConfigDir(configDir: string, homeDir: string): string {
	if (configDir === homeDir) return "~";
	if (configDir.startsWith(`${homeDir}${sep}`)) return `~${configDir.slice(homeDir.length)}`;
	return configDir;
}

export function formatDoctorReport(report: DoctorReport, options: { homeDir?: string } = {}): string {
	const homeDir = options.homeDir ?? homedir();
	const time = formatDoctorTime(report.lastVerdict?.timestamp);
	const lastVerdict = report.lastVerdict
		? `${report.lastVerdict.verdict}${time ? ` at ${time}` : ""}`
		: "none";
	return [
		`config dir: ${displayConfigDir(report.configDir, homeDir)}`,
		`node: ${report.nodeVersion}`,
		`providers: ${report.providers.length > 0 ? report.providers.join(", ") : "none"}`,
		`project trust: ${report.projectTrusted ? "trusted" : "not trusted"}`,
		`last verdict: ${lastVerdict}`,
	].join("\n");
}

export async function runDoctorCommand(args: string[], options: { cwd?: string } = {}): Promise<number> {
	if (args[0] !== "doctor") return 0;
	if (args[1] === "--help" || args[1] === "-h") {
		console.log(`Usage: ${APP_NAME} doctor

Prints config dir, Node version, visible model providers, project trust state,
and the last verification verdict. Provider keys are never printed.`);
		return 0;
	}
	if (args.length > 1) {
		console.error(chalk.red(`Unexpected argument ${args[1]} for "doctor".`));
		console.error(chalk.dim(`Usage: ${APP_NAME} doctor`));
		return 1;
	}
	const report = await collectDoctorReport({ cwd: options.cwd, agentDir: getAgentDir() });
	console.log(formatDoctorReport(report));
	return 0;
}
