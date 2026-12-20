/** Notices and startup lines. */
export const NOTICE_STRINGS = {
	trusted: "project trusted.",
	untrusted: "project not trusted. project settings and resources are off.",
	noModel: "no model selected. run /setup to connect a model.",
	helpHint: "? for help",
	noProjectFile: "this folder has no AUREL.md. run `aurel init`, or press i to make one.",
	projectFileCreated: "wrote AUREL.md. it is loaded now.",
	projectFileWriteFailed: "could not write AUREL.md. check that this folder is writable.",
	folderUsage: "usage: /cd <folder>",
	folderBusy: "cannot change folder while a turn is running. wait for it to finish, or press esc to stop it.",
	folderChanged: (folder: string) => `now in ${folder}. fresh session started.`,
	screenError: (screen: "settings" | "theme" | "model" | "setup") =>
		`something broke opening ${screen}, the rest still works`,
} as const;
