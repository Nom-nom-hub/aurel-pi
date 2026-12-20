import { describe, expect, it } from "vitest";
import {
	discoverOllama,
	normalizeOllamaHost,
	ollamaApiBase,
	parseOllamaTags,
} from "../src/providers/ollama.ts";

describe("ollama discovery parsing", () => {
	it("reads every installed tag from /api/tags", () => {
		const payload = {
			models: [
				{ name: "qwen2.5-coder:7b", model: "qwen2.5-coder:7b" },
				{ name: "llama3.2:3b" },
				{ name: " qwen2.5-coder:7b " },
				{ name: "" },
				{ size: 123 },
				null,
			],
		};
		expect(parseOllamaTags(payload)).toEqual(["qwen2.5-coder:7b", "llama3.2:3b"]);
	});

	it("reads model ids from the OpenAI-compatible /v1/models shape", () => {
		expect(
			parseOllamaTags({
				object: "list",
				data: [{ id: "gemma3:4b" }, { id: "qwen2.5-coder:7b" }],
			}),
		).toEqual(["gemma3:4b", "qwen2.5-coder:7b"]);
	});

	it("returns an empty list for malformed payloads", () => {
		expect(parseOllamaTags(undefined)).toEqual([]);
		expect(parseOllamaTags("not json")).toEqual([]);
		expect(parseOllamaTags({ models: "nope" })).toEqual([]);
	});
});

describe("ollama host normalization", () => {
	it("defaults to http://localhost:11434", () => {
		expect(normalizeOllamaHost(undefined)).toBe("http://localhost:11434");
		expect(normalizeOllamaHost("   ")).toBe("http://localhost:11434");
		expect(ollamaApiBase(undefined)).toBe("http://localhost:11434/v1");
	});

	it("accepts host:port and full URLs, stripping trailing slashes", () => {
		expect(normalizeOllamaHost("192.168.1.5:11434")).toBe("http://192.168.1.5:11434");
		expect(normalizeOllamaHost("http://ollama-box:11434/")).toBe("http://ollama-box:11434");
		expect(normalizeOllamaHost("https://ollama.example.com/proxy/")).toBe("https://ollama.example.com/proxy");
		expect(ollamaApiBase("127.0.0.1:9999")).toBe("http://127.0.0.1:9999/v1");
	});
});

describe("discoverOllama", () => {
	const json = (value: unknown, status = 200) =>
		new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });

	it("uses /api/tags first", async () => {
		const urls: string[] = [];
		const result = await discoverOllama({
			host: "127.0.0.1:12345",
			fetch: async (input) => {
				urls.push(String(input));
				return json({ models: [{ name: "qwen2.5-coder:7b" }] });
			},
		});
		expect(urls).toEqual(["http://127.0.0.1:12345/api/tags"]);
		expect(result).toEqual({
			state: "ready",
			host: "http://127.0.0.1:12345",
			tags: ["qwen2.5-coder:7b"],
		});
	});

	it("falls back to /v1/models when /api/tags is missing", async () => {
		const urls: string[] = [];
		const result = await discoverOllama({
			host: "http://127.0.0.1:12345",
			fetch: async (input) => {
				urls.push(String(input));
				return String(input).endsWith("/api/tags")
					? json({ error: "not found" }, 404)
					: json({ data: [{ id: "gemma3:4b" }] });
			},
		});
		expect(urls).toEqual(["http://127.0.0.1:12345/api/tags", "http://127.0.0.1:12345/v1/models"]);
		expect(result.state).toBe("ready");
		expect(result.tags).toEqual(["gemma3:4b"]);
	});

	it("reports no-models when the server answers with an empty list", async () => {
		const result = await discoverOllama({
			host: "127.0.0.1:12345",
			fetch: async () => json({ models: [] }),
		});
		expect(result.state).toBe("no-models");
	});

	it("reports not-running when the connection fails and never throws", async () => {
		const result = await discoverOllama({
			host: "127.0.0.1:12345",
			fetch: async () => {
				throw new TypeError("fetch failed");
			},
		});
		expect(result.state).toBe("not-running");
	});

	it("times out quickly on a server that never answers", async () => {
		const started = Date.now();
		const result = await discoverOllama({
			host: "127.0.0.1:12345",
			timeoutMs: 50,
			fetch: (_input, init) =>
				new Promise((_resolve, reject) => {
					init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
				}),
		});
		expect(result.state).toBe("not-running");
		expect(Date.now() - started).toBeLessThan(1000);
	});
});
