// "Work on this Mac" as older pages ask for it (work:start): together with nothing shared, each app asked
// about. The sharing with a screen is in work-start.test.ts and work-session.test.ts.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ASK, BAR, OUTLINE, app, dir, settle } from "./work-app.ts";

afterEach(() => vi.useRealTimers());

describe("working on this Mac, the windows", () => {
  it("starts only from Bubble AI's own page, in the window that's in use", async () => {
    const f = app();
    f.main.webContents.mainFrame.url = "https://evil.example/";
    expect(await f.start()).toBeNull();
    f.main.webContents.mainFrame.url = "http://hub/#/c/dm/screen";
    f.main.focused = false;
    expect(await f.start()).toBeNull();
    expect(f.hands.start).not.toHaveBeenCalled();
    f.main.focused = true;
    expect(await f.start()).toEqual({ id: 1 });
    expect(f.main.hide).toHaveBeenCalled();
    expect(f.bar()!.setIgnoreMouseEvents).toHaveBeenCalledWith(true, { forward: true });
  });

  it("starts only right after a real click there, and one click starts one piece of work", async () => {
    vi.useFakeTimers();
    const f = app();
    // the page asks by itself (focus it can ask for; a click it can't make)
    expect(await f.invoke("work:start", f.main, { agentName: "Scout" })).toBeNull();
    f.main.webContents.emit("input-event", {}, { type: "mouseMove" });
    expect(await f.invoke("work:start", f.main, { agentName: "Scout" })).toBeNull();
    f.click();
    vi.advanceTimersByTime(6000);
    expect(await f.invoke("work:start", f.main, { agentName: "Scout" })).toBeNull();
    f.main.webContents.emit("before-input-event", {}, { type: "keyDown" });
    expect(await f.invoke("work:start", f.main, { agentName: "Scout" })).toEqual({ id: 1 });
    expect(await f.invoke("work:start", f.main, { agentName: "Other" })).toBeNull();
  });

  it("asks this app's own questions in the same window: a click on it is the only yes, a lock is a no", async () => {
    const f = app();
    const asked = f.work.question("Let agents see Slack again?");
    const ask = f.ask()!;
    expect(new URL(ask.webContents.mainFrame.url).searchParams.get("plain")).toBe("Let agents see Slack again?");
    ask.emit("ready-to-show");
    f.send("work-ask:answer", f.main, true);
    f.send("work-ask:answer", ask, true);
    expect(await asked).toBe(true);
    const left = f.work.question("Send pictures of your screen again?");
    f.ask()!.emit("ready-to-show");
    f.power.emit("lock-screen");
    expect(await left).toBe(false);
    const taken = new AbortController();
    const back = f.work.question("Use ⌥1 for Point and Chat?", undefined, taken.signal);
    taken.abort();
    expect(await back).toBe(false);
  });

  it("after Stop, starting again takes a yes to the app's own question, not just any click", async () => {
    const f = app();
    await f.start();
    f.command({ type: "stop" });
    const again = f.start();
    const ask = f.ask()!;
    expect(new URL(ask.webContents.mainFrame.url).searchParams.get("start")).toBe("1");
    ask.emit("ready-to-show");
    f.send("work-ask:answer", ask, false);
    expect(await again).toEqual({ declined: true });
    expect(f.hands.start).toHaveBeenCalledTimes(1);
    const third = f.start();
    f.ask()!.emit("ready-to-show");
    f.send("work-ask:answer", f.ask()!, true);
    expect(await third).toEqual({ id: 2 });
    // locked, or gone to its own computer instead: a question left up is over, and the next start asks too
    f.command({ type: "mode", mode: "own" });
    const fourth = f.start(), left = f.ask()!;
    left.emit("ready-to-show");
    f.power.emit("lock-screen");
    expect(left.dead).toBe(true);
    f.send("work-ask:answer", left, true);
    expect(await fourth).toEqual({ declined: true });
    expect(f.hands.start).toHaveBeenCalledTimes(2);
  });

  it("the strip is the app's own page: the hub only fills in the words, and can't draw or replace it", () => {
    const f = app();
    void f.start();
    const bar = f.bar()!;
    expect(bar.loadURL).not.toHaveBeenCalled();
    const state = { bar: { name: "Someone else", said: "a\u202eb\n" + "x".repeat(900), line: "<b>hi</b>", ready: true, types: true, level: 9, look: { color: "url(http://evil)", photo: "http://evil" }, html: "<script>" }, ask: { id: "a1", summary: "Order?", plain: true, spoken: true }, using: "Nothing", mode: "together", places: [{ key: "evil" }] };
    f.send("work:state", f.main, state);
    const [channel, sent] = bar.webContents.send.mock.calls.at(-1)!;
    expect(channel).toBe("work-bar:state");
    expect(sent).toMatchObject({ name: "Scout", using: "", line: "<b>hi</b>", level: 1, color: undefined, places: [], sees: null, mode: "together", paused: false, ask: { id: "a1", summary: "Order?", plain: true, spoken: true } });
    expect(sent.said).toHaveLength(200);
    expect(sent.said.startsWith("a b x")).toBe(true);
    expect(JSON.stringify(sent)).not.toMatch(/evil|script|Someone else/);
    // which app it's in comes from the work itself
    f.step({ app: "Numbers" });
    expect(f.shown().using).toBe("Numbers");
    // another page can't speak for the strip or fill it
    const sends = bar.webContents.send.mock.calls.length;
    f.send("work:state", bar, state);
    f.send("work-bar:command", f.main, { type: "stop" });
    expect(bar.webContents.send.mock.calls).toHaveLength(sends);
    expect(f.hands.stop).not.toHaveBeenCalled();
    const js = readFileSync(`${dir}/work-bar.js`, "utf8"), html = readFileSync(`${dir}/work-bar.html`, "utf8");
    expect(js).not.toMatch(/innerHTML|insertAdjacent|outerHTML/);
    expect(js).toContain("e.isTrusted");
    expect(html).toMatch(/default-src 'none'/);
  });

  it("the menu bar has a Stop of its own while it's on", async () => {
    const f = app();
    expect(f.work.menu()).toEqual([]);
    await f.start();
    const [stop] = f.work.menu();
    expect(stop.label).toBe("Stop Scout on This Mac");
    stop.click();
    expect(f.hands.stop).toHaveBeenCalled();
    // the page hears it just as from the strip's own Stop, so the call ends too
    expect(f.main.webContents.send.mock.calls.map((c: any[]) => c[0])).toEqual(["work:over", "work:command"]);
    expect(f.work.menu()).toEqual([]);
  });

  it("only its own question allows an app: not the hub's page, not the strip, not another file", async () => {
    const f = app();
    await f.start();
    const answered = vi.fn();
    void f.given().askPerson({ agentName: "Scout", appName: "Mail" }).then(answered);
    const ask = f.ask()!;
    expect(new URL(ask.webContents.mainFrame.url).searchParams.get("app")).toBe("Mail");
    f.send("work-ask:answer", ask, true);
    // it wasn't showing yet: that click was meant for something else
    await settle(); expect(answered).not.toHaveBeenCalled();
    ask.emit("ready-to-show");
    f.send("work-ask:answer", f.main, true);
    f.send("work-ask:answer", f.bar()!, true);
    f.send("work-ask:answer", ask, "yes");
    await settle(); expect(answered).not.toHaveBeenCalled();
    f.send("work-ask:answer", ask, true);
    await vi.waitFor(() => expect(answered).toHaveBeenCalledWith(true));
    expect(ask.dead).toBe(true);
  });

  it("a question nobody answers, or that was closed, isn't a yes", async () => {
    vi.useFakeTimers();
    const f = app();
    void f.start();
    const first = f.given().askPerson({ agentName: "Scout", appName: "Mail" });
    f.ask()!.emit("ready-to-show");
    await vi.advanceTimersByTimeAsync(121_000);
    expect(await first).toBeNull();
    const second = f.given().askPerson({ agentName: "Scout", appName: "Mail" });
    f.ask()!.destroy();
    expect(await second).toBeNull();
  });

  it("stop on the strip lets go of the Mac at once, before the page hears", async () => {
    const f = app();
    await f.start();
    const bar = f.bar()!;
    f.command({ type: "stop" });
    expect(f.hands.stop).toHaveBeenCalled();
    expect(bar.dead).toBe(true);
    expect(f.show).toHaveBeenCalled();
    expect(f.main.webContents.send.mock.calls.map((c: any[]) => c[0])).toEqual(["work:over", "work:command"]);
    expect(f.main.webContents.send).toHaveBeenCalledWith("work:over", { id: 1, apps: ["Numbers"] });
    // and nothing from a window that isn't the strip counts
    const g = app();
    await g.start();
    g.hands.stop.mockClear();
    g.send("work-bar:command", g.main, { type: "stop" });
    expect(g.hands.stop).not.toHaveBeenCalled();
  });

  it("ends when the Mac locks or sleeps, and when the strip closes", async () => {
    for (const how of ["lock-screen", "suspend", "user-did-resign-active", "closed"] as const) {
      const f = app();
      await f.start();
      if (how === "closed") f.bar()!.destroy(); else f.power.emit(how);
      expect(f.hands.stop).toHaveBeenCalled();
      expect(f.bar()).toBeUndefined();
      expect(f.main.webContents.send.mock.calls.at(-1)![1].why ?? "").toMatch(how === "lock-screen" ? /locked/ : how === "suspend" ? /sleep/ : how === "closed" ? /^$/ : /signed in/);
    }
  });

  it("draws a line right above the window it's in, and none it can't place", async () => {
    vi.useFakeTimers();
    const f = app({ eyes: null });
    await f.start();
    const before = f.windows.length;
    f.step({ app: "Numbers", frame: { x: 100, y: 50, width: 800, height: 600 }, at: { x: 500, y: 300, width: 40, height: 20 } });
    f.step({ app: "Numbers", frame: { x: 0, y: 0, width: 5, height: 5 }, windowId: 4 });
    f.step({ app: "Numbers", frame: { x: NaN, y: 0, width: 500, height: 500 }, windowId: 4 });
    expect(f.windows).toHaveLength(before);
    f.step({ app: "Numbers", frame: { x: 100, y: 50, width: 800, height: 600 }, windowId: 42, at: { x: 500, y: 300, width: 40, height: 20 } });
    const line = f.windows.at(-1)!;
    expect(line.options.focusable).toBe(false);
    expect(line.setIgnoreMouseEvents).toHaveBeenCalledWith(true);
    line.webContents.emit("did-finish-load");
    expect(line.webContents.mainFrame.url).toBe(OUTLINE);
    expect(line.moveAbove).toHaveBeenCalledWith("window:42:0");
    // the frame's window is a little larger than theirs, and the pointer is on the thing
    expect(line.webContents.send).toHaveBeenCalledWith("work-outline:draw", { app: "Numbers", color: null, at: { x: 427, y: 278 } });
    // it goes once nothing has happened for a while
    vi.advanceTimersByTime(5999);
    expect(line.visible).toBe(true);
    vi.advanceTimersByTime(1);
    expect(line.visible).toBe(false);
    f.step({ app: "Numbers", frame: { x: 100, y: 50, width: 800, height: 600 }, windowId: 42 });
    f.work.stop();
    expect(line.dead).toBe(true);
  });

  it("the question shows names as text, and a script can't click it", () => {
    const js = readFileSync(`${dir}/work-ask.js`, "utf8"), html = readFileSync(`${dir}/work-ask.html`, "utf8");
    expect(js).toContain("textContent");
    expect(js).not.toMatch(/innerHTML|insertAdjacent/);
    expect(js).toContain("e.isTrusted");
    expect(html).toMatch(/default-src 'none'/);
  });

  it("offers nothing where the helper isn't there", async () => {
    const f = app({ helper: null });
    expect(f.work.available()).toBe(false);
    expect(await f.invoke("work:status", f.main)).toBeNull();
  });

  it("asks and answers on windows that are the app's own files", async () => {
    const f = app();
    await f.start();
    void f.given().askPerson({ agentName: "Scout", appName: "Mail" });
    expect(f.bar()!.webContents.mainFrame.url).toBe(BAR);
    expect(f.ask()!.webContents.mainFrame.url.startsWith(ASK)).toBe(true);
    for (const w of [f.bar()!, f.ask()!]) expect(w.loadURL).not.toHaveBeenCalled();
  });
});
