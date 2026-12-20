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

## How to build

The exact command that builds the project from a clean checkout.

\`\`\`sh
npm run build
\`\`\`

## How to test

The exact command that runs the focused test suite. Name the one test command that
tells you whether a change is safe.

\`\`\`sh
npm test
\`\`\`

## Rules

- Read the code before you change it.
- Keep changes small and tied to the request.
- State the command and its real result for every build or test claim.
- Add project rules here: formatting, naming, error handling, review flow.
- Reference files as \`path:line\`.

## Never touch

- Generated files and build output (list them here).
- Secrets, credentials, and local environment files.
- Lockfiles unless a dependency change was requested.
- Anything listed here that needs the owner's approval first.
`;

export interface InitCommandResult {
	handled: boolean;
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
	const target = join(cwd, "AUREL.md");
	if (existsSync(target)) {
		console.log(chalk.yellow("AUREL.md already exists. Nothing changed."));
		return { handled: true };
	}
	writeFileSync(target, STARTER_AUREL_MD, "utf8");
	console.log(chalk.green(`Wrote ${target}`));
	return { handled: true };
}
