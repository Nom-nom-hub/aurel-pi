/** Prompt card copy. */
export const PROMPT_STRINGS = {
	placeholder: "ask aurel to read, change, or explain your code",
	setupPlaceholder: "run /setup to connect a model",
	promptMark: "›",
	busyElapsed: (elapsed: string) => elapsed,
	spinnerFrames: ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"],
} as const;
