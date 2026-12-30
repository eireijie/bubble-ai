import fs from "node:fs";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_TAUGHT_STEPS, Recording } from "@bubble-ai/core";
import { AREA, DISPLAY_CHOICE, SECOND, WINDOW_CHOICE, click, pictureNumber, setup } from "./teach-app.ts";

const require = createRequire(import.meta.url);
const { STOPPED } = require("../src/teach.cjs");

const dirs: string[] = [];
const app = (o: Parameters<typeof setup>[0] = {}) => {
  const t = setup(o);
  dirs.push(t.dir);
  return t;
};
beforeEach(() => vi.useFakeTimers({ now: 1_000_000 }));
afterEach(() => {
  vi.useRealTimers();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** Recording, with two clicks in it. */
async function recording(o: Parameters<typeof setup>[0] = {}) {
  const t = app(o);
  await t.start();
  await t.flush(2000);
  await t.step(click("Month", 1500));
  await t.flush(2000);
  await t.step(click("Export CSV", 3500));
  return t;
}
/** Pressed Done: what the page takes. */
async function done(t: ReturnType<typeof setup>, more: object = {}) {
  await t.press("done", more);
  return (await t.take()) as any;
}

describe("teaching a task on this Mac: asking", () => {
  it("says why a computer can't record one, and only to the main window's page", async () => {
    for (const [o, why] of [
      [{ platform: "win32" }, "Not on Windows yet"],
      [{ platform: "linux" }, "Not on Linux yet"],
      [{ helper: false }, "This version of Bubble AI can't record a task"],
    ] as const) {
      const t = app(o);
      expect(await t.call("teach:status")).toEqual({ ok: false, why });
      expect(await t.start()).toEqual({ why });
      expect(t.choose).not.toHaveBeenCalled();
    }
    const t = app();
    expect(await t.call("teach:status")).toEqual({ ok: true });
    const stranger = { sender: {}, senderFrame: {} };
    expect(await t.handlers.get("teach:status")!(stranger)).toBeNull();
    expect(await t.handlers.get("teach:start")!(stranger, { agentId: "a1" })).toBeNull();
    expect(await t.handlers.get("teach:take")!(stranger)).toBeNull();
    await t.handlers.get("teach:stop")!(stranger);
    expect(t.choose).not.toHaveBeenCalled();
  });

  it("starts none while the app is quitting or being removed", async () => {
    const t = app();
    t.setClosing(true);
    expect(await t.start()).toEqual({ why: "Bubble AI is closing" });
    expect(t.choose).not.toHaveBeenCalled();
    t.setClosing(false);
    expect(await t.start()).toMatchObject({ id: expect.any(Number) });
  });

  it("starts only right after a real click, and only for an agent it can name", async () => {
    const t = app();
    t.clicked.mockReturnValueOnce(false);
    expect(await t.start()).toBeNull();
    expect(await t.start({ agentId: " bad id " })).toBeNull();
    expect(await t.start({ agentId: 7 })).toBeNull();
    expect(t.choose).not.toHaveBeenCalled();
    expect(t.clicked).toHaveBeenCalledWith(t.main.webContents);
  });

  it("is refused while a screen is shared, or one task is already being shown", async () => {
    const t = app();
    t.share(true);
    expect(await t.start()).toEqual({ why: "Stop sharing your screen first" });
    t.share(false);
    expect(await t.start()).toEqual({ id: 1 });
    expect(await t.start()).toEqual({ why: "You're already showing a task" });
    expect(t.choose).toHaveBeenCalledTimes(1);
    // and one asked for while the picker is still up
    const u = app();
    let answer: (v: unknown) => void = () => {};
    u.choose.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    const first = u.start();
    await u.flush();
    expect(u.teach.on()).toBe(true);
    expect(await u.start()).toEqual({ why: "You're already showing a task" });
    answer(null);
    expect(await first).toEqual({ cancelled: true });
    expect(u.teach.on()).toBe(false);
  });

  it("asks for what macOS hasn't allowed, with the app's own message", async () => {
    for (const [access, kind] of [[{ accessibility: false }, "accessibility"], [{ screen: false }, "screen"]] as const) {
      const t = app({ access });
      expect(await t.start()).toEqual({ needs: true });
      expect(t.askSettings).toHaveBeenCalledWith(kind);
      expect(t.choose).not.toHaveBeenCalled();
    }
    // no pictures are sent under Words only, so Screen Recording isn't needed
    const t = app({ access: { screen: false }, config: { pictures: "words" } });
    expect(await t.start()).toEqual({ id: 1 });
    expect(t.askSettings).not.toHaveBeenCalled();
  });

  it("lets the person choose in the app's own picker, which names the agent, and records only that", async () => {
    const t = app();
    expect(await t.start({ agentName: "Sco‮ut  " })).toEqual({ id: 1 });
    expect(t.choose).toHaveBeenCalledWith({ agentId: "a1", agentName: "Sco ut", title: "Show Sco ut a task", action: "Start" });
    expect(t.helper().heard.find((r) => r.op === "record")).toMatchObject({ surface: WINDOW_CHOICE.surface });
    // Bubble AI's window is put away, the signs are up and the bar is over the screen that window is on
    expect(t.page.hide).toHaveBeenCalled();
    expect(t.brackets.show).toHaveBeenCalledWith(WINDOW_CHOICE);
    expect(t.signals.at(-1)).toBe(true);
    expect(t.bar().options.x + 40).toBe(AREA.x + (AREA.width - 720) / 2);
    expect(t.shows()).toMatchObject({ mode: "recording", count: 0, line: "Do the task as you always do" });
    expect(t.noted).toEqual([{ agent: "Sco ut", what: "saw", app: "Safari", text: "Started recording a task you're showing", how: "Teach a task" }]);
    // nothing about what's recorded is told to the page: it only hears that it began
    expect(t.sent()).toEqual([]);
  });

  it("does nothing more when the picker is left, or the Mac locks while it's up", async () => {
    const left = app({ choice: null });
    expect(await left.start()).toEqual({ cancelled: true });
    expect(left.page.hide).not.toHaveBeenCalled();
    expect(left.helper().ops()).not.toContain("record");
    expect(left.bars.made).toHaveLength(0);

    const locked = app();
    let answer: (v: unknown) => void = () => {};
    locked.choose.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    const waiting = locked.start();
    await locked.flush();
    locked.powerMonitor.emit("lock-screen");
    answer(WINDOW_CHOICE);
    expect(await waiting).toEqual({ cancelled: true });
    expect(locked.helper().ops()).not.toContain("record");
    expect(locked.bars.made).toHaveLength(0);
  });

  it("says why bubble-eyes wouldn't record it, and leaves nothing behind", async () => {
    for (const [code, answer] of [
      ["private", { why: "That window is private" }],
      ["gone", { why: "That window isn't open any more" }],
      ["locked", { why: "This Mac is locked" }],
      ["no-permission", { needs: true }],
      ["failed", { why: "It couldn't start. Try again" }],
    ] as const) {
      const t = app();
      t.script.says.record = () => ({ ok: false, code, error: "no" });
      expect(await t.start(), code).toEqual(answer);
      expect(t.bar().isDestroyed()).toBe(true);
      expect(t.brackets.hide).toHaveBeenCalled();
      expect(t.signals.at(-1)).toBe(false);
      expect(t.visible()).toBe(true);
      expect(t.teach.on()).toBe(false);
      expect(t.sent()).toEqual([]);
    }
  });

  it("leaves nothing half-made when something goes wrong while starting", async () => {
    const t = app();
    t.brackets.show.mockImplementationOnce(() => {
      throw new Error("no window");
    });
    expect(await t.start()).toEqual({ why: "It couldn't start. Try again" });
    expect(t.teach.on()).toBe(false);
    expect(t.bar().isDestroyed()).toBe(true);
    expect(t.signals.at(-1) ?? false).toBe(false);
    expect(t.visible()).toBe(true);
    expect(await t.start()).toEqual({ id: 1 });
  });

  it("takes down only its own corners: not ones put up after it stopped", async () => {
    const t = await recording();
    t.powerMonitor.emit("lock-screen");
    await t.flush();
    const hidden = t.brackets.hide.mock.calls.length;
    await t.press("discard");
    expect(t.brackets.hide.mock.calls.length).toBe(hidden);
    expect(t.brackets.hide).toHaveBeenCalledTimes(1);
  });

  it("says it's recording before the picker opens, so sharing can't start meanwhile, and takes it back when nothing's chosen", async () => {
    const t = app();
    const during: boolean[] = [];
    t.choose.mockImplementationOnce(async () => {
      during.push(t.companion.signal().recording, t.teach.on());
      return null;
    });
    expect(await t.start()).toEqual({ cancelled: true });
    expect(during).toEqual([true, true]);
    expect(t.companion.signal().recording).toBe(false);
    expect(t.brackets.show).not.toHaveBeenCalled();
  });

  it("asks macOS about the microphone before the recording begins, never in the middle of it", async () => {
    const t = app({ microphone: "not-determined" });
    let heardThen: string[] = [];
    t.microphone.ask.mockImplementationOnce(async () => {
      heardThen = t.helper().ops();
    });
    await t.start();
    expect(t.microphone.ask).toHaveBeenCalledOnce();
    expect(heardThen).not.toContain("record");
  });
});

describe("teaching a task on this Mac: what's recorded", () => {
  it("keeps the steps in order with ids, and says the last one in words", async () => {
    const t = await recording();
    expect(t.shows()).toMatchObject({ mode: "recording", count: 2, line: "Click Export CSV" });
    await t.step({ kind: "switch", at: 4000, on: { app: "Numbers" } }, 1000);
    expect(t.shows()).toMatchObject({ count: 3, line: "Go to Numbers" });
    const taught = await done(t);
    expect(taught).toMatchObject({ agentId: "a1", agentName: "Scout" });
    expect(taught.recording.on).toEqual({ kind: "mine", device: "Ada's Mac" });
    expect(taught.recording.name).toBe("");
    expect(taught.recording.steps.map((s: any) => [s.id, s.kind, s.at])).toEqual([["s1", "click", 1500], ["s2", "click", 3500], ["s3", "switch", 4000]]);
    expect(Recording.parse(taught.recording)).toEqual(taught.recording);
    for (const id of Object.keys(taught.images)) expect(taught.recording.steps.map((s: any) => s.id)).toContain(id);
    for (const bytes of Object.values(taught.images)) expect(bytes).toBeInstanceOf(Uint8Array);
  });

  it("sends the page no step, word or picture before Done", async () => {
    const t = await recording();
    await t.press("note-open");
    await t.press("note", { text: "Always use last month" });
    t.ears.at(-1)!.say({ type: "final", text: "then save it" });
    await t.flush();
    await t.press("pause");
    await t.press("resume");
    expect(t.sent()).toEqual([]);
    expect(await t.take()).toBeNull();
    await t.press("done");
    // then only that there's something to take, never what's in it
    expect(t.sent()).toEqual([["teach:done"]]);
    expect(t.visible()).toBe(true);
    const taught = (await t.take()) as any;
    expect(taught.recording.steps).toHaveLength(4);
    expect(await t.take()).toBeNull();
  });

  it("never keeps what went into a private box, even if an event carried it", async () => {
    const t = app();
    await t.start();
    await t.step({ kind: "fill", at: 10, secret: true, on: { app: "Safari", window: "Sign in", name: "Password" }, text: "hunter2", keys: "h", before: "hunter2", after: "hunter2" }, 2000);
    await t.step({ kind: "click", at: 20, secret: true, on: { app: "Safari", name: "Card number" }, text: "4111111111111111" }, 1000);
    expect(t.shows().line).toBe("Fill in Card number, not recorded");
    const taught = await done(t);
    expect(JSON.stringify(taught.recording)).not.toMatch(/hunter2|4111/);
    expect(taught.recording.steps[0]).toEqual({ id: "s1", at: 10, kind: "fill", secret: true, on: { app: "Safari", window: "Sign in", name: "Password" } });
    expect(taught.images).toEqual({});
  });

  it("gives each step the newest picture from before it, even when it's told much later", async () => {
    const t = app();
    await t.start();
    await t.flush(2000);
    await t.step(click("Month", 1500)); // the first picture (1) is the newest from before it
    t.helper().event("changed", {});
    await t.flush(2000); // the click changed the screen, so one more is taken (2)
    // they click into a box, type for half a minute, then click away: the box is told last, from when it began
    await t.flush(500);
    for (let i = 0; i < 30; i++) {
      t.helper().event("changed", { on: { role: "text field", name: "Search" } });
      await t.flush(1000);
    }
    await t.step({ kind: "fill", at: 4500, on: { name: "Search" }, text: "latte" });
    const taught = await done(t);
    expect(pictureNumber(taught.images.s1)).toBe(1);
    expect(pictureNumber(taught.images.s2)).toBe(2);
    expect(t.helper().count("picture")).toBeGreaterThan(20);
  });

  it("keeps using the last picture while nothing looks different, and takes one as a private page is left", async () => {
    const t = app();
    await t.start();
    await t.flush(2000);
    await t.step(click("Month", 1500));
    await t.flush(2000);
    // a click that changed nothing: the screen before it is still the first picture's
    await t.step(click("Month", 3500), 1000);
    expect(t.helper().count("picture")).toBe(1);
    await t.step({ kind: "fill", at: 5000, secret: true, on: { app: "Safari", window: "Sign in", name: "Password" } }, 1000);
    await t.step(click("Reports", 7000, { on: { app: "Safari", window: "Reports", name: "Reports" } }), 1000);
    await t.flush(1500);
    expect(t.helper().count("picture")).toBe(2);
    const taught = await done(t);
    expect([taught.images.s1, taught.images.s2].map(pictureNumber)).toEqual([1, 1]);
    expect(Object.keys(taught.images)).toEqual(["s1", "s2"]);
  });

  it("takes pictures a little after something changes, never more than one a second, and not on its own", async () => {
    const t = app();
    await t.start();
    await t.flush(60_000);
    expect(t.helper().count("picture")).toBe(1);
    for (let i = 0; i < 40; i++) {
      t.helper().event("changed", {});
      t.helper().event("window", { app: { name: "Safari" }, window: { id: 7, title: `Page ${i}` } });
      await t.flush(100);
    }
    await t.flush(5000);
    expect(t.helper().count("picture")).toBeLessThanOrEqual(6);
    expect(t.helper().heard.find((r) => r.op === "picture")).toMatchObject({ window: 7, max: 1280 });
  });

  it("asks again soon for a picture that couldn't be made just then, and never for one it was refused", async () => {
    for (const [code, times] of [["busy", 4], ["failed", 4], ["private", 1], ["gone", 1], ["no-permission", 1], ["old", 1]] as const) {
      const t = app();
      t.script.says.picture = () => ({ ok: false, code, error: "no" });
      await t.start();
      await t.flush(60_000);
      expect(t.helper().count("picture"), code).toBe(times);
    }
    // one with something in it that couldn't be checked was made, and isn't kept
    const unsure = app();
    const made = unsure.script.says.picture!;
    unsure.script.says.picture = (r) => ({ ...made(r), unsure: true });
    await unsure.start();
    await unsure.flush(60_000);
    expect(unsure.helper().count("picture")).toBe(1);
  });

  it("asks for the first picture before recording starts, and again as it carries on", async () => {
    const t = app();
    await t.start();
    const ops = t.helper().ops();
    expect(ops.indexOf("picture")).toBeGreaterThan(-1);
    expect(ops.indexOf("picture")).toBeLessThan(ops.indexOf("record"));
    await t.press("pause");
    await t.flush(2000);
    await t.press("resume");
    const after = t.helper().ops().slice(t.helper().ops().lastIndexOf("unrecord"));
    expect(after.indexOf("picture")).toBeGreaterThan(-1);
    expect(after.indexOf("picture")).toBeLessThan(after.indexOf("record"));
  });

  it("makes no picture of a whole screen that's kept from one display to another", async () => {
    const t = app({ choice: DISPLAY_CHOICE });
    await t.start();
    await t.flush();
    expect(t.helper().heard.find((r) => r.op === "picture")).toMatchObject({ display: 2 });
    expect(t.bar().options.x + 40).toBe(SECOND.x + (SECOND.width - 720) / 2);
  });

  it("after a private box, takes none until that app shows another page or window, on that app or any other", async () => {
    const t = app();
    const at = (url: string) => ({ app: "Safari", window: "Till", url });
    await t.start();
    await t.flush(2000);
    await t.step(click("Sign in", 1000, { on: at("https://till.example/login") }));
    await t.flush(2000);
    await t.step({ kind: "fill", at: 3000, secret: true, on: { ...at("https://till.example/login"), name: "Password" } });
    const then = t.helper().count("picture");
    await t.flush(1000);
    await t.step(click("Notes", 5000, { on: { app: "Notes", window: "Shopping" } }), 1000);
    await t.step(click("Show", 6000, { on: at("https://till.example/login") }), 1000);
    expect(t.helper().count("picture")).toBe(then);
    // the page they land on: pictures again, and the next step there has one
    await t.step({ kind: "open", at: 7000, on: at("https://till.example/reports"), text: "https://till.example/reports" }, 1000);
    await t.flush(2000);
    await t.step(click("Export CSV", 10_000, { on: at("https://till.example/reports") }), 1000);
    const taught = await done(t);
    expect(taught.images.s1).toBeDefined();
    expect(["s2", "s3", "s4", "s5"].filter((id) => taught.images[id])).toEqual([]);
    expect(taught.images.s6).toBeDefined();
    expect(pictureNumber(taught.images.s6)).toBeGreaterThan(then);
  });

  it("keeps no picture under Words only, and lets them all go when that's switched on halfway", async () => {
    const quiet = app({ config: { pictures: "words" } });
    await quiet.start();
    await quiet.flush(2000);
    await quiet.step(click("Month", 1500));
    await quiet.flush(2000);
    expect(quiet.helpers.flatMap((h) => h.ops())).not.toContain("picture");
    expect((await done(quiet)).images).toEqual({});

    const t = await recording();
    t.privacy.setPictures("words");
    await t.flush(5000);
    const then = t.helper().count("picture");
    await t.step(click("Save", 9000));
    await t.flush(5000);
    expect(t.helper().count("picture")).toBe(then);
    expect((await done(t)).images).toEqual({});
  });

  it("lets go of pictures already waiting for the page when Words only is switched on", async () => {
    const t = await recording();
    await t.press("done");
    t.privacy.setPictures("words");
    expect(((await t.take()) as any).images).toEqual({});
  });

  it("shows the words of another app or a private one in front as not recorded", async () => {
    const t = await recording();
    t.helper().event("front", { shared: false });
    await t.flush();
    expect(t.shows()).toMatchObject({ line: "Not recorded", count: 2 });
    t.helper().event("front", { shared: true, app: { name: "Safari" }, pid: 4 });
    await t.flush();
    expect(t.shows().line).toBe("Click Export CSV");
  });
});

describe("teaching a task on this Mac: whose it is", () => {
  it("still counts as teaching while it's paused, and doesn't carry on beside sharing", async () => {
    const t = await recording();
    await t.press("pause");
    expect(t.companion.signal().recording).toBe(false);
    expect(t.teach.on()).toBe(true);
    const asked = t.helper().count("record");
    t.share(true);
    await t.press("resume");
    expect(t.shows()).toMatchObject({ mode: "paused", line: "Stop sharing your screen first" });
    expect(t.helper().count("record")).toBe(asked);
    expect(t.brackets.pause).toHaveBeenLastCalledWith(true);
    t.share(false);
    await t.press("resume");
    expect(t.shows()).toMatchObject({ mode: "recording" });
  });

  it("is handed only to the server it was recorded for", async () => {
    const t = await recording();
    await t.press("done");
    t.world.origin = "https://another";
    expect(await t.take()).toBeNull();
    // it's let go of, not kept for later
    t.world.origin = "https://hub";
    expect(await t.take()).toBeNull();
    // and one offered when the server changed is gone with its bar
    const offered = await recording();
    offered.teach.stop();
    await offered.flush(100);
    expect(offered.shows().mode).toBe("offer");
    offered.teach.quit();
    expect(offered.bar().isDestroyed()).toBe(true);
    expect(await offered.take()).toBeNull();
  });

  it("is handed only to whoever recorded it, in that workspace, and waits while someone else is signed in", async () => {
    const t = app();
    await t.start({ whose: "ws1/ada" });
    await t.step(click("Month", 1500));
    await t.press("done");
    for (const other of ["ws1/bo", "ws2/ada", undefined, { toString: () => "ws1/ada" }]) expect(await t.take(other)).toBeNull();
    expect(await t.take("ws1/ada")).toMatchObject({ agentId: "a1" });
    expect(await t.take("ws1/ada")).toBeNull();
  });
});

describe("teaching a task on this Mac: the bar's buttons", () => {
  it("pauses for real, and carries on with the same window, leaving the pause out of the times", async () => {
    const t = await recording();
    await t.press("pause");
    expect(t.helper().ops()).toContain("unrecord");
    expect(t.brackets.pause).toHaveBeenLastCalledWith(true);
    expect(t.signals.at(-1)).toBe(false);
    expect(t.shows()).toMatchObject({ mode: "paused", line: "Paused", listen: false });
    // what happens now is nobody's: not a step, not a picture
    const pictures = t.helper().count("picture");
    await t.step(click("Private", 4000), 60_000);
    expect(t.helper().count("picture")).toBe(pictures);
    await t.press("resume");
    expect(t.helper().count("record")).toBe(2);
    expect(t.helper().heard.filter((r) => r.op === "record").at(-1)).toMatchObject({ surface: WINDOW_CHOICE.surface });
    expect(t.brackets.pause).toHaveBeenLastCalledWith(false);
    expect(t.signals.at(-1)).toBe(true);
    await t.step(click("Save", 1000), 2000);
    const taught = await done(t);
    // 4 s before the pause, then 1 s into the next stretch
    expect(taught.recording.steps.map((s: any) => s.at)).toEqual([1500, 3500, 5000]);
    expect(taught.recording.steps.map((s: any) => s.on.name)).toEqual(["Month", "Export CSV", "Save"]);
    expect(taught.recording.durationMs).toBeGreaterThanOrEqual(5000);
    expect(taught.recording.durationMs).toBeLessThan(15_000);
  });

  it("keeps the box's step that comes as it pauses, and drops what comes after", async () => {
    const t = await recording();
    t.script.hold.add("unrecord");
    await t.press("pause");
    await t.step({ kind: "fill", at: 3900, on: { name: "Month" }, text: "December" });
    t.helper().release("unrecord");
    await t.flush();
    await t.step(click("Late", 3950));
    expect(t.shows()).toMatchObject({ count: 3, line: "Paused" });
    await t.press("resume");
    expect(t.shows().line).toBe("Type “December” in Month");
  });

  it("waits for the stretch before to end before recording again", async () => {
    const t = await recording();
    t.script.hold.add("unrecord");
    await t.press("pause");
    await t.press("resume");
    expect(t.helper().count("record")).toBe(1);
    t.helper().release("unrecord");
    await t.flush();
    expect(t.helper().count("record")).toBe(2);
    // paused again before it could start: nothing is recorded
    const u = await recording();
    u.script.hold.add("unrecord");
    await u.press("pause");
    await u.press("resume");
    await u.press("pause");
    u.helper().release("unrecord");
    u.helper().release("unrecord");
    await u.flush();
    expect(u.helper().count("record")).toBe(1);
    expect(u.shows().mode).toBe("paused");
  });

  it("takes back the last step, note or thing said, with its picture, as often as they like", async () => {
    const t = await recording();
    await t.press("note-open");
    await t.press("note", { text: "a note" });
    t.ears.at(-1)!.say({ type: "final", text: "a thing said" });
    await t.flush();
    expect(t.shows().count).toBe(4);
    for (const count of [3, 2, 1, 0, 0]) {
      await t.press("undo");
      expect(t.shows().count).toBe(count);
    }
    expect(t.shows()).toMatchObject({ line: "Do the task as you always do", canImportant: false });
    await t.step(click("Month", 5000), 500);
    const taught = await done(t);
    expect(taught.recording.steps.map((s: any) => s.on.name)).toEqual(["Month"]);
    expect(Object.keys(taught.images)).toHaveLength(1);
  });

  it("marks the last thing they did as the part that matters, and takes it off again", async () => {
    const t = await recording();
    await t.press("note-open");
    await t.press("note", { text: "after it" });
    await t.press("important");
    expect(t.shows()).toMatchObject({ important: true, canImportant: true });
    await t.press("important");
    expect(t.shows().important).toBe(false);
    await t.press("important");
    const taught = await done(t);
    expect(taught.recording.steps.map((s: any) => s.important)).toEqual([undefined, true, undefined]);
  });

  it("gives the bar the keys only while its note or question is open", async () => {
    const t = await recording();
    const bar = t.bar();
    expect(bar.options.focusable).toBe(false);
    expect(bar.setFocusable).not.toHaveBeenCalled();
    await t.press("note-open");
    expect(t.shows().noting).toBe(true);
    expect(bar.setFocusable).toHaveBeenLastCalledWith(true);
    expect(bar.focus).toHaveBeenCalled();
    await t.press("note-close");
    expect(t.shows().noting).toBe(false);
    expect(bar.setFocusable).toHaveBeenLastCalledWith(false);
    expect(bar.blur).toHaveBeenCalled();
    await t.press("close");
    expect(bar.setFocusable).toHaveBeenLastCalledWith(true);
    await t.press("keep");
    expect(bar.setFocusable).toHaveBeenLastCalledWith(false);
    await t.press("note", { text: "not open" });
    expect(t.shows().count).toBe(2);
  });

  it("adds a note still being typed when Done is pressed", async () => {
    const t = await recording();
    await t.press("note-open");
    const taught = await done(t, { text: "Only weekdays" });
    expect(taught.recording.steps.at(-1)).toMatchObject({ kind: "note", text: "Only weekdays" });
  });

  it("asks before throwing away what was recorded, then keeps nothing at all", async () => {
    const t = await recording();
    await t.press("discard");
    expect(t.bar().isDestroyed()).toBe(false);
    await t.press("close");
    expect(t.shows()).toMatchObject({ asking: true, count: 2, mode: "recording" });
    await t.press("keep");
    expect(t.shows().asking).toBe(false);
    await t.press("close");
    await t.press("discard");
    expect(t.bar().isDestroyed()).toBe(true);
    expect(t.sent()).toEqual([["teach:over", {}]]);
    expect(await t.take()).toBeNull();
    expect(t.helper().ops()).toContain("unrecord");
    expect(t.ears.every((e) => e.ended)).toBe(true);
    expect(t.signals.at(-1)).toBe(false);
    expect(t.visible()).toBe(true);
    expect(t.teach.on()).toBe(false);
    expect(t.noted.at(-1)).toMatchObject({ what: "saw", text: "Threw away a task you recorded" });
    // and whatever was on its way is dropped
    await t.step(click("Late", 9000), 1000);
    expect(t.sent()).toHaveLength(1);
  });

  it("just closes when nothing was recorded, and says so on Done too", async () => {
    const closed = app();
    await closed.start();
    await closed.press("close");
    expect(closed.bar().isDestroyed()).toBe(true);
    expect(closed.sent()).toEqual([["teach:over", {}]]);
    const nothing = app();
    await nothing.start();
    await nothing.press("done");
    expect(nothing.sent()).toEqual([["teach:over", { why: "Nothing was recorded" }]]);
    expect(await nothing.take()).toBeNull();
  });

  it("lets only known things through from the bar, and only from its own page", async () => {
    const t = await recording();
    for (const bad of [null, "done", { type: "launch" }, { type: "note", text: "  " }, { type: "note", text: 7 }, { type: "note", text: "x".repeat(1001) }, { type: "done", text: {} }]) t.ipc.emit("teach-bar:command", t.from(t.bar().webContents), bad);
    await t.flush();
    const stranger = new t.bars.Win({ x: 0, y: 0, width: 1, height: 1 });
    t.ipc.emit("teach-bar:command", t.from(stranger.webContents), { type: "done" });
    t.ipc.emit("teach-bar:command", t.from(t.main.webContents), { type: "done" });
    t.ipc.emit("teach-bar:command", { sender: t.bars.made[0].webContents, senderFrame: { url: "file:///elsewhere.html" } }, { type: "done" });
    await t.flush();
    expect(t.sent()).toEqual([]);
    expect(t.bars.made[0].isDestroyed()).toBe(false);
  });
});

describe("teaching a task on this Mac: voice notes", () => {
  const audio = (t: ReturnType<typeof setup>, bytes = 3200) => t.handlers.get("teach-bar:audio")!(t.from(t.bar().webContents), new Uint8Array(bytes).buffer);

  it("records what's said as steps, shows the words as they come, and takes sound only from the bar", async () => {
    const t = await recording();
    expect(t.shows()).toMatchObject({ mic: "on", listen: true, speaking: false });
    expect(await audio(t)).toBe(true);
    expect(t.ears.at(-1)!.written[0]).toHaveLength(3200);
    expect(await t.handlers.get("teach-bar:audio")!(t.from(t.main.webContents), new Uint8Array(3200).buffer)).toBe(false);
    t.ears.at(-1)!.say({ type: "partial", text: "Always use" });
    await t.flush();
    expect(t.shows()).toMatchObject({ line: "Always use", speaking: true, count: 2 });
    t.ears.at(-1)!.say({ type: "partial", text: "Always use last month, and when it's done save it where all of the other ones are kept, please" });
    await t.flush();
    expect(t.shows().line).toMatch(/^….*kept, please$/);
    t.ears.at(-1)!.say({ type: "final", text: "Always use last month" });
    await t.flush();
    expect(t.shows()).toMatchObject({ line: "“Always use last month”", speaking: false, count: 3 });
    const taught = await done(t);
    expect(taught.recording.steps.at(-1)).toMatchObject({ kind: "say", text: "Always use last month" });
    expect(t.ears.at(-1)!.ended).toBe(true);
    expect(await audio(t)).toBe(false);
  });

  it("is off when it's switched off or paused, and keeps a sentence that was still being said", async () => {
    const t = await recording();
    t.ears[0]!.say({ type: "partial", text: "save it" });
    await t.flush();
    await t.press("mic");
    expect(t.shows()).toMatchObject({ mic: "off", listen: false, count: 3 });
    expect(t.ears[0]!.ended).toBe(true);
    expect(await audio(t)).toBe(false);
    await t.press("mic");
    expect(t.shows()).toMatchObject({ mic: "on", listen: true });
    expect(t.ears).toHaveLength(2);
    t.ears[1]!.say({ type: "partial", text: "in the folder" });
    await t.flush();
    await t.press("pause");
    expect(t.ears[1]!.ended).toBe(true);
    expect(t.shows()).toMatchObject({ mic: "on", listen: false, count: 4 });
    await t.press("resume");
    expect(t.ears).toHaveLength(3);
    const taught = await done(t);
    expect(taught.recording.steps.filter((s: any) => s.kind === "say").map((s: any) => s.text)).toEqual(["save it", "in the folder"]);
  });

  it("hears nothing while the bar says Not recorded, whatever is said there and however late it's told", async () => {
    const t = await recording();
    const elsewhere = () => (t.helper().event("front", { shared: false }), t.flush());
    const back = () => (t.helper().event("front", { shared: true, app: { name: "Safari" }, pid: 4 }), t.flush());
    // half said as they leave: that much was while it was recorded
    t.ears[0]!.say({ type: "partial", text: "always the last month" });
    await elsewhere();
    expect(t.shows()).toMatchObject({ line: "Not recorded", listen: false, mic: "on", count: 3 });
    expect(t.ears[0]!.ended).toBe(true);
    t.ears[0]!.say({ type: "final", text: "the code is on the fridge" });
    // a click told late, or a page changing its title behind the other app, isn't them being back
    await t.step(click("Export CSV", 9000));
    t.helper().event("window", { app: { name: "Safari" }, window: { id: 7, title: "Monthly sales (2)" } });
    await t.flush();
    expect(t.shows()).toMatchObject({ line: "Not recorded", listen: false });
    expect(t.ears).toHaveLength(1);
    // nor does the microphone's own button open it there
    await t.press("mic");
    await t.press("mic");
    expect(t.shows()).toMatchObject({ mic: "on", listen: false });
    await back();
    expect(t.shows()).toMatchObject({ listen: true });
    t.ears.at(-1)!.say({ type: "final", text: "then save it" });
    const { recording: kept } = await done(t);
    expect(kept.steps.filter((s: any) => s.kind === "say").map((s: any) => s.text)).toEqual(["always the last month", "then save it"]);
    expect(JSON.stringify(kept)).not.toContain("fridge");
  });

  it("asks what's in front as it begins and carries on: another app there isn't heard either", async () => {
    const notes = { app: "com.apple.Notes", pid: 9, window: 12 };
    const t = app();
    t.world.windows.push({ id: 12, pid: 9, app: notes.app, name: "Notes", title: "Shopping", frame: { x: 0, y: 0, width: 400, height: 300 }, layer: 0, private: false });
    t.world.front = notes;
    await t.start();
    await t.flush(500);
    expect(t.shows()).toMatchObject({ line: "Not recorded", listen: false, mic: "on" });
    expect(t.ears).toHaveLength(0);
    t.helper().event("front", { shared: true, app: { name: "Safari" }, pid: 4 });
    await t.flush();
    expect(t.ears).toHaveLength(1);
    // paused in the recorded window, carried on from the other
    await t.press("pause");
    await t.press("resume");
    await t.flush(500);
    expect(t.shows()).toMatchObject({ line: "Not recorded", listen: false });
    expect(t.ears).toHaveLength(1);
  });

  it("another window of the same app isn't the recorded one: not while recording, nor as it begins or carries on", async () => {
    const other = { app: "com.apple.Safari", pid: 4, window: 8 };
    const withTwo = () => {
      const t = app();
      t.world.windows.push({ ...t.world.windows[0], id: 8, title: "", private: true });
      const taught = { ...t.world.front };
      // as bubble-eyes tells it: the window, not only its app
      const go = (to: typeof other) => { t.world.front = to; t.helper()?.event("front", to.window === 7 ? { shared: true, app: { name: "Safari" }, pid: 4 } : { shared: false }); return t.flush(); };
      return { t, taught: taught as typeof other, go };
    };
    // gone there while it records, and back
    const { t, taught, go } = withTwo();
    await t.start();
    await t.flush(500);
    expect(t.shows().listen).toBe(true);
    await go(other);
    expect(t.shows()).toMatchObject({ line: "Not recorded", listen: false });
    t.ears.at(-1)!.say({ type: "final", text: "the code is on the fridge" });
    await go(taught);
    expect(t.shows().listen).toBe(true);
    // paused, carried on in the other one, then back: it doesn't stay on Not recorded
    await t.press("pause");
    t.world.front = other;
    await t.press("resume");
    await t.flush(500);
    expect(t.shows()).toMatchObject({ line: "Not recorded", listen: false });
    await go(taught);
    expect(t.shows().listen).toBe(true);
    t.ears.at(-1)!.say({ type: "final", text: "then save it" });
    const { recording: kept } = await done(t);
    expect(kept.steps.filter((s: any) => s.kind === "say").map((s: any) => s.text)).toEqual(["then save it"]);
    // begun with the other one in front
    const b = withTwo();
    b.t.world.front = other;
    await b.t.start();
    await b.t.flush(500);
    expect(b.t.shows()).toMatchObject({ line: "Not recorded", listen: false });
    await b.go(b.taught);
    expect(b.t.shows().listen).toBe(true);
  });

  it("on a whole screen, counts what's on it: not another screen's window, nor a private one", async () => {
    for (const [change, line] of [[{}, "Do the task as you always do"], [{ private: true, title: "" }, "Not recorded"], [{ frame: { x: -5000, y: 0, width: 800, height: 600 } }, "Not recorded"]] as const) {
      const t = app({ choice: DISPLAY_CHOICE });
      const screen = t.screen.getAllDisplays().find((d: any) => String(d.id) === "2")!.bounds;
      Object.assign(t.world.windows[0], { frame: { x: screen.x + 100, y: screen.y + 100, width: 600, height: 400 }, ...change });
      await t.start();
      await t.flush(500);
      expect(t.shows().line, JSON.stringify(change)).toBe(line);
    }
    // Bubble AI's own window has only just gone: they haven't gone anywhere
    const own = app();
    own.world.front = { app: "test.bubble", pid: 42 };
    await own.start();
    await own.flush(500);
    expect(own.shows()).toMatchObject({ line: "Do the task as you always do", listen: true });
  });

  it("stays in sight above what they point at for something else, and hears nothing till that's over", async () => {
    const t = await recording();
    t.ears[0]!.say({ type: "partial", text: "always the last month" });
    t.teach.pointing(true);
    await t.flush();
    expect(t.bar().setAlwaysOnTop).toHaveBeenLastCalledWith(true, "screen-saver", 1);
    expect(t.brackets.raise).toHaveBeenLastCalledWith(true);
    // still recording, and the bar says the last step, not that it isn't
    expect(t.shows()).toMatchObject({ mode: "recording", listen: false, mic: "on", count: 3 });
    expect(t.shows().line).not.toBe("Not recorded");
    t.ears[0]!.say({ type: "final", text: "ask Nova about this chart" });
    await t.press("pause");
    await t.press("resume");
    await t.flush(500);
    expect(t.shows().listen).toBe(false);
    expect(t.ears).toHaveLength(1);
    t.teach.pointing(false);
    await t.flush();
    expect(t.bar().setAlwaysOnTop).toHaveBeenLastCalledWith(true, "status", 0);
    expect(t.brackets.raise).toHaveBeenLastCalledWith(false);
    expect(t.shows().listen).toBe(true);
    expect(JSON.stringify((await done(t)).recording)).not.toContain("Nova");
    // one that begins to show while they point is above it from the start
    const late = app();
    late.teach.pointing(true);
    await late.start();
    expect(late.bar().setAlwaysOnTop).toHaveBeenLastCalledWith(true, "screen-saver", 1);
  });

  it("goes on without the voice when listening fails halfway, and tries again when asked", async () => {
    const t = await recording();
    t.ears[0]!.say({ type: "partial", text: "and then" });
    t.ears[0]!.say({ type: "error", code: "recognition", message: "stopped" });
    await t.flush();
    expect(t.shows()).toMatchObject({ mic: "failed", listen: false, mode: "recording", count: 3, line: "“and then”" });
    await t.press("mic");
    expect(t.shows()).toMatchObject({ mic: "on", listen: true });
    await t.press("mic-failed");
    expect(t.shows()).toMatchObject({ mic: "failed", listen: false });
    // one that can't even start leaves the recording going
    const u = app();
    u.spawn.mockImplementation(() => {
      throw new Error("can't run");
    });
    await u.start();
    expect(u.shows()).toMatchObject({ mic: "failed", listen: false, mode: "recording" });
  });

  it("has no button where it can't ever work, and an off one that asks macOS where it isn't allowed", async () => {
    const none = await recording({ listen: false });
    expect(none.shows()).toMatchObject({ mic: null, listen: false });
    await none.press("mic");
    expect(none.shows().mic).toBeNull();
    expect(none.ears).toHaveLength(0);

    const no = await recording({ microphone: "denied" });
    expect(no.shows()).toMatchObject({ mic: "blocked", listen: false });
    expect(no.ears).toHaveLength(0);
    await no.press("mic");
    expect(no.microphone.openSettings).toHaveBeenCalled();
    expect(no.shows().mic).toBe("blocked");

    // macOS asks, and they say no: the mic is off and the recording goes on
    const refused = app({ microphone: "not-determined" });
    refused.microphone.ask.mockImplementationOnce(async () => {
      refused.microphone.status.mockReturnValue("denied");
    });
    await refused.start();
    expect(refused.shows()).toMatchObject({ mic: "blocked", mode: "recording" });
  });
});

describe("teaching a task on this Mac: every way it ends", () => {
  /** Ending it any way but Done or thrown away: stopped at once, offered with why, and never carried on. */
  async function offered(t: ReturnType<typeof setup>, why: string) {
    await t.flush();
    expect(t.shows()).toMatchObject({ mode: "offer", line: why, count: 2, listen: false, noting: false, asking: false });
    expect(t.helper().ops()).toContain("unrecord");
    expect(t.brackets.hide).toHaveBeenCalled();
    expect(t.signals.at(-1)).toBe(false);
    expect(t.ears.every((e) => e.ended)).toBe(true);
    expect(t.teach.on()).toBe(false);
    expect(t.teach.menu()).toEqual([]);
    expect(t.sent()).toEqual([]);
    const records = t.helper().count("record");
    for (const type of ["pause", "resume", "undo", "important", "note-open", "mic", "close"]) await t.press(type);
    await t.step(click("Late", 9000));
    expect(t.shows()).toMatchObject({ mode: "offer", count: 2 });
    expect(t.helper().count("record")).toBe(records);
  }

  it("ends on its own Stop: the menu bar, the page, a lock, sleep and another user", async () => {
    const menu = await recording();
    const items = menu.teach.menu();
    expect(items).toEqual([{ label: "Stop Recording", click: expect.any(Function) }, { type: "separator" }]);
    items[0].click();
    await offered(menu, "Stopped");

    const page = await recording();
    await page.call("teach:stop");
    await offered(page, "Stopped");

    for (const [event, why] of [["lock-screen", STOPPED.lock], ["suspend", STOPPED.sleep], ["user-did-resign-active", STOPPED.user]] as const) {
      const t = await recording();
      t.powerMonitor.emit(event);
      await offered(t, why);
    }
  });

  it("says nothing about their own Stop when there's nothing in it", async () => {
    const t = app();
    await t.start();
    await t.flush(2000);
    await t.call("teach:stop");
    await t.flush(100);
    expect(t.sent()).toEqual([["teach:over", {}]]);
  });

  it("says a lock ended it, also when sharing's own end comes right after", async () => {
    const t = await recording();
    t.powerMonitor.emit("lock-screen");
    // work.cjs hears the same lock and ends whatever records, without a word
    t.teach.stop();
    await offered(t, STOPPED.lock);
  });

  it("waits for a window that's put away, and carries on when it's back", async () => {
    const t = await recording();
    t.helper().event("gone", { window: 7, why: "hidden" });
    await t.flush(100);
    expect(t.shows()).toMatchObject({ mode: "recording", line: "Not recorded" });
    expect(t.teach.on()).toBe(true);
    t.helper().event("window", { app: { name: "Safari" }, window: { id: 7, title: "Monthly sales" } });
    await t.step(click("Back again", 9000));
    expect(t.shows()).toMatchObject({ mode: "recording", count: 3, line: "Click Back again" });
  });

  it("ends when what's recorded closes, quits or turns private, or the helper gives up", async () => {
    for (const [say, why] of [
      [(t: ReturnType<typeof setup>) => t.helper().event("gone", { window: 7, why: "closed" }), STOPPED.closed],
      [(t) => t.helper().event("gone", { window: 7, why: "quit" }), "Stopped when Safari quit"],
      [(t) => t.lost("private"), "Stopped when the window turned private"],
      [(t) => t.lost(), STOPPED.closed],
    ] as const) {
      const t = await recording();
      // another window going is nothing to this one
      t.helper().event("gone", { window: 9, why: "closed" });
      await t.flush();
      expect(t.shows().mode).toBe("recording");
      say(t);
      await offered(t, why);
    }
    // a helper that keeps dying gives up (eyes.cjs says gone, why: "stopped")
    const dead = await recording();
    for (let i = 0; i < 4; i++) {
      dead.helper().die();
      await dead.flush(10);
    }
    await dead.flush();
    expect(dead.shows()).toMatchObject({ mode: "offer", line: STOPPED.helper });
  });

  it("ends when the screen it records is unplugged", async () => {
    const t = app({ choice: DISPLAY_CHOICE });
    await t.start();
    await t.flush(2000);
    await t.step(click("Month", 1500));
    t.screen.emit("display-removed", {}, { id: 1 });
    await t.flush();
    expect(t.shows().mode).toBe("recording");
    t.screen.emit("display-removed", {}, { id: 2 });
    await t.flush();
    expect(t.shows()).toMatchObject({ mode: "offer", line: "Stopped when that screen was unplugged" });
  });

  it("brings its bar back when macOS hides the app, and pauses when it can't", async () => {
    const t = await recording();
    vi.useFakeTimers();
    try {
      t.bar().emit("hide");
      expect(t.unhide).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(1000);
      expect(t.shows().mode).toBe("recording");
      t.bar().hidden = true;
      // only covered by something
      t.unhide.mockReturnValueOnce(false);
      t.bar().emit("hide");
      await vi.advanceTimersByTimeAsync(1000);
      expect(t.shows().mode).toBe("recording");
      t.bar().emit("hide");
      await vi.advanceTimersByTimeAsync(1000);
      expect(t.shows().mode).toBe("paused");
    } finally {
      vi.useRealTimers();
    }
  });

  it("offers it on a new bar when the bar goes, and lets everything go if that one can't show either", async () => {
    const t = await recording();
    const first = t.bar();
    first.webContents.emit("render-process-gone");
    await t.flush();
    expect(t.bar()).not.toBe(first);
    expect(t.shows()).toMatchObject({ mode: "offer", line: STOPPED.bar, count: 2 });
    expect(t.teach.on()).toBe(false);
    t.bar().destroy();
    await t.flush();
    expect(t.sent()).toEqual([["teach:over", { why: STOPPED.bar }]]);
    expect(await t.take()).toBeNull();
  });

  it("ends a recording whose bar can't be shown, trying once more for the offer", async () => {
    let broken = true;
    const t = app({ broken: () => broken });
    await t.start();
    // nothing was recorded, so there's nothing to offer
    expect(t.bars.made).toHaveLength(1);
    expect(t.sent()).toEqual([["teach:over", { why: STOPPED.bar }]]);
    expect(t.teach.on()).toBe(false);
    expect(t.signals.at(-1)).toBe(false);
    // with steps in it the offer gets one more bar, and when that can't show either, everything is let go
    broken = false;
    const u = await recording({ broken: () => broken });
    broken = true;
    u.bar().destroy();
    await u.flush();
    expect(u.bars.made).toHaveLength(2);
    expect(u.sent()).toEqual([["teach:over", { why: STOPPED.bar }]]);
    expect(u.teach.on()).toBe(false);
    expect(await u.take()).toBeNull();
  });

  it("stops by itself at 500 steps, the most core takes, and says so", async () => {
    const t = app();
    await t.start();
    for (let i = 0; i < MAX_TAUGHT_STEPS - 1; i++) t.helper().event("step", { step: click(`Button ${i}`, i + 1) });
    await t.flush();
    expect(t.shows()).toMatchObject({ mode: "recording", count: MAX_TAUGHT_STEPS - 1 });
    await t.step(click("Last", 600));
    expect(t.shows()).toMatchObject({ mode: "offer", line: "That's 500 steps, the most it can hold", count: MAX_TAUGHT_STEPS });
    expect(t.helper().ops()).toContain("unrecord");
    await t.press("use");
    const taught = (await t.take()) as any;
    expect(taught.recording.steps).toHaveLength(MAX_TAUGHT_STEPS);
    expect(Recording.parse(taught.recording).steps).toHaveLength(MAX_TAUGHT_STEPS);
  });

  it("stops by itself at 500 when the words are spoken", async () => {
    const t = app();
    await t.start();
    for (let i = 0; i < MAX_TAUGHT_STEPS - 1; i++) t.helper().event("step", { step: click(`Button ${i}`, i + 1) });
    await t.flush();
    t.ears[0]!.say({ type: "final", text: "the last one" });
    await t.flush();
    expect(t.shows()).toMatchObject({ mode: "offer", line: STOPPED.full, count: MAX_TAUGHT_STEPS });
  });

  it("with no steps it closes and says so, whatever stopped it", async () => {
    const t = app();
    await t.start();
    t.powerMonitor.emit("lock-screen");
    await t.flush();
    expect(t.bar().isDestroyed()).toBe(true);
    expect(t.sent()).toEqual([["teach:over", { why: STOPPED.lock }]]);
    expect(t.visible()).toBe(true);
    expect(await t.take()).toBeNull();
  });

  it("hands over what's offered on Use, or throws it away", async () => {
    const use = await recording();
    use.powerMonitor.emit("lock-screen");
    await use.flush();
    await use.press("use");
    expect(use.sent()).toEqual([["teach:done"]]);
    expect(((await use.take()) as any).recording.steps).toHaveLength(2);
    expect(use.bar().isDestroyed()).toBe(true);

    const thrown = await recording();
    thrown.powerMonitor.emit("lock-screen");
    await thrown.flush();
    await thrown.press("discard");
    expect(thrown.sent()).toEqual([["teach:over", {}]]);
    expect(await thrown.take()).toBeNull();
    // and the next one starts clean
    expect(await thrown.start()).toEqual({ id: 2 });
  });

  it("says nothing new while an offer is waiting for its answer", async () => {
    const t = await recording();
    await t.call("teach:stop");
    await t.flush();
    expect(await t.start()).toEqual({ why: "You're already showing a task" });
    t.powerMonitor.emit("lock-screen");
    await t.call("teach:stop");
    await t.flush();
    expect(t.shows()).toMatchObject({ mode: "offer", line: "Stopped" });
  });

  it("keeps the box's step that comes as it's stopped or done", async () => {
    for (const end of [(t: ReturnType<typeof setup>) => t.press("done"), (t: ReturnType<typeof setup>) => t.call("teach:stop").then(() => t.flush())]) {
      const t = await recording();
      t.script.hold.add("unrecord");
      await end(t);
      expect(t.shows().mode).toBe("ending");
      await t.press("done");
      expect(t.sent()).toEqual([]);
      await t.step({ kind: "fill", at: 3900, on: { name: "Month" }, text: "December" });
      t.helper().release("unrecord");
      await t.flush();
      await t.step(click("Late", 3950));
      if (t.shows()?.mode === "offer") await t.press("use");
      const taught = (await t.take()) as any;
      expect(taught.recording.steps.map((s: any) => s.on.name)).toEqual(["Month", "Export CSV", "Month"]);
    }
  });

  it("drops everything when the app quits", async () => {
    const t = await recording();
    await t.press("done");
    t.teach.quit();
    expect(await t.take()).toBeNull();
    const u = await recording();
    u.teach.quit();
    expect(u.noted.at(-1)).toMatchObject({ text: "Stopped recording the task you were showing" });
    expect(u.bar().isDestroyed()).toBe(true);
    expect(u.helper().ops()).toContain("unrecord");
    expect(u.ears.every((e) => e.ended)).toBe(true);
    expect(u.sent()).toEqual([["teach:over", {}]]);
    expect(await u.take()).toBeNull();
    expect(u.signals.at(-1)).toBe(false);
    expect(u.teach.on()).toBe(false);
    // a quit can still be called off: the page is told why, and the app whether its window was put away for it
    const v = await recording();
    expect(v.teach.quit("Stopped when Bubble AI was quitting")).toBe(true);
    expect(v.sent()).toEqual([["teach:over", { why: "Stopped when Bubble AI was quitting" }]]);
    expect(v.teach.quit("again")).toBe(false);
  });

  it("notes what was recorded in the list, never anything from inside a window", async () => {
    const t = await recording();
    await done(t);
    expect(t.noted.map((n) => [n.what, n.app, n.text])).toEqual([
      ["saw", "Safari", "Started recording a task you're showing"],
      ["saw", "Safari", "Finished recording a task you showed"],
    ]);
    expect(t.privacy.entries().map((e: any) => e.how)).toEqual(["Teach a task", "Teach a task"]);
  });

  it("tells the app when the menu and on() may have changed", async () => {
    const t = app();
    await t.start();
    expect(t.changed).toHaveBeenCalled();
    t.changed.mockClear();
    await t.press("pause");
    expect(t.changed).toHaveBeenCalled();
    expect(t.teach.on()).toBe(true);
    expect(t.teach.menu()).toHaveLength(2);
  });
});
