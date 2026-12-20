/** First-run setup keys stored in ~/.aurel/keys.json with mode 600. */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AuthOperationOptions, Credential, CredentialInfo, CredentialStore } from "@earendil-works/pi-ai";
import { getAgentDir } from "../config.ts";

export function getSetupKeysPath(agentDir: string = getAgentDir()): string {
	return join(agentDir, "keys.json");
}

/** Read saved provider keys. Missing or malformed files behave like an empty store. */
export function readSetupKeys(path: string = getSetupKeysPath()): Record<string, string> {
	if (!existsSync(path)) return {};
	try {
		const parsed: unknown = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
		const keys: Record<string, string> = {};
		for (const [provider, value] of Object.entries(parsed as Record<string, unknown>)) {
			if (typeof value === "string" && value.length > 0) keys[provider] = value;
		}
		return keys;
	} catch {
		return {};
	}
}

function writeSetupKeys(keys: Record<string, string>, path: string): void {
	const dir = dirname(path);
	if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
	writeFileSync(path, `${JSON.stringify(keys, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
	// Existing files keep their old mode on some platforms; enforce 600 every time.
	chmodSync(path, 0o600);
}

export function saveSetupKey(providerId: string, key: string, path: string = getSetupKeysPath()): void {
	const keys = readSetupKeys(path);
	keys[providerId] = key;
	writeSetupKeys(keys, path);
}

export function removeSetupKey(providerId: string, path: string = getSetupKeysPath()): void {
	if (!existsSync(path)) return;
	const keys = readSetupKeys(path);
	if (!(providerId in keys)) return;
	delete keys[providerId];
	writeSetupKeys(keys, path);
}

/**
 * Adds keys.json in front of the normal auth.json store. Keys saved by /setup
 * resolve through the same credential path as auth.json, without touching the
 * process environment or the session log.
 */
export class SetupKeyCredentialStore implements CredentialStore {
	private readonly delegate: CredentialStore;
	private readonly keysPath: string;

	constructor(delegate: CredentialStore, keysPath: string = getSetupKeysPath()) {
		this.delegate = delegate;
		this.keysPath = keysPath;
	}

	async read(providerId: string, options?: AuthOperationOptions): Promise<Credential | undefined> {
		options?.signal?.throwIfAborted();
		const stored = readSetupKeys(this.keysPath)[providerId];
		if (stored) return { type: "api_key", key: stored };
		return this.delegate.read(providerId, options);
	}

	async list(options?: AuthOperationOptions): Promise<readonly CredentialInfo[]> {
		options?.signal?.throwIfAborted();
		const entries = new Map((await this.delegate.list(options)).map((entry) => [entry.providerId, entry]));
		for (const [providerId, key] of Object.entries(readSetupKeys(this.keysPath))) {
			if (key) entries.set(providerId, { providerId, type: "api_key" });
		}
		return [...entries.values()];
	}

	async modify(
		providerId: string,
		fn: (current: Credential | undefined) => Promise<Credential | undefined>,
		options?: AuthOperationOptions,
	): Promise<Credential | undefined> {
		options?.signal?.throwIfAborted();
		const current = await this.read(providerId, options);
		const next = await fn(current);
		if (next === undefined) return current;
		if (next.type === "api_key" && next.key !== undefined) {
			saveSetupKey(providerId, next.key, this.keysPath);
			return next;
		}
		return this.delegate.modify(providerId, async () => next, options);
	}

	async delete(providerId: string, options?: AuthOperationOptions): Promise<void> {
		options?.signal?.throwIfAborted();
		removeSetupKey(providerId, this.keysPath);
		await this.delegate.delete(providerId, options);
	}
}
