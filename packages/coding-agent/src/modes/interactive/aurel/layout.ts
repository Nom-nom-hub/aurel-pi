/** AUREL fullscreen shell: top rail, centered transcript, left-aligned panel dock, prompt card. */
import { type Component, type Focusable, ScrollView, Spacer, VStack, visibleWidth } from "@earendil-works/pi-tui";
import { fit } from "./grid.ts";
import { theme } from "../theme/theme.ts";

export const AUREL_TRANSCRIPT_MAX_WIDTH = 108;
export const AUREL_PANEL_WIDTH = 64;

/** Shared transcript width: min(108, cols - 8). */
export function aurelTranscriptWidth(terminalWidth: number): number {
	const safe = Math.max(1, Math.floor(terminalWidth));
	return Math.max(1, Math.min(AUREL_TRANSCRIPT_MAX_WIDTH, safe - 8));
}

/** Center a document at the shared transcript width with equal margins. */
export class CenteredDocument implements Component {
	private readonly document: Component;

	constructor(document: Component) {
		this.document = document;
	}

	invalidate(): void {
		this.document.invalidate?.();
	}

	render(width: number): readonly string[] {
		const safeWidth = Math.max(1, Math.floor(width));
		const inner = aurelTranscriptWidth(safeWidth);
		const left = Math.floor((safeWidth - inner) / 2);
		const right = safeWidth - inner - left;
		const lines = this.document.render(inner);
		if (left === 0 && right === 0) return lines;
		const leftPad = " ".repeat(left);
		const rightPad = " ".repeat(right);
		return lines.map((line) => `${leftPad}${fit(line, inner)}${rightPad}`);
	}
}

/** Put a component on the shared transcript edges (prompt card). */
export class CenteredWidth implements Component {
	private readonly child: Component;

	constructor(child: Component) {
		this.child = child;
	}

	invalidate(): void {
		this.child.invalidate?.();
	}

	render(width: number): readonly string[] {
		const safeWidth = Math.max(1, Math.floor(width));
		const inner = aurelTranscriptWidth(safeWidth);
		const left = Math.floor((safeWidth - inner) / 2);
		const right = safeWidth - inner - left;
		const lines = this.child.render(inner);
		if (left === 0 && right === 0) return lines;
		const leftPad = " ".repeat(left);
		const rightPad = " ".repeat(right);
		return lines.map((line) => `${leftPad}${fit(line, inner)}${rightPad}`);
	}
}

/** A floating panel: left edge on the transcript left edge, fixed 64-column width. */
export class AurelPanelDock implements Component {
	private readonly child: Component;
	private readonly panelWidth: number;

	constructor(child: Component, panelWidth = AUREL_PANEL_WIDTH) {
		this.child = child;
		this.panelWidth = panelWidth;
	}

	invalidate(): void {
		this.child.invalidate?.();
	}

	render(width: number): readonly string[] {
		const safeWidth = Math.max(1, Math.floor(width));
		const transcript = aurelTranscriptWidth(safeWidth);
		const inner = Math.min(this.panelWidth, transcript);
		const left = Math.floor((safeWidth - transcript) / 2);
		const right = Math.max(0, safeWidth - left - inner);
		const lines = this.child.render(inner);
		if (left === 0 && right === 0) return lines;
		const leftPad = " ".repeat(left);
		const rightPad = " ".repeat(right);
		return lines.map((line) => `${leftPad}${fit(line, inner)}${rightPad}`);
	}
}

/** Fixed-width left-aligned panel for pickers and dialogs rendered inside the prompt dock. */
export class AurelLeftPanel implements Component, Focusable {
	focused = false;
	private readonly child: Component;
	private readonly panelWidth: number;

	constructor(child: Component, panelWidth = AUREL_PANEL_WIDTH) {
		this.child = child;
		this.panelWidth = panelWidth;
	}

	handleInput(data: string): void {
		const focusable = this.child as Component & { handleInput?: (data: string) => void };
		focusable.handleInput?.(data);
	}

	invalidate(): void {
		this.child.invalidate?.();
	}

	render(width: number): readonly string[] {
		const safeWidth = Math.max(1, Math.floor(width));
		const inner = Math.min(this.panelWidth, safeWidth);
		const lines = this.child.render(inner);
		if (inner === safeWidth) return lines;
		const rightPad = " ".repeat(safeWidth - inner);
		return lines.map((line) => `${fit(line, inner)}${rightPad}`);
	}
}

export interface AurelLayoutOptions {
	rail: Component;
	document: Component;
	prompt: Component;
	panel?: Component;
	maxTranscriptWidth?: number;
	panelWidth?: number;
}

export interface AurelLayout {
	root: Component;
	transcript: ScrollView;
	centeredDocument: CenteredDocument;
}

/** Build the shell that runs through the real pi-tui layout engine. */
export function createAurelLayout(options: AurelLayoutOptions): AurelLayout {
	const centeredDocument = new CenteredDocument(options.document);
	const transcript = new ScrollView(centeredDocument, {
		follow: "end",
		primary: true,
		overscroll: "chain",
		scrollbar: "auto",
		scrollbarTrackStyle: (text) => theme.fg("scrollbarTrack", text),
		scrollbarThumbStyle: (text) => theme.fg("scrollbarThumb", text),
	});
	// One blank row before the dock keeps the prompt card clear of any card above it.
	const dockChildren: Array<{
		component: Component;
		basis: "auto";
		grow: number;
		shrink: number;
		minSize: number;
	}> = [
		{
			component: new Spacer(1),
			basis: "auto" as const,
			grow: 0,
			shrink: 0,
			minSize: 1,
		},
	];
	if (options.panel) {
		dockChildren.push({
			component: new AurelPanelDock(options.panel, options.panelWidth ?? AUREL_PANEL_WIDTH),
			basis: "auto" as const,
			grow: 0,
			shrink: 0,
			minSize: 1,
		});
	}
	dockChildren.push({
		component: new CenteredWidth(options.prompt),
		basis: "auto" as const,
		grow: 0,
		shrink: 0,
		minSize: 5,
	});
	const dock = new VStack(dockChildren);
	const root = new VStack([
		{ component: options.rail, basis: "auto", grow: 0, shrink: 0, minSize: 2 },
		{ component: transcript, basis: 0, grow: 1, shrink: 1, minSize: 1 },
		{ component: dock, basis: "auto", grow: 0, shrink: 1, minSize: 1 },
	]);
	return { root, transcript, centeredDocument };
}

/** Width of the widest visible line, for tests. */
export function maxLineWidth(lines: readonly string[]): number {
	let max = 0;
	for (const line of lines) max = Math.max(max, visibleWidth(line));
	return max;
}
