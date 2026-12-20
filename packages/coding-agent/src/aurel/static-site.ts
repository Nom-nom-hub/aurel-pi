/** Static-site UI checks: playbook, local server, and a real headless-browser check. */
import { type ChildProcess, spawn } from "node:child_process";
import { type Dirent, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { basename, extname, join, resolve, sep } from "node:path";
import { recordProofUiCheck, type UiCheckProof } from "./proof.ts";

export const STATIC_SITE_UI_PLAYBOOK = `## Static-site UI playbook
For HTML/CSS sites, themes and mobile menus:
- Theme: define colors only as CSS variables on :root (for example --bg, --surface, --text, --accent). Never hardcode colors in sections, cards, headers, footers, or inline styles. Every area reads the variables.
- Default theme: use prefers-color-scheme when localStorage has no theme value. Save the chosen theme in localStorage and apply it to every section on load and on toggle.
- Theme toggle: a real <button> with an accessible name and aria-pressed. It changes the variables on the root so all sections change together.
- Hamburger menu: a real <button> with aria-label, aria-controls and aria-expanded. The menu panel has a visible background, sits above the page with z-index, and shows its links when open. Keep links focusable and close the menu with Escape or a link click.
- After changing a static-site UI, run the real browser check before calling it done: \`aurel ui-check\`. It serves the page, opens at phone width, clicks the menu and checks links are visible, and clicks the theme toggle and checks colors changed across sections.
- If no headless browser is available, say which check was skipped in the proof.`;

export type UiCheckStatus = "passed" | "failed" | "skipped";

export interface StaticSiteCheckResult {
	status: UiCheckStatus;
	url?: string;
	browser?: string;
	checkedAt: string;
	skipped: string[];
	menu?: { status: UiCheckStatus; detail: string; links?: number; visibleLinks?: number };
	theme?: { status: UiCheckStatus; detail: string; changedSections?: number; storage?: boolean };
	/** Uncaught page errors and console.error text seen while the check ran. */
	consoleErrors?: string[];
	notes: string[];
}

export interface StaticSiteCheckOptions {
	cwd: string;
	/** Override browser path for tests or unusual installs. */
	browserPath?: string;
	/** Skip discovery and return the skipped result (tests). */
	noBrowser?: boolean;
	timeoutMs?: number;
	/** Inject a driver result (tests of the proof and pass paths). */
	driver?: () => Promise<Omit<StaticSiteCheckResult, "checkedAt" | "url"> | undefined>;
}

const SITE_HTML = /\.html?$/i;
const UI_EXT = /\.(?:html?|css|scss|js|jsx|ts|tsx|vue|svelte|astro)$/i;

/** True when the project looks like a static HTML site. */
export function isStaticSite(cwd: string): boolean {
	const root = resolve(cwd);
	if (!existsSync(root)) return false;
	const hasHtml = (dir: string, depth = 0): boolean => {
		if (depth > 2) return false;
		let entries: Dirent[];
		try {
			entries = readdirSync(dir, { withFileTypes: true });
		} catch {
			return false;
		}
		return entries.some((entry) => {
			if (entry.name.startsWith(".") || entry.name === "node_modules") return false;
			if (entry.isFile()) return SITE_HTML.test(entry.name);
			if (entry.isDirectory()) return hasHtml(join(dir, entry.name), depth + 1);
			return false;
		});
	};
	return hasHtml(root);
}

/** True when a turn touched files that can change static-site UI behavior. */
export function uiFilesChanged(files: readonly string[]): boolean {
	return files.some((file) => UI_EXT.test(file.replace(/\\/g, "/")));
}

export function uiEntryPoint(cwd: string): string | undefined {
	const root = resolve(cwd);
	for (const candidate of ["index.html", "public/index.html", "src/index.html", "site/index.html", "www/index.html"]) {
		if (existsSync(join(root, candidate))) return join(root, candidate);
	}
	try {
		const entry = readdirSync(root, { withFileTypes: true }).find(
			(item) => item.isFile() && SITE_HTML.test(item.name),
		);
		return entry ? join(root, entry.name) : undefined;
	} catch {
		return undefined;
	}
}

const MIME: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".htm": "text/html; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".svg": "image/svg+xml",
	".ico": "image/x-icon",
	".wasm": "application/wasm",
};

