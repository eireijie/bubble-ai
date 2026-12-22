import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { createHands, cleanStep, handsPath, DENIED_MS } = require("../src/hands.cjs");

/** The helper, answering as the real one does. */
class Helper extends EventEmitter {
  heard: any[] = [];
  silent = false;
  stdout = Object.assign(new EventEmitter(), { setEncoding: vi.fn() });
  stderr = new EventEmitter();
  kill = vi.fn();
  stdin = Object.assign(new EventEmitter(), {
    end: vi.fn(),
    write: (line: string) => {
      const r = JSON.parse(line);
      this.heard.push(r);
      if (this.silent && r.op !== "apps") return true;
      const answer =
        r.op === "apps" ? { ok: true, apps: [{ app: "com.apple.iWork.Numbers", name: "Numbers", blocked: false, front: false }, { app: "com.apple.mail", name: "Mail", blocked: false, front: true }, { app: "com.apple.Terminal", name: "Terminal", blocked: true, front: false }] }
        : r.op === "status" ? { ok: true, accessibility: true, screen: false }
        : r.op === "ask" ? { ok: true, accessibility: false }
        : { ok: true, look: 1, window: { title: "Orders", id: 77, frame: { x: 1, y: 2, width: 3, height: 4 } }, ...(r.op === "press" ? { at: { x: 5, y: 6, width: 7, height: 8 } } : {}) };
      queueMicrotask(() => this.stdout.emit("data", `${JSON.stringify({ ...answer, id: r.id })}\n`));
      return true;
    },
  });
}
function setup(answer: (q: any) => boolean | null | Promise<boolean | null> = () => true, more: object = {}) {
  const helpers: Helper[] = [], steps: any[] = [];
  const askPerson = vi.fn(async (q: any) => answer(q));
  let time = 1000;
  const hands = createHands({ helper: "/app/bubble-hands", askPerson, onStep: (s: any) => steps.push(s), spawn: () => { const h = new Helper(); helpers.push(h); return h; }, now: () => time, ...more });
  return { hands, helpers, steps, askPerson, later: (ms: number) => { time += ms; } };
}
afterEach(() => vi.useRealTimers());
const work = (h: any) => h.start({ agentName: "Scout" }).id;

