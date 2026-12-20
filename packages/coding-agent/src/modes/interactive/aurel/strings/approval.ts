/** Approval card copy and the plain line shown after a denial. */
export const APPROVAL_STRINGS = {
	title: "approval",
	waiting: "waiting on you",
	hint: "press a number or enter",
	choices: {
		allowOnce: "1 allow once",
		allowSession: "2 allow in this session",
		deny: "3 no",
	},
	actions: {
		"write-outside": "write a file outside the project folder",
		"edit-outside": "edit a file outside the project folder",
		"bash-delete": "delete files with a shell command",
		"bash-move": "move files with a shell command",
		"bash-force-push": "force-push with git",
		"tool-unclassified": "run an unclassified tool",
	},
	notDone: {
		write: (target: string) => `not done: no file was written to ${target}.`,
		edit: (target: string) => `not done: no change was made to ${target}.`,
		remove: (target: string) => `not done: did not delete files: ${target}.`,
		move: (target: string) => `not done: did not move files: ${target}.`,
		forcePush: (target: string) => `not done: did not force-push: ${target}.`,
		unclassified: (target: string) => `not done: did not run unclassified tool: ${target}.`,
	},
} as const;
