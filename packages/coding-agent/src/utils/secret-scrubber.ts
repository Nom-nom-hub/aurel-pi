/** Remove obvious secrets from text before it is stored in sessions, transcripts, or logs. */

const REDACTED = "[REDACTED]";

const SECRET_PATTERNS: Array<{ pattern: RegExp; replace: string | ((match: string, ...groups: string[]) => string) }> = [
	// Authorization headers and bearer tokens.
	{ pattern: /(Bearer)\s+[A-Za-z0-9._~+/=-]{8,}/gi, replace: `$1 ${REDACTED}` },
	{ pattern: /(Basic)\s+[A-Za-z0-9+/=]{12,}/gi, replace: `$1 ${REDACTED}` },
	// Common API key and token shapes.
	{ pattern: /\b(?:sk|rk|pk)-(?:[A-Za-z0-9]+-)*[A-Za-z0-9_-]{8,}(?![A-Za-z0-9_-])/gi, replace: REDACTED },
	{ pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, replace: REDACTED },
	{ pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, replace: REDACTED },
	{ pattern: /\bAKIA[0-9A-Z]{16}\b/g, replace: REDACTED },
	{ pattern: /\bAIza[0-9A-Za-z_-]{30,}\b/g, replace: REDACTED },
	{ pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, replace: REDACTED },
	{ pattern: /\bglpat-[A-Za-z0-9_-]{16,}\b/g, replace: REDACTED },
	{ pattern: /\bnpm_[A-Za-z0-9]{20,}\b/g, replace: REDACTED },
	{ pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, replace: REDACTED },
	// KEY=value / "api_key": "value" style assignments with secret-looking names.
	{
		pattern:
			/(\b[A-Za-z0-9_]*(?:API[_-]?KEY|TOKEN|SECRET|PASSWORD|PASSWD|ACCESS[_-]?KEY)[A-Za-z0-9_]*\s*[:=]\s*)(["']?)([^\s"'`]{6,})/gi,
		replace: (_match, prefix: string, quote: string) => `${prefix}${quote}${REDACTED}`,
	},
];

/** Replace secret-looking values with [REDACTED]. Safe to call repeatedly. */
export function scrubSecrets(text: string): string {
	if (!text) return text;
	let result = text;
	for (const { pattern, replace } of SECRET_PATTERNS) {
		pattern.lastIndex = 0;
		result = result.replace(pattern, replace as any);
	}
	return result;
}

/** Recursively scrub strings in plain arrays and objects. Returns the same reference when nothing changed. */
export function scrubSecretsDeep<T>(value: T): T {
	if (typeof value === "string") {
		const scrubbed = scrubSecrets(value);
		return (scrubbed === value ? value : scrubbed) as T;
	}
	if (Array.isArray(value)) {
		let changed = false;
		const next = value.map((item) => {
			const scrubbed = scrubSecretsDeep(item);
			if (scrubbed !== item) changed = true;
			return scrubbed;
		});
		return (changed ? next : value) as T;
	}
	if (value && typeof value === "object") {
		const record = value as Record<string, unknown>;
		let changed = false;
		const next: Record<string, unknown> = {};
		for (const [key, item] of Object.entries(record)) {
			const scrubbed = scrubSecretsDeep(item);
			if (scrubbed !== item) changed = true;
			next[key] = scrubbed;
		}
		return (changed ? next : value) as T;
	}
	return value;
}