/** Serve a static site on a loopback port for the browser check. */
export async function startStaticServer(
	rootDir: string,
): Promise<{ url: string; server: Server; close: () => Promise<void> }> {
	const root = resolve(rootDir);
	const entry = uiEntryPoint(root);
	const baseDir = entry ? resolve(entry, "..") : root;
	const server = createServer((request, response) => {
		let pathname = "/";
		try {
			pathname = decodeURIComponent(new URL(request.url ?? "/", "http://127.0.0.1").pathname);
		} catch {
			response.writeHead(400).end("bad path");
			return;
		}
		const requested = resolve(baseDir, `.${pathname}`);
		const inside = requested === baseDir || requested.startsWith(`${baseDir}${sep}`);
		const file =
			inside && existsSync(requested) && statSync(requested).isFile()
				? requested
				: inside && existsSync(requested) && statSync(requested).isDirectory()
					? join(requested, "index.html")
					: join(baseDir, "index.html");
		if (!existsSync(file) || !statSync(file).isFile()) {
			response.writeHead(404, { "content-type": "text/plain" }).end("not found");
			return;
		}
		try {
			const body = readFileSync(file);
			response.writeHead(200, {
				"content-type": MIME[extname(file).toLowerCase()] ?? "application/octet-stream",
				"cache-control": "no-store",
			});
			response.end(body);
		} catch {
			response.writeHead(500).end("read failed");
		}
	});
	await new Promise<void>((done, fail) => {
		server.once("error", fail);
		server.listen(0, "127.0.0.1", () => done());
	});
	const address = server.address();
	const port = typeof address === "object" && address ? address.port : 0;
	const entryRel = entry ? `/${basename(entry)}` : "/index.html";
	return {
		url: `http://127.0.0.1:${port}${entryRel}`,
		server,
		close: () => new Promise<void>((done) => server.close(() => done())),
	};
}

const BROWSER_CANDIDATES = [
	process.env.AUREL_BROWSER_PATH,
	process.env.CHROME_PATH,
	process.env.CHROMIUM_PATH,
	process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
	"/usr/bin/google-chrome",
	"/usr/bin/google-chrome-stable",
	"/usr/bin/chromium",
	"/usr/bin/chromium-browser",
	"/usr/bin/microsoft-edge",
	"/snap/bin/chromium",
	"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
	"/Applications/Chromium.app/Contents/MacOS/Chromium",
	"/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
	"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
	"C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
	"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
];

function findOnPath(names: string[]): string | undefined {
	const pathEnv = process.env.PATH ?? "";
	const dirs = pathEnv.split(process.platform === "win32" ? ";" : ":");
	const exts = process.platform === "win32" ? [".exe", ".cmd", ""] : [""];
	for (const name of names) {
		for (const dir of dirs) {
			for (const ext of exts) {
				const candidate = join(dir, `${name}${ext}`);
				if (candidate && existsSync(candidate)) return candidate;
			}
		}
	}
	return undefined;
}

/** Find a Chromium-based browser for the real check. */
export function detectHeadlessBrowser(override?: string): string | undefined {
	const explicit = override ?? process.env.AUREL_BROWSER_PATH;
	if (explicit) return existsSync(explicit) ? explicit : undefined;
	for (const candidate of BROWSER_CANDIDATES) {
		if (candidate && existsSync(candidate)) return candidate;
	}
	return findOnPath([
		"google-chrome",
		"google-chrome-stable",
		"chromium",
		"chromium-browser",
		"microsoft-edge",
		"msedge",
		"chrome",
	]);
}

class CdpClient {
	private ws: WebSocket;
	private nextId = 1;
	private pending = new Map<number, { done: (value: unknown) => void; fail: (error: Error) => void }>();
	private events = new Map<string, Array<(params?: unknown) => void>>();

