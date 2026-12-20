/** AUREL self-extension, rewind, race, and proof cards. Same window language as the workflow cards. */
import { type Component, type Focusable, matchesKey } from "@earendil-works/pi-tui";
import type { ProofRecord } from "../../../aurel/proof.ts";
import type { RaceRunResult } from "../../../aurel/race.ts";
import type { RewindStep } from "../../../aurel/rewind.ts";
import type { SelfSummary } from "../../../aurel/self.ts";
import { theme } from "../theme/theme.ts";
import { cardBottom, cardRow, fit, RAIL_WIDTH, titledBorder, wrapText } from "./grid.ts";

function railPrefix(): string {
	return theme.fg("accent2", "▌ ");
}

function shortDate(value: string | undefined): string {
	if (!value) return "undated";
	return value.replace("T", " ").slice(0, 16);
}

function badge(text: string, token: "success" | "error" | "warning" | "muted"): string {
	const bg =
		token === "success"
			? "toolSuccessBg"
			: token === "error"
				? "toolErrorBg"
				: token === "warning"
					? "selectedBg"
					: "surface2";
	return theme.bg(bg, theme.bold(theme.fg(token, ` ${text} `)));
}

function cardShell(title: string, right: string, width: number): string[] {
	const safeWidth = Math.max(8, Math.floor(width)) - RAIL_WIDTH;
	const head = [
		titledBorder({
			title: theme.fg("accent", theme.bold(title)),
			right: theme.fg("dim", right),
			width: safeWidth,
			border: "borderStrong",
			bg: "surface",
		}),
	];
	return head;
}

function finish(out: string[], width: number): string[] {
	const safeWidth = Math.max(8, Math.floor(width)) - RAIL_WIDTH;
	out.push(cardBottom(safeWidth, "borderStrong", "surface"));
	const prefix = railPrefix();
	return out.map((line) => `${prefix}${line}`);
}

function addRows(out: string[], width: number, text: string, token: Parameters<typeof theme.fg>[0] = "text"): void {
	const safeWidth = Math.max(8, Math.floor(width)) - RAIL_WIDTH;
	for (const row of wrapText(theme.fg(token, text), Math.max(1, safeWidth - 4))) {
		out.push(cardRow(row, safeWidth, "surface"));
	}
}

/** `/self`: tools, skills, proposed and applied edit history with dates and reasons. */
export class AurelSelfCard implements Component {
	readonly aurelWideCard = true;
	private readonly summary: SelfSummary;

	constructor(summary: SelfSummary) {
		this.summary = summary;
	}

	invalidate(): void {}

