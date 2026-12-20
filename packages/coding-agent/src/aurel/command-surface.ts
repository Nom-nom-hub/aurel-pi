/** CLI commands that are part of the AUREL command surface. */
export const AUREL_CLI_COMMANDS = [
	{ command: "aurel <folder>", description: "open a folder in a session" },
	{ command: "aurel init", description: "write a starter AUREL.md in this project" },
	{ command: "aurel doctor", description: "check the install and configuration" },
	{ command: "aurel verify", description: "run the verifier for the current scope" },
	{ command: 'aurel build "<goal>"', description: "work a goal in small steps with checks and a morning report" },
	{
		command: 'aurel race "<task>"',
		description: "run a task twice with two models, check proof, and keep the proven winner",
	},
	{ command: 'aurel run "<task>"', description: "run one task and print the result" },
	{
		command: "aurel ui-check",
		description: "run the real mobile-menu and theme-toggle browser check on a static site",
	},
] as const;

export function formatSlashCommand(command: { name: string; argumentHint?: string }): string {
	return command.argumentHint ? `/${command.name} ${command.argumentHint}` : `/${command.name}`;
}
