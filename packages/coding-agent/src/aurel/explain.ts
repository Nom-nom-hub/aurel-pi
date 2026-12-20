/** Explain any file or area: a short plain-word map of what it does, parts, and risky spots. */
import { type Dirent, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join, relative, resolve } from "node:path";
import { askBrain, BrainStore } from "./brain.ts";

export interface ExplainPart {
	kind: string;
	name: string;
	line: number;
	note?: string;
}

export interface ExplainRisk {
	line: number;
	text: string;
	why: string;
}

export interface FileExplanation {
	target: string;
	kind: "file" | "area";
	title: string;
	language: string;
	lines: number;
	what: string;
	parts: ExplainPart[];
	risks: ExplainRisk[];
	truncated: boolean;
	related?: string[];
}

const LANGUAGE_BY_EXT: Record<string, string> = {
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
	".rb": "Ruby",
	".php": "PHP",
	".html": "HTML",
	".htm": "HTML",
	".css": "CSS",
	".scss": "CSS",
	".json": "JSON",
	".md": "Markdown",
	".sh": "Shell",
	".sql": "SQL",
};

const RISKY_RULES: Array<{ pattern: RegExp; why: string }> = [
	{ pattern: /\beval\s*\(|\bnew\s+Function\s*\(/, why: "runs text as code; keep input trusted or remove it" },
	{
		pattern: /\.innerHTML\s*=|dangerouslySetInnerHTML/,
		why: "writes raw HTML; escape input to avoid script injection",
	},
	{
		pattern: /(?:exec|execSync|spawn|spawnSync)\s*\(/,
		why: "runs an external command; pass fixed arguments and check input",
	},
	{
		pattern: /\b(?:writeFile|unlink|rm|rmdir|rename)(?:Sync)?\s*\(/,
		why: "changes or deletes files; check the path and failure handling",
	},
	{
		pattern: /\b(?:password|secret|api[_-]?key|token)\s*[:=]\s*["'][^"']+["']/i,
		why: "possible hardcoded secret; move it to env or a secret store",
	},
	{ pattern: /\b(?:TODO|FIXME|HACK|XXX)\b/, why: "unfinished note; check whether this path is complete" },
	{ pattern: /catch\s*(?:\([^)]*\))?\s*\{\s*\}/, why: "empty catch hides errors; log or handle the failure" },
	{
		pattern: /query\s*\(\s*[`'"][^\n]*(?:\$\{|\+\s*[A-Za-z_$])/,
		why: "SQL built from values; use placeholders instead",
	},
	{ pattern: /\bany\b/, why: "loose type; a wrong value can pass silently" },
];

function cleanComment(lines: string[]): string | undefined {
	for (const line of lines.slice(0, 25)) {
		const trimmed = line.trim();
		const block = trimmed.match(/^(?:\/\*+|\*|#|\/\/)\s*(.+)$/);
		if (block?.[1] && !/^[!@#]/.test(block[1])) {
			const value = block[1].replace(/\*\/\s*$/, "").trim();
			if (value.length > 8 && !/^copyright|^license|^eslint|^ biome/i.test(value)) return value;
		}
	}
	return undefined;
}

function collectParts(lines: string[], language: string): ExplainPart[] {
	const parts: ExplainPart[] = [];
	const seen = new Set<string>();
	const add = (kind: string, name: string, line: number, note?: string) => {
		const clean = name.replace(/\s+/g, " ").trim().slice(0, 70);
		if (!clean || seen.has(`${kind}:${clean}`)) return;
		seen.add(`${kind}:${clean}`);
		parts.push({ kind, name: clean, line, ...(note ? { note } : {}) });
	};
	if (language === "HTML") {
		for (const [index, line] of lines.entries()) {
			const title = line.match(/<title[^>]*>(.*?)<\/title>/i);
			if (title) add("title", title[1]!, index + 1, "page title");
			const heading = line.match(/<h[12][^>]*>(.*?)<\/h[12]>/i);
			if (heading) add("heading", heading[1]!.replace(/<[^>]+>/g, ""), index + 1);
			const tag = line.match(
				/<(header|nav|main|section|footer|form|button|canvas|dialog)\b[^>]*?(?:id|class)="([^"]+)"/i,
			);
			if (tag) add(tag[1]!.toLowerCase(), tag[2]!, index + 1);
			const script = line.match(/<script[^>]*src="([^"]+)"/i);
			if (script) add("script", script[1]!, index + 1, "external script");
		}
	} else if (language === "CSS") {
		for (const [index, line] of lines.entries()) {
			const variable = line.match(/^\s*(--[A-Za-z0-9_-]+)\s*:/);
			if (variable) add("variable", variable[1]!, index + 1, "theme or layout value");
			const selector = line.match(/^([^\s@{][^{]*)\{/);
			if (selector && !selector[1]!.includes(":")) add("rule", selector[1]!.trim(), index + 1);
		}
	} else {
		for (const [index, line] of lines.entries()) {
			const trimmed = line.trim();
			if (/^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/.test(trimmed)) {
				add("function", trimmed.match(/function\s+([A-Za-z_$][\w$]*)/)![1]!, index + 1);
			} else if (/^(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/.test(trimmed)) {
				add("class", trimmed.match(/class\s+([A-Za-z_$][\w$]*)/)![1]!, index + 1);
			} else if (
				/^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/.test(
					trimmed,
				)
			) {
				add("function", trimmed.match(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)/)![1]!, index + 1);
			} else if (/^(?:def|async\s+def)\s+([A-Za-z_][\w]*)\s*\(/.test(trimmed)) {
				add("function", trimmed.match(/def\s+([A-Za-z_][\w]*)/)![1]!, index + 1);
			} else if (/^func\s+(?:\([^)]*\)\s*)?([A-Za-z_][\w]*)\s*\(/.test(trimmed)) {
				add("function", trimmed.match(/func\s+(?:\([^)]*\)\s*)?([A-Za-z_][\w]*)/)![1]!, index + 1);
			} else if (/^(?:pub\s+)?fn\s+([A-Za-z_][\w]*)/.test(trimmed)) {
				add("function", trimmed.match(/fn\s+([A-Za-z_][\w]*)/)![1]!, index + 1);
			} else if (/^(?:export\s+)?(?:interface|type|enum)\s+([A-Za-z_$][\w$]*)/.test(trimmed)) {
				add("type", trimmed.match(/(?:interface|type|enum)\s+([A-Za-z_$][\w$]*)/)![1]!, index + 1);
			} else {
				const router = trimmed.match(/\.(get|post|put|patch|delete|use)\s*\(\s*["'`]([^"'`]+)["'`]/);
				if (router) add("route", `${router[1]!.toUpperCase()} ${router[2]!}`, index + 1);
			}
		}
	}
	return parts;
}

function whatItDoes(file: string, lines: string[], language: string, parts: ExplainPart[]): string {
	const comment = cleanComment(lines);
	if (comment) return comment.replace(/^["'`]|["'`]$/g, "").slice(0, 220);
	const name = basename(file);
	const functions = parts.filter((part) => part.kind === "function").map((part) => part.name);
	if (language === "HTML") {
		const title = parts.find((part) => part.kind === "title")?.name ?? name;
		return `A web page named "${title}". It holds the page structure, styles, and browser script.`;
	}
	if (language === "CSS") return "Styles for the page: colors, spacing, layout, and theme variables.";
	if (language === "JSON") return `A JSON data or config file (${name}).`;
	if (language === "Markdown") return `Documentation file (${name}).`;
	if (functions.length > 0) {
		return `A ${language} file that defines ${functions
			.slice(0, 4)
			.map((fn) => `\`${fn}\``)
			.join(", ")}${functions.length > 4 ? ` and ${functions.length - 4} more` : ""}.`;
	}
	return `A ${language} source file (${lines.length} lines).`;
}

/** Explain one file in plain words. Short by default. */
export function explainFile(cwd: string, target: string, options: { full?: boolean } = {}): FileExplanation {
	const root = resolve(cwd);
	const path = resolve(root, target);
	const rel = relative(root, path).replace(/\\/g, "/") || basename(path);
	const content = readFileSync(path, "utf8").slice(0, options.full ? 400_000 : 160_000);
	const lines = content.split(/\r?\n/);
	const language = LANGUAGE_BY_EXT[extname(path).toLowerCase()] ?? "Text";
	const allParts = collectParts(lines, language);
	const allRisks: ExplainRisk[] = [];
	const seenRisk = new Set<string>();
	for (const [index, line] of lines.entries()) {
		if (line.length > 600) continue;
		for (const rule of RISKY_RULES) {
			if (!rule.pattern.test(line)) continue;
			const key = `${index}:${rule.why}`;
			if (seenRisk.has(key)) continue;
			seenRisk.add(key);
			allRisks.push({ line: index + 1, text: line.trim().slice(0, 140), why: rule.why });
			break;
		}
	}
	const limitParts = options.full ? 24 : 6;
	const limitRisks = options.full ? 12 : 3;
	const parts = allParts.slice(0, limitParts);
	const risks = allRisks.slice(0, limitRisks);
	return {
		target: rel,
		kind: "file",
		title: rel,
		language,
		lines: lines.length,
		what: whatItDoes(path, lines, language, allParts),
		parts,
		risks,
		truncated: allParts.length > parts.length || allRisks.length > risks.length,
	};
}

function findAreaFiles(cwd: string, query: string, limit = 8): string[] {
	const root = resolve(cwd);
	const brainAnswer = askBrain(new BrainStore(root).ensure(), query);
	const fromBrain = brainAnswer.files.filter((item) => item.exists).map((item) => item.path);
	if (fromBrain.length > 0) return fromBrain.slice(0, limit);
	const asked = query
		.toLowerCase()
		.split(/\s+/)
		.filter((word) => word.length > 1);
	const found: string[] = [];
	const skip = new Set([".git", "node_modules", "dist", "build", "coverage", ".aurel", ".next", ".cache"]);
	const walk = (dir: string) => {
		if (found.length >= limit) return;
		let entries: Dirent[];
		try {
			entries = readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			if (found.length >= limit) return;
			if (entry.isDirectory()) {
				if (!skip.has(entry.name)) walk(join(dir, entry.name));
				continue;
			}
			const rel = relative(root, join(dir, entry.name)).replace(/\\/g, "/");
			const lower = rel.toLowerCase();
			if (asked.some((word) => lower.includes(word))) found.push(rel);
		}
	};
	walk(root);
	return found;
}

/** Explain a file path, or a named area found through the codebase map. */
export function explainTarget(cwd: string, query: string, options: { full?: boolean } = {}): FileExplanation {
	const root = resolve(cwd);
	const raw = query.trim().replace(/^["']|["']$/g, "");
	const candidate = resolve(root, raw);
	if (raw && existsSync(candidate)) {
		try {
			if (statSync(candidate).isFile()) return explainFile(root, raw, options);
			if (statSync(candidate).isDirectory()) {
				const files = readdirSync(candidate)
					.filter((name) => /\.(?:[cm]?[jt]sx?|py|go|rs|html|css|md)$/i.test(name))
					.slice(0, 8);
				return {
					target: relative(root, candidate).replace(/\\/g, "/") || ".",
					kind: "area",
					title: `${basename(candidate)}/`,
					language: "Folder",
					lines: 0,
					what: `A folder with ${files.length} source or doc file${files.length === 1 ? "" : "s"}.`,
					parts: files.map((name, index) => ({
						kind: "file",
						name: relative(root, join(candidate, name)).replace(/\\/g, "/"),
						line: index + 1,
					})),
					risks: [],
					truncated: false,
				};
			}
		} catch {
			// Fall through to area search.
		}
	}
	const files = findAreaFiles(root, raw || "src", 6);
	if (files.length === 0) {
		const brain = new BrainStore(root).ensure();
		const areas = brain.areas.map((area) => area.name).join(", ") || "none yet";
		return {
			target: raw,
			kind: "area",
			title: raw || "project",
			language: "Area",
			lines: 0,
			what: `No file or mapped area matches "${raw}". Known areas: ${areas}. Try /brain refresh or give a file path.`,
			parts: [],
			risks: [],
			truncated: false,
		};
	}
	const area = new BrainStore(root).load()?.areas.find((item) => item.files.some((file) => files.includes(file)));
	return {
		target: raw,
		kind: "area",
		title: raw,
		language: "Area",
		lines: 0,
		what: area
			? `${area.name}: ${area.description}. ${files.length} likely file${files.length === 1 ? "" : "s"}.`
			: `Files that match "${raw}".`,
		parts: files.map((name, index) => ({ kind: "file", name, line: index + 1 })),
		risks: [],
		truncated: false,
		related: files,
	};
}

/** Short card / text lines for a file or area explanation. */
export function formatExplanation(explanation: FileExplanation): string[] {
	const lines = [`## ${explanation.title}`, "", `What it does: ${explanation.what}`];
	if (explanation.parts.length > 0) {
		lines.push("", "Main parts:");
		for (const part of explanation.parts) {
			lines.push(
				`- ${part.kind} \`${part.name}\`${explanation.kind === "file" ? ` (line ${part.line})` : ""}${part.note ? `: ${part.note}` : ""}`,
			);
		}
	}
	if (explanation.risks.length > 0) {
		lines.push("", "Risky spots:");
		for (const risk of explanation.risks) lines.push(`- line ${risk.line}: ${risk.why} — \`${risk.text}\``);
	} else if (explanation.kind === "file" && explanation.lines > 0) {
		lines.push("", "Risky spots: none found by the quick scan.");
	}
	if (explanation.related && explanation.related.length > 0 && explanation.parts.length === 0) {
		lines.push("", ...explanation.related.map((file) => `- ${file}`));
	}
	if (explanation.truncated) lines.push("", "(short view; use /explain --full <target> for more)");
	return lines;
}

/** Compact prompt section for the agent when the user asks for an explanation. */
export function renderExplainSection(): string {
	return `## Explain mode
When the user asks to explain a file or area (or runs /explain), give a short map in plain words for someone new:
1. What it does (1-2 sentences). 2. Main parts with line numbers. 3. Risky spots only if real. Keep it short by default; expand only if asked.`;
}
