/** Floating panel used for the slash menu and all pickers. */
import { type Component, type Focusable, matchesKey, visibleWidth } from "@earendil-works/pi-tui";
import { cut, fit, splitRow } from "./grid.ts";
import { MENU_STRINGS } from "./strings/menu.ts";
import { theme } from "../theme/theme.ts";

export interface AurelPanelItem {
	name: string;
	description?: string;
	hint?: string;
	/** Optional group heading rendered above the first item of the group. */
	group?: string;
}

export interface AurelPanelOptions {
	title: string;
	items: AurelPanelItem[];
	selectedIndex?: number;
	maxVisible?: number;
	onSelect?: (item: AurelPanelItem, index: number) => void;
	onCancel?: () => void;
	onSelectionChange?: (index: number) => void;
}

/** Filled surface panel with a filled title row, selection fill and scroll indicators. */
export class AurelPanel implements Component, Focusable {
	focused = false;
	private readonly title: string;
	private readonly items: AurelPanelItem[];
	private selectedIndex: number;
	private readonly maxVisible: number;
	private readonly onSelect?: (item: AurelPanelItem, index: number) => void;
	private readonly onCancel?: () => void;
	private readonly onSelectionChange?: (index: number) => void;

	constructor(options: AurelPanelOptions) {
		this.title = options.title;
		this.items = options.items;
		this.selectedIndex = Math.max(0, Math.min(options.selectedIndex ?? 0, Math.max(0, options.items.length - 1)));
		this.maxVisible = Math.max(1, options.maxVisible ?? 6);
		this.onSelect = options.onSelect;
		this.onCancel = options.onCancel;
		this.onSelectionChange = options.onSelectionChange;
	}

	getSelectedIndex(): number {
		return this.selectedIndex;
	}

	getSelectedItem(): AurelPanelItem | undefined {
		return this.items[this.selectedIndex];
	}

	setSelectedIndex(index: number): void {
		const next = Math.max(0, Math.min(index, Math.max(0, this.items.length - 1)));
		if (next === this.selectedIndex) return;
		this.selectedIndex = next;
		this.onSelectionChange?.(next);
	}

	invalidate(): void {}

	handleInput(data: string): void {
		if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) {
			this.onCancel?.();
			return;
		}
		if (matchesKey(data, "up")) {
			this.setSelectedIndex((this.selectedIndex - 1 + this.items.length) % Math.max(1, this.items.length));
			return;
		}
		if (matchesKey(data, "down")) {
			this.setSelectedIndex((this.selectedIndex + 1) % Math.max(1, this.items.length));
			return;
		}
		if (matchesKey(data, "pageUp")) {
			this.setSelectedIndex(Math.max(0, this.selectedIndex - this.maxVisible));
			return;
		}
		if (matchesKey(data, "pageDown")) {
			this.setSelectedIndex(Math.min(this.items.length - 1, this.selectedIndex + this.maxVisible));
			return;
		}
		if (matchesKey(data, "enter") || data === "\t") {
			const item = this.items[this.selectedIndex];
			if (item) this.onSelect?.(item, this.selectedIndex);
		}
	}

	private visibleWindow(): { start: number; end: number } {
		const total = this.items.length;
		if (total <= this.maxVisible) return { start: 0, end: total };
		const start = Math.max(0, Math.min(total - this.maxVisible, this.selectedIndex - Math.floor(this.maxVisible / 2)));
		return { start, end: Math.min(total, start + this.maxVisible) };
	}

	render(width: number): readonly string[] {
		const safeWidth = Math.max(4, Math.floor(width));
		const inner = safeWidth - 2;
		const border = (text: string) => theme.bg("surface", theme.fg("border", text));
		const top = `${border("┌")}${theme.bg("surface", theme.fg("border", "─".repeat(inner)))}${border("┐")}`;
		const bottom = `${border("└")}${theme.bg("surface", theme.fg("border", "─".repeat(inner)))}${border("┘")}`;
		const out: string[] = [top];
		// Filled title row.
		const titleInner = fit(` ${theme.bold(theme.fg("text", this.title))} `, inner);
		out.push(`${border("│")}${theme.bg("surface2", titleInner)}${border("│")}`);
		if (this.items.length === 0) {
			const empty = fit(` ${theme.fg("muted", MENU_STRINGS.empty)} `, inner);
			out.push(`${border("│")}${theme.bg("surface", empty)}${border("│")}`);
		} else {
			const { start, end } = this.visibleWindow();
			if (start > 0) out.push(this.renderScrollRow(MENU_STRINGS.moreAbove(start), inner, border));
			let visibleGroup: string | undefined;
			for (let index = start; index < end; index++) {
				const item = this.items[index];
				if (!item) continue;
				if (item.group && item.group !== visibleGroup) {
					visibleGroup = item.group;
					out.push(this.renderScrollRow(item.group, inner, border));
				}
				out.push(this.renderItemRow(item, index === this.selectedIndex, inner, border));
			}
			const below = this.items.length - end;
			if (below > 0) out.push(this.renderScrollRow(MENU_STRINGS.moreBelow(below), inner, border));
		}
		out.push(bottom);
		return out;
	}

	private renderScrollRow(text: string, inner: number, border: (text: string) => string): string {
		const content = fit(` ${theme.fg("muted", text)} `, inner);
		return `${border("│")}${theme.bg("surface", content)}${border("│")}`;
	}

	private renderItemRow(item: AurelPanelItem, selected: boolean, inner: number, border: (text: string) => string): string {
		const nameWidth = Math.min(22, Math.max(8, Math.floor(inner * 0.35)));
		const hint = item.hint ?? "";
		const hintWidth = hint ? visibleWidth(hint) + 2 : 0;
		const descWidth = Math.max(0, inner - nameWidth - hintWidth - 6);
		if (selected) {
			const marker = theme.fg("accent", MENU_STRINGS.selectedMarker);
			const name = theme.bold(theme.fg("accent", fit(cut(item.name, nameWidth - 2), nameWidth - 2)));
			const description = item.description ? theme.fg("accent", cut(item.description, descWidth)) : "";
			const rightHint = hint ? theme.fg("accent", hint) : "";
			const body = splitRow(` ${marker} ${name} ${description}`, rightHint, inner - 2, 2);
			// The whole inner row gets the selection background.
			return `${border("│")}${theme.bg("selectedBg", fit(` ${body} `, inner))}${border("│")}`;
		}
		const name = theme.fg("text", fit(cut(item.name, nameWidth - 2), nameWidth - 2));
		const description = item.description ? theme.fg("muted", cut(item.description, descWidth)) : "";
		const rightHint = hint ? theme.fg("muted", hint) : "";
		const body = splitRow(`   ${name} ${description}`, rightHint, inner - 2, 2);
		return `${border("│")}${theme.bg("surface", fit(` ${body} `, inner))}${border("│")}`;
	}
}
