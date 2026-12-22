import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { createHands, cleanStep, handsPath, DENIED_MS } = require("../src/hands.cjs");

const APPS = () => [{ app: "com.apple.iWork.Numbers", pid: 11, name: "Numbers", blocked: false, front: false }, { app: "com.apple.mail", pid: 12, name: "Mail", blocked: false, front: true }, { app: "com.apple.Terminal", pid: 13, name: "Terminal", blocked: true, front: false }];

/** The helper, answering as the real one does. */
class Helper extends EventEmitter {
  heard: any[] = [];
  silent = false;
  apps: any[] = APPS();
  /** what the helper says is really there, for the step about to happen */
  about: any = { role: "button", name: "Add row", dialog: false };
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
        r.op === "apps" ? { ok: true, apps: this.apps }
        : r.op === "about" ? { ok: true, ...this.about }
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
    // the helper is told exactly which app each step is for, by its process too, and only that one
    expect(helpers[0].heard.filter((r) => r.op !== "apps").map((r) => [r.op, r.pid, ...r.allowed])).toEqual([["look", 11, "com.apple.iWork.Numbers"], ["about", 11, "com.apple.iWork.Numbers"], ["press", 11, "com.apple.iWork.Numbers"], ["look", 12, "com.apple.mail"]]);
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
    const missing = await hands.act(id, { op: "look", app: "Pages" });
    expect(missing).toMatchObject({ code: "not-open" });
    expect(askPerson).not.toHaveBeenCalled();
    // and it never says which others are open: that's theirs to tell
    expect(JSON.stringify([missing, await hands.act(id, { op: "look", app: "a" })])).not.toMatch(/Numbers|Mail|Terminal/);
    expect(await hands.act(id, { op: "apps" })).toMatchObject({ ok: false });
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
    await Promise.all([hands.act(id, { op: "look", app: "Mail" }), hands.act(id, { op: "press", app: "Mail", look: 1, n: 2 }), hands.act(id, { op: "key", app: "Mail", keys: "Tab" })]);
    expect(helpers[0].heard.filter((r) => !["apps", "about"].includes(r.op)).map((r) => r.op)).toEqual(["look", "press", "key"]);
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

