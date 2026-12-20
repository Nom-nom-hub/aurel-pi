/** Approval card shown in place of the prompt card until answered. */
import { type Component, type Focusable, matchesKey, visibleWidth } from "@earendil-works/pi-tui";
import type { ApprovalChoice } from "../../../aurel/approval.ts";
import { cut, fit, wrapText } from "./grid.ts";
import { APPROVAL_STRINGS } from "./strings/approval.ts";
import { theme } from "../theme/theme.ts";

export interface AurelApprovalCardOptions {
	/** One plain line describing what the action does. */
	action: string;
	/** Exact file target or shell command, shown under the action line. */
	target: string;
	selectedIndex?: number;
	onSelect?: (choice: ApprovalChoice) => void;
	onCancel?: () => void;
}

const CHOICES: ReadonlyArray<{ label: string; value: ApprovalChoice }> = [
	{ label: APPROVAL_STRINGS.choices.allowOnce, value: "allow-once" },
	{ label: APPROVAL_STRINGS.choices.allowSession, value: "allow-session" },
	{ label: APPROVAL_STRINGS.choices.deny, value: "deny" },
];

export class AurelApprovalCard implements Component, Focusable {
	readonly aurelWideCard = true;
	focused = false;
	private readonly action: string;
	private readonly target: string;
	private selectedIndex: number;
	private readonly onSelect?: (choice: ApprovalChoice) => void;
	private readonly onCancel?: () => void;
	private answered = false;

	constructor(options: AurelApprovalCardOptions) {
		this.action = options.action;
		this.target = options.target;
		this.selectedIndex = Math.max(0, Math.min(options.selectedIndex ?? 0, CHOICES.length - 1));
		this.onSelect = options.onSelect;
		this.onCancel = options.onCancel;
	}

	invalidate(): void {}

	private choose(choice: ApprovalChoice): void {
		if (this.answered) return;
		this.answered = true;
		if (this.onSelect) this.onSelect(choice);
		else this.onCancel?.();
	}

	handleInput(data: string): void {
		if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) {
			this.choose("deny");
			return;
		}
		if (data === "1") {
			this.choose("allow-once");
			return;
		}
		if (data === "2") {
			this.choose("allow-session");
			return;
		}
		if (data === "3") {
			this.choose("deny");
			return;
		}
		if (matchesKey(data, "up") || matchesKey(data, "left")) {
			this.selectedIndex = (this.selectedIndex - 1 + CHOICES.length) % CHOICES.length;
			return;
		}
		if (matchesKey(data, "down") || matchesKey(data, "right") || data === "\t") {
			this.selectedIndex = (this.selectedIndex + 1) % CHOICES.length;
			return;
		}
		if (matchesKey(data, "enter")) {
			const choice = CHOICES[this.selectedIndex];
			if (choice) this.choose(choice.value);
		}
	}

	private frameStyle(token: Parameters<typeof theme.fg>[0]): (text: string) => string {
		return (text) => theme.bg("surface", theme.fg(token, text));
	}

	render(width: number): readonly string[] {
		const safeWidth = Math.max(8, Math.floor(width));
		const inner = safeWidth - 2;
		const content = Math.max(1, inner - 2);
		const corner = this.frameStyle("borderStrong");
		const edge = (text: string) => `${corner("│")}${theme.bg("surface", fit(text, inner))}${corner("│")}`;
		const out: string[] = [];

		const title = `${corner("─ ")}${theme.bg("surface", theme.bold(theme.fg("accent", APPROVAL_STRINGS.title)))}${corner(" ")}`;
		const titleRest = corner("─".repeat(Math.max(0, inner - visibleWidth(title))));
		out.push(`${corner("┌")}${title}${titleRest}${corner("┐")}`);
		// One blank row inside the frame after the title rule.
		out.push(edge(""));

		out.push(edge(` ${theme.fg("dim", cut(this.action, content))}`));
		for (const line of wrapText(theme.fg("text", this.target), content)) {
			out.push(edge(` ${line}`));
		}
		// The choices start two rows below the target line.
		out.push(edge(""));

		for (let index = 0; index < CHOICES.length; index++) {
			const choice = CHOICES[index]!;
			if (index === this.selectedIndex) {
				const selected = fit(`  ${theme.bold(theme.fg("accent", choice.label))}`, inner);
				out.push(`${corner("│")}${theme.bg("selectedBg", selected)}${corner("│")}`);
			} else {
				out.push(edge(`  ${theme.fg("text", choice.label)}`));
			}
		}

		// One blank row inside the frame before the bottom edge.
		out.push(edge(""));
		const status = ` ${theme.fg("accent2", APPROVAL_STRINGS.waiting)} ${theme.fg("dim", "·")} ${theme.fg("muted", APPROVAL_STRINGS.hint)} `;
		const statusWidth = visibleWidth(status);
		const bottomInner =
			statusWidth >= inner ? fit(status, inner) : `${status}${corner("─".repeat(Math.max(0, inner - statusWidth)))}`;
		out.push(`${corner("└")}${bottomInner}${corner("┘")}`);
		return out;
	}
}
