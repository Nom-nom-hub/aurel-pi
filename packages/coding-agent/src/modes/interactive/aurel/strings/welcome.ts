/** Welcome screen copy and the block-glyph wordmark candidates kept for reference. */
export const WELCOME_STRINGS = {
	wordmark: "a u r e l",
	tagline: "point it at your code. it reads before it writes.",
	suggestions: [
		"explain this repository",
		"find the riskiest code",
		"write a test for the main path",
	],
} as const;

/**
 * Half-block glyph table, 5 rows by 5 cells per letter, joined with 1-cell gaps.
 * Uses only ▀ ▄ ▌ ▐ and spaces. Kept as an unused candidate; the welcome screen
 * uses the single-row `a u r e l` wordmark instead.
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