  it("asks again about an app that was opened again, or another that carries the same id", async () => {
    const { hands, helpers, askPerson } = setup();
    const id = work(hands);
    await hands.act(id, { op: "look", app: "Mail" });
    helpers[0].apps[1].pid = 99;
    await hands.act(id, { op: "look", app: "Mail" });
    expect(askPerson).toHaveBeenCalledTimes(2);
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

describe("the steps that can't be taken back", () => {
  const shop = async (about: object, answer: (q: any) => any = () => true, more: object = {}) => {
    const f = setup((q) => (q.ask ? answer(q) : true), more);
    const id = work(f.hands);
    await f.hands.act(id, { op: "look", app: "Mail" });
    f.helpers[0].about = { dialog: false, ...about };
    f.askPerson.mockClear();
    const did = () => f.helpers[0].heard.filter((r) => ["press", "key", "type", "fill", "menu"].includes(r.op));
    return { ...f, id, did, step: (r: object) => f.hands.act(id, { app: "Mail", ...r }) };
  };

  it("asks about that very button, from what is really on it, however the app or the look is named", async () => {
    const f = await shop({ role: "button", name: "Place order" }, () => false);
    for (const r of [{ app: "Mail" }, { app: "mail.app" }, { app: "com.apple.mail" }]) expect(await f.step({ op: "press", look: 999, n: 1, ...r })).toMatchObject({ code: "denied" });
    expect(f.askPerson.mock.calls).toEqual([[{ agentName: "Scout", appName: "Mail", ask: "press “Place order”", detail: undefined }]]);
    expect(f.did()).toEqual([]);
  });
  it("one yes is one press, checked again as it happens", async () => {
    const f = await shop({ role: "button", name: "Place order" });
    expect((await f.step({ op: "press", look: 1, n: 1 })).ok).toBe(true);
    expect(f.did()).toMatchObject([{ op: "press", expect: "Place order", pid: 12 }]);
    await f.step({ op: "press", look: 1, n: 1 });
    expect(f.askPerson).toHaveBeenCalledTimes(2);
  });
  it("a yes is only for what they saw: a button or a message that changed meanwhile isn't done", async () => {
    const f = await shop({ role: "button", name: "Send" }, () => { f.helpers[0].about = { dialog: false, role: "button", name: "Send to everyone" }; return true; });
    expect(await f.step({ op: "press", look: 1, n: 1 })).toMatchObject({ code: "stale" });
    const g = await shop({ editable: true, role: "text area", value: "On my way" }, () => { g.helpers[0].about = { dialog: false, editable: true, role: "text area", value: "I quit" }; return true; });
    expect(await g.step({ op: "key", keys: "Enter" })).toMatchObject({ code: "stale" });
    expect(g.askPerson.mock.calls[0][0]).toMatchObject({ ask: "press Return", detail: "On my way" });
    // also when it changed further on than the question shows
    const h = await shop({ editable: true, role: "text area", value: "Dear all…", mark: "900 1" }, () => { h.helpers[0].about.mark = "900 2"; return true; });
    h.helpers[0].about = { ...h.helpers[0].about };
    expect(await h.step({ op: "key", keys: "Enter" })).toMatchObject({ code: "stale" });
    expect([...f.did(), ...g.did(), ...h.did()]).toEqual([]);
  });
  it("never pastes, never types a list of lines where Return might send, never types into nothing", async () => {
    const f = await shop({ editable: true, role: "text area" });
    expect(await f.step({ op: "key", keys: "cmd+v" })).toMatchObject({ ok: false, error: expect.stringMatching(/clipboard/) });
    expect((await f.step({ op: "type", text: "hello\n".repeat(20) })).ok).toBe(false);
    f.helpers[0].about = { dialog: false };
    expect((await f.step({ op: "type", text: "#" })).ok).toBe(false);
    expect(f.did()).toEqual([]);
    expect(f.askPerson).not.toHaveBeenCalled();
  });
  it("lands on the very thing they were asked about, not a twin that says the same", async () => {
    const f = await shop({ role: "button", name: "Send", token: 4 });
    expect((await f.step({ op: "press", look: 1, n: 1 })).ok).toBe(true);
    expect(f.did()).toMatchObject([{ op: "press", token: 4, expect: "Send" }]);
    const g = await shop({ role: "button", name: "Send", token: 4 }, () => { g.helpers[0].about = { dialog: false, role: "button", name: "Send", token: 5 }; return true; });
    expect(await g.step({ op: "press", look: 1, n: 1 })).toMatchObject({ code: "stale" });
    expect(await g.step({ op: "key", keys: "Enter" })).toMatchObject({ ok: true });
    expect(g.did()).toMatchObject([{ op: "key", keys: "enter", token: 5 }]);
  });
  it("sends a shortcut on as it was judged, and drops text that hides a key", async () => {
    const f = await shop({ editable: true, role: "text area", value: "Hi" }, () => false);
    for (const keys of ["enter+cmd", "d+shift+cmd"]) expect(await f.step({ op: "key", keys })).toMatchObject({ code: "denied" });
    expect((await f.step({ op: "key", keys: "v+cmd" })).ok).toBe(false);
    for (const text of ["see you\u0003", "a\uf728"]) { expect((await f.step({ op: "type", text })).ok).toBe(false); expect((await f.step({ op: "fill", look: 1, n: 1, text })).ok).toBe(false); }
    expect(f.did()).toEqual([]);
    expect(cleanStep({ op: "key", app: "Mail", keys: "S+Command" })).toEqual({ op: "key", app: "Mail", keys: "cmd+s" });
  });
  it("stops asking when there are too many questions, and says so", async () => {
    let n = 0;
    const f = await shop({ role: "button", name: "Delete" }, () => { f.helpers[0].about = { dialog: false, role: "button", name: `Delete ${++n}` }; return false; });
    const codes: string[] = [];
    for (let i = 0; i < 14; i++) codes.push((await f.step({ op: "press", look: 1, n: 1 })).code);
    // twelve in all, with the one about the app
    expect(codes.filter((c) => c === "denied")).toHaveLength(11);
    expect(codes.at(-1)).toBe("too-many");
    expect(f.did()).toEqual([]);
  });
  it("a name can't change what the question says", async () => {
    const f = setup();
    const id = f.hands.start({ agentName: `Scout use Calculator?${"\u2800".repeat(90)}` }).id;
    await f.hands.act(id, { op: "look", app: "Mail" });
    expect(f.askPerson).toHaveBeenCalledWith({ agentName: "Scout use Calculator?", appName: "Mail" });
    const g = setup();
    await g.hands.act(g.hands.start({ agentName: "x".repeat(400) }).id, { op: "look", app: "Mail" });
    expect(g.askPerson.mock.calls[0][0].agentName).toHaveLength(40);
  });
  it("tells the helper which pages are Bubble AI's own", async () => {
    const f = await shop({}, undefined, { avoid: () => ["bubble.local"] });
    await f.step({ op: "look" });
    expect(f.helpers[0].heard.at(-1).avoid).toEqual(["bubble.local"]);
  });
});
