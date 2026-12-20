import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..", "..", "..");

describe("stage 11 packaging", () => {
	it("keeps the product version at aurel 0.6.0", () => {
		const pkg = JSON.parse(readFileSync(join(ROOT, "packages", "coding-agent", "package.json"), "utf8"));
		const rootPkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
		expect(pkg.name).toBe("@aurel/cli");
		expect(pkg.version).toBe("0.6.0");
		expect(pkg.bin).toEqual({ aurel: "dist/bundle/cli.js" });
		expect(rootPkg.version).toBe("0.6.0");
	});

	it("ships only the AUREL package files and legal files", () => {
		const pkg = JSON.parse(readFileSync(join(ROOT, "packages", "coding-agent", "package.json"), "utf8"));
		expect(pkg.description).not.toMatch(/\bpi\b|earendil/i);
		expect(pkg.files).toEqual(["dist", "!dist/**/*.map", "README.md", "LICENSE", "NOTICE", "CHANGELOG.md"]);
		const dir = join(ROOT, "packages", "coding-agent");
		for (const file of ["LICENSE", "NOTICE", "CHANGELOG.md", "README.md"]) {
			expect(existsSync(join(dir, file))).toBe(true);
		}
		const license = readFileSync(join(ROOT, "LICENSE"), "utf8");
		expect(license).toContain("MIT License");
		expect(license).toContain("AUREL contributors");
		expect(license).toContain("Earendil Inc.");
		const notice = readFileSync(join(ROOT, "NOTICE"), "utf8");
		expect(notice).toMatch(/fork of pi/i);
		expect(notice).toContain("https://github.com/earendil-works/pi");
	});

	it("has honest 0.6.0, 0.5.0, 0.4.0, 0.3.0, 0.2.1, 0.2.0, 0.1.4, 0.1.3, 0.1.2, 0.1.1 and 0.1.0 changelog entries in root and package", () => {
		for (const path of ["CHANGELOG.md", join("packages", "coding-agent", "CHANGELOG.md")]) {
			const text = readFileSync(join(ROOT, path), "utf8");
			expect(text).toContain("## 0.6.0");
			expect(text).toContain("## 0.5.0");
			expect(text).toContain("## 0.4.0");
			expect(text).toContain("## 0.3.0");
			expect(text).toContain("## 0.2.1");
			expect(text).toContain("## 0.2.0");
			expect(text).toContain("## 0.1.4");
			expect(text).toContain("## 0.1.3");
			expect(text).toContain("## 0.1.2");
			expect(text).toContain("## 0.1.1");
			expect(text).toContain("## 0.1.0");
			expect(text).not.toContain("## 0.0.");
			expect(text).toMatch(/verifier is separate/i);
			expect(text).toMatch(/not there yet/i);
		}
	});
});