	constructor(ws: WebSocket) {
		this.ws = ws;
		ws.addEventListener("message", (event) => {
			let message: { id?: number; result?: unknown; error?: { message?: string }; method?: string };
			try {
				message = JSON.parse(String(event.data));
			} catch {
				return;
			}
			if (typeof message.id === "number") {
				const item = this.pending.get(message.id);
				if (!item) return;
				this.pending.delete(message.id);
				if (message.error) item.fail(new Error(message.error.message ?? "CDP error"));
				else item.done(message.result);
				return;
			}
			if (message.method) {
				const params = (message as { params?: unknown }).params;
				for (const listener of this.events.get(message.method) ?? []) listener(params);
			}
		});
		ws.addEventListener("close", () => {
			for (const item of this.pending.values()) item.fail(new Error("browser connection closed"));
			this.pending.clear();
		});
	}

	on(method: string, listener: (params?: unknown) => void): void {
		const list = this.events.get(method) ?? [];
		list.push(listener);
		this.events.set(method, list);
	}

	send<T = unknown>(method: string, params: Record<string, unknown> = {}, timeoutMs = 15_000): Promise<T> {
		const id = this.nextId++;
		return new Promise<T>((done, fail) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				fail(new Error(`CDP timeout: ${method}`));
			}, timeoutMs);
			this.pending.set(id, {
				done: (value) => {
					clearTimeout(timer);
					done(value as T);
				},
				fail: (error) => {
					clearTimeout(timer);
					fail(error);
				},
			});
			this.ws.send(JSON.stringify({ id, method, params }));
		});
	}

	close(): void {
		try {
			this.ws.close();
		} catch {
			// Already closed.
		}
	}
}

function connect(url: string): Promise<WebSocket> {
	return new Promise((done, fail) => {
		const ws = new WebSocket(url);
		const timer = setTimeout(() => fail(new Error("browser websocket timeout")), 10_000);
		ws.addEventListener("open", () => {
			clearTimeout(timer);
			done(ws);
		});
		ws.addEventListener("error", () => {
			clearTimeout(timer);
			fail(new Error("browser websocket failed"));
		});
	});
}

async function launchBrowser(browser: string): Promise<{ child: ChildProcess; port: number; userDir: string }> {
	const userDir = mkdtempSync(join(tmpdir(), "aurel-ui-check-"));
	const args = [
		"--headless=new",
		"--disable-gpu",
		"--no-sandbox",
		"--disable-dev-shm-usage",
		"--hide-scrollbars",
		"--remote-debugging-port=0",
		`--user-data-dir=${userDir}`,
		"about:blank",
	];
	const child = spawn(browser, args, { stdio: ["ignore", "ignore", "pipe"] });
	let stderr = "";
	const port = await new Promise<number>((done, fail) => {
		const timer = setTimeout(
			() =>
				fail(
					new Error(
						`headless browser did not start${stderr.trim() ? `: ${stderr.trim().split(/\r?\n/).at(-1)}` : ""}`,
					),
				),
			12_000,
		);
		child.stderr?.on("data", (chunk) => {
			stderr += String(chunk);
			const match = stderr.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
			if (match) {
				clearTimeout(timer);
				done(Number(match[1]));
			}
		});
		child.once("error", (error) => {
			clearTimeout(timer);
			fail(error);
		});
		child.once("exit", (code) => {
			clearTimeout(timer);
			fail(
				new Error(
					`headless browser exited early (${code ?? "signal"})${stderr.trim() ? `: ${stderr.trim().split(/\r?\n/).at(-1)}` : ""}`,
				),
			);
		});
	});
	return { child, port, userDir };
}

