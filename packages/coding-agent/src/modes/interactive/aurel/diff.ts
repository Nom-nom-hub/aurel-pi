/** AUREL diff card: title border, stats, tinted added/removed rows, amber hunks. */
import type { Component } from "@earendil-works/pi-tui";
import { cardBottom, cardRow, cut, fit, RAIL_WIDTH, titledBorder } from "./grid.ts";
import { COMMON_STRINGS } from "./strings/common.ts";
import { MARKDOWN_STRINGS } from "./strings/markdown.ts";
import { theme } from "../theme/theme.ts";
import type { ThemeBg, ThemeColor } from "../theme/theme.ts";

/** Render a unified diff into a real card aligned at rail + 2. */
export class AurelDiff implements Component {
	readonly aurelWideCard = true;
	private readonly diff: string;
	private readonly filePath: string;

	constructor(diff: string, filePath = "src/main.rs") {
		this.diff = diff;
		this.filePath = filePath;
	}

	invalidate(): void {}

	render(width: number): readonly string[] {
		const fullWidth = Math.max(4, Math.floor(width));
		const innerWidth = Math.max(4, fullWidth - RAIL_WIDTH);
		const prefix = theme.fg("accent2", `${COMMON_STRINGS.railGlyph} `);
		const lines = this.diff
			.replace(/\r\n/g, "\n")
			.split("\n")
			.filter((line) => !line.startsWith("---") && !line.startsWith("+++"));
		let added = 0;
		let removed = 0;
		for (const line of lines) {
			if (line.startsWith("+") && !line.startsWith("+++")) added += 1;
			else if (line.startsWith("-") && !line.startsWith("---")) removed += 1;
		}
		const title = theme.fg("muted", `diff ${COMMON_STRINGS.dot} ${this.filePath}`);
		const stats = `${theme.fg("success", `${MARKDOWN_STRINGS.diffAdded}${added}`)} ${theme.fg("error", `${MARKDOWN_STRINGS.diffRemoved}${removed}`)}`;
		const out: string[] = [titledBorder({ title, right: stats, width: innerWidth, border: "border", bg: "surface" })];
		let lineNumber = 0;
		for (const line of lines) {
			if (line.startsWith("@@")) {
				out.push(cardRow(theme.fg("warning", cut(line, Math.max(1, innerWidth - 4))), innerWidth, "surface", 2));
				continue;
			}
			lineNumber += 1;
			const isAdded = line.startsWith("+");
			const isRemoved = line.startsWith("-");
			const bg: ThemeBg = isAdded ? "toolDiffAddedBg" : isRemoved ? "toolDiffRemovedBg" : "surface";
			const fg: ThemeColor = isAdded ? "toolDiffAdded" : isRemoved ? "toolDiffRemoved" : "toolDiffContext";
			const sign = isAdded ? "+" : isRemoved ? "-" : " ";
			const content = isAdded || isRemoved ? line.slice(1) : line;
			const numberField = String(lineNumber).slice(-3).padStart(3, " ");
			// Same body indent as the result card: 3-cell number, two spaces, then sign + line.
			const bodyWidth = Math.max(0, innerWidth - 10);
			const rowText = `${theme.fg("dim", numberField)}  ${theme.fg(fg, sign)}${theme.fg(fg, cut(content, bodyWidth))}`;
			if (bg === "surface") {
				out.push(cardRow(rowText, innerWidth, "surface", 2));
			} else {
				out.push(theme.bg(bg, `  ${fit(rowText, innerWidth - 4)}  `));
			}
		}
		out.push(cardBottom(innerWidth, "border", "surface"));
		return out.map((line) => `${prefix}${line}`);
	}
}

/** Render a simple added/removed pair list as a unified diff block. */
export function formatAurelDiff(before: string[], after: string[]): string {
	const removed = before.map((line) => `-${line}`);
	const added = after.map((line) => `+${line}`);
	return ["@@ -1 +1 @@", ...removed, ...added].join("\n");
}
