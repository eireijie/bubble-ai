import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ScreenPick, TaughtStep, TaughtStepShape, screenUrl } from "@bubble-ai/core";

const require = createRequire(import.meta.url);
const { createEyes, eyesPath, TIMEOUTS } = require("../src/eyes.cjs");

const RECT = { x: 10, y: 20, width: 300, height: 40 };
const NOTES = { name: "Notes", id: "com.example.notes" };
const WINDOW = { id: 3, title: "Draft", frame: RECT };

/** What the real helper would say, when a test says nothing else. */
const SAYS: Record<string, (r: any) => object> = {
  status: () => ({ accessibility: true, screen: true, keys: false, reading: "fast" }),
  windows: () => ({ windows: [] }),
  person: () => ({ front: { app: "com.example.notes", pid: 7, window: 3 }, idle: 4.5 }),
  text: () => ({ text: "", app: NOTES, window: WINDOW }),
  at: (r) => ({ app: NOTES, window: WINDOW, element: { role: "button", name: `Button at ${r.x}`, path: [], can: ["press"], frame: RECT }, sure: 1, up: 0 }),
  record: () => ({ keys: true }),
};
interface Script { mute: Set<string>; says: Record<string, (r: any) => object> }

/** The helper's process: hears requests and answers them, unless the test keeps it quiet about that op. */
class Helper extends EventEmitter {
  heard: any[] = [];
  stdout = Object.assign(new EventEmitter(), { setEncoding: vi.fn() });
  stderr = new EventEmitter();
  kill = vi.fn();
  stdin = Object.assign(new EventEmitter(), {
    end: vi.fn(),
    write: (line: string) => {
      const request = JSON.parse(line);
      this.heard.push(request);
      if (!this.script.mute.has(request.op)) queueMicrotask(() => this.answer(request));
      return true;
    },
  });
  constructor(readonly script: Script) { super(); }
  answer(request: any) {
    this.say({ ok: true, ...(this.script.says[request.op] ?? SAYS[request.op])?.(request), id: request.id });
  }
  say(message: object) { this.stdout.emit("data", Buffer.from(`${JSON.stringify(message)}\n`)); }
  event(event: string, more: object = {}) { this.say({ event, ...more }); }
  die() { this.emit("exit", 1); }
  ops() { return this.heard.map((r) => r.op); }
  last(op: string) { return this.heard.filter((r) => r.op === op).at(-1); }
}
function setup(more: object = {}) {
  const script: Script = { mute: new Set(), says: {} };
  const helpers: Helper[] = [];
  const logs: string[] = [];
  let time = 1_000;
  const spawn = vi.fn(() => { const h = new Helper(script); helpers.push(h); return h; });
  const rules = vi.fn(() => ({ secret: ["com.example.secret"], private: ["com.example.diary"], own: [42], avoid: ["bubble.local"] }));
  const eyes = createEyes({ helper: "/app/bubble-eyes", rules, spawn, log: (line: string) => logs.push(line), now: () => time, ...more });
  return { eyes, helpers, script, spawn, rules, logs, later: (ms: number) => { time += ms; } };
}
const DISPLAY = { kind: "display", id: "1" };
const KNOWN = { role: "text", name: "Total due", path: ["list Orders"], before: ["a1", "b2"], after: ["c3"], frame: RECT, alone: true };
/** Everything told, by event name. */
function listening(eyes: any) {
  const all: [string, any][] = [];
  for (const name of ["front", "window", "changed", "pressed", "moved", "scrolled", "asked", "gone", "step", "restarted"]) eyes.on(name, (e: any) => all.push([name, e]));
  return all;
}
afterEach(() => vi.useRealTimers());

