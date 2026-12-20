/** One card style for permission asks, plan proposals and confirmations. */
import { type Component, type Focusable, matchesKey, visibleWidth } from "@earendil-works/pi-tui";
import { cardBottom, cardRow, fit, titledBorder, wrapText } from "./grid.ts";
import { DIALOG_STRINGS } from "./strings/dialogs.ts";
import { theme } from "../theme/theme.ts";

export type AurelDialogKind = "permission" | "plan" | "confirm";

export interface AurelDialogCardOptions {
	kind: AurelDialogKind;
	title?: string;
	body: string;
	choices: string[];
	selectedIndex?: number;
	onSelect?: (choice: string, index: number) => void;
	onCancel?: () => void;
}

/** Filled surface card with a title row, body and bordered choice buttons. */
export class AurelDialogCard implements Component, Focusable {
	focused = false;
	private readonly kind: AurelDialogKind;
	private readonly title: string;
	private readonly body: string;
	private readonly choices: string[];
	private selectedIndex: number;
	private readonly onSelect?: (choice: string, index: number) => void;
	private readonly onCancel?: () => void;

	constructor(options: AurelDialogCardOptions) {
		this.kind = options.kind;
		this.title = options.title ?? DIALOG_STRINGS.titles[options.kind];
		this.body = options.body;
		this.choices = options.choices;
		this.selectedIndex = Math.max(0, Math.min(options.selectedIndex ?? 0, Math.max(0, options.choices.length - 1)));
		this.onSelect = options.onSelect;
		this.onCancel = options.onCancel;
	}

	invalidate(): void {}

	handleInput(data: string): void {
		if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) {
			const denyIndex = this.choices.findIndex((choice) => choice.startsWith("deny") || choice.startsWith("no"));
			const index = denyIndex === -1 ? this.choices.length - 1 : denyIndex;
			const choice = this.choices[index];
			if (choice) {
				this.onSelect?.(choice, index);
				this.onCancel?.();
			}
			return;
		}
		if (matchesKey(data, "left") || matchesKey(data, "up")) {
			this.selectedIndex = (this.selectedIndex - 1 + this.choices.length) % Math.max(1, this.choices.length);
			return;
		}
		if (matchesKey(data, "right") || matchesKey(data, "down") || data === "\t") {
			this.selectedIndex = (this.selectedIndex + 1) % Math.max(1, this.choices.length);
			return;
		}
		if (matchesKey(data, "enter")) {
			const choice = this.choices[this.selectedIndex];
			if (choice) this.onSelect?.(choice, this.selectedIndex);
		}
	}

	render(width: number): readonly string[] {
		const safeWidth = Math.max(8, Math.floor(width));
		const out: string[] = [];
		out.push(titledBorder({ title: theme.fg("muted", this.title), width: safeWidth, border: "borderStrong", bg: "surface" }));
		for (const line of wrapText(theme.fg("text", this.body), Math.max(1, safeWidth - 4))) {
			out.push(cardRow(line, safeWidth, "surface"));
		}
		// One blank padding row, then the choice buttons.
		out.push(cardRow("", safeWidth, "surface"));
		out.push(cardRow(this.renderButtons(safeWidth - 2), safeWidth, "surface"));
		out.push(cardBottom(safeWidth, "borderStrong", "surface"));
		return out;
	}

	private renderButtons(inner: number): string {
		const rendered = this.choices.map((choice, index) => this.renderButton(choice, index === this.selectedIndex));
		const row = rendered.join(theme.fg("dim", " "));
		const truncated = visibleWidth(row) > inner ? fit(row, inner) : row;
		return truncated;
	}

	private renderButton(label: string, selected: boolean): string {
		const text = ` ${label} `;
		if (selected) {
			return theme.bg("selectedBg", `${theme.fg("accent", "│")}${theme.fg("accent", theme.bold(text))}${theme.fg("accent", "│")}`);
		}
		return `${theme.fg("borderStrong", "│")}${theme.bg("surface2", theme.fg("muted", text))}${theme.fg("borderStrong", "│")}`;
	}
}

/** Permission ask card with allow and deny (esc) buttons. */
export function createPermissionCard(tool: string, detail: string): AurelDialogCard {
	return new AurelDialogCard({
		kind: "permission",
		title: `${DIALOG_STRINGS.titles.permission} ${theme.fg("dim", "·")} ${DIALOG_STRINGS.permissionPrompt(tool)}`,
		body: DIALOG_STRINGS.permissionBody(detail),
		choices: [DIALOG_STRINGS.choices.allow, DIALOG_STRINGS.choices.denyEsc],
	});
}

/** Plan proposal card with start and deny (esc) buttons. */
export function createPlanCard(plan: string): AurelDialogCard {
	return new AurelDialogCard({
		kind: "plan",
		body: `${DIALOG_STRINGS.planBody}\n\n${plan}`,
		choices: [DIALOG_STRINGS.choices.start, DIALOG_STRINGS.choices.denyEsc],
	});
}
