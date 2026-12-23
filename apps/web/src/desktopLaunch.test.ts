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

const { COMPOSER_FILES, expandRoute, holdFiles, launchChannel, launchFiles, launchTarget, mergeLaunch, runLaunch, takeHeldFiles, takeHeldReply } = await import("./desktopLaunch.ts");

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
    expect(navigate).toHaveBeenCalledWith({ view: "chat", channelId: "dm-ada", threadId: null, call: true });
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

  it("keeps the message it's on, only when that id is safe, and never a call", () => {
    expect(expandRoute({ view: "chat", channelId: "c1", threadId: null, messageId: "m7" })).toBe("#/c/c1/m/m7");
    expect(expandRoute({ view: "chat", channelId: "c1", threadId: "t9", messageId: "m7" })).toBe("#/c/c1/t/t9/m/m7");
    for (const bad of ["", "a/b", "a b", "a\nb", "x".repeat(201)])
      expect(expandRoute({ view: "chat", channelId: "c1", threadId: "t9", messageId: bad })).toBe("#/c/c1/t/t9");
    expect(expandRoute({ view: "chat", channelId: "c1", threadId: null, messageId: "m7", call: true })).toBe("#/c/c1/m/m7");
  });

  it("lands the main window on that thread, not the chat's top", () => {
    expect(launchTarget({ route: "#/c/c1/t/t9", call: false }, "c1")).toEqual({ view: "chat", channelId: "c1", threadId: "t9" });
    expect(launchTarget({ route: "#/c/c1", call: false }, "c1")).toEqual({ view: "chat", channelId: "c1", threadId: null });
    // an address in another chat (or not a chat at all) falls back to the chat it opened
    expect(launchTarget({ route: "#/c/other/t/t9", call: false }, "c1")).toEqual({ view: "chat", channelId: "c1", threadId: null });
    expect(launchTarget({ route: "#/settings", call: false }, "c1")).toEqual({ view: "chat", channelId: "c1", threadId: null });
    expect(launchTarget({ route: null, call: true }, "c1")).toEqual({ view: "chat", channelId: "c1", threadId: null, call: true });
  });

  it("opens an expanded thread through the launcher", async () => {
    const navigate = vi.fn();
    expect(await runLaunch({ agentId: null, channelId: "team", call: false, files: [], route: "#/c/team/t/t9" }, navigate)).toBe("team");
    expect(navigate).toHaveBeenCalledWith({ view: "chat", channelId: "team", threadId: "t9" });
  });
});

describe("a failed request joined to the next", () => {
  it("goes where the newer one says, with the earlier files first and a call either asked for", () => {
    const a = { name: "a.txt", type: "text/plain", data: new Uint8Array([1]) };
    const b = { name: "b.txt", type: "text/plain", data: new Uint8Array([2]) };
    const merged = mergeLaunch({ agentId: "ada", channelId: null, call: true, files: [a] }, { agentId: null, channelId: "dm-ada", call: false, files: [b], route: null });
    expect(merged).toEqual({ agentId: null, channelId: "dm-ada", call: true, files: [a, b], route: null });
  });
});

describe("replies Expand hands over", () => {
  const replyTo = { id: "m1", name: "Ada", snippet: "hi" };
  it("are held for that chat's composers, and only when the chat itself opens", async () => {
    const navigate = vi.fn();
    expect(await runLaunch({ agentId: null, channelId: "team", call: false, files: [], route: "#/c/team/t/t9", replies: [{ threadId: "t9", replyTo }] }, navigate)).toBe("team");
    expect(takeHeldReply("team", "t9")).toEqual(replyTo);
    expect(takeHeldReply("team", "t9")).toBeNull();
  });
});
