/** AUREL diff renderer: tinted added and removed lines, amber hunks. */
import type { Component } from "@earendil-works/pi-tui";
import { fillRow, fit, RAIL_WIDTH } from "./grid.ts";
import { theme } from "../theme/theme.ts";

/** Render a unified diff into fixed-width tinted rows. */
export class AurelDiff implements Component {
	private readonly diff: string;

	constructor(diff: string) {
		this.diff = diff;
	}

	invalidate(): void {}

	render(width: number): readonly string[] {
		const fullWidth = Math.max(1, Math.floor(width));
		const indent = Math.min(RAIL_WIDTH, Math.max(0, fullWidth - 1));
		const safeWidth = fullWidth - indent;
		const pad = " ".repeat(indent);
		const lineNumberWidth = 4;
		const lines = this.diff.replace(/\r\n/g, "\n").split("\n");
		return lines.map((line, index) => {
			const number = String(index + 1).padStart(lineNumberWidth, " ");
			const gutter = theme.fg("dim", `${number} `);
			if (line.startsWith("@@")) {
				return `${pad}${fillRow(`${gutter}${theme.fg("warning", line)}`, safeWidth, "surface")}`;
			}
			if (line.startsWith("+")) {
				return `${pad}${fillRow(theme.bg("toolDiffAddedBg", `${gutter}${theme.fg("toolDiffAdded", fit(line, safeWidth - lineNumberWidth - 1))}`), safeWidth, "surface")}`;
			}
			if (line.startsWith("-")) {
				return `${pad}${fillRow(theme.bg("toolDiffRemovedBg", `${gutter}${theme.fg("toolDiffRemoved", fit(line, safeWidth - lineNumberWidth - 1))}`), safeWidth, "surface")}`;
			}
			return `${pad}${fillRow(`${gutter}${theme.fg("toolDiffContext", line)}`, safeWidth, "surface")}`;
		});
	}
}

/** Render a simple added/removed pair list as a unified diff block. */
export function formatAurelDiff(before: string[], after: string[]): string {
	const removed = before.map((line) => `-${line}`);
	const added = after.map((line) => `+${line}`);
	return ["@@ -1 +1 @@", ...removed, ...added].join("\n");
}
