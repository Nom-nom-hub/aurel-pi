/**
 * Separate reasoning that a provider sends inside reply text from the visible answer.
 * Providers normally stream thinking blocks, but some send `<think>...</think>` tags
 * inside `text`. The answer must never carry those tags or the reasoning inside it.
 */

const REASONING_TAG_NAMES = ["think", "thinking", "reasoning", "thought"] as const;

export interface SplitReasoning {
	thinking: string;
	text: string;
}

const REASONING_BLOCK = /<(think|thinking|reasoning|thought)>([\s\S]*?)(?:<\/\1>|$)/gi;

/** Remove inline reasoning tags from text and return the reasoning separately. */
export function splitReasoningFromText(text: string, options: { streaming?: boolean } = {}): SplitReasoning {
	let clean = "";
	let lastIndex = 0;
	const thinkingParts: string[] = [];

	REASONING_BLOCK.lastIndex = 0;
	let match: RegExpExecArray | null = REASONING_BLOCK.exec(text);
	while (match !== null) {
		clean += text.slice(lastIndex, match.index);
		const reasoning = (match[2] ?? "").trim();
		if (reasoning) thinkingParts.push(reasoning);
		lastIndex = REASONING_BLOCK.lastIndex;
		match = REASONING_BLOCK.exec(text);
	}
	clean += text.slice(lastIndex);

	// While streaming, a chunk can end part-way through an opening tag. Hold that fragment
	// back so it never flashes inside the reply; the next chunk completes the tag.
	if (options.streaming) {
		const open = clean.lastIndexOf("<");
		if (open !== -1) {
			const tail = clean.slice(open + 1).toLowerCase();
			if (tail.length <= "thinking".length && REASONING_TAG_NAMES.some((name) => name.startsWith(tail))) {
				clean = clean.slice(0, open);
			}
		}
	}

	return { thinking: thinkingParts.join("\n\n"), text: clean };
}

/** Return reply text with any inline reasoning removed. */
export function stripInlineReasoning(text: string): string {
	return splitReasoningFromText(text).text;
}
