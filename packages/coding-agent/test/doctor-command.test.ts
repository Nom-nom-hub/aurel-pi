import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { AUREL_ENTRY_TYPES } from "../src/aurel/workflow.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import {
	collectDoctorReport,
	formatDoctorReport,
	formatDoctorTime,
	type DoctorReport,
	runDoctorCommand,
} from "../src/cli/doctor-command.ts";

const sampleReport: DoctorReport = {
	configDir: "/home/demo/.aurel",
	nodeVersion: "v22.19.0",
	providers: ["anthropic", "openai"],
	projectTrusted: true,
	lastVerdict: { verdict: "VERIFIED", timestamp: "2026-12-20T21:14:05.000Z" },
};

describe("aurel doctor", () => {
	it("prints plain lines with config dir, Node version, provider names, trust, and the last verdict time", () => {
		const output = formatDoctorReport(sampleReport, { homeDir: "/home/demo" });
		expect(output).toBe(
			[
				"config dir: ~/.aurel",
				"node: v22.19.0",
				"providers: anthropic, openai",
				"project trust: trusted",
				"last verdict: VERIFIED at 2026-12-20 21:14:05 UTC",
			].join("\n"),
		);
	});

	it("prints none and not trusted when values are absent", () => {
		const output = formatDoctorReport(
			{ configDir: "/tmp/agent", nodeVersion: "v22.0.0", providers: [], projectTrusted: false },
			{ homeDir: "/home/demo" },
		);
		expect(output).toContain("config dir: /tmp/agent");
		expect(output).toContain("providers: none");
		expect(output).toContain("project trust: not trusted");
		expect(output).toContain("last verdict: none");
	});

	it("collects injected values and sorts provider names", async () => {
		const report = await collectDoctorReport({
			cwd: "/work/demo",
			agentDir: "/home/demo/.aurel",
			deps: {
				configDir: "/home/demo/.aurel",
				nodeVersion: "v22.19.0",
				providers: () => ["openai", "anthropic"],
				projectTrusted: () => false,
				lastVerdict: () => ({ verdict: "PARTIAL", timestamp: "2026-12-20T21:20:41.000Z" }),
			},
		});
		expect(report.providers).toEqual(["anthropic", "openai"]);
		expect(report.projectTrusted).toBe(false);
		expect(report.lastVerdict).toEqual({ verdict: "PARTIAL", timestamp: "2026-12-20T21:20:41.000Z" });
	});

	it("reads the last verdict and its time from project sessions", async () => {
		const root = mkdtempSync(join(tmpdir(), "aurel-doctor-"));
		const project = join(root, "project");
		const agentDir = join(root, "agent");
		mkdirSync(project, { recursive: true });
		const previous = process.env.AUREL_CODING_AGENT_DIR;
		process.env.AUREL_CODING_AGENT_DIR = agentDir;
		try {
			const manager = SessionManager.create(project);
			manager.appendMessage({ role: "user", content: "hello", timestamp: Date.now() } as any);
			manager.appendCustomEntry(AUREL_ENTRY_TYPES.verdict, {
				verdict: "PARTIAL",
				criteria: [],
				gaps: [],
				timestamp: "2026-12-20T21:20:41.000Z",
			});
			const report = await collectDoctorReport({
				cwd: project,
				agentDir,
				deps: { providers: () => [], projectTrusted: () => true },
			});
			expect(report.lastVerdict).toEqual({ verdict: "PARTIAL", timestamp: "2026-12-20T21:20:41.000Z" });
			expect(formatDoctorReport(report, { homeDir: root })).toContain("last verdict: PARTIAL at 2026-12-20 21:20:41 UTC");
		} finally {
			if (previous === undefined) delete process.env.AUREL_CODING_AGENT_DIR;
			else process.env.AUREL_CODING_AGENT_DIR = previous;
			rmSync(root, { recursive: true, force: true });
		}
	});

	it("formats UTC times and leaves invalid times out", () => {
		expect(formatDoctorTime("2026-12-20T21:14:05.000Z")).toBe("2026-12-20 21:14:05 UTC");
		expect(formatDoctorTime("not-a-date")).toBeUndefined();
		expect(formatDoctorTime(undefined)).toBeUndefined();
	});

	it("prints help and rejects extra arguments", async () => {
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			expect(await runDoctorCommand(["doctor", "--help"])).toBe(0);
			expect(log.mock.calls[0]?.[0]).toContain("Usage: aurel doctor");
			expect(await runDoctorCommand(["doctor", "extra"])).toBe(1);
			expect(error.mock.calls[0]?.[0]).toContain('Unexpected argument extra for "doctor".');
		} finally {
			log.mockRestore();
			error.mockRestore();
		}
	});
});
