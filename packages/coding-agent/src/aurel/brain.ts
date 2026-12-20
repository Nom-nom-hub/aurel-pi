/** Codebase brain: a small persistent map of the project, kept in `.aurel/brain.json`. */
import { type Dirent, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, extname, join, relative, resolve } from "node:path";
import { AUREL_DIR, ensureAurelIgnored } from "./evidence.ts";

export interface BrainArea {
	name: string;
	description: string;
	files: string[];
}

export interface CodebaseBrain {
	version: 1;
	project: string;
	root: string;
	generatedAt: string;
	updatedAt: string;
	languages: Record<string, number>;
	entryPoints: string[];
	keyFiles: string[];
	areas: BrainArea[];
	testCommands: string[];
	filesIndexed: number;
	truncated: boolean;
}

export interface BrainAnswer {
	question: string;
	answer: string;
	area?: string;
	files: Array<{ path: string; exists: boolean }>;
	checkedAt: string;
}

const SKIP_DIRS = new Set([
	".git",
	"node_modules",
	"dist",
	"build",
	"coverage",
	".aurel",
	".next",
	".cache",
	".turbo",
	"vendor",
	"target",
	".venv",
	"venv",
	"__pycache__",
	".idea",
	".vscode",
]);
const EXT_LANGUAGE: Record<string, string> = {
	".ts": "TypeScript",
	".tsx": "TypeScript",
	".js": "JavaScript",
	".jsx": "JavaScript",
	".mjs": "JavaScript",
	".cjs": "JavaScript",
	".py": "Python",
	".go": "Go",
	".rs": "Rust",
	".java": "Java",
	".kt": "Kotlin",
	".rb": "Ruby",
	".php": "PHP",
	".cs": "C#",
	".c": "C",
	".h": "C/C++",
	".cpp": "C++",
	".html": "HTML",
	".css": "CSS",
	".scss": "CSS",
	".vue": "Vue",
	".svelte": "Svelte",
	".sql": "SQL",
	".sh": "Shell",
	".md": "Markdown",
	".json": "JSON",
};
const KEY_NAMES = new Set([
	"package.json",
	"readme.md",
	"changelog.md",
	"tsconfig.json",
	"aurel.md",
	"agents.md",
	"pyproject.toml",
	"requirements.txt",
	"cargo.toml",
	"go.mod",
	"dockerfile",
	"compose.yml",
	"docker-compose.yml",
	"vite.config.ts",
	"next.config.js",
	"next.config.ts",
	"index.html",
	"makefile",
]);
const AREA_RULES: Array<{ name: string; description: string; pattern: RegExp }> = [
	{
		name: "auth",
		description: "login, sessions, tokens, permissions and user identity",
		pattern:
			/(?:^|[/._-])(?:auth|authn|authz|login|logout|signin|signup|session|sessions|oauth|jwt|passport|user|users|account|accounts|permission|permissions|role|roles|middleware)(?:[/._-]|$)/i,
	},
	{
		name: "routes",
		description: "HTTP routes, pages, controllers and API endpoints",
		pattern:
			/(?:^|[/._-])(?:routes?|router|routers|pages?|views?|controllers?|endpoints?|handlers?|api)(?:[/._-]|$)/i,
	},
	{
		name: "data",
		description: "database, models, schemas, migrations, storage and queries",
		pattern:
			/(?:^|[/._-])(?:db|database|databases|models?|schemas?|migrations?|sql|prisma|drizzle|store|storage|repository|repositories|queries|data)(?:[/._-]|$)/i,
	},
	{
		name: "ui",
		description: "components, static pages, styles and templates",
		pattern: /(?:^|[/._-])(?:components?|ui|styles?|css|public|static|templates?|frontend|assets)(?:[/._-]|$)/i,
	},
	{
		name: "tests",
		description: "unit, integration, and end-to-end tests",
		pattern: /(?:^|[/._-])(?:tests?|spec|specs|__tests__|e2e)(?:[/._-]|$)/i,
	},
	{
		name: "config",
		description: "build, runtime and project configuration",
		pattern:
			/(?:^|[/._-])(?:config|configs|settings|env|vite|webpack|rollup|eslint|biome|tsconfig|docker)(?:[/._-]|$)/i,
	},
];
const ENTRY_NAMES = [
	/^(?:src\/)?(?:index|main|app|server|cli)\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs|rb|php)$/i,
	/^(?:src\/)?(?:app|pages)\/(?:page|layout|index)\.(?:tsx|ts|jsx|js|vue|svelte)$/i,
	/^(?:index|main)\.html$/i,
	/^(?:bin|cmd)\//i,
];

