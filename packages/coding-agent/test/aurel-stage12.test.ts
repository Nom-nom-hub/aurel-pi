import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { Container, visibleWidth, getCapabilities, setCapabilities } from "@earendil-works/pi-tui";
import {
	AurelApprovalCard,
	AurelHelpCard,
	AurelPromptCard,
	AurelScopeCard,
	AurelUserMessage,
	createAurelLayout,
} from "../src/modes/interactive/aurel/index.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import type { TaskScope } from "../src/aurel/workflow.ts";

process.env.COLORTERM = "truecolor";
setCapabilities({ ...getCapabilities(), trueColor: true });

const ROOT = join(import.meta.dirname, "..", "..", "..");
const BG = "#12141b";

function strip(line: string): string {
	return line
		.replace(/\x1b\[[0-9;]*m/g, "")
		.replace(/\x1b_pi:c\x07/g, "")
		.replace(/\s+$/g, "");
}

function hexToRgb(hex: string): [number, number, number] {
	const value = hex.replace("#", "");
	return [Number.parseInt(value.slice(0, 2), 16), Number.parseInt(value.slice(2, 4), 16), Number.parseInt(value.slice(4, 6), 16)];
}

function luminance(hex: string): number {
	const [r, g, b] = hexToRgb(hex).map((channel) => {
		const value = channel / 255;
		return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
	}) as [number, number, number];
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(foreground: string, background: string): number {
	const a = luminance(foreground);
	const b = luminance(background);
	return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function fgCells(line: string): Array<{ char: string; fg?: string }> {
	const cells: Array<{ char: string; fg?: string }> = [];
	let fg: string | undefined;
	let index = 0;
	while (index < line.length) {
		if (line.charCodeAt(index) === 0x1b) {
			const match = /^\x1b\[([0-9;]*)m/.exec(line.slice(index));
			if (match) {
				const params = (match[1] ?? "").split(";").map((part) => Number.parseInt(part || "0", 10));
				for (let cursor = 0; cursor < params.length; cursor++) {
					const code = params[cursor]!;
					if (code === 0 || code === 39) fg = undefined;
					else if (code === 38 && params[cursor + 1] === 2) {
						const rgb = params.slice(cursor + 2, cursor + 5);
						fg = `#${rgb.map((value) => (value ?? 0).toString(16).padStart(2, "0")).join("")}`;
						cursor += 4;
					}
				}
				index += match[0].length;
				continue;
			}
			if (line.startsWith("\x1b_pi:c\x07", index)) {
				index += "\x1b_pi:c\x07".length;
				continue;
			}
			index += 1;
			continue;
		}
		const char = line[index]!;
		cells.push({ char, fg });
		index += 1;
	}
	return cells;
}

function scope(): TaskScope {
	return {
		objective: "check the card frame and layout",
		inScope: ["src/modes/interactive/aurel"],
		outOfScope: "other files",
		criteria: [
			{ id: "C1", statement: "frame uses the strong border", command: "npm test" },
			{ id: "C2", statement: "text stays readable", command: "npm test" },
		],
	};
}

function emberColors(): Record<string, string> {
	const json = JSON.parse(
		readFileSync(join(ROOT, "packages", "coding-agent", "src", "modes", "interactive", "theme", "ember.json"), "utf8"),
	) as { vars: Record<string, string>; colors: Record<string, string> };
	const resolve = (value: string): string => {
		if (value.startsWith("#")) return value;
		return json.vars[value] ?? value;
	};
	return Object.fromEntries(Object.entries(json.colors).map(([token, value]) => [token, resolve(value)]));
}

beforeAll(() => {
	initTheme("ember");
});

describe("stage 12 card contrast and spacing", () => {
	it("keeps body text at 4.5:1 and frame lines at 3:1 against the background", () => {
		const colors = emberColors();
		const bodyTokens = [
			"text",
			"muted",
			"dim",
			"accent",
			"accent2",
			"success",
			"warning",
			"error",
			"thinkingText",
			"customMessageText",
			"customMessageLabel",
			"toolTitle",
			"toolOutput",
			"mdHeading",
			"mdLink",
			"mdLinkUrl",
			"mdCode",
			"mdCodeBlock",
			"mdQuote",
			"mdListBullet",
			"toolDiffAdded",
			"toolDiffRemoved",
			"toolDiffContext",
			"syntaxComment",
			"syntaxKeyword",
			"syntaxFunction",
			"syntaxVariable",
			"syntaxString",
			"syntaxNumber",
			"syntaxType",
			"syntaxOperator",
			"syntaxPunctuation",
			"thinkingMinimal",
			"thinkingLow",
			"thinkingMedium",
			"thinkingHigh",
			"thinkingXhigh",
			"thinkingMax",
			"bashMode",
		];
		for (const token of bodyTokens) {
			expect(contrast(colors[token]!, "#0b0c10"), token).toBeGreaterThanOrEqual(4.5);
			expect(contrast(colors[token]!, BG), `${token} on surface`).toBeGreaterThanOrEqual(4.5);
		}
		expect(contrast(colors.borderStrong!, "#0b0c10")).toBeGreaterThanOrEqual(3);
		expect(contrast(colors.borderStrong!, BG)).toBeGreaterThanOrEqual(3);
		expect(colors.border!).toBe("#262a36");
	});

	it("uses borderStrong for prompt, approval, help and scope frames", () => {
		const prompt = new AurelPromptCard({
			focused: false,
			data: () => ({
				state: "idle",
				themeName: "ember",
				sessionName: "aurel/board",
				contextPercent: 12,
				verification: "unverified",
			}),
		});
		const promptLines = prompt.render(108);
		const top = fgCells(promptLines[0]!);
		expect(top[0]?.fg).toBe("#5d667e");
		expect(top[1]?.fg).toBe("#5d667e");
		expect(fgCells(promptLines[1]!)[0]?.fg).toBe("#5d667e");
		expect(fgCells(promptLines[4]!)[0]?.fg).toBe("#5d667e");

		const approval = new AurelApprovalCard({
			action: "delete files with a shell command",
			target: "rm -rf /work/aurel-pi/dist",
		}).render(108);
		expect(fgCells(approval[0]!)[0]?.fg).toBe("#5d667e");
		expect(fgCells(approval[0]!).at(-1)?.fg).toBe("#5d667e");
		expect(fgCells(approval.at(-1)!)[0]?.fg).toBe("#5d667e");

		const help = new AurelHelpCard().render(108);
		expect(fgCells(help[0]!)[2]?.fg).toBe("#5d667e");
		expect(fgCells(help.at(-1)!)[2]?.fg).toBe("#5d667e");

		const scopeCard = new AurelScopeCard(scope()).render(108);
		expect(fgCells(scopeCard[0]!)[2]?.fg).toBe("#5d667e");
		expect(fgCells(scopeCard.at(-1)!)[2]?.fg).toBe("#5d667e");
	});

	it("gives the approval card title padding, target text colour, indented choices and bottom padding", () => {
		const card = new AurelApprovalCard({
			action: "delete files with a shell command",
			target: "rm -rf /work/aurel-pi/dist",
		});
		const lines = card.render(108).map(strip);
		const titleIndex = lines.findIndex((line) => line.includes("approval"));
		const actionIndex = lines.findIndex((line) => line.includes("delete files with a shell command"));
		const targetIndex = lines.findIndex((line) => line.includes("rm -rf /work/aurel-pi/dist"));
		expect(actionIndex).toBe(titleIndex + 2);
		expect(lines[titleIndex + 1]).toBe(`│${" ".repeat(106)}│`);
		expect(targetIndex).toBe(actionIndex + 1);
		const choiceIndexes = ["1 allow once", "2 allow in this session", "3 no"].map((label) =>
			lines.findIndex((line) => line.includes(label)),
		);
		expect(choiceIndexes[0]).toBe(targetIndex + 2);
		expect(lines[targetIndex + 1]).toBe(`│${" ".repeat(106)}│`);
		for (const line of choiceIndexes.map((index) => lines[index]!)) {
			expect(line.startsWith("│  1 allow once") || line.startsWith("│  2 allow in this session") || line.startsWith("│  3 no")).toBe(true);
		}
		expect(lines.at(-2)).toBe(`│${" ".repeat(106)}│`);
		expect(lines.at(-1)).toContain("waiting on you");
		expect(lines.at(-1)).toContain("press a number or enter");
		const raw = card.render(108);
		const actionCell = fgCells(raw[actionIndex]!).find((cell) => cell.char === "d");
		expect(actionCell?.fg).toBe("#7b849b");
		const targetCell = fgCells(raw[targetIndex]!).find((cell) => cell.char === "r");
		expect(targetCell?.fg).toBe("#e6e8ee");
	});

	it("keeps one blank row above and below the prompt input, dim placeholder and amber cursor", () => {
		const card = new AurelPromptCard({
			focused: true,
			data: () => ({
				state: "idle",
				themeName: "ember",
				sessionName: "aurel/board",
				contextPercent: 12,
				verification: "unverified",
			}),
		});
		const raw = card.render(108);
		const lines = raw.map(strip);
		expect(lines).toHaveLength(5);
		expect(lines[1]).toBe(`│${" ".repeat(106)}│`);
		expect(lines[2]).toContain("ask aurel to read, change, or explain your code");
		expect(lines[3]).toBe(`│${" ".repeat(106)}│`);
		const input = raw[2]!;
		const marker = fgCells(input).find((cell) => cell.char === "›");
		expect(marker?.fg).toBe("#f0b45f");
		const placeholder = fgCells(input).find((cell) => cell.char === "a" && input.indexOf("ask") >= 0);
		expect(placeholder?.fg).toBe("#7b849b");
	});

	it("keeps the you rail amber, the header rule at border, and the aurel label cyan", () => {
		const doc = new Container();
		doc.addChild(new AurelUserMessage("hello"));
		const layout = createAurelLayout({
			rail: { invalidate() {}, render: () => ["", ""] },
			document: doc,
			prompt: new AurelPromptCard({
				data: () => ({
					state: "idle",
					themeName: "ember",
					sessionName: "aurel/board",
					contextPercent: 12,
					verification: "unverified",
				}),
			}),
		});
		const lines = layout.root.render(120);
		const youRow = lines.find((line) => strip(line).includes("▌ you"))!;
		const cells = fgCells(youRow);
		expect(cells.find((cell) => cell.char === "▌")?.fg).toBe("#f0b45f");
		expect(cells.find((cell) => cell.char === "y")?.fg).toBe("#f0b45f");
		expect(cells.find((cell) => cell.char === "─")?.fg).toBe("#262a36");
		const promptRaw = lines.find((line) => strip(line).includes("ask aurel"))!;
		expect(fgCells(promptRaw).find((cell) => cell.char === "›")?.fg).toBe("#f0b45f");
	});
});
