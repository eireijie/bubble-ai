import { describe, expect, it } from "vitest";
import { TaughtStep } from "@bubble-ai/core";
import { rawOffset, readSay, type NodeLike } from "./editorText.ts";
import { cropFor, pictureStep } from "./pictureCrop.ts";

const text = (s: string): NodeLike => ({ nodeType: 3, nodeName: "#text", textContent: s, childNodes: [] });
const el = (name: string, kids: NodeLike[], attrs: Record<string, string> = {}): NodeLike => ({ nodeType: 1, nodeName: name, textContent: null, childNodes: kids, getAttribute: (a) => attrs[a] ?? null });
const pill = (raw: string, words: string) => el("SPAN", [text(words)], { "data-raw": raw });

describe("reading the editor", () => {
  const first = text("Choose ");
  const month = pill("{{month}}", "last month");
  const after = text(" for ");
  const place = pill("{{location}}", "Maple Street");
  // a browser may wrap typed words in elements of its own
  const odd = el("FONT", [text(" now")]);
  const root = el("DIV", [first, month, after, place, odd]);

  it("gives the stored sentence back", () => {
    expect(readSay(root)).toBe("Choose {{month}} for {{location}} now");
    expect(readSay(el("DIV", [month, el("BR", [])]))).toBe("{{month}}");
  });
  it("says where a selection is in it", () => {
    expect(rawOffset(root, first, 3)).toBe(3);
    expect(rawOffset(root, after, 1)).toBe("Choose {{month}} ".length);
    expect(rawOffset(root, root, 2)).toBe("Choose {{month}}".length);
    expect(rawOffset(root, odd.childNodes[0], 4)).toBe("Choose {{month}} for {{location}} now".length);
    // inside a pill is before it or after it
    expect(rawOffset(root, month.childNodes[0], 0)).toBe(7);
    expect(rawOffset(root, month.childNodes[0], 2)).toBe(16);
    expect(rawOffset(root, month, 0)).toBe(7);
    expect(rawOffset(root, text("elsewhere"), 0)).toBeNull();
  });
});

describe("a step's picture", () => {
  const steps = [
    TaughtStep.parse({ id: "a", at: 1, kind: "click", imageFileId: "f1" }),
    TaughtStep.parse({ id: "b", at: 2, kind: "click", imageFileId: "f2" }),
    TaughtStep.parse({ id: "c", at: 3, kind: "scroll" }),
  ];
  it("is that of the last recorded step it came from that has one", () => {
    expect(pictureStep({ from: ["a", "b", "c"] }, { steps })!.id).toBe("b");
    expect(pictureStep({ from: ["c"] }, { steps })).toBeUndefined();
    expect(pictureStep({ from: ["gone"] }, { steps })).toBeUndefined();
    expect(pictureStep({ from: [] }, { steps })).toBeUndefined();
  });
  it("shows the part round what was done, marked where it was", () => {
    const c = cropFor({ width: 1440, height: 900 }, { width: 72, height: 45 }, { x: 0.5, y: 0.5, width: 0, height: 0 });
    // a point is shown with a tenth of the picture round it
    expect(c.width).toBeCloseTo(720, 6);
    expect(c.mark!.x).toBeCloseTo(36, 6);
    expect(c.mark!.y).toBeCloseTo(22.5, 6);
    expect(c.left).toBeCloseTo(36 - 0.5 * 720, 6);
  });
  it("marks a thing towards its lower right, off its words, and never outside", () => {
    const c = cropFor({ width: 1000, height: 1000 }, { width: 72, height: 45 }, { x: 0.4, y: 0.45, width: 0.2, height: 0.05 });
    expect(c.mark!.x).toBeGreaterThan(46);
    expect(c.mark!.x).toBeLessThan(66);
    expect(c.mark!.y).toBeGreaterThan(22.5);
    const all = cropFor({ width: 1000, height: 4000 }, { width: 72, height: 45 }, { x: 0, y: 0, width: 1, height: 1 });
    expect(all.mark!.y).toBeLessThanOrEqual(45);
  });
  it("keeps the crop inside the picture at its edges", () => {
    const corner = cropFor({ width: 1440, height: 900 }, { width: 72, height: 45 }, { x: 1, y: 1, width: 0, height: 0 });
    expect(corner.left).toBeCloseTo(72 - corner.width, 6);
    expect(corner.top).toBeCloseTo(45 - corner.height, 6);
    expect(corner.mark!.x).toBeCloseTo(72, 6);
    const big = cropFor({ width: 1000, height: 2000 }, { width: 72, height: 45 }, { x: 0, y: 0, width: 1, height: 1 });
    expect(big.height).toBeGreaterThanOrEqual(45);
    expect(big.left).toBeCloseTo(0, 6);
  });
  it("shows the whole picture when where isn't known", () => {
    expect(cropFor({ width: 1600, height: 900 }, { width: 72, height: 45 })).toEqual({ width: 72, height: 40.5, left: 0, top: 2.25, mark: null });
  });
});
