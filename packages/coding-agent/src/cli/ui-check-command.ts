/** `aurel ui-check`: serve a static site and run the real mobile-menu and theme-toggle browser check. */

import {
	formatStaticSiteCheck,
	runAndRecordStaticSiteCheck,
	type StaticSiteCheckResult,
} from "../aurel/static-site.ts";
import { APP_NAME } from "../config.ts";

export const UI_CHECK_USAGE = `Usage: ${APP_NAME} ui-check [options]

Serves the static site in this folder and opens it in a real headless browser at
phone width (390x844). It clicks the menu and checks links are visible, then
clicks the theme toggle and checks colors changed across sections. The result is
saved as proof for /proof. Without a headless Chromium/Chrome/Edge browser, it
reports exactly which checks were skipped and still writes them to the proof.

Options:
  --browser <path>  Browser executable to use (or set AUREL_BROWSER_PATH)
  --json            Print one JSON object
  --help, -h        Show this help

Exit codes:
  0  check passed or was skipped (skipped checks are named)
  1  check failed`;

export interface UiCheckCommandOptions {
	cwd: string;
	stdout?: (line: string) => void;
	stderr?: (line: string) => void;
	browserPath?: string;
	noBrowser?: boolean;
	/** Test hook: return a fixed result instead of launching a browser. */
	driver?: () => Promise<Omit<StaticSiteCheckResult, "checkedAt" | "url"> | undefined>;
}

export async function runUiCheckCliCommand(args: string[], options: UiCheckCommandOptions): Promise<number> {
	const out = options.stdout ?? ((line: string) => console.log(line));
	const err = options.stderr ?? ((line: string) => console.error(line));
	let json = false;
	let browserPath = options.browserPath;
	for (let index = 0; index < args.length; index++) {
		const arg = args[index]!;
		if (arg === "--help" || arg === "-h") {
			out(UI_CHECK_USAGE);
			return 0;
		}
		if (arg === "--json") {
			json = true;
			continue;
		}
		if (arg === "--browser") {
			const value = args[++index];
			if (!value) {
				err("ui-check: --browser needs a path");
				return 2;
			}
			browserPath = value;
			continue;
		}
		if (arg.startsWith("--browser=")) {
			browserPath = arg.slice("--browser=".length);
			continue;
		}
		if (arg === "--no-browser") {
			options = { ...options, noBrowser: true };
			continue;
		}
		err(`ui-check: unknown option ${arg}`);
		return 2;
	}
	const result = await runAndRecordStaticSiteCheck({
		cwd: options.cwd,
		...(browserPath ? { browserPath } : {}),
		...(options.noBrowser ? { noBrowser: true } : {}),
		...(options.driver ? { driver: options.driver } : {}),
	});
	if (json) out(JSON.stringify(result));
	else for (const line of formatStaticSiteCheck(result)) out(line);
	return result.status === "failed" ? 1 : 0;
}
