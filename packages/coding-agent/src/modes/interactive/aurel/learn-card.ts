/** Learned skill and project notes cards in the ember window language. */
import type { Component } from "@earendil-works/pi-tui";
import type { ProjectNote } from "../../../aurel/notes.ts";
import type { SelfSkill } from "../../../aurel/self.ts";
import { theme } from "../theme/theme.ts";
import { cardBottom, cardRow, RAIL_WIDTH, titledBorder, wrapText } from "./grid.ts";
import { LEARN_STRINGS, NOTES_STRINGS } from "./strings/learn.ts";

function railPrefix(): string {
	return theme.fg("accent2", "▌ ");
}

function addRows(out: string[], width: number, text: string, token: Parameters<typeof theme.fg>[0] = "text"): void {
	const safeWidth = Math.max(8, Math.floor(width)) - RAIL_WIDTH;
	for (const row of wrapText(theme.fg(token, text), Math.max(1, safeWidth - 4))) {
		out.push(cardRow(row, safeWidth, "surface"));
	}
}

function finish(out: string[], width: number): string[] {
	const safeWidth = Math.max(8, Math.floor(width)) - RAIL_WIDTH;
	out.push(cardBottom(safeWidth, "borderStrong", "surface"));
	const prefix = railPrefix();
	return out.map((line) => `${prefix}${line}`);
}

function head(title: string, right: string, width: number): string[] {
	const safeWidth = Math.max(8, Math.floor(width)) - RAIL_WIDTH;
	return [
		titledBorder({
			title: theme.fg("accent", theme.bold(title)),
			right: theme.fg("dim", right),
			width: safeWidth,
			border: "borderStrong",
			bg: "surface",
		}),
	];
}

/** `/learn`: the new skill with its when-to-use, exact steps and edit hint. */
export class AurelSkillCard implements Component {
	readonly aurelWideCard = true;
	private readonly skill: SelfSkill;

	constructor(skill: SelfSkill) {
		this.skill = skill;
	}

	invalidate(): void {}

	render(width: number): readonly string[] {
		const safeWidth = Math.max(8, Math.floor(width)) - RAIL_WIDTH;
		const out = head(LEARN_STRINGS.title, this.skill.slug, width);
		addRows(out, width, this.skill.title, "text");
		if (this.skill.description) addRows(out, width, this.skill.description, "muted");
		addRows(out, width, this.skill.file, "dim");
		out.push(cardRow("", safeWidth, "surface"));
		const body = this.skill.body.trim() || LEARN_STRINGS.noBody;
		for (const rawLine of body.split(/\r?\n/)) {
			const line = rawLine.trimEnd();
			if (!line.trim()) {
				out.push(cardRow("", safeWidth, "surface"));
				continue;
			}
			if (line.startsWith("## ")) {
				out.push(cardRow(theme.bold(theme.fg("accent2", line.replace(/^##\s+/, ""))), safeWidth, "surface"));
				continue;
			}
			if (line.trim().startsWith("```")) {
				out.push(cardRow(theme.fg("dim", line), safeWidth, "surface"));
				continue;
			}
			const token = line.startsWith("+") ? "success" : line.startsWith("-") ? "error" : "text";
			for (const row of wrapText(theme.fg(token, line), Math.max(1, safeWidth - 6))) {
				out.push(cardRow(row, safeWidth, "surface"));
			}
		}
		out.push(cardRow("", safeWidth, "surface"));
		addRows(out, width, LEARN_STRINGS.editHint(this.skill.slug), "dim");
		return finish(out, width);
	}
}

/** `/notes`: project preferences learned from user edits. */
export class AurelNotesCard implements Component {
	readonly aurelWideCard = true;
	private readonly path: string;
	private readonly notes: readonly ProjectNote[];

	constructor(path: string, notes: readonly ProjectNote[]) {
		this.path = path;
		this.notes = notes;
	}

	invalidate(): void {}

	render(width: number): readonly string[] {
		const safeWidth = Math.max(8, Math.floor(width)) - RAIL_WIDTH;
		const out = head(NOTES_STRINGS.title, NOTES_STRINGS.count(this.notes.length), width);
		addRows(out, width, this.path, "dim");
		out.push(cardRow("", safeWidth, "surface"));
		if (this.notes.length === 0) {
			addRows(out, width, NOTES_STRINGS.empty, "dim");
		}
		for (const note of this.notes) {
			const line = `${theme.fg("accent2", theme.bold(note.id))}  ${theme.fg("text", note.text)}`;
			for (const row of wrapText(line, Math.max(1, safeWidth - 6))) out.push(cardRow(row, safeWidth, "surface"));
			if (note.source) addRows(out, width, `  ${note.source}`, "dim");
		}
		out.push(cardRow("", safeWidth, "surface"));
		addRows(out, width, NOTES_STRINGS.hint, "dim");
		return finish(out, width);
	}
}
