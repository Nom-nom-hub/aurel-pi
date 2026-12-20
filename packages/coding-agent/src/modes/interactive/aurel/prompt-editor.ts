/** Adapter that renders the real CustomEditor inside the AUREL five-row prompt card. */
import { type Component, type Container, CURSOR_MARKER } from "@earendil-works/pi-tui";
import { fillRow, fit } from "./grid.ts";
import { AurelPromptCard, type AurelPromptData } from "./prompt.ts";
import { PROMPT_STRINGS } from "./strings/prompt.ts";
import { theme } from "../theme/theme.ts";
import type { CustomEditor } from "../components/custom-editor.ts";

interface EditorRenderInternals {
	renderedVisibleLineCount?: number;
}

/** Wraps the live editor so its input and cursor stay real, inside the AUREL card. */
export class AurelPromptEditor implements Component {
	private readonly editor: CustomEditor;
	private readonly getData: () => AurelPromptData;
	private readonly placeholder = PROMPT_STRINGS.placeholder;

	constructor(editor: CustomEditor, getData: () => AurelPromptData) {
		this.editor = editor;
		this.getData = getData;
	}

	invalidate(): void {
		this.editor.invalidate();
	}

	/** Kept for callers that treat the dock component as the editor. */
	getEditor(): CustomEditor {
		return this.editor;
	}

	render(width: number): readonly string[] {
		const safeWidth = Math.max(1, Math.floor(width));
		const innerWidth = Math.max(1, safeWidth - 3);
		const raw = this.editor.render(innerWidth);
		const info = this.editor as unknown as EditorRenderInternals;
		const visibleCount = Math.max(1, Math.min(info.renderedVisibleLineCount ?? raw.length - 2, raw.length - 2));
		const autocompleteLines = raw.slice(1 + visibleCount + 1);
		const prefix = ` ${theme.bold(theme.fg("accent", "›"))} `;
		const continuation = "   ";

		const inputLines = (cardWidth: number): string[] => {
			const usable = Math.max(1, cardWidth - 3);
			if (this.editor.getText().length === 0) {
				const cursor = this.editor.focused ? CURSOR_MARKER : "";
				const mark = ` ${theme.bold(theme.fg("accent", "›"))}${cursor} `;
				return [`${mark}${theme.fg("dim", fit(this.placeholder, Math.max(0, usable)))}`];
			}
			const editorWidth = Math.max(1, cardWidth - 3);
			const rendered = this.editor.render(editorWidth);
			const renderedInfo = this.editor as unknown as EditorRenderInternals;
			const count = Math.max(1, Math.min(renderedInfo.renderedVisibleLineCount ?? rendered.length - 2, rendered.length - 2));
			const lines = rendered.slice(1, 1 + count);
			return lines.map((line, index) => `${index === 0 ? prefix : continuation}${fit(line, usable)}`);
		};

		const card = new AurelPromptCard({
			focused: this.editor.focused,
			data: this.getData,
			inputLines,
		});
		const cardLines = card.render(safeWidth);
		if (autocompleteLines.length === 0) return cardLines;
		const extra = autocompleteLines.map((line) => fillRow(`${prefix}${fit(line, innerWidth)}`, safeWidth, "surface"));
		return [...cardLines, ...extra];
	}
}

/** Shows the AUREL prompt card while the editor is active, and real extension dialogs when they replace it. */
export class AurelPromptDock implements Component {
	private readonly prompt: AurelPromptEditor;
	private readonly editor: CustomEditor;
	private readonly editorContainer: Container;

	constructor(editor: CustomEditor, editorContainer: Container, getData: () => AurelPromptData) {
		this.editor = editor;
		this.editorContainer = editorContainer;
		this.prompt = new AurelPromptEditor(editor, getData);
	}

	invalidate(): void {
		this.prompt.invalidate();
		this.editorContainer.invalidate();
	}

	render(width: number): readonly string[] {
		if (this.editorContainer.children.length === 1 && this.editorContainer.children[0] === this.editor) {
			return this.prompt.render(width);
		}
		return this.editorContainer.render(width);
	}
}
