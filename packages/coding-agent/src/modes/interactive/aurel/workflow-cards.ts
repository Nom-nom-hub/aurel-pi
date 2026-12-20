/** AUREL workflow cards: scope, plan, and independent verification verdict. */
import type { Component } from "@earendil-works/pi-tui";
import { cardBottom, cardRow, fit, RAIL_WIDTH, titledBorder, wrapText } from "./grid.ts";
import { theme } from "../theme/theme.ts";
import type { TaskPlan, TaskScope, VerificationVerdict } from "../../../aurel/workflow.ts";

function railPrefix(): string {
	return theme.fg("accent2", "▌ ");
}

function borderFor(kind: "scope" | "plan" | "verify"): "border" | "borderStrong" {
	return kind === "verify" ? "borderStrong" : "border";
}

function line(text: string, width: number, token: Parameters<typeof theme.fg>[0] = "text"): string[] {
	return wrapText(theme.fg(token, text), Math.max(1, width - 4));
}

/** Scope card: objective, in-scope files, out-of-scope note, acceptance criteria. */
export class AurelScopeCard implements Component {
	private readonly scope: TaskScope;

	constructor(scope: TaskScope) {
		this.scope = scope;
	}

	invalidate(): void {}

	render(width: number): readonly string[] {
		const safeWidth = Math.max(8, Math.floor(width)) - RAIL_WIDTH;
		const out: string[] = [];
		out.push(
			titledBorder({
				title: theme.fg("accent", theme.bold("scope")),
				right: theme.fg("dim", `${this.scope.criteria.length} criteria`),
				width: safeWidth,
				border: borderFor("scope"),
				bg: "surface",
			}),
		);
		const row = (text: string) => out.push(cardRow(text, safeWidth, "surface"));
		for (const text of line(this.scope.objective, safeWidth, "text")) row(text);
		row("");
		row(theme.fg("muted", "in scope"));
		for (const file of this.scope.inScope) {
			for (const text of line(`- ${file}`, safeWidth, "accent2")) row(text);
		}
		row("");
		row(theme.fg("muted", "out of scope"));
		for (const text of line(this.scope.outOfScope || "none stated", safeWidth, "dim")) row(text);
		row("");
		row(theme.fg("muted", "acceptance criteria"));
		if (this.scope.commandSource) {
			for (const text of line(`proving commands from ${this.scope.commandSource}`, safeWidth, "dim")) row(text);
		}
		for (const criterion of this.scope.criteria) {
			for (const text of line(`${criterion.id}  ${criterion.statement}`, safeWidth, "text")) row(text);
			const check = criterion.command ? `check: ${criterion.command}` : "check: file evidence only";
			for (const text of line(`    ${check}`, safeWidth, "dim")) row(text);
		}
		out.push(cardBottom(safeWidth, borderFor("scope"), "surface"));
		const prefix = railPrefix();
		return out.map((line) => `${prefix}${line}`);
	}
}

/** Plan card: ordered steps, each mapped to the criteria it advances. */
export class AurelPlanCard implements Component {
	private readonly plan: TaskPlan;

	constructor(plan: TaskPlan) {
		this.plan = plan;
	}

	invalidate(): void {}

	render(width: number): readonly string[] {
		const safeWidth = Math.max(8, Math.floor(width)) - RAIL_WIDTH;
		const inner = Math.max(1, safeWidth - 4);
		const out: string[] = [];
		void inner;
		out.push(
			titledBorder({
				title: theme.fg("accent", theme.bold("plan")),
				right: theme.fg("dim", `${this.plan.steps.length} steps`),
				width: safeWidth,
				border: borderFor("plan"),
				bg: "surface",
			}),
		);
		for (let index = 0; index < this.plan.steps.length; index++) {
			const step = this.plan.steps[index];
			const rows = wrapText(theme.fg("text", `${index + 1}. ${step.step}`), inner);
			for (const text of rows) out.push(cardRow(text, safeWidth, "surface"));
			out.push(cardRow(theme.fg("dim", `   advances ${step.criteria.join(", ")}`), safeWidth, "surface"));
		}
		out.push(cardBottom(safeWidth, borderFor("plan"), "surface"));
		const prefix = railPrefix();
		return out.map((line) => `${prefix}${line}`);
	}
}

