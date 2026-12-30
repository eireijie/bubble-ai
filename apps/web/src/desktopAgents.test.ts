/** Which agents the desktop app is told about: an app from before the Desk buddy was a choice floats a bubble for any it's sent. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { useDesktopAgents } from "./desktop.ts";

const world = vi.hoisted(() => ({ buddy: false }));
vi.mock("react", async (original) => ({ ...(await original<typeof import("react")>()), useEffect: (fn: () => void) => void fn() }));
vi.mock("./store.ts", () => ({ useStore: (select: (s: unknown) => unknown) => select({ agents: [{ id: "scout", name: "Scout", handle: "scout", settings: {} }], lead: { lead: "scout" } }) }));
vi.mock("./features.ts", () => ({ useFeature: () => world.buddy }));

afterEach(() => vi.unstubAllGlobals());

/** What the app was sent. An app from before December 2026 has no launcher menu on the bubble. */
function sent(app: "older" | "newer", added: boolean) {
  world.buddy = added;
  const agents = vi.fn();
  vi.stubGlobal("window", { wispDesktop: { buddy: { agents, ...(app === "newer" ? { menu: () => {} } : {}) } } });
  useDesktopAgents();
  return agents.mock.calls[0] as [{ id: string }[], string | null, boolean];
}

describe("the agents the desktop app is told about", () => {
  it("is nobody for an older app until the Desk buddy item is added", () => {
    expect(sent("older", false)).toEqual([[], null, false]);
    const [list, lead, on] = sent("older", true);
    expect([list.map((a) => a.id), lead, on]).toEqual([["scout"], "scout", true]);
  });

  it("is everyone for a newer app, which shows the bubble by its own switch", () => {
    const [list, lead, on] = sent("newer", false);
    expect([list.map((a) => a.id), lead, on]).toEqual([["scout"], "scout", false]);
  });
});
