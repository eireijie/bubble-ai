/**
 * Where things are on a PDF page. The last block checks the screen and the server agree: the server
 * puts things where it's told, and PDF.js, read the way the screen reads it, finds them there.
 */
import { describe, expect, it } from "vitest";
import { PDFDocument, StandardFonts, degrees } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { editPdf } from "../../hub/src/pdf.ts";
import { between, canvasSize, clampZoom, FIT_MAX, fitScale, inside, itemAt, MAX_CANVAS_PIXELS, nearRange, rectShown, shownSize, stack, toShown, turnOf, turnRect, zoomStep, type Turn, type View } from "../src/views/files/pdf/geometry.ts";
import { picturesOf, runsOf, type TextItem } from "../src/views/files/pdf/pagedata.ts";

// a page whose visible part doesn't start at the origin (a crop box)
const VIEW: View = [30, 20, 430, 620];
const TURNS: Turn[] = [0, 90, 180, 270];

describe("page space to the page as shown", () => {
  it("rounds any rotation to a quarter turn", () => {
    expect([0, 90, -90, 450, 360, 89].map(turnOf)).toEqual([0, 90, 270, 90, 0, 90]);
  });

  it("swaps width and height on sideways pages", () => {
    expect(TURNS.map((t) => shownSize(VIEW, t))).toEqual([{ width: 400, height: 600 }, { width: 600, height: 400 }, { width: 400, height: 600 }, { width: 600, height: 400 }]);
  });

  it("puts each corner of a cropped page where a viewer shows it", () => {
    // the page's own bottom-left corner (30,20) lands: bottom-left, top-left, top-right, bottom-right
    expect(TURNS.map((t) => toShown(VIEW, t, 30, 20))).toEqual([{ x: 0, y: 600 }, { x: 0, y: 0 }, { x: 400, y: 0 }, { x: 600, y: 400 }]);
  });

  it("turns a rectangle with the page: the same as reading it at the new rotation", () => {
    const rect = [80, 90, 180, 130];
    for (const from of TURNS)
      for (const by of TURNS)
        expect(turnRect(rectShown(VIEW, from, rect), shownSize(VIEW, from), by), `${from} + ${by}`).toEqual(rectShown(VIEW, turnOf(from + by), rect));
  });

  it("keeps a dragged box on the page", () => {
    expect(between({ x: 50, y: 60 }, { x: 10, y: 20 })).toEqual({ x: 10, y: 20, width: 40, height: 40 });
    expect(inside({ x: -5, y: 590, width: 40, height: 40 }, { width: 400, height: 600 })).toEqual({ x: 0, y: 560, width: 40, height: 40 });
    expect(inside({ x: 0, y: 0, width: 900, height: 10 }, { width: 400, height: 600 }).width).toBe(400);
  });
});

describe("zoom and pixels", () => {
  it("fits the widest page to the space, never past the designed width, and fills a phone", () => {
    expect(fitScale(1000, 612)).toBeCloseTo(FIT_MAX);
    expect(612 * fitScale(500, 612)).toBeCloseTo(452);
    expect(612 * fitScale(390, 612, true)).toBeCloseTo(374);
  });

  it("steps and limits zoom", () => {
    expect([zoomStep(1, 1), zoomStep(1, -1), zoomStep(4, 1), zoomStep(0.5, -1)]).toEqual([1.1, 0.9, 4, 0.5]);
    expect([clampZoom(9), clampZoom(0.1)]).toEqual([4, 0.5]);
  });

  it("draws twice the pixels on a retina screen, within what a browser can hold", () => {
    expect(canvasSize({ width: 600, height: 776 }, 2)).toEqual({ width: 1200, height: 1552, ratio: 2 });
    const huge = canvasSize({ width: 3000, height: 4000 }, 3);
    expect(huge.width * huge.height).toBeLessThanOrEqual(MAX_CANVAS_PIXELS);
  });

  it("draws only the pages near the screen of a long file", () => {
    const s = stack(Array(300).fill(776), 16, 20);
    expect(s.total).toBe(20 + 300 * 776 + 299 * 16 + 20);
    const [first, last] = nearRange(s, s.tops[150]!, 900, 400);
    expect(first).toBe(149);
    expect(last).toBeLessThanOrEqual(152);
    expect(itemAt(s, 0)).toBe(0);
    expect(itemAt(s, 1e9)).toBe(299);
  });
});

describe("the screen and the server agree", () => {
  const BOXES = [
    { name: "upright", turn: 0, crop: false },
    { name: "turned right", turn: 90, crop: false },
    { name: "upside down", turn: 180, crop: false },
    { name: "turned left", turn: 270, crop: false },
    { name: "cropped", turn: 0, crop: true },
    { name: "cropped and turned right", turn: 90, crop: true },
    { name: "cropped and upside down", turn: 180, crop: true },
    { name: "cropped and turned left", turn: 270, crop: true },
  ];
  // a red dot, to find where a picture went
  const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";

  it.each(BOXES)("$name: text and a picture land where they were put", async ({ turn, crop }) => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([612, 792]);
    await doc.embedFont(StandardFonts.Helvetica);
    if (crop) page.setCropBox(40, 30, 500, 700);
    page.setRotation(degrees(turn));
    const saved = await editPdf(await doc.save(), [
      { type: "text", page: 1, x: 60, y: 100, text: "Here", size: 20 },
      { type: "image", page: 1, x: 200, y: 300, width: 80, height: 40, data: Buffer.from(PNG, "base64") },
    ]);
    const read = await pdfjs.getDocument({ data: new Uint8Array(saved), isEvalSupported: false, verbosity: 0 }).promise;
    const got = await read.getPage(1);
    const view = got.view as View;
    const runs = runsOf((await got.getTextContent()).items as unknown as TextItem[], view, turnOf(got.rotate));
    expect(runs).toHaveLength(1);
    expect(runs[0]!.x).toBeCloseTo(60, 0);
    // the server's baseline is 0.8 of the size under the top; the run's box reaches 0.22 below it
    expect(runs[0]!.y + runs[0]!.height - 0.22 * 20).toBeCloseTo(100 + 0.8 * 20, 0);
    const [picture] = picturesOf(await got.getOperatorList(), pdfjs.OPS as unknown as Record<string, number>);
    const at = rectShown(view, turnOf(got.rotate), picture!);
    expect([at.x, at.y, at.width, at.height].map(Math.round)).toEqual([200, 300, 80, 40]);
    await read.loadingTask.destroy();
  });
});
