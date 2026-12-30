// While this screen is shared: what each way of working lets through, every way up and down, what happens to
// answers that come after it changed, what's shown, and that everything ends.
import { afterEach, describe, expect, it, vi } from "vitest";
import { BRACKETS, DISPLAY, OUTLINE, app, settle, type App } from "./work-app.ts";

afterEach(() => vi.useRealTimers());

const NUMBERS = { kind: "window", id: 42, app: "Numbers", name: "Sales" };
const OPS = ["see", "mark", "clear", "look", "press", "fill", "type", "key", "menu", "scroll"];
const request = (op: string) => ({
  see: { op }, mark: { op, marks: [{ kind: "box", at: { see: 1001, n: 1 } }] }, clear: { op }, look: { op, app: "Numbers" },
  press: { op, app: "Numbers", look: 1, n: 1 }, fill: { op, app: "Numbers", look: 1, n: 1, text: "hi" }, type: { op, app: "Numbers", text: "hi" },
  key: { op, app: "Numbers", keys: "Tab" }, menu: { op, app: "Numbers", path: ["File", "Save"] }, scroll: { op, app: "Numbers", direction: "down" },
}[op]!);
const done = (f: App) => f.see.see.mock.calls.length + f.marks.mark.mock.calls.length + f.marks.clear.mock.calls.length + f.hands.act.mock.calls.length;
const mode = (f: App, m: string) => f.command({ type: "mode", mode: m });
const state = (f: App) => f.invoke("live:state", f.main) as Promise<any>;
/** A promise answered when the test says. */
function later<T = any>() {
  let answer!: (v: T) => void;
  return { promise: new Promise<T>((r) => (answer = r)), answer };
}

/** Sharing Numbers, moved to `to` by the bar. */
async function sharing(to = "watch", o: Parameters<typeof app>[0] = {}) {
  const f = app(o);
  const id = await f.share("window:42");
  if (to !== "watch") {
    mode(f, to);
    await settle();
  }
  expect((await state(f)).mode).toBe(to);
  return { f, id };
}

describe("every step is judged here, by the way they're on", () => {
  const ALLOWED: Record<string, string[]> = { watch: ["see"], guide: ["see", "mark", "clear"], together: OPS, own: [] };
  for (const [way, allowed] of Object.entries(ALLOWED))
    it(`${way}: ${allowed.length ? allowed.join(", ") : "nothing"}`, async () => {
      const { f, id } = await sharing(way);
      for (const op of OPS) {
        const before = done(f);
        const answer = await f.act(id, request(op));
        if (allowed.includes(op)) {
          expect([op, answer.ok]).toEqual([op, true]);
          expect(done(f)).toBeGreaterThan(before);
        } else {
          expect([op, answer.ok, answer.code]).toEqual([op, false, "mode"]);
          expect(done(f)).toBe(before);
        }
      }
    });

  it("paused: nothing at all, whatever the way", async () => {
    for (const way of ["watch", "guide", "together"]) {
      const { f, id } = await sharing(way);
      f.command({ type: "pause" });
      for (const op of OPS) expect([op, (await f.act(id, request(op))).code]).toEqual([op, "paused"]);
      expect(done(f)).toBe(0);
    }
  });

  it("another sharing, an ended one, or nonsense: refused", async () => {
    const { f, id } = await sharing("together");
    expect(await f.act(id + 1, request("see"))).toMatchObject({ code: "over" });
    for (const bad of [null, {}, { op: 7 }, "see"]) expect((await f.act(id, bad as any)).ok).toBe(false);
    expect(done(f)).toBe(0);
    f.work.stop();
    for (const op of OPS) expect((await f.act(id, request(op))).code).toBe("over");
    expect(await f.invoke("work:act", f.chat(), id, request("see"))).toBeNull();
    expect(done(f)).toBe(0);
  });

  it("asks the see module for only what a see takes, and hands the hands only the request", async () => {
    const { f, id } = await sharing("together");
    await f.act(id, { op: "see", picture: true, part: { x: 0, y: 0, width: 1, height: 1 }, extra: "x" });
    expect(f.see.see).toHaveBeenLastCalledWith({ picture: true, part: { x: 0, y: 0, width: 1, height: 1 }, forget: false });
    await f.act(id, { op: "see", forget: true });
    expect(f.hands.forget).toHaveBeenCalled();
    expect(f.hands.start).toHaveBeenCalledWith({ agentName: "Scout", agentId: "agent_scout" });
    await f.act(id, request("press"));
    expect(f.hands.act).toHaveBeenLastCalledWith(1, request("press"), expect.anything());
    await f.act(id, request("mark"));
    expect(f.marks.mark).toHaveBeenLastCalledWith(request("mark"), { name: "Scout", color: undefined, color2: undefined });
  });
});

