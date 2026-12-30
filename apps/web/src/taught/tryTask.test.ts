import { describe, expect, it, vi } from "vitest";
import type { TaughtTryStarted } from "@bubble-ai/core";
import { ApiError } from "../api.ts";
import type { LiveBridge, LiveNow } from "../voice/macWork.ts";
import { CHOOSE_TOGETHER, liveFor, NOT_HERE } from "./liveFor.ts";
import { sayInChat } from "./sayInChat.ts";
import { tryTask, type TryDeps } from "./tryTask.ts";

const session = (over: Partial<LiveNow> = {}): LiveNow => ({ id: 1, agentId: "a1", agentName: "Scout", channelId: "dm1", mention: false, voice: false, mode: "together", surface: { kind: "display", id: "1" } as never, paused: false, work: "w.k", ...over });

/** A Mac app whose answers the test chooses. */
function mac(o: { status?: { ok: boolean; why?: string }; now?: LiveNow | null; start?: Awaited<ReturnType<LiveBridge["start"]>>; then?: LiveNow | null } = {}) {
  let listeners: ((s: LiveNow | null) => void)[] = [];
  let now = o.now ?? null;
  const bridge = {
    status: vi.fn(async () => o.status ?? { ok: true }),
    state: vi.fn(async () => now),
    start: vi.fn(async () => {
      if (o.then !== undefined)
        queueMicrotask(() => {
          now = o.then!;
          listeners.forEach((l) => l(now));
        });
      return "start" in o ? o.start! : { id: 1 };
    }),
    onState: vi.fn((fn: (s: LiveNow | null) => void) => (listeners.push(fn), () => (listeners = listeners.filter((l) => l !== fn)))),
  } as unknown as LiveBridge;
  const say = async (s: LiveNow | null) => {
    now = s;
    [...listeners].forEach((l) => l(s));
    await Promise.resolve();
  };
  return { bridge, left: () => listeners.length, say };
}
const ask = (bridge: LiveBridge | undefined, more: Partial<Parameters<typeof liveFor>[0]> = {}) => liveFor({ agentId: "a1", agentName: "Scout", dm: async () => "dm1", bridge, ...more });

describe("the live session a task on their Mac needs", () => {
  it("uses the one that's on with this agent, else starts one in their chat with it", async () => {
    const on = mac({ now: session({ channelId: "team" }) });
    expect(await ask(on.bridge)).toEqual({ channelId: "team" });
    expect(on.bridge.start).not.toHaveBeenCalled();
    const off = mac({ then: session() });
    expect(await ask(off.bridge)).toEqual({ channelId: "dm1" });
    expect(off.bridge.start).toHaveBeenCalledWith({ agentId: "a1", agentName: "Scout", channelId: "dm1", mention: false, voice: false });
    expect(off.left()).toBe(0);
    // one with another agent doesn't count
    const other = mac({ now: session({ agentId: "a2" }), then: session() });
    expect(await ask(other.bridge)).toEqual({ channelId: "dm1" });
  });
  it("does nothing when they say no, and says why it can't otherwise", async () => {
    expect(await ask(mac({ start: { cancelled: true } }).bridge)).toEqual({ cancelled: true });
    expect(await ask(mac({ start: { needs: true } }).bridge)).toEqual({ cancelled: true });
    expect(await ask(mac({ start: null }).bridge)).toEqual({ why: "Click Bubble AI's window, then try again." });
    expect(await ask(mac({ start: { why: "Stop teaching first" } }).bridge)).toEqual({ why: "Stop teaching first." });
    expect(await ask(mac({ status: { ok: false, why: "Not on Windows yet" } }).bridge)).toEqual({ why: "Not on Windows yet." });
    expect(await ask(undefined)).toEqual({ why: NOT_HERE });
    expect(await ask(mac().bridge, { waitMs: 5 })).toEqual({ why: `${CHOOSE_TOGETHER}, then try again.` });
  });
  it("waits until they've chosen Together and the server knows the session, saying what's missing", async () => {
    for (const first of [session({ mode: "watch", work: undefined }), null]) {
      const m = mac(first ? { now: first } : {});
      const told: boolean[] = [];
      let got: unknown;
      void ask(m.bridge, { waiting: (w) => void told.push(w) }).then((r) => (got = r));
      await vi.waitFor(() => expect(m.left()).toBe(1));
      for (const s of [session({ mode: "watch", work: undefined }), session({ mode: "guide" }), session({ paused: true }), session({ work: undefined })]) await m.say(s);
      expect(got).toBeUndefined();
      // theirs to choose, until only the server's answer was missing
      expect(told.at(-1)).toBe(false);
      expect(told).toContain(true);
      await m.say(session());
      await vi.waitFor(() => expect(got).toEqual({ channelId: "dm1" }));
      expect(m.left()).toBe(0);
    }
  });
  it("tries nothing once sharing stops or they give up, however late Together comes", async () => {
    const over = mac({ now: session({ mode: "watch" }) });
    const ended = ask(over.bridge);
    await vi.waitFor(() => expect(over.left()).toBe(1));
    await over.say(null);
    expect(await ended).toEqual({ why: "Sharing stopped, so it wasn't tried." });
    const m = mac({ now: session({ mode: "watch" }) });
    const quit = new AbortController();
    const given = ask(m.bridge, { signal: quit.signal });
    await vi.waitFor(() => expect(m.left()).toBe(1));
    quit.abort();
    expect(await given).toEqual({ cancelled: true });
    await m.say(session());
    expect(m.left()).toBe(0);
  });
});

