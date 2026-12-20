/** Learn by watching: turn recent agent changes or user words into a reusable self skill. */
import { basename } from "node:path";
import { scrubSecrets } from "../utils/secret-scrubber.ts";
import { type RewindStep, RewindStore } from "./rewind.ts";
import { type SelfSkill, SelfStore } from "./self.ts";

export interface LearnRequest {
	cwd: string;
	agentDir: string;
	/** Optional name from `/learn <name>`. */
	name?: string;
	/** Optional extra words from the user. Text after `:` is treated as steps/context. */
	words?: string;
	maxSteps?: number;
}

export interface ParsedLearnInput {
	name?: string;
	words?: string;
}

/** Split `/learn <name>: <words>` or `/learn <words>` into a name and optional words. */
export function parseLearnInput(input: string): ParsedLearnInput {
	const raw = input.trim().replace(/^["']|["']$/g, "");
	if (!raw) return {};
	const colon = raw.indexOf(":");
	if (colon > 0 && colon < 80) {
		const name = raw.slice(0, colon).trim();
		const words = raw.slice(colon + 1).trim();
		return { ...(name ? { name } : {}), ...(words ? { words } : {}) };
	}
	return { name: raw };
}

export function isRememberPhrase(text: string): boolean {
	return /^(?:please\s+)?(?:remember|learn)\s+(?:how|what|this|that|from)\b/i.test(text.trim());
}

function compactDiff(diff: string, limit = 12): string[] {
	return diff
		.split(/\r?\n/)
		.filter((line) => !line.startsWith("--- ") && !line.startsWith("+++ "))
		.slice(0, limit);
}

function stepTitle(step: RewindStep, index: number): string {
	if (step.tool === "write" || step.tool === "edit") {
		return `${index}. Edit \`${step.displayPath}\` (${step.tool})`;
	}
	return `${index}. Run \`${step.tool}\` on \`${step.displayPath}\``;
}

function buildSkillBody(options: { title: string; words?: string; steps: RewindStep[] }): {
	description: string;
	body: string;
} {
	const files = [...new Set(options.steps.map((step) => step.displayPath))];
	const summary = options.words?.trim() || `a task touches ${files.join(", ")}`;
	const description = scrubSecrets(options.words?.trim() || `How to handle ${files[0] ?? options.title}`)
		.replace(/\s+/g, " ")
		.slice(0, 240);
	const lines: string[] = ["## When to use", "", summary, ""];
	if (files.length > 0) {
		lines.push(`Files involved: ${files.map((file) => `\`${file}\``).join(", ")}.`, "");
	}
	lines.push("## Exact steps", "");
	if (options.steps.length === 0) {
		lines.push(`1. ${summary}`);
	} else {
		for (const [index, step] of options.steps.entries()) {
			lines.push(stepTitle(step, index + 1));
			const diffLines = compactDiff(step.diff);
			if (diffLines.length > 0) {
				lines.push("", "   ```diff", ...diffLines.map((line) => `   ${line}`), "   ```");
			}
			lines.push("");
		}
	}
	const proof = [...options.steps].reverse().find((step) => step.proof);
	lines.push("## Proof", "");
	if (proof?.proof) {
		lines.push(
			`- \`${proof.proof.command}\` -> exit ${proof.proof.exitCode} (${proof.proof.passed ? "passed" : "failed"})`,
		);
	} else {
		lines.push("- No check was recorded with the original change. Run the project's tests before calling it done.");
	}
	lines.push("");
	return {
		description,
		body: scrubSecrets(lines.join("\n").trim()),
	};
}

/** Create or update a named skill from the latest file changes and/or the user's words. */
export function learnSkill(options: LearnRequest): SelfSkill {
	const rewind = new RewindStore(options.cwd);
	const allSteps = rewind.listSteps().filter((step) => step.kind !== "commit");
	const recent = allSteps.slice(-(options.maxSteps ?? 10));
	const parsed = parseLearnInput(options.name ?? "");
	const name = parsed.name?.trim();
	const words = options.words?.trim() || parsed.words?.trim();
	const steps = recent.filter((step) => step.kind !== "commit");
	if (steps.length === 0 && !words) {
		throw new Error(
			"no recent changes to learn from. pass words, for example: /learn fix tests: run npm test, then commit",
		);
	}
	const fallbackName = steps[0] ? `how to fix ${basename(steps[0]!.displayPath)}` : "learned workflow";
	const title = (name || fallbackName).replace(/\s+/g, " ").slice(0, 120);
	const store = new SelfStore(options.agentDir, options.cwd);
	const existing = store.findSkill(title);
	const built = buildSkillBody({ title, words, steps });
	if (existing) {
		return store.updateSkill(existing.slug, {
			title,
			description: built.description,
			body: built.body,
			reason: "learned from recent changes",
		});
	}
	return store.addSkill({
		title,
		description: built.description,
		body: built.body,
		reason: "learned from recent changes",
	});
}