describe("only the bar raises it", () => {
  it("nothing any page sends does", async () => {
    const { f, id } = await sharing("watch");
    const chat = f.chat();
    const attempts = () => {
      for (const w of [f.main, chat]) {
        f.send("work-bar:command", w, { type: "mode", mode: "together" });
        f.send("live:speaking", w, "together");
        f.send("live:attach", w, id, "together");
        f.send("work:state", w, { mode: "together", bar: { mode: "together" } });
        f.send("live:pause", w, "together");
      }
      void f.act(id, { op: "see", mode: "together" });
    };
    attempts();
    await settle();
    expect((await state(f)).mode).toBe("watch");
    expect(await f.act(id, request("press"))).toMatchObject({ code: "paused" });
    f.command({ type: "resume" });
    expect(await f.act(id, request("press"))).toMatchObject({ code: "mode" });
    expect(f.hands.act).not.toHaveBeenCalled();
  });

  it("and only with a way the bar offers", async () => {
    const { f } = await sharing("watch");
    for (const bad of ["admin", "TOGETHER", "", 2, null]) f.command({ type: "mode", mode: bad });
    f.command({ type: "mode" });
    await settle();
    expect((await state(f)).mode).toBe("watch");
  });

  it("together needs Accessibility; without it the bar says so and nothing changes", async () => {
    // sharing needs it to begin: here it was turned off since
    const permissions = { accessibility: true, screen: true };
    const { f, id } = await sharing("watch", { permissions });
    permissions.accessibility = false;
    mode(f, "together");
    await settle();
    expect((await state(f)).mode).toBe("watch");
    expect(f.shown()).toMatchObject({ mode: "watch", note: expect.stringMatching(/Accessibility/) });
    // macOS's own question, which also puts Bubble AI in that list
    expect(f.hands.requestAccess).toHaveBeenCalledOnce();
    expect(await f.act(id, request("press"))).toMatchObject({ code: "mode" });
    // guide needs no permission
    mode(f, "guide");
    expect((await state(f)).mode).toBe("guide");
    expect(f.shown().note).toBe("");
    const none = await sharing("watch", { helper: null });
    mode(none.f, "together");
    await settle();
    expect(none.f.shown().note).toBe("This Mac can't work in apps");
  });

  it("says that line once, for a little while", async () => {
    const permissions = { accessibility: true, screen: true };
    const { f } = await sharing("watch", { permissions });
    permissions.accessibility = false;
    vi.useFakeTimers();
    mode(f, "together");
    await vi.advanceTimersByTimeAsync(0);
    expect(f.shown().note).toMatch(/Accessibility/);
    await vi.advanceTimersByTimeAsync(6000);
    expect(f.shown().note).toBe("");
  });

  it("a later choice wins over one still being checked", async () => {
    const { f } = await sharing("guide");
    const access = later<any>();
    f.hands.status.mockReturnValueOnce(access.promise);
    mode(f, "together");
    mode(f, "watch");
    access.answer({ accessibility: true });
    await settle();
    expect((await state(f)).mode).toBe("watch");
  });
});

describe("on its own computer", () => {
  it("sees and touches nothing here, forgets the apps allowed, and the page hears", async () => {
    const { f, id } = await sharing("together");
    await f.act(id, request("look"));
    mode(f, "own");
    expect(await state(f)).toMatchObject({ mode: "own", surface: { kind: "none" } });
    expect(f.see.share).toHaveBeenLastCalledWith(null, expect.anything());
    expect(f.eyes.unwatch).toHaveBeenCalled();
    expect(f.hands.stop).toHaveBeenCalled();
    expect(f.marks.end).toHaveBeenCalledWith(expect.objectContaining({ code: "mode" }));
    expect(f.companion.setSignal).toHaveBeenLastCalledWith({ watching: false, acting: false, sessionPaused: false });
    expect(f.work.seeing()).toBe(false);
    expect(f.main.webContents.send).toHaveBeenCalledWith("work:command", { type: "own" });
    expect(f.shown()).toMatchObject({ mode: "own", sees: null, face: "away" });
    for (const op of OPS) expect((await f.act(id, request(op))).code).toBe("mode");
    // the bar stays, and choosing a way shares the last thing again
    expect(f.bar()).toBeDefined();
    mode(f, "watch");
    await settle();
    expect(await state(f)).toMatchObject({ mode: "watch", surface: NUMBERS });
    expect(f.hands.start).toHaveBeenCalledTimes(1);
    f.command({ type: "stop" });
    // what it worked in before going off is still told
    expect(f.heard("work:over")).toEqual([{ id, apps: ["Numbers"] }]);
  });

  it("back again after the window closed: nothing else is shown in its place", async () => {
    const { f } = await sharing("watch");
    mode(f, "own");
    f.desk.windows = f.desk.windows.filter((w) => w.id !== 42);
    mode(f, "guide");
    await settle();
    expect(await state(f)).toMatchObject({ mode: "guide", surface: { kind: "none" } });
    expect(f.shown().note).toBe("Numbers isn't open any more");
  });
});

describe("what it sees, from the bar", () => {
  it("offers this Mac, the apps they let it into, another window and its own computer", async () => {
    const { f, id } = await sharing("together");
    f.setAllowed([{ id: "com.apple.mail", name: "Mail" }]);
    await f.act(id, request("look"));
    await settle();
    expect(f.shown().places.map((p: any) => [p.kind, p.label, p.on])).toEqual([
      ["mac", "This Mac", false], ["app", "Mail", false], ["other", "Another window…", true], ["own", "Scout's computer", false],
    ]);
    expect(f.shown().places[1].icon).toBe("data:image/png;base64,aWNvbg==");
    // a key that isn't listed isn't taken
    f.command({ type: "place", key: "app:com.example.browser" });
    await settle();
    expect((await state(f)).surface).toEqual(NUMBERS);
  });

  it("shares this Mac, or an app's window, or what's picked, as their click says", async () => {
    const { f, id } = await sharing("together");
    f.setAllowed([{ id: "com.apple.mail", name: "Mail" }]);
    await f.act(id, request("look"));
    f.command({ type: "place", key: "mac" });
    await settle();
    expect((await state(f)).surface).toEqual({ kind: "display", id: "1", name: "This whole screen" });
    expect(f.shown()).toMatchObject({ sees: "This Mac", mode: "together" });
    f.command({ type: "place", key: "app:com.apple.mail" });
    await settle();
    expect((await state(f)).surface).toMatchObject({ kind: "window", id: 7, app: "Mail" });
    f.command({ type: "place", key: "other" });
    await f.choose("window:42");
    await settle();
    expect((await state(f)).surface).toEqual(NUMBERS);
    f.command({ type: "place", key: "own" });
    expect((await state(f)).mode).toBe("own");
    // the page hears it from the menu as from the four ways
    expect(f.heard("work:command")).toEqual([{ type: "own" }]);
    // from its own computer, choosing something to see starts again at watch
    f.command({ type: "place", key: "mac" });
    await settle();
    expect(await state(f)).toMatchObject({ mode: "watch", surface: { kind: "display" } });
  });

  it("a choice still being made when it ends counts for nothing", async () => {
    const { f } = await sharing("watch");
    f.command({ type: "place", key: "other" });
    await vi.waitFor(() => expect(f.picker()).toBeDefined());
    const picker = f.picker()!;
    await f.invoke("share-picker:init", picker);
    f.command({ type: "stop" });
    expect(picker.dead).toBe(true);
    f.send("share-picker:choose", picker, "window:7");
    await settle();
    expect(await state(f)).toBeNull();
    expect(f.eyes.watch).toHaveBeenCalledTimes(1);
  });

  it("keeps what was shared when the picker is left, and drops a choice made after a stop or a lower way", async () => {
    const { f } = await sharing("guide");
    f.command({ type: "place", key: "other" });
    await vi.waitFor(() => expect(f.picker()).toBeDefined());
    f.send("share-picker:cancel", f.picker()!);
    await settle();
    expect((await state(f)).surface).toEqual(NUMBERS);
    f.command({ type: "place", key: "other" });
    await vi.waitFor(() => expect(f.picker()).toBeDefined());
    const picker = f.picker()!;
    await f.invoke("share-picker:init", picker);
    mode(f, "watch");
    f.send("share-picker:choose", picker, "window:7");
    await settle();
    expect((await state(f)).surface).toEqual(NUMBERS);
  });
});