	render(width: number): readonly string[] {
		const safeWidth = Math.max(8, Math.floor(width)) - RAIL_WIDTH;
		const out = cardShell("self", `${this.summary.tools.length + this.summary.skills.length} additions`, width);
		addRows(out, width, `self folder: ${this.summary.root}`, "dim");
		out.push(cardRow("", safeWidth, "surface"));
		addRows(out, width, `tools (${this.summary.tools.length})`, "muted");
		if (this.summary.tools.length === 0) addRows(out, width, "- none", "dim");
		for (const tool of this.summary.tools) {
			const line = `${theme.fg("accent2", "•")} ${theme.bold(theme.fg("text", tool.name))}  ${theme.fg("dim", shortDate(tool.createdAt))}${tool.reason ? theme.fg("muted", `  · ${tool.reason}`) : ""}`;
			for (const row of wrapText(line, Math.max(1, safeWidth - 6))) out.push(cardRow(row, safeWidth, "surface"));
			for (const row of wrapText(
				theme.fg("dim", `  ${tool.description} · usage: ${tool.usage}`),
				Math.max(1, safeWidth - 6),
			)) {
				out.push(cardRow(row, safeWidth, "surface"));
			}
		}
		out.push(cardRow("", safeWidth, "surface"));
		addRows(out, width, `skills (${this.summary.skills.length})`, "muted");
		if (this.summary.skills.length === 0) addRows(out, width, "- none", "dim");
		for (const skill of this.summary.skills) {
			const line = `${theme.fg("accent2", "•")} ${theme.fg("text", skill.title)}  ${theme.fg("dim", shortDate(skill.createdAt))}${skill.reason ? theme.fg("muted", `  · ${skill.reason}`) : ""}`;
			for (const row of wrapText(line, Math.max(1, safeWidth - 6))) out.push(cardRow(row, safeWidth, "surface"));
		}
		out.push(cardRow("", safeWidth, "surface"));
		addRows(out, width, `self edits (${this.summary.edits.length})`, "muted");
		if (this.summary.edits.length === 0) addRows(out, width, "- none", "dim");
		for (const edit of this.summary.edits) {
			const token = edit.status === "applied" ? "success" : edit.status === "proposed" ? "warning" : "muted";
			const line = `${badge(edit.status, token)} ${theme.fg("text", edit.id)}  ${theme.fg("dim", shortDate(edit.createdAt))}  ${theme.fg("muted", edit.reason)}`;
			for (const row of wrapText(line, Math.max(1, safeWidth - 6))) out.push(cardRow(row, safeWidth, "surface"));
			for (const row of wrapText(
				`${theme.fg("error", "- ")}${theme.fg("dim", edit.before.replace(/\s+/g, " ").slice(0, 100))}`,
				Math.max(1, safeWidth - 8),
			)) {
				out.push(cardRow(row, safeWidth, "surface"));
			}
			for (const row of wrapText(
				`${theme.fg("success", "+ ")}${theme.fg("dim", edit.after.replace(/\s+/g, " ").slice(0, 100))}`,
				Math.max(1, safeWidth - 8),
			)) {
				out.push(cardRow(row, safeWidth, "surface"));
			}
		}
		if (this.summary.log.length > 0) {
			out.push(cardRow("", safeWidth, "surface"));
			addRows(out, width, "recent log", "muted");
			for (const entry of this.summary.log.slice(-3)) {
				addRows(out, width, `- ${entry.line}`, "dim");
			}
		}
		out.push(cardRow("", safeWidth, "surface"));
		addRows(out, width, "/self test <name> · /self remove <name> · /self apply <id> · /self reject <id>", "dim");
		return finish(out, width);
	}
}

/** `/rewind`: numbered agent file steps, newest last. */
export class AurelRewindCard implements Component {
	readonly aurelWideCard = true;
	private readonly steps: RewindStep[];

	constructor(steps: RewindStep[]) {
		this.steps = steps;
	}

	invalidate(): void {}

	render(width: number): readonly string[] {
		const safeWidth = Math.max(8, Math.floor(width)) - RAIL_WIDTH;
		const out = cardShell("rewind", `${this.steps.length} steps`, width);
		if (this.steps.length === 0) {
			addRows(out, width, "no rewind steps yet. the agent has not changed any files.", "dim");
		} else {
			for (const step of this.steps) {
				const id = String(step.id).padStart(3, " ");
				const isCommit = step.kind === "commit";
				const action = isCommit
					? theme.fg("warning", "commit")
					: step.existedBefore
						? theme.fg("muted", "edited")
						: theme.fg("success", "created");
				const detail = isCommit ? shortDate(step.timestamp) : `${step.tool} · ${shortDate(step.timestamp)}`;
				const line = `${theme.fg("accent2", id)}  ${theme.fg("text", step.displayPath)}  ${action}  ${theme.fg("dim", detail)}`;
				for (const row of wrapText(line, Math.max(1, safeWidth - 4))) out.push(cardRow(row, safeWidth, "surface"));
				if (step.proof) {
					const token = step.proof.passed ? "success" : "error";
					const proofLine = `     proof: ${step.proof.command} -> exit ${step.proof.exitCode} (${step.proof.passed ? "passed" : "failed"})`;
					for (const row of wrapText(theme.fg(token, proofLine), Math.max(1, safeWidth - 4)))
						out.push(cardRow(row, safeWidth, "surface"));
				}
			}
			out.push(cardRow("", safeWidth, "surface"));
			addRows(
				out,
				width,
				"/rewind <step> or /rewind last <n> restores files and commits; your own edits stay, and a backup ref is kept.",
				"dim",
			);
		}
		// biome-ignore lint/suspicious/noFocusedTests: fit is the text clipping helper from grid.ts, not a focused test.
		const row = cardRow(fit(theme.fg("dim", "type a step number, or esc"), safeWidth - 4), safeWidth, "surface");
		out.push(row);
		return finish(out, width);
	}
}

