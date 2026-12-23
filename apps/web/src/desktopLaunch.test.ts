import { afterEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({
  state: {
    channels: [{ id: "dm-ada", kind: "dm", name: "dm:u1:ada" }, { id: "team", kind: "channel", name: "team" }],
    agents: [{ id: "ada" }, { id: "bo" }],
    lead: { lead: "bo" },
    refreshChannels: vi.fn(async () => {}),
  } as any,
}));
const api = vi.hoisted(() => vi.fn(async () => ({ id: "dm-new" })));
vi.mock("./store.ts", () => ({ useStore: { getState: () => store.state } }));
vi.mock("./api.ts", () => ({ api }));
vi.mock("./router.ts", async (original) => ({ ...(await original<typeof import("./router.ts")>()), go: vi.fn() }));

const { COMPOSER_FILES, expandRoute, holdFiles, launchChannel, launchFiles, runLaunch, takeHeldFiles } = await import("./desktopLaunch.ts");

afterEach(() => {
  vi.unstubAllGlobals();
  api.mockClear();
});

describe("a chat the desktop launcher asks for", () => {
  it("is that chat when it's yours, else the agent's DM, else the lead's", async () => {
    expect(await launchChannel({ channelId: "team", agentId: null })).toBe("team");
    expect(await launchChannel({ channelId: "gone", agentId: "ada" })).toBe("dm-ada");
    expect(await launchChannel({ channelId: null, agentId: "stranger" })).not.toBe(null);
    expect(api).toHaveBeenCalledWith("POST", "/api/dm/bo");
  });

  it("makes the agent's DM when there's none yet, and nothing with no agents at all", async () => {
    expect(await launchChannel({ channelId: null, agentId: "bo" })).toBe("dm-new");
    expect(store.state.refreshChannels).toHaveBeenCalled();
    expect(await launchChannel({ channelId: null, agentId: null }, { ...store.state, agents: [], lead: null })).toBeNull();
  });

  it("opens it (as a call when asked) with the files waiting for its composer", async () => {
    vi.stubGlobal("window", new EventTarget());
    const heard: string[] = [];
    window.addEventListener(COMPOSER_FILES, (e) => heard.push((e as CustomEvent<string>).detail));
    const navigate = vi.fn();
    const files = [{ name: "shot.png", type: "image/png", data: new Uint8Array([1, 2, 3]) }];
    expect(await runLaunch({ agentId: "ada", channelId: null, call: true, files }, navigate)).toBe("dm-ada");
    expect(navigate).toHaveBeenCalledWith("dm-ada", true);
    expect(heard).toEqual(["dm-ada"]);
    const held = takeHeldFiles("dm-ada");
    expect(held.map((f) => [f.name, f.type, f.size])).toEqual([["shot.png", "image/png", 3]]);
    // taken once
    expect(takeHeldFiles("dm-ada")).toEqual([]);
  });

  it("keeps files from several drops until the composer takes them", () => {
    vi.stubGlobal("window", new EventTarget());
    holdFiles("c", launchFiles({ files: [{ name: "a", type: "text/plain", data: new Uint8Array([1]) }] }));
    holdFiles("c", launchFiles({ files: [{ name: "b", type: "text/plain", data: new Uint8Array([2]) }] }));
    holdFiles("c", []);
    expect(takeHeldFiles("c").map((f) => f.name)).toEqual(["a", "b"]);
  });
});

describe("expanding a compact window", () => {
  it("opens the same chat (and its thread) in the main window, never the call", () => {
    expect(expandRoute({ view: "chat", channelId: "c1", threadId: null, call: true })).toBe("#/c/c1");
    expect(expandRoute({ view: "chat", channelId: "c1", threadId: "t9" })).toBe("#/c/c1/t/t9");
  });
});