describe("the shared window", () => {
  const brackets = (f: App) => f.windowAt(BRACKETS);

  it("is framed, and the brackets follow it", async () => {
    const { f } = await sharing("watch");
    const sign = brackets(f)!;
    sign.webContents.emit("did-finish-load");
    expect(sign.moveAbove).toHaveBeenCalledWith("window:42:0");
    expect(sign.bounds).toEqual({ x: 92, y: 92, width: 616, height: 416 });
    f.emit("moved", { window: 42, frame: { x: 200, y: 150, width: 600, height: 400 } });
    expect(sign.bounds).toEqual({ x: 192, y: 142, width: 616, height: 416 });
    sign.moveAbove.mockClear();
    f.emit("front", { shared: true });
    expect(sign.moveAbove).toHaveBeenCalledWith("window:42:0");
  });

  it("a whole screen's brackets cover the screen", async () => {
    const f = app();
    await f.share("display:1");
    const sign = brackets(f)!;
    sign.webContents.emit("did-finish-load");
    expect(sign.bounds).toEqual(DISPLAY.bounds);
    expect(sign.webContents.send).toHaveBeenCalledWith("work-brackets:draw", { kind: "display", recording: false });
  });

  it("that's only out of sight stays shared, with no brackets until it's back", async () => {
    const { f } = await sharing("watch");
    const sign = brackets(f)!;
    sign.webContents.emit("did-finish-load");
    expect(sign.visible).toBe(true);
    const shown = f.desk.windows.find((w) => w.id === 42)!;
    f.desk.windows = f.desk.windows.filter((w) => w.id !== 42);
    f.emit("gone", { window: 42, why: "hidden" });
    expect(sign.visible).toBe(false);
    expect(await state(f)).toMatchObject({ surface: NUMBERS });
    f.emit("front", { shared: false });
    await settle();
    expect(sign.visible).toBe(false);
    f.desk.windows = [shown, ...f.desk.windows];
    f.emit("window", { window: { id: 42 } });
    await settle();
    expect(sign.visible).toBe(true);
    expect(f.shown().note).toBe("");
  });

  it.each([["private", "Numbers turned private, so it isn't shared any more"], ["gone", "Numbers was closed"], ["failed", "Sharing Numbers stopped"]])("that can't be watched (%s) isn't shared", async (code, note) => {
    const f = app();
    f.eyes.watch.mockResolvedValueOnce({ ok: false, code } as any);
    await f.share("window:42");
    await settle();
    expect((await state(f)).surface).toEqual({ kind: "none" });
    expect(f.shown().note).toBe(note);
  });

  it("that turns private while in front is let go of as soon as that's told", async () => {
    const { f } = await sharing("watch");
    f.desk.windows = f.desk.windows.map((w) => (w.id === 42 ? { ...w, private: true, title: "" } : w));
    f.emit("front", { shared: false });
    await settle();
    expect((await state(f)).surface).toEqual({ kind: "none" });
  });

  it.each(["closed", "quit"])("that goes (%s) leaves nothing shared, and the bar says so", async (why) => {
    const { f, id } = await sharing("watch");
    f.emit("gone", { window: 42, why });
    expect((await state(f)).surface).toEqual({ kind: "none" });
    expect(f.see.share).toHaveBeenLastCalledWith(null, expect.anything());
    expect(f.shown()).toMatchObject({ sees: null, note: "Numbers was closed" });
    expect(f.eyes.unwatch).toHaveBeenCalled();
    f.see.see.mockResolvedValueOnce({ ok: false, code: "nothing" });
    expect(await f.act(id, request("see"))).toMatchObject({ code: "nothing" });
    // another window closing is nothing to us
    const other = await sharing("watch");
    other.f.emit("gone", { window: 7, why: "closed" });
    expect((await state(other.f)).surface).toEqual(NUMBERS);
  });

  it("that turns private is let go of, before anything reads it", async () => {
    const { f, id } = await sharing("watch");
    f.desk.windows = f.desk.windows.map((w) => (w.id === 42 ? { ...w, private: true, title: "" } : w));
    await f.act(id, request("see"));
    expect((await state(f)).surface).toEqual({ kind: "none" });
    expect(f.shown().note).toBe("Numbers turned private, so it isn't shared any more");
    const listed = await sharing("watch", { private: [] });
    listed.f.rules.private.push("com.apple.iWork.Numbers");
    listed.f.changeRules();
    await settle();
    expect((await state(listed.f)).surface).toEqual({ kind: "none" });
    const events = await sharing("watch");
    events.f.desk.windows = events.f.desk.windows.map((w) => (w.id === 42 ? { ...w, private: true } : w));
    events.f.emit("changed", { window: { id: 42 } });
    await settle();
    expect((await state(events.f)).surface).toEqual({ kind: "none" });
  });

  it("the list of what was seen doesn't count as the rules changing", async () => {
    const { f } = await sharing("watch");
    f.changeRules("seen");
    await settle();
    expect(f.eyes.setRules).not.toHaveBeenCalled();
  });
});

