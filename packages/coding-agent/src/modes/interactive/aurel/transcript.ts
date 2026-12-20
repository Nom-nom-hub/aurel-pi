/** AUREL transcript blocks: turns, tools, result cards, notices and welcome. */
import type { Component } from "@earendil-works/pi-tui";
import { visibleWidth } from "@earendil-works/pi-tui";
import { splitReasoningFromText } from "../../../aurel/reasoning.ts";
import { AurelMarkdown } from "./markdown.ts";
import { cardBottom, cardRow, cut, fillRow, fit, RAIL_WIDTH, ruleRow, splitRow, titledBorder, wrapText } from "./grid.ts";
import { COMMON_STRINGS } from "./strings/common.ts";
import { TRANSCRIPT_STRINGS } from "./strings/transcript.ts";
import { WELCOME_STRINGS } from "./strings/welcome.ts";
import { theme } from "../theme/theme.ts";
import type { ThemeColor } from "../theme/theme.ts";

export type TurnKind = "you" | "aurel" | "thinking";
export type ToolStatus = "working" | "done" | "error" | "stopped";

function railToken(kind: TurnKind): "accent" | "accent2" | "dim" {
	return kind === "you" ? "accent" : kind === "aurel" ? "accent2" : "dim";
}

/** Rail is one cell glyph plus one space; content aligns at column rail + 2. */
function railPrefix(kind: TurnKind): string {
	return theme.fg(railToken(kind), `${COMMON_STRINGS.railGlyph} `);
}

function labelRule(kind: TurnKind, label: string, contentWidth: number): string {
	const prefix = railPrefix(kind);
	const styled = theme.bold(theme.fg(railToken(kind), label));
	// Two cells after the label, and keep one cell clear of the transcript edge.
	const ruleLength = Math.max(0, contentWidth - visibleWidth(label) - 3);
	const rule = ruleLength > 0 ? `  ${theme.fg("border", "─".repeat(ruleLength))}` : "";
	return `${prefix}${styled}${rule}`;
}

/** A turn block with a 2-cell rail and a label rule to the transcript right edge. */
export class AurelTurnBlock implements Component {
	private readonly kind: TurnKind;
	private readonly content: string | Component;
	private readonly labelOverride?: string;

	constructor(kind: TurnKind, content: string | Component, labelOverride?: string) {
		this.kind = kind;
		this.content = content;
		this.labelOverride = labelOverride;
	}

	invalidate(): void {
		if (typeof this.content !== "string") this.content.invalidate?.();
	}

	render(width: number): readonly string[] {
		const safeWidth = Math.max(1, Math.floor(width));
		const contentWidth = Math.max(1, safeWidth - RAIL_WIDTH);
		const prefix = railPrefix(this.kind);
		const token = railToken(this.kind);
		const label = this.labelOverride ?? COMMON_STRINGS.labels[this.kind];
		const out = [labelRule(this.kind, label, contentWidth), prefix.trimEnd()];
		const lines =
			typeof this.content === "string"
				? wrapText(theme.fg("text", this.content), contentWidth)
				: this.content.render(contentWidth);
		void token;
		for (const line of lines) {
			out.push(`${prefix}${fitLine(line, contentWidth)}`.trimEnd());
		}
		return out;
	}
}

