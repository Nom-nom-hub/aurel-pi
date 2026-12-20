/** Designed help card with three sections: workflow, session, and keys. */
import { type Component, visibleWidth } from "@earendil-works/pi-tui";
import { cardBottom, cardRow, fit, RAIL_WIDTH, titledBorder } from "./grid.ts";
import { HELP_STRINGS } from "./strings/help.ts";
import { theme } from "../theme/theme.ts";

interface HelpItem {
	key: string;
	text: string;
}

function railPrefix(): string {
	return theme.fg("accent2", "▌ ");
}

function pairRow(items: readonly HelpItem[], width: number): string {
	const gap = 2;
	const cell = Math.max(12, Math.floor((width - gap) / 2));
	const keyWidth = Math.max(...items.map((item) => visibleWidth(item.key)), 1);
	const cellText = (item: HelpItem | undefined): string => {
		if (!item) return " ".repeat(cell);
		const key = fit(theme.fg("accent", item.key), keyWidth);
		const text = fit(theme.fg("muted", item.text), Math.max(1, cell - keyWidth - 1));
		return `${key} ${text}`;
	};
	return `${cellText(items[0])}${" ".repeat(gap)}${cellText(items[1])}`;
}

function pairRows(items: readonly HelpItem[]): HelpItem[][] {
	const rows: HelpItem[][] = [];
	for (let index = 0; index < items.length; index += 2) rows.push(items.slice(index, index + 2));
	return rows;
}

export class AurelHelpCard implements Component {
	invalidate(): void {}

	render(width: number): readonly string[] {
		const fullWidth = Math.max(8, Math.floor(width));
		const safeWidth = Math.max(6, fullWidth - RAIL_WIDTH);
		const inner = Math.max(1, safeWidth - 4);
		const out: string[] = [];
		out.push(
			titledBorder({
				title: theme.fg("accent", theme.bold(HELP_STRINGS.title)),
				right: theme.fg("dim", HELP_STRINGS.esc),
				width: safeWidth,
				border: "borderStrong",
				bg: "surface",
			}),
		);
		const row = (text: string) => out.push(cardRow(text, safeWidth, "surface"));
		const section = (title: string, items: readonly HelpItem[]) => {
			row(theme.bold(theme.fg("accent2", title)));
			for (const pair of pairRows(items)) row(pairRow(pair, inner));
		};
		section(HELP_STRINGS.sections.workflow, HELP_STRINGS.workflow);
		row("");
		section(HELP_STRINGS.sections.session, HELP_STRINGS.session);
		row("");
		section(HELP_STRINGS.sections.keys, HELP_STRINGS.keys);
		out.push(cardBottom(safeWidth, "borderStrong", "surface"));
		const prefix = railPrefix();
		return out.map((line) => `${prefix}${line}`);
	}
}
