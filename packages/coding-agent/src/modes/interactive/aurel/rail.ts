/** Full-width top rail: wordmark, chips, context and state. */
import type { Component } from "@earendil-works/pi-tui";
import { visibleWidth } from "@earendil-works/pi-tui";
import { COMMON_STRINGS } from "./strings/common.ts";
import { RAIL_STRINGS } from "./strings/rail.ts";
import { cut, fillRow, ruleRow } from "./grid.ts";
import { theme } from "../theme/theme.ts";

export type AurelRailState = "idle" | "thinking" | "working" | "waiting" | "done" | "stopped" | "error";

export interface AurelRailData {
	version: string;
	project: string;
	branch: string;
	model: string;
	provider: string;
	contextPercent: number | null;
	state: AurelRailState;
}

export interface AurelTopRailOptions {
	data: () => AurelRailData;
}

/** Two rows: a filled surface row with chips, then a border rule. */
export class AurelTopRail implements Component {
	private readonly data: () => AurelRailData;

	constructor(options: AurelTopRailOptions) {
		this.data = options.data;
	}

	invalidate(): void {}

	render(width: number): readonly string[] {
		const safeWidth = Math.max(1, Math.floor(width));
		const data = this.data();
		const left = this.renderLeft(data);
		const right = this.renderRight(data, safeWidth);
		const leftWidth = visibleWidth(left);
		const rightWidth = visibleWidth(right);
		const inner = Math.max(0, safeWidth - 2);
		const available = Math.max(0, inner - leftWidth - rightWidth - 2);
		const chips = this.renderChips(data, available);
		const chipsWidth = visibleWidth(chips);
		let body: string;
		if (chips.length === 0 || leftWidth + 1 + chipsWidth + 1 + rightWidth > inner) {
			const gap = Math.max(1, inner - leftWidth - rightWidth);
			body = `${left}${" ".repeat(gap)}${right}`;
		} else {
			const rest = Math.max(1, inner - leftWidth - 1 - chipsWidth - rightWidth);
			body = `${left} ${chips}${" ".repeat(rest)}${right}`;
		}
		const row = fillRow(` ${cut(body, inner)} `, safeWidth, "surface");
		return [row, ruleRow(safeWidth, "border", "surface")];
	}

	private renderLeft(data: AurelRailData): string {
		const wordmark = theme.bold(theme.italic(theme.fg("accent", COMMON_STRINGS.wordmark)));
		const version = theme.fg("dim", `${COMMON_STRINGS.versionPrefix}${data.version}`);
		return `${wordmark} ${version}`;
	}

	private renderRight(data: AurelRailData, width: number): string {
		const percent = data.contextPercent === null ? "--" : `${Math.max(0, Math.min(100, Math.round(data.contextPercent)))}%`;
		const context = theme.fg("muted", `${RAIL_STRINGS.contextPrefix} ${percent}`);
		const glyph = RAIL_STRINGS.stateGlyphs[data.state];
		const glyphColor =
			data.state === "error"
				? "error"
				: data.state === "done"
					? "success"
					: data.state === "working" || data.state === "thinking" || data.state === "waiting"
						? "accent"
						: data.state === "stopped"
							? "dim"
							: "accent2";
		const suffix = `${context} ${theme.fg(glyphColor, glyph)}`;
		return visibleWidth(suffix) <= width ? suffix : cut(suffix, width);
	}

	private renderChips(data: AurelRailData, available: number): string {
		if (available <= 0) return "";
		const entries: Array<[string, string]> = [
			[COMMON_STRINGS.labels.project, data.project],
			[COMMON_STRINGS.labels.branch, data.branch],
			[COMMON_STRINGS.labels.model, data.model],
			[COMMON_STRINGS.labels.provider, data.provider],
		];
		const full = entries.map(([label, value]) => this.chip(label, value)).join(" ");
		if (visibleWidth(full) <= available) return full;
		const labelsOnly = entries.map(([label]) => this.chip(label)).join(" ");
		if (visibleWidth(labelsOnly) <= available) return labelsOnly;
		// Narrow terminals: keep as many label chips as fit.
		let result = "";
		for (const [label] of entries) {
			const next = result.length === 0 ? this.chip(label) : `${result} ${this.chip(label)}`;
			if (visibleWidth(next) > available) break;
			result = next;
		}
		return result;
	}

	private chip(label: string, value?: string): string {
		const text = value ? ` ${theme.fg("dim", label)} ${theme.fg("text", value)} ` : ` ${theme.fg("text", label)} `;
		return `${theme.fg("borderStrong", "▏")}${theme.bg("surface2", text)}${theme.fg("borderStrong", "▕")}`;
	}
}
