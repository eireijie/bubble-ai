// The session with the parts it's really wired to (what an agent sees and marks, its timeline, hands.cjs), on a
// made-up Mac: bubble-eyes and the bubble-hands helper are stand-ins that answer like the real ones.
import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BRACKETS, OUTLINE, app, settle, type App } from "./work-app.ts";

afterEach(() => vi.useRealTimers());

const FRAME = { x: 100, y: 100, width: 600, height: 400 };
const ADD = { x: 120, y: 110, width: 80, height: 24 };
const things = [{ role: "text", name: "Sales", frame: { x: 110, y: 104, width: 80, height: 20 } }, { role: "button", name: "Add Row", frame: ADD }];

/** bubble-hands, for one open app. `about`: what's there, when it isn't the Add Row button. */
function helper() {
  const heard: any[] = [];
  const now: { heard: any[]; spawn: () => any; about?: object } = { heard, spawn: () => spawn() };
  const spawn = () => {
    const c: any = new EventEmitter();
    c.stdout = Object.assign(new EventEmitter(), { setEncoding: () => {} });
    c.stderr = new EventEmitter();
    c.kill = () => {};
    c.stdin = Object.assign(new EventEmitter(), {
      end: () => {},
      write: (line: string) => {
        const r = JSON.parse(line);
        heard.push(r);
        const window = { title: "Sales", id: 42, frame: FRAME };
        const answer =
          r.op === "apps" ? { ok: true, apps: [{ app: "com.apple.iWork.Numbers", pid: 100, name: "Numbers", blocked: false }] }
          : r.op === "status" ? { ok: true, accessibility: true, screen: true }
          : r.op === "about" ? { ok: true, role: "button", name: "Add Row", token: 1, at: ADD, ...now.about }
          : r.op === "look" ? { ok: true, look: 1, app: "Numbers", window, elements: [{ n: 1, role: "button", name: "Add Row", depth: 0, press: true }] }
          : { ok: true, window, at: ADD };
        queueMicrotask(() => c.stdout.emit("data", `${JSON.stringify({ ...answer, id: r.id })}\n`));
      },
    });
    return c;
  };
  return now;
}

async function wired() {
  const hands = helper();
  const f = app({ spawn: hands.spawn, eyes: { region: vi.fn(async () => ({ ok: true, readBy: "app", text: "Sales", elements: things, windows: [] })) } });
  const id = await f.share("window:42");
  return { f, id, hands };
}
const mode = async (f: App, m: string) => {
  f.command({ type: "mode", mode: m });
  await settle();
};
/** The marks' own window, once its page says it's ready for what to draw. */
function marksPage(f: App) {
  const w = f.windows.findLast((x) => !x.dead && x.webContents.mainFrame.url.endsWith("work-marks.html"))!;
  f.send("work-marks:ready", w);
  return w;
}

