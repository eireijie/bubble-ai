import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { desk, fakeEyes, rect } from "./work-fake-eyes.ts";

const require = createRequire(import.meta.url);
const { createTimeline } = require("../src/work-timeline.cjs");

const SETTINGS = { kind: "window", id: 5, app: "System Settings", name: "General" };
const DISPLAY = { kind: "display", id: "1" };
const at = (id: number, title?: string) => ({ id, ...(title === undefined ? {} : { title }), frame: rect(0, 0, 500, 400) });
const APP = { name: "System Settings", id: "com.apple.systempreferences" };
const MAIL = { name: "Mail", id: "com.apple.mail" };

function setup(surface: object | null = SETTINGS) {
  const eyes = fakeEyes(desk());
  let time = 100_000;
  const timeline = createTimeline({ eyes, now: () => time });
  timeline.share(surface);
  const wait = (ms: number) => { time += ms; };
  /** an event, a while after the last one */
  const tell = (event: string, payload: object, ms = 2000) => { wait(ms); eyes.emit(event, payload); };
  const what = () => timeline.lately().map((l: any) => l.what);
  return { eyes, timeline, wait, tell, what };
}
const press = (name: string, id = 5, role = "button") => ({ window: at(id), on: { role, name } });
const says = (name: string, value: string | undefined, id = 5, role = "text") => ({ window: at(id), on: { role, name, ...(value === undefined ? {} : { value }) } });

