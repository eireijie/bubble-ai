import { PDFDocument, degrees } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { editPdf, readPdf } from "../src/pdf.ts";
import { inspect } from "./pdf-inspect.ts";

async function pdf(texts: string[], shape: (doc: PDFDocument) => void = () => {}) {
  const doc = await PDFDocument.create();
  for (const t of texts) doc.addPage([300, 400]).drawText(t, { x: 20, y: 300, size: 12 });
  shape(doc);
  return Buffer.from(await doc.save());
}
const words = async (bytes: Uint8Array) => (await inspect(bytes)).map((p) => p.text);

describe("adding the pages of another PDF", () => {
  it("puts them where asked, with their forms turned into fixed text", async () => {
    const other = await pdf(["x", "y"], (doc) => doc.getForm().createTextField("name").addToPage(doc.getPages()[0], { x: 10, y: 10 }));
    const filled = await editPdf(other, [{ type: "fill", fields: { name: "Ada" } }]);
    const out = await editPdf(await pdf(["a", "b"]), [{ type: "add_pdf", at: 2, data: filled }]);
    const pages = await words(out);
    expect(pages).toHaveLength(4);
    expect(pages[0]).toBe("a");
    expect(pages[1]).toContain("x");
    expect(pages[1]).toContain("Ada");
    expect(pages.slice(2)).toEqual(["y", "b"]);
    expect((await readPdf(out)).fields).toEqual([]);
    expect(await words(await editPdf(await pdf(["a"]), [{ type: "add_pdf", data: await pdf(["z"]) }]))).toEqual(["a", "z"]);
  });

  it("says when the other one can't be used, and where pages can't go", async () => {
    const a = await pdf(["a"]);
    await expect(editPdf(a, [{ type: "add_pdf", data: Buffer.from("words") }])).rejects.toThrow("The PDF you're adding can't be used. This isn't a PDF.");
    await expect(editPdf(a, [{ type: "add_pdf", at: 3, data: a }])).rejects.toThrow("1 to 2");
  });
});

describe("deleting a page with form fields on it", () => {
  it("takes its fields with it, so the file can still be flattened", async () => {
    const source = await pdf(["a", "b"], (doc) => {
      const [first, second] = doc.getPages();
      doc.getForm().createTextField("gone").addToPage(first, { x: 10, y: 10 });
      doc.getForm().createTextField("kept").addToPage(second, { x: 10, y: 10 });
      const both = doc.getForm().createTextField("both");
      both.addToPage(first, { x: 10, y: 60 });
      both.addToPage(second, { x: 10, y: 60 });
    });
    const out = await editPdf(source, [{ type: "delete_pages", pages: [1] }]);
    expect((await readPdf(out)).fields.map((f) => f.name).sort()).toEqual(["both", "kept"]);
    await expect(editPdf(out, [{ type: "flatten" }])).resolves.toBeInstanceOf(Buffer);
  });
});

describe("what counts as the page", () => {
  it("is the crop box kept inside the media box, however its corners are given", async () => {
    for (const rotation of [0, 90, 180, 270]) {
      const source = await pdf(["a"], (doc) => {
        const p = doc.getPages()[0];
        // a crop box that runs past the page on two sides
        p.setCropBox(50, 100, 400, 500);
        p.setRotation(degrees(rotation));
      });
      const [info] = (await readPdf(source)).pages;
      expect([info.width, info.height], String(rotation)).toEqual(rotation % 180 ? [300, 250] : [250, 300]);
    }
    const flipped = await pdf(["a"], (doc) => doc.getPages()[0].setMediaBox(300, 400, -300, -400));
    expect((await readPdf(flipped)).pages[0]).toMatchObject({ width: 300, height: 400 });
  });

  it("is what a PDF with no pages is missing", async () => {
    const empty = await PDFDocument.create();
    await expect(readPdf(await empty.save({ addDefaultPage: false }))).rejects.toThrow("This PDF has no pages.");
  });
});