describe("answers that come too late are dropped and refused", () => {
  const ends: [string, (f: App) => unknown, string][] = [
    ["stop", (f) => f.command({ type: "stop" }), "over"],
    ["pause", (f) => f.command({ type: "pause" }), "paused"],
    ["going down", (f) => mode(f, "watch"), "mode"],
    ["on its own", (f) => mode(f, "own"), "mode"],
    ["something else shared", (f) => f.command({ type: "place", key: "mac" }), "changed"],
    ["the window closing", (f) => f.emit("gone", { window: 42, why: "closed" }), "changed"],
    ["a lock", (f) => f.power.emit("lock-screen"), "over"],
    ["the page's pause", (f) => f.send("live:pause", f.main, "wait"), "paused"],
  ];
  for (const [what, how, code] of ends)
    for (const op of ["press", "look", "mark", "see"]) {
      // a see is still allowed at watch, so going down doesn't drop it for its way, but the lower way still counts
      const expected = what === "going down" && op === "see" ? "changed" : code;
      it(`${what} while a ${op} is under way`, async () => {
        const { f, id } = await sharing("together");
        const gate = later<any>();
        ({ press: f.hands.act, look: f.hands.act, mark: f.marks.mark, see: f.see.see }[op] as any).mockReturnValueOnce(gate.promise);
        const under = f.act(id, request(op));
        await settle();
        await how(f);
        await settle();
        gate.answer({ ok: true, see: 1001, words: "secret words" });
        const answer = await under;
        expect([answer.ok, answer.code]).toEqual([false, expected]);
        expect(JSON.stringify(answer)).not.toContain("secret words");
      });
    }

  it("stop, pause and going down end a mark that's waiting with their answer", async () => {
    for (const [how, code] of [[(f: App) => f.command({ type: "stop" }), "over"], [(f: App) => f.command({ type: "pause" }), "paused"], [(f: App) => mode(f, "watch"), "mode"]] as const) {
      const { f } = await sharing("guide");
      how(f);
      expect(f.marks.end).toHaveBeenLastCalledWith(expect.objectContaining({ ok: false, code }));
    }
  });

  it("stop, pause and going down cancel a question that's up, and what waits on them", async () => {
    for (const how of [(f: App) => f.command({ type: "stop" }), (f: App) => f.command({ type: "pause" }), (f: App) => mode(f, "watch")]) {
      const { f } = await sharing("together");
      const answer = f.given().askPerson({ agentName: "Scout", appName: "Mail" });
      f.ask()!.emit("ready-to-show");
      how(f);
      expect(await answer).toBeNull();
      expect(f.ask()).toBeUndefined();
      expect(f.marks.hide).toHaveBeenLastCalledWith(false);
    }
  });

  it("a question asked while its icon is being found, then stopped, never shows", async () => {
    const { f } = await sharing("together");
    const answer = f.given().askPerson({ agentName: "Scout", appName: "Mail", pid: 101, lasts: true });
    f.command({ type: "stop" });
    expect(await answer).toBeNull();
    await settle();
    expect(f.ask()).toBeUndefined();
  });

  it("a glance taken while it pauses, goes elsewhere or stops is nothing", async () => {
    for (const how of [(f: App) => f.command({ type: "pause" }), (f: App) => mode(f, "own"), (f: App) => f.command({ type: "stop" })]) {
      const { f } = await sharing("watch");
      const gate = later<string>();
      f.see.glance.mockReturnValueOnce(gate.promise);
      const glance = f.invoke("live:glance", f.main, "ch_dm");
      await settle();
      how(f);
      gate.answer("Sharing: secret");
      expect(await glance).toBeNull();
    }
  });
});

describe("questions", () => {
  it("take the marks down while they're up, with the app's icon", async () => {
    const { f } = await sharing("together");
    const answer = f.given().askPerson({ agentName: "Scout", appName: "Numbers", pid: 100, lasts: true });
    await vi.waitFor(() => expect(f.ask()).toBeDefined());
    expect(f.marks.hide).toHaveBeenLastCalledWith(true);
    const url = new URL(f.ask()!.webContents.mainFrame.url);
    expect(url.searchParams.get("app")).toBe("Numbers");
    expect(url.searchParams.get("icon")).toBe("data:image/png;base64,aWNvbg==");
    expect(f.shown().face).toBe("needs");
    f.ask()!.emit("ready-to-show");
    f.send("work-ask:answer", f.ask()!, "stop");
    expect(await answer).toBe("stop");
    expect(f.marks.hide).toHaveBeenLastCalledWith(false);
    expect(f.shown().face).toBe("watching");
  });
});

describe("macOS's own dialogs", () => {
  it("have no marks over them, nor when one of the agent's questions ends meanwhile", async () => {
    const a = app();
    await a.share();
    const hidden = () => a.marks.hide.mock.calls.at(-1)?.[0];
    const over = a.work.asking();
    expect(hidden()).toBe(true);
    const question = a.given().askPerson({ agentName: "Scout", appName: "Numbers" });
    await vi.waitFor(() => expect(a.ask()).toBeDefined());
    a.ask()!.emit("ready-to-show");
    a.send("work-ask:answer", a.ask()!, false);
    await question;
    expect(hidden()).toBe(true);
    const second = a.work.asking();
    over();
    over();
    expect(hidden()).toBe(true);
    second();
    expect(hidden()).toBe(false);
  });
});