export function brainPath(cwd: string): string {
	return join(resolve(cwd), AUREL_DIR, "brain.json");
}

function walkFiles(root: string, limit = 2500): { files: string[]; truncated: boolean } {
	const files: string[] = [];
	let truncated = false;
	const walk = (dir: string) => {
		if (files.length >= limit) {
			truncated = true;
			return;
		}
		let entries: Dirent[];
		try {
			entries = readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		entries.sort((a, b) => a.name.localeCompare(b.name));
		for (const entry of entries) {
			if (files.length >= limit) {
				truncated = true;
				return;
			}
			if (entry.name.startsWith(".") && entry.name !== ".github") {
				if (entry.isDirectory()) continue;
			}
			if (entry.isDirectory()) {
				if (SKIP_DIRS.has(entry.name)) continue;
				walk(join(dir, entry.name));
				continue;
			}
			if (!entry.isFile()) continue;
			const full = join(dir, entry.name);
			files.push(relative(root, full).replace(/\\/g, "/"));
		}
	};
	walk(root);
	return { files, truncated };
}

function packageInfo(root: string): { entries: string[]; commands: string[]; description?: string; name?: string } {
	const pkgPath = join(root, "package.json");
	if (!existsSync(pkgPath)) return { entries: [], commands: [] };
	try {
		const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
			name?: string;
			description?: string;
			main?: string;
			module?: string;
			bin?: string | Record<string, string>;
			scripts?: Record<string, string>;
		};
		const entries: string[] = [];
		for (const value of [pkg.main, pkg.module]) {
			if (typeof value === "string" && value.trim()) entries.push(value.replace(/^\.\//, ""));
		}
		if (typeof pkg.bin === "string") entries.push(pkg.bin.replace(/^\.\//, ""));
		else if (pkg.bin && typeof pkg.bin === "object") {
			for (const value of Object.values(pkg.bin))
				if (typeof value === "string") entries.push(value.replace(/^\.\//, ""));
		}
		const commands: string[] = [];
		for (const [name, script] of Object.entries(pkg.scripts ?? {})) {
			if (/(?:test|check|verify|lint|build|dev|start)/i.test(name)) commands.push(`${name}: ${script}`);
		}
		return { entries, commands, description: pkg.description, name: pkg.name };
	} catch {
		return { entries: [], commands: [] };
	}
}

function areaFilesFor(files: readonly string[], rule: { pattern: RegExp }): string[] {
	return files.filter((file) => rule.pattern.test(file)).slice(0, 16);
}

/** Scan a project and build its small persistent map. */
export function buildBrain(cwd: string): CodebaseBrain {
	const root = resolve(cwd);
	const { files, truncated } = walkFiles(root);
	const languages: Record<string, number> = {};
	for (const file of files) {
		const language = EXT_LANGUAGE[extname(file).toLowerCase()];
		if (language) languages[language] = (languages[language] ?? 0) + 1;
	}
	const pkg = packageInfo(root);
	const entryPoints = [
		...new Set([...pkg.entries, ...files.filter((file) => ENTRY_NAMES.some((pattern) => pattern.test(file)))]),
	]
		.filter((file) => existsSync(join(root, file)))
		.slice(0, 16);
	const keyFiles = files
		.filter((file) => {
			if (file.split("/").length > 3) return false;
			const base = basename(file).toLowerCase();
			return (
				KEY_NAMES.has(base) || /^(?:docs?\/)?(?:architecture|workflow|setup|install|contributing)\.md$/i.test(file)
			);
		})
		.slice(0, 20);
	const areas: BrainArea[] = [];
	for (const rule of AREA_RULES) {
		const matched = areaFilesFor(files, rule);
		if (matched.length > 0) areas.push({ name: rule.name, description: rule.description, files: matched });
	}
	// Static sites may have no obvious auth/routes folders; give them one frontend area.
	if (files.some((file) => /\.(?:html|css|js)$/i.test(file)) && !areas.some((area) => area.name === "ui")) {
		areas.push({
			name: "ui",
			description: "static pages and browser code",
			files: files.filter((file) => /\.(?:html|css|js|ts|jsx|tsx)$/i.test(file)).slice(0, 16),
		});
	}
	const now = new Date().toISOString();
	return {
		version: 1,
		project: pkg.name ?? (basename(root) || "project"),
		root,
		generatedAt: now,
		updatedAt: now,
		languages,
		entryPoints,
		keyFiles,
		areas,
		testCommands: pkg.commands,
		filesIndexed: files.length,
		truncated,
	};
}

/** Persistent brain store with refresh and incremental updates after edits. */
export class BrainStore {
	readonly cwd: string;
	readonly path: string;

	constructor(cwd: string) {
		this.cwd = resolve(cwd);
		this.path = brainPath(this.cwd);
	}

	exists(): boolean {
		return existsSync(this.path);
	}

	load(): CodebaseBrain | undefined {
		if (!existsSync(this.path)) return undefined;
		try {
			const parsed = JSON.parse(readFileSync(this.path, "utf8")) as CodebaseBrain;
			if (
				parsed &&
				parsed.version === 1 &&
				typeof parsed.project === "string" &&
				parsed.languages &&
				Array.isArray(parsed.areas)
			) {
				return parsed;
			}
		} catch {
			// Corrupt map is rebuilt.
		}
		return undefined;
	}

	ensure(): CodebaseBrain {
		return this.load() ?? this.refresh();
	}

	private save(brain: CodebaseBrain): CodebaseBrain {
		mkdirSync(join(this.cwd, AUREL_DIR), { recursive: true });
		ensureAurelIgnored(this.cwd);
		writeFileSync(this.path, `${JSON.stringify(brain, null, 2)}\n`, "utf8");
		return brain;
	}

	refresh(): CodebaseBrain {
		return this.save(buildBrain(this.cwd));
	}

	/** Keep the map current after files change without rescanning the whole tree. */
	updateAfterChange(changedFiles: readonly string[]): CodebaseBrain | undefined {
		const brain = this.load();
		if (!brain) return undefined;
		const clean = changedFiles.map((file) => file.replace(/\\/g, "/").replace(/^\.\//, "")).filter(Boolean);
		if (clean.length === 0) return brain;
		const known = new Set([...brain.entryPoints, ...brain.keyFiles, ...brain.areas.flatMap((area) => area.files)]);
		for (const file of clean) {
			const language = EXT_LANGUAGE[extname(file).toLowerCase()];
			if (language && !known.has(file)) {
				brain.languages[language] = (brain.languages[language] ?? 0) + 1;
				brain.filesIndexed += 1;
			}
			if (KEY_NAMES.has(basename(file).toLowerCase()) && !brain.keyFiles.includes(file)) brain.keyFiles.push(file);
			for (const rule of AREA_RULES) {
				if (!rule.pattern.test(file)) continue;
				let area = brain.areas.find((item) => item.name === rule.name);
				if (!area) {
					area = { name: rule.name, description: rule.description, files: [] };
					brain.areas.push(area);
				}
				if (!area.files.includes(file)) area.files.push(file);
				if (area.files.length > 16) area.files = area.files.slice(-16);
			}
		}
		brain.updatedAt = new Date().toISOString();
		return this.save(brain);
	}

	ask(question: string): BrainAnswer {
		const brain = this.ensure();
		return askBrain(brain, question);
	}
}

const STOP_WORDS = new Set([
	"where",
	"is",
	"are",
	"the",
	"a",
	"an",
	"in",
	"of",
	"for",
	"to",
	"how",
	"does",
	"do",
	"this",
	"that",
	"project",
	"code",
	"handled",
	"handle",
	"handles",
	"find",
	"located",
	"live",
	"lives",
	"what",
	"which",
	"and",
	"on",
	"with",
	"our",
	"my",
	"it",
]);

function terms(question: string): string[] {
	return [
		...new Set(
			question
				.toLowerCase()
				.replace(/[^a-z0-9_./-]+/g, " ")
				.split(/\s+/)
				.map((term) => term.trim())
				.filter((term) => term.length > 1 && !STOP_WORDS.has(term)),
		),
	];
}

/** Answer a where/architecture question from the map, then quickly check the mapped files exist. */
export function askBrain(brain: CodebaseBrain, question: string): BrainAnswer {
	const asked = terms(question);
	const checkedAt = new Date().toISOString();
	const scoredAreas = brain.areas
		.map((area) => {
			const haystack = `${area.name} ${area.description} ${area.files.join(" ")}`.toLowerCase();
			const score = asked.reduce(
				(sum, term) => sum + (haystack.includes(term) ? (area.name.toLowerCase().includes(term) ? 4 : 2) : 0),
				0,
			);
			return { area, score };
		})
		.filter((item) => item.score > 0)
		.sort((a, b) => b.score - a.score);
	const scoredFiles = [...new Set(brain.areas.flatMap((area) => area.files))]
		.map((file) => {
			const lower = file.toLowerCase();
			const score = asked.reduce((sum, term) => sum + (lower.includes(term) ? 2 : 0), 0);
			return { file, score };
		})
		.filter((item) => item.score > 0)
		.sort((a, b) => b.score - a.score);
	const area = scoredAreas[0]?.area;
	const files = (
		area
			? [...new Set([...scoredFiles.map((item) => item.file), ...area.files])]
			: scoredFiles.map((item) => item.file)
	).slice(0, 8);
	const checked = files.map((path) => ({ path, exists: existsSync(join(brain.root, path)) }));
	const existing = checked.filter((item) => item.exists).map((item) => item.path);
	if (files.length === 0) {
		const areas = brain.areas.map((item) => `${item.name} (${item.files.length})`).join(", ") || "none yet";
		return {
			question,
			answer: `No mapped area matches "${question.trim()}". Known areas: ${areas}. Try /brain refresh after big changes.`,
			files: [],
			checkedAt,
		};
	}
	const areaLine = area ? `${area.name}: ${area.description}` : `matching files for "${question.trim()}"`;
	const list = checked
		.map((item) => `- ${item.path}${item.exists ? "" : " (missing now; run /brain refresh)"}`)
		.join("\n");
	const missing = checked.length - existing.length;
	return {
		question,
		...(area ? { area: area.name } : {}),
		answer: `${areaLine}.\n${list}${missing > 0 ? `\n${missing} mapped file${missing === 1 ? " is" : "s are"} missing; the map may be stale.` : "\nQuick check: all mapped files exist."}`,
		files: checked,
		checkedAt,
	};
}

function topLanguages(brain: CodebaseBrain): string {
	return Object.entries(brain.languages)
		.sort((a, b) => b[1] - a[1])
		.slice(0, 4)
		.map(([name, count]) => `${name} (${count})`)
		.join(", ");
}

/** Short prompt section: enough to answer where questions without dumping file contents. */
export function renderBrainPromptSection(brain: CodebaseBrain): string {
	if (brain.filesIndexed === 0) return "";
	const lines = [
		"## Codebase brain",
		`Project map: ${brain.project} · ${brain.filesIndexed} files${brain.truncated ? " (capped scan)" : ""} · languages: ${topLanguages(brain) || "unknown"}`,
	];
	if (brain.entryPoints.length > 0) lines.push(`Entry points: ${brain.entryPoints.slice(0, 6).join(", ")}`);
	if (brain.keyFiles.length > 0) lines.push(`Key files: ${brain.keyFiles.slice(0, 8).join(", ")}`);
	for (const area of brain.areas.slice(0, 7)) {
		lines.push(
			`- ${area.name}: ${area.files.slice(0, 4).join(", ")}${area.files.length > 4 ? ` (+${area.files.length - 4})` : ""}`,
		);
	}
	lines.push(
		"For where/architecture questions, answer from this map and check that the named path exists. Use `/brain refresh` after big changes.",
	);
	return lines.join("\n");
}

/** Text summary for /brain and cards. */
export function formatBrainSummary(brain: CodebaseBrain): string[] {
	const lines = [
		`${brain.project} · ${brain.filesIndexed} files · updated ${brain.updatedAt.replace("T", " ").slice(0, 19)}`,
		`languages: ${topLanguages(brain) || "unknown"}`,
		`entry points: ${brain.entryPoints.join(", ") || "none found"}`,
		`key files: ${brain.keyFiles.slice(0, 10).join(", ") || "none found"}`,
	];
	for (const area of brain.areas)
		lines.push(`${area.name}: ${area.description} · ${area.files.slice(0, 5).join(", ")}`);
	return lines;
}
