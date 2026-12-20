/** Slash menu, picker panels and scroll indicators. */
export const MENU_STRINGS = {
	titles: {
		commands: "commands",
		models: "models",
		ollamaModels: "ollama models",
		providers: "providers",
		themes: "themes",
		sessions: "sessions",
	},
	selectedMarker: "›",
	moreAbove: (count: number) => `↑ ${count} more`,
	moreBelow: (count: number) => `↓ ${count} more`,
	empty: "no matches",
	hints: {
		enter: "enter",
		esc: "esc",
	},
} as const;
