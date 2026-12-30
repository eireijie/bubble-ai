import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClientEvent } from "@bubble-ai/core";
import { followMac } from "../src/voice/liveSession.ts";
import type { LiveNow } from "../src/voice/macWork.ts";

// The page following the Mac app's shared screen: the hub hears, the key goes back, steps are carried.

const on = (over: Partial<LiveNow> = {}): LiveNow => ({ id: 1, agentId: "a1", agentName: "Scout", channelId: "dm1", mention: false, voice: false, mode: "watch", surface: { kind: "display", id: "1" }, paused: false, ...over });
const keyed = (n: number) => ({ headers: { "x-bubble-work": `w${n}.k${n}-secret000` } });

function setup(o: { state?: LiveNow | null; left?: string; refuse?: Error } = {}) {
  let say!: (now: LiveNow | null) => void;
  let hear!: (e: ClientEvent) => void;
  let over!: (x: { id: number; apps: string[] }) => void;
  let reconnect!: () => void;
  let hang!: (who: { agentId: string; channelId: string }) => void;
  let hub = 1;
  const live = {
    state: vi.fn(async () => o.state ?? null),
    onState: vi.fn((fn: typeof say) => { say = fn; return () => {}; }),
    attach: vi.fn(), pause: vi.fn(), stop: vi.fn(async () => {}),
  };
  const work = {
    act: vi.fn(async (_id: number, r: any) => (r.op === "boom" ? Promise.reject(new Error("no")) : { ok: true, value: r.op })),
    withdraw: vi.fn(),
    onOver: vi.fn((fn: typeof over) => { over = fn; return () => {}; }),
  };
  const api = vi.fn(async (_method: string, path: string, _body?: any, _init?: unknown): Promise<any> => {
    if (path !== "/api/work/mac") return { ok: true };
    if (o.refuse) throw o.refuse;
    return { id: `w${hub}`, key: `k${hub}-secret000` };
  });
  const kept = new Map<string, string>(o.left ? [["wisp.macWork", o.left]] : []);
  const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) };
  const d = {
    live, work, api: api as never, say: vi.fn(), storage,
    observe: (fn: typeof hear) => { hear = fn; return () => {}; },
    connected: (fn: typeof reconnect) => { reconnect = fn; return () => {}; },
    hungUp: (fn: typeof hang) => { hang = fn; return () => {}; },
    started: vi.fn(), shown: vi.fn(),
  };
  const following = followMac(d);
  const f = {
    live, work, api, d, kept, following,
    say: (now: LiveNow | null) => say(now),
    hear: (e: object) => hear(e as ClientEvent),
    over: (x: Parameters<typeof over>[0]) => over(x),
    reconnect: () => reconnect(),
    hang: (who: Parameters<typeof hang>[0]) => hang(who),
    restartHub: () => { hub = 2; },
    /** every request made to this path */
    sent: (end: string) => api.mock.calls.filter((c) => c[1].endsWith(end)),
    starts: () => api.mock.calls.filter((c) => c[1] === "/api/work/mac"),
    settle: () => vi.advanceTimersByTimeAsync(0),
  };
  return f;
}
const begun = async (over: Partial<LiveNow> = {}, o: Parameters<typeof setup>[0] = {}) => {
  const f = setup(o);
  await f.settle();
  f.say(on(over));
  await f.settle();
  return f;
};

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("a session the Mac app starts", () => {
  it("tells the hub, hands the key back to the Mac app and names the work on the live connection", async () => {
    const f = await begun();
    expect(f.starts()).toEqual([["POST", "/api/work/mac", { agentId: "a1", channelId: "dm1", mode: "watch", surface: { kind: "display", id: "1" }, paused: false }]]);
    expect(f.live.attach).toHaveBeenCalledExactlyOnceWith(1, "w1.k1-secret000");
    expect(f.d.say).toHaveBeenCalledExactlyOnceWith({ type: "mac_work", work: "w1.k1-secret000" });
    expect(f.d.started).toHaveBeenCalledExactlyOnceWith(on(), undefined);
    expect(f.kept.get("wisp.macWork")).toBe("w1.k1-secret000");
    // hearing its own key back changes nothing the hub needs to know
    f.say(on({ work: "w1.k1-secret000" }));
    await f.settle();
    expect(f.starts()).toHaveLength(1);
    f.following.stop();
  });

  it("is there when the page starts, and a state heard meanwhile is the newer one", async () => {
    const f = setup({ state: on({ mode: "guide" }) });
    await f.settle();
    expect(f.starts()[0][2]).toMatchObject({ mode: "guide" });
    f.following.stop();
    const g = setup({ state: on({ id: 1 }) });
    g.say(on({ id: 2, agentId: "a2" }));
    await g.settle();
    expect(g.starts().map((c) => (c[2] as { agentId: string }).agentId)).toEqual(["a2"]);
    g.following.stop();
  });

  it("posts each change with the key, one at a time, so the latest one lands last", async () => {
    const f = await begun();
    let back!: () => void;
    f.api.mockImplementationOnce(() => new Promise((resolve) => { back = () => resolve({ id: "w1", key: "k1-secret000" }); }));
    f.say(on({ mode: "guide" }));
    await f.settle();
    f.say(on({ mode: "together" }));
    f.say(on({ mode: "together", paused: true }));
    await f.settle();
    expect(f.starts()).toHaveLength(2);
    back();
    await f.settle();
    expect(f.starts().map((c) => [(c[2] as any).mode, (c[2] as any).paused, c[3]])).toEqual([["watch", false, undefined], ["guide", false, keyed(1)], ["together", true, keyed(1)]]);
    f.following.stop();
  });

  it("says it's still there every 20 seconds, with the same post", async () => {
    const f = await begun();
    await vi.advanceTimersByTimeAsync(40_000);
    expect(f.starts()).toHaveLength(3);
    expect(f.starts()[2]).toEqual(["POST", "/api/work/mac", f.starts()[0][2], keyed(1)]);
    f.say(null);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(f.starts()).toHaveLength(3);
    f.following.stop();
  });

  it("carries this work's steps to the Mac app, and its answers back", async () => {
    const f = await begun();
    f.hear({ type: "mac_request", workId: "someone-else", requestId: "r0", request: { op: "see" } });
    f.hear({ type: "mac_request", workId: "w1", requestId: "r1", request: { op: "see" } });
    f.hear({ type: "mac_request", workId: "w1", requestId: "r2", request: { op: "boom" } });
    await f.settle();
    expect(f.work.act.mock.calls).toEqual([[1, { op: "see" }, "r1"], [1, { op: "boom" }, "r2"]]);
    expect(f.api).toHaveBeenCalledWith("POST", "/api/work/mac/w1/answers/r1", { ok: true, value: "see" }, keyed(1));
    expect(f.api).toHaveBeenCalledWith("POST", "/api/work/mac/w1/answers/r2", { ok: false, code: "failed", error: "This Mac couldn't do that step." }, keyed(1));
    f.following.stop();
  });

  it("tells the Mac app when a step isn't wanted any more: this work's, and only while it's on", async () => {
    const f = await begun();
    f.hear({ type: "mac_withdraw", workId: "someone-else", requestId: "r0" });
    f.hear({ type: "mac_withdraw", workId: "w1", requestId: "r1" });
    expect(f.work.withdraw.mock.calls).toEqual([[1, "r1"]]);
    f.say(null);
    f.hear({ type: "mac_withdraw", workId: "w1", requestId: "r2" });
    expect(f.work.withdraw).toHaveBeenCalledTimes(1);
    f.following.stop();
  });

  it("says once that an answer couldn't be sent, so the agent doesn't wait", async () => {
    const f = await begun();
    f.api.mockRejectedValueOnce(new Error("too big"));
    f.hear({ type: "mac_request", workId: "w1", requestId: "r1", request: { op: "see" } });
    await f.settle();
    expect(f.sent("/answers/r1").map((c) => c[2])).toEqual([{ ok: true, value: "see" }, { ok: false, code: "failed", error: "Their Mac's answer couldn't be sent. Try that step again." }]);
    f.api.mockRejectedValue(new Error("offline"));
    f.hear({ type: "mac_request", workId: "w1", requestId: "r2", request: { op: "see" } });
    await f.settle();
    expect(f.sent("/answers/r2")).toHaveLength(2);
    f.following.stop();
  });

  it("goes on under the new name after the hub restarts", async () => {
    const f = await begun();
    f.restartHub();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(f.live.attach).toHaveBeenLastCalledWith(1, "w2.k2-secret000");
    expect(f.d.say).toHaveBeenLastCalledWith({ type: "mac_work", work: "w2.k2-secret000" });
    expect(f.d.started).toHaveBeenCalledTimes(1);
    f.hear({ type: "mac_request", workId: "w1", requestId: "old", request: { op: "see" } });
    f.hear({ type: "mac_request", workId: "w2", requestId: "r1", request: { op: "see" } });
    await f.settle();
    expect(f.work.act).toHaveBeenCalledTimes(1);
    expect(f.api).toHaveBeenCalledWith("POST", "/api/work/mac/w2/answers/r1", { ok: true, value: "see" }, keyed(2));
    f.following.stop();
  });

  it("names the work again on a new connection, and says it's there at once", async () => {
    const f = await begun();
    f.d.say.mockClear();
    f.reconnect();
    await f.settle();
    expect(f.d.say).toHaveBeenCalledWith({ type: "mac_work", work: "w1.k1-secret000" });
    expect(f.starts()).toHaveLength(2);
    f.following.stop();
  });

  it("ends what a reload left behind, with its key, before anything new", async () => {
    const f = setup({ left: "w0.k0-secret000", state: on() });
    await f.settle();
    expect(f.api.mock.calls.map((c) => c[1])).toEqual(["/api/work/mac/w0/end", "/api/work/mac"]);
    expect(f.api.mock.calls[0]).toEqual(["POST", "/api/work/mac/w0/end", { apps: [] }, { headers: { "x-bubble-work": "w0.k0-secret000" } }]);
    expect(f.kept.get("wisp.macWork")).toBe("w1.k1-secret000");
    f.following.stop();
  });

  it("ends the hub's side on its own computer, and starts again when they come back", async () => {
    const f = await begun();
    f.say(on({ mode: "own", surface: { kind: "none" } }));
    await f.settle();
    expect(f.sent("/w1/end")).toEqual([["POST", "/api/work/mac/w1/end", { apps: [] }, keyed(1)]]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(f.starts()).toHaveLength(1);
    f.restartHub();
    f.say(on({ mode: "watch" }));
    await f.settle();
    expect(f.live.attach).toHaveBeenLastCalledWith(1, "w2.k2-secret000");
    expect(f.d.started).toHaveBeenCalledTimes(1);
    f.following.stop();
  });

  it("ends once, with the apps it worked in", async () => {
    const f = await begun({ mode: "together" });
    f.over({ id: 9, apps: ["Mail"] });
    f.over({ id: 1, apps: ["Numbers"] });
    f.say(null);
    await f.settle();
    expect(f.sent("/end")).toEqual([["POST", "/api/work/mac/w1/end", { apps: ["Numbers"] }, keyed(1)]]);
    expect(f.d.shown).toHaveBeenLastCalledWith(null);
    expect(f.kept.size).toBe(0);
    f.following.stop();
  });

  it("starts the next only once the last has ended, so the hub doesn't take it for another window", async () => {
    const f = await begun();
    let back!: () => void;
    f.api.mockImplementationOnce(() => new Promise((resolve) => { back = () => resolve({ ok: true }); }));
    f.say(null);
    f.say(on({ id: 2, agentId: "a2" }));
    await f.settle();
    expect(f.api.mock.calls.map((c) => c[1])).toEqual(["/api/work/mac", "/api/work/mac/w1/end"]);
    back();
    await f.settle();
    expect(f.starts()).toHaveLength(2);
    f.following.stop();
  });

  it("doesn't wait forever for an end that never answers", async () => {
    const f = await begun();
    f.api.mockImplementationOnce(() => new Promise(() => {}));
    f.say(null);
    f.say(on({ id: 2 }));
    await vi.advanceTimersByTimeAsync(5000);
    expect(f.starts()).toHaveLength(2);
    f.following.stop();
  });

  it("stops the Mac app when the hub has ended the work itself", async () => {
    const f = await begun();
    f.api.mockRejectedValueOnce(Object.assign(new Error("Scout's model changed, so sharing stopped."), { status: 410 }));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(f.live.stop).toHaveBeenCalledExactlyOnceWith("Scout's model changed, so sharing stopped.");
    f.following.stop();
  });

  it("ignores a late word about a session that's over", async () => {
    const f = await begun({ id: 2 });
    f.say(null);
    f.say(on({ id: 2, mode: "guide" }));
    f.say(on({ id: 1 }));
    await f.settle();
    expect(f.starts()).toHaveLength(1);
    expect(f.d.shown).toHaveBeenLastCalledWith(null);
    f.following.stop();
  });

  it("ends what a start made when the session ended while it was on its way", async () => {
    const f = setup();
    await f.settle();
    let back!: () => void;
    f.api.mockImplementationOnce(() => new Promise((resolve) => { back = () => resolve({ id: "w1", key: "k1-secret000" }); }));
    f.say(on({ voice: true }));
    await f.settle();
    f.say(null);
    back();
    await f.settle();
    expect(f.sent("/end")).toEqual([["POST", "/api/work/mac/w1/end", { apps: [] }, keyed(1)]]);
    expect(f.live.attach).not.toHaveBeenCalled();
    expect(f.d.started).not.toHaveBeenCalled();
    f.following.stop();
  });

  it("stops the Mac app, saying why, when the hub won't have it", async () => {
    const f = await begun({ voice: true }, { refuse: Object.assign(new Error("Scout isn't in that chat."), { status: 409 }) });
    expect(f.live.stop).toHaveBeenCalledExactlyOnceWith("Scout isn't in that chat.");
    expect(f.d.started).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    f.say(on({ voice: true, paused: true }));
    await f.settle();
    expect(f.starts()).toHaveLength(1);
    f.following.stop();
  });

  it("stops it too when the hub can't be reached to start", async () => {
    const f = await begun({}, { refuse: new TypeError("Failed to fetch") });
    expect(f.live.stop).toHaveBeenCalledExactlyOnceWith("Couldn't reach your Bubble AI.");
    f.following.stop();
  });

  it("tries a change that didn't arrive again, and stops one the hub refuses", async () => {
    const f = await begun();
    f.api.mockRejectedValueOnce(Object.assign(new Error("busy"), { status: 503 }));
    f.say(on({ mode: "guide" }));
    await f.settle();
    expect(f.live.stop).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(f.starts().at(-1)![2]).toMatchObject({ mode: "guide" });
    f.api.mockRejectedValueOnce(Object.assign(new Error("Only you can see what's on this Mac."), { status: 403 }));
    f.say(on({ mode: "together" }));
    await f.settle();
    expect(f.live.stop).toHaveBeenCalledExactlyOnceWith("Only you can see what's on this Mac.");
    f.following.stop();
  });

  it("pauses or stops the Mac app when the hub says so, for this work only", async () => {
    const f = await begun();
    f.hear({ type: "mac_work", workId: "w9", state: "ended", why: "no" });
    expect(f.live.stop).not.toHaveBeenCalled();
    f.hear({ type: "mac_work", workId: "w1", state: "paused", why: "Scout's model changed." });
    expect(f.live.pause).toHaveBeenCalledExactlyOnceWith("Scout's model changed.");
    f.hear({ type: "mac_work", workId: "w1", state: "ended", why: "Sam moved Scout." });
    expect(f.live.stop).toHaveBeenCalledExactlyOnceWith("Sam moved Scout.");
    f.following.stop();
  });

  it("says the hub's note once", async () => {
    const f = setup();
    await f.settle();
    f.api.mockResolvedValue({ id: "w1", key: "k1-secret000", note: "Scout's model isn't on your computer." });
    f.say(on());
    await f.settle();
    await vi.advanceTimersByTimeAsync(40_000);
    expect(f.d.started).toHaveBeenCalledExactlyOnceWith(on(), "Scout's model isn't on your computer.");
    f.following.stop();
  });

  it("ends a session with a call when they hang up, and leaves a shared screen on", async () => {
    const f = await begun();
    f.hang({ agentId: "a1", channelId: "dm1" });
    expect(f.live.stop).not.toHaveBeenCalled();
    f.say(on({ id: 2, voice: true }));
    f.hang({ agentId: "a2", channelId: "dm2" });
    expect(f.live.stop).not.toHaveBeenCalled();
    f.hang({ agentId: "a1", channelId: "dm1" });
    expect(f.live.stop).toHaveBeenCalledExactlyOnceWith();
    f.following.stop();
  });

  it("knows when they've sent something in its chat since it began, and keeps that for Stop", async () => {
    const f = await begun();
    const message = (channelId: string, kind: string) => ({ type: "message", message: { id: "m", channelId, author: { kind, id: "me" } } });
    f.hear(message("other", "user"));
    f.hear(message("dm1", "agent"));
    // in another session of that chat: nothing was asked here
    f.hear({ type: "message", message: { ...message("dm1", "user").message, threadId: "m9" } });
    expect(f.following.asked()).toBe(false);
    f.hear(message("dm1", "user"));
    expect(f.following.asked()).toBe(true);
    f.say(null);
    expect(f.following.session()).toMatchObject({ id: 1 });
    expect(f.following.asked()).toBe(true);
    f.following.stop();
  });
});
