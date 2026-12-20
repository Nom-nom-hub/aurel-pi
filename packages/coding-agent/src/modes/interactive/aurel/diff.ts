/** AUREL diff card: title border, stats, tinted added/removed rows, amber hunks. */
import type { Component } from "@earendil-works/pi-tui";
import { cardBottom, cardRow, fillRow, fit, RAIL_WIDTH, titledBorder } from "./grid.ts";
import { COMMON_STRINGS } from "./strings/common.ts";
import { MARKDOWN_STRINGS } from "./strings/markdown.ts";
import { theme } from "../theme/theme.ts";
import type { ThemeBg, ThemeColor } from "../theme/theme.ts";

/** Render a unified diff into a real card aligned at rail + 2. */
export class AurelDiff implements Component {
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
		const lines = this.diff.replace(/\r\n/g, "\n").split("\n").filter((line) => !line.startsWith("---") && !line.startsWith("+++"));
		let added = 0;
		let removed = 0;
		for (const line of lines) {
			if (line.startsWith("+") && !line.startsWith("+++")) added += 1;
			else if (line.startsWith("-") && !line.startsWith("---")) removed += 1;
		}
		const title = theme.fg("muted", `diff ${COMMON_STRINGS.dot} ${this.filePath}`);
		const stats = `${theme.fg("success", `${MARKDOWN_STRINGS.diffAdded}${added}`)} ${theme.fg("error", `${MARKDOWN_STRINGS.diffRemoved}${removed}`)}`;
		const out: string[] = [titledBorder({ title, right: stats, width: innerWidth, border: "border", bg: "surface" })];
		const lineNumberWidth = 4;
		lines.forEach((line, index) => {
			const number = String(index + 1).padStart(lineNumberWidth, " ");
			const gutter = theme.fg("dim", `${number} `);
			const bodyWidth = Math.max(1, innerWidth - 2 - lineNumberWidth - 1);
			const bg: ThemeBg = line.startsWith("+") ? "toolDiffAddedBg" : line.startsWith("-") ? "toolDiffRemovedBg" : "surface";
			const fg: ThemeColor = line.startsWith("+")
				? "toolDiffAdded"
				: line.startsWith("-")
					? "toolDiffRemoved"
					: line.startsWith("@@")
						? "warning"
						: "toolDiffContext";
			const content = `${gutter}${theme.fg(fg, fit(line, bodyWidth))}`;
			const row = cardRow(content, innerWidth, "surface");
			if (bg === "surface") {
				out.push(row);
			} else {
				// Tint the whole card row while keeping the 1-cell padding.
				const padded = ` ${fit(content, innerWidth - 2)} `;
				out.push(theme.bg(bg, padded));
			}
		});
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

void fillRow;
