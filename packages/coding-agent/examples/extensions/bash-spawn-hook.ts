/**
 * Bash Spawn Hook Example
 *
 * Adjusts command, cwd, and env before execution.
 *
 * Usage:
 *   aurel -e ./bash-spawn-hook.ts
 */

import type { ExtensionAPI } from "@aurel/cli";
import { createBashTool } from "@aurel/cli";

export default function (aurel: ExtensionAPI) {
	const cwd = process.cwd();

	const bashTool = createBashTool(cwd, {
		spawnHook: ({ command, cwd, env }) => ({
			command: `source ~/.profile\n${command}`,
			cwd,
			env: { ...env, AUREL_SPAWN_HOOK: "1" },
		}),
	});

	aurel.registerTool({
		...bashTool,
		execute: async (id, params, signal, onUpdate, _ctx) => {
			return bashTool.execute(id, params, signal, onUpdate);
		},
	});
}
