import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { createHands, cleanStep, handsPath, DENIED_MS } = require("../src/hands.cjs");

const APPS = () => [{ app: "com.apple.iWork.Numbers", pid: 11, name: "Numbers", blocked: false, front: false }, { app: "com.apple.mail", pid: 12, name: "Mail", blocked: false, front: true }, { app: "com.apple.Terminal", pid: 13, name: "Terminal", blocked: true, front: false }];

/** The helper, answering as the real one does. */
class Helper extends EventEmitter {
  heard: any[] = [];
  silent = false;
  /** an answer of this test's own, instead of the usual one */
  reply?: (r: any) => object | undefined;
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
      const answer = this.reply?.(r) ??
        (r.op === "apps" ? { ok: true, apps: this.apps }
        : r.op === "about" ? { ok: true, ...this.about }
        : r.op === "status" ? { ok: true, accessibility: true, screen: false }
        : r.op === "ask" ? { ok: true, accessibility: false }
        : { ok: true, look: 1, window: { title: "Orders", id: 77, frame: { x: 1, y: 2, width: 3, height: 4 } }, ...(r.op === "press" ? { at: { x: 5, y: 6, width: 7, height: 8 } } : {}) });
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
    expect(handsPath({ platform: "darwin", packaged: true, resourcesPath: "/R", exists: () => true })).toBe(path.join("/R", "hands", "bubble-hands"));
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

/** A promise that's answered when the test says. */
function later<T = any>() {
  let answer!: (v: T) => void;
  return { promise: new Promise<T>((r) => (answer = r)), answer };
}
const settle = () => new Promise((r) => setTimeout(r, 5));
const did = (helpers: Helper[]) => helpers.flatMap((h) => h.heard).filter((r) => ["look", "press", "fill", "type", "key", "menu", "scroll"].includes(r.op));
/** Work begun by an agent whose "always" can be kept. */
const asAgent = (h: any) => h.start({ agentName: "Scout", agentId: "agent_1" }).id;
function fakeAllowed(kept = true) {
  const always = new Set<string>();
  return {
    always,
    has: vi.fn(async (agentId: string, app: { app: string; pid: number }) => always.has(`${agentId}:${app.app}`)),
    add: vi.fn(async (agentId: string, _name: string, app: { app: string }) => {
      if (kept) always.add(`${agentId}:${app.app}`);
      return kept;
    }),
  };
}

describe("apps and windows they keep private", () => {
  it("are refused before anyone is asked, without a word about why", async () => {
    const { hands, helpers, askPerson } = setup(() => true, { isPrivate: async (bundle: string) => bundle === "com.apple.mail" });
    const id = work(hands);
    for (const request of [{ op: "look", app: "Mail" }, { op: "press", app: "Mail", look: 1, n: 1 }, { op: "type", app: "Mail", text: "hi" }, { op: "menu", app: "Mail", path: ["File", "Save"] }]) {
      const answer = await hands.act(id, request);
      expect(answer).toMatchObject({ ok: false, code: "private" });
      expect(answer.error).not.toMatch(/list|window|browser/i);
    }
    expect(askPerson).not.toHaveBeenCalled();
    expect(helpers.flatMap((h) => h.heard).every((r) => r.op === "apps")).toBe(true);
    // another app is its own question as ever
    expect(await hands.act(id, { op: "look", app: "Numbers" })).toMatchObject({ ok: true });
  });

  it("are checked again on the window really looked at: its words never go back", async () => {
    let turned = false;
    const isPrivate = vi.fn(async (_bundle: string, _pid: number, window?: number) => turned && window === 77);
    const f = setup(() => true, { isPrivate });
    const id = work(f.hands);
    expect(await f.hands.act(id, { op: "look", app: "Mail" })).toMatchObject({ ok: true });
    turned = true;
    const refused = await f.hands.act(id, { op: "look", app: "Mail" });
    expect(refused).toEqual({ ok: false, code: "private", error: expect.any(String) });
    expect(JSON.stringify(refused)).not.toContain("Orders");
    expect(isPrivate).toHaveBeenLastCalledWith("com.apple.mail", 12, 77);
    // nothing of it is remembered or drawn
    expect(f.hands.thing(1, 1)).toBeNull();
    expect(f.steps).toHaveLength(1);
  });

  it("are never read or acted in when one comes to the front while a step waits for them", async () => {
    let turned = false;
    const f = setup((q) => { if (q.ask) turned = true; return true; }, { isPrivate: async () => turned });
    const id = work(f.hands);
    f.helpers.length = 0;
    await f.hands.act(id, { op: "look", app: "Mail" });
    f.helpers[0].about = { dialog: false, role: "button", name: "Send" };
    // a private window while the question about the button was up: it isn't pressed
    expect(await f.hands.act(id, { op: "press", app: "Mail", look: 1, n: 1 })).toMatchObject({ code: "private" });
    expect(did(f.helpers).some((r) => r.op === "press")).toBe(false);
    // and one that came while it waited for them to stop: not even looked at
    turned = false;
    const g = setup(() => true, { isPrivate: async () => turned, yieldTo: async () => { turned = true; return "waited"; } });
    const other = work(g.hands);
    await g.hands.act(other, { op: "look", app: "Mail" });
    expect(await g.hands.act(other, { op: "key", app: "Mail", keys: "Tab" })).toMatchObject({ code: "private" });
    expect(g.helpers[0].heard.some((r) => r.op === "about" || r.op === "key")).toBe(false);
  });

  it("keep their words after a step that changed something too", async () => {
    let checks = 0;
    const f = setup(() => true, { isPrivate: async (_b: string, _p: number, window?: number) => window === 77 && ++checks > 0 });
    const id = work(f.hands);
    f.helpers.length = 0;
    const answer = await f.hands.act(id, { op: "scroll", app: "Mail", direction: "down" });
    expect(answer).toMatchObject({ ok: false, code: "private", error: expect.stringMatching(/It was done/) });
    expect(answer.window).toBeUndefined();
    expect(did(f.helpers).map((r) => r.op)).toEqual(["scroll"]);
    expect(f.steps).toEqual([]);
  });
});

describe("pictures", () => {
  it("never come from bubble-hands: a look's picture is bubble-eyes' of that window", async () => {
    const picture = vi.fn(async () => ({ ok: true, image: "cGljdHVyZQ==" }));
    const f = setup(() => true, { picture });
    const id = work(f.hands);
    const answer = await f.hands.act(id, { op: "look", app: "Mail", picture: true });
    expect(answer).toMatchObject({ ok: true, image: "cGljdHVyZQ==" });
    expect(picture).toHaveBeenCalledWith(77);
    expect(f.helpers[0].heard.find((r) => r.op === "look").picture).toBe(false);
    // none unless asked
    picture.mockClear();
    expect((await f.hands.act(id, { op: "look", app: "Mail" })).image).toBeUndefined();
    expect(picture).not.toHaveBeenCalled();
  });

  it("aren't made under words only, which every look says", async () => {
    const picture = vi.fn(async () => ({ ok: true, image: "cGljdHVyZQ==" }));
    const f = setup(() => true, { picture, wordsOnly: () => true });
    const id = work(f.hands);
    for (const request of [{ op: "look", app: "Mail", picture: true }, { op: "look", app: "Mail" }]) {
      const answer = await f.hands.act(id, request);
      expect(answer).toMatchObject({ ok: true, wordsOnly: true });
      expect(answer.image).toBeUndefined();
    }
    expect(picture).not.toHaveBeenCalled();
    expect(f.helpers[0].heard.filter((r) => r.op === "look").every((r) => r.picture === false)).toBe(true);
  });

  it("of a window that turned private drop the whole look; one that can't be had leaves the words", async () => {
    let taken: any = { ok: false, code: "private" };
    const f = setup(() => true, { picture: async () => taken });
    const id = work(f.hands);
    expect(await f.hands.act(id, { op: "look", app: "Mail", picture: true })).toEqual({ ok: false, code: "private", error: expect.any(String) });
    taken = { ok: false, code: "words-only" };
    expect(await f.hands.act(id, { op: "look", app: "Mail", picture: true })).toMatchObject({ ok: true, wordsOnly: true });
    taken = { ok: false, code: "busy" };
    const plain = await f.hands.act(id, { op: "look", app: "Mail", picture: true });
    expect(plain).toMatchObject({ ok: true, window: { title: "Orders" } });
    expect(plain.image).toBeUndefined();
  });
});

describe("how long a yes lasts", () => {
  const ask = (answers: any[], more: object = {}) => {
    const allowed = fakeAllowed();
    const f = setup(() => answers.shift() ?? true, { allowed, ...more });
    return { ...f, allowed, id: asAgent(f.hands) };
  };

  it("is offered only where an agent's always can be kept", async () => {
    const f = ask(["stop"]);
    await f.hands.act(f.id, { op: "look", app: "Mail" });
    expect(f.askPerson).toHaveBeenCalledWith({ agentName: "Scout", appName: "Mail", lasts: true, bundle: "com.apple.mail", pid: 12 });
    // no agent id (an older page's work): the old two answers only
    const old = setup(() => "always", { allowed: fakeAllowed() });
    const id = work(old.hands);
    expect(await old.hands.act(id, { op: "look", app: "Mail" })).toMatchObject({ code: "denied" });
    expect(old.askPerson).toHaveBeenCalledWith({ agentName: "Scout", appName: "Mail" });
  });

  it("until Stop: asked once for that app", async () => {
    const f = ask(["stop"]);
    for (let i = 0; i < 3; i++) expect((await f.hands.act(f.id, { op: "look", app: "Mail" })).ok).toBe(true);
    expect(f.askPerson).toHaveBeenCalledTimes(1);
    expect(f.allowed.add).not.toHaveBeenCalled();
  });

  it("once: that step and the look that shows how it went, then it's asked again", async () => {
    const f = ask(["once", "once", "once"]);
    expect((await f.hands.act(f.id, { op: "scroll", app: "Mail", direction: "down" })).ok).toBe(true);
    expect((await f.hands.act(f.id, { op: "look", app: "Mail" })).ok).toBe(true);
    expect(f.askPerson).toHaveBeenCalledTimes(1);
    expect((await f.hands.act(f.id, { op: "look", app: "Mail" })).ok).toBe(true);
    expect(f.askPerson).toHaveBeenCalledTimes(2);
    // a look answered once covers only itself, and nothing else follows it for free
    expect((await f.hands.act(f.id, { op: "scroll", app: "Mail", direction: "down" })).ok).toBe(true);
    expect(f.askPerson).toHaveBeenCalledTimes(3);
  });

  it("once isn't passed on to another step, another app, or a look that isn't the next thing", async () => {
    const f = ask(["once", "stop", "once", "stop"]);
    await f.hands.act(f.id, { op: "scroll", app: "Mail", direction: "down" });
    // the next thing is in another app: the grant goes with it
    await f.hands.act(f.id, { op: "look", app: "Numbers" });
    await f.hands.act(f.id, { op: "look", app: "Mail" });
    expect(f.askPerson).toHaveBeenCalledTimes(3);
    await f.hands.act(f.id, { op: "key", app: "Mail", keys: "Tab" });
    expect(f.askPerson).toHaveBeenCalledTimes(4);
  });

  it("always: kept for this agent in this app, checked against the running app every time", async () => {
    const f = ask(["always"]);
    expect((await f.hands.act(f.id, { op: "look", app: "Mail" })).ok).toBe(true);
    expect(f.allowed.add).toHaveBeenCalledWith("agent_1", "Scout", { app: "com.apple.mail", pid: 12, name: "Mail" });
    expect((await f.hands.act(f.id, { op: "look", app: "Mail" })).ok).toBe(true);
    expect((await f.hands.act(asAgent(f.hands), { op: "look", app: "Mail" })).ok).toBe(true);
    expect(f.askPerson).toHaveBeenCalledTimes(1);
    expect(f.allowed.has.mock.calls.length).toBeGreaterThanOrEqual(3);
    // taken back in Settings: at once, also in the work that's on
    f.allowed.always.clear();
    await f.hands.act(f.hands.current()!, { op: "look", app: "Mail" });
    expect(f.askPerson).toHaveBeenCalledTimes(2);
  });

  it("always that can't be kept (an app nobody signed) lasts until Stop", async () => {
    const allowed = fakeAllowed(false);
    const f = setup(() => "always", { allowed });
    const id = asAgent(f.hands);
    await f.hands.act(id, { op: "look", app: "Mail" });
    await f.hands.act(id, { op: "look", app: "Mail" });
    expect(f.askPerson).toHaveBeenCalledTimes(1);
    await f.hands.act(asAgent(f.hands), { op: "look", app: "Mail" });
    expect(f.askPerson).toHaveBeenCalledTimes(2);
  });

  it("never stands in for a step that needs its own yes, and only a plain yes answers one", async () => {
    let said: any = "always";
    const allowed = fakeAllowed();
    const f = setup((q) => (q.ask ? said : "always"), { allowed });
    const id = asAgent(f.hands);
    await f.hands.act(id, { op: "look", app: "Mail" });
    f.helpers[0].about = { dialog: false, role: "button", name: "Place order" };
    for (const answer of ["always", "stop", "once"]) {
      said = answer;
      expect(await f.hands.act(id, { op: "press", app: "Mail", look: 1, n: 1 })).toMatchObject({ code: "denied" });
      f.later(61_000);
    }
    said = true;
    expect((await f.hands.act(id, { op: "press", app: "Mail", look: 1, n: 1 })).ok).toBe(true);
    expect(f.askPerson.mock.calls.filter((c) => c[0].ask).every((c) => !("lasts" in c[0]))).toBe(true);
  });

  it("is never enough for something they keep private", async () => {
    const allowed = fakeAllowed();
    allowed.always.add("agent_1:com.apple.mail");
    const f = setup(() => true, { allowed, isPrivate: async (b: string) => b === "com.apple.mail" });
    expect(await f.hands.act(asAgent(f.hands), { op: "look", app: "Mail" })).toMatchObject({ code: "private" });
    expect(allowed.has).not.toHaveBeenCalled();
    expect(f.askPerson).not.toHaveBeenCalled();
  });
});

describe("the person stepping in", () => {
  it("holds a step that changes something, and a step that waited says so", async () => {
    let went = "waited";
    const yieldTo = vi.fn(async () => went);
    const f = setup(() => true, { yieldTo });
    const id = work(f.hands);
    await f.hands.act(id, { op: "look", app: "Mail" });
    expect(yieldTo).not.toHaveBeenCalled();
    expect(await f.hands.act(id, { op: "scroll", app: "Mail", direction: "down" })).toMatchObject({ ok: true, code: "waited" });
    // the window it saw last time, and the app's process
    expect(yieldTo).toHaveBeenCalledWith({ app: "com.apple.mail", pid: 12, windowId: 77 });
    went = "free";
    expect((await f.hands.act(id, { op: "scroll", app: "Mail", direction: "down" })).code).toBeUndefined();
    went = "busy";
    const busy = await f.hands.act(id, { op: "key", app: "Mail", keys: "Tab" });
    expect(busy).toMatchObject({ ok: false, code: "busy" });
    expect(did(f.helpers).filter((r) => r.op === "key")).toEqual([]);
  });

  it("comes before the fresh look at the thing, so what's pressed is checked after the wait", async () => {
    const waiting = later<string>();
    const f = setup(() => true, { yieldTo: () => waiting.promise });
    const id = work(f.hands);
    await f.hands.act(id, { op: "look", app: "Mail" });
    const step = f.hands.act(id, { op: "press", app: "Mail", look: 1, n: 1 });
    await settle();
    expect(f.helpers[0].heard.some((r) => r.op === "about")).toBe(false);
    f.helpers[0].about = { dialog: false, role: "button", name: "Add column" };
    waiting.answer("waited");
    expect(await step).toMatchObject({ ok: true, code: "waited" });
    expect(f.helpers[0].heard.find((r) => r.op === "press")).toMatchObject({ expect: "Add column" });
  });
});

describe("the pointer goes there first", () => {
  const AT = { x: 40, y: 50, width: 60, height: 20 };
  const press = async (aim: any) => {
    const f = setup(() => true, { aim });
    const id = work(f.hands);
    await f.hands.act(id, { op: "look", app: "Mail" });
    f.helpers[0].about = { dialog: false, role: "button", name: "Add row", token: 3, at: AT };
    return { ...f, id };
  };

  it("glides to what's about to be pressed, then checks it's still the same thing", async () => {
    const aim = vi.fn(async () => {});
    const f = await press(aim);
    const before = f.helpers[0].heard.length;
    expect((await f.hands.act(f.id, { op: "press", app: "Mail", look: 1, n: 1 })).ok).toBe(true);
    expect(aim).toHaveBeenCalledWith({ app: "Mail", bundle: "com.apple.mail", windowId: 77, frame: { x: 1, y: 2, width: 3, height: 4 }, at: AT });
    expect(f.helpers[0].heard.slice(before).map((r) => r.op)).toEqual(["apps", "about", "about", "press"]);
  });

  it("doesn't press a thing that changed while it was on its way", async () => {
    const f = await press(vi.fn(async () => { f.helpers[0].about = { ...f.helpers[0].about, name: "Delete row" }; }));
    expect(await f.hands.act(f.id, { op: "press", app: "Mail", look: 1, n: 1 })).toMatchObject({ code: "stale" });
    expect(did(f.helpers).some((r) => r.op === "press")).toBe(false);
  });

  it("doesn't glide where the thing's place isn't known, or for typing", async () => {
    const aim = vi.fn(async () => {});
    const f = await press(aim);
    f.helpers[0].about = { dialog: false, role: "button", name: "Add row" };
    expect((await f.hands.act(f.id, { op: "press", app: "Mail", look: 1, n: 1 })).ok).toBe(true);
    f.helpers[0].about = { dialog: false, editable: true, role: "text area", at: AT };
    expect((await f.hands.act(f.id, { op: "type", app: "Mail", look: 1, n: 1, text: "hi" })).ok).toBe(true);
    expect(aim).not.toHaveBeenCalled();
  });
});

describe("paused", () => {
  it("cuts off what's under way and any question, refuses the rest, and keeps the apps allowed", async () => {
    const f = setup();
    const id = work(f.hands);
    await f.hands.act(id, { op: "look", app: "Mail" });
    f.helpers[0].silent = true;
    const stuck = f.hands.act(id, { op: "press", app: "Mail", look: 1, n: 1 });
    const queued = f.hands.act(id, { op: "look", app: "Mail" });
    await settle();
    f.hands.hold(true);
    expect(await stuck).toMatchObject({ ok: false, code: "paused" });
    expect(await queued).toMatchObject({ ok: false, code: "paused" });
    expect(f.helpers[0].kill).toHaveBeenCalled();
    expect(await f.hands.act(id, { op: "look", app: "Mail" })).toMatchObject({ code: "paused" });
    f.hands.hold(false);
    expect((await f.hands.act(id, { op: "look", app: "Mail" })).ok).toBe(true);
    expect(f.askPerson).toHaveBeenCalledTimes(1);
  });

  it("a yes given after a pause counts for nothing, even carrying on again before it came", async () => {
    const question = later<boolean>();
    const f = setup(() => question.promise);
    const id = work(f.hands);
    const step = f.hands.act(id, { op: "look", app: "Mail" });
    await settle();
    f.hands.hold(true);
    f.hands.hold(false);
    question.answer(true);
    expect(await step).toMatchObject({ code: "paused" });
    expect(did(f.helpers)).toEqual([]);
    expect(f.hands.apps()).toEqual([]);
  });
});

describe("stop and pause during any wait", () => {
  const waits: [string, (gate: Promise<any>) => object, object, string][] = [
    ["the private check", (gate) => ({ isPrivate: () => gate }), { op: "scroll", app: "Mail", direction: "down" }, "false"],
    ["whether it's always allowed", (gate) => ({ allowed: { has: () => gate, add: async () => true } }), { op: "scroll", app: "Mail", direction: "down" }, "true"],
    ["keeping an always", (gate) => ({ allowed: { has: async () => false, add: () => gate } }), { op: "scroll", app: "Mail", direction: "down" }, "true"],
    ["the person using the window", (gate) => ({ yieldTo: () => gate }), { op: "scroll", app: "Mail", direction: "down" }, "waited"],
    ["the pointer on its way", (gate) => ({ aim: () => gate }), { op: "press", app: "Mail", look: 1, n: 1 }, "done"],
  ];
  for (const [what, parts, request, value] of waits)
    for (const how of ["stop", "pause"] as const)
      it(`${how} while waiting for ${what}: nothing is done`, async () => {
        const gate = later<any>();
        const more = parts(gate.promise);
        const f = setup(() => ("allowed" in more ? "always" : true), more);
        const id = asAgent(f.hands);
        // the pointer only has somewhere to go once a look has seen the window and the thing says where it is
        if ("aim" in more) {
          await f.hands.act(id, { op: "look", app: "Mail" });
          f.helpers[0].about = { dialog: false, role: "button", name: "Add row", at: { x: 1, y: 2, width: 3, height: 4 } };
        }
        const step = f.hands.act(id, request);
        await settle();
        if (how === "stop") f.hands.stop(id);
        else f.hands.hold(true);
        gate.answer(value === "true" ? true : value === "false" ? false : value);
        expect(await step).toMatchObject({ ok: false, code: how === "stop" ? "over" : "paused" });
        expect(did(f.helpers).filter((r) => r.op !== "look")).toEqual([]);
      });

  it("stop while the picture is being taken: none of the look goes back", async () => {
    const gate = later<any>();
    const f = setup(() => true, { picture: () => gate.promise });
    const id = work(f.hands);
    const step = f.hands.act(id, { op: "look", app: "Mail", picture: true });
    await settle();
    f.hands.stop(id);
    gate.answer({ ok: true, image: "aGk=" });
    expect(await step).toEqual({ ok: false, code: "over", error: expect.any(String) });
  });
});

describe("what a look numbered, for marks", () => {
  const elements = [{ n: 1, role: "button", name: "Add", depth: 0 }, { n: 2, role: "button", name: "Add", depth: 0 }, { n: 3, role: "button", name: "Remove", depth: 0 }];
  const looks = () => {
    let count = 0;
    const f = setup();
    const id = work(f.hands);
    const reply = (r: any) => (r.op === "look" ? { ok: true, look: ++count, window: { title: "T", id: 90 + count, frame: { x: 0, y: 0, width: 500, height: 400 } }, elements } : undefined);
    const look = async () => {
      const step = f.hands.act(id, { op: "look", app: "Mail" });
      f.helpers[f.helpers.length - 1] && (f.helpers[f.helpers.length - 1].reply = reply);
      return step;
    };
    return { ...f, id, look, reply };
  };

  it("says which window, role and name, and which of the same it is", async () => {
    const f = looks();
    await f.hands.act(f.id, { op: "scroll", app: "Mail", direction: "up" });
    f.helpers[0].reply = f.reply;
    await f.hands.act(f.id, { op: "look", app: "Mail" });
    expect(f.hands.thing(1, 2)).toEqual({ pid: 12, windowId: 91, role: "button", name: "Add", nth: 1 });
    expect(f.hands.thing(1, 1)).toMatchObject({ nth: 0 });
    expect(f.hands.thing(1, 3)).toMatchObject({ name: "Remove", nth: 0 });
    expect(f.hands.thing(1, 4)).toBeNull();
    expect(f.hands.thing(2, 1)).toBeNull();
  });

  it("remembers the last few looks, and forgets them when asked, paused or stopped", async () => {
    const f = looks();
    await f.hands.act(f.id, { op: "scroll", app: "Mail", direction: "up" });
    f.helpers[0].reply = f.reply;
    for (let i = 0; i < 7; i++) await f.hands.act(f.id, { op: "look", app: "Mail" });
    expect(f.hands.thing(1, 1)).toBeNull();
    expect(f.hands.thing(2, 1)).toBeNull();
    expect(f.hands.thing(3, 1)).not.toBeNull();
    f.hands.forget();
    expect(f.hands.thing(7, 1)).toBeNull();
    await f.hands.act(f.id, { op: "look", app: "Mail" });
    expect(f.hands.thing(8, 1)).not.toBeNull();
    f.hands.hold(true);
    expect(f.hands.thing(8, 1)).toBeNull();
    f.hands.stop(f.id);
    expect(f.hands.thing(8, 1)).toBeNull();
  });
});
