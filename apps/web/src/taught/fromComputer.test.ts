import { Recording, TaughtStep, type PageElement, type RecordedStep } from "@bubble-ai/core";
import { describe, expect, it } from "vitest";
import { fromRecorded } from "../../../hub/src/taught-clean.ts";
import type { TeachStep } from "../views/teachRecorder.ts";
import { fromComputer, taughtSteps } from "./fromComputer.ts";

const PAGE = "https://shop.example/login?next=%2Forders#top";
const element = (role: string, name: string, more: Partial<PageElement> = {}): PageElement => ({ role, name, url: PAGE, ...more });
const screen = { width: 1280, height: 800 };

/** One table of recordings; the hub's conversion for older apps and ours must give the same steps. */
const TABLE: Record<string, RecordedStep[]> = {
  "signing in": [
    { at: 100, kind: "click", x: 640, y: 200, element: element("textbox", "Email", { selector: "#email", title: "Sign in" }) },
    { at: 900, kind: "type", text: "sam@example.com", element: element("textbox", "Email", { selector: "#email" }) },
    { at: 1500, kind: "key", keys: "Tab" },
    { at: 1900, kind: "type", secret: true, element: element("textbox", "Password", { secret: true }) },
    { at: 2500, kind: "key", keys: "Enter" },
  ],
  "typing that went in pieces": [
    { at: 100, kind: "type", text: "red ", element: element("searchbox", "Search") },
    { at: 200, kind: "type", text: "lamp", element: element("searchbox", "Search") },
    { at: 300, kind: "key", keys: "ctrl+alt+@" },
    { at: 400, kind: "type", text: "desk", element: element("searchbox", "Another box") },
    { at: 500, kind: "key", keys: "Backspace" },
  ],
  "what the pointer does": [
    { at: 100, kind: "double_click", x: 10, y: 790 },
    { at: 200, kind: "right_click", x: 1290, y: 400, element: element("link", "Reports", { path: Array.from({ length: 20 }, (_, i) => `level ${i}`) }) },
    { at: 300, kind: "drag", x: 100, y: 100, toX: 640, toY: 400 },
    { at: 400, kind: "scroll", x: 300, y: 300, direction: "down" },
    { at: 500, kind: "note", text: "Always use last month" },
  ],
  "boxes a computer named after what's in them": [
    { at: 100, kind: "click", x: 5, y: 5, element: element("textbox", "hunter2", { selector: "#password" }) },
    { at: 200, kind: "type", secret: true },
    { at: 300, kind: "key", keys: "Enter" },
    { at: 400, kind: "click", x: 5, y: 5, element: element("textbox", "Verification code", { secret: true }) },
    { at: 500, kind: "type", secret: true },
    { at: 600, kind: "click", x: 5, y: 5, element: element("textbox", "Name on card") },
    { at: 700, kind: "type", text: "Sam Rivera" },
  ],
};

/** The recording as this computer's recorder would hand it over, pictures on clicks. */
const own = (steps: RecordedStep[]): TeachStep[] => steps.map((s) => (s.kind === "click" || s.kind === "double_click" ? { ...s, picture: "data:image/jpeg;base64,/9j/4AAQ" } : { ...s }));
const uploaded = (steps: RecordedStep[]): RecordedStep[] => steps.map((s, i) => (s.kind === "click" || s.kind === "double_click" ? { ...s, imageFileId: `file-${i + 1}` } : { ...s }));

describe("a recording from a computer", () => {
  it.each(Object.entries(TABLE))("has the steps the hub makes of the same one: %s", (_, steps) => {
    const hub = fromRecorded(uploaded(steps), screen).map((s) => TaughtStep.parse(s));
    const web = taughtSteps(own(steps), screen);
    expect(web.steps).toEqual(hub.map(({ imageFileId: _, ...s }) => s));
    expect(Object.keys(web.pictures)).toEqual(hub.filter((s) => s.imageFileId).map((s) => s.id));
  });

  it("is one core takes, on that computer, with no name", () => {
    const { recording, pictures } = fromComputer({ computerId: "pc", steps: own(TABLE["signing in"]), screen, durationMs: 2500.4 });
    expect(Recording.parse(recording)).toEqual(recording);
    expect(recording).toMatchObject({ name: "", on: { kind: "computer", computerId: "pc" }, durationMs: 2500 });
    expect(Object.values(pictures).map((p) => [p.type, p.size > 0])).toEqual([["image/jpeg", true]]);
  });

  it("places what was clicked as fractions of the screen", () => {
    const [step] = taughtSteps([{ at: 0, kind: "click", x: 640, y: 200 }], screen).steps;
    expect(step.on).toEqual({ part: { x: 0.5, y: 0.25, width: 0, height: 0 } });
    // no screen size: nowhere to say
    expect(taughtSteps([{ at: 0, kind: "click", x: 640, y: 200 }]).steps[0].on).toBeUndefined();
  });

  it("keeps a private box's step without a word or a picture, and words said", () => {
    const out = taughtSteps(
      [
        { at: 0, kind: "click", element: element("textbox", "Password", { secret: true }), picture: "data:image/jpeg;base64,/9j/4AAQ" },
        { at: 100, kind: "type", secret: true, text: "hunter2", picture: "data:image/jpeg;base64,/9j/4AAQ" },
        { at: 200, kind: "say", text: "the total is at the bottom" },
        { at: 300, kind: "say", secret: true },
        { at: 400, kind: "note", text: "Always last month" },
      ],
      screen,
    );
    expect(JSON.stringify(out.steps)).not.toContain("hunter2");
    expect(out.steps.map((s) => [s.kind, !!s.secret, s.text])).toEqual([["click", false, undefined], ["fill", true, undefined], ["say", false, "the total is at the bottom"], ["say", true, undefined], ["note", false, "Always last month"]]);
    expect(Object.keys(out.pictures)).toEqual(["s1"]);
  });

  it("keeps what was marked, through pieces that are joined", () => {
    const out = taughtSteps([
      { at: 0, kind: "click", important: true },
      { at: 100, kind: "type", text: "red ", element: element("textbox", "Search") },
      { at: 200, kind: "type", text: "lamp", element: element("textbox", "Search"), important: true },
    ]);
    expect(out.steps.map((s) => [s.id, s.text, s.important])).toEqual([["s1", undefined, true], ["s2", "red lamp", true]]);
  });

  it("leaves out a picture it can't read", () => {
    expect(taughtSteps([{ at: 0, kind: "click", picture: "data:image/jpeg;base64,1" }]).pictures).toEqual({});
  });
});