describe("agents paused on this computer", () => {
  it("pauses what's shared, says why on the bar, and only the bar carries it on", async () => {
    const a = app();
    const id = await a.share();
    a.work.pause("Agents are paused on this computer");
    expect(a.shown()).toMatchObject({ paused: true, note: "Agents are paused on this computer" });
    expect(await a.act(id, { op: "see" })).toMatchObject({ ok: false, code: "paused" });
    a.command({ type: "resume" });
    expect(a.shown()).toMatchObject({ paused: false });
    // with nothing shared there's nothing to pause
    a.command({ type: "stop" });
    expect(() => a.work.pause("Agents are paused on this computer")).not.toThrow();
  });
});

describe("working in apps while it's shared", () => {
  it("draws the frame round the window it works in beside the brackets, and keeps its pointer there", async () => {
    const { f, id } = await sharing("together");
    await f.act(id, request("look"));
    vi.useFakeTimers();
    f.step({ app: "Mail", frame: { x: 800, y: 300, width: 500, height: 400 }, windowId: 7, at: { x: 900, y: 400, width: 40, height: 20 } });
    const frame = f.windowAt(OUTLINE)!;
    frame.webContents.emit("did-finish-load");
    expect(frame.moveAbove).toHaveBeenCalledWith("window:7:0");
    expect(f.windowAt(BRACKETS)).toBeDefined();
    expect(f.shown()).toMatchObject({ using: "Mail", face: "working", sees: "Numbers" });
    // the frame follows its window
    f.desk.windows = f.desk.windows.map((w) => (w.id === 7 ? { ...w, frame: { x: 820, y: 330, width: 500, height: 400 } } : w));
    await vi.advanceTimersByTimeAsync(500);
    expect(frame.bounds).toMatchObject({ x: 813, y: 312 });
    f.desk.windows = f.desk.windows.filter((w) => w.id !== 7);
    await vi.advanceTimersByTimeAsync(500);
    expect(frame.visible).toBe(false);
  });

  it("glides its pointer to what it's about to press, and takes the window's place as it is now", async () => {
    const { f, id } = await sharing("together");
    await f.act(id, request("look"));
    vi.useFakeTimers();
    let arrived = false;
    void f.given().aim({ app: "Mail", bundle: "com.apple.mail", windowId: 7, frame: { x: 0, y: 0, width: 500, height: 400 }, at: { x: 900, y: 400, width: 40, height: 20 } }).then(() => (arrived = true));
    await vi.advanceTimersByTimeAsync(0);
    const frame = f.windowAt(OUTLINE)!;
    frame.webContents.emit("did-finish-load");
    expect(frame.bounds).toMatchObject({ x: 793, y: 282 });
    expect(arrived).toBe(false);
    await vi.advanceTimersByTimeAsync(450);
    expect(arrived).toBe(true);
  });

  it("is told of the person, private apps, words only and what's always allowed", async () => {
    const { f, id } = await sharing("together", { private: ["com.apple.mobilephone"] });
    await f.act(id, request("look"));
    const given = f.given();
    expect(await given.isPrivate("com.apple.mobilephone", 5)).toBe(true);
    expect(await given.isPrivate("com.apple.mail", 101, 7)).toBe(false);
    expect(given.wordsOnly()).toBe(false);
    expect(await given.picture(42)).toMatchObject({ ok: true, image: "aW1hZ2U=" });
    expect(f.eyes.picture).toHaveBeenLastCalledWith({ window: 42, max: 1280, quality: 0.6 });
    f.rules.pictures = "words";
    expect(await given.picture(42)).toMatchObject({ code: "words-only" });
    f.eyes.person.mockResolvedValue({ ok: true, idle: 0, front: { pid: 101, window: 7 } });
    vi.useFakeTimers();
    const waiting = given.yieldTo({ app: "com.apple.mail", pid: 101, windowId: 7 });
    await vi.advanceTimersByTimeAsync(100);
    f.command({ type: "pause" });
    expect(await waiting).toBe("cancelled");
    expect(await given.allowed.add("agent_scout", "Scout", { app: "com.apple.mail", pid: 101, name: "Mail" })).toBe(true);
    expect(await given.allowed.has("agent_scout", { app: "com.apple.mail", pid: 101 })).toBe(true);
    expect(f.work.allowed.list()).toMatchObject([{ agent: "Scout", app: "Mail" }]);
    f.work.allowed.remove("agent_scout:com.apple.mail");
    expect(await given.allowed.has("agent_scout", { app: "com.apple.mail", pid: 101 })).toBe(false);
    f.signer.requirementFor.mockResolvedValueOnce(null);
    f.command({ type: "resume" });
    expect(await given.allowed.add("agent_scout", "Scout", { app: "com.example.tool", pid: 4, name: "Tool" })).toBe(false);
    expect(f.shown().note).toBe("Tool can't be remembered, so it's allowed until you press Stop");
  });

  it("the parts that see and mark are given this Mac's parts", async () => {
    const f = app();
    await f.share("window:42");
    const { see, marks } = f.made;
    expect(see.eyes.available()).toBe(true);
    expect(see.wordsOnly()).toBe(false);
    expect(see.own()).toEqual([{ x: 430, y: 40, width: 580, height: 108 }]);
    expect(marks.place).toBe(f.see.place);
    expect(marks.shared()).toEqual(NUMBERS);
    marks.thing({ look: 1, n: 2 });
    expect(f.hands.thing).toHaveBeenCalledWith(1, 2);
    marks.pick("p1");
    expect(f.point.pick).toHaveBeenCalledWith("p1");
    const before = f.bar()!.webContents.send.mock.calls.length;
    f.marks.waiting.mockReturnValue({ step: { n: 2, of: 4 }, next: true });
    marks.changed();
    expect(f.bar()!.webContents.send.mock.calls.length).toBeGreaterThan(before);
    expect(f.shown()).toMatchObject({ step: { n: 2, of: 4 }, next: true });
  });
});

