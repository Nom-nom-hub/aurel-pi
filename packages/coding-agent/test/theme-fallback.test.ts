import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Simulate one missing built-in and one unreadable built-in without touching disk.
vi.mock("../src/modes/interactive/theme/builtin-themes.ts", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../src/modes/interactive/theme/builtin-themes.ts")>();
	return {
		EMBEDDED_BUILTIN_THEME_JSON: {
			...actual.EMBEDDED_BUILTIN_THEME_JSON,
			ember: undefined,
			graphite: { name: "graphite" },
		},
	};
});

import {
	getAvailableThemes,
	getAvailableThemesWithPaths,
	getBuiltinThemes,
	getThemeByName,
	initTheme,
	resetBuiltinThemesForTest,
	SYSTEM_THEME_NAME,
} from "../src/modes/interactive/theme/theme.ts";
import { DEFAULT_THEME_JSON } from "../src/modes/interactive/theme/default-theme.ts";

describe("built-in theme fallback", () => {
	let tempRoot: string;

	beforeEach(() => {
		tempRoot = mkdtempSync(join(tmpdir(), "aurel-theme-fallback-"));
		vi.stubEnv("PI_CODING_AGENT_DIR", join(tempRoot, "missing-agent-dir"));
		resetBuiltinThemesForTest();
	});

	afterEach(() => {
		resetBuiltinThemesForTest();
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
		rmSync(tempRoot, { recursive: true, force: true });
	});

	it("never throws when a built-in is missing or unreadable, and falls back to the compiled-in default", () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const builtins = getBuiltinThemes();
		expect(builtins.ember).toBe(DEFAULT_THEME_JSON);
		expect(builtins.graphite).toBe(DEFAULT_THEME_JSON);
		expect(builtins.parchment).toBeDefined();
		expect(warn).toHaveBeenCalledWith(expect.stringContaining('"ember"'));
		expect(warn).toHaveBeenCalledWith(expect.stringContaining('"graphite"'));
	});

	it("lists non-empty built-in themes with no themes directory on disk", () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const names = getAvailableThemes();
		for (const name of ["ember", "graphite", "parchment", "dark", "light", SYSTEM_THEME_NAME]) {
			expect(names).toContain(name);
		}
		expect(names.length).toBeGreaterThanOrEqual(6);
		const builtins = getAvailableThemesWithPaths().filter((entry) => entry.name !== SYSTEM_THEME_NAME);
		expect(builtins.length).toBeGreaterThanOrEqual(5);
		for (const entry of builtins) {
			expect(entry.path).toBeUndefined();
		}
	});

	it("creates the default and fallback themes without touching theme files", () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		initTheme("ember");
		const ember = getThemeByName("ember");
		expect(ember?.fg("accent", "x")).toContain("38;2;240;180;95");
		const fallback = getThemeByName("graphite");
		expect(fallback).toBeDefined();
		expect(fallback?.fg("text", "x")).toContain("38;2;230;232;238");
	});
});
