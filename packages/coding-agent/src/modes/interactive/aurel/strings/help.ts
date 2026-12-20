/** Help card copy: command sections are filled from the real registry. */
export const HELP_STRINGS = {
	title: "help",
	esc: "esc",
	sections: {
		commands: "commands",
		cli: "cli",
		keys: "keys",
	},
	keys: [
		{ key: "esc", text: "cancel; esc twice clears" },
		{ key: "ctrl+c", text: "stop turn; twice exits" },
		{ key: "tab", text: "complete highlighted" },
		{ key: "ctrl+o", text: "expand the last result" },
		{ key: "↑ ↓", text: "move in the slash panel" },
		{ key: "?", text: "open this help" },
	],
} as const;