describe("what an agent may do on this Mac", () => {
  it("asks once about each app, by name, before anything in it is read", async () => {
    const { hands, helpers, askPerson } = setup();
    const id = work(hands);
    expect((await hands.act(id, { op: "look", app: "Numbers" })).ok).toBe(true);
    expect(askPerson.mock.calls).toEqual([[{ agentName: "Scout", appName: "Numbers" }]]);
    await hands.act(id, { op: "press", app: "numbers.app", look: 1, n: 4 });
    expect(askPerson).toHaveBeenCalledTimes(1);
    await hands.act(id, { op: "look", app: "com.apple.mail" });
    expect(askPerson).toHaveBeenLastCalledWith({ agentName: "Scout", appName: "Mail" });
    // the helper is told exactly which apps, and only those
    expect(helpers[0].heard.filter((r) => r.op !== "apps").map((r) => r.allowed)).toEqual([["com.apple.iWork.Numbers"], ["com.apple.iWork.Numbers"], ["com.apple.iWork.Numbers", "com.apple.mail"]]);
    expect(hands.stop(id)).toEqual({ apps: ["Numbers", "Mail"] });
  });

  it("takes Not now for an answer, and doesn't nag", async () => {
    const { hands, helpers, askPerson, later } = setup(() => false);
    const id = work(hands);
    expect(await hands.act(id, { op: "look", app: "Mail" })).toMatchObject({ ok: false, code: "denied" });
    expect(await hands.act(id, { op: "look", app: "Mail" })).toMatchObject({ code: "denied" });
    expect(askPerson).toHaveBeenCalledTimes(1);
    expect(helpers[0].heard.every((r) => r.op === "apps")).toBe(true);
    later(DENIED_MS + 1);
    await hands.act(id, { op: "look", app: "Mail" });
    expect(askPerson).toHaveBeenCalledTimes(2);
    expect(hands.stop(id)).toEqual({ apps: [] });
  });

  it("no answer isn't a no: it can ask again", async () => {
    let said: boolean | null = null;
    const { hands } = setup(() => said);
    const id = work(hands);
    expect(await hands.act(id, { op: "look", app: "Mail" })).toMatchObject({ code: "no-answer" });
    said = true;
    expect(await hands.act(id, { op: "look", app: "Mail" })).toMatchObject({ ok: true });
  });

  it("never even asks about an app that's off limits, or one that isn't open", async () => {
    const { hands, askPerson } = setup();
    const id = work(hands);
    expect(await hands.act(id, { op: "look", app: "Terminal" })).toMatchObject({ code: "blocked" });
    expect((await hands.act(id, { op: "look", app: "Pages" })).error).toMatch(/isn't open. These are: Numbers, Mail\./);
    expect(askPerson).not.toHaveBeenCalled();
    expect((await hands.act(id, { op: "apps" })).apps).toEqual([{ name: "Numbers", allowed: false, front: false }, { name: "Mail", allowed: false, front: true }]);
  });

  it("finds the one app a short name can mean, and asks which when there are two", async () => {
    const { hands, askPerson } = setup();
    const id = work(hands);
    expect((await hands.act(id, { op: "look", app: "Number" })).ok).toBe(true);
    expect(askPerson).toHaveBeenLastCalledWith({ agentName: "Scout", appName: "Numbers" });
    expect((await hands.act(id, { op: "look", app: "Apple Mail" })).ok).toBe(true);
    // a short name never reaches one that's off limits
    expect(await hands.act(id, { op: "look", app: "termin" })).toMatchObject({ code: "blocked" });
    // "m" could be anything
    expect(await hands.act(id, { op: "look", app: "ma" })).toMatchObject({ code: "not-open" });
  });

  it("a yes lasts for this work only", async () => {
    const { hands, askPerson } = setup();
    await hands.act(work(hands), { op: "look", app: "Mail" });
    const second = work(hands);
    await hands.act(second, { op: "look", app: "Mail" });
    expect(askPerson).toHaveBeenCalledTimes(2);
  });

  it("stop means stop: a step under way, one waiting for a yes, and one that comes late all do nothing", async () => {
    let answer!: (yes: boolean) => void;
    const { hands, helpers } = setup(() => new Promise((r) => { answer = r; }));
    const id = work(hands);
    const waiting = hands.act(id, { op: "press", app: "Mail", look: 1, n: 1 });
    const after = hands.act(id, { op: "look", app: "Mail" });
    await vi.waitFor(() => expect(answer).toBeTypeOf("function"));
    hands.stop(id);
    answer(true);
    expect(await waiting).toMatchObject({ code: "over" });
    expect(await after).toMatchObject({ code: "over" });
    expect(await hands.act(id, { op: "look", app: "Mail" })).toMatchObject({ code: "over" });
    expect(helpers.flatMap((h) => h.heard).some((r) => r.op === "press" || r.op === "look")).toBe(false);
    expect(helpers[0].kill).toHaveBeenCalled();
  });

  it("does one step at a time, in order", async () => {
    const { hands, helpers } = setup();
    const id = work(hands);
    await Promise.all([hands.act(id, { op: "look", app: "Mail" }), hands.act(id, { op: "press", app: "Mail", look: 1, n: 2 }), hands.act(id, { op: "key", app: "Mail", keys: "Enter" })]);
    expect(helpers[0].heard.filter((r) => r.op !== "apps").map((r) => r.op)).toEqual(["look", "press", "key"]);
  });

  it("gives up on an app that hangs, and works again after", async () => {
    vi.useFakeTimers();
    const { hands, helpers } = setup(undefined, { stepMs: 50 });
    const id = work(hands);
    await hands.act(id, { op: "look", app: "Mail" });
    helpers[0].silent = true;
    const stuck = hands.act(id, { op: "press", app: "Mail", look: 1, n: 1 });
    await vi.advanceTimersByTimeAsync(60);
    expect(await stuck).toMatchObject({ ok: false, error: expect.stringMatching(/didn't answer in time/) });
    expect(await hands.act(id, { op: "look", app: "Mail" })).toMatchObject({ ok: true });
    expect(helpers).toHaveLength(2);
  });

  it("says where it's working for the outline, and that it's over", async () => {
    const { hands, steps } = setup();
    const id = work(hands);
    await hands.act(id, { op: "look", app: "Numbers" });
    await hands.act(id, { op: "press", app: "Numbers", look: 1, n: 1 });
    hands.stop(id);
    expect(steps).toEqual([{ app: "Numbers", frame: { x: 1, y: 2, width: 3, height: 4 }, windowId: 77, at: undefined }, { app: "Numbers", frame: { x: 1, y: 2, width: 3, height: 4 }, windowId: 77, at: { x: 5, y: 6, width: 7, height: 8 } }, null]);
  });

  it("passes on only steps it knows, and nothing extra in them", () => {
    expect(cleanStep({ op: "press", app: "Mail", look: 1, n: 2, allowed: ["com.apple.Terminal"], id: 9 })).toEqual({ op: "press", app: "Mail", look: 1, n: 2 });
    for (const bad of [null, {}, { op: "run", app: "Mail" }, { op: "ask" }, { op: "status" }, { op: "press", app: "Mail", look: 1 }, { op: "look" }, { op: "look", app: "  " }, { op: "fill", app: "Mail", look: 1, n: 1, text: 5 }, { op: "type", app: "Mail", text: "x".repeat(20_001) }, { op: "menu", app: "Mail", path: ["a", 2] }, { op: "scroll", app: "Mail", direction: "sideways" }]) expect(cleanStep(bad)).toBeNull();
  });

  it("is only there on a Mac whose build has the helper", async () => {
    expect(handsPath({ platform: "win32", exists: () => true })).toBeNull();
    expect(handsPath({ platform: "darwin", exists: () => false })).toBeNull();
    expect(handsPath({ platform: "darwin", packaged: true, resourcesPath: "/R", exists: () => true })).toBe("/R/hands/bubble-hands");
    const none = createHands({ helper: null, askPerson: async () => true });
    expect(none.available()).toBe(false);
    expect(none.start({ agentName: "Scout" })).toBeNull();
    expect(await none.status()).toEqual({ accessibility: false, screen: false });
  });
});
