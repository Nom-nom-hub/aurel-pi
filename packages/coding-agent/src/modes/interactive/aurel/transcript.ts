/** AUREL transcript blocks: turns, tools, result cards, notices and welcome. */
import type { Component } from "@earendil-works/pi-tui";
import { visibleWidth } from "@earendil-works/pi-tui";
import { AurelMarkdown } from "./markdown.ts";
import { cardBottom, cardRow, cut, fit, fillRow, RAIL_WIDTH, ruleRow, splitRow, titledBorder, wrapText } from "./grid.ts";
import { COMMON_STRINGS } from "./strings/common.ts";
import { TRANSCRIPT_STRINGS } from "./strings/transcript.ts";
import { WELCOME_STRINGS } from "./strings/welcome.ts";
import { theme } from "../theme/theme.ts";

export type TurnKind = "you" | "aurel" | "thinking";
export type ToolStatus = "working" | "done" | "error" | "stopped";

function railToken(kind: TurnKind): "accent" | "accent2" | "dim" {
	return kind === "you" ? "accent" : kind === "aurel" ? "accent2" : "dim";
}

function railPrefix(kind: TurnKind): string {
	// Rail is 2 cells (bar + space), then a 1-cell gap.
	return `${theme.fg(railToken(kind), "│ ")} `;
}

/** A turn block with a 2-cell left rail, a 1-cell gap, and a lowercase label. */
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
		const out = [`${prefix}${theme.bold(theme.fg(token, label))}`];
		const lines =
			typeof this.content === "string"
				? wrapText(theme.fg("text", this.content), contentWidth)
				: this.content.render(contentWidth);
		for (const line of lines) {
			out.push(`${prefix}${fit(line, contentWidth)}`.trimEnd());
		}
		return out;
	}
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
		const out = [`${prefix}${theme.bold(theme.fg("accent", COMMON_STRINGS.labels.you))}`];
		const lines = wrapText(theme.fg("text", this.text), contentWidth);
		for (const line of lines) out.push(`${prefix}${line}`);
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
		const out: string[] = [];
		for (const block of this.blocks) {
			if (block.text.trim().length === 0) continue;
			if (out.length > 0) out.push("");
			if (block.kind === "thinking") {
				const markdown = new AurelMarkdown(block.text.trim());
				const body = markdown.render(Math.max(1, safeWidth - RAIL_WIDTH)).join("\n");
				const prefix = railPrefix("thinking");
				const label = theme.bold(theme.fg("dim", COMMON_STRINGS.labels.thinking));
				out.push(`${prefix}${label}`);
				for (const line of wrapText(theme.italic(theme.fg("thinkingText", body.replace(/\x1b\[[0-9;]*m/g, ""))), Math.max(1, safeWidth - RAIL_WIDTH))) {
					out.push(`${prefix}${line}`);
				}
			} else {
				const markdown = new AurelMarkdown(block.text.trim());
				const body = markdown.render(Math.max(1, safeWidth - RAIL_WIDTH));
				const prefix = railPrefix("aurel");
				out.push(`${prefix}${theme.bold(theme.fg("accent2", COMMON_STRINGS.labels.aurel))}`);
				for (const line of body) out.push(`${prefix}${line}`);
			}
		}
		if (this.errorMessage) {
			const error = new AurelErrorCard(this.errorMessage);
			out.push(...error.render(safeWidth));
		}
		return out;
	}
}

export interface AurelToolLineOptions {
	toolName: string;
	arg: string;
	status: ToolStatus;
}

/** One compact tool call row. */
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
		const left = `${theme.fg(glyphColor, glyph)} ${theme.fg("accent2", `${TRANSCRIPT_STRINGS.labels.tool}  ${toolName}`)}  ${theme.fg("text", arg)}`;
		const statusWord = theme.fg("dim", TRANSCRIPT_STRINGS.status[status]);
		const row = splitRow(left, statusWord, contentWidth, 2);
		return [`${railPrefix("aurel")}${fit(row, contentWidth)}`.trimEnd()];
	}
}

export interface AurelResultCardOptions {
	title: string;
	lines: string[];
	lineCount?: number;
			expanded?: boolean;
		error?: boolean;
		rightHint?: string;
		indent?: number;
}

/** Filled surface card with a title row on its top border. */
export class AurelResultCard implements Component {
	protected readonly options: AurelResultCardOptions;

	constructor(options: AurelResultCardOptions) {
		this.options = options;
	}

	invalidate(): void {}

	render(width: number): readonly string[] {
		const fullWidth = Math.max(4, Math.floor(width));
		const indent = Math.min(this.options.indent ?? RAIL_WIDTH, Math.max(0, fullWidth - 4));
		const safeWidth = fullWidth - indent;
		const pad = " ".repeat(indent);
		const { title, lines, expanded = false, error = false } = this.options;
		const border = error ? "error" : "border";
		const lineCount = this.options.lineCount ?? lines.length;
		const right =
			this.options.rightHint ??
			`${TRANSCRIPT_STRINGS.lineCount(lineCount)} ${theme.fg("dim", COMMON_STRINGS.dot)} ${TRANSCRIPT_STRINGS.expandHint}`;
		const titleStyled = theme.fg(error ? "error" : "muted", title);
		const out: string[] = [titledBorder({ title: titleStyled, right: theme.fg("dim", right), width: safeWidth, border, bg: "surface" })];
		const visible = expanded ? lines : lines.slice(0, 8);
		for (const line of visible) {
			out.push(cardRow(theme.fg("toolOutput", cut(line, Math.max(1, safeWidth - 2))), safeWidth, "surface"));
		}
		if (!expanded && lines.length > 8) {
			const more = TRANSCRIPT_STRINGS.moreLines(lines.length - 8);
			out.push(cardRow(theme.fg("dim", more), safeWidth, "surface"));
		}
		out.push(cardBottom(safeWidth, border, "surface"));
		return out.map((line) => `${pad}${line}`);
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

/** One dim notice line, never a card. */
export class AurelNotice implements Component {
	private readonly text: string;

	constructor(text: string) {
		this.text = text;
	}

	invalidate(): void {}

	render(width: number): readonly string[] {
		return wrapText(theme.fg("dim", this.text), Math.max(1, Math.floor(width)));
	}
}

/** Centered welcome hero with three bordered suggestion chips. */
export class AurelWelcome implements Component {
	private readonly project: string;
	private readonly branch: string;
	private readonly model: string;

	constructor(meta: { project: string; branch: string; model: string }) {
		this.project = meta.project;
		this.branch = meta.branch;
		this.model = meta.model;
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
		const out: string[] = [""];
		out.push(center(theme.bold(theme.italic(theme.fg("accent", COMMON_STRINGS.wordmark)))));
		out.push(center(theme.fg("muted", WELCOME_STRINGS.tagline)));
		const meta = `${this.project} ${COMMON_STRINGS.dot} ${this.branch} ${COMMON_STRINGS.dot} ${this.model}`;
		out.push(center(theme.fg("muted", meta)));
		out.push("");
		for (const suggestion of WELCOME_STRINGS.suggestions) {
			const chipText = theme.fg("text", ` ${suggestion} `);
			const chip = `${theme.fg("borderStrong", "│")}${chipText}${theme.fg("borderStrong", "│")}`;
			out.push(center(chip));
		}
		out.push("");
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
