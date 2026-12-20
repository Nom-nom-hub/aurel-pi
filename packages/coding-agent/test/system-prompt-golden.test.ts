import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { getPackageDir } from "../src/config.ts";
import { buildSystemPrompt } from "../src/core/system-prompt.ts";

const GOLDEN_PATH = join(fileURLToPath(new URL(".", import.meta.url)), "golden", "system-prompt.txt");

function normalizePackagePaths(prompt: string): string {
	const packageDir = getPackageDir();
	return prompt
		.split(packageDir)
		.join("<package>")
		.split(packageDir.replace(/\\/g, "/"))
		.join("<package>");
}

describe("system prompt golden", () => {
	it("matches the committed golden prompt; deliberate changes update it in the same commit", () => {
		const prompt = normalizePackagePaths(buildSystemPrompt({ cwd: "/work/demo" }));
		const golden = `${prompt}\n`;
		if (process.env.AUREL_UPDATE_GOLDEN === "1") {
			mkdirSync(dirname(GOLDEN_PATH), { recursive: true });
			writeFileSync(GOLDEN_PATH, golden, "utf8");
		}
		expect(
			existsSync(GOLDEN_PATH),
			`missing golden file ${GOLDEN_PATH}; run AUREL_UPDATE_GOLDEN=1 npx vitest run test/system-prompt-golden.test.ts and commit the golden file`,
		).toBe(true);
		const committed = readFileSync(GOLDEN_PATH, "utf8");
		expect(
			golden,
			"system prompt changed. If deliberate, run AUREL_UPDATE_GOLDEN=1 npx vitest run test/system-prompt-golden.test.ts and commit the golden file in the same commit.",
		).toBe(committed);
	});
});
