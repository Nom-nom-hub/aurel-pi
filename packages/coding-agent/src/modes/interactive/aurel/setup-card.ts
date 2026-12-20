/** Setup card: provider picker or connected provider summary. */
import type { Component } from "@earendil-works/pi-tui";
import type { SetupProviderOption } from "../../../aurel/setup.ts";
import { cardBottom, cardRow, fit, RAIL_WIDTH, titledBorder, wrapText } from "./grid.ts";
import { SETUP_STRINGS } from "./strings/setup.ts";
import { theme } from "../theme/theme.ts";

export type AurelSetupCardData =
	| { mode: "providers"; providers: readonly SetupProviderOption[] }
	| { mode: "configured"; provider: string; model: string };

function railPrefix(): string {
	return theme.fg("accent2", "▌ ");
}

function line(text: string, width: number, token: Parameters<typeof theme.fg>[0] = "text"): string[] {
	return wrapText(theme.fg(token, text), Math.max(1, width - 4));
}

export class AurelSetupCard implements Component {
	private readonly data: AurelSetupCardData;

	constructor(data: AurelSetupCardData) {
		this.data = data;
	}

	invalidate(): void {}

	render(width: number): readonly string[] {
		const safeWidth = Math.max(8, Math.floor(width)) - RAIL_WIDTH;
		const inner = Math.max(1, safeWidth - 4);
		const out: string[] = [];
		const right =
			this.data.mode === "providers"
				? SETUP_STRINGS.providerCount(this.data.providers.length)
				: this.data.provider;
		out.push(
			titledBorder({
				title: theme.fg("accent", theme.bold(SETUP_STRINGS.title)),
				right: theme.fg("dim", right),
				width: safeWidth,
				border: "border",
				bg: "surface",
			}),
		);
		const row = (text: string) => out.push(cardRow(text, safeWidth, "surface"));
		if (this.data.mode === "providers") {
			for (const text of line(SETUP_STRINGS.lead, safeWidth, "text")) row(text);
			row("");
			if (this.data.providers.length === 0) {
				row(theme.fg("dim", SETUP_STRINGS.noProviders));
			}
			this.data.providers.forEach((provider, index) => {
				const number = String(index + 1).padStart(2);
				const name = fit(provider.id, Math.min(14, Math.max(8, inner - 24)));
				row(
					`${theme.fg("accent2", number)}  ${theme.fg("text", name)}  ${theme.fg("dim", fit(provider.envKey, Math.max(1, inner - 20)))}`,
				);
			});
			row("");
			for (const text of line(SETUP_STRINGS.savedNote, safeWidth, "dim")) row(text);
		} else {
			row("");
			row(`${theme.fg("muted", fit(SETUP_STRINGS.providerLabel, 10))} ${theme.fg("text", this.data.provider)}`);
			row(`${theme.fg("muted", fit(SETUP_STRINGS.modelLabel, 10))} ${theme.fg("text", this.data.model)}`);
			row("");
			row(`${theme.fg("accent2", " 1")}  ${theme.fg("text", SETUP_STRINGS.changeKey)}`);
			row(`${theme.fg("accent2", " 2")}  ${theme.fg("text", SETUP_STRINGS.addAnother)}`);
			row("");
			for (const text of line(SETUP_STRINGS.savedNote, safeWidth, "dim")) row(text);
		}
		out.push(cardBottom(safeWidth, "border", "surface"));
		const prefix = railPrefix();
		return out.map((text) => `${prefix}${text}`);
	}
}
