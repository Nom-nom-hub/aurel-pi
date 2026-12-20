/** Prompt card with the status strip embedded in its bottom border. */
import { type Component, CURSOR_MARKER, visibleWidth } from "@earendil-works/pi-tui";
import { fit, fillRow, ruleRow } from "./grid.ts";
import { COMMON_STRINGS } from "./strings/common.ts";
import { PROMPT_STRINGS } from "./strings/prompt.ts";
import { RAIL_STRINGS } from "./strings/rail.ts";
import { theme } from "../theme/theme.ts";
import type { AurelRailState } from "./rail.ts";
import type { VerificationState } from "../../../aurel/workflow.ts";

export interface AurelPromptData {
	state: AurelRailState;
	themeName: string;
	sessionName: string;
	contextPercent: number | null;
	verification?: VerificationState;
	busyElapsed?: string;
	spinnerFrame?: number;
	setupNeeded?: boolean;
	maskInput?: boolean;
	placeholder?: string;
}

export interface AurelPromptCardOptions {
	text?: string;
	focused?: boolean;
	placeholder?: string;
	data: () => AurelPromptData;
	/** Optional pre-rendered inner lines (for example from the real editor). */
	inputLines?: (width: number) => readonly string[];
}

function padCell(text: string, width: number, bg: "surface" = "surface"): string {
	return fillRow(text, width, bg);
}

/** Five-row prompt card for one input line; grows upward for more lines. */
export class AurelPromptCard implements Component {
	private text: string;
	private focused: boolean;
	private readonly placeholder: string;
	private readonly data: () => AurelPromptData;
	private readonly inputLines?: (width: number) => readonly string[];

	constructor(options: AurelPromptCardOptions) {
		this.text = options.text ?? "";
		this.focused = options.focused ?? false;
		this.placeholder = options.placeholder ?? PROMPT_STRINGS.placeholder;
		this.data = options.data;
		this.inputLines = options.inputLines;
	}

	setText(text: string): void {
		this.text = text;
	}

	setFocused(focused: boolean): void {
		this.focused = focused;
	}

	invalidate(): void {}

	render(width: number): readonly string[] {
		const safeWidth = Math.max(2, Math.floor(width));
		const innerWidth = Math.max(1, safeWidth - 2);
		const input = this.renderInput(innerWidth);
		const corner = (text: string) => theme.bg("surface", theme.fg("borderStrong", text));
		const edge = corner("│");
		const out: string[] = [];
		// Row 1: top border with corners.
		out.push(`${corner("┌")}${theme.bg("surface", theme.fg("borderStrong", "─".repeat(innerWidth)))}${corner("┐")}`);
		// Row 2: blank padding row inside the frame.
		out.push(`${edge}${fillRow("", innerWidth, "surface")}${edge}`);
		// Row 3..3+n: input lines inside the frame.
		for (const line of input) out.push(`${edge}${fit(line, innerWidth)}${edge}`);
		// Row 4: blank padding row inside the frame.
		out.push(`${edge}${fillRow("", innerWidth, "surface")}${edge}`);
		// Row 5: bottom border with corners and the status strip embedded.
		out.push(`${corner("└")}${this.renderStatusBorder(innerWidth)}${corner("┘")}`);
		return out;
	}

	private renderInput(width: number): string[] {
		if (this.inputLines) {
			const lines = this.inputLines(width);
			if (lines.length > 0) return lines.map((line) => fillRow(line, width, "surface"));
		}
		const marker = PROMPT_STRINGS.promptMark;
		const prefix = ` ${theme.fg("accent", theme.bold(marker))}`;
		const cursorCell = this.focused ? CURSOR_MARKER : "";
		const masked = this.data().maskInput ? this.text.replace(/[^\r\n]/g, "•") : this.text;
		const rawLines = masked.length === 0 ? [""] : masked.replace(/\r\n/g, "\n").split("\n");
		return rawLines.map((line, index) => {
			if (index === 0) {
				if (line.length === 0) {
					const placeholder = theme.fg("dim", fit(this.placeholder, Math.max(0, width - 4)));
					return padCell(`${prefix}${cursorCell} ${placeholder}`, width);
				}
				return padCell(`${prefix}${cursorCell} ${theme.fg("text", line)}`, width);
			}
			const continuation = `   ${line}`;
			const markerLine = index === rawLines.length - 1 && this.focused ? `${continuation}${CURSOR_MARKER}` : continuation;
			return padCell(markerLine, width);
		});
	}

	private renderStatusBorder(width: number): string {
		const data = this.data();
		// Width is the inner width; corners are added by the caller.
		const dot = theme.fg("dim", ` ${COMMON_STRINGS.dot} `);
		const busy = data.state === "working" || data.state === "thinking";
		const stateWord = data.setupNeeded
			? theme.fg("warning", COMMON_STRINGS.status.setupNeeded)
			: busy
				? (() => {
						const frames = PROMPT_STRINGS.spinnerFrames;
						const frame = frames[Math.abs(data.spinnerFrame ?? 0) % frames.length] ?? frames[0];
						const elapsed = data.busyElapsed ?? "0:00";
						return theme.fg("accent", `${frame} ${COMMON_STRINGS.status[data.state]} ${elapsed}`);
					})()
				: theme.fg(data.state === "error" ? "error" : data.state === "done" ? "success" : "accent2", COMMON_STRINGS.status[data.state]);
		const percent = data.contextPercent === null ? "--" : `${Math.max(0, Math.min(100, Math.round(data.contextPercent)))}%`;
		const themeName = theme.fg("accent", data.themeName);
		const session = theme.fg("muted", data.sessionName);
		const verification = data.verification ?? "unverified";
		const verificationToken = verification === "verified" ? "success" : verification === "stale" ? "warning" : "muted";
		const verificationWord = theme.fg(verificationToken, verification);
		const ctx = theme.fg("muted", `${RAIL_STRINGS.contextPrefix} ${percent}`);
		const help = theme.fg("dim", RAIL_STRINGS.help);
		const status = ` ${stateWord}${dot}${themeName}${dot}${session}${dot}${verificationWord}${dot}${ctx}${dot}${help} `;
		const statusWidth = visibleWidth(status);
		if (statusWidth >= width) return padCell(fit(status, width), width);
		const left = theme.fg("borderStrong", "─");
		const right = theme.fg("borderStrong", "─".repeat(Math.max(0, width - statusWidth - 1)));
		return fillRow(`${left}${status}${right}`, width, "surface");
	}
}
