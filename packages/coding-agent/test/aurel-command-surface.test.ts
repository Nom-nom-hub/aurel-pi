import { describe, expect, it } from "vitest";
import { AUREL_CLI_COMMANDS } from "../src/aurel/command-surface.ts";
import { AUREL_INSTRUCTIONS } from "../src/aurel/instructions.ts";
import { BUILTIN_SLASH_COMMANDS } from "../src/core/slash-commands.ts";
import { AurelHelpCard } from "../src/modes/interactive/aurel/help-card.ts";
import { stripAnsi } from "../src/utils/ansi.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

function slashCommands(text: string): string[] {
	return [...new Set([...text.matchAll(/\/([a-z][a-z0-9-]*)/g)].map((match) => match[1]!))].sort();
}

describe("AUREL command surface", () => {
	it("keeps the system prompt command list equal to the slash registry", () => {
		const registry = BUILTIN_SLASH_COMMANDS.map((command) => command.name).sort();
		expect(slashCommands(AUREL_INSTRUCTIONS)).toEqual(registry);
	});

	it("lists the workflow, session, and CLI commands the user needs", () => {
		for (const command of [
			"/cd <folder>",
			"/scope",
			"/plan",
			"/verify",
			"/model",
			"/setup",
			"/login",
			"/theme",
			"/sessions",
			"/resume",
			"/new",
			"/fork",
			"/init",
			"/help",
			"/export",
			"/compact",
			"/quit",
		]) {
			expect(AUREL_INSTRUCTIONS).toContain(command);
		}
		for (const { command } of AUREL_CLI_COMMANDS) {
			expect(AUREL_INSTRUCTIONS).toContain(command);
		}
		expect(AUREL_INSTRUCTIONS).toMatch(/command list below is authoritative/i);
		expect(AUREL_INSTRUCTIONS).toMatch(/never tell the user a command or feature is missing/i);
		expect(AUREL_INSTRUCTIONS).toMatch(/without checking it first/i);
	});

	it("keeps /help on the same command list as the registry and CLI", () => {
		initTheme("ember");
		const help = stripAnsi(new AurelHelpCard().render(120).join("\n"));
		const registry = BUILTIN_SLASH_COMMANDS.map((command) => command.name).sort();
		expect(slashCommands(help)).toEqual(registry);
		for (const { command } of AUREL_CLI_COMMANDS) {
			expect(help).toContain(command);
		}
		expect(registry).toContain("init");
		expect(registry).toContain("help");
	});
});
