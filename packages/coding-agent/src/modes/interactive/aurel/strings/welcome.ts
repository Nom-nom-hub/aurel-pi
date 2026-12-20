/** Welcome screen copy and the two hand-written 5-row wordmark variants. */
export const WELCOME_STRINGS = {
	tagline: "point it at your code. it reads before it writes.",
	suggestions: [
		"explain this repository",
		"find the riskiest code",
		"write a test for the main path",
	],
} as const;

/**
 * Half-block glyph table, 5 rows by 5 cells per letter, joined with 1-cell gaps.
 * Uses only ▀ ▄ ▌ ▐ and spaces.
 */
export const AUREL_WORDMARK_B = [
	" ▄▀▄  ▐   ▌ ▐▀▀▄   ▄▀▄  ▐▄▄  ",
	"▐   ▌ ▐   ▌ ▐   ▌ ▐   ▌ ▐    ",
	"▐▄▄▄▌ ▐   ▌ ▐   ▌ ▐▄▄▄▌ ▐    ",
	"▐   ▌ ▐   ▌ ▐   ▌ ▐     ▐    ",
	"▐   ▌  ▄▄▄  ▐   ▌  ▀▀▀  ▐▄▄▄ ",
] as const;

/** Same half-block mark, leaning right one cell per row. */
export const AUREL_WORDMARK_A = [
	AUREL_WORDMARK_B[0],
	` ${AUREL_WORDMARK_B[1]}`,
	`  ${AUREL_WORDMARK_B[2]}`,
	`   ${AUREL_WORDMARK_B[3]}`,
	`    ${AUREL_WORDMARK_B[4]}`,
] as const;
