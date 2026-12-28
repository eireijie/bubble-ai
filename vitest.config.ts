import { configDefaults, defineConfig } from "vitest/config";

// Other sessions' worktrees live under .claude/worktrees; running the suite from the repo root
// must not pick up their copies of every test.
export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, ".claude/**"],
    // hubs in tests never call Bubble AI's real push relay; push-relay.test.ts points one at its own
    env: { BUBBLE_PUSH_RELAY: "off" },
  },
});
