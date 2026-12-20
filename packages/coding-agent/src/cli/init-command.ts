import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import chalk from "chalk";
import { APP_NAME } from "../config.ts";

/** Starter AUREL.md, about 40 lines, written by `aurel init`. */
export const STARTER_AUREL_MD = `# AUREL.md

This file tells AUREL how this project works. AUREL reads it in full at the start of
every session. Keep it short and true. If a fact changes, change it here.
AUREL.md takes precedence over AGENTS.md when both exist.

## What this project is

One or two sentences: what it does, who uses it, and the shape of the codebase.

## The commands that must pass

The exact commands that prove a change is safe. Use one command per line in a
fenced block. /scope takes its proving commands from this section.

\`\`\`sh
npm run build
npm test
\`\`\`

## The rules

- Read the code before you change it.
- Keep changes small and tied to the request.
- State the command and its real result for every build or test claim.
- Add project rules here: formatting, naming, error handling, review flow.
- Reference files as \`path:line\`.
- Commit as the user, not as an AI: use their name and email, and add no AI co-author trailers.
- Never touch generated files, secrets, or lockfiles unless asked.

## What done means

- The commands above pass.
- The change matches the request and the rules in this file.
- Every check claim names the command and its real result.
- Add anything else that must be true before this project accepts a change.
`;

export interface InitCommandResult {
	handled: boolean;
}

/** Write the starter AUREL.md when it is absent. Never overwrites an existing file. */
export function writeStarterAurelMd(cwd: string): { created: boolean; path: string } {
	const target = join(cwd, "AUREL.md");
	if (existsSync(target)) return { created: false, path: target };
	writeFileSync(target, STARTER_AUREL_MD, "utf8");
	return { created: true, path: target };
}

/** Handle `aurel init`: write a starter AUREL.md in the current project. */
export function runInitCommand(args: string[], cwd: string): InitCommandResult {
	if (args[0] !== "init") return { handled: false };
	if (args.length > 1 && (args[1] === "--help" || args[1] === "-h")) {
		console.log(`Usage: ${APP_NAME} init

Writes a starter AUREL.md in the current project root.
AUREL reads AUREL.md at the start of every session.`);
		return { handled: true };
	}
	if (args.length > 1) {
		console.error(chalk.red(`Unexpected argument ${args[1]} for "init".`));
		console.error(chalk.dim(`Usage: ${APP_NAME} init`));
		process.exitCode = 1;
		return { handled: true };
	}
	const { created, path: target } = writeStarterAurelMd(cwd);
	if (!created) {
		console.error(chalk.yellow(`AUREL.md already exists at ${target}. Nothing changed.`));
		process.exitCode = 1;
		return { handled: true };
	}
	console.log(chalk.green(`Wrote ${target}`));
	return { handled: true };
}
