/** Print resolved style spans for the first 12 rows of every AUREL snapshot screen. */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const SNAPSHOT_DIR = join(ROOT, "docs", "ui-snapshots");

interface Cell {
	char: string;
	fg: string | null;
	bg: string | null;
	bold: boolean;
	italic: boolean;
}

interface Span {
	start: number;
	end: number;
	fg: string | null;
	bg: string | null;
	bold: boolean;
}

function hex(parts: string[]): string {
	const [r, g, b] = parts.map((part) => Number.parseInt(part, 10));
	return `#${[r, g, b].map((value) => (value ?? 0).toString(16).padStart(2, "0")).join("")}`;
}

function parseAnsi(line: string): Cell[] {
	const cells: Cell[] = [];
	let fg: string | null = null;
	let bg: string | null = null;
	let bold = false;
	let italic = false;
	let index = 0;
	while (index < line.length) {
		if (line.charCodeAt(index) === 0x1b) {
			if (line.startsWith("\x1b[", index)) {
				let end = index + 2;
				while (end < line.length) {
					const code = line.charCodeAt(end);
					if (code >= 0x40 && code <= 0x7e) break;
					end += 1;
				}
				if (end >= line.length) break;
				if (line[end] !== "m") {
					index = end + 1;
					continue;
				}
				const params = line.slice(index + 2, end).split(";").map((part) => part.trim());
				let cursor = 0;
				while (cursor < params.length) {
					const code = Number.parseInt(params[cursor] ?? "0", 10);
					if (code === 0) {
						fg = null;
						bg = null;
						bold = false;
						italic = false;
					} else if (code === 1) bold = true;
					else if (code === 3) italic = true;
					else if (code === 22) bold = false;
					else if (code === 23) italic = false;
					else if (code === 39) fg = null;
					else if (code === 49) bg = null;
					else if (code === 38 && params[cursor + 1] === "2") {
						fg = hex(params.slice(cursor + 2, cursor + 5));
						cursor += 4;
					} else if (code === 48 && params[cursor + 1] === "2") {
						bg = hex(params.slice(cursor + 2, cursor + 5));
						cursor += 4;
					}
					cursor += 1;
				}
				index = end + 1;
				continue;
			}
			if (line.startsWith("\x1b]", index)) {
				const bel = line.indexOf("\x07", index + 2);
				const st = line.indexOf("\x1b\\", index + 2);
				if (bel === -1 && st === -1) index += 1;
				else if (bel !== -1 && (st === -1 || bel < st)) index = bel + 1;
				else index = st + 2;
				continue;
			}
			index += 1;
			continue;
		}
		const codePoint = line.codePointAt(index);
		if (codePoint === undefined) break;
		const char = String.fromCodePoint(codePoint);
		index += char.length;
		cells.push({ char, fg, bg, bold, italic });
	}
	return cells;
}

function spansFor(line: string): Span[] {
	const cells = parseAnsi(line);
	const spans: Span[] = [];
	for (let column = 0; column < cells.length; column++) {
		const cell = cells[column]!;
		const last = spans[spans.length - 1];
		if (last && last.end === column && last.fg === cell.fg && last.bg === cell.bg && last.bold === cell.bold) {
			last.end = column + 1;
		} else {
			spans.push({ start: column + 1, end: column + 1, fg: cell.fg, bg: cell.bg, bold: cell.bold });
		}
	}
	// Drop trailing unstyled blank cells so each row ends at its last visible cell.
	while (spans.length > 0) {
		const last = spans[spans.length - 1]!;
		if (last.fg !== null || last.bg !== null || last.bold) break;
		const text = cells.slice(last.start - 1, last.end).map((cell) => cell.char).join("");
		if (text.trim().length > 0) break;
		spans.pop();
	}
	return spans;
}

function formatRow(row: number, line: string | undefined): string {
	if (!line) return `row ${String(row).padStart(2, "0")}: (blank)`;
	const spans = spansFor(line);
	if (spans.length === 0) return `row ${String(row).padStart(2, "0")}: (blank)`;
	const body = spans
		.map(
			(span) =>
				`${span.start}-${span.end} fg=${span.fg ?? "none"} bg=${span.bg ?? "none"} bold=${span.bold ? "yes" : "no"}`,
		)
		.join(" | ");
	return `row ${String(row).padStart(2, "0")}: ${body}`;
}

const filters = process.argv.slice(2);
if (!existsSync(SNAPSHOT_DIR)) {
	console.error(`missing snapshot directory: ${SNAPSHOT_DIR}`);
	process.exit(1);
}
const files = readdirSync(SNAPSHOT_DIR)
	.filter((name) => name.endsWith(".ansi"))
	.filter((name) => filters.length === 0 || filters.some((filter) => name.includes(filter)))
	.sort((a, b) => {
		const sizeOrder = (name: string) => name.split("-")[0] ?? "";
		const bySize = sizeOrder(a).localeCompare(sizeOrder(b), undefined, { numeric: true });
		return bySize !== 0 ? bySize : a.localeCompare(b);
	});
if (files.length === 0) {
	console.error("no snapshot files matched");
	process.exit(1);
}
for (const file of files) {
	console.log(`\n=== ${file.replace(/\.ansi$/, "")} ===`);
	const lines = readFileSync(join(SNAPSHOT_DIR, file), "utf8").split(/\r?\n/);
	for (let row = 1; row <= 12; row++) {
		console.log(formatRow(row, lines[row - 1]));
	}
}