describe("what's said to our pages", () => {
  const KEY = "mw_1.abcdefgh12345678";

  it("the work's key goes only to our own chat pages, once the main page attaches it", async () => {
    const { f, id } = await sharing("watch");
    const chat = f.chat(), other = f.chat();
    f.chats.pop();
    other.webContents.mainFrame.url = "http://elsewhere/?compact=1";
    f.send("live:attach", chat, id, KEY);
    f.send("live:attach", f.main, id + 1, KEY);
    for (const bad of ["nokey", "a.short", "x".repeat(200) + "." + "y".repeat(20), 7, "a b.cdefghij1"]) f.send("live:attach", f.main, id, bad);
    expect((await state(f)).work).toBeUndefined();
    f.send("live:attach", f.main, id, KEY);
    expect((await state(f)).work).toBe(KEY);
    expect(f.heard("live:state", f.main).at(-1)).toMatchObject({ id, work: KEY });
    expect(f.heard("live:state", chat).at(-1)).toMatchObject({ id, work: KEY });
    expect((await f.invoke("live:state", chat) as any).work).toBe(KEY);
    expect(await f.invoke("live:state", other)).toBeNull();
    expect(f.heard("live:state", other)).toEqual([]);
    expect(f.heard("live:state", f.bar()!)).toEqual([]);
    f.command({ type: "stop" });
    expect(f.heard("live:state", chat).at(-1)).toBeNull();
  });

  it("a glance answers only for that chat, only while something is shared", async () => {
    const { f } = await sharing("watch");
    const chat = f.chat();
    expect(await f.invoke("live:glance", chat, "ch_dm")).toEqual({ text: "Sharing: Numbers, window \"Sales\"" });
    expect(await f.invoke("live:glance", f.main, "ch_other")).toBeNull();
    const stranger = f.chat();
    f.chats.pop();
    expect(await f.invoke("live:glance", stranger, "ch_dm")).toBeNull();
    f.command({ type: "pause" });
    expect(await f.invoke("live:glance", f.main, "ch_dm")).toBeNull();
    f.command({ type: "resume" });
    mode(f, "own");
    expect(await f.invoke("live:glance", f.main, "ch_dm")).toBeNull();
    f.command({ type: "place", key: "mac" });
    await settle();
    expect(await f.invoke("live:glance", f.main, "ch_dm")).not.toBeNull();
    f.see.glance.mockResolvedValueOnce("");
    expect(await f.invoke("live:glance", f.main, "ch_dm")).toBeNull();
    f.command({ type: "stop" });
    expect(await f.invoke("live:glance", f.main, "ch_dm")).toBeNull();
  });

  it("speaking is heard only while something is shared", async () => {
    const { f } = await sharing("watch");
    f.send("live:speaking", f.main, true);
    expect(f.see.speaking).toHaveBeenLastCalledWith(true);
    f.command({ type: "pause" });
    f.send("live:speaking", f.main, true);
    f.command({ type: "resume" });
    mode(f, "own");
    f.send("live:speaking", f.main, false);
    expect(f.see.speaking).toHaveBeenCalledTimes(1);
  });

  it("pause and resume", async () => {
    const { f, id } = await sharing("together");
    f.send("live:pause", f.main, "They can't be sent your screen right now");
    expect(await state(f)).toMatchObject({ paused: true });
    expect(f.shown()).toMatchObject({ paused: true, sees: null, using: "", face: "paused", note: "They can't be sent your screen right now" });
    expect(f.see.pause).toHaveBeenLastCalledWith(true);
    expect(f.hands.hold).toHaveBeenLastCalledWith(true);
    expect(f.eyes.unwatch).toHaveBeenCalled();
    f.send("live:pause", f.main, "");
    f.command({ type: "resume" });
    expect(await state(f)).toMatchObject({ paused: false });
    expect(f.see.pause).toHaveBeenLastCalledWith(false);
    await f.act(id, request("look"));
    expect(f.hands.hold).toHaveBeenLastCalledWith(false);
  });

  it("the bar's buttons: the call's go to the page, the small chat opens, pointing starts here", async () => {
    const { f } = await sharing("watch");
    for (const c of [{ type: "mute" }, { type: "speaker" }, { type: "say", text: "hello" }]) f.command(c);
    expect(f.heard("work:command")).toEqual([{ type: "mute" }, { type: "speaker" }, { type: "say", text: "hello" }]);
    f.command({ type: "open" });
    expect(f.openChat).toHaveBeenCalledWith({ agentId: "agent_scout", channelId: "ch_dm" });
    f.command({ type: "point" });
    expect(f.point.start).toHaveBeenCalledWith({ channelId: "ch_dm", agentId: "agent_scout" });
    f.marks.waiting.mockReturnValue({ step: { n: 1, of: 2 }, next: true });
    f.command({ type: "next" });
    expect(f.marks.next).toHaveBeenCalled();
  });
});

