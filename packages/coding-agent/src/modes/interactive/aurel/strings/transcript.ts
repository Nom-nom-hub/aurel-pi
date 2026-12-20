/** Transcript, tool, result and diff copy. */
export const TRANSCRIPT_STRINGS = {
	labels: {
		tool: "tool",
		result: "result",
		error: "error",
		notice: "notice",
	},
	status: {
		working: "working",
		done: "done",
		error: "error",
		stopped: "stopped",
	},
	resultTitle: (tool: string) => `result ${"·"} ${tool}`,
	errorTitle: "error",
	lineCount: (count: number) => `${count} ${count === 1 ? "line" : "lines"}`,
	expandHint: "ctrl+o",
	moreLines: (count: number) => `… ${count} more lines`,
	expandedHint: "ctrl+o close",
	errorPrefix: "error",
	stopped: "stopped",
	responseTruncated: "response was truncated before completion.",
	operationAborted: "operation aborted",
	unknownError: "unknown error",
} as const;
