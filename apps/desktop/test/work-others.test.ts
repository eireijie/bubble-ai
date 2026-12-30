import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { createOthers } = require("../src/work-others.cjs");

const windows = [
  { id: 1, pid: 11, app: "com.apple.Safari", layer: 0, private: true },
  { id: 2, pid: 11, app: "com.apple.Safari", layer: 0, private: false },
  { id: 3, pid: 12, app: "com.apple.mail", layer: 0, private: false },
];
function fakeEyes(more: Record<string, unknown> = {}) {
  const on = vi.fn(() => vi.fn());
  return {
    available: vi.fn(() => true), status: vi.fn(async () => ({ accessibility: true, screen: false, keys: true })),
    at: vi.fn(async () => ({ ok: true })), region: vi.fn(async () => ({ ok: true })), windows: vi.fn(async () => ({ ok: true, windows })),
    text: vi.fn(async () => ({ ok: true, text: "x" })), picture: vi.fn(async () => ({ ok: true, image: "aGk=" })), read: vi.fn(async () => ({ ok: true })),
    watch: vi.fn(async () => ({ ok: true })), unwatch: vi.fn(async () => ({ ok: true })), person: vi.fn(async () => ({ ok: true, idle: 3 })),
    on, setRules: vi.fn(async () => {}), isPrivate: vi.fn(async () => false), ...more,
  };
}
const rules = (more: object = {}) => ({ op: "rules", private: ["com.apple.Messages"], own: [1], avoid: [], pictures: "send", ...more });
const fakePrivacy = (r: () => any = rules) => ({
  rules: vi.fn(r), note: vi.fn(), onChange: vi.fn(() => vi.fn()),
  state: vi.fn(() => ({ apps: [{ id: "com.apple.Messages", name: "Messages", icon: "data:image/png;base64,AA==" }], pictures: "send" })),
});