describe("the signs", () => {
  it("are kept in step for the bubble and the menu bar", async () => {
    const { f } = await sharing("watch");
    const last = () => f.companion.setSignal.mock.calls.at(-1)![0];
    expect(last()).toEqual({ watching: true, acting: false, sessionPaused: false });
    expect(f.work.seeing()).toBe(true);
    mode(f, "together");
    await settle();
    expect(last()).toEqual({ watching: true, acting: true, sessionPaused: false });
    f.command({ type: "pause" });
    // said apart from the switch that pauses this computer's agents
    expect(last()).toEqual({ watching: false, acting: false, sessionPaused: true });
    expect(f.work.seeing()).toBe(false);
    f.command({ type: "resume" });
    f.emit("gone", { window: 42, why: "closed" });
    expect(last()).toEqual({ watching: false, acting: true, sessionPaused: false });
    f.command({ type: "stop" });
    expect(last()).toEqual({ watching: false, acting: false, sessionPaused: false });
    expect(f.changed).toHaveBeenCalled();
  });

  it("are noted in plain sentences, never with what was typed", async () => {
    const { f, id } = await sharing("together");
    f.hands.act.mockResolvedValue({ ok: true, app: "Numbers", window: { title: "Sales" } });
    await f.act(id, request("see"));
    await f.act(id, { op: "see", forget: true });
    await f.act(id, request("look"));
    await f.act(id, { op: "type", app: "Numbers", text: "my password" });
    const notes = f.privacy.note.mock.calls.map((c: any[]) => c[0]);
    expect(notes.map((n: any) => n.text)).toEqual(["Shared Numbers with Scout", "Saw Sales in Numbers", "Read Sales in Numbers", "Typed in Numbers"]);
    expect(notes.map((n: any) => n.what)).toEqual(["saw", "saw", "saw", "did"]);
    expect(notes.every((n: any) => n.agent === "Scout" && n.how === "Share my screen")).toBe(true);
    expect(JSON.stringify(notes)).not.toContain("password");
  });
});

describe("every ending", () => {
  const endings: [string, (f: App) => unknown, string | undefined][] = [
    ["the bar's Stop", (f) => f.command({ type: "stop" }), undefined],
    ["the menu bar's", (f) => f.work.menu()[0].click(), undefined],
    ["the Stop keys", (f) => f.keys.stop(), undefined],
    ["the page's stop", (f) => f.invoke("live:stop", f.main, "Sam moved Scout"), "Sam moved Scout"],
    ["a lock", (f) => f.power.emit("lock-screen"), "This Mac was locked, so the work on it ended."],
    ["sleep", (f) => f.power.emit("suspend"), "This Mac went to sleep, so the work on it ended."],
    ["another user", (f) => f.power.emit("user-did-resign-active"), "Someone else signed in to this Mac, so the work on it ended."],
    ["the bar closing", (f) => f.bar()!.destroy(), undefined],
    ["Bubble AI's page going away", (f) => f.work.stop(), undefined],
  ];

  it.each(endings)("%s ends it all, and what else is pointing or recording", async (_what, how, why) => {
    const { f, id } = await sharing("together");
    await f.act(id, request("look"));
    f.step({ app: "Numbers", frame: { x: 100, y: 100, width: 600, height: 400 }, windowId: 42 });
    const ended = vi.fn(), again = vi.fn();
    f.work.onEnd(() => { throw new Error("one module's trouble"); });
    f.work.onEnd(ended);
    f.work.onEnd(again)();
    how(f);
    await settle();
    expect(ended).toHaveBeenCalledTimes(1);
    expect(again).not.toHaveBeenCalled();
    expect(await state(f)).toBeNull();
    expect(f.see.stop).toHaveBeenCalled();
    expect(f.marks.end).toHaveBeenLastCalledWith(expect.objectContaining({ code: "over" }));
    expect(f.hands.stop).toHaveBeenCalled();
    expect(f.eyes.unwatch).toHaveBeenCalled();
    expect(f.point.forget).toHaveBeenCalled();
    expect(f.listening()).toBe(0);
    expect(f.windowAt(BRACKETS)).toBeUndefined();
    expect(f.windowAt(OUTLINE)).toBeUndefined();
    expect(f.heard("work:over").at(-1)).toEqual({ id, apps: ["Numbers"], ...(why ? { why } : {}) });
    expect(await f.act(id, request("see"))).toMatchObject({ code: "over" });
  });

  it("finishes ending even when one part fails", async () => {
    const { f } = await sharing("together");
    f.see.stop.mockImplementationOnce(() => { throw new Error("broken"); });
    f.marks.end.mockImplementationOnce(() => { throw new Error("broken too"); });
    f.command({ type: "stop" });
    expect(f.hands.stop).toHaveBeenCalled();
    expect(f.eyes.unwatch).toHaveBeenCalled();
    expect(f.windowAt(BRACKETS)).toBeUndefined();
    expect(f.bar()).toBeUndefined();
    expect(f.companion.setSignal).toHaveBeenLastCalledWith({ watching: false, acting: false, sessionPaused: false });
  });

  it("ends what's pointing or recording even when nothing is shared", () => {
    const ways: [boolean, (f: App) => unknown][] = [[true, (f) => f.keys.stop()], [false, (f) => f.power.emit("lock-screen")], [false, (f) => f.invoke("live:stop", f.main)], [false, (f) => f.work.stop()]];
    for (const [theirs, how] of ways) {
      const f = app();
      const ended = vi.fn();
      f.work.onEnd(ended);
      how(f);
      expect(ended).toHaveBeenCalledTimes(1);
      // whether it was their own Stop, or something else ended it
      expect(ended).toHaveBeenCalledWith({ theirs });
    }
  });

  it("starting another, or going to its own computer, isn't an ending", async () => {
    const { f } = await sharing("watch");
    const ended = vi.fn();
    f.work.onEnd(ended);
    mode(f, "own");
    await f.share("window:7");
    expect(ended).not.toHaveBeenCalled();
  });

  it("with a reason, the bar says it for a little while; Stop on it closes it", async () => {
    const { f } = await sharing("watch");
    vi.useFakeTimers();
    f.power.emit("lock-screen");
    expect(f.bar()).toBeDefined();
    expect(f.shown()).toMatchObject({ over: true, line: "This Mac was locked, so the work on it ended.", sees: null, places: [] });
    f.command({ type: "mode", mode: "together" });
    f.command({ type: "resume" });
    await vi.advanceTimersByTimeAsync(5999);
    expect(f.bar()).toBeDefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(f.bar()).toBeUndefined();
    const second = await sharing("watch");
    second.f.invoke("live:stop", second.f.main, "Sam moved Scout");
    second.f.command({ type: "stop" });
    expect(second.f.bar()).toBeUndefined();
    expect(second.f.heard("work:command")).toEqual([]);
  });

  it("a new one while the last is still saying why takes the bar over", async () => {
    const { f } = await sharing("watch");
    f.invoke("live:stop", f.main, "gone");
    await f.share("window:7");
    expect(f.shown()).toMatchObject({ over: false, sees: "Mail" });
    expect(f.bar()).toBeDefined();
  });

  it("leaves nothing running", async () => {
    const { f, id } = await sharing("together", { permissions: { accessibility: true, screen: true } });
    await f.act(id, request("look"));
    vi.useFakeTimers();
    f.eyes.person.mockResolvedValue({ ok: true, idle: 0, front: { pid: 100, window: 42 } });
    const waiting = f.given().yieldTo({ app: "com.apple.iWork.Numbers", pid: 100, windowId: 42 });
    f.step({ app: "Numbers", frame: { x: 100, y: 100, width: 600, height: 400 }, windowId: 42 });
    f.command({ type: "pause" });
    f.command({ type: "resume" });
    f.send("live:pause", f.main, "a note");
    await vi.advanceTimersByTimeAsync(50);
    f.command({ type: "stop" });
    expect(await waiting).toBe("cancelled");
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(f.listening()).toBe(0);
  });
});

