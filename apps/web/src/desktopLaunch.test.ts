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

const { heldForCall, COMPOSER_FILES, COMPOSER_PICKS, expandRoute, holdFiles, holdPicks, launchChannel, launchFiles, launchTarget, mergeLaunch, runLaunch, takeHeldFiles, takeHeldPicks, takeHeldReply } = await import("./desktopLaunch.ts");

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

  it("keeps a new session, so what was typed in it is there in the main window", () => {
    expect(expandRoute({ view: "chat", channelId: "c1", threadId: null, fresh: true })).toBe("#/c/c1/new");
    expect(launchTarget({ route: "#/c/c1/new", call: false }, "c1")).toEqual({ view: "chat", channelId: "c1", threadId: null, fresh: true });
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

describe("things pointed at", () => {
  const thing = (n: number) => ({ pick: { id: `p${n}`, n, name: `Thing ${n}`, kind: "element", on: { kind: "mine" }, rect: { x: 0, y: 0, width: 1, height: 1 }, part: { x: 0, y: 0, width: 1, height: 1 }, sure: 1, at: "now" } }) as any;
  const req = { agentId: null, channelId: "team", call: false, files: [] };

  it("open the chat and wait for its own message box when pointing began outside a chat, with what was typed", async () => {
    vi.stubGlobal("window", new EventTarget());
    const heard: string[] = [];
    window.addEventListener(COMPOSER_PICKS, (e) => heard.push((e as CustomEvent<string>).detail));
    const navigate = vi.fn();
    expect(await runLaunch({ ...req, agentId: "ada", channelId: null, picks: [thing(1), thing(2)], text: "wh" }, navigate)).toBe("dm-ada");
    expect(navigate).toHaveBeenCalledWith({ view: "chat", channelId: "dm-ada", threadId: null });
    expect(heard).toEqual(["dm-ada"]);
    // what's typed next joins it
    await runLaunch({ ...req, agentId: "ada", channelId: null, text: "y", follows: true }, navigate);
    expect(takeHeldPicks("dm-ada", "a-thread").picks).toEqual([]);
    const held = takeHeldPicks("dm-ada");
    expect(held.picks.map((p) => p.pick.n)).toEqual([1, 2]);
    expect(held.text).toBe("why");
    expect(takeHeldPicks("dm-ada")).toEqual({ picks: [], text: "" });
  });

  it("leave the thread open beside the chat's own box, when both are on screen and that box asked", async () => {
    const wide = (matches: boolean) => vi.stubGlobal("window", Object.assign(new EventTarget(), { matchMedia: () => ({ matches }) }));
    vi.stubGlobal("location", { hash: "#/c/team/t/t1" });
    const navigate = vi.fn();
    const boxTakes = () => window.addEventListener(COMPOSER_PICKS, () => takeHeldPicks("team"));
    wide(true);
    boxTakes();
    await runLaunch({ ...req, picks: [thing(1)] }, navigate);
    expect(navigate).not.toHaveBeenCalled();
    // too narrow for both (that box is there but hidden), or no such box there (an agent's own session): it opens
    wide(false);
    boxTakes();
    await runLaunch({ ...req, picks: [thing(1)] }, navigate);
    wide(true);
    await runLaunch({ ...req, picks: [thing(1)] }, navigate);
    expect(navigate.mock.calls).toEqual([[{ view: "chat", channelId: "team", threadId: null }], [{ view: "chat", channelId: "team", threadId: null }]]);
    takeHeldPicks("team");
  });

  it("from the live session's bar during a call wait for what's said next, and nothing opens", async () => {
    vi.stubGlobal("window", new EventTarget());
    const navigate = vi.fn();
    expect(await runLaunch({ ...req, picks: [thing(1)], said: true }, navigate)).toBe("team");
    expect(navigate).not.toHaveBeenCalled();
    expect(heldForCall("team")).toBe(true);
    // the message box's own come too: it's theirs then
    await runLaunch({ ...req, picks: [thing(2)] }, navigate);
    expect(heldForCall("team")).toBe(false);
    expect(takeHeldPicks("team").picks).toHaveLength(2);
  });

  it("go back to the message box that asked: a session's, or a new session's, opened again when it isn't on screen", async () => {
    vi.stubGlobal("window", new EventTarget());
    vi.stubGlobal("location", { hash: "#/c/team/t/s1" });
    const navigate = vi.fn();
    await runLaunch({ ...req, threadId: "s1", picks: [thing(1)] }, navigate);
    expect(navigate).not.toHaveBeenCalled();
    expect(takeHeldPicks("team").picks).toEqual([]);
    expect(takeHeldPicks("team", "s1").picks).toHaveLength(1);
    await runLaunch({ ...req, threadId: "new", picks: [thing(1)] }, navigate);
    expect(navigate).toHaveBeenLastCalledWith({ view: "chat", channelId: "team", threadId: null, fresh: true });
    expect(takeHeldPicks("team", "new").picks).toHaveLength(1);
    await runLaunch({ ...req, threadId: "s2", picks: [thing(1)] }, navigate);
    expect(navigate).toHaveBeenLastCalledWith({ view: "chat", channelId: "team", threadId: "s2" });
    takeHeldPicks("team", "s2");
  });

  it("wait in the chat a call is on in, without leaving its page", async () => {
    vi.stubGlobal("window", new EventTarget());
    vi.stubGlobal("location", { hash: "#/c/team/screen" });
    const navigate = vi.fn();
    await runLaunch({ ...req, picks: [thing(1)] }, navigate);
    expect(navigate).not.toHaveBeenCalled();
    expect(takeHeldPicks("team").picks).toHaveLength(1);
    await runLaunch({ ...req, agentId: "ada", channelId: null, picks: [thing(1)] }, navigate);
    expect(navigate).toHaveBeenCalledOnce();
    takeHeldPicks("dm-ada");
  });

  it("aren't lost when a request that failed joins the next one", () => {
    expect(mergeLaunch({ ...req, picks: [thing(1)], text: "a" }, { ...req, picks: [thing(2)] })).toMatchObject({ picks: [thing(1), thing(2)], text: "a" });
    expect(mergeLaunch(req, req)).not.toHaveProperty("picks");
  });

  it("from Expand, wait for the box each came from, in that same chat only", async () => {
    vi.stubGlobal("window", new EventTarget());
    const navigate = vi.fn();
    const handed = [{ threadId: null, picks: [thing(1)] }, { threadId: "new" as const, picks: [thing(2)] }, { threadId: 5 as never, picks: [thing(3)] }];
    await runLaunch({ ...req, handed }, navigate);
    expect(takeHeldPicks("team").picks.map((p) => p.pick.n)).toEqual([1]);
    expect(takeHeldPicks("team", "new").picks.map((p) => p.pick.n)).toEqual([2]);
    await runLaunch({ ...req, agentId: "ada", channelId: "gone", handed }, navigate);
    expect(takeHeldPicks("dm-ada").picks).toEqual([]);
    expect(mergeLaunch({ ...req, handed: [handed[0]] }, { ...req, handed: [handed[1]] }).handed).toEqual([handed[0], handed[1]]);
  });
});