describe("the bridge to bubble-eyes", () => {
  it("tells it what is never read before anything else, and again after it dies", async () => {
    const { eyes, helpers, rules } = setup();
    expect(await eyes.windows()).toEqual({ ok: true, windows: [] });
    expect(helpers[0].ops()).toEqual(["rules", "windows"]);
    expect(helpers[0].heard[0]).toMatchObject({ secret: ["com.example.secret"], private: ["com.example.diary"], own: [42], avoid: ["bubble.local"] });
    helpers[0].die();
    expect(helpers).toHaveLength(1);
    await eyes.person();
    expect(helpers[1].ops()).toEqual(["rules", "person"]);
    expect(rules).toHaveBeenCalledTimes(2);
  });

  it("starts one helper for many requests at once, the rules ahead of them all, with ids of its own", async () => {
    const { eyes, helpers, spawn } = setup();
    const [status, ...answers] = await Promise.all([eyes.status(), eyes.windows(), eyes.person(), eyes.text(), eyes.at({ x: 1, y: 2 })]);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(helpers[0].ops()).toEqual(["rules", "status", "windows", "person", "text", "at"]);
    expect(new Set(helpers[0].heard.map((r) => r.id)).size).toBe(6);
    expect(status).toEqual({ accessibility: true, screen: true, keys: false, reading: "fast" });
    expect(answers[1]).toEqual({ ok: true, idle: 4.5, front: { app: "com.example.notes", pid: 7, window: 3 } });
    expect(answers[2]).toEqual({ ok: true, text: "", app: NOTES, window: WINDOW });
    expect(answers.every((a) => a.ok)).toBe(true);
  });

  it("asks each thing the way the protocol has it, and hands back each answer's fields", async () => {
    const { eyes, helpers, script } = setup();
    script.says.region = () => ({ text: "words", readBy: "app", elements: [{ role: "text", name: "words", frame: RECT }], windows: [{ id: 3, pid: 7, app: "com.example.notes", name: "Notes", title: "Draft", frame: RECT, layer: 0, private: false }], cut: true, covered: true });
    script.says.picture = () => ({ image: "aGk=", width: 600, height: 80, scale: 2, rect: RECT, blanked: 1 });
    script.says.read = () => ({ text: "hi", lines: [{ text: "hi", frame: RECT, sure: 0.9 }], rect: RECT, blanked: 0, reading: "accurate" });
    expect(await eyes.region(RECT, { window: 3 })).toEqual({ ok: true, text: "words", readBy: "app", elements: [{ role: "text", name: "words", frame: RECT }], windows: [{ id: 3, pid: 7, app: "com.example.notes", name: "Notes", title: "Draft", frame: RECT, layer: 0, private: false }], cut: true, covered: true });
    expect(await eyes.picture({ window: 3, max: 1200, quality: 0.6 })).toEqual({ ok: true, image: "aGk=", width: 600, height: 80, scale: 2, rect: RECT, blanked: 1 });
    expect(await eyes.read({ display: "1" })).toEqual({ ok: true, text: "hi", lines: [{ text: "hi", frame: RECT, sure: 0.9 }], rect: RECT, blanked: 0, reading: "accurate" });
    await eyes.read({ rect: RECT });
    // a part of a window or screen, kept inside it
    await eyes.picture({ window: 3, part: { x: 0.25, y: 0.5, width: 0.5, height: 0.25 } });
    await eyes.read({ display: 1, part: { x: -0.5, y: 0.75, width: 1, height: 1 } });
    await eyes.at({ x: -5.5, y: 6 }, { up: 99 });
    expect(await eyes.watch({ ...DISPLAY, name: "Built-in", extra: 1 })).toEqual({ ok: true });
    expect(await eyes.record({ kind: "window", id: 3, app: "com.example.notes" })).toEqual({ ok: true, keys: true });
    expect(await eyes.unwatch()).toEqual({ ok: true });
    expect(await eyes.unrecord()).toEqual({ ok: true });
    expect(helpers[0].heard.slice(1).map(({ id, ...r }) => r)).toEqual([
      { op: "region", rect: RECT, window: 3 },
      { op: "picture", window: 3, max: 1200, quality: 0.6 },
      { op: "read", display: 1 },
      { op: "read", rect: RECT },
      { op: "picture", window: 3, part: { x: 0.25, y: 0.5, width: 0.5, height: 0.25 } },
      { op: "read", display: 1, part: { x: 0, y: 0.75, width: 0.5, height: 0.25 } },
      { op: "at", x: -5.5, y: 6, up: 40 },
      { op: "watch", surface: { kind: "display", id: "1", name: "Built-in" } },
      { op: "record", surface: { kind: "window", id: 3, app: "com.example.notes" } },
      { op: "unwatch" },
      { op: "unrecord" },
    ]);
  });

  it("never reaches it with something that isn't a place, a window or a surface", async () => {
    const { eyes, spawn } = setup();
    const wrong = [
      eyes.at({ x: NaN, y: 1 }), eyes.at({ x: 1e9, y: 1 }), eyes.at(undefined), eyes.at({ x: "1", y: 1 }), eyes.at({ x: 1, y: 1 }, { up: -1 }), eyes.at({ x: 1, y: 1 }, { up: 1.5 }),
      eyes.region({ x: 0, y: 0, width: 0, height: 5 }), eyes.region(RECT, { window: -1 }), eyes.region(null),
      eyes.picture({}), eyes.picture(), eyes.picture({ window: 1, rect: RECT }), eyes.picture({ window: 1, max: 1e9 }), eyes.picture({ window: 1, quality: 5 }), eyes.picture({ display: "main" }),
      eyes.read({ rect: { x: 0, y: 0, width: Infinity, height: 1 } }),
      eyes.picture({ rect: RECT, part: { x: 0, y: 0, width: 1, height: 1 } }), eyes.picture({ window: 1, part: { x: 1, y: 0, width: 0.5, height: 1 } }),
      eyes.picture({ window: 1, part: { x: 0, y: 0, width: 0, height: 1 } }), eyes.read({ display: 1, part: { x: 0, y: -1, width: 1, height: 0.5 } }),
      eyes.read({ window: 1, part: { x: NaN, y: 0, width: 1, height: 1 } }), eyes.read({ window: 1, part: "all" }),
      eyes.text({ window: 0 }), eyes.text({ window: "3" }), eyes.text({ app: "" }), eyes.text({ app: 5 }),
      eyes.know(), eyes.know({ window: 3 }), eyes.know({ point: { x: 1, y: 1 } }), eyes.know({ window: 0, rect: RECT }), eyes.know({ window: 3, point: { x: 1, y: 1 }, rect: RECT }), eyes.know({ window: 3, point: { x: 1, y: 1 }, up: -1 }),
      eyes.find(3, []), eyes.find(3), eyes.find(0, [KNOWN]), eyes.find(3, [KNOWN, KNOWN, KNOWN]), eyes.find(3, [KNOWN, { ...KNOWN, frame: null }]), eyes.find(3, [{ ...KNOWN, name: "x".repeat(301) }]),
      eyes.follow(), eyes.follow([0]), eyes.follow([3, "4"]), eyes.follow(Array(51).fill(3)), eyes.asks(), eyes.asks(""), eyes.asks("x".repeat(201)),
      eyes.watch({ kind: "none" }), eyes.watch(null), eyes.record({ kind: "window", id: 0 }), eyes.record({ kind: "display", id: "1; rm" }),
    ];
    for (const answer of await Promise.all(wrong)) expect(answer).toMatchObject({ ok: false, code: "bad" });
    expect(spawn).not.toHaveBeenCalled();
  });

  it("never runs it without the rules", async () => {
    const broken = [() => { throw new Error("no file"); }, () => undefined, () => "everything", () => Promise.resolve({}), () => ({ private: "com.example.diary" }), () => ({ only: 42 }), () => ({ pictures: "never" }), () => ({ banners: "com.example" })];
    for (const rules of broken) {
      const { eyes, spawn } = setup({ rules });
      expect(await eyes.windows()).toMatchObject({ ok: false, code: "failed" });
      expect(spawn).not.toHaveBeenCalled();
    }
    // a plain object will do; an empty `only` (tests: nothing exists) stays empty
    const { eyes, helpers, script } = setup({ rules: { secret: [1, "a"], own: [1.5, 2], only: [], browsers: ["b"], banners: ["c", 4] } });
    await eyes.windows();
    expect(helpers[0].heard[0]).toEqual({ id: 1, op: "rules", secret: ["a"], private: [], own: [2], avoid: [], pictures: "send", only: [], browsers: ["b"], banners: ["c"] });
    // and a helper that can't take them in isn't left running
    helpers[0].die();
    script.says.rules = () => ({ ok: false, code: "failed", error: "No." });
    expect(await eyes.windows()).toMatchObject({ ok: false, code: "failed" });
    expect(helpers[1].kill).toHaveBeenCalledWith("SIGKILL");
  });

  it("takes no picture while pictures stay on this Mac, but still reads them", async () => {
    let pictures = "words";
    const { eyes, helpers, spawn, script } = setup({ rules: () => ({ pictures }) });
    script.says.picture = () => ({ image: "aGk=", width: 1, height: 1, scale: 1, rect: RECT, blanked: 0 });
    script.says.read = () => ({ text: "hi", lines: [], rect: RECT, blanked: 0, reading: "fast" });
    expect(await eyes.picture({ window: 3 })).toEqual({ ok: false, code: "words-only", error: "Pictures stay on this Mac (Words only)." });
    expect(spawn).not.toHaveBeenCalled();
    expect(await eyes.read({ window: 3 })).toMatchObject({ ok: true, text: "hi" });
    expect(helpers[0].heard[0]).toMatchObject({ pictures: "words" });
    pictures = "send";
    expect(await eyes.picture({ window: 3 })).toMatchObject({ ok: true });
    // turned on while one is on its way: it isn't handed on
    script.mute.add("picture");
    const late = eyes.picture({ window: 3 });
    pictures = "words";
    helpers[0].answer(helpers[0].last("picture"));
    expect(await late).toMatchObject({ ok: false, code: "words-only" });
    expect(helpers[0].ops().filter((op) => op === "picture")).toHaveLength(2);
  });

  it("says something is private unless it clearly isn't", async () => {
    const { eyes, helpers, script } = setup();
    script.says.private = (r) => ({ private: r.window === 1 });
    expect(await eyes.isPrivate({ app: "com.example.notes", window: 1 })).toBe(true);
    expect(await eyes.isPrivate({ app: "com.example.notes", window: 2 })).toBe(false);
    expect(await eyes.isPrivate({ app: "com.example.notes" })).toBe(false);
    expect(helpers[0].heard.filter((r) => r.op === "private").map(({ id, ...r }) => r)).toEqual([
      { op: "private", app: "com.example.notes", window: 1 }, { op: "private", app: "com.example.notes", window: 2 }, { op: "private", app: "com.example.notes" },
    ]);
    // anything that isn't a clear answer is yes
    for (const answer of [{}, { private: "no" }, { private: null }, { ok: false, code: "failed", private: false }]) {
      script.says.private = () => answer;
      expect(await eyes.isPrivate({ app: "com.example.notes" })).toBe(true);
    }
    const asked = helpers[0].heard.length;
    for (const bad of [undefined, null, {}, { app: "" }, { app: 5 }, { app: "a".repeat(201) }, { app: "a", window: "1" }, { app: "a", window: 0 }]) expect(await eyes.isPrivate(bad)).toBe(true);
    expect(helpers[0].heard).toHaveLength(asked);
    expect(await createEyes({ helper: null, rules: {} }).isPrivate({ app: "a" })).toBe(true);
    vi.useFakeTimers();
    script.mute.add("private");
    const slow = eyes.isPrivate({ app: "a" });
    await vi.advanceTimersByTimeAsync(TIMEOUTS.private);
    expect(await slow).toBe(true);
  });

  it("starts a helper afresh if it says it was never told what's private", async () => {
    const { eyes, helpers, script } = setup();
    script.says.windows = () => ({ ok: false, code: "no-rules", error: "Not told yet." });
    const told = listening(eyes);
    expect(await eyes.windows()).toEqual({ ok: false, code: "failed", error: "This Mac's helper stopped. Try that again." });
    expect(helpers[0].kill).toHaveBeenCalledWith("SIGKILL");
    delete script.says.windows;
    expect(await eyes.windows()).toMatchObject({ ok: true });
    expect(helpers[1].ops()).toEqual(["rules", "windows"]);
    // watching goes on at once in the new one
    await eyes.watch(DISPLAY);
    script.says.person = () => ({ ok: false, code: "no-rules" });
    expect(await eyes.person()).toMatchObject({ ok: false, code: "failed" });
    expect(helpers[2].ops()).toEqual(["rules", "watch"]);
    await vi.waitFor(() => expect(told).toContainEqual(["restarted", { watching: true, recording: false }]));
  });

  it("takes new rules while it runs, keeps them for later starts, and doesn't start it just for that", async () => {
    const { eyes, helpers, spawn } = setup();
    await eyes.setRules({ private: ["com.example.new"] });
    expect(spawn).not.toHaveBeenCalled();
    await eyes.windows();
    expect(helpers[0].heard[0].private).toEqual(["com.example.new"]);
    await eyes.setRules(() => ({ private: ["com.example.newer"] }));
    expect(helpers[0].last("rules").private).toEqual(["com.example.newer"]);
    helpers[0].die();
    await eyes.windows();
    expect(helpers[1].heard[0].private).toEqual(["com.example.newer"]);
    // rules that can't be read: the running one mustn't carry on with the old ones
    await eyes.setRules(() => { throw new Error("x"); });
    expect(helpers[1].kill).toHaveBeenCalledWith("SIGKILL");
  });

  it("asks about one hover at a time, keeps only the newest waiting, and never holds up a click", async () => {
    const { eyes, helpers, script } = setup();
    script.mute.add("at");
    const first = eyes.at({ x: 1, y: 0 }, { hover: true });
    const second = eyes.at({ x: 2, y: 0 }, { hover: true });
    const third = eyes.at({ x: 3, y: 0 }, { hover: true });
    const click = eyes.at({ x: 9, y: 0 });
    expect(await second).toMatchObject({ ok: false, code: "newer" });
    const asked = () => helpers[0].heard.filter((r) => r.op === "at").map((r) => r.x);
    expect(asked()).toEqual([1, 9]);
    helpers[0].answer(helpers[0].heard[1]);
    expect((await first).element.name).toBe("Button at 1");
    expect(asked()).toEqual([1, 9, 3]);
    helpers[0].answer(helpers[0].last("at"));
    expect((await third).element.name).toBe("Button at 3");
    helpers[0].answer(helpers[0].heard[2]);
    expect((await click).element.name).toBe("Button at 9");
    // nothing in flight now: the next hover goes straight on
    eyes.at({ x: 4, y: 0 }, { hover: true });
    expect(asked()).toEqual([1, 9, 3, 4]);
  });

  it("starts again when it dies while watching or recording, picks both up, and keeps the recording's clock", async () => {
    const { eyes, helpers, later } = setup();
    const told = listening(eyes);
    await eyes.watch({ kind: "window", id: 3, app: "com.example.notes" });
    await eyes.record(DISPLAY);
    later(100);
    helpers[0].event("step", { step: { at: 90, kind: "click", on: { name: "Send" } } });
    later(5_000);
    helpers[0].die();
    expect(helpers[1].ops()).toEqual(["rules", "watch", "record"]);
    expect(helpers[1].last("watch").surface).toEqual({ kind: "window", id: 3, app: "com.example.notes" });
    await vi.waitFor(() => expect(told).toContainEqual(["restarted", { watching: true, recording: true }]));
    helpers[1].event("step", { step: { at: 40, kind: "click", on: { name: "Save" } } });
    // and once more: the clock is still from when they began
    later(1_000);
    helpers[1].die();
    helpers[2].event("step", { step: { at: 10, kind: "click" } });
    expect(told.filter(([name]) => name === "step").map(([, e]) => e.step.at)).toEqual([90, 5_140, 6_110]);
    expect(told.some(([name]) => name === "gone")).toBe(false);
    // once they end it, dying is just dying
    await eyes.unwatch();
    await eyes.unrecord();
    helpers[2].die();
    expect(helpers).toHaveLength(3);
  });

  it("picks up only what it was told it's doing: not a watch that failed, or one a newer call replaced", async () => {
    const { eyes, helpers, script } = setup();
    script.mute.add("watch");
    const lost = eyes.watch(DISPLAY);
    helpers[0].die();
    expect(await lost).toMatchObject({ ok: false, code: "failed" });
    expect(helpers).toHaveLength(1);
    script.mute.clear();
    await Promise.all([eyes.watch({ kind: "window", id: 1, app: "a" }), eyes.watch({ kind: "window", id: 2, app: "a" }), eyes.record(DISPLAY)]);
    helpers[1].die();
    expect(helpers[2].last("watch").surface.id).toBe(2);
    await eyes.unwatch();
    helpers[2].die();
    expect(helpers[3].ops()).toEqual(["rules", "record"]);
  });

  it("doesn't let a late answer undo a newer call", async () => {
    const { eyes, helpers, script } = setup();
    script.says.watch = (r) => (r.surface.id === 1 ? { ok: false, code: "gone", error: "Closed." } : {});
    // the first one's refusal arrives after the second was asked for: it mustn't end that one
    await Promise.all([eyes.watch({ kind: "window", id: 1, app: "a" }), eyes.watch({ kind: "window", id: 2, app: "a" })]);
    expect(helpers[0].ops()).toEqual(["rules", "watch", "watch"]);
    // ended before they were answered: not to be picked up again
    const ended = [eyes.watch(DISPLAY), eyes.unwatch(), eyes.record(DISPLAY), eyes.unrecord()];
    await Promise.all(ended);
    helpers[0].die();
    expect(helpers).toHaveLength(1);
  });

  it("says so when something can't be picked up again, and never watches on after a watch it can't be sure of", async () => {
    const { eyes, helpers, script } = setup();
    const told = listening(eyes);
    await eyes.watch({ kind: "window", id: 3, app: "a" });
    script.says.watch = () => ({ ok: false, code: "gone", error: "That window is closed." });
    helpers[0].die();
    await vi.waitFor(() => expect(told).toContainEqual(["restarted", { watching: false, recording: false }]));
    expect(told).toContainEqual(["gone", { why: "stopped" }]);
    expect(helpers[1].ops()).toEqual(["rules", "watch", "unwatch"]);
    helpers[1].die();
    expect(helpers).toHaveLength(2);
    expect(await eyes.watch({ kind: "window", id: 4, app: "a" })).toEqual({ ok: false, code: "gone", error: "That window is closed." });
    expect(helpers[2].ops()).toEqual(["rules", "watch", "unwatch"]);
    helpers[2].die();
    expect(helpers).toHaveLength(3);
  });

  it("stops starting it again when it keeps dying, says so once, and tries once when asked", async () => {
    const { eyes, helpers, later } = setup();
    const told = listening(eyes);
    await eyes.watch(DISPLAY);
    for (let i = 0; i < 3; i++) { later(1_000); helpers.at(-1)!.die(); }
    expect(helpers).toHaveLength(4);
    expect(told).toEqual([]);
    later(1_000);
    helpers[3].die();
    expect(helpers).toHaveLength(4);
    expect(told).toEqual([["gone", { why: "stopped" }]]);
    expect(await eyes.windows()).toMatchObject({ ok: true });
    expect(helpers[4].ops()).toEqual(["rules", "windows"]);
    expect(helpers).toHaveLength(5);
  });

  it("counts its deaths afresh after a stop", async () => {
    const { eyes, helpers } = setup();
    await eyes.watch(DISPLAY);
    for (let i = 0; i < 3; i++) helpers.at(-1)!.die();
    eyes.stop();
    await eyes.watch(DISPLAY);
    helpers.at(-1)!.die();
    expect(helpers).toHaveLength(6);
    expect(helpers[5].ops()).toEqual(["rules", "watch"]);
  });

  it("goes on starting it again when the deaths are far apart", async () => {
    const { eyes, helpers, later } = setup();
    const told = listening(eyes);
    await eyes.watch(DISPLAY);
    for (let i = 0; i < 10; i++) { later(11_000); helpers.at(-1)!.die(); }
    expect(helpers).toHaveLength(11);
    expect(told.some(([name]) => name === "gone")).toBe(false);
  });

  it("calls a slow app busy, and kills a helper only when nothing at all comes back", async () => {
    vi.useFakeTimers();
    const { eyes, helpers, script, logs } = setup();
    script.mute.add("at");
    const slow = eyes.at({ x: 1, y: 1 });
    await vi.advanceTimersByTimeAsync(TIMEOUTS.at - 1_000);
    await eyes.status();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await slow).toMatchObject({ ok: false, code: "busy" });
    expect(helpers[0].kill).not.toHaveBeenCalled();
    expect(logs).toContain("eyes: timed out (at)");

    script.mute.add("windows");
    const stuck = eyes.at({ x: 2, y: 2 }), behind = eyes.windows();
    await vi.advanceTimersByTimeAsync(TIMEOUTS.at);
    expect(await stuck).toMatchObject({ ok: false, code: "busy" });
    expect(await behind).toMatchObject({ ok: false, code: "failed" });
    expect(helpers[0].kill).toHaveBeenCalledWith("SIGKILL");
    script.mute.clear();
    expect(await eyes.windows()).toMatchObject({ ok: true });
    expect(helpers).toHaveLength(2);
  });

  it("starts a stuck helper afresh while watching, and watches again", async () => {
    vi.useFakeTimers();
    const { eyes, helpers, script } = setup();
    const told = listening(eyes);
    await eyes.watch(DISPLAY);
    script.mute.add("person");
    const asked = eyes.person();
    await vi.advanceTimersByTimeAsync(TIMEOUTS.person);
    expect(await asked).toMatchObject({ code: "busy" });
    expect(helpers[1].ops()).toEqual(["rules", "watch"]);
    expect(told).toContainEqual(["restarted", { watching: true, recording: false }]);
  });

  it("gives pictures, and the reading of them, longer", async () => {
    vi.useFakeTimers();
    const { eyes, script } = setup();
    for (const op of ["region", "picture", "read"]) script.mute.add(op);
    const done: string[] = [];
    void eyes.region(RECT).then(() => done.push("region"));
    void eyes.picture({ window: 1 }).then(() => done.push("picture"));
    void eyes.read({ window: 1 }).then(() => done.push("read"));
    await vi.advanceTimersByTimeAsync(7_999);
    expect(done).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toEqual(["region"]);
    await vi.advanceTimersByTimeAsync(7_000);
    expect(done).toEqual(["region", "picture"]);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(done).toEqual(["region", "picture", "read"]);
  });

  it("stop answers all that waits, ends watching and recording, and a later call starts it again", async () => {
    const { eyes, helpers, script } = setup();
    const told = listening(eyes);
    await eyes.watch(DISPLAY);
    await eyes.record(DISPLAY);
    script.mute.add("at").add("read");
    const waiting = [eyes.at({ x: 1, y: 1 }, { hover: true }), eyes.at({ x: 2, y: 2 }, { hover: true }), eyes.at({ x: 3, y: 3 }), eyes.read({ window: 1 })];
    eyes.stop();
    for (const answer of await Promise.all(waiting)) expect(answer).toMatchObject({ ok: false, code: "over" });
    expect(helpers[0].kill).toHaveBeenCalledWith("SIGKILL");
    // the real process's exit and last words come after
    helpers[0].die();
    helpers[0].event("front", { shared: false });
    expect(helpers).toHaveLength(1);
    expect(told).toEqual([]);
    script.mute.clear();
    expect(await eyes.windows()).toMatchObject({ ok: true });
    expect(helpers[1].ops()).toEqual(["rules", "windows"]);
  });

  it("passes on what the helper couldn't do, as a short code and sentence", async () => {
    const { eyes, script } = setup();
    script.says.at = () => ({ ok: false, code: "denied", error: "Bubble AI isn't allowed\n to read this Mac yet." });
    expect(await eyes.at({ x: 1, y: 1 })).toEqual({ ok: false, code: "denied", error: "Bubble AI isn't allowed to read this Mac yet." });
    script.says.at = () => ({ ok: false, code: "Not A Code!", error: "x".repeat(5_000) });
    const odd = await eyes.at({ x: 1, y: 1 });
    expect(odd.code).toBe("failed");
    expect(odd.error).toHaveLength(200);
    script.says.at = () => ({ ok: "yes" });
    expect(await eyes.at({ x: 1, y: 1 })).toEqual({ ok: false, code: "failed", error: "This Mac couldn't do that." });
  });

  it("asks for what's selected in a named app, what tells a thing apart, and where it is now", async () => {
    const { eyes, helpers, script } = setup();
    const view = { ...RECT, height: 12 };
    script.says.know = () => ({ things: [{ ...KNOWN, words: "extra" }, { ...KNOWN, before: Array(7).fill("a") }, KNOWN], more: 1 });
    script.says.find = () => ({ found: [{ frame: RECT, view, more: 1 }, { why: "unseen", frame: RECT }] });
    await eyes.text({ window: 3, app: "com.example.notes" });
    await eyes.text({ window: undefined, app: "com.example.notes" });
    // one that breaks the contract is dropped, never cut: cut, it would find nothing
    expect(await eyes.know({ window: 3, point: { x: 5, y: 6 }, up: 2 })).toEqual({ ok: true, things: [KNOWN], unsure: true });
    script.says.know = () => ({ things: [{ ...KNOWN, alone: "yes" }] });
    expect(await eyes.know({ window: 3, point: { x: 5, y: 6 }, up: 0 })).toEqual({ ok: true, things: [{ ...KNOWN, alone: false }] });
    await eyes.know({ window: 3, rect: RECT });
    expect(await eyes.find(3, [KNOWN, KNOWN])).toEqual({ ok: true, found: [{ frame: RECT, view }, { why: "unseen" }] });
    expect(helpers[0].heard.slice(1).map(({ id, ...r }) => r)).toEqual([
      { op: "text", window: 3, app: "com.example.notes" },
      { op: "text", app: "com.example.notes" },
      { op: "know", window: 3, x: 5, y: 6, up: 2 },
      { op: "know", window: 3, x: 5, y: 6 },
      { op: "know", window: 3, rect: RECT },
      { op: "find", window: 3, things: [KNOWN, KNOWN] },
    ]);
  });

  it("is only sure where a thing is when the helper clearly is", async () => {
    const { eyes, script } = setup();
    for (const said of [{}, null, { frame: RECT }, { view: RECT }, { frame: RECT, view: RECT, why: "unsure" }, { frame: RECT, view: { x: 1 } }, { why: "bored" }]) {
      script.says.find = () => ({ found: [said] });
      expect(await eyes.find(3, [KNOWN])).toEqual({ ok: true, found: [{ why: "unsure" }] });
    }
  });

  it("goes on hearing the wheel and taking Ask Bubble in a new helper, and neither after a stop", async () => {
    const { eyes, helpers, later } = setup();
    const told = listening(eyes);
    // nothing to follow: no helper is started for it
    expect(await eyes.follow([])).toEqual({ ok: true });
    expect(helpers).toHaveLength(0);
    expect(await eyes.asks("BubbleAIAsk")).toEqual({ ok: true });
    expect(await eyes.follow([3, 4])).toEqual({ ok: true });
    expect(helpers[0].ops()).toEqual(["rules", "asks", "follow"]);
    helpers[0].die();
    expect(helpers[1].ops()).toEqual(["rules", "asks", "follow"]);
    expect(helpers[1].last("asks").name).toBe("BubbleAIAsk");
    expect(helpers[1].last("follow").windows).toEqual([3, 4]);
    await eyes.follow([]);
    helpers[1].die();
    expect(helpers[2].ops()).toEqual(["rules", "asks"]);
    // it keeps dying: left alone, and the menu works again once anything starts it
    for (const n of [2, 3]) helpers[n]?.die();
    expect(helpers).toHaveLength(4);
    later(60_000);
    await eyes.windows();
    expect(helpers[4].ops()).toEqual(["rules", "asks", "windows"]);
    eyes.stop();
    await eyes.windows();
    expect(helpers[5].ops()).toEqual(["rules", "windows"]);
    // nothing was shared, so nothing about sharing is told
    expect(told).toEqual([]);
  });

  it("does without a helper", async () => {
    const spawn = vi.fn();
    const eyes = createEyes({ helper: null, rules: {}, spawn });
    expect(eyes.available()).toBe(false);
    expect(await eyes.status()).toEqual({ accessibility: false, screen: false, keys: false, reading: "fast" });
    const answers = await Promise.all([eyes.windows(), eyes.person(), eyes.text(), eyes.at({ x: 1, y: 1 }), eyes.at({ x: 1, y: 1 }, { hover: true }), eyes.region(RECT), eyes.picture({ window: 1 }), eyes.read({ window: 1 }), eyes.watch(DISPLAY), eyes.unwatch(), eyes.record(DISPLAY), eyes.unrecord(), eyes.know({ window: 3, rect: RECT }), eyes.find(3, [KNOWN]), eyes.follow([3]), eyes.asks("BubbleAIAsk")]);
    for (const answer of answers) expect(answer).toMatchObject({ ok: false, code: "none" });
    await eyes.setRules({});
    eyes.on("front", () => {})();
    eyes.stop();
    expect(spawn).not.toHaveBeenCalled();
  });

  it("answers when the helper can't be run", async () => {
    const thrown = createEyes({ helper: "/app/bubble-eyes", rules: {}, spawn: () => { throw Object.assign(new Error("no"), { code: "ENOENT" }); } });
    expect(await thrown.windows()).toMatchObject({ ok: false, code: "failed" });
    const { eyes, helpers, script, logs } = setup();
    script.mute.add("windows");
    const asked = eyes.windows();
    helpers[0].emit("error", Object.assign(new Error("spawn failed"), { code: "EACCES" }));
    expect(await asked).toMatchObject({ ok: false, code: "failed" });
    expect(logs).toContain("eyes: couldn't run (EACCES)");
  });

  it("doesn't throw when a process that never started has no pipes", async () => {
    const child = Object.assign(new EventEmitter(), { kill: vi.fn() });
    const eyes = createEyes({ helper: "/app/bubble-eyes", rules: {}, spawn: () => child });
    const asked = eyes.windows();
    child.emit("error", Object.assign(new Error("spawn failed"), { code: "EMFILE" }));
    expect(await asked).toMatchObject({ ok: false, code: "failed" });
  });

  it("is only there on a Mac whose build has the helper", () => {
    expect(eyesPath({ platform: "win32", exists: () => true })).toBeNull();
    expect(eyesPath({ platform: "linux", exists: () => true })).toBeNull();
    expect(eyesPath({ platform: "darwin", exists: () => false })).toBeNull();
    expect(eyesPath({ platform: "darwin", packaged: true, resourcesPath: "/R", exists: () => true })).toBe(path.join("/R", "eyes", "bubble-eyes"));
    expect(eyesPath({ platform: "darwin", exists: () => true })).toMatch(/apps[\\/]desktop[\\/]build[\\/]eyes[\\/]bubble-eyes$/);
  });
});

