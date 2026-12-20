import { describe, expect, it } from "vitest";
import { AUREL_INSTRUCTIONS } from "../src/aurel/instructions.ts";
import { buildVerifierPrompt, parseScope } from "../src/aurel/workflow.ts";
import { APPROVAL_STRINGS } from "../src/modes/interactive/aurel/strings/approval.ts";
import { COMMON_STRINGS } from "../src/modes/interactive/aurel/strings/common.ts";
import { DIALOG_STRINGS } from "../src/modes/interactive/aurel/strings/dialogs.ts";
import { HELP_STRINGS } from "../src/modes/interactive/aurel/strings/help.ts";
import { MARKDOWN_STRINGS } from "../src/modes/interactive/aurel/strings/markdown.ts";
import { MENU_STRINGS } from "../src/modes/interactive/aurel/strings/menu.ts";
import { NOTICE_STRINGS } from "../src/modes/interactive/aurel/strings/notices.ts";
import { PROMPT_STRINGS } from "../src/modes/interactive/aurel/strings/prompt.ts";
import { RAIL_STRINGS } from "../src/modes/interactive/aurel/strings/rail.ts";
import { SETUP_STRINGS } from "../src/modes/interactive/aurel/strings/setup.ts";
import { TRANSCRIPT_STRINGS } from "../src/modes/interactive/aurel/strings/transcript.ts";
import { WELCOME_STRINGS } from "../src/modes/interactive/aurel/strings/welcome.ts";

const STRING_MODULES = {
	APPROVAL_STRINGS,
	COMMON_STRINGS,
	DIALOG_STRINGS,
	HELP_STRINGS,
	MARKDOWN_STRINGS,
	MENU_STRINGS,
	NOTICE_STRINGS,
	PROMPT_STRINGS,
	RAIL_STRINGS,
	SETUP_STRINGS,
	TRANSCRIPT_STRINGS,
	WELCOME_STRINGS,
} as const;

const OTHER_PRODUCTS: Array<{ name: string; pattern: RegExp }> = [
	{ name: "pi", pattern: /\bpi\b/i },
	{ name: "cursor", pattern: /\bcursor\b/i },
	{ name: "copilot", pattern: /\bcopilot\b/i },
	{ name: "claude code", pattern: /\bclaude code\b/i },
	{ name: "codex", pattern: /\bcodex\b/i },
	{ name: "aider", pattern: /\baider\b/i },
	{ name: "windsurf", pattern: /\bwindsurf\b/i },
	{ name: "opencode", pattern: /\bopencode\b/i },
	{ name: "cline", pattern: /\bcline\b/i },
	{ name: "chatgpt", pattern: /\bchatgpt\b/i },
];

const MARKETING_WORDS = /\b(?:simply|just|powerful)\b/i;

function collectStrings(value: unknown, path: string, out: Array<{ name: string; text: string }>): void {
	if (typeof value === "string") {
		out.push({ name: path, text: value });
		return;
	}
	if (typeof value === "function") {
		try {
			const result = (value as (...args: unknown[]) => unknown)("sample");
			if (typeof result === "string") out.push({ name: `${path}()`, text: result });
		} catch {
			// A function with no string output does not belong to the guard.
		}
		return;
	}
	if (Array.isArray(value)) {
		value.forEach((item, index) => collectStrings(item, `${path}[${index}]`, out));
		return;
	}
	if (value && typeof value === "object") {
		for (const [key, child] of Object.entries(value)) collectStrings(child, path ? `${path}.${key}` : key, out);
	}
}

function singleLineStrings(): Array<{ name: string; text: string }> {
	const out: Array<{ name: string; text: string }> = [];
	collectStrings(STRING_MODULES, "", out);
	return out;
}

describe("AUREL voice guard", () => {
	it("keeps single-line copy free of exclamations, marketing words, other products, and long lines", () => {
		const strings = singleLineStrings();
		expect(strings.length).toBeGreaterThan(30);
		for (const { name, text } of strings) {
			expect(text, `${name} has an exclamation mark`).not.toContain("!");
			expect(text, `${name} uses a marketing word`).not.toMatch(MARKETING_WORDS);
			for (const product of OTHER_PRODUCTS) {
				expect(text, `${name} names ${product.name}`).not.toMatch(product.pattern);
			}
			expect(text.length, `${name} is longer than 120 characters`).toBeLessThanOrEqual(120);
		}
	});

	it("keeps the built-in prompt calm and within one-line limits", () => {
		expect(AUREL_INSTRUCTIONS).not.toContain("!");
		expect(AUREL_INSTRUCTIONS).not.toMatch(MARKETING_WORDS);
		for (const product of OTHER_PRODUCTS) {
			expect(AUREL_INSTRUCTIONS, `prompt names ${product.name}`).not.toMatch(product.pattern);
		}
		for (const line of AUREL_INSTRUCTIONS.split("\n")) {
			expect(line.length, `prompt line is longer than 120 characters: ${line}`).toBeLessThanOrEqual(120);
		}
	});

	it("keeps the verifier prompt specific and calm", () => {
		const scope = parseScope(
			`objective: check the note\n\nin scope:\n- note.txt\n\nout of scope: nothing\n\ncriteria:\n- C1: first | check: true\n- C2: second | check: true`,
		).scope!;
		const prompt = buildVerifierPrompt({ scope, originalRequest: "check the note", status: "clean", diff: "" });
		expect(prompt).not.toContain("!");
		expect(prompt).not.toMatch(MARKETING_WORDS);
		for (const product of OTHER_PRODUCTS) {
			expect(prompt, `verifier prompt names ${product.name}`).not.toMatch(product.pattern);
		}
	});
});
