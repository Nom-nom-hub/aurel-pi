import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..", "..", "..");
const INSTALLER = join(ROOT, "packaging", "windows", "aurel.iss");
const RELEASE_WORKFLOW = join(ROOT, ".github", "workflows", "release.yml");

describe("Windows installer script", () => {
	it("installer script defines the per-user install, PATH, shortcuts, context menu, and uninstall cleanup", () => {
		expect(existsSync(INSTALLER)).toBe(true);
		const iss = readFileSync(INSTALLER, "utf8");

		expect(iss).toContain("RequestExecutionLevel user");
		expect(iss).toContain('InstallDir "$LOCALAPPDATA\\Programs\\aurel"');
		expect(iss).toContain('OutFile "../../release-assets/aurel-setup-${VERSION}.exe"');

		expect(iss).toContain('CreateShortCut "$SMPROGRAMS\\AUREL\\AUREL.lnk"');
		expect(iss).toContain('"Software\\Classes\\Directory\\shell\\AurelHere" "" "Open AUREL here"');
		expect(iss).toContain('"Software\\Classes\\Directory\\Background\\shell\\AurelHere" "" "Open AUREL here"');
		expect(iss).toContain('"$INSTDIR\\aurel.exe" "%1"');
		expect(iss).toContain('"$INSTDIR\\aurel.exe" "%V"');

		expect(iss).toContain('WriteRegExpandStr HKCU "Environment" "Path"');
		expect(iss).toContain("Call AddToUserPath");
		expect(iss).toContain("Call un.RemoveFromUserPath");
		expect(iss).toContain('DeleteRegKey HKCU "Software\\Classes\\Directory\\shell\\AurelHere"');
		expect(iss).toContain('DeleteRegKey HKCU "Software\\Classes\\Directory\\Background\\shell\\AurelHere"');
		expect(iss).toContain('DeleteRegKey HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\AUREL"');
		expect(iss).toContain('RMDir /r "$INSTDIR"');
	});

	it("release workflow builds the installer with NSIS, keeps the exe and zip, and publishes the setup asset", () => {
		const workflow = readFileSync(RELEASE_WORKFLOW, "utf8");
		expect(workflow).toContain("nsis");
		expect(workflow).toContain("makensis");
		expect(workflow).toContain("aurel-setup-");
		expect(workflow).toContain("aurel-win-x64.exe");
		expect(workflow).toContain("aurel-win-x64.zip");
	});
});