const started = (over: Partial<TaughtTryStarted> = {}): TaughtTryStarted => ({ tryId: "t", status: "running", channelId: "dm1", threadId: "m", ...over });
const deps = (over: Partial<TryDeps> = {}) => {
  const d = { flush: vi.fn(async () => true), post: vi.fn(async () => started()), say: vi.fn(async () => {}), live: vi.fn(async () => ({ channelId: "dm1" })), ...over };
  return d;
};

describe("trying", () => {
  it("puts their changes up first, then asks for the try", async () => {
    const order: string[] = [];
    const d = deps({ flush: vi.fn(async () => (order.push("flush"), true)), post: vi.fn(async () => (order.push("post"), started())) });
    expect(await tryTask({ mine: false, inputs: {} }, d)).toEqual({ started: started() });
    expect(order).toEqual(["flush", "post"]);
    expect(d.post).toHaveBeenCalledWith({});
    expect(d.live).not.toHaveBeenCalled();
    await tryTask({ mine: false, step: "p4", inputs: { month: "May" } }, d);
    expect(d.post).toHaveBeenLastCalledWith({ step: "p4", inputs: { month: "May" } });
  });
  it("on their Mac: the session first, then the try, then the sentence as their own message", async () => {
    const d = deps({ post: vi.fn(async () => started({ status: "waiting", say: 'Try "Save monthly sales" with me now.' })) });
    await tryTask({ mine: true, inputs: {} }, d);
    expect(d.post).toHaveBeenCalledWith({ channelId: "dm1" });
    expect(d.say).toHaveBeenCalledWith("dm1", 'Try "Save monthly sales" with me now.');
  });
  it("does nothing when they cancel sharing", async () => {
    const d = deps({ live: vi.fn(async () => ({ cancelled: true as const })) });
    expect(await tryTask({ mine: true, inputs: {} }, d)).toEqual({ cancelled: true });
    expect(d.post).not.toHaveBeenCalled();
    expect(d.flush).not.toHaveBeenCalled();
  });
  it("says why, and keeps the sentence to send again when it couldn't", async () => {
    expect(await tryTask({ mine: false, inputs: {} }, deps({ flush: vi.fn(async () => false) }))).toEqual({ why: "Your last change isn't kept yet. Put it right, then try." });
    expect(await tryTask({ mine: false, inputs: {} }, deps({ post: vi.fn(async () => Promise.reject(new ApiError("It's already being tried.", 409))) }))).toEqual({ why: "It's already being tried." });
    const d = deps({ post: vi.fn(async () => started({ say: "go" })), say: vi.fn(async () => Promise.reject(new TypeError("offline"))) });
    expect(await tryTask({ mine: true, inputs: {} }, d)).toEqual({ started: started({ say: "go" }), unsent: { channelId: "dm1", text: "go" } });
  });
});

describe("the sentence in the chat", () => {
  const send = async (bridge: LiveBridge | undefined) => {
    const api = vi.fn(async (_method: string, _path: string, _body?: unknown, _init?: unknown) => ({}));
    await sayInChat("dm1", "Try it", { api: api as never, live: () => bridge });
    return api.mock.calls[0];
  };
  it("is sent the way the chat's message box sends one", async () => {
    expect(await send(undefined)).toEqual(["POST", "/api/channels/dm1/messages", { body: "Try it", threadId: null, fileIds: [] }, undefined]);
  });
  it("carries the live session's key when the app has one for that chat", async () => {
    expect((await send(mac({ now: session({ work: "w.k" } as Partial<LiveNow>) }).bridge))[3]).toEqual({ headers: { "x-bubble-work": "w.k" } });
    expect((await send(mac({ now: session({ channelId: "else", work: "w.k" } as Partial<LiveNow>) }).bridge))[3]).toBeUndefined();
  });
});