describe("sharing, with everything wired", () => {
  it("sees the shared window, marks a thing of it, works in the app, and ends it all", async () => {
    const { f, id, hands } = await wired();
    const see = await f.act(id, { op: "see" });
    expect(see).toMatchObject({ ok: true, app: "Numbers", window: { title: "Sales" } });
    const button = see.elements.find((e: any) => e.name === "Add Row");
    expect(button).toBeDefined();
    const sign = f.windowAt(BRACKETS)!;
    expect(sign).toBeDefined();
    // watching can't point
    expect(await f.act(id, { op: "mark", marks: [{ kind: "box", at: { see: see.see, n: button.n } }] })).toMatchObject({ code: "mode" });
    await mode(f, "guide");
    expect(await f.act(id, { op: "mark", marks: [{ kind: "box", at: { see: see.see, n: button.n }, label: "Click Add" }] })).toEqual({ ok: true });
    const drawn = marksPage(f);
    expect(drawn.webContents.send).toHaveBeenCalledWith("work-marks:draw", expect.objectContaining({ marks: [expect.objectContaining({ kind: "box", label: "Click Add" })] }));

    await mode(f, "together");
    const look = f.act(id, { op: "look", app: "Numbers" });
    await vi.waitFor(() => expect(f.ask()).toBeDefined());
    const question = new URL(f.ask()!.webContents.mainFrame.url);
    expect([question.searchParams.get("agent"), question.searchParams.get("app")]).toEqual(["Scout", "Numbers"]);
    f.ask()!.emit("ready-to-show");
    f.send("work-ask:answer", f.ask()!, "stop");
    expect(await look).toMatchObject({ ok: true, look: 1 });
    // a mark on something from that look, found again by hands' numbering
    expect(await f.act(id, { op: "mark", marks: [{ kind: "circle", at: { look: 1, n: 1 } }] })).toEqual({ ok: true });
    expect(await f.act(id, { op: "press", app: "Numbers", look: 1, n: 1 })).toMatchObject({ ok: true });
    expect(hands.heard.map((r) => r.op)).toContain("press");
    expect(hands.heard.filter((r) => r.op === "look").every((r) => r.picture === false)).toBe(true);
    const frame = f.windowAt(OUTLINE)!;
    expect(frame).toBeDefined();
    expect(f.shown()).toMatchObject({ mode: "together", using: "Numbers", sees: "Numbers", face: "working" });

    f.command({ type: "stop" });
    await settle();
    expect(await f.act(id, { op: "see" })).toMatchObject({ code: "over" });
    expect([sign.dead, frame.dead, drawn.dead]).toEqual([true, true, true]);
    // nothing failed on the way, quietly or not
    expect(f.logged).toEqual([]);
  });

  it("forgets what it saw when asked, so an old number no longer marks", async () => {
    const { f, id } = await wired();
    await mode(f, "guide");
    const see = await f.act(id, { op: "see" });
    await f.act(id, { op: "see", forget: true });
    expect(await f.act(id, { op: "mark", marks: [{ kind: "box", at: { see: see.see, n: 1 } }] })).toMatchObject({ ok: false, code: "stale" });
  });

  it("drops what it saw when something else is shared, or it's paused", async () => {
    const { f, id } = await wired();
    await mode(f, "guide");
    const see = await f.act(id, { op: "see" });
    f.command({ type: "place", key: "mac" });
    await settle();
    expect(await f.act(id, { op: "mark", marks: [{ kind: "box", at: { see: see.see, n: 1 } }] })).toMatchObject({ code: "stale" });
    const again = await f.act(id, { op: "see" });
    expect(again.ok).toBe(true);
    f.command({ type: "pause" });
    f.command({ type: "resume" });
    await settle();
    expect(await f.act(id, { op: "mark", marks: [{ kind: "box", at: { see: again.see, n: 1 } }] })).toMatchObject({ code: "stale" });
  });

  it("gives the words that go with a message only while something is shared", async () => {
    const { f } = await wired();
    expect(await f.invoke("live:glance", f.main, "ch_dm")).toMatchObject({ text: expect.stringMatching(/^Sharing: Numbers/) });
    await mode(f, "own");
    expect(await f.invoke("live:glance", f.main, "ch_dm")).toBeNull();
  });

  describe("a step the agent was stopped in", () => {
    /** Together, with Numbers allowed until Stop. */
    async function together() {
      const w = await wired();
      await mode(w.f, "together");
      const look = w.f.act(w.id, { op: "look", app: "Numbers" });
      await vi.waitFor(() => expect(w.f.ask()).toBeDefined());
      w.f.ask()!.emit("ready-to-show");
      w.f.send("work-ask:answer", w.f.ask()!, "stop");
      await look;
      const step = (request: object, requestId: string) => w.f.invoke("work:act", w.f.main, w.id, request, requestId) as Promise<any>;
      const callOff = (requestId: string, id = w.id) => w.f.send("work:withdraw", w.f.main, id, requestId);
      return { ...w, step, callOff, done: (op: string) => w.hands.heard.filter((r) => r.op === op) };
    }
    const typing = { ok: true, idle: 0, front: { app: "com.apple.iWork.Numbers", pid: 100, window: 42 } };

    it("isn't done once their hands are off that window, and the next one is", async () => {
      const w = await together();
      w.f.eyes.person.mockResolvedValue(typing);
      const waiting = w.step({ op: "fill", app: "Numbers", look: 1, n: 1, text: "late" }, "r1");
      const behind = w.step({ op: "fill", app: "Numbers", look: 1, n: 1, text: "later" }, "r2");
      await vi.waitFor(() => expect(w.f.eyes.person).toHaveBeenCalled());
      w.callOff("r2");
      w.callOff("r1");
      expect(await waiting).toMatchObject({ ok: false, code: "withdrawn" });
      expect(await behind).toMatchObject({ ok: false, code: "withdrawn" });
      w.f.eyes.person.mockResolvedValue({ ok: true, idle: 9 });
      await settle();
      expect(w.done("fill")).toEqual([]);
      // the sharing goes on, with the app still allowed
      expect((await w.f.invoke("live:state", w.f.main)).mode).toBe("together");
      expect(await w.step({ op: "fill", app: "Numbers", look: 1, n: 1, text: "now" }, "r3")).toMatchObject({ ok: true });
      expect(w.done("fill").map((r) => r.text)).toEqual(["now"]);
      expect(w.f.ask()).toBeUndefined();
    });

    it("takes its question with it, and a yes to it does nothing", async () => {
      const w = await together();
      w.hands.about = { role: "button", name: "Delete order", token: 3 };
      const waiting = w.step({ op: "press", app: "Numbers", look: 1, n: 1 }, "r1");
      await vi.waitFor(() => expect(w.f.ask()).toBeDefined());
      const question = w.f.ask()!;
      question.emit("ready-to-show");
      w.callOff("r1");
      expect(question.dead).toBe(true);
      w.f.send("work-ask:answer", question, true);
      expect(await waiting).toMatchObject({ code: "withdrawn" });
      expect(w.done("press")).toEqual([]);
    });

    it("leaves one of the app's own questions up", async () => {
      const w = await together();
      w.f.eyes.person.mockResolvedValue(typing);
      const waiting = w.step({ op: "fill", app: "Numbers", look: 1, n: 1, text: "late" }, "r1");
      await vi.waitFor(() => expect(w.f.eyes.person).toHaveBeenCalled());
      const own = w.f.work.question("Let agents see Slack again?", "Let them");
      const question = w.f.ask()!;
      question.emit("ready-to-show");
      w.callOff("r1");
      expect(await waiting).toMatchObject({ code: "withdrawn" });
      expect(question.dead).toBe(false);
      w.f.send("work-ask:answer", question, true);
      expect(await own).toBe(true);
    });

    it("leaves other steps alone: another sharing's, one that's over, and one from another page", async () => {
      const w = await together();
      w.f.eyes.person.mockResolvedValue(typing);
      const waiting = w.step({ op: "fill", app: "Numbers", look: 1, n: 1, text: "kept" }, "r1");
      await vi.waitFor(() => expect(w.f.eyes.person).toHaveBeenCalled());
      w.callOff("r1", w.id + 1);
      w.callOff("r9");
      w.f.send("work:withdraw", w.f.bar()!, w.id, "r1");
      w.f.eyes.person.mockResolvedValue({ ok: true, idle: 9 });
      expect(await waiting).toMatchObject({ ok: true, code: "waited" });
    });

    it("ends a mark that waits, and takes it down", async () => {
      const w = await wired();
      await mode(w.f, "guide");
      const seen = (await w.f.act(w.id, { op: "see" })) as any;
      const n = seen.elements.find((e: any) => e.name === "Add Row").n;
      const waiting = w.f.invoke("work:act", w.f.main, w.id, { op: "mark", marks: [{ kind: "box", at: { see: seen.see, n } }], wait: true }, "r1");
      await vi.waitFor(() => expect(w.f.shown().next).toBe(true));
      w.f.send("work:withdraw", w.f.main, w.id, "r1");
      expect(await waiting).toMatchObject({ code: "withdrawn" });
      expect(w.f.shown().next).toBe(false);
    });

    it("heard twice, as after a new connection, takes no newer mark with it", async () => {
      const w = await wired();
      await mode(w.f, "guide");
      const seen = (await w.f.act(w.id, { op: "see" })) as any;
      const n = seen.elements.find((e: any) => e.name === "Add Row").n;
      const request = { op: "mark", marks: [{ kind: "box", at: { see: seen.see, n } }] };
      const mark = (requestId: string) => w.f.invoke("work:act", w.f.main, w.id, request, requestId) as Promise<any>;
      const callOff = () => w.f.send("work:withdraw", w.f.main, w.id, "r1");
      // the window is slow to read, so both marks are still being placed
      let read!: () => void;
      const slow = new Promise<void>((r) => (read = r));
      const real = w.f.eyes.region.getMockImplementation()!;
      w.f.eyes.region.mockImplementation(async (...a: any[]) => (await slow, (real as any)(...a)));
      const old = mark("r1");
      await settle();
      callOff();
      const newer = mark("r2");
      await settle();
      callOff();
      read();
      expect(await old).toMatchObject({ code: "withdrawn" });
      expect(await newer).toMatchObject({ ok: true });
    });
  });
});