function verdictToken(verdict: VerificationVerdict["verdict"]): "success" | "error" | "warning" {
	if (verdict === "VERIFIED") return "success";
	if (verdict === "FAILED") return "error";
	return "warning";
}

function criterionMark(result: "PASS" | "FAIL" | "MISSING"): { glyph: string; token: "success" | "error" | "warning" } {
	if (result === "PASS") return { glyph: "✓", token: "success" };
	if (result === "FAIL") return { glyph: "×", token: "error" };
	return { glyph: "?", token: "warning" };
}

/** Short UTC time for the verify card footer. */
export function formatVerificationTime(timestamp?: string): string | undefined {
	if (!timestamp) return undefined;
	const date = new Date(timestamp);
	if (Number.isNaN(date.getTime())) return undefined;
	const pad = (value: number) => String(value).padStart(2, "0");
	return `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())} UTC`;
}

function verdictCount(verdict: VerificationVerdict): string {
	const total = verdict.criteria.length;
	const passed = verdict.criteria.filter((criterion) => criterion.result === "PASS").length;
	if (total > 0 && passed === total) return `${passed}/${total} passed`;
	return `${total - passed} of ${total} failed`;
}

/** Verify card: verdict badge, criterion rows with marks and dim evidence, gaps. */
export class AurelVerifyCard implements Component {
	readonly aurelWideCard = true;
	private readonly verdict: VerificationVerdict;
	private readonly commands: readonly string[];

	constructor(verdict: VerificationVerdict, options: { commands?: readonly string[] } = {}) {
		this.verdict = verdict;
		this.commands = options.commands ?? verdict.commands ?? [];
	}

	invalidate(): void {}

	render(width: number): readonly string[] {
		const safeWidth = Math.max(8, Math.floor(width)) - RAIL_WIDTH;
		const inner = Math.max(1, safeWidth - 4);
		const out: string[] = [];
		const badgeColor = verdictToken(this.verdict.verdict);
		const badge = theme.bg(badgeColor === "success" ? "toolSuccessBg" : badgeColor === "error" ? "toolErrorBg" : "selectedBg", theme.bold(theme.fg(badgeColor, ` ${this.verdict.verdict} `)));
		out.push(
			titledBorder({
				title: `${theme.fg("accent", theme.bold("verify"))}  ${badge}`,
				right: theme.fg("dim", verdictCount(this.verdict)),
				width: safeWidth,
				border: borderFor("verify"),
				bg: "surface",
			}),
		);
		const row = (text: string) => out.push(cardRow(text, safeWidth, "surface"));
		for (const criterion of this.verdict.criteria) {
			const mark = criterionMark(criterion.result);
			const markText = theme.fg(mark.token, `${mark.glyph} ${criterion.result}`);
			const statement = criterion.statement ?? criterion.id;
			const left = `${theme.bold(theme.fg("text", criterion.id))}  ${theme.fg("text", statement)}`;
			const rows = wrapText(left, Math.max(1, inner - 12));
			row(fit(`${markText}  ${rows[0] ?? ""}`, inner + 2));
			for (const extra of rows.slice(1)) row(fit(`      ${extra}`, inner + 2));
			for (const evidence of wrapText(theme.fg("dim", criterion.evidence), Math.max(1, inner - 6))) {
				row(`      ${evidence}`);
			}
		}
		const time = formatVerificationTime(this.verdict.timestamp);
		if (time || this.commands.length > 0) {
			const timePart = time ? `${this.verdict.verdict === "VERIFIED" ? "passed at" : "checked at"} ${time}` : undefined;
			const commandPart = this.commands.length > 0 ? `check: ${this.commands.join("; ")}` : "check: none declared";
			row(theme.fg("dim", fit([timePart, commandPart].filter(Boolean).join(" · "), inner + 2)));
		}
		if (this.verdict.gaps.length > 0) {
			row("");
			row(theme.fg("muted", "gaps"));
			for (const gap of this.verdict.gaps) {
				for (const text of wrapText(theme.fg("warning", `- ${gap}`), Math.max(1, inner - 2))) row(text);
			}
		}
		out.push(cardBottom(safeWidth, borderFor("verify"), "surface"));
		const prefix = railPrefix();
		return out.map((line) => `${prefix}${line}`);
	}
}
