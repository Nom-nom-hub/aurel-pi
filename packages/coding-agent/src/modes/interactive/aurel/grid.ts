/** Cell-grid helpers shared by the AUREL components. */
import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { type ThemeBg, type ThemeColor, theme } from "../theme/theme.ts";

/** One-cell rail glyph followed by one space; every turn row aligns after these 2 cells. */
export const RAIL_GLYPH = "▌";
export const RAIL_PREFIX = "▌ ";
export const RAIL_WIDTH = 2;

/** Pad or cut text to exactly `width` cells. */
export function fit(text: string, width: number, fill = " "): string {
	const safeWidth = Math.max(0, Math.floor(width));
	const cut = truncateToWidth(text, safeWidth, "…");
	return cut + fill.repeat(Math.max(0, safeWidth - visibleWidth(cut)));
}

/** Cut text to at most `width` cells. */
export function cut(text: string, width: number): string {
	return truncateToWidth(text, Math.max(0, Math.floor(width)), "…");
}

/** Fill a whole row with `token` background after fitting the text. */
export function fillRow(text: string, width: number, token: ThemeBg = "surface"): string {
	return theme.bg(token, fit(text, width));
}

/** A full-width horizontal rule. */
export function ruleRow(width: number, color: ThemeColor = "border", bg?: ThemeBg): string {
	const line = theme.fg(color, "─".repeat(Math.max(0, Math.floor(width))));
	return bg ? theme.bg(bg, line) : line;
}

/** A rail prefix in the given token colour. */
export function railPrefix(color: ThemeColor = "aurel" as ThemeColor): string {
	return theme.fg(color, `${RAIL_GLYPH} `);
}

export interface TitledBorderOptions {
	title: string;
	right?: string;
	width: number;
	border?: ThemeColor;
	bg?: ThemeBg;
}

/** A top (or bottom) border row with a title on the left and a hint on the right. */
export function titledBorder(options: TitledBorderOptions): string {
	const { title, right, width, border = "border", bg = "surface" } = options;
	const safeWidth = Math.max(0, Math.floor(width));
	if (safeWidth === 0) return "";
	const color = (text: string) => theme.fg(border, text);
	const left = `${color("─ ")}${title}${color(" ")}`;
	const rightPart = right ? ` ${right} ${color("─")}` : color("─");
	if (visibleWidth(left) + visibleWidth(rightPart) > safeWidth) {
		return fillRow(cut(`${left}${rightPart}`, safeWidth), safeWidth, bg);
	}
	const middle = safeWidth - visibleWidth(left) - visibleWidth(rightPart);
	return fillRow(`${left}${color("─".repeat(middle))}${rightPart}`, safeWidth, bg);
}

/** A horizontal row of bordered box-drawing cells. */
export function horizontalRule(width: number, bg?: ThemeBg): string {
	return bg ? fillRow(ruleRow(width), width, bg) : ruleRow(width);
}

/** One filled card row with horizontal padding. */
export function cardRow(text: string, width: number, bg: ThemeBg = "surface", pad = 1): string {
	const inner = Math.max(0, Math.floor(width) - pad * 2);
	const content = fit(text, inner);
	return theme.bg(bg, `${" ".repeat(pad)}${content}${" ".repeat(pad)}`);
}

/** Bottom border row of a filled card. */
export function cardBottom(width: number, border: ThemeColor = "border", bg: ThemeBg = "surface"): string {
	return fillRow(ruleRow(width, border), width, bg);
}

/** Wrap styled text to lines no wider than `width`. */
export function wrapText(text: string, width: number): string[] {
	const safeWidth = Math.max(1, Math.floor(width));
	if (text.length === 0) return [""];
	return wrapTextWithAnsi(text, safeWidth);
}

/** Join a left label and a right hint on one row. */
export function splitRow(left: string, right: string, width: number, gap = 2): string {
	const safeWidth = Math.max(0, Math.floor(width));
	const rightCut = cut(right, safeWidth);
	const rightWidth = visibleWidth(rightCut);
	const leftWidth = Math.max(0, safeWidth - rightWidth - gap);
	const leftCut = cut(left, leftWidth);
	const space = Math.max(gap, safeWidth - visibleWidth(leftCut) - rightWidth);
	return fit(`${leftCut}${" ".repeat(space)}${rightCut}`, safeWidth);
}