describe("the pieces other parts of the app make", () => {
  it("quietly aren't there when they weren't handed over", async () => {
    const o = createOthers();
    expect(o.eyes.available()).toBe(false);
    expect(await o.eyes.status()).toEqual({ accessibility: false, screen: false });
    for (const answer of [o.eyes.windows(), o.eyes.picture({ window: 1 }), o.eyes.watch({ kind: "display", id: "1" }), o.eyes.person(), o.eyes.region({}, {})]) expect(await answer).toMatchObject({ ok: false, code: "none" });
    expect(o.eyes.on("moved", () => {})()).toBeUndefined();
    expect(o.privacy.wordsOnly()).toBe(false);
    expect(await o.isPrivate("com.apple.mail", 12)).toBe(false);
    expect(o.privacy.never()).toEqual([]);
    expect(o.privacy.note({ agent: "a", kind: "saw", what: "x" })).toBeUndefined();
    expect(o.shortcuts.on("stop", () => {})()).toBeUndefined();
    expect(o.shortcuts.liveKeysNew()).toBe(false);
    expect(o.shortcuts.liveKeysUsed()).toBeUndefined();
    expect(o.companion.setSignal({ watching: true })).toBeUndefined();
    expect(o.companion.call()).toBeNull();
    expect(o.point.pick("p1")).toBeNull();
    expect(o.point.start({})).toBeUndefined();
  });

  it("may be handed over as a function, for what's made after work.cjs", async () => {
    let eyes: any = null;
    const o = createOthers({ eyes: () => eyes });
    expect(o.eyes.available()).toBe(false);
    eyes = fakeEyes();
    expect(o.eyes.available()).toBe(true);
    expect(await o.eyes.status()).toEqual({ accessibility: true, screen: false });
  });

  it("gives bubble-eyes the shapes it takes", async () => {
    const eyes = fakeEyes();
    const o = createOthers({ eyes });
    await o.eyes.at({ x: 3, y: 4 });
    await o.eyes.region({ x: 1, y: 2, width: 3, height: 4 }, { window: 9 });
    await o.eyes.picture({ window: 2, max: 416 });
    await o.eyes.read({ display: 1 });
    await o.eyes.watch({ kind: "window", id: 2, app: "Safari" });
    await o.eyes.unwatch();
    const heard = vi.fn();
    o.eyes.on("gone", heard);
    expect(eyes.at).toHaveBeenCalledWith({ x: 3, y: 4 });
    expect(eyes.region).toHaveBeenCalledWith({ x: 1, y: 2, width: 3, height: 4 }, { window: 9 });
    expect(eyes.picture).toHaveBeenCalledWith({ window: 2, max: 416 });
    expect(eyes.read).toHaveBeenCalledWith({ display: 1 });
    expect(eyes.watch).toHaveBeenCalledWith({ kind: "window", id: 2, app: "Safari" });
    expect(eyes.unwatch).toHaveBeenCalled();
    expect(eyes.on).toHaveBeenCalledWith("gone", heard);
  });

  it("makes no picture while they chose words only", async () => {
    const eyes = fakeEyes();
    const o = createOthers({ eyes, privacy: fakePrivacy(() => rules({ pictures: "words" })) });
    expect(o.privacy.wordsOnly()).toBe(true);
    expect(await o.eyes.picture({ window: 1 })).toMatchObject({ ok: false, code: "words-only" });
    expect(eyes.picture).not.toHaveBeenCalled();
  });

  it("takes rules that can't be read as private and words only", async () => {
    const eyes = fakeEyes();
    const o = createOthers({ eyes, privacy: fakePrivacy(() => { throw new Error("broken"); }) });
    expect(o.privacy.wordsOnly()).toBe(true);
    expect(o.privacy.listed("com.apple.mail")).toBe(true);
    expect(await o.isPrivate("com.apple.mail", 12)).toBe(true);
    expect(await o.eyes.picture({ window: 1 })).toMatchObject({ code: "words-only" });
  });

  it("passes notes on as the list takes them, and the private list as names", () => {
    const privacy = fakePrivacy();
    const o = createOthers({ privacy });
    o.privacy.note({ agent: "Scout", kind: "saw", app: "Safari", what: "Looked at Sales in Safari", how: "Live session" });
    expect(privacy.note).toHaveBeenCalledWith({ agent: "Scout", what: "saw", app: "Safari", text: "Looked at Sales in Safari", how: "Live session" });
    expect(o.privacy.never()).toEqual([{ name: "Messages", icon: "data:image/png;base64,AA==" }]);
  });

  describe("private apps and windows", () => {
    it("says yes for their list before asking anything else", async () => {
      const eyes = fakeEyes({ isPrivate: vi.fn(async () => false) });
      const o = createOthers({ eyes, privacy: fakePrivacy() });
      expect(await o.isPrivate("com.apple.Messages", 5)).toBe(true);
      expect(eyes.isPrivate).not.toHaveBeenCalled();
    });

    it("asks bubble-eyes about a window, or without one about the app (its front window)", async () => {
      const eyes = fakeEyes({ isPrivate: vi.fn(async (q: any) => q.window === 7) });
      const o = createOthers({ eyes });
      expect(await o.isPrivate("com.apple.Safari", 11, 7)).toBe(true);
      expect(eyes.isPrivate).toHaveBeenLastCalledWith({ app: "com.apple.Safari", window: 7 });
      expect(await o.isPrivate("com.apple.mail", 12)).toBe(false);
      expect(eyes.isPrivate).toHaveBeenLastCalledWith({ app: "com.apple.mail" });
      expect(eyes.windows).not.toHaveBeenCalled();
    });
  });

  it("asks for what's on the call, and hands points to Point and Chat", () => {
    const companion = { setSignal: vi.fn(), signal: () => ({ call: { agentId: "a1", channelId: "c1" } }) };
    const point = { start: vi.fn(), pick: vi.fn(() => "picked") };
    const o = createOthers({ companion, point });
    expect(o.companion.call()).toEqual({ agentId: "a1", channelId: "c1" });
    o.companion.setSignal({ watching: true, acting: false });
    expect(companion.setSignal).toHaveBeenCalledWith({ watching: true, acting: false });
    o.point.start({ channelId: "c1", agentId: "a1" });
    expect(point.start).toHaveBeenCalledWith({ channelId: "c1", agentId: "a1" });
    expect(o.point.pick("p2")).toBe("picked");
    expect(point.pick).toHaveBeenCalledWith("p2");
  });
});
