/** Folder resolution for `/cd`, the CLI folder argument, and project-file checks. */
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { resolvePath } from "../utils/paths.ts";

export type FolderResolution = { ok: true; path: string } | { ok: false; message: string };

/** Remove one pair of matching surrounding quotes from a typed path. */
function unquote(value: string): string {
	const trimmed = value.trim();
	if (trimmed.length >= 2) {
		const first = trimmed[0];
		const last = trimmed[trimmed.length - 1];
		if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
			return trimmed.slice(1, -1).trim();
		}
	}
	return trimmed;
}

/** Resolve a folder path against a base folder and check that it is an existing directory. */
export function resolveFolder(input: string, baseCwd: string): FolderResolution {
	const raw = unquote(input);
	if (!raw) return { ok: false, message: "usage: /cd <folder>" };
	const resolved = resolvePath(raw, baseCwd, { trim: true });
	let isDirectory = false;
	try {
		isDirectory = statSync(resolved).isDirectory();
	} catch {
		return { ok: false, message: `cannot open ${raw}: no such folder.` };
	}
	if (!isDirectory) return { ok: false, message: `cannot open ${raw}: not a folder.` };
	return { ok: true, path: resolved };
}

export function hasAurelMd(cwd: string): boolean {
	return existsSync(join(cwd, "AUREL.md")) || existsSync(join(cwd, "AUREL.MD"));
}

const KNOWN_SUBCOMMANDS = new Set([
	"init",
	"doctor",
	"run",
	"build",
	"verify",
	"auth",
	"mcp",
	"install",
	"remove",
	"uninstall",
	"update",
	"list",
	"config",
]);

const PATH_LIKE = /^(?:~(?=$|[\\/])|\.{1,2}(?:$|[\\/])|[\\/]|[A-Za-z]:[\\/]|\\\\)/;

/**
 * Treat a leading folder argument (`aurel .`, `aurel C:\code\app`) as the working folder.
 * Plain words stay as messages, and subcommands keep their own arguments.
 */
export function resolveFolderArgument(args: string[], cwd: string): { cwd: string; args: string[]; error?: string } {
	const first = args[0];
	if (!first || KNOWN_SUBCOMMANDS.has(first) || first.startsWith("-") || first.startsWith("@")) {
		return { cwd, args };
	}
	const resolved = resolveFolder(first, cwd);
	if (resolved.ok) return { cwd: resolved.path, args: args.slice(1) };
	if (PATH_LIKE.test(first)) return { cwd, args, error: resolved.message };
	return { cwd, args };
}
