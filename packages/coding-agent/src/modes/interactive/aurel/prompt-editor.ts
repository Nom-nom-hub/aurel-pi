/** Adapter that renders the real CustomEditor inside the AUREL five-row prompt card. */
import { type Component, type Container, CURSOR_MARKER } from "@earendil-works/pi-tui";
import { fit } from "./grid.ts";
import { hasWideCard } from "./layout.ts";
import { AurelPanel, type AurelPanelItem } from "./panel.ts";
import { AurelPromptCard, type AurelPromptData } from "./prompt.ts";
import { BUILTIN_SLASH_COMMANDS } from "../../../core/slash-commands.ts";
import { PROMPT_STRINGS } from "./strings/prompt.ts";
import { MENU_STRINGS } from "./strings/menu.ts";
import { theme } from "../theme/theme.ts";
import type { CustomEditor } from "../components/custom-editor.ts";

interface EditorRenderInternals {
	renderedVisibleLineCount?: number;
}

/** Wraps the live editor so its input and cursor stay real, inside the AUREL card. */
export class AurelPromptEditor implements Component {
	private readonly editor: CustomEditor;
	private readonly getData: () => AurelPromptData;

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
		const prefix = ` ${theme.bold(theme.fg("accent", "›"))} `;
		const continuation = "   ";

		const inputLines = (cardWidth: number): string[] => {
			const usable = Math.max(1, cardWidth - 3);
			const data = this.getData();
			const text = this.editor.getText();
			if (text.length === 0) {
				const cursor = this.editor.focused ? CURSOR_MARKER : "";
				const mark = ` ${theme.bold(theme.fg("accent", "›"))}${cursor} `;
				const placeholder = data.placeholder ?? PROMPT_STRINGS.placeholder;
				return [`${mark}${theme.fg("dim", fit(placeholder, Math.max(0, usable)))}`];
			}
			if (data.maskInput) {
				const cursor = this.editor.focused ? CURSOR_MARKER : "";
				const mark = ` ${theme.bold(theme.fg("accent", "›"))}${cursor} `;
				return [`${mark}${theme.fg("text", fit("•".repeat(text.length), Math.max(0, usable)))}`];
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
		return card.render(safeWidth);
	}
}

/** Shows the AUREL slash/argument menu from the editor's live autocomplete state. */
export class AurelLivePanel implements Component {
	private readonly editor: CustomEditor;
	private readonly isActive: () => boolean;

	constructor(editor: CustomEditor, isActive: () => boolean) {
		this.editor = editor;
		this.isActive = isActive;
	}

	invalidate(): void {}

	render(width: number): readonly string[] {
		if (!this.isActive() || !this.editor.isShowingAutocomplete()) return [];
		const snapshot = this.editor.getAutocompleteSnapshot();
		if (!snapshot || snapshot.items.length === 0) return [];
		const text = this.editor.getText().trimStart();
		const commandMenu = text.startsWith("/") && !text.includes(" ");
		let title: string = MENU_STRINGS.titles.commands;
		if (!commandMenu) {
			const commandName = /^\/(\S+)/.exec(text)?.[1];
			if (commandName === "model") title = MENU_STRINGS.titles.models;
			else if (commandName === "login" || commandName === "logout") title = MENU_STRINGS.titles.providers;
			else if (commandName === "thinking") title = "thinking";
			else if (commandName === "theme") title = MENU_STRINGS.titles.themes;
			else if (commandName === "sessions" || commandName === "resume") title = MENU_STRINGS.titles.sessions;
			else title = "suggestions";
		}
		const groupFor = new Map<string, string>();
		for (const command of BUILTIN_SLASH_COMMANDS) {
			groupFor.set(command.name, command.group ?? "session");
		}
		const items: AurelPanelItem[] = snapshot.items.map((item) => {
			const name = commandMenu ? item.value : item.label || item.value;
			const description = item.description?.replace(/^(?:\[[^\]]+\]|<[^>]+>)\s*—\s*/, "");
			return {
				name,
				description,
				hint: MENU_STRINGS.hints.enter,
				group: commandMenu ? (groupFor.get(name) ?? "session") : undefined,
			};
		});
		const panel = new AurelPanel({
			title,
			items,
			selectedIndex: snapshot.selectedIndex,
			maxVisible: Math.min(6, snapshot.maxVisible),
		});
		return panel.render(width);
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

	/** True while the slot shows a wide card such as the approval card. */
	containsWideCard(): boolean {
		return hasWideCard(this.editorContainer);
	}

	render(width: number): readonly string[] {
		if (this.editorContainer.children.length === 1 && this.editorContainer.children[0] === this.editor) {
			return this.prompt.render(width);
		}
		return this.editorContainer.render(width);
	}
}
