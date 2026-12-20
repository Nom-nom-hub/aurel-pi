import type { AssistantMessage } from "@earendil-works/pi-ai";
import { getCapabilities, setCapabilities } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import { splitReasoningFromText } from "../src/aurel/reasoning.ts";
import { AssistantMessageComponent } from "../src/modes/interactive/components/assistant-message.ts";
import { AurelAssistantMessage } from "../src/modes/interactive/aurel/transcript.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

process.env.COLORTERM = "truecolor";
setCapabilities({ ...getCapabilities(), trueColor: true });

const MUTED_EMBER = "38;2;139;147;167";

function createAssistantMessage(content: AssistantMessage["content"]): AssistantMessage {
	return {
		role: "assistant",
		content,
		api: "openai-completions",
		provider: "openai",
		model: "test-model",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp: Date.now(),
	};
}

function inlineTag(name: string, content: string): string {
	return ["<", name, ">", content, "</", name, ">"].join("");
}

function lineOf(lines: readonly string[], text: string): number {
	return lines.findIndex((line) => stripAnsi(line).includes(text));
}

describe("inline reasoning separation", () => {
	it.each([
		["think", "private chain", "Visible answer"],
		["thinking", "private chain", "Visible answer"],
		["reasoning", "private chain", "Visible answer"],
		["thought", "private chain", "Visible answer"],
	])("removes <%s> reasoning from reply text", (tag, reasoning, answer) => {
		const split = splitReasoningFromText(`${inlineTag(tag, reasoning)}\n\n${answer}`);
		expect(split.thinking).toBe(reasoning);
		expect(split.text.trim()).toBe(answer);
	});

	it("keeps an unclosed reasoning tag in thinking while streaming", () => {
		const split = splitReasoningFromText(`Visible answer\n<thinking>still deciding`, { streaming: true });
		expect(split.thinking).toBe("still deciding");
		expect(split.text.trim()).toBe("Visible answer");
	});

	it("holds a partial opening tag back while streaming", () => {
		expect(splitReasoningFromText("Visible answer\n<thi", { streaming: true }).text.trim()).toBe("Visible answer");
	});
});

describe("thinking block frames", () => {
	it("renders a labelled muted thinking block above the clean reply in the live component", () => {
		initTheme("ember");
		const component = new AssistantMessageComponent(
			createAssistantMessage([
				{ type: "thinking", thinking: "weigh the options first" },
				{ type: "text", text: "Final answer." },
			]),
		);
		const lines = component.render(80);
		const label = lineOf(lines, "thinking");
		const reasoning = lineOf(lines, "weigh the options first");
		const answer = lineOf(lines, "Final answer.");
		expect(label).toBeGreaterThanOrEqual(0);
		expect(reasoning).toBeGreaterThan(label);
		expect(answer).toBeGreaterThan(reasoning);
		expect(lines[label]).toContain(MUTED_EMBER);
		expect(lines[reasoning]).toContain(MUTED_EMBER);
		expect(lines[answer]).not.toContain(MUTED_EMBER);
		expect(stripAnsi(lines.join("\n"))).not.toContain("<thinking>");
	});

	it("moves inline provider reasoning into the thinking block and leaves the answer clean", () => {
		initTheme("ember");
		const component = new AssistantMessageComponent(
			createAssistantMessage([
				{ type: "text", text: `${inlineTag("think", "secret chain of thought")}\n\nClean reply body.` },
			]),
		);
		const lines = component.render(80);
		const rendered = stripAnsi(lines.join("\n"));
		const label = lineOf(lines, "thinking");
		const reasoning = lineOf(lines, "secret chain of thought");
		const answer = lineOf(lines, "Clean reply body.");
		expect(label).toBeGreaterThanOrEqual(0);
		expect(reasoning).toBeGreaterThan(label);
		expect(answer).toBeGreaterThan(reasoning);
		expect(rendered).not.toContain("<think>");
		expect(rendered).not.toContain("</think>");
		expect(lines[label]).toContain(MUTED_EMBER);
		expect(lines[reasoning]).toContain(MUTED_EMBER);
		expect(lines[answer]).not.toContain(MUTED_EMBER);
	});

	it("renders inline reasoning as its own labelled block in the transcript component", () => {
		initTheme("ember");
		const lines = new AurelAssistantMessage([
			{ kind: "text", text: `${inlineTag("thinking", "private reasoning")}\n\nclean answer` },
		]).render(80);
		const rendered = stripAnsi(lines.join("\n"));
		const thinkingLabel = lineOf(lines, "thinking");
		const reasoning = lineOf(lines, "private reasoning");
		const answerLabel = lineOf(lines, "aurel");
		const answer = lineOf(lines, "clean answer");
		expect(thinkingLabel).toBeGreaterThanOrEqual(0);
		expect(reasoning).toBeGreaterThan(thinkingLabel);
		expect(answerLabel).toBeGreaterThan(reasoning);
		expect(answer).toBeGreaterThan(answerLabel);
		expect(lines[reasoning]).toContain(MUTED_EMBER);
		expect(rendered).not.toContain("<thinking>");
	});
});
