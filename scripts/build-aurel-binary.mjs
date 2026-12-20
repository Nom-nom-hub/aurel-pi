#!/usr/bin/env node

/** Compile one standalone AUREL executable with the package version embedded. */

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, "..");
const codingAgentDir = join(repoRoot, "packages", "coding-agent");

function parseArgs(argv) {
	let target;
	let outfile;
	for (let index = 0; index < argv.length; index++) {
		const arg = argv[index];
		if (arg === "--target") {
			target = argv[++index];
		} else if (arg.startsWith("--target=")) {
			target = arg.slice("--target=".length);
		} else if (arg === "--outfile") {
			outfile = argv[++index];
		} else if (arg.startsWith("--outfile=")) {
			outfile = arg.slice("--outfile=".length);
		} else {
			throw new Error(`Unknown option: ${arg}`);
		}
	}
	if (!outfile) throw new Error("Missing --outfile");
	return { target, outfile };
}

const { target, outfile } = parseArgs(process.argv.slice(2));
const { version } = JSON.parse(readFileSync(join(codingAgentDir, "package.json"), "utf8"));
const args = [
	"build",
	"--compile",
	"--no-compile-autoload-bunfig",
	"--no-compile-autoload-dotenv",
	"--compile-autoload-package-json",
	"--define",
	`__AUREL_VERSION__=${JSON.stringify(version)}`,
	...(target ? [`--target=${target}`] : []),
	"./dist/bun/cli.js",
	"./src/utils/image-resize-worker.ts",
	"./src/extensions/codemode/worker.ts",
	"--outfile",
	resolve(outfile),
];

const result = spawnSync("bun", args, { cwd: codingAgentDir, stdio: "inherit" });
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);