describe("what gets past it", () => {
  it("rebuilds a thing field by field, cut to what a pick holds", async () => {
    const { eyes, script } = setup();
    script.says.at = () => ({
      app: { name: "N".repeat(500), id: "i".repeat(500), extra: 1 },
      window: { id: 3, title: "T".repeat(1_000), frame: { ...RECT, z: 1 }, extra: 1 },
      element: { role: "r".repeat(200), name: "n".repeat(900), value: "v".repeat(5_000), path: Array.from({ length: 30 }, (_, i) => `${i} ${"p".repeat(500)}`), can: Array.from({ length: 20 }, () => "c".repeat(99)), frame: RECT, off: 1, made: "up" },
      text: "w".repeat(20_000), url: "https://user:pw@example.com/a/b?token=abc#frag", sure: 7, up: 2, extra: "nope",
    });
    const a = await eyes.at({ x: 1, y: 1 }, { up: 2 });
    expect(Object.keys(a).sort()).toEqual(["app", "element", "ok", "sure", "text", "up", "url", "window"]);
    expect(Object.keys(a.element).sort()).toEqual(["can", "frame", "name", "off", "path", "role", "value"]);
    expect([a.app.name.length, a.app.id.length, a.window.title.length, a.element.role.length, a.element.name.length, a.element.value.length, a.element.path.length, a.element.path[0].length, a.element.can.length, a.element.can[0].length, a.text.length]).toEqual([120, 200, 300, 60, 300, 1_000, 12, 120, 8, 30, 8_000]);
    // the nearest things it sits in are the ones kept
    expect(a.element.path[11]).toMatch(/^29 /);
    expect([a.window.frame, a.url, a.sure]).toEqual([RECT, "https://example.com/a/b", 1]);
    const { frame, off, ...element } = a.element;
    expect(ScreenPick.shape.element.unwrap().parse(element)).toEqual(element);
    expect(ScreenPick.shape.app.unwrap().parse(a.app)).toEqual(a.app);
    expect(ScreenPick.shape.window.unwrap().parse({ title: a.window.title, id: a.window.id })).toEqual({ title: a.window.title, id: 3 });
    expect(() => ScreenPick.parse({ id: "p1", n: 1, name: a.element.name, kind: "element", on: { kind: "mine" }, app: a.app, window: a.window, url: a.url, element, text: a.text, rect: a.element.frame, part: RECT, sure: a.sure, at: "now" })).not.toThrow();
  });

  it("drops an element with no place, and junk in place of numbers", async () => {
    const { eyes, script } = setup();
    script.says.at = () => ({ app: { name: 4 }, window: { id: "3", frame: { x: 1, y: 2, width: -1, height: 1 } }, element: { role: "button", name: "Ghost", frame: { x: 1 } }, sure: "very", up: -2, url: "javascript:alert(1)", text: 5 });
    expect(await eyes.at({ x: 1, y: 1 })).toEqual({ ok: true, sure: 0, up: 0 });
    script.says.person = () => ({ front: { app: 3, pid: "7" }, idle: -1 });
    expect(await eyes.person()).toEqual({ ok: true, idle: 0 });
    script.says.status = () => ({ accessibility: "yes", screen: 1, keys: true, reading: "super" });
    expect(await eyes.status()).toEqual({ accessibility: false, screen: false, keys: true, reading: "fast" });
  });

  it("never lets through what's in a password box, whatever the helper says", async () => {
    const { eyes, helpers, script } = setup();
    script.says.at = () => ({ app: NOTES, element: { role: "text box", name: "Password", value: "hunter2-fake", secret: true, frame: RECT }, text: "hunter2-fake", sure: 1, up: 0 });
    script.says.region = () => ({ text: "Sign in", elements: [{ role: "text box", name: "Password", value: "hunter2-fake", secret: "yes", frame: RECT }], windows: [] });
    const at = await eyes.at({ x: 1, y: 1 }), region = await eyes.region(RECT);
    expect(at.element.secret).toBe(true);
    expect(region.elements[0].secret).toBe(true);
    const told = listening(eyes);
    await eyes.watch(DISPLAY);
    await eyes.record(DISPLAY);
    helpers[0].event("changed", { on: { role: "text box", name: "Password", value: "hunter2-fake", secret: true } });
    helpers[0].event("step", { step: { at: 1, kind: "fill", on: { role: "text box", name: "Password" }, text: "hunter2-fake", secret: true, keys: "h", before: "says hunter2-fake", after: "says hunter2-fake" } });
    // no key pressed in one is passed on, and a key step without its key says nothing
    helpers[0].event("step", { step: { at: 2, kind: "key", keys: "h", secret: true } });
    helpers[0].event("step", { step: { at: 3, kind: "click", on: { name: "Sign in" }, secret: true, keys: "enter" } });
    helpers[0].event("pressed", { on: { role: "password box", name: "Password", secret: true } });
    helpers[0].event("pressed", { app: NOTES, on: { role: "button", name: "Show", value: "hunter2-fake" } });
    expect(JSON.stringify([at, region, told])).not.toContain("hunter2");
    expect(told.filter(([name]) => name === "step").map(([, e]) => e.step)).toEqual([
      { at: 1, kind: "fill", on: { role: "text box", name: "Password" }, secret: true },
      { at: 3, kind: "click", on: { name: "Sign in" }, secret: true },
    ]);
    expect(told.filter(([name]) => name === "pressed")).toEqual([["pressed", { app: NOTES, on: { role: "button", name: "Show" } }]]);
  });

  it("tells only which app and where about something private", async () => {
    const { eyes, script } = setup();
    const secretly = () => ({ private: true, app: { name: "Diary", id: "com.example.diary" }, window: { id: 3, title: "Dear diary", frame: RECT }, element: { role: "text", name: "My secret", frame: RECT }, elements: [{ role: "text", name: "My secret", frame: RECT }], text: "My secret", url: "https://example.com/my-secret", sure: 1, up: 0 });
    for (const op of ["at", "text", "region"]) script.says[op] = secretly;
    const app = { name: "Diary", id: "com.example.diary" }, window = { id: 3, frame: RECT };
    expect(await eyes.at({ x: 1, y: 1 })).toEqual({ ok: true, app, window, private: true });
    expect(await eyes.text()).toEqual({ ok: true, app, window, private: true, text: "" });
    // in a region only part was private, and left out: what's left is passed on, marked
    expect(await eyes.region(RECT)).toEqual({ ok: true, private: true, text: "My secret", elements: [{ role: "text", name: "My secret", frame: RECT }], windows: [] });
    // a picture or a reading that says so has nothing in it at all
    script.says.picture = () => ({ private: true, image: "aGk=", width: 1, height: 1, scale: 1, rect: RECT, blanked: 0 });
    script.says.read = () => ({ private: true, text: "My secret", lines: [] });
    for (const answer of [await eyes.picture({ window: 3 }), await eyes.read({ window: 3 })]) {
      expect(answer).toMatchObject({ ok: false, code: "private" });
      expect(Object.keys(answer)).toEqual(["ok", "code", "error"]);
    }
  });

  it("lists windows without a private one's title, and only real app paths", async () => {
    const { eyes, script } = setup();
    script.says.windows = () => ({ windows: [
      { id: 1, pid: 5, app: "com.example.notes", name: "Notes", path: "/Applications/Notes.app", title: "Draft", frame: RECT, layer: 0, private: false, more: 1 },
      { id: 2, pid: 6, app: "com.example.diary", name: "Diary", path: "Applications/Diary.app", title: "Dear diary", frame: RECT, layer: 0, private: 1 },
      { id: 3, pid: 7, title: "nowhere" }, { pid: 8, frame: RECT }, null, "junk",
    ] });
    expect((await eyes.windows()).windows).toEqual([
      { id: 1, pid: 5, app: "com.example.notes", name: "Notes", path: "/Applications/Notes.app", title: "Draft", frame: RECT, layer: 0, private: false },
      { id: 2, pid: 6, app: "com.example.diary", name: "Diary", title: "", frame: RECT, layer: 0, private: true },
    ]);
  });

  it("never hands on more than the contract holds", async () => {
    const { eyes, script } = setup();
    script.says.windows = () => ({ windows: Array.from({ length: 300 }, (_, i) => ({ id: i + 1, pid: 1, frame: RECT })) });
    script.says.region = () => ({ text: "t".repeat(9_000), elements: Array.from({ length: 600 }, () => ({ role: "text", name: "a", frame: RECT })), windows: [] });
    script.says.read = () => ({ text: "t".repeat(9_000), lines: Array.from({ length: 2_500 }, () => ({ text: "l", frame: RECT, sure: 1 })), rect: RECT, blanked: 0, reading: "fast" });
    expect((await eyes.windows()).windows).toHaveLength(200);
    const region = await eyes.region(RECT), read = await eyes.read({ window: 1 });
    expect([region.elements.length, region.text.length, read.lines.length, read.text.length]).toEqual([500, 8_000, 2_000, 8_000]);
  });

  it("takes only a picture that's really one", async () => {
    const { eyes, script } = setup();
    const good = { image: "aGVsbG8=", width: 2, height: 2, scale: 2, rect: RECT, blanked: 0 };
    for (const broken of [{ image: "not base64!" }, { image: 5 }, { image: "" }, { image: "A".repeat(24 * 1024 * 1024 + 4) }, { scale: 0 }, { width: -1 }, { rect: null }]) {
      script.says.picture = () => ({ ...good, ...broken });
      expect(await eyes.picture({ window: 1 })).toEqual({ ok: false, code: "failed", error: "The picture came back broken. Try again." });
    }
    script.says.picture = () => ({ ...good, unsure: true });
    expect(await eyes.picture({ window: 1 })).toEqual({ ok: true, ...good, unsure: true });
  });

  it("keeps addresses the way core does", async () => {
    const { eyes, helpers } = setup();
    const urls = ["https://example.com/a/b?k=1#x", "http://user:pw@host.test:8080/p", "https://bücher.example/ü", "https://example.com", "file:///etc/passwd", "javascript:alert(1)", "data:text/html,hi", "not a url", `https://example.com/${"a".repeat(900)}`];
    const seen: unknown[] = [];
    eyes.on("window", (e: any) => seen.push(e.url));
    await eyes.watch(DISPLAY);
    for (const url of urls) helpers[0].event("window", { app: NOTES, url });
    expect(seen).toEqual(urls.map(screenUrl));
  });

  it("hands on a recorded step that core takes as it is, however long or padded", async () => {
    const { eyes, helpers, later } = setup();
    const told = listening(eyes);
    await eyes.record(DISPLAY);
    const pad = (n: number) => `  ${"y ".repeat(n)}  `;
    const target = { app: pad(200), window: pad(400), url: "https://example.com/p?q=1", role: pad(100), name: pad(400), path: [...Array.from({ length: 20 }, () => pad(100)), ""], selector: pad(400), part: { x: 0.1, y: 0.2, width: 0.3, height: 0.4, extra: 1 } };
    helpers[0].event("step", { step: { at: 12.5, kind: "drag", on: target, to: target, text: pad(3_000), keys: pad(100), direction: "down", before: pad(300), after: pad(300), id: "theirs", important: true, left: true, imageFileId: "f1", extra: 1 } });
    const { step } = told[0][1];
    expect(Object.keys(step).sort()).toEqual(["after", "at", "before", "direction", "keys", "kind", "on", "text", "to"]);
    const Shape = TaughtStepShape.omit({ id: true });
    expect(Shape.parse(step)).toEqual(step);
    expect(TaughtStep.parse({ ...step, id: "s1" })).toEqual({ ...step, id: "s1" });
    // an address opened loses its query, as core would have it, and a place past the edge is kept inside
    helpers[0].event("step", { step: { at: 20, kind: "open", text: "https://user:pw@shop.test/orders?token=abc#x", on: { part: { x: -0.01, y: 0.5, width: 1.2, height: 0.1 } } } });
    const opened = told[1][1].step;
    expect(opened).toEqual({ at: 20, kind: "open", text: "https://shop.test/orders", on: { part: { x: 0, y: 0.5, width: 1, height: 0.1 } } });
    expect(Shape.parse(opened)).toEqual(opened);
    expect(TaughtStep.parse({ ...opened, id: "s2" })).toEqual({ ...opened, id: "s2" });
    expect(step.on.path.length).toBeGreaterThan(0);
    expect(step.on.path.length).toBeLessThanOrEqual(12);
    expect([step.on.url, step.on.part, step.at]).toEqual(["https://example.com/p", { x: 0.1, y: 0.2, width: 0.3, height: 0.4 }, 12.5]);
    // a step with no time of its own gets the recording's
    later(700);
    helpers[0].event("step", { step: { kind: "switch", on: { app: "Notes" } } });
    expect(told[2][1].step).toEqual({ at: 700, kind: "switch", on: { app: "Notes" } });
  });

  it("passes each event on as the contract has it", async () => {
    const { eyes, helpers } = setup();
    const told = listening(eyes);
    await eyes.watch(DISPLAY);
    const h = helpers[0];
    h.event("front", { shared: true, app: { ...NOTES, x: 1 }, pid: 5, extra: 1 });
    h.event("front", { shared: false, app: { name: "Diary" }, pid: 6 });
    h.event("front", { shared: true, private: true, app: { name: "Diary" }, pid: 6 });
    h.event("window", { app: NOTES, window: WINDOW, url: "https://e.test/a?b=1" });
    h.event("window", { private: true, app: NOTES, window: WINDOW, url: "https://e.test/a" });
    h.event("changed", {});
    h.event("changed", { private: true, app: NOTES, window: WINDOW });
    h.event("changed", { app: NOTES, on: { role: "text", name: "Total", value: "12", more: 1 }, why: "value" });
    h.event("pressed", { app: NOTES, window: WINDOW, on: { role: "button", name: "Send", value: "no", more: 1 } });
    h.event("pressed", { app: NOTES });
    h.event("pressed", { private: true, on: { role: "button", name: "Send" } });
    h.event("moved", { window: 3, frame: RECT, more: 1 });
    h.event("gone", { window: 3, why: "closed" });
    h.event("gone", { display: 1, why: "closed" });
    expect(told).toEqual([
      ["front", { shared: true, app: NOTES, pid: 5 }],
      ["front", { shared: false }],
      ["front", { shared: false }],
      ["window", { app: NOTES, window: WINDOW, url: "https://e.test/a" }],
      ["changed", {}],
      ["changed", { app: NOTES, on: { role: "text", name: "Total", value: "12" }, why: "value" }],
      ["pressed", { app: NOTES, window: WINDOW, on: { role: "button", name: "Send" } }],
      ["moved", { window: 3, frame: RECT }],
      ["gone", { window: 3, why: "closed" }],
      ["gone", { display: "1", why: "closed" }],
    ]);
  });

  it("passes on what Ask Bubble brought: where it's from only when that's told, and nothing of what's private", async () => {
    const { eyes, helpers } = setup();
    const told = listening(eyes);
    await eyes.asks("BubbleAIAsk");
    const h = helpers[0];
    h.event("scrolled", { window: 3, dy: 40 });
    h.event("scrolled", { window: "3" });
    h.event("asked", { text: "Total due $42", chosen: true, app: NOTES, window: WINDOW, url: "https://e.test/a?key=1", frame: RECT, extra: 1 });
    // no app said it's theirs: only the words
    h.event("asked", { text: "x".repeat(9_000), more: true, chosen: "yes", window: WINDOW, url: "https://e.test/a", frame: RECT });
    h.event("asked", { files: ["/a/b.pdf", "c.pdf", 5, "/a\0b", `/${"d".repeat(5_000)}`], text: "b.pdf", chosen: true, app: NOTES });
    h.event("asked", { files: Array.from({ length: 30 }, (_, i) => `/f${i}`), chosen: false });
    h.event("asked", { private: true, chosen: true, text: "CANARY", files: ["/CANARY"], app: NOTES, window: WINDOW });
    h.event("asked", { text: "  \n", chosen: true });
    h.event("asked", { chosen: true });
    h.event("asked", { files: ["nowhere"], chosen: true });
    expect(told).toEqual([
      ["scrolled", { window: 3 }],
      ["asked", { text: "Total due $42", chosen: true, app: NOTES, window: WINDOW, url: "https://e.test/a", frame: RECT }],
      ["asked", { text: "x".repeat(8_000), more: true, chosen: false }],
      ["asked", { files: ["/a/b.pdf"], chosen: true }],
      ["asked", { files: Array.from({ length: 20 }, (_, i) => `/f${i}`), chosen: false }],
      ["asked", { private: true, chosen: true }],
    ]);
  });

  it("ignores what it doesn't know: events, step kinds, junk and answers nobody asked for", async () => {
    const { eyes, helpers } = setup();
    const told = listening(eyes);
    await eyes.watch(DISPLAY);
    const h = helpers[0];
    h.stdout.emit("data", Buffer.from('not json\n[1,2]\nnull\n"x"\n\n'));
    h.event("explode", { app: NOTES });
    h.event("toString");
    h.event("restarted", { watching: true });
    h.event("step", { step: { kind: "teleport", at: 1 } });
    h.event("step");
    h.event("front");
    h.event("front", { app: NOTES, pid: 5 });
    h.event("front", { shared: true });
    h.event("pressed", {});
    h.event("gone", { window: 3, why: "bored" });
    h.event("moved", { window: 3 });
    h.say({ id: 999, ok: true });
    h.say({ event: 5 });
    expect(told).toEqual([]);
    expect(await eyes.windows()).toMatchObject({ ok: true });
  });

  it("isn't stopped by a listener that throws", async () => {
    const { eyes, helpers } = setup();
    const heard = vi.fn();
    const off = eyes.on("front", () => { throw new Error("boom"); });
    eyes.on("front", async () => { throw new Error("boom later"); });
    const offLast = eyes.on("front", heard);
    await eyes.watch(DISPLAY);
    helpers[0].event("front", { shared: false });
    off();
    offLast();
    helpers[0].event("front", { shared: false });
    expect(heard.mock.calls).toEqual([[{ shared: false }]]);
    expect(await eyes.windows()).toMatchObject({ ok: true });
  });

  it("puts together text split anywhere, even inside a character", async () => {
    const { eyes, helpers, script } = setup();
    script.mute.add("text");
    const asked = eyes.text();
    const words = "café 🙂 naïve — 日本";
    const line = Buffer.from(`${JSON.stringify({ id: helpers[0].last("text").id, ok: true, text: words })}\n`);
    for (const byte of line) helpers[0].stdout.emit("data", Buffer.from([byte]));
    expect(await asked).toEqual({ ok: true, text: words });
  });

  it("puts a big picture together from small pieces quickly", async () => {
    const { eyes, helpers, script } = setup();
    script.mute.add("picture");
    const image = Buffer.alloc(3_750_000, 7).toString("base64");
    const asked = eyes.picture({ window: 1 });
    const line = Buffer.from(`${JSON.stringify({ id: helpers[0].last("picture").id, ok: true, image, width: 10, height: 10, scale: 1, rect: RECT, blanked: 0 })}\n`);
    const began = performance.now();
    for (let i = 0; i < line.length; i += 1_024) helpers[0].stdout.emit("data", line.subarray(i, i + 1_024));
    const answer = await asked;
    // quadratic joining of 5,000 pieces would copy gigabytes
    expect(performance.now() - began).toBeLessThan(2_000);
    expect(answer.image).toBe(image);
  });

  it("gives up on a line that's too long, ended or not, and starts afresh", async () => {
    const { eyes, helpers, script } = setup();
    const megabyte = Buffer.alloc(1024 * 1024, "a");
    for (const ending of ["", "\n"]) {
      // the rules are answered first, or their line would end this one
      await eyes.status();
      script.mute.add("windows");
      const asked = eyes.windows();
      const helper = helpers.at(-1)!;
      for (let i = 0; i < 40; i++) helper.stdout.emit("data", megabyte);
      expect(helper.kill).not.toHaveBeenCalled();
      helper.stdout.emit("data", Buffer.concat([megabyte, Buffer.from(ending)]));
      expect(helper.kill).toHaveBeenCalledWith("SIGKILL");
      expect(await asked).toMatchObject({ ok: false, code: "failed" });
      script.mute.clear();
    }
    expect(await eyes.windows()).toMatchObject({ ok: true });
    expect(helpers).toHaveLength(3);
  });

  it("logs that it started, stopped or was slow, never what it read", async () => {
    const { eyes, helpers, script, logs } = setup();
    script.says.at = () => ({ app: { name: "CANARY" }, element: { role: "text", name: "CANARY", value: "CANARY", frame: RECT }, text: "CANARY", sure: 1, up: 0 });
    await eyes.watch(DISPLAY);
    await eyes.at({ x: 1, y: 1 });
    helpers[0].event("window", { app: { name: "CANARY" }, url: "https://canary.test/CANARY" });
    helpers[0].stdout.emit("data", Buffer.from("CANARY not json\n"));
    helpers[0].stderr.emit("data", Buffer.from(`oh no ${"z".repeat(2_000)}`));
    eyes.stop();
    expect(logs.join("\n")).not.toContain("CANARY");
    expect(logs).toContain("eyes: started");
    expect(logs.at(-1)).toBe("eyes: stopped");
    expect(logs.find((l) => l.startsWith("eyes: oh no"))).toHaveLength("eyes: ".length + 500);
  });
});
