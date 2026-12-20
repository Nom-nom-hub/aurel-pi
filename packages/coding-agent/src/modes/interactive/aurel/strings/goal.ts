/** Overnight goal summary card copy. */
export const GOAL_STRINGS = {
	title: "goal",
	done: "done",
	stopped: "stopped",
	report: (path: string) => `morning report: ${path}`,
	usage: (steps: number, minutes: number, tokens: number, cost: string) =>
		`${steps} ${steps === 1 ? "step" : "steps"} · ${minutes}m · ${tokens} tokens · ${cost}`,
	left: "left",
	failed: "failed",
	none: "- none",
	proof: "proof",
} as const;
