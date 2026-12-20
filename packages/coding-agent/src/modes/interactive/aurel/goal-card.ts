/** Goal builder cards: plan and morning report, in the ember window language. */
import type { Component } from "@earendil-works/pi-tui";
import type { GoalReport } from "../../../aurel/goal.ts";
import { theme } from "../theme/theme.ts";
import { cardBottom, cardRow, RAIL_WIDTH, titledBorder, wrapText } from "./grid.ts";
import { GOAL_STRINGS } from "./strings/goal.ts";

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

/** `/goal <text>` before the run: goal, plan, check command and caps. */
export class AurelGoalPlanCard implements Component {
	readonly aurelWideCard = true;
	private readonly goal: string;
	private readonly steps: readonly string[];
	private readonly verifyCommand: string;
	private readonly caps: string;

	constructor(goal: string, steps: readonly string[], verifyCommand: string, caps: string) {
		this.goal = goal;
		this.steps = steps;
		this.verifyCommand = verifyCommand;
		this.caps = caps;
	}

	invalidate(): void {}

	render(width: number): readonly string[] {
		const safeWidth = Math.max(8, Math.floor(width)) - RAIL_WIDTH;
		const out: string[] = [
			titledBorder({
				title: theme.fg("accent", theme.bold(GOAL_STRINGS.title)),
				right: theme.fg("dim", this.caps),
				width: safeWidth,
				border: "borderStrong",
				bg: "surface",
			}),
		];
		addRows(out, width, this.goal, "text");
		addRows(out, width, `check: ${this.verifyCommand}`, "dim");
		out.push(cardRow("", safeWidth, "surface"));
		for (const [index, step] of this.steps.entries()) addRows(out, width, `${index + 1}. ${step}`);
		return finish(out, width);
	}
}

/** `/goal` result: done, failed and left steps plus the report path. */
export class AurelGoalCard implements Component {
	readonly aurelWideCard = true;
	private readonly report: GoalReport;

	constructor(report: GoalReport) {
		this.report = report;
	}

	invalidate(): void {}

	render(width: number): readonly string[] {
		const safeWidth = Math.max(8, Math.floor(width)) - RAIL_WIDTH;
		const stopped = this.report.status === "stopped";
		const right = stopped ? (this.report.stopReason ?? GOAL_STRINGS.stopped) : GOAL_STRINGS.done;
		const out: string[] = [
			titledBorder({
				title: theme.fg("accent", theme.bold(GOAL_STRINGS.title)),
				right: theme.fg(stopped ? "warning" : "success", right),
				width: safeWidth,
				border: "borderStrong",
				bg: "surface",
			}),
		];
		addRows(out, width, this.report.goal, "text");
		addRows(out, width, `check: ${this.report.verifyCommand}`, "dim");
		addRows(
			out,
			width,
			GOAL_STRINGS.usage(
				this.report.stepsDone.length,
				Math.round(this.report.usage.minutes),
				this.report.usage.tokens,
				`$${this.report.usage.cost.toFixed(2)}`,
			),
			"dim",
		);
		out.push(cardRow("", safeWidth, "surface"));

		addRows(out, width, `${GOAL_STRINGS.done} (${this.report.stepsDone.length})`, "muted");
		if (this.report.stepsDone.length === 0) addRows(out, width, GOAL_STRINGS.none, "dim");
		for (const step of this.report.stepsDone) {
			addRows(out, width, `${theme.fg("success", "✓")} ${step.step}`, "text");
			const last = step.proofs[step.proofs.length - 1];
			if (last) {
				addRows(
					out,
					width,
					`   ${GOAL_STRINGS.proof}: ${last.command} · exit ${last.exitCode} · ${last.passed ? "passed" : "failed"}`,
					"dim",
				);
			}
			if (step.commit) addRows(out, width, `   commit ${step.commit.slice(0, 10)}`, "dim");
		}

		if (this.report.failed.length > 0) {
			out.push(cardRow("", safeWidth, "surface"));
			addRows(out, width, `${GOAL_STRINGS.failed} (${this.report.failed.length})`, "muted");
			for (const step of this.report.failed) {
				addRows(out, width, `${theme.fg("error", "×")} ${step.step}`, "text");
				const last = step.proofs[step.proofs.length - 1];
				if (last)
					addRows(out, width, `   ${last.command} · ${last.output.replace(/\s+/g, " ").slice(0, 120)}`, "dim");
				if (step.reason) addRows(out, width, `   ${step.reason}`, "dim");
			}
		}

		if (this.report.left.length > 0) {
			out.push(cardRow("", safeWidth, "surface"));
			addRows(out, width, `${GOAL_STRINGS.left} (${this.report.left.length})`, "muted");
			for (const step of this.report.left) addRows(out, width, `- ${step}`, "dim");
		}

		out.push(cardRow("", safeWidth, "surface"));
		addRows(out, width, GOAL_STRINGS.report(this.report.reportPath), "dim");
		return finish(out, width);
	}
}