/** `/race`: two isolated contenders, changes, check status, proof, time and cost. */
export class AurelRaceCard implements Component, Focusable {
	readonly aurelWideCard = true;
	focused = false;
	private readonly result: RaceRunResult;
	private readonly onSelect?: (winner: "A" | "B" | undefined) => void;

	constructor(result: RaceRunResult, options: { onSelect?: (winner: "A" | "B" | undefined) => void } = {}) {
		this.result = result;
		this.onSelect = options.onSelect;
	}

	invalidate(): void {}

	handleInput(data: string): void {
		if (!this.onSelect) return;
		if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c") || matchesKey(data, "enter")) {
			this.onSelect(undefined);
			return;
		}
		const key = data.toLowerCase();
		if (key === "a" || key === "1") this.onSelect("A");
		else if (key === "b" || key === "2") this.onSelect("B");
	}

	render(width: number): readonly string[] {
		const safeWidth = Math.max(8, Math.floor(width)) - RAIL_WIDTH;
		const inner = Math.max(1, safeWidth - 4);
		const header = this.result.winner
			? `winner ${this.result.winner}`
			: this.result.bothFailed
				? "both failed"
				: "pick winner";
		const out = cardShell("race", header, width);
		addRows(out, width, this.result.task, "text");
		if (this.result.verifyCommand) addRows(out, width, `check: ${this.result.verifyCommand}`, "dim");
		out.push(cardRow("", safeWidth, "surface"));
		for (const contender of this.result.contenders) {
			const isWinner = this.result.winner === contender.id;
			const statusToken =
				contender.testStatus === "passed" ? "success" : contender.testStatus === "failed" ? "error" : "warning";
			const title = `${isWinner ? theme.fg("accent", "★ ") : ""}${theme.fg("accent", theme.bold(contender.id))}  ${theme.fg("text", `${contender.model.provider}/${contender.model.id}`)}  ${badge(contender.testStatus, statusToken)}`;
			for (const row of wrapText(title, inner)) out.push(cardRow(row, safeWidth, "surface"));
			const meta = `${contender.label} · ${(contender.durationMs / 1000).toFixed(1)}s · ${contender.cost !== undefined ? `$${contender.cost.toFixed(2)}` : "cost unknown"}`;
			for (const row of wrapText(theme.fg("dim", `  ${meta}`), inner)) out.push(cardRow(row, safeWidth, "surface"));
			if (contender.error) {
				for (const row of wrapText(
					theme.fg("error", `  error: ${contender.error.replace(/\s+/g, " ").slice(0, 160)}`),
					inner,
				))
					out.push(cardRow(row, safeWidth, "surface"));
				continue;
			}
			const changed = [
				...contender.changes.added.map((path) => `+${path}`),
				...contender.changes.modified.map((path) => `~${path}`),
				...contender.changes.deleted.map((path) => `-${path}`),
			];
			for (const row of wrapText(
				theme.fg("muted", `  changes: ${changed.length > 0 ? changed.join(", ") : "none"}`),
				inner,
			))
				out.push(cardRow(row, safeWidth, "surface"));
			for (const row of wrapText(
				theme.fg("dim", `  proof: ${contender.proof.replace(/\s+/g, " ").slice(0, 160)}`),
				inner,
			))
				out.push(cardRow(row, safeWidth, "surface"));
			out.push(cardRow("", safeWidth, "surface"));
		}
		if (this.result.winnerReason)
			addRows(out, width, `why: ${this.result.winnerReason}`, this.result.bothFailed ? "warning" : "muted");
		if (this.result.winner) {
			addRows(
				out,
				width,
				`kept ${this.result.winner} copy${this.result.loserDropped ? "; loser copy dropped" : ""}${this.result.keptCopyDir ? `: ${this.result.keptCopyDir}` : ""}`,
				"muted",
			);
		} else if (this.result.bothFailed) {
			for (const contender of this.result.contenders)
				addRows(out, width, `kept ${contender.id}: ${contender.copyDir}`, "dim");
		} else {
			addRows(out, width, "[a] keep A · [b] keep B · esc keeps both copies", "dim");
		}
		return finish(out, width);
	}
}

export type UpdateCardState = "available" | "up-to-date" | "offline" | "error" | "installing" | "installed";

