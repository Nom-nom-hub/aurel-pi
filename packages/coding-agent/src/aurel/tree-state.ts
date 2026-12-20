/** Fast working-tree fingerprint used to decide whether a verdict still applies. */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const SKIP_DIRS = new Set([".git", ".aurel", "node_modules", "dist", "coverage", ".next", ".turbo"]);

interface FileStamp {
	path: string;
	size: bigint;
	mtimeNs: bigint;
}

function stampFile(cwd: string, path: string): FileStamp | undefined {
	try {
		const stat = statSync(join(cwd, path), { bigint: true });
		if (!stat.isFile()) return undefined;
		return { path, size: stat.size, mtimeNs: stat.mtimeNs };
	} catch {
		return undefined;
	}
}

function gitFilePaths(cwd: string): string[] | undefined {
	try {
		const output = execFileSync("git", ["ls-files", "-co", "--exclude-standard", "-z"], {
			cwd,
			encoding: "utf8",
			maxBuffer: 16 * 1024 * 1024,
			stdio: ["ignore", "pipe", "ignore"],
		});
		return output
			.split("\0")
			.filter((path) => path.length > 0 && path !== ".aurel" && !path.startsWith(".aurel/"));
	} catch {
		return undefined;
	}
}

function walkFilePaths(cwd: string, current = cwd): string[] {
	const out: string[] = [];
	let entries: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>;
	try {
		entries = readdirSync(current, { withFileTypes: true });
	} catch {
		return out;
	}
	for (const entry of entries) {
		if (entry.isDirectory()) {
			if (SKIP_DIRS.has(entry.name)) continue;
			out.push(...walkFilePaths(cwd, join(current, entry.name)));
		} else if (entry.isFile()) {
			out.push(relative(cwd, join(current, entry.name)).split(sep).join("/"));
		}
	}
	return out;
}

/**
 * Hash the paths, sizes and nanosecond mtimes of the working tree. Any edit,
 * new file or deletion changes the fingerprint. Ignored files do not count.
 */
export function computeTreeState(cwd: string): string {
	const paths = gitFilePaths(cwd) ?? walkFilePaths(cwd);
	const stamps: FileStamp[] = [];
	for (const path of paths) {
		const stamp = stampFile(cwd, path);
		if (stamp) stamps.push(stamp);
	}
	stamps.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
	const hash = createHash("sha256");
	for (const stamp of stamps) {
		hash.update(stamp.path);
		hash.update("\0");
		hash.update(stamp.size.toString());
		hash.update("\0");
		hash.update(stamp.mtimeNs.toString());
		hash.update("\0");
	}
	return hash.digest("hex");
}
