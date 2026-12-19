import { beforeEach, describe, expect, it, vi } from "vitest";

// hooks run as plain calls: effects at once, the external store read straight through
vi.mock("react", () => ({
  useEffect: (fn: () => void) => void fn(),
  useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
}));
const { api, state } = vi.hoisted(() => ({ api: vi.fn(), state: { me: { workspace: { id: "shop" } }, grantsVersion: 0 } }));
vi.mock("./api.ts", () => ({ api }));
vi.mock("./store.ts", () => {
  const useStore = (pick: (s: typeof state) => unknown) => pick(state);
  useStore.getState = () => state;
  return { useStore };
});

const scout = { agentId: "agt_scout", name: "Scout", handle: "scout", appearance: null, fromWorkspace: { id: "home", name: "Personal" } };
const flush = () => new Promise((r) => setTimeout(r, 0));

let visitors: typeof import("./visitors.ts");
beforeEach(async () => {
  vi.resetModules();
  state.grantsVersion = 0;
  api.mockReset();
  visitors = await import("./visitors.ts");
});

describe("visitor names in a chat", () => {
  it("keep a revoked visitor's name and home workspace; the active list drops it", async () => {
    let granted = true;
    api.mockImplementation(async (_m: string, path: string) => (path === "/api/workspace/agent-grants" ? (granted ? [{ ...scout, access: "edit" }] : []) : [scout]));
    visitors.useVisitors();
    visitors.useVisitorNames();
    await flush();
    expect(visitors.useVisitors()).toHaveLength(1);
    expect(visitors.visitorName(visitors.useVisitorNames()[0])).toBe("Scout · Personal");
    // taken back elsewhere: the hub's grants_changed bumps the version, and an open workspace reloads
    granted = false;
    state.grantsVersion += 1;
    visitors.useVisitors();
    visitors.useVisitorNames();
    await flush();
    expect(visitors.useVisitors()).toEqual([]);
    expect(visitors.useVisitorNames().map(visitors.visitorName)).toEqual(["Scout · Personal"]);
  });

  it("a fresh load after the grant is gone still has the name (names come from their own list)", async () => {
    api.mockImplementation(async (_m: string, path: string) => (path === "/api/workspace/agent-grants" ? [] : [scout]));
    visitors.useVisitorNames();
    await flush();
    expect(visitors.useVisitorNames()).toEqual([scout]);
    expect(api).toHaveBeenCalledWith("GET", "/api/workspace/visitor-names");
  });

  it("only refetches when the workspace or a grant changes", async () => {
    api.mockResolvedValue([]);
    visitors.useVisitorNames();
    await flush();
    visitors.useVisitorNames();
    await flush();
    expect(api).toHaveBeenCalledTimes(1);
    state.grantsVersion += 1;
    visitors.useVisitorNames();
    await flush();
    expect(api).toHaveBeenCalledTimes(2);
  });
});