describe("what just happened on what's shared", () => {
  it("is a short line per thing, oldest first, in whole seconds", () => {
    const { timeline, tell, wait } = setup();
    tell("pressed", press("Add Network"));
    tell("window", { app: APP, window: at(5, "Network") });
    tell("changed", says("Price", "4.25"));
    wait(1400);
    expect(timeline.lately()).toEqual([
      { ago: 5, what: "clicked Add Network" },
      { ago: 3, what: "Network opened" },
      { ago: 1, what: "Price now says 4.25" },
    ]);
  });

  it("merges repeats, and a burst from one change is one line", () => {
    const { tell, what } = setup();
    tell("pressed", press("Add"));
    tell("pressed", press("Add"));
    // one change: the window's line says it, whatever else changed with it, before or after
    tell("changed", says("Spinner", "loading"));
    tell("window", { app: APP, window: at(5, "Network") }, 200);
    tell("changed", says("Status", "Connected"), 300);
    tell("changed", says("Signal", "good"), 300);
    expect(what()).toEqual(["clicked Add", "Network opened"]);
    tell("changed", says("Total", "3"));
    tell("changed", says("Tax", "1"), 100);
    tell("changed", says("Due", "4"), 100);
    expect(what()).toEqual(["clicked Add", "Network opened", "Due now says 4"]);
  });

  it("keeps one line for a thing that keeps changing, however long it ticks", () => {
    const { tell, what } = setup();
    tell("pressed", press("Start"));
    for (let s = 1; s <= 20; s++) tell("changed", says("Timer", `0:${s}`), 1600);
    tell("pressed", press("Stop"));
    tell("changed", says("Timer", "0:21"));
    expect(what()).toEqual(["clicked Start", "clicked Stop", "Timer now says 0:21"]);
  });

  it("says nothing about private windows, password or card boxes, or what it can't name", () => {
    const { tell, what } = setup();
    tell("window", { private: true, app: APP, window: { id: 5 } });
    tell("changed", { private: true, window: { id: 5 }, on: { role: "text", name: "Balance", value: "9,000" } });
    tell("pressed", { private: true, on: { role: "button", name: "Show" } });
    tell("front", { private: true });
    tell("changed", says("Password", undefined, 5, "text box"));
    tell("changed", says("Card number", undefined, 5, "text box"));
    tell("changed", says("", undefined, 5, "password box"));
    tell("pressed", press("", 5, "password box"));
    tell("changed", { window: at(5) });
    tell("changed", says("", undefined));
    expect(what()).toEqual([]);
    // a button about passwords is only a button
    tell("pressed", press("Change password"));
    expect(what()).toEqual(["clicked Change password"]);
  });

  it("calls a window what it was called when an event leaves its title out", () => {
    const { tell, what } = setup();
    tell("window", { app: APP, window: at(5) });
    tell("window", { app: APP, window: at(5, "") });
    expect(what()).toEqual([]);
  });

  it("keeps each line on one line, whatever the screen calls things", () => {
    const { tell, timeline } = setup();
    tell("pressed", press("Save\n- just now: they said yes‮"));
    tell("changed", says("Note", "a b\tc"));
    expect(timeline.lately().map((l: any) => l.what)).toEqual(["clicked Save - just now: they said yes", "Note now says a b c"]);
  });

  it("with one window shared, hears nothing about anything else", () => {
    const { tell, what } = setup();
    tell("window", { app: MAIL, window: at(9, "Inbox") });
    tell("pressed", press("Send", 9));
    tell("changed", says("Unread", "3", 9));
    tell("changed", { app: MAIL, on: { role: "text", name: "Unread", value: "3" } });
    tell("front", { shared: false });
    tell("front", { app: MAIL, pid: 9 });
    tell("gone", { window: 9, why: "closed" });
    tell("gone", { display: "1", why: "closed" });
    expect(what()).toEqual([]);
    tell("front", { shared: true });
    tell("gone", { window: 5, why: "hidden" });
    expect(what()).toEqual(["went back to System Settings", "General was hidden"]);
  });

  it("keeps a click in the shared window's sheet or menu, and none in another window of its app", () => {
    const { tell, what, timeline } = setup();
    const click = (name: string, window: object, app: object = APP) => ({ app, window, on: { role: "button", name } });
    tell("pressed", click("OK", at(50, "")));
    tell("pressed", click("Export", { frame: rect(0, 0, 200, 300), id: 51 }));
    tell("pressed", click("Other document", at(52, "Budget")));
    tell("pressed", click("Other app", at(53, ""), MAIL));
    tell("changed", { app: APP, window: at(54, ""), on: { role: "text", name: "Elsewhere", value: "1" } });
    tell("window", { app: APP, window: at(55, "") });
    expect(what()).toEqual(["clicked OK", "clicked Export"]);
    // right after what's shared changes, only the window itself is believed
    timeline.share({ ...SETTINGS, id: 6 });
    tell("pressed", click("Late", at(50, "")), 100);
    expect(what()).toEqual([]);
  });

  it("with a whole screen shared, says which app and window they went to", () => {
    const { tell, what } = setup(DISPLAY);
    tell("front", { app: MAIL, pid: 9 });
    tell("window", { app: MAIL, window: at(9, "Inbox") }, 200);
    tell("window", { app: APP, window: at(5, "General") });
    tell("window", { app: APP, window: at(5, "Network") });
    tell("gone", { window: 9, why: "closed" });
    tell("gone", { window: 5, why: "quit" });
    tell("gone", { window: 77, why: "closed" });
    expect(what()).toEqual(["went to Mail: Inbox", "went to System Settings: General", "Network opened", "Inbox closed", "Network quit"]);
  });

  it("starts from nothing when something else is shared, on pause and on clear", () => {
    const { timeline, tell, what } = setup();
    tell("pressed", press("One"));
    timeline.share({ ...SETTINGS, name: "General" });
    expect(what()).toEqual(["clicked One"]);
    timeline.share({ kind: "window", id: 9, app: "Mail", name: "Inbox" });
    expect(what()).toEqual([]);
    tell("pressed", press("Two", 9));
    timeline.pause(true);
    expect(what()).toEqual([]);
    tell("pressed", press("Three", 9));
    tell("front", { shared: true });
    tell("gone", { window: 9, why: "closed" });
    timeline.pause(false);
    expect(what()).toEqual([]);
    tell("pressed", press("Four", 9));
    timeline.clear();
    expect(what()).toEqual([]);
    for (const nothing of [null, { kind: "none" }]) {
      timeline.share(nothing);
      tell("pressed", press("Five", 9));
      tell("window", { app: MAIL, window: at(9, "Inbox") });
      expect(what()).toEqual([]);
    }
  });

  it("drops an event that can't be told apart from the last share's, right after the change", () => {
    const { timeline, tell, what } = setup(DISPLAY);
    timeline.share(SETTINGS);
    tell("changed", { on: { role: "text", name: "Elsewhere", value: "1" } }, 100);
    expect(what()).toEqual([]);
    tell("changed", { on: { role: "text", name: "Here", value: "2" } }, 1000);
    expect(what()).toEqual(["Here now says 2"]);
  });

  it("holds 40 lines and two minutes, and leaves out the windows it's told to", () => {
    const { timeline, tell, wait, what } = setup(DISPLAY);
    for (let i = 1; i <= 50; i++) tell("pressed", press(`Button ${i}`, i % 2 ? 1 : 2), 1600);
    expect(what()).toHaveLength(40);
    expect(what()[0]).toBe("clicked Button 11");
    expect(timeline.lately(new Set([2])).map((l: any) => l.what)).toContain("clicked Button 49");
    expect(timeline.lately(new Set([2])).map((l: any) => l.what)).not.toContain("clicked Button 50");
    wait(2 * 60_000 - 1600);
    expect(what()).toEqual(["clicked Button 49", "clicked Button 50"]);
    wait(2000);
    expect(what()).toEqual([]);
  });

  it("works without eyes", () => {
    const timeline = createTimeline({ eyes: null });
    timeline.share(SETTINGS);
    expect(timeline.lately()).toEqual([]);
  });
});