const INSPECT_MENU_SCRIPT = `(() => {
	const labelOf = (el) => [el.getAttribute('aria-label') || '', el.id || '', typeof el.className === 'string' ? el.className : '', el.getAttribute('data-menu-toggle') || '', el.textContent || ''].join(' ').toLowerCase();
	const controls = (el) => (el.getAttribute('aria-controls') || '').toLowerCase();
	const buttons = [...document.querySelectorAll('button, [role="button"], [data-menu-toggle]')];
	const menuButton = buttons.find((el) => {
		const label = labelOf(el);
		if (/theme|dark|light|color|moon|sun/.test(label) && !/menu|nav|hamburger/.test(label)) return false;
		return /menu|hamburger|nav|drawer/.test(label) || /menu|nav|drawer/.test(controls(el)) || el.getAttribute('aria-expanded') !== null;
	});
	if (!menuButton) return { ok: false, detail: 'no hamburger menu button found', links: 0, visible: 0 };
	const beforeExpanded = menuButton.getAttribute('aria-expanded');
	menuButton.click();
	const roots = [document.querySelector('nav'), ...(controls(menuButton) ? [document.getElementById(controls(menuButton))] : []), ...document.querySelectorAll('[role="navigation"], .nav-menu, .mobile-menu, .menu-panel, #nav, #menu, #mobile-menu, [id*="menu" i], [class*="menu" i]')].filter(Boolean);
	const links = [...new Set(roots.flatMap((root) => [...root.querySelectorAll('a[href]')]))];
	const visible = links.filter((link) => {
		const style = getComputedStyle(link);
		const rect = link.getBoundingClientRect();
		if (rect.width < 2 || rect.height < 2 || style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) < 0.05) return false;
		const x = Math.min(window.innerWidth - 1, Math.max(0, rect.left + rect.width / 2));
		const y = Math.min(window.innerHeight - 1, Math.max(0, rect.top + rect.height / 2));
		const top = document.elementFromPoint(x, y);
		return Boolean(top && (top === link || link.contains(top) || top.contains(link)));
	});
	const panel = links[0] && links[0].parentElement;
	const panelStyle = panel ? getComputedStyle(panel) : null;
	const hasBackground = panelStyle ? !/rgba?\\(0, 0, 0, 0\\)|transparent/.test(panelStyle.backgroundColor) : false;
	const detail = visible.length > 0
		? visible.length + ' menu link(s) visible after click' + (hasBackground ? '; panel has a background' : '; panel background is transparent')
		: 'menu clicked but no links are visible';
	return { ok: visible.length > 0, detail, links: links.length, visible: visible.length, ariaExpanded: menuButton.getAttribute('aria-expanded'), beforeExpanded, hasBackground };
})()`;

const INSPECT_THEME_SCRIPT = `(() => {
	const labelOf = (el) => [el.getAttribute('aria-label') || '', el.id || '', typeof el.className === 'string' ? el.className : '', el.getAttribute('data-theme-toggle') || '', el.textContent || ''].join(' ').toLowerCase();
	const buttons = [...document.querySelectorAll('button, [role="button"], [data-theme-toggle], input[type="checkbox"]')];
	const themeButton = buttons.find((el) => /theme|dark|light|color.?mode|moon|sun/.test(labelOf(el)) && !/menu|hamburger|nav/.test(labelOf(el)));
	if (!themeButton) return { ok: false, detail: 'no theme toggle button found', changed: 0 };
	const read = () => {
		const root = getComputedStyle(document.documentElement);
		const selectors = ['body', 'header', 'main', 'footer', 'section', 'nav'];
		const elements = selectors.flatMap((selector) => [...document.querySelectorAll(selector)]).slice(0, 12);
		const vars = ['--bg', '--background', '--bg-color', '--surface', '--card', '--panel', '--text', '--color', '--fg', '--fg-color', '--accent'];
		return {
			vars: vars.map((name) => root.getPropertyValue(name).trim()).join('|'),
			elements: elements.map((el) => { const s = getComputedStyle(el); return [s.color, s.backgroundColor, s.borderTopColor].join('|'); }),
		};
	};
	const before = read();
	themeButton.click();
	const after = read();
	const changed = before.elements.reduce((count, value, index) => count + (after.elements[index] !== value ? 1 : 0), 0) + (before.vars !== after.vars ? 1 : 0);
	let storage = '';
	try { storage = Object.keys(localStorage).map((key) => key + '=' + localStorage.getItem(key)).join(';'); } catch {}
	const detail = changed >= 2 ? 'colors changed across ' + Math.min(changed, before.elements.length) + ' section(s)' : 'colors changed in only ' + changed + ' place(s); sections kept hardcoded colors';
	return { ok: changed >= 2, detail, changed, sections: before.elements.length, storage: Boolean(storage), varsChanged: before.vars !== after.vars };
})()`;

