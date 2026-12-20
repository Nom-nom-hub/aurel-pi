/** Documentation eagerness: when and how much README, CHANGELOG, and docs are updated. */
import { existsSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";

export type DocsEagerness = "off" | "minimal" | "normal" | "eager";

export const DOCS_EAGERNESS_VALUES: readonly DocsEagerness[] = ["off", "minimal", "normal", "eager"];

const DOC_FILE =
	/(?:^|\/)(?:readme|changelog|changes|history|docs?|guide|manual|contributing|architecture)(?:\.[^/]+)?$|\.(?:md|mdx|rst|txt)$/i;
const BEHAVIOR_FILE =
	/(?:^|\/)(?:src|app|lib|packages|components|pages|routes|api|server|static|public|templates|css|styles?)(?:\/|$)|\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs|rb|java|kt|html|css|scss|vue|svelte|astro)$/i;
const TEST_OR_DOC =
	/(?:^|\/)(?:tests?|__tests__|spec|docs?|examples?|fixtures?)(?:\/|$)|\.(?:test|spec|md|mdx)\.|(?:^|\/)(?:readme|changelog|license)(?:\.[^/]+)?$/i;

export function normalizeDocsEagerness(value: unknown): DocsEagerness {
	return value === "off" || value === "minimal" || value === "eager" || value === "normal" ? value : "normal";
}

/** True when a source change likely changes behavior users or callers can see. */
export function isBehaviorChange(files: readonly string[]): boolean {
	return files.some((file) => {
		const clean = file.replace(/\\/g, "/").replace(/^\.\//, "");
		if (!clean || TEST_OR_DOC.test(clean) || DOC_FILE.test(clean)) return false;
		return BEHAVIOR_FILE.test(clean);
	});
}

export interface DocsPlan {
	behaviorChanged: boolean;
	eagerness: DocsEagerness;
	targets: string[];
	required: boolean;
	note: string;
}

/** Pick existing docs to update for a set of changed files. */
export function planDocUpdates(
	cwd: string,
	changedFiles: readonly string[],
	eagerness: DocsEagerness = "normal",
): DocsPlan {
	const root = resolve(cwd);
	const targets: string[] = [];
	const add = (rel: string) => {
		if (!targets.includes(rel) && existsSync(join(root, rel))) targets.push(rel);
	};
	const behaviorChanged = isBehaviorChange(changedFiles);
	if (eagerness === "off") {
		return { behaviorChanged, eagerness, targets: [], required: false, note: "docs updates are off" };
	}
	add("README.md");
	add("CHANGELOG.md");
	for (const name of ["CHANGELOG.md", "README.md"]) {
		const found = readdirSync(root, { withFileTypes: true }).find(
			(entry) => entry.isFile() && entry.name.toLowerCase() === name.toLowerCase(),
		);
		if (found && !targets.includes(found.name)) targets.push(found.name);
	}
	const docsDir = join(root, "docs");
	if (existsSync(docsDir)) {
		try {
			for (const entry of readdirSync(docsDir, { withFileTypes: true })) {
				if (entry.isFile() && /\.(?:md|mdx|txt)$/i.test(entry.name)) add(`docs/${entry.name}`);
			}
		} catch {
			// Missing or unreadable docs folder is fine.
		}
	}
	const compact = targets.filter((file) => file.toLowerCase() === "changelog.md");
	let chosen = targets;
	if (eagerness === "minimal") chosen = compact.length > 0 ? compact : targets.slice(0, 1);
	const required = eagerness === "eager" || (eagerness === "normal" && behaviorChanged);
	const note =
		eagerness === "eager"
			? "update docs after every change, including fixes and refactors"
			: eagerness === "minimal"
				? "add one short CHANGELOG line when behavior changes"
				: "update README, CHANGELOG and relevant docs in plain words when behavior changes";
	return { behaviorChanged, eagerness, targets: chosen, required, note };
}

/** Standing prompt guidance for the docs eagerness setting. */
export function renderDocsStandingSection(eagerness: DocsEagerness): string {
	if (eagerness === "off") return "";
	const how =
		eagerness === "eager"
			? "Be eager: after every change, including refactors and fixes, update README, CHANGELOG, relevant docs, and doc comments for changed public functions."
			: eagerness === "minimal"
				? "Be minimal: add one short, plain CHANGELOG line when behavior changes. Do not rewrite other docs unless asked."
				: "Be normal: when behavior changes, update README, CHANGELOG, and the relevant docs in plain words before you call the task done.";
	const lines = ["## Docs writing", `Setting docsEagerness is ${eagerness}. ${how}`];
	lines.push("Write short, true sentences in plain words. Say what changed and how to use it. Do not add filler.");
	lines.push("Before a commit, include docs changes in the same commit when behavior changed.");
	return lines.join("\n");
}

/** Turn-level guidance when code changed in this session. */
export function renderDocsPromptSection(options: {
	cwd: string;
	changedFiles: readonly string[];
	eagerness: DocsEagerness;
}): string {
	const eagerness = normalizeDocsEagerness(options.eagerness);
	if (eagerness === "off") return "";
	const plan = planDocUpdates(options.cwd, options.changedFiles, eagerness);
	const lines = [renderDocsStandingSection(eagerness)];
	if (options.changedFiles.length > 0 && (plan.behaviorChanged || eagerness === "eager")) {
		const files = options.changedFiles.slice(0, 6).join(", ");
		lines.push(`Changed files this session: ${files}.`);
		lines.push(
			plan.targets.length > 0
				? `${plan.required ? "Update these docs now" : "If behavior changed, update these docs"}: ${plan.targets.join(", ")}.`
				: `${plan.required ? "Update the docs now" : "If behavior changed, update the docs"} (no README or CHANGELOG found yet).`,
		);
	}
	return lines.join("\n");
}

/** Relative path helper for docs tests and cards. */
export function docsRelative(cwd: string, file: string): string {
	return relative(resolve(cwd), resolve(cwd, file)).replace(/\\/g, "/");
}