export interface AurelUpdateCardOptions {
	state: UpdateCardState;
	currentVersion: string;
	release?: { version: string; note?: string };
	message?: string;
	onDecision?: (install: boolean) => void;
}

/** `/update` and the quiet update prompt: one short line, then wait for yes. */
export class AurelUpdateCard implements Component, Focusable {
	readonly aurelWideCard = true;
	focused = false;
	private readonly options: AurelUpdateCardOptions;

	constructor(options: AurelUpdateCardOptions) {
		this.options = options;
	}

	invalidate(): void {}

	handleInput(data: string): void {
		if (this.options.state !== "available" || !this.options.onDecision) return;
		if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) {
			this.options.onDecision(false);
			return;
		}
		const key = data.toLowerCase();
		if (key === "n") this.options.onDecision(false);
		else if (matchesKey(data, "enter") || key === "y") this.options.onDecision(true);
	}

	render(width: number): readonly string[] {
		const { state, currentVersion, release, message } = this.options;
		const right =
			state === "available" && release
				? `v${release.version} available`
				: state === "up-to-date"
					? "up to date"
					: state === "offline"
						? "offline"
						: state === "error"
							? "check failed"
							: state === "installing"
								? "installing"
								: "updated";
		const safeWidth = Math.max(8, Math.floor(width)) - RAIL_WIDTH;
		const out = cardShell("update", right, width);
		if (state === "available" && release) {
			const note = release.note?.trim() || "bug fixes and small improvements";
			const line = `${badge("new", "warning")} ${theme.bold(theme.fg("text", `v${release.version}`))} ${theme.fg("muted", `· ${note}`)}`;
			for (const row of wrapText(line, Math.max(1, safeWidth - 4))) out.push(cardRow(row, safeWidth, "surface"));
			addRows(out, width, `installed: v${currentVersion}`, "dim");
			addRows(out, width, "download is verified against SHA256SUMS before install.", "dim");
			out.push(cardRow("", safeWidth, "surface"));
			addRows(out, width, "[y] install and restart · [esc] not now", "muted");
		} else if (state === "up-to-date") {
			addRows(out, width, `v${currentVersion} is the latest version.`, "success");
		} else if (state === "offline") {
			addRows(out, width, "you are offline. could not check for updates.", "warning");
		} else if (state === "error") {
			addRows(out, width, message ?? "could not check for updates.", "error");
		} else if (state === "installing") {
			addRows(out, width, message ?? `installing v${release?.version ?? ""} and restarting…`, "warning");
		} else {
			addRows(out, width, message ?? `updated to v${release?.version ?? currentVersion}. restarting…`, "success");
		}
		return finish(out, width);
	}
}

/** `/proof`: last recorded command result and changed file:line. */
export class AurelProofCard implements Component {
	readonly aurelWideCard = true;
	private readonly record: ProofRecord | undefined;

	constructor(record: ProofRecord | undefined) {
		this.record = record;
	}

	invalidate(): void {}

	render(width: number): readonly string[] {
		const verified = Boolean(this.record?.status === "verified" && this.record?.command);
		const out = cardShell("proof", verified ? "verified" : "unverified", width);
		if (!this.record || !this.record.command) {
			addRows(
				out,
				width,
				this.record?.note ?? "no command has been run for this project yet. the task is unverified.",
				"warning",
			);
		} else {
			addRows(
				out,
				width,
				`command: ${this.record.command}${this.record.commandExit !== undefined ? `  (exit ${this.record.commandExit})` : ""}`,
				"text",
			);
			addRows(
				out,
				width,
				`result: ${(this.record.commandResult ?? "(no output)").replace(/\s+/g, " ").slice(0, 300)}`,
				this.record.status === "verified" ? "success" : "warning",
			);
			addRows(
				out,
				width,
				`file: ${this.record.file ? `${this.record.file}${this.record.line ? `:${this.record.line}` : ""}` : "none changed"}`,
				"accent2",
			);
			if (this.record.verdict) addRows(out, width, `verdict: ${this.record.verdict}`, "muted");
			if (this.record.note) addRows(out, width, `note: ${this.record.note}`, "warning");
			addRows(out, width, `saved ${shortDate(this.record.updatedAt)} · ${this.record.status}`, "dim");
		}
		return finish(out, width);
	}
}