function skippedResult(reason: string, skipped: string[], notes: string[] = []): StaticSiteCheckResult {
	return {
		status: "skipped",
		checkedAt: new Date().toISOString(),
		skipped,
		consoleErrors: [],
		notes: [reason, ...notes],
	};
}

/** Run the real browser check. Without a headless browser, report exactly which checks were skipped. */
export async function runStaticSiteUiCheck(options: StaticSiteCheckOptions): Promise<StaticSiteCheckResult> {
	const cwd = resolve(options.cwd);
	if (options.driver) {
		const injected = await options.driver();
		if (injected) return { ...injected, checkedAt: new Date().toISOString() };
	}
	if (!isStaticSite(cwd))
		return skippedResult("no static HTML page found in this project", ["mobile menu", "theme toggle"]);
	const browser = options.noBrowser ? undefined : detectHeadlessBrowser(options.browserPath);
	if (!browser) {
		return skippedResult(
			"no headless Chromium/Chrome/Edge browser found; set AUREL_BROWSER_PATH or install Chrome or Chromium",
			["mobile menu", "theme toggle"],
		);
	}
	let server: Awaited<ReturnType<typeof startStaticServer>> | undefined;
	let child: ChildProcess | undefined;
	let userDir: string | undefined;
	let client: CdpClient | undefined;
	const consoleErrors: string[] = [];
	try {
		server = await startStaticServer(cwd);
		const launched = await launchBrowser(browser);
		child = launched.child;
		userDir = launched.userDir;
		const version = (await (await fetch(`http://127.0.0.1:${launched.port}/json/version`)).json()) as {
			webSocketDebuggerUrl?: string;
		};
		if (!version.webSocketDebuggerUrl) throw new Error("browser did not expose a DevTools endpoint");
		const browserWs = await connect(version.webSocketDebuggerUrl);
		const browserClient = new CdpClient(browserWs);
		const target = await browserClient.send<{ targetId: string }>("Target.createTarget", { url: "about:blank" });
		const list = (await (await fetch(`http://127.0.0.1:${launched.port}/json/list`)).json()) as Array<{
			id: string;
			webSocketDebuggerUrl?: string;
		}>;
		const page = list.find((item) => item.id === target.targetId) ?? list.find((item) => item.webSocketDebuggerUrl);
		if (!page?.webSocketDebuggerUrl) throw new Error("browser page target was not available");
		const ws = await connect(page.webSocketDebuggerUrl);
		client = new CdpClient(ws);
		browserClient.close();
		const recordConsoleError = (text: string) => {
			const clean = text.trim();
			if (clean && consoleErrors.length < 25 && !consoleErrors.includes(clean))
				consoleErrors.push(clean.slice(0, 400));
		};
		client.on("Runtime.exceptionThrown", (params) => {
			const record = params as
				| { exceptionDetails?: { text?: string; exception?: { description?: string } } }
				| undefined;
			const details = record?.exceptionDetails;
			recordConsoleError(details?.exception?.description ?? details?.text ?? "uncaught page error");
		});
		client.on("Runtime.consoleAPICalled", (params) => {
			const record = params as
				| { type?: string; args?: Array<{ value?: unknown; description?: string }> }
				| undefined;
			if (record?.type !== "error" && record?.type !== "assert") return;
			const text = (record.args ?? [])
				.map((arg) => (arg.value !== undefined ? String(arg.value) : (arg.description ?? "")))
				.join(" ");
			recordConsoleError(text || "console error");
		});
		await client.send("Page.enable");
		await client.send("Runtime.enable");
		await client.send("Emulation.setDeviceMetricsOverride", {
			width: 390,
			height: 844,
			deviceScaleFactor: 2,
			mobile: true,
		});
		const loaded = new Promise<void>((done) => client!.on("Page.loadEventFired", () => done()));
		await client.send("Page.navigate", { url: server.url });
		await Promise.race([loaded, new Promise<void>((done) => setTimeout(done, options.timeoutMs ?? 10_000))]);
		await client.send("Runtime.evaluate", {
			expression: "new Promise((done) => setTimeout(done, 250))",
			awaitPromise: true,
			returnByValue: true,
		});
		const evalScript = async <T>(expression: string): Promise<T> => {
			const result = await client!.send<{ result?: { value?: T }; exceptionDetails?: { text?: string } }>(
				"Runtime.evaluate",
				{
					expression,
					returnByValue: true,
					awaitPromise: true,
				},
			);
			if (result.exceptionDetails) throw new Error(result.exceptionDetails.text ?? "page script failed");
			return result.result?.value as T;
		};
		const menu = await evalScript<{
			ok: boolean;
			detail: string;
			links?: number;
			visible?: number;
			ariaExpanded?: string | null;
		}>(INSPECT_MENU_SCRIPT);
		const theme = await evalScript<{
			ok: boolean;
			detail: string;
			changed?: number;
			storage?: boolean;
			sections?: number;
		}>(INSPECT_THEME_SCRIPT);
		const passed = menu.ok && theme.ok;
		const result: StaticSiteCheckResult = {
			status: passed ? "passed" : "failed",
			url: server.url,
			browser,
			checkedAt: new Date().toISOString(),
			skipped: [],
			menu: {
				status: menu.ok ? "passed" : "failed",
				detail: menu.detail,
				links: menu.links ?? 0,
				visibleLinks: menu.visible ?? 0,
			},
			theme: {
				status: theme.ok ? "passed" : "failed",
				detail: theme.detail,
				changedSections: theme.changed ?? 0,
				storage: Boolean(theme.storage),
			},
			consoleErrors,
			notes: [
				`opened ${server.url} at phone width 390x844`,
				`menu: ${menu.detail}`,
				`theme: ${theme.detail}${theme.storage ? " (saved in localStorage)" : " (not saved in localStorage)"}`,
				...(consoleErrors.length > 0 ? [`console errors: ${consoleErrors.length}`] : []),
			],
		};
		return result;
	} catch (error) {
		return {
			status: "failed",
			...(server ? { url: server.url } : {}),
			browser,
			checkedAt: new Date().toISOString(),
			skipped: [],
			menu: { status: "failed", detail: "check did not complete" },
			theme: { status: "failed", detail: "check did not complete" },
			consoleErrors,
			notes: [`browser check failed: ${error instanceof Error ? error.message : String(error)}`],
		};
	} finally {
		client?.close();
		if (child && !child.killed) {
			try {
				child.kill("SIGKILL");
			} catch {
				// Already gone.
			}
		}
		if (userDir) {
			try {
				rmSync(userDir, { recursive: true, force: true });
			} catch {
				// Temp cleanup is best-effort.
			}
		}
		await server?.close();
	}
}