function fitLine(text: string, width: number): string {
	if (visibleWidth(text) <= width) return text;
	const out: string[] = [];
	let used = 0;
	for (const char of Array.from(text.replace(/\x1b\[[0-9;]*m/g, ""))) {
		if (used >= width) break;
		out.push(char);
		used += Math.max(1, visibleWidth(char));
	}
	return out.join("");
}

/** User turn: rail in amber, label `you`. */
export class AurelUserMessage implements Component {
	private text: string;

	constructor(text: string) {
		this.text = text;
	}

	setText(text: string): void {
		this.text = text;
	}

	invalidate(): void {}

	render(width: number): readonly string[] {
		const safeWidth = Math.max(1, Math.floor(width));
		const contentWidth = Math.max(1, safeWidth - RAIL_WIDTH);
		const prefix = railPrefix("you");
		const out = [labelRule("you", COMMON_STRINGS.labels.you, contentWidth), prefix.trimEnd()];
		const lines = wrapText(theme.fg("text", this.text), contentWidth);
		for (const line of lines) out.push(`${prefix}${line}`);
		out.push(prefix.trimEnd());
		return out;
	}
}

export interface AurelAssistantContentBlock {
	kind: "text" | "thinking";
	text: string;
}

/** Assistant reply: thinking rail in dim, reply rail in cyan, errors as red cards. */
export class AurelAssistantMessage implements Component {
	private blocks: AurelAssistantContentBlock[] = [];
	private errorMessage?: string;
	private streaming = false;

	constructor(blocks: AurelAssistantContentBlock[] = []) {
		this.blocks = blocks;
	}

	setBlocks(blocks: AurelAssistantContentBlock[], streaming = false): void {
		this.blocks = blocks;
		this.streaming = streaming;
	}

	setError(message: string | undefined): void {
		this.errorMessage = message;
	}

	invalidate(): void {}

	render(width: number): readonly string[] {
		const safeWidth = Math.max(1, Math.floor(width));
		const contentWidth = Math.max(1, safeWidth - RAIL_WIDTH);
		const blocks: AurelAssistantContentBlock[] = [];
		for (const block of this.blocks) {
			if (block.kind !== "text") {
				blocks.push(block);
				continue;
			}
			const split = splitReasoningFromText(block.text, { streaming: this.streaming });
			if (split.thinking.trim()) blocks.push({ kind: "thinking", text: split.thinking });
			if (split.text.trim()) blocks.push({ kind: "text", text: split.text });
		}
		const out: string[] = [];
		for (const block of blocks) {
			if (block.text.trim().length === 0) continue;
			if (out.length > 0) out.push(railPrefix(block.kind === "thinking" ? "thinking" : "aurel").trimEnd());
			if (block.kind === "thinking") {
				const prefix = railPrefix("thinking");
				out.push(labelRule("thinking", COMMON_STRINGS.labels.thinking, contentWidth), prefix.trimEnd());
				const text = wrapText(theme.italic(theme.fg("thinkingText", block.text.trim())), contentWidth);
				for (const line of text) out.push(`${prefix}${line}`);
			} else {
				const markdown = new AurelMarkdown(block.text.trim());
				const body = markdown.render(contentWidth);
				const prefix = railPrefix("aurel");
				out.push(labelRule("aurel", COMMON_STRINGS.labels.aurel, contentWidth), prefix.trimEnd());
				for (const line of body) out.push(`${prefix}${line}`);
			}
		}
		if (this.errorMessage) {
			const error = new AurelErrorCard(this.errorMessage);
			out.push(...error.render(safeWidth));
		}
		void this.streaming;
		return out;
	}
}

export interface AurelToolLineOptions {
	toolName: string;
	arg: string;
	status: ToolStatus;
}

/** One compact tool call row: glyph + tool name in accent2, path in text, status at the right edge. */
export class AurelToolLine implements Component {
	private readonly options: AurelToolLineOptions;

	constructor(options: AurelToolLineOptions) {
		this.options = options;
	}

	invalidate(): void {}

	render(width: number): readonly string[] {
		const safeWidth = Math.max(1, Math.floor(width));
		const contentWidth = Math.max(1, safeWidth - RAIL_WIDTH);
		const { toolName, arg, status } = this.options;
		const glyph = status === "done" ? "✓" : status === "error" ? "×" : status === "stopped" ? "■" : "◇";
		const glyphColor = status === "error" ? "error" : status === "stopped" ? "dim" : "accent2";
		const left = `${theme.fg(glyphColor, glyph)} ${theme.fg("accent2", toolName)}${arg ? `  ${theme.fg("text", arg)}` : ""}`;
		const statusWord = theme.fg("dim", TRANSCRIPT_STRINGS.status[status]);
		const row = splitRow(left, statusWord, contentWidth, 2);
		return [`${railPrefix("aurel")}${row}`.trimEnd()];
	}
}

export interface AurelResultCardOptions {
	title: string;
	lines: string[];
	lineCount?: number;
	expanded?: boolean;
	error?: boolean;
	rightHint?: string;
}

function renderCodeLine(line: string, width: number): string {
	const match = /^\s*(\d+)(?: {1,2})(.*)$/.exec(line);
	const number = (match?.[1] ?? "").slice(-3).padStart(3, " ");
	const content = match ? (match[2] ?? "") : line;
	return `${theme.fg("dim", number)}  ${theme.fg("toolOutput", cut(content, Math.max(0, width - 5)))}`;
}

/** Filled surface card with a title row on its top border, aligned at rail + 2. */
export class AurelResultCard implements Component {
	readonly aurelWideCard = true;
	protected readonly options: AurelResultCardOptions;
	private expanded: boolean;

	constructor(options: AurelResultCardOptions) {
		this.options = options;
		this.expanded = options.expanded ?? false;
	}

	isExpanded(): boolean {
		return this.expanded;
	}

	setExpanded(expanded: boolean): void {
		if (this.expanded === expanded) return;
		this.expanded = expanded;
		this.invalidate();
	}

	toggleExpanded(): void {
		this.setExpanded(!this.expanded);
	}

	invalidate(): void {}

	protected railColor(): ThemeColor {
		return this.options.error ? "error" : "accent2";
	}

	render(width: number): readonly string[] {
		const fullWidth = Math.max(4, Math.floor(width));
		const safeWidth = Math.max(4, fullWidth - RAIL_WIDTH);
		const prefix = theme.fg(this.railColor(), `${COMMON_STRINGS.railGlyph} `);
		const { title, lines, error = false } = this.options;
		const expanded = this.expanded;
		const border = error ? "error" : "border";
		const lineCount = this.options.lineCount ?? lines.length;
		const right =
			this.options.rightHint ??
			(expanded
				? TRANSCRIPT_STRINGS.expandedHint
				: `${TRANSCRIPT_STRINGS.lineCount(lineCount)} ${theme.fg("dim", COMMON_STRINGS.dot)} ${TRANSCRIPT_STRINGS.expandHint}`);
		const titleStyled = theme.fg(error ? "error" : "muted", title);
		const out: string[] = [
			titledBorder({ title: titleStyled, right: theme.fg("dim", right), width: safeWidth, border, bg: "surface" }),
		];
		const visible = expanded ? lines : lines.slice(0, 8);
		for (const line of visible) {
			out.push(cardRow(renderCodeLine(line, Math.max(1, safeWidth - 4)), safeWidth, "surface", 2));
		}
		if (!expanded && lines.length > 8) {
			const more = TRANSCRIPT_STRINGS.moreLines(lines.length - 8);
			out.push(cardRow(theme.fg("dim", more), safeWidth, "surface", 2));
		}
		out.push(cardBottom(safeWidth, border, "surface"));
		return out.map((line) => `${prefix}${line}`);
	}
}

/** Red bordered error card with an `error` label. */
export class AurelErrorCard extends AurelResultCard {
	constructor(message: string) {
		super({
			title: TRANSCRIPT_STRINGS.errorTitle,
			lines: message.split(/\r?\n/),
			error: true,
			expanded: true,
			rightHint: TRANSCRIPT_STRINGS.status.error,
		});
	}
}

/** One dim notice row aligned at rail + 2, never a card. */
export class AurelNotice implements Component {
	private readonly text: string;

	constructor(text: string) {
		this.text = text;
	}

	invalidate(): void {}

	render(width: number): readonly string[] {
		const safeWidth = Math.max(1, Math.floor(width));
		const contentWidth = Math.max(1, safeWidth - RAIL_WIDTH);
		const prefix = railPrefix("thinking");
		return wrapText(theme.fg("dim", this.text), contentWidth).map((line) => `${prefix}${line}`);
	}
}

export interface AurelWelcomeCheckLine {
	text: string;
	tone?: ThemeColor;
}

export interface AurelWelcomeOptions {
	/** Rows available above the prompt card, so the hero can sit vertically centered. */
	availableRows?: number | (() => number);
	/** Terminal width; the suggestions share one row at 120 columns and up. */
	terminalWidth?: number | (() => number);
	/** One plain line describing the last check found for this project. */
	lastCheck?: AurelWelcomeCheckLine | (() => AurelWelcomeCheckLine | undefined);
}

/** Centered welcome hero: single-row wordmark, tagline, meta, then three real 34-wide bordered chips. */
export class AurelWelcome implements Component {
	private readonly project: string;
	private readonly branch: string;
	private readonly model: string;
	private readonly options: AurelWelcomeOptions;

	constructor(meta: { project: string; branch: string; model: string }, options: AurelWelcomeOptions = {}) {
		this.project = meta.project;
		this.branch = meta.branch;
		this.model = meta.model;
		this.options = options;
	}

	invalidate(): void {}

	render(width: number): readonly string[] {
		const safeWidth = Math.max(1, Math.floor(width));
		const center = (text: string) => {
			const w = visibleWidth(text);
			if (w >= safeWidth) return cut(text, safeWidth);
			const left = Math.floor((safeWidth - w) / 2);
			return `${" ".repeat(left)}${text}${" ".repeat(safeWidth - w - left)}`;
		};
		const content: string[] = [];
		content.push(center(theme.bold(theme.fg("accent", WELCOME_STRINGS.wordmark))));
		content.push("");
		content.push(center(theme.fg("text", WELCOME_STRINGS.tagline)));
		const meta = `${this.project} ${COMMON_STRINGS.dot} ${this.branch} ${COMMON_STRINGS.dot} ${this.model}`;
		content.push(center(theme.fg("dim", meta)));
		const rawCheck = typeof this.options.lastCheck === "function" ? this.options.lastCheck() : this.options.lastCheck;
		if (rawCheck?.text) content.push(center(theme.fg(rawCheck.tone ?? "muted", rawCheck.text)));
		content.push("");
		const chipWidth = 34;
		const chipInner = chipWidth - 2;
		const chips: string[][] = [];
		for (let index = 0; index < WELCOME_STRINGS.suggestions.length; index++) {
			const suggestion = WELCOME_STRINGS.suggestions[index] ?? "";
			const borderToken: ThemeColor = index === 0 ? "accent" : "border";
			const edge = (text: string) => theme.fg(borderToken, text);
			const horizontal = edge("─".repeat(chipInner));
			const textField = theme.fg("text", fit(suggestion, chipInner - 2));
			chips.push([
				`${edge("┌")}${horizontal}${edge("┐")}`,
				`${edge("│")} ${textField} ${edge("│")}`,
				`${edge("└")}${horizontal}${edge("┘")}`,
			]);
		}
		const terminalWidth =
			typeof this.options.terminalWidth === "function" ? this.options.terminalWidth() : this.options.terminalWidth;
		const oneRow = terminalWidth !== undefined ? terminalWidth >= 120 : safeWidth >= 106;
		if (oneRow) {
			for (let row = 0; row < 3; row++) {
				content.push(center(chips.map((chip) => chip[row] ?? "").join("  ")));
			}
		} else {
			for (const chip of chips) {
				for (const chipRow of chip) content.push(center(chipRow));
			}
		}
		const available = typeof this.options.availableRows === "function" ? this.options.availableRows() : this.options.availableRows;
		const top = available === undefined ? 0 : Math.max(0, Math.floor((available - content.length) / 2));
		const out: string[] = [];
		for (let i = 0; i < top; i++) out.push("");
		out.push(...content);
		return out;
	}
}

/** Standalone diff-like line rows for snapshots and messages. */
export class AurelRule implements Component {
	private readonly label?: string;

	constructor(label?: string) {
		this.label = label;
	}

	invalidate(): void {}

	render(width: number): readonly string[] {
		const safeWidth = Math.max(1, Math.floor(width));
		if (!this.label) return [ruleRow(safeWidth, "border")];
		return [titledBorder({ title: theme.fg("dim", this.label), width: safeWidth, border: "border", bg: "surface" })];
	}
}

/** A notice row filled with the surface colour, used for inline notices in tests. */
export function aurelNoticeRow(text: string, width: number): string {
	return fillRow(cut(theme.fg("dim", text), Math.max(0, width - 1)), Math.max(1, Math.floor(width)), "surface");
}