describe("while they point at something", () => {
  const above = (w: any) => w.setAlwaysOnTop.mock.calls.at(-1);

  it("nothing is done in their apps, what waited is let go, and it goes on afterwards", async () => {
    const { f, id } = await sharing("together");
    await f.act(id, request("press"));
    const question = f.given().askPerson({ agentName: "Scout", appName: "Mail" });
    await vi.waitFor(() => expect(f.ask()).toBeDefined());
    f.work.pointing(true);
    expect(await question).toBeNull();
    expect(f.hands.hold).toHaveBeenLastCalledWith(true);
    const steps = f.hands.act.mock.calls.length;
    for (const op of ["look", "press", "type"]) expect([op, (await f.act(id, request(op))).code]).toEqual([op, "pointing"]);
    expect(f.hands.act).toHaveBeenCalledTimes(steps);
    // it may still look at what they share
    expect((await f.act(id, request("see"))).ok).toBe(true);
    // carrying on from a pause meanwhile doesn't let its hands go
    f.command({ type: "pause" });
    f.command({ type: "resume" });
    expect(f.hands.hold).toHaveBeenLastCalledWith(true);
    f.work.pointing(false);
    expect(f.hands.hold).toHaveBeenLastCalledWith(false);
    expect((await f.act(id, request("press"))).ok).toBe(true);
  });

  it("a step already under way says it was the pointing, not that they paused", async () => {
    const { f, id } = await sharing("together");
    const slow = later();
    f.hands.act.mockReturnValueOnce(slow.promise);
    const step = f.act(id, request("press"));
    f.work.pointing(true);
    slow.answer({ ok: false, code: "paused", error: "They paused it" });
    expect(await step).toMatchObject({ code: "pointing" });
  });

  it("doesn't let hands go that a lower way or their own pause holds", async () => {
    const { f } = await sharing("together");
    mode(f, "watch");
    f.work.pointing(true);
    f.work.pointing(false);
    expect(f.hands.hold).toHaveBeenLastCalledWith(true);
  });

  it("the bar, with its Stop, and the signs go over the picture that covers the screen, and back", async () => {
    const f = app();
    await f.share("display:1");
    const signs = f.windowAt(BRACKETS)!;
    signs.webContents.emit("did-finish-load");
    f.work.pointing(true);
    expect(above(f.bar())).toEqual([true, "screen-saver", 1]);
    expect(above(signs)).toEqual([true, "screen-saver", 1]);
    // raised last, so it's on top of them
    expect(f.bar()!.setAlwaysOnTop.mock.invocationCallOrder.at(-1)!).toBeGreaterThan(signs.setAlwaysOnTop.mock.invocationCallOrder.at(-1)!);
    f.command({ type: "stop" });
    expect(f.bar()).toBeUndefined();
    // one that begins while they still point is over it too
    await f.share("display:1");
    expect(above(f.bar())).toEqual([true, "screen-saver", 1]);
    f.work.pointing(false);
    expect(above(f.bar())).toEqual([true, "status", 0]);
  });
});

describe("when macOS hides the app", () => {
  it("the bar comes back, and the work pauses if it can't", async () => {
    let was = true;
    const f = app({ unhide: () => was });
    await f.share("window:42");
    vi.useFakeTimers();
    const bar = f.bar()!;
    bar.visible = true;
    bar.emit("hide");
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.shown().paused).toBe(false);
    bar.visible = false;
    // only covered by something: that's no reason to pause
    was = false;
    bar.emit("hide");
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.shown().paused).toBe(false);
    was = true;
    bar.emit("hide");
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.shown()).toMatchObject({ paused: true });
  });
});

describe("a screen whose size changes", () => {
  it("has its corners put at the new edges at once; a window's stay with the window", async () => {
    const f = app();
    await f.share("display:1");
    const signs = f.windowAt(BRACKETS)!;
    signs.webContents.emit("did-finish-load");
    const before = DISPLAY.bounds;
    try {
      DISPLAY.bounds = { x: 0, y: 0, width: 1024, height: 640 } as never;
      f.screen.emit("display-metrics-changed");
      expect(signs.bounds).toMatchObject({ width: 1024, height: 640 });
    } finally {
      DISPLAY.bounds = before;
    }
  });
});