/** Convert to the proof record shape. */
export function toUiCheckProof(result: StaticSiteCheckResult): UiCheckProof {
	return {
		status: result.status,
		checkedAt: result.checkedAt,
		skipped: result.skipped,
		details: result.notes,
		...(result.browser ? { browser: result.browser } : {}),
		...(result.menu ? { menu: result.menu.detail } : {}),
		...(result.theme ? { theme: result.theme.detail } : {}),
	};
}

/** Run the check, save it into the proof record, and return the result. */
export async function runAndRecordStaticSiteCheck(options: StaticSiteCheckOptions): Promise<StaticSiteCheckResult> {
	const result = await runStaticSiteUiCheck(options);
	recordProofUiCheck(options.cwd, toUiCheckProof(result));
	return result;
}

export function formatStaticSiteCheck(result: StaticSiteCheckResult): string[] {
	const lines: string[] = [];
	if (result.status === "skipped") {
		lines.push(`static-site UI check skipped: ${result.skipped.join(", ") || "all checks"}`);
		for (const note of result.notes) lines.push(`skipped because: ${note}`);
		return lines;
	}
	lines.push(`static-site UI check ${result.status}: ${result.url ?? "local page"}`);
	lines.push(`- mobile menu: ${result.menu?.status ?? "not run"} — ${result.menu?.detail ?? "no detail"}`);
	lines.push(`- theme toggle: ${result.theme?.status ?? "not run"} — ${result.theme?.detail ?? "no detail"}`);
	for (const note of result.notes) lines.push(`- ${note}`);
	return lines;
}
