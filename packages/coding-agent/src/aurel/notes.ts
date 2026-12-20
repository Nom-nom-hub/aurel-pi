/** Project notes: preferences learned from user edits, stored without secrets in `.aurel/notes.md`. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { scrubSecrets } from "../utils/secret-scrubber.ts";
import { AUREL_DIR, ensureAurelIgnored } from "./evidence.ts";
import { type RewindStep, RewindStore } from "./rewind.ts";

export const NOTES_MD = "notes.md";

export interface ProjectNote {
	id: string;
	text: string;
	createdAt: string;
	source?: string;
}

export interface NotesSummary {
	path: string;
	notes: ProjectNote[];
}

export function notesPath(cwd: string): string {
	return join(resolve(cwd), AUREL_DIR, NOTES_MD);
}

/** Remove secret-looking values and keep a note to one readable line. */
export function sanitizeNoteText(text: string): string {
	return scrubSecrets(String(text ?? ""))
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 600);
}

function renderNotes(notes: ProjectNote[]): string {
	const lines = ["# Project notes", "", "Preferences learned from user edits. Follow them in later turns.", ""];
	if (notes.length === 0) lines.push("- none", "");
	for (const note of notes) {
		lines.push(`## ${note.id}`, "");
		lines.push(`- When: ${note.createdAt}`);
		if (note.source) lines.push(`- Source: ${note.source}`);
		lines.push(`- Preference: ${note.text}`, "");
	}
	return `${lines.join("\n").trimEnd()}\n`;
}

