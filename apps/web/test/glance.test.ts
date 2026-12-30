import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
const box = vi.hoisted(() => ({ take: vi.fn(), hold: vi.fn() }));
vi.mock("../src/desktopLaunch.ts", () => ({ takeHeldPicks: box.take, holdPicks: box.hold }));
import { api, carriedWork, carryWork, connectEvents, onSignIn, tellHub } from "../src/api.ts";
import { followWorkKey, type LiveNow } from "../src/voice/macWork.ts";
import { GLANCE_WAIT_MS, glanceFirst, postSaid } from "../src/voice/outgoing.ts";
import { useLiveNote } from "../src/voice/startLive.tsx";

// What goes with a message while the Mac is shared: the key, a few words of the screen, what was pointed at.

interface Sent { method: string; path: string; headers: Record<string, string>; body: any }
function hub(o: { fail?: (path: string, method: string) => boolean; status?: number; answer?: object } = {}) {
  const sent: Sent[] = [];
  let files = 0;
  vi.stubGlobal("fetch", vi.fn(async (path: string, init: RequestInit) => {
    sent.push({ method: init.method!, path, headers: init.headers as Record<string, string>, body: typeof init.body === "string" ? JSON.parse(init.body) : init.body });
    if (o.fail?.(path, init.method!)) return new Response(JSON.stringify({ error: "No." }), { status: o.status ?? 500 });
    return new Response(JSON.stringify(path === "/api/files" ? { id: `f${++files}` } : path.endsWith("/messages") ? (o.answer ?? {}) : {}), { status: 200 });
  }));
  return { sent, messages: () => sent.filter((s) => s.path.endsWith("/messages")), paths: () => sent.map((s) => `${s.method} ${s.path}`) };
}
const glance = vi.fn(async (_channelId: string): Promise<{ text: string } | null> => ({ text: "Numbers: Monthly sales" }));
const point = { sent: vi.fn() };
beforeEach(() => {
  vi.stubGlobal("window", { wispDesktop: { live: { glance }, point } });
  box.take.mockReturnValue({ picks: [], text: "" });
});
afterEach(() => {
  carryWork(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
const pick = (n: number, extra: object = {}) => ({ pick: { id: `p${n}`, n, name: "Total: B4" }, ...extra });

describe("the key on what's sent", () => {
  it("is on every request while the Mac app gives one, and gone when the sharing ends", async () => {
    const h = hub();
    let say!: (now: LiveNow | null) => void;
    const live = { state: vi.fn(async () => null), onState: vi.fn((fn: typeof say) => { say = fn; return () => {}; }) };
    const off = followWorkKey(live as never);
    await api("POST", "/api/a", {});
    say({ mode: "watch", work: "w1.key-secret0" } as LiveNow);
    await api("POST", "/api/b", {});
    // on its own computer the work on this Mac is over, and so is its key
    say({ mode: "own", work: "w1.key-secret0" } as LiveNow);
    await api("POST", "/api/c", {});
    say({ mode: "watch", work: "w2.key-secret0" } as LiveNow);
    await api("POST", "/api/d", {});
    say(null);
    await api("POST", "/api/e", {});
    off();
    expect(h.sent.map((s) => s.headers["x-bubble-work"])).toEqual([undefined, "w1.key-secret0", undefined, "w2.key-secret0", undefined]);
    expect(carriedWork()).toBeNull();
  });

  it("takes the one on when a chat window opens during a sharing", async () => {
    const live = { state: vi.fn(async () => ({ mode: "together", work: "w1.key-secret0" })), onState: vi.fn(() => () => {}) };
    const off = followWorkKey(live as never);
    await vi.waitFor(() => expect(carriedWork()).toBe("w1.key-secret0"));
    off();
    expect(carriedWork()).toBeNull();
  });
});

describe("naming the work on the live connection", () => {
  it("is only heard once the connection has signed in, and asked for again on each new one", async () => {
    const sockets: Socket[] = [];
    class Socket {
      static OPEN = 1;
      static CLOSED = 3;
      readyState = 1;
      sent: string[] = [];
      onopen: (() => void) | null = null;
      onmessage: ((m: { data: string }) => void) | null = null;
      onclose: (() => void) | null = null;
      constructor() { sockets.push(this); }
      send(data: string) { this.sent.push(data); }
      close() {}
    }
    vi.stubGlobal("WebSocket", Socket);
    vi.stubGlobal("location", { protocol: "http:", host: "hub" });
    const again = vi.fn();
    const off = onSignIn(again);
    const stop = connectEvents(() => {}, () => {});
    await new Promise((resolve) => setTimeout(resolve, 0));
    const named = { type: "mac_work", work: "w1.key-secret0" };
    expect(tellHub(named)).toBe(false);
    sockets[0].onmessage!({ data: JSON.stringify({ type: "ready" }) });
    expect(again).toHaveBeenCalledTimes(1);
    expect(tellHub(named)).toBe(true);
    expect(sockets[0].sent).toEqual([JSON.stringify(named)]);
    stop();
    expect(tellHub(named)).toBe(false);
    off();
  });
});

describe("the glance", () => {
  beforeEach(() => carryWork("w1.key-secret0"));

  it("tells the hub what's on the screen just before the message goes", async () => {
    const h = hub();
    await postSaid({ channelId: "dm1", body: "Add it up", voice: true });
    expect(glance).toHaveBeenCalledExactlyOnceWith("dm1");
    expect(h.paths()).toEqual(["POST /api/work/mac/w1/glance", "POST /api/channels/dm1/messages"]);
    expect(h.sent[0].body).toEqual({ text: "Numbers: Monthly sales" });
    expect(h.sent[1].body).toEqual({ body: "Add it up", voice: true });
    expect(h.sent[1].headers["x-bubble-work"]).toBe("w1.key-secret0");
  });

  it("never holds a message up more than half a second, and doesn't send a late one", async () => {
    vi.useFakeTimers();
    const h = hub();
    let seen!: (s: { text: string }) => void;
    glance.mockImplementationOnce(() => new Promise((resolve) => { seen = resolve; }));
    const posting = postSaid({ channelId: "dm1", body: "Now" });
    await vi.advanceTimersByTimeAsync(GLANCE_WAIT_MS - 1);
    expect(h.messages()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    await posting;
    expect(h.messages()).toHaveLength(1);
    seen({ text: "too late" });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.sent.filter((s) => s.path.endsWith("/glance"))).toHaveLength(0);
  });

  it("sends the message all the same when the glance fails, or nothing is shared with that chat", async () => {
    const h = hub({ fail: (path) => path.endsWith("/glance") });
    await postSaid({ channelId: "dm1", body: "one" });
    glance.mockRejectedValueOnce(new Error("gone"));
    await postSaid({ channelId: "dm1", body: "two" });
    glance.mockResolvedValueOnce(null);
    await postSaid({ channelId: "dm2", body: "three" });
    expect(h.messages().map((m) => m.body.body)).toEqual(["one", "two", "three"]);
    expect(h.sent.filter((s) => s.path.endsWith("/glance"))).toHaveLength(1);
  });

  it("is only asked while there's sharing, and never for a command", async () => {
    hub();
    await glanceFirst("dm1", " /compact");
    carryWork(null);
    await glanceFirst("dm1", "hello");
    vi.stubGlobal("window", { wispDesktop: {} });
    carryWork("w1.key-secret0");
    await glanceFirst("dm1", "hello");
    expect(glance).not.toHaveBeenCalled();
  });
});

describe("what was pointed at, said with it", () => {
  it("goes up as the message is sent, and the Mac app hears the numbers", async () => {
    const h = hub();
    box.take.mockReturnValueOnce({ picks: [pick(1, { image: new Uint8Array([1]), around: new Uint8Array([2]) }), pick(2)], text: "and" });
    await postSaid({ channelId: "dm1", agentId: "a1", body: "What's this?" });
    expect(box.take).toHaveBeenCalledWith("dm1", null);
    // words typed while pointing go back to the message box
    expect(box.hold).toHaveBeenCalledExactlyOnceWith("dm1", null, [], "and");
    expect(h.paths()).toEqual(["POST /api/files", "POST /api/files", "POST /api/channels/dm1/messages"]);
    expect(h.sent[0].headers["x-filename"]).toBe(encodeURIComponent("Total B4.jpg"));
    expect(h.messages()[0].body.picks).toEqual([{ id: "p1", n: 1, name: "Total: B4", fileId: "f1", aroundFileId: "f2" }, { id: "p2", n: 2, name: "Total: B4" }]);
    expect(point.sent).toHaveBeenCalledExactlyOnceWith([{ id: "p1", n: 1 }, { id: "p2", n: 2 }], "a1");
  });

  it("numbers them again when two rounds of pointing used the same number", async () => {
    const h = hub();
    box.take.mockReturnValueOnce({ picks: [pick(1), { pick: { id: "q", n: 1, name: "x" } }], text: "" });
    await postSaid({ channelId: "dm1", body: "these" });
    expect(h.messages()[0].body.picks.map((p: any) => [p.id, p.n])).toEqual([["p1", 1], ["q", 2]]);
  });

  it("keeps them for the next message when a picture doesn't upload, and still sends the words", async () => {
    const h = hub({ fail: (path) => path === "/api/files" });
    const picks = [pick(1, { image: new Uint8Array([1]) })];
    box.take.mockReturnValueOnce({ picks, text: "" });
    await postSaid({ channelId: "dm1", body: "this one" });
    expect(h.messages()[0].body).toEqual({ body: "this one" });
    expect(box.hold).toHaveBeenCalledExactlyOnceWith("dm1", null, picks, "", { said: undefined });
    expect(useLiveNote.getState().text).toBe("What you pointed at didn't upload.");
  });

  it("doesn't keep what may not go to this agent: the next thing they say would be refused too", async () => {
    const h = hub({ fail: (path) => path.endsWith("/messages"), status: 403 });
    box.take.mockReturnValueOnce({ picks: [pick(1, { image: new Uint8Array([1]) })], text: "" });
    await expect(postSaid({ channelId: "dm1", body: "this" })).rejects.toMatchObject({ message: "No.", status: 403 });
    expect(h.paths()).toContain("DELETE /api/files/f1");
    expect(box.hold).not.toHaveBeenCalled();
  });

  it("says the hub's word on a message that went, once", async () => {
    hub({ answer: { id: "m1", notice: "Scout's model isn't on your computer, so what you show it leaves your computers." } });
    await postSaid({ channelId: "dm1", body: "this" });
    expect(useLiveNote.getState().text).toMatch(/leaves your computers/);
    useLiveNote.setState({ text: "" });
  });

  it("takes the pictures back off the server when the message doesn't go", async () => {
    const h = hub({ fail: (path) => path.endsWith("/messages") });
    box.take.mockReturnValueOnce({ picks: [pick(1, { image: new Uint8Array([1]) })], text: "" });
    await expect(postSaid({ channelId: "dm1", body: "this" })).rejects.toThrow("No.");
    expect(h.paths()).toContain("DELETE /api/files/f1");
    expect(box.hold).toHaveBeenCalledTimes(1);
    expect(point.sent).not.toHaveBeenCalled();
  });

});
