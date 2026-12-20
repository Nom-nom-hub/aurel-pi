/** Welcome screen copy and the hand-written 5-row wordmark. */
export const WELCOME_STRINGS = {
	tagline: "point it at your code. it reads before it writes.",
	suggestions: [
		"explain this repository",
		"find the riskiest code",
		"write a test for the main path",
	],
} as const;

/** Five hand-drawn rows, 29 columns wide, one 5x5 glyph per letter. */
export const AUREL_WORDMARK_ROWS = [
	" ███  █   █ █ ██  █████ ██   ",
	"█   █ █   █ ██  █ █     █    ",
	"█████ █   █ █   █ █████ █    ",
	"█   █ █   █ █   █ █     █    ",
	"█   █  ███  █   █ █████ █████",
] as const;
