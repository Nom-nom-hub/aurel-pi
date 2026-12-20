import { vi } from "vitest";

/** Enable network code paths for tests that replace external I/O with local fixtures or mocks. */
export function allowNetwork(): void {
	vi.stubEnv("PI_OFFLINE", undefined);
	vi.stubEnv("AUREL_OFFLINE", undefined);
	vi.stubEnv("AUREL_SKIP_VERSION_CHECK", undefined);
}
