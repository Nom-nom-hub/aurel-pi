/** AUREL fullscreen shell: top rail, centered transcript, floating panel, prompt card. */
import { type Component, ScrollView, VStack, visibleWidth } from "@earendil-works/pi-tui";
import { fit } from "./grid.ts";
import { theme } from "../theme/theme.ts";

export const AUREL_TRANSCRIPT_MAX_WIDTH = 108;
export const AUREL_PANEL_MAX_WIDTH = 72;

/** Center a document at a hard width cap with equal margins. */
export class CenteredDocument implements Component {
	private readonly document: Component;
	private readonly maxWidth: number;

	constructor(document: Component, maxWidth = AUREL_TRANSCRIPT_MAX_WIDTH) {
		this.document = document;
		this.maxWidth = maxWidth;
	}

	invalidate(): void {
		this.document.invalidate?.();
	}

	render(width: number): readonly string[] {
		const safeWidth = Math.max(1, Math.floor(width));
		const inner = Math.min(safeWidth, this.maxWidth);
		const left = Math.floor((safeWidth - inner) / 2);
		const right = safeWidth - inner - left;
		const lines = this.document.render(inner);
		if (left === 0 && right === 0) return lines;
		const leftPad = " ".repeat(left);
		const rightPad = " ".repeat(right);
		return lines.map((line) => `${leftPad}${fit(line, inner)}${rightPad}`);
	}
}

/** Center a component at a width cap (floating panels). */
export class CenteredWidth implements Component {
	private readonly child: Component;
	private readonly maxWidth: number;

	constructor(child: Component, maxWidth = AUREL_PANEL_MAX_WIDTH) {
		this.child = child;
		this.maxWidth = maxWidth;
	}

	invalidate(): void {
		this.child.invalidate?.();
	}

	render(width: number): readonly string[] {
		const safeWidth = Math.max(1, Math.floor(width));
		const contentWidth = Math.min(safeWidth, this.maxWidth);
		const left = Math.floor((safeWidth - contentWidth) / 2);
		const right = safeWidth - contentWidth - left;
		const lines = [...this.child.render(contentWidth), ""];
		if (left === 0 && right === 0) return lines;
		const leftPad = " ".repeat(left);
		const rightPad = " ".repeat(right);
		return lines.map((line) => `${leftPad}${line}${rightPad}`);
	}
}

export interface AurelLayoutOptions {
	rail: Component;
	document: Component;
	prompt: Component;
	panel?: Component;
	maxTranscriptWidth?: number;
	panelMaxWidth?: number;
}

export interface AurelLayout {
	root: Component;
	transcript: ScrollView;
	centeredDocument: CenteredDocument;
}

/** Build the shell that runs through the real pi-tui layout engine. */
export function createAurelLayout(options: AurelLayoutOptions): AurelLayout {
	const centeredDocument = new CenteredDocument(options.document, options.maxTranscriptWidth ?? AUREL_TRANSCRIPT_MAX_WIDTH);
	const transcript = new ScrollView(centeredDocument, {
		follow: "end",
		primary: true,
		overscroll: "chain",
		scrollbar: "auto",
		scrollbarTrackStyle: (text) => theme.fg("scrollbarTrack", text),
		scrollbarThumbStyle: (text) => theme.fg("scrollbarThumb", text),
	});
	const dockChildren = [];
	if (options.panel) {
		dockChildren.push({
			component: new CenteredWidth(options.panel, options.panelMaxWidth ?? AUREL_PANEL_MAX_WIDTH),
			basis: "auto" as const,
			grow: 0,
			shrink: 0,
			minSize: 1,
		});
	}
	dockChildren.push({ component: options.prompt, basis: "auto" as const, grow: 0, shrink: 0, minSize: 5 });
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
