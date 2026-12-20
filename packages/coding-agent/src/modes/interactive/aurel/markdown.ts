/** AUREL Markdown renderer: quiet rules, amber markers, boxed code. */
import type { Component } from "@earendil-works/pi-tui";
import { visibleWidth } from "@earendil-works/pi-tui";
import { MARKDOWN_STRINGS } from "./strings/markdown.ts";
import { cardBottom, cardRow, ruleRow, titledBorder, wrapText } from "./grid.ts";
import { theme } from "../theme/theme.ts";

interface InlineResult {
	styled: string;
	links: string[];
}

function parseInline(text: string): InlineResult {
	const links: string[] = [];
	let styled = "";
	let index = 0;
	while (index < text.length) {
		const rest = text.slice(index);
		const code = /^`([^`]+)`/.exec(rest);
		if (code) {
			styled += theme.bg("surface2", theme.fg("text", ` ${code[1]} `));
			index += code[0].length;
			continue;
		}
		const link = /^\[([^\]]+)\]\(([^)\s]+)\)/.exec(rest);
		if (link) {
			styled += theme.fg("accent2", link[1]);
			links.push(link[2]);
			index += link[0].length;
			continue;
		}
		const bold = /^\*\*([^*]+)\*\*/.exec(rest);
		if (bold) {
			styled += theme.bold(theme.fg("text", bold[1]));
			index += bold[0].length;
			continue;
		}
		const italic = /^\*([^*]+)\*/.exec(rest);
		if (italic) {
			styled += theme.italic(theme.fg("text", italic[1]));
			index += italic[0].length;
			continue;
		}
		const next = rest.search(/[`[*]/);
		if (next === -1) {
			styled += rest;
			break;
		}
		if (next > 0) {
			styled += rest.slice(0, next);
			index += next;
			continue;
		}
		styled += rest[0];
		index += 1;
	}
	return { styled, links };
}

function renderCodeBlock(lines: string[], language: string, width: number): string[] {
	const label = theme.fg("dim", language || MARKDOWN_STRINGS.codeLanguageFallback);
	const out = [titledBorder({ title: label, width, border: "border", bg: "surface" })];
	for (const line of lines) {
		out.push(cardRow(theme.fg("mdCodeBlock", line), width, "surface"));
	}
	out.push(cardBottom(width, "border", "surface"));
	return out;
}

function indentLines(lines: string[], indent: string): string[] {
	return lines.map((line) => `${indent}${line}`);
}

function renderParagraph(text: string, width: number): string[] {
	const { styled, links } = parseInline(text);
	const out = wrapText(styled, width);
	for (const url of links) {
		out.push(`  ${theme.fg("dim", url)}`);
	}
	return out;
}

/** Render Markdown into AUREL transcript lines. */
export class AurelMarkdown implements Component {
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
		const source = this.text.replace(/\r\n/g, "\n").split("\n");
		const out: string[] = [];
		let index = 0;
		while (index < source.length) {
			const line = source[index] ?? "";
			const fence = /^\s*```\s*([^\s`]*)/.exec(line);
			if (fence) {
				const language = fence[1] ?? "";
				const body: string[] = [];
				index += 1;
				while (index < source.length && !/^\s*```/.test(source[index] ?? "")) {
					body.push(source[index] ?? "");
					index += 1;
				}
				if (index < source.length) index += 1;
				out.push(...renderCodeBlock(body, language, safeWidth));
				continue;
			}
			const heading = /^(#{1,6})\s+(.*)$/.exec(line);
			if (heading) {
				const marker = theme.fg("accent", MARKDOWN_STRINGS.headingMarker);
				const text = theme.bold(theme.fg("text", heading[2] ?? ""));
				const wrapped = wrapText(text, Math.max(1, safeWidth - 2));
				wrapped.forEach((row, rowIndex) => {
					out.push(`${rowIndex === 0 ? marker : "  "}${row}`);
				});
				index += 1;
				continue;
			}
			if (/^\s*(?:---+|\*\*\*+)\s*$/.test(line)) {
				out.push(ruleRow(safeWidth, "border"));
				index += 1;
				continue;
			}
			if (/^\s*>\s?/.test(line)) {
				const body: string[] = [];
				while (index < source.length && /^\s*>\s?/.test(source[index] ?? "")) {
					body.push((source[index] ?? "").replace(/^\s*>\s?/, ""));
					index += 1;
				}
				const rail = theme.fg("accent2", MARKDOWN_STRINGS.quoteRail);
				const wrapped = wrapText(theme.fg("muted", body.join(" ")), Math.max(1, safeWidth - 2));
				for (const row of wrapped) out.push(`${rail} ${row}`);
				continue;
			}
			const list = /^(\s*)(?:[-*+]|\d+\.)\s+(.*)$/.exec(line);
			if (list) {
				const indent = " ".repeat((list[1] ?? "").length);
				const bullet = theme.fg("mdListBullet", MARKDOWN_STRINGS.bullet);
				const { styled, links } = parseInline(list[2] ?? "");
				const wrapped = wrapText(styled, Math.max(1, safeWidth - visibleWidth(indent) - 2));
				out.push(`${indent}${bullet} ${wrapped[0] ?? ""}`);
				for (const row of wrapped.slice(1)) out.push(`${indent}  ${row}`);
				for (const url of links) out.push(theme.fg("dim", `${indent}  ${url}`));
				index += 1;
				continue;
			}
			if (line.trim().length === 0) {
				out.push("");
				index += 1;
				continue;
			}
			const paragraph: string[] = [line];
			index += 1;
			while (
				index < source.length &&
				(source[index] ?? "").trim().length > 0 &&
				!/^\s*(?:```|#{1,6}\s|>\s?|[-*+]\s|\d+\.\s|---+$)/.test(source[index] ?? "")
			) {
				paragraph.push(source[index] ?? "");
				index += 1;
			}
			const rendered = renderParagraph(paragraph.join(" "), safeWidth);
			out.push(...rendered);
		}
		return out;
	}
}
