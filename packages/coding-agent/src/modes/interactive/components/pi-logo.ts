import { theme } from "../theme/theme.ts";

/**
 * AUREL has no logo art. The wordmark is lowercase italic bold amber; the small
 * header lines stay as two text rows so older callers keep their shape.
 */
export function piLogoLines(): [string, string] {
	return [aurelWordmark(), ""];
}

/** The fullscreen shell draws its own top rail; regular mode uses the text wordmark. */
export function supportsPiLogo(): boolean {
	return false;
}

/** Text wordmark: lowercase italic bold amber `aurel`. */
export function piWordmark(): string {
	return aurelWordmark();
}

export function aurelWordmark(): string {
	return theme.bold(theme.italic(theme.fg("accent", "aurel")));
}
