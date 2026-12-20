/** Help card copy: workflow commands, session commands, and keys. */
export const HELP_STRINGS = {
	title: "help",
	esc: "esc",
	sections: {
		workflow: "workflow",
		session: "session",
		keys: "keys",
	},
	workflow: [
		{ key: "/scope", text: "write or edit scope" },
		{ key: "/plan", text: "order steps by criterion" },
		{ key: "/verify", text: "run independent check" },
	],
	session: [
		{ key: "/setup", text: "connect a model provider" },
		{ key: "/model", text: "select a model" },
		{ key: "/resume", text: "pick a previous session" },
		{ key: "/new", text: "start a fresh session" },
		{ key: "/help", text: "open this help" },
		{ key: "/settings", text: "change preferences" },
	],
	keys: [
		{ key: "esc", text: "cancel; esc twice clears" },
		{ key: "ctrl+c", text: "stop turn; twice exits" },
		{ key: "tab", text: "complete highlighted" },
		{ key: "ctrl+o", text: "expand the last result" },
		{ key: "↑ ↓", text: "move in the slash panel" },
		{ key: "?", text: "open this help" },
	],
} as const;
