/** Codebase brain, explain, and review cards in the ember window language. */
import type { Component } from "@earendil-works/pi-tui";
import type { BrainAnswer, CodebaseBrain } from "../../../aurel/brain.ts";
import { formatBrainSummary } from "../../../aurel/brain.ts";
import { type FileExplanation, formatExplanation } from "../../../aurel/explain.ts";
import { formatReviewResult, type ReviewResult } from "../../../aurel/review.ts";
import { theme } from "../theme/theme.ts";
import { cardBottom, cardRow, RAIL_WIDTH, titledBorder, wrapText } from "./grid.ts";

function railPrefix(): string {
	return theme.fg("accent2", "▌ ");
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

function addWrapped(out: string[], width: number, text: string, token: Parameters<typeof theme.fg>[0] = "text"): void {
	const safeWidth = Math.max(8, Math.floor(width)) - RAIL_WIDTH;
	for (const row of wrapText(theme.fg(token, text), Math.max(1, safeWidth - 4)))
		out.push(cardRow(row, safeWidth, "surface"));
}

/** `/brain`: the persistent project map or an answer from it. */
export class AurelBrainCard implements Component {
	readonly aurelWideCard = true;
	private readonly brain?: CodebaseBrain;
	private readonly answer?: BrainAnswer;

	constructor(options: { brain?: CodebaseBrain; answer?: BrainAnswer }) {
		this.brain = options.brain;
		this.answer = options.answer;
	}

	invalidate(): void {}

	render(width: number): readonly string[] {
		const safeWidth = Math.max(8, Math.floor(width)) - RAIL_WIDTH;
		const right = this.answer
			? this.answer.area
				? `area ${this.answer.area}`
				: "answer"
			: this.brain
				? `${this.brain.filesIndexed} files`
				: "";
		const out = head("codebase brain", right, width);
		if (this.answer) {
			addWrapped(out, width, this.answer.question, "muted");
			out.push(cardRow("", safeWidth, "surface"));
			for (const rawLine of this.answer.answer.split(/\r?\n/)) {
				if (!rawLine.trim()) {
					out.push(cardRow("", safeWidth, "surface"));
					continue;
				}
				addWrapped(out, width, rawLine, rawLine.startsWith("- ") ? "text" : "text");
			}
			out.push(cardRow("", safeWidth, "surface"));
			addWrapped(out, width, "quick check: mapped files verified on disk · /brain refresh to rebuild", "dim");
		} else if (this.brain) {
			for (const [index, line] of formatBrainSummary(this.brain).entries()) {
				addWrapped(out, width, line, index === 0 ? "text" : line.includes(":") ? "accent2" : "muted");
			}
			out.push(cardRow("", safeWidth, "surface"));
			addWrapped(out, width, "/brain refresh · /brain where is auth handled", "dim");
		} else {
			addWrapped(out, width, "no brain map yet. run /brain refresh.", "dim");
		}
		return finish(out, width);
	}
}

/** `/explain`: short plain-word map of one file or area. */
export class AurelExplainCard implements Component {
	readonly aurelWideCard = true;
	private readonly explanation: FileExplanation;

	constructor(explanation: FileExplanation) {
		this.explanation = explanation;
	}

	invalidate(): void {}

	render(width: number): readonly string[] {
		const safeWidth = Math.max(8, Math.floor(width)) - RAIL_WIDTH;
		const right =
			this.explanation.kind === "file"
				? `${this.explanation.language} · ${this.explanation.lines} lines`
				: this.explanation.language.toLowerCase();
		const out = head("explain", right, width);
		for (const rawLine of formatExplanation(this.explanation)) {
			const line = rawLine.trimEnd();
			if (!line) {
				out.push(cardRow("", safeWidth, "surface"));
				continue;
			}
			if (line.startsWith("## ")) {
				addWrapped(out, width, line.slice(3), "text");
				continue;
			}
			if (line === "Main parts:" || line === "Risky spots:") {
				addWrapped(out, width, line, "accent2");
				continue;
			}
			if (line.startsWith("- line ")) {
				addWrapped(out, width, line, "warning");
				continue;
			}
			addWrapped(out, width, line, "muted");
		}
		out.push(cardRow("", safeWidth, "surface"));
		addWrapped(out, width, "short view · /explain --full <target> for more", "dim");
		return finish(out, width);
	}
}

/** `/review`: second pass over the diff; blocks only on a real finding. */
export class AurelReviewCard implements Component {
	readonly aurelWideCard = true;
	private readonly result: ReviewResult;

	constructor(result: ReviewResult) {
		this.result = result;
	}

	invalidate(): void {}

	render(width: number): readonly string[] {
		const safeWidth = Math.max(8, Math.floor(width)) - RAIL_WIDTH;
		const out = head("review", this.result.blocked ? "blocked" : "clear", width);
		const tone = this.result.blocked ? "error" : this.result.findings.length > 0 ? "warning" : "success";
		addWrapped(out, width, this.result.summary, tone);
		if (this.result.files.length > 0) out.push(cardRow("", safeWidth, "surface"));
		for (const line of formatReviewResult(this.result).slice(1)) {
			addWrapped(out, width, line, line.includes("BLOCK") ? "error" : "warning");
		}
		if (this.result.findings.length === 0 && this.result.files.length > 0) {
			addWrapped(out, width, `checked: ${this.result.files.slice(0, 8).join(", ")}`, "dim");
		}
		out.push(cardRow("", safeWidth, "surface"));
		addWrapped(
			out,
			width,
			this.result.blocked
				? "commit blocked until blockers are fixed · /review to run again"
				: "no blocker · commit can proceed",
			"dim",
		);
		return finish(out, width);
	}
}
