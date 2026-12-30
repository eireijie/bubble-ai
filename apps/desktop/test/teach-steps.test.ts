import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { MAX_TAUGHT_STEPS, Recording } from "@bubble-ai/core";

const require = createRequire(import.meta.url);
const { createSteps, MAX_STEPS, MAX_PICTURES } = require("../src/teach-steps.cjs");

const CLICK = { kind: "click", on: { app: "Safari", window: "Monthly sales", role: "button", name: "Export CSV" } };
const PIC = (at: number) => ({ bytes: new Uint8Array([at]), at });

describe("the steps of a recording", () => {
  it("are numbered as they come, and are a Recording core takes", () => {
    const steps = createSteps();
    expect(steps.add(CLICK, 100).id).toBe("s1");
    expect(steps.add({ kind: "fill", on: { name: "Month" }, text: "December", before: "November" }, 900).id).toBe("s2");
    expect(steps.say("Always use last month", 950).id).toBe("s3");
    expect(steps.note("  Only weekdays  ", 1000)).toMatchObject({ id: "s4", kind: "note", text: "Only weekdays", at: 1000 });
    expect(steps.count()).toBe(4);
    const recording = steps.recording({ device: "Ada's Mac", durationMs: 1200 });
    expect(recording).toMatchObject({ name: "", on: { kind: "mine", device: "Ada's Mac" }, durationMs: 1200 });
    expect(recording.steps.map((s: any) => [s.id, s.kind, s.at])).toEqual([["s1", "click", 100], ["s2", "fill", 900], ["s3", "say", 950], ["s4", "note", 1000]]);
    expect(Recording.parse(recording)).toEqual(recording);
    // a copy: what's kept can't be changed through it
    recording.steps[0].on.name = "Changed";
    expect(steps.last().kind).toBe("note");
    expect(steps.recording({ durationMs: 0 }).steps[0].on.name).toBe("Export CSV");
    expect(steps.recording({ durationMs: 0 }).on).toEqual({ kind: "mine" });
  });

  it("never keeps what went into a private box, whatever it was handed with it", () => {
    const steps = createSteps();
    const secret = steps.add({ kind: "fill", secret: true, on: { app: "Safari", name: "Password", value: "hunter2", extra: "hunter2" }, to: { name: "x", value: "hunter2" }, text: "hunter2", keys: "h", before: "hunter2", after: "hunter2", imageFileId: "file_1", direction: "up" }, 10);
    expect(secret).toEqual({ id: "s1", at: 10, kind: "fill", on: { app: "Safari", name: "Password" }, to: { name: "x" }, secret: true });
    expect(JSON.stringify(steps.recording({ durationMs: 10 }))).not.toContain("hunter2");
    expect(steps.pictured(secret)).toBe(false);
    expect(Recording.parse(steps.recording({ durationMs: 10 })).steps).toHaveLength(1);
  });

  it("takes only what bubble-eyes tells of as a step: notes and words come from the bar and the microphone", () => {
    const steps = createSteps();
    for (const kind of ["say", "note", "launch", undefined]) expect(steps.add({ kind, text: "x" }, 0)).toBeNull();
    expect(steps.add(null, 0)).toBeNull();
    expect(steps.say("   ", 0)).toBeNull();
    expect(steps.note(undefined, 0)).toBeNull();
    expect(steps.count()).toBe(0);
  });

  it("takes the last thing back with its picture, as often as asked", () => {
    const steps = createSteps();
    const a = steps.add(CLICK, 1), b = steps.add(CLICK, 2);
    steps.picture(a.id, PIC(1));
    steps.picture(b.id, PIC(2));
    steps.note("x", 3);
    expect(steps.undo().kind).toBe("note");
    expect(Object.keys(steps.images())).toEqual(["s1", "s2"]);
    expect(steps.undo().id).toBe("s2");
    expect(Object.keys(steps.images())).toEqual(["s1"]);
    steps.undo();
    expect(steps.undo()).toBeNull();
    expect(steps.images()).toEqual({});
    // ids are never used twice, so a step can't take another's picture
    expect(steps.add(CLICK, 4).id).toBe("s4");
  });

  it("marks the last thing they did as important, never a note or something said, and takes the mark off again", () => {
    const steps = createSteps();
    expect(steps.canMark()).toBe(false);
    steps.important();
    steps.say("hello", 0);
    expect(steps.canMark()).toBe(false);
    steps.add(CLICK, 1);
    steps.add({ kind: "scroll", direction: "down" }, 2);
    steps.note("after", 3);
    steps.important();
    expect(steps.marked()).toBe(true);
    expect(steps.recording({ durationMs: 3 }).steps.map((s: any) => s.important)).toEqual([undefined, undefined, true, undefined]);
    steps.important();
    expect(steps.marked()).toBe(false);
    expect("important" in steps.recording({ durationMs: 3 }).steps[2]).toBe(false);
  });

  it("stops at 500, the most core takes", () => {
    expect(MAX_STEPS).toBe(MAX_TAUGHT_STEPS);
    const steps = createSteps();
    for (let i = 0; i < MAX_STEPS; i++) expect(steps.add(CLICK, i)).not.toBeNull();
    expect(steps.full()).toBe(true);
    expect(steps.add(CLICK, 600)).toBeNull();
    expect(steps.say("more", 600)).toBeNull();
    expect(steps.note("more", 600)).toBeNull();
    expect(Recording.parse(steps.recording({ durationMs: 600 })).steps).toHaveLength(500);
  });

  it("gives pictures only to steps that act on something, and at most 150 in one recording", () => {
    const steps = createSteps();
    for (const kind of ["click", "double_click", "right_click", "drag", "fill", "file", "key"]) expect(steps.pictured({ kind })).toBe(true);
    for (const kind of ["scroll", "open", "switch", "say", "note"]) expect(steps.pictured({ kind })).toBe(false);
    const many = createSteps();
    for (let i = 0; i < 200; i++) many.picture(many.add(CLICK, i).id, PIC(i));
    expect(Object.keys(many.images())).toHaveLength(MAX_PICTURES);
    expect(Object.keys(many.images()).at(-1)).toBe("s150");
  });

  it("lets pictures go: those taken since a moment, or all", () => {
    const steps = createSteps();
    for (const at of [10, 20, 30]) steps.picture(steps.add(CLICK, at).id, PIC(at));
    steps.forget(20);
    expect(Object.keys(steps.images())).toEqual(["s1"]);
    steps.forget();
    expect(steps.images()).toEqual({});
    steps.clear();
    expect(steps.count()).toBe(0);
  });
});
