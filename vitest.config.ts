import { configDefaults, defineConfig } from "vitest/config";

// Starting a program takes many times as long on Windows, and most tests start a few: a hub saves its
// notes with Git. So a test there gets a minute before it counts as stuck (Vitest's own: 5 seconds,
// and 10 to set up). The setup file sees to it that a file that sets its own limit gets no less.
const limits = { testTimeout: 60_000, hookTimeout: 60_000 };
const windows = process.platform === "win32" ? { ...limits, setupFiles: ["./vitest.windows.ts"], provide: { limits } } : {};

// Other sessions' worktrees live under .claude/worktrees; running the suite from the repo root
// must not pick up their copies of every test.
export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, ".claude/**"],
    // hubs in tests never call Bubble AI's real push relay; push-relay.test.ts points one at its own
    env: { BUBBLE_PUSH_RELAY: "off" },
    ...windows,
  },
});