function parseNotes(markdown: string): ProjectNote[] {
	const notes: ProjectNote[] = [];
	let current: ProjectNote | undefined;
	for (const rawLine of markdown.replace(/\r\n/g, "\n").split("\n")) {
		const line = rawLine.trim();
		const heading = line.match(/^##\s+(.+)$/);
		if (heading) {
			if (current?.text) notes.push(current);
			current = { id: heading[1]!.trim(), text: "", createdAt: "" };
			continue;
		}
		if (!current) continue;
		const when = line.match(/^-\s+When:\s*(.+)$/i);
		if (when) {
			current.createdAt = when[1]!.trim();
			continue;
		}
		const source = line.match(/^-\s+Source:\s*(.+)$/i);
		if (source) {
			current.source = source[1]!.trim();
			continue;
		}
		const preference = line.match(/^-\s+(?:Preference|Pattern|Note):\s*(.+)$/i);
		if (preference) current.text = preference[1]!.trim();
	}
	if (current?.text) notes.push(current);
	return notes.filter((note) => note.id && note.text);
}

function firstDifferentLine(agent: string[], user: string[]): { removed?: string; added?: string } {
	const agentSet = new Set(agent);
	const userSet = new Set(user);
	const removed = agent.find((line) => !userSet.has(line) && line.trim());
	const added = user.find((line) => !agentSet.has(line) && line.trim());
	return {
		...(removed ? { removed: removed.trim().slice(0, 140) } : {}),
		...(added ? { added: added.trim().slice(0, 140) } : {}),
	};
}

/** Turn a user edit to an agent step into one short preference sentence. */
export function describeUserEdit(step: RewindStep, current: string): string | undefined {
	if (step.kind === "commit") return undefined;
	const safeCurrent = sanitizeNoteText(current);
	const safeAfter = sanitizeNoteText(step.after ?? "");
	if (!safeCurrent && !safeAfter) return undefined;
	if (safeCurrent === safeAfter) return undefined;
	if (!safeCurrent) return sanitizeNoteText(`user prefers ${step.displayPath} without the agent's last change`);
	if (!safeAfter) return sanitizeNoteText(`user prefers keeping their own version of ${step.displayPath}`);
	const diff = firstDifferentLine((step.after ?? "").split(/\r?\n/), current.split(/\r?\n/));
	const removed = diff.removed ? sanitizeNoteText(diff.removed) : undefined;
	const added = diff.added ? sanitizeNoteText(diff.added) : undefined;
	if (removed && added) {
		return sanitizeNoteText(`user prefers \`${added}\` over \`${removed}\` in ${step.displayPath}`);
	}
	if (removed) return sanitizeNoteText(`user prefers ${step.displayPath} without \`${removed}\``);
	if (added) return sanitizeNoteText(`user prefers adding \`${added}\` in ${step.displayPath}`);
	return sanitizeNoteText(`user prefers their edit to ${step.displayPath}`);
}

export class NotesStore {
	readonly cwd: string;
	readonly path: string;

	constructor(cwd: string) {
		this.cwd = resolve(cwd);
		this.path = notesPath(this.cwd);
	}

	list(): ProjectNote[] {
		if (!existsSync(this.path)) return [];
		try {
			return parseNotes(readFileSync(this.path, "utf8")).map((note) => ({
				...note,
				text: sanitizeNoteText(note.text),
			}));
		} catch {
			return [];
		}
	}

	private save(notes: ProjectNote[]): void {
		mkdirSync(join(this.cwd, AUREL_DIR), { recursive: true });
		ensureAurelIgnored(this.cwd);
		writeFileSync(this.path, renderNotes(notes), "utf8");
	}

	add(text: string, source?: string): ProjectNote {
		const clean = sanitizeNoteText(text);
		if (!clean) throw new Error("note is empty");
		const notes = this.list();
		const existing = notes.find((note) => note.text.toLowerCase() === clean.toLowerCase());
		if (existing) return existing;
		const nextNumber =
			notes.reduce((max, note) => {
				const match = note.id.match(/^note-(\d+)$/);
				return Math.max(max, match ? Number(match[1]) : 0);
			}, 0) + 1;
		const note: ProjectNote = {
			id: `note-${nextNumber}`,
			text: clean,
			createdAt: new Date().toISOString(),
			...(source ? { source: sanitizeNoteText(source) } : {}),
		};
		notes.push(note);
		this.save(notes);
		return note;
	}

	edit(id: string, text: string): ProjectNote {
		const notes = this.list();
		const index = notes.findIndex((note) => note.id === id);
		if (index < 0) throw new Error(`no note named ${id}`);
		const clean = sanitizeNoteText(text);
		if (!clean) throw new Error("note is empty");
		notes[index] = { ...notes[index]!, text: clean };
		this.save(notes);
		return notes[index]!;
	}

	delete(id: string): ProjectNote {
		const notes = this.list();
		const index = notes.findIndex((note) => note.id === id);
		if (index < 0) throw new Error(`no note named ${id}`);
		const [removed] = notes.splice(index, 1);
		this.save(notes);
		return removed!;
	}

	summary(): NotesSummary {
		return { path: this.path, notes: this.list() };
	}

	/** Compare the current files with the last agent step and record one preference per edit. */
	detectFromUserEdits(rewind: RewindStore = new RewindStore(this.cwd)): ProjectNote[] {
		const added: ProjectNote[] = [];
		const steps = rewind.listSteps();
		const lastStepByPath = new Map<string, number>();
		for (const step of steps) {
			if (step.kind !== "commit") lastStepByPath.set(step.path, step.id);
		}
		for (const step of steps) {
			if (step.kind === "commit" || step.userEditNoted) continue;
			// Only the newest agent state for a file is the one the user can have changed.
			if (lastStepByPath.get(step.path) !== step.id) continue;
			let current: string;
			try {
				if (!existsSync(step.path)) {
					if (step.after === null) continue;
					current = "";
				} else {
					current = readFileSync(step.path, "utf8");
				}
			} catch {
				continue;
			}
			if (current === step.after) continue;
			const text = describeUserEdit(step, current);
			if (text) {
				const note = this.add(text, `${step.displayPath} · after step ${step.id}`);
				if (!added.includes(note)) added.push(note);
			}
			try {
				rewind.markUserEditNoted(step.id);
			} catch {
				// Note bookkeeping must not break the next turn.
			}
		}
		return added;
	}

	renderPromptSection(): string {
		const notes = this.list();
		if (notes.length === 0) return "";
		const lines = [
			"## Project notes",
			"The user edited your work in this project. Follow these preferences in later turns:",
		];
		for (const note of notes) {
			lines.push(`- ${note.text}${note.source ? ` (${note.source})` : ""}`);
		}
		return lines.join("\n");
	}
}
