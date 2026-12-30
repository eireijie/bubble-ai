import { inject, vi } from "vitest";

// Runs before every test file on Windows (vitest.config.ts). The limits test files set for themselves
// were timed on a Mac: here none is shorter than the one every test gets.
const least = inject("limits" as never) as { testTimeout: number; hookTimeout: number };
const { setConfig } = vi;
vi.setConfig = (config) =>
  setConfig({
    ...config,
    ...(config.testTimeout ? { testTimeout: Math.max(config.testTimeout, least.testTimeout) } : {}),
    ...(config.hookTimeout ? { hookTimeout: Math.max(config.hookTimeout, least.hookTimeout) } : {}),
  });
