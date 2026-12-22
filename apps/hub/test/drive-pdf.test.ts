import crypto from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import { PDFDocument, StandardFonts, degrees } from "pdf-lib";
import { pdfFontFiles } from "../src/pdf.ts";
import { driveHub, type DriveHub } from "./drive-helpers.ts";
import { inspect } from "./pdf-inspect.ts";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

/** PDF editing and doc export through the drive's routes; every result is opened again and read. */

let t: DriveHub;
let scout: string;
/** a font on this computer that reaches past Latin-1, if any */
const wide = pdfFontFiles.find((f) => fs.existsSync(f));
// 2x2 PNG
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGNkYGD4z8DAwMDEAAUADikBBgoYkvYAAAAASUVORK5CYII=";

beforeAll(async () => {
  t = await driveHub();
  scout = await t.scout.token();
});
afterAll(() => t.close());

const q = encodeURIComponent;
const bytes = async (path: string, version?: number, token = t.owner) => (await t.call(token, "GET", `/api/drive/file?path=${q(path)}${version ? `&version=${version}` : ""}`)).bytes;
const info = async (path: string) => (await t.call(t.owner, "GET", `/api/drive/pdf?path=${q(path)}`)).data;
const edit = (path: string, ops: unknown[], extra: object = {}, token = t.owner) => t.call(token, "POST", "/api/drive/pdf/edit", { path, ops, ...extra });
const load = async (path: string) => PDFDocument.load(await bytes(path));

/** Pages of different widths, so their order shows. */
async function plain(widths = [600], label = "page") {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  widths.forEach((w, i) => doc.addPage([w, 800]).drawText(`${label} ${i + 1}`, { x: 50, y: 750, size: 12, font }));
  return Buffer.from(await doc.save());
}

async function form() {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const f = doc.getForm();
  f.createTextField("name").addToPage(page, { x: 50, y: 700, width: 200, height: 20 });
  const short = f.createTextField("initials");
  short.setMaxLength(3);
  short.addToPage(page, { x: 300, y: 700, width: 60, height: 20 });
  f.createCheckBox("agree").addToPage(page, { x: 50, y: 660, width: 16, height: 16 });
  const radio = f.createRadioGroup("size");
  radio.addOptionToPage("small", page, { x: 50, y: 620, width: 16, height: 16 });
  radio.addOptionToPage("large", page, { x: 80, y: 620, width: 16, height: 16 });
  const drop = f.createDropdown("country");
  drop.addOptions(["India", "Kenya"]);
  drop.addToPage(page, { x: 50, y: 580, width: 120, height: 20 });
  return Buffer.from(await doc.save());
}

const put = async (name: string, data: Buffer) => {
  const r = await t.upload(t.owner, "shared/pdf", name, data, "&replace=1");
  expect(r.status).toBe(200);
  return `shared/pdf/${name}`;
};

describe("reading", () => {
  it("gives page sizes as shown, and the form's fields", async () => {
    const p = await put("form.pdf", await form());
    const r = await info(p);
    expect(r.pages).toEqual([{ page: 1, width: 612, height: 792, rotation: 0 }]);
    expect(r.fields).toEqual([
      { name: "name", type: "text", value: "", readOnly: false },
      { name: "initials", type: "text", value: "", readOnly: false },
      { name: "agree", type: "checkbox", value: false, readOnly: false },
      { name: "size", type: "radio", value: null, options: ["small", "large"], readOnly: false },
      { name: "country", type: "dropdown", value: [], options: ["India", "Kenya"], readOnly: false },
    ]);
  });
});

describe("editing", () => {
  it("fills fields, keeps the original, and can flatten them into the page", async () => {
    const original = await form();
    const p = await put("fill.pdf", original);
    const r = await edit(p, [{ type: "fill", fields: { name: "Ada Lovelace", initials: "AL", agree: true, size: "large", country: "Kenya" } }], { ifVersion: 1 });
    expect(r.data).toMatchObject({ version: 2, path: p });
    const doc = await load(p);
    const f = doc.getForm();
    expect(f.getTextField("name").getText()).toBe("Ada Lovelace");
    expect(f.getTextField("initials").getText()).toBe("AL");
    expect(f.getCheckBox("agree").isChecked()).toBe(true);
    expect(f.getRadioGroup("size").getSelected()).toBe("large");
    expect(f.getDropdown("country").getSelected()).toEqual(["Kenya"]);
    expect((await bytes(p, 1)).equals(original)).toBe(true);

    expect((await edit(p, [{ type: "flatten" }])).data.version).toBe(3);
    const flat = await load(p);
    expect(flat.getForm().getFields()).toHaveLength(0);
    expect((await inspect(await bytes(p)))[0].text).toContain("Ada Lovelace");
  });

  it("says what's wrong with a field instead of saving anything", async () => {
    const p = await put("bad-fill.pdf", await form());
    for (const [fields, say] of [
      [{ nope: "x" }, 'no field called "nope". The fields are: name, initials'],
      [{ initials: "ABCD" }, "at most 3"],
      [{ agree: "maybe" }, "true or false"],
      [{ size: "medium" }, "small, large"],
    ] as const) {
      const r = await edit(p, [{ type: "fill", fields: { name: "kept out", ...fields } }]);
      expect(r.status, say).toBe(422);
      expect(r.data.error).toContain(say);
    }
    expect((await info(p)).entry.version).toBe(1);
    expect((await edit(await put("noform.pdf", await plain()), [{ type: "fill", fields: { a: "b" } }])).data.error).toContain("no form fields");
  });

  it("places text, a check, a highlight, a white-out box and a signature where asked", async () => {
    const p = await put("place.pdf", await plain());
    await t.upload(t.owner, "me", "sig.png", Buffer.from(PNG, "base64"));
    const r = await edit(p, [
      { type: "text", page: 1, x: 100, y: 200, text: "Signed by Ada", size: 20 },
      { type: "text", page: 1, x: 100, y: 300, text: "one two three four five six", size: 10, width: 60 },
      { type: "check", page: 1, x: 40, y: 40 },
      { type: "highlight", page: 1, x: 45, y: 40, width: 100, height: 20 },
      { type: "whiteout", page: 1, x: 10, y: 10, width: 30, height: 30 },
      { type: "image", page: 1, x: 100, y: 400, width: 80, data: PNG },
      { type: "image", page: 1, x: 200, y: 400, width: 40, height: 20, image: "me/sig.png" },
    ]);
    expect(r.status).toBe(200);
    const [page] = await inspect(await bytes(p));
    // x from the left, y from the top; the baseline sits 0.8 of the size below y
    expect(page.texts.find((x) => x.text === "Signed by Ada")).toMatchObject({ x: 100, y: 800 - 200 - 16, angle: 0 });
    const wrapped = page.texts.filter((x) => x.x === 100 && x.y < 800 - 300 && x.y > 800 - 380);
    expect(wrapped.length).toBeGreaterThan(1);
    expect(wrapped.map((x) => x.text).join(" ")).toBe("one two three four five six");
    expect(page.images).toBe(2);
    expect(page.ops).toContain("1 1 1 rg"); // white
    expect(page.ops).toContain("1 0.92 0.23 rg"); // the highlighter's yellow
    expect(page.ops).toContain("1 0 0 1 10 760 cm"); // the white box's corner
    expect(page.text).toContain("page 1"); // what was there stays
  });

  it("places things upright on a turned page, where they're seen", async () => {
    for (const turn of [90, 180, 270]) {
      const doc = await PDFDocument.create();
      doc.addPage([600, 800]).setRotation(degrees(turn));
      const p = await put(`turn${turn}.pdf`, Buffer.from(await doc.save()));
      expect((await info(p)).pages[0]).toMatchObject({ width: turn === 180 ? 600 : 800, height: turn === 180 ? 800 : 600, rotation: turn });
      await edit(p, [{ type: "text", page: 1, x: 30, y: 50, text: "here", size: 10 }]);
      const [page] = await inspect(await bytes(p));
      const want = { 90: { x: 58, y: 30, angle: 90 }, 180: { x: 570, y: 58, angle: 180 }, 270: { x: 542, y: 770, angle: -90 } }[turn]!;
      expect(page.texts[0], String(turn)).toMatchObject(want);
    }
  });

  it("adds, deletes, reorders and rotates pages", async () => {
    const p = await put("pages.pdf", await plain([100, 200, 300]));
    const shape = async () => (await info(p)).pages.map((x: any) => [x.width, x.height, x.rotation]);
    await edit(p, [{ type: "add_page", at: 2, width: 150, height: 150 }]);
    expect((await shape()).map((s: number[]) => s[0])).toEqual([100, 150, 200, 300]);
    await edit(p, [{ type: "reorder", order: [4, 3, 1, 2] }]);
    expect((await shape()).map((s: number[]) => s[0])).toEqual([300, 200, 100, 150]);
    expect((await inspect(await bytes(p))).map((x) => x.text)).toEqual(["page 3", "page 2", "page 1", ""]);
    await edit(p, [{ type: "delete_pages", pages: [4, 2] }]);
    expect((await inspect(await bytes(p))).map((x) => x.text)).toEqual(["page 3", "page 1"]);
    await edit(p, [{ type: "rotate", pages: [2], degrees: 90 }]);
    expect(await shape()).toEqual([[300, 800, 0], [800, 100, 90]]);
    await edit(p, [{ type: "rotate", degrees: -90 }]);
    expect((await shape()).map((s: number[]) => s[2])).toEqual([270, 0]);
    for (const [op, say] of [
      [{ type: "delete_pages", pages: [1, 2] }, "at least one page"],
      [{ type: "delete_pages", pages: [9] }, "no page 9"],
      [{ type: "reorder", order: [1, 1] }, "once"],
      [{ type: "rotate", degrees: 45 }, "90"],
      [{ type: "add_page", at: 9 }, "1 to 3"],
    ] as const)
      expect((await edit(p, [op])).data.error).toContain(say);
  });

  it("merges PDFs in order, leaving them as they were", async () => {
    const a = await put("a.pdf", await plain([100, 110], "a"));
    const f = await put("merge-form.pdf", await form());
    await edit(f, [{ type: "fill", fields: { name: "Merged Name" } }]);
    const before = await bytes(a);
    const r = await t.call(t.owner, "POST", "/api/drive/pdf/merge", { paths: [a, f, a], to: "shared/pdf/all.pdf" });
    expect(r.status).toBe(200);
    const pages = await inspect(await bytes("shared/pdf/all.pdf"));
    expect(pages.map((x) => x.text.trim())).toEqual(["a 1", "a 2", expect.stringContaining("Merged Name"), "a 1", "a 2"]);
    expect((await bytes(a)).equals(before)).toBe(true);
    // never over a file that's there
    expect((await t.call(t.owner, "POST", "/api/drive/pdf/merge", { paths: [a, a], to: "shared/pdf/all.pdf" })).status).toBe(409);
  });

  it("keeps the original past twenty edits, and can save beside it instead", async () => {
    const original = await plain();
    const p = await put("many.pdf", original);
    for (let i = 0; i < 23; i++) expect((await edit(p, [{ type: "text", page: 1, x: 10, y: 10 + i * 20, text: `edit ${i}` }])).status).toBe(200);
    const versions = (await t.call(t.owner, "GET", `/api/drive/versions?path=${q(p)}`)).data.versions;
    expect(versions).toHaveLength(21);
    expect(versions.at(-1)).toMatchObject({ version: 1, kept: true });
    expect((await bytes(p, 1)).equals(original)).toBe(true);

    const q1 = await put("beside.pdf", original);
    const made = await edit(q1, [{ type: "text", page: 1, x: 10, y: 10, text: "copy" }], { to: "shared/pdf/beside-signed.pdf" });
    expect(made.data.path).toBe("shared/pdf/beside-signed.pdf");
    expect((await bytes(q1)).equals(original)).toBe(true);
  });

  it("takes another PDF's pages, sent along or from a file, even a large one", async () => {
    const p = await put("plus.pdf", await plain());
    const other = await PDFDocument.create();
    other.addPage([200, 200]).drawText("added", { x: 10, y: 100 });
    // well past the few megabytes an ordinary request may be
    await other.attach(crypto.randomBytes(6 * 1024 * 1024), "big.bin");
    const bytesOf = Buffer.from(await other.save());
    const sent = await edit(p, [{ type: "add_pdf", at: 1, data: bytesOf.toString("base64") }]);
    expect(sent.status, sent.data.error).toBe(200);
    expect((await inspect(await bytes(p)))[0].text).toBe("added");
    const source = await put("source.pdf", await plain());
    expect((await edit(p, [{ type: "add_pdf", from: source }])).status).toBe(200);
    expect((await edit(p, [{ type: "add_pdf" }])).status).toBe(400);
    // a file that isn't there, or that the caller may not open, is simply not found
    expect((await edit(p, [{ type: "add_pdf", from: "people/nobody/x.pdf" }])).status).toBe(404);
  });

  it("answers 409 to a stale version, and loses nothing when edits arrive together", async () => {
    const p = await put("together.pdf", await plain());
    await edit(p, [{ type: "text", page: 1, x: 10, y: 10, text: "first" }]);
    expect((await edit(p, [{ type: "text", page: 1, x: 10, y: 30, text: "stale" }], { ifVersion: 1 })).status).toBe(409);
    const results = await Promise.all([1, 2, 3, 4, 5].map((i) => edit(p, [{ type: "text", page: 1, x: 10, y: 50 + i * 20, text: `n${i}` }])));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    const [page] = await inspect(await bytes(p));
    for (const word of ["first", "n1", "n2", "n3", "n4", "n5"]) expect(page.text).toContain(word);
    expect(page.text).not.toContain("stale");
  });

  it("refuses what it can't edit, and says why", async () => {
    const junk = await put("junk.pdf", Buffer.from("%PDF-1.7\nnot really\n%%EOF"));
    const notPdf = await put("text.pdf", Buffer.from("just words"));
    // the trailer says it's encrypted, which is how a password shows
    const locked = await PDFDocument.create();
    locked.addPage();
    const raw = Buffer.from(await locked.save({ useObjectStreams: false })).toString("latin1");
    const encrypted = await put("locked.pdf", Buffer.from(raw.replace("trailer\n<<", "trailer\n<<\n/Encrypt 1 0 R"), "latin1"));
    for (const [p, say] of [
      [junk, "damaged"],
      [notPdf, "isn't a PDF"],
      [encrypted, "password"],
    ]) {
      const r = await edit(p, [{ type: "flatten" }]);
      expect(r.status, p).toBe(422);
      expect(r.data.error).toContain(say);
      expect((await t.call(t.owner, "GET", `/api/drive/pdf?path=${q(p)}`)).status).toBe(422);
    }
    const huge = Buffer.alloc(51 * 1024 * 1024);
    huge.write("%PDF-1.7\n");
    const big = await put("huge.pdf", huge);
    expect((await t.call(t.owner, "GET", `/api/drive/pdf?path=${q(big)}`)).status).toBe(413);
    const ok = await put("ok.pdf", await plain());
    expect((await edit(ok, [{ type: "image", page: 1, x: 1, y: 1, width: 10, data: Buffer.from("GIF89a").toString("base64") }])).data.error).toContain("PNG and JPG");
    expect((await edit("shared/pdf/text.txt", [{ type: "flatten" }])).status).toBe(404);
  });

  it.runIf(wide)("writes text past Latin-1 with a font from this computer", async () => {
    const p = await put("wide.pdf", await form());
    const r = await edit(p, [{ type: "text", page: 1, x: 50, y: 50, text: "Grüße, Ωμέγα, Жук" }, { type: "fill", fields: { name: "Zoë Ωμέγα" } }]);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect((await inspect(await bytes(p)))[0].text).toContain("Grüße, Ωμέγα, Жук");
    expect((await load(p)).getForm().getTextField("name").getText()).toBe("Zoë Ωμέγα");
  });

  it("names the characters no font here can write", async () => {
    const p = await put("nofont.pdf", await plain());
    const saved = pdfFontFiles.splice(0);
    try {
      const r = await edit(p, [{ type: "text", page: 1, x: 1, y: 1, text: "hi Ω 好" }]);
      expect(r.status).toBe(422);
      expect(r.data.error).toContain("Ω (U+03A9), 好 (U+597D)");
      // ordinary accents never needed one
      expect((await edit(p, [{ type: "text", page: 1, x: 1, y: 1, text: "café “quoted” €5" }])).status).toBe(200);
    } finally {
      pdfFontFiles.push(...saved);
    }
    expect((await info(p)).entry.version).toBe(2);
  });

  it("keeps PDFs to the same access as any file, for agents too", async () => {
    await t.upload(t.mem.token, "me", "private.pdf", await plain());
    const theirs = `people/${t.mem.id}/private.pdf`;
    const ok = await put("shared.pdf", await plain());
    for (const token of [scout, t.pat.token]) {
      expect((await t.call(token, "GET", `/api/drive/pdf?path=${q(theirs)}`)).status).toBe(403);
      expect((await edit(theirs, [{ type: "flatten" }], {}, token)).status).toBe(403);
      expect((await edit(ok, [{ type: "flatten" }], { to: `people/${t.mem.id}/planted.pdf` }, token)).status).toBe(403);
      expect((await edit(ok, [{ type: "image", page: 1, x: 1, y: 1, width: 10, image: theirs }], {}, token)).status).toBe(403);
      expect((await t.call(token, "POST", "/api/drive/pdf/merge", { paths: [ok, theirs], to: "shared/pdf/stolen.pdf" })).status).toBe(403);
    }
    expect((await edit(ok, [{ type: "flatten" }], {}, t.guest.token)).status).toBe(403);
    expect((await t.call(t.guest.token, "GET", `/api/drive/pdf?path=${q(ok)}`)).status).toBe(200);
  });
});

describe("a doc as a PDF", () => {
  const DOC = [
    "---",
    "tags: [x]",
    "---",
    "# Launch plan",
    "",
    "We ship on **Friday**, *rain or shine*. See [the board](https://example.com/board?a=1&b=2), not [this](javascript:alert(1)). snake_case_name stays.",
    "",
    "## Steps",
    "",
    "1. Draft the note",
    "2. Send it",
    "   - to the team",
    "- [x] book a room",
    "",
    "| Who | What |",
    "| --- | --- |",
    "| Ada | **Numbers** and a very long explanation that has to wrap inside its cell because it goes on and on and on |",
    "| Grace | `code` \\| pipe |",
    "",
    "> A quote worth keeping.",
    "",
    "```js",
    "const answer = 42; // <b>not markup</b>",
    "```",
    "",
    "---",
    "",
    ...Array.from({ length: 90 }, (_, i) => `Paragraph number ${i + 1} fills the page so there is more than one.\n`),
  ].join("\n");

  it("lays out headings, lists, bold, links, tables and code, with page numbers", async () => {
    await t.call(t.owner, "PUT", "/api/drive/doc", { path: "shared/launch.md", text: DOC });
    const r = await t.call(t.owner, "GET", "/api/drive/doc/pdf?path=shared/launch.md");
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("application/pdf");
    expect(r.headers.get("content-disposition")).toContain('filename="launch.pdf"');
    const pages = await inspect(r.bytes);
    expect(pages.length).toBeGreaterThan(1);
    const first = pages[0];
    // words and spaces are drawn one at a time: run together they read as the lines on the page
    const all = pages.map((p) => p.texts.map((x) => x.text).join("")).join("");
    for (const want of ["Launch plan", "Steps", "We ship on Friday, rain or shine.", "Draft the note", "1.", "2.", "to the team", "[x]", "book a room", "Ada", "Numbers", "code | pipe", "A quote worth keeping.", "const answer = 42; // <b>not markup</b>", "snake_case_name", "Paragraph number 90"]) expect(all, want).toContain(want);
    // bold is the bold face, not asterisks
    expect(all).not.toContain("**");
    expect(all).not.toContain("tags:");
    expect(first.links).toEqual(["https://example.com/board?a=1&b=2"]);
    // a heading is bigger type, so it starts at the top margin
    expect(first.texts[0]).toMatchObject({ text: "Launch", x: 64 });
    expect(first.ops).toContain("/Helvetica-Bold-");
    pages.forEach((p, i) => expect(p.text).toContain(`${i + 1} of ${pages.length}`));
  });

  it("saves the export into the drive, and again as a new version", async () => {
    const made = await t.call(t.owner, "POST", "/api/drive/doc/pdf", { path: "shared/launch.md" });
    expect(made.data).toMatchObject({ path: "shared/launch.pdf", mime: "application/pdf", version: 1 });
    await t.call(t.owner, "POST", "/api/drive/doc/append", { path: "shared/launch.md", text: "One more line." });
    expect((await t.call(t.owner, "POST", "/api/drive/doc/pdf", { path: "shared/launch.md" })).data.version).toBe(2);
    expect((await t.call(t.guest.token, "POST", "/api/drive/doc/pdf", { path: "shared/launch.md" })).status).toBe(403);
    // never over a file that isn't a PDF
    expect((await t.call(t.owner, "POST", "/api/drive/doc/pdf", { path: "shared/launch.md", to: "shared/launch.md" })).status).toBe(400);
    expect((await t.call(t.owner, "GET", "/api/drive/doc?path=shared/launch.md")).data.text).toContain("# Launch plan");
    expect((await t.call(t.guest.token, "GET", "/api/drive/doc/pdf?path=shared/launch.md")).status).toBe(200);
  });

  it("copes with a table row taller than a page and very long words", async () => {
    const text = `| a | b |\n|---|---|\n| ${"word ".repeat(2000)} | ${"x".repeat(5000)} |\n`;
    await t.call(t.owner, "PUT", "/api/drive/doc", { path: "shared/tall.md", text });
    const r = await t.call(t.owner, "GET", "/api/drive/doc/pdf?path=shared/tall.md");
    expect(r.status).toBe(200);
    const pages = await inspect(r.bytes);
    expect(pages.length).toBeGreaterThan(1);
    for (const p of pages) for (const x of p.texts) expect(x.y).toBeGreaterThan(20);
    const all = pages.map((p) => p.text).join("");
    expect(all.split("x").length - 1).toBe(5000);
  });

  it("reads lines made to stall a pattern as quickly as any other", async () => {
    const pad = " ".repeat(80_000);
    const text = `# Heading${pad}x\n\n## Closed ##\n\na | b\n${pad}- | x\n\n- - - - - - x\n\n[x](${pad}\n`;
    await t.call(t.owner, "PUT", "/api/drive/doc", { path: "shared/stall.md", text });
    const from = Date.now();
    const r = await t.call(t.owner, "GET", "/api/drive/doc/pdf?path=shared/stall.md");
    expect(r.status).toBe(200);
    expect(Date.now() - from).toBeLessThan(8000);
    const all = (await inspect(r.bytes)).map((p) => p.texts.map((x) => x.text).join("")).join("");
    expect(all).toContain("Closed");
    expect(all).not.toContain("##");
  });

  it.runIf(wide)("exports text past Latin-1", async () => {
    await t.call(t.owner, "PUT", "/api/drive/doc", { path: "shared/greek.md", text: "# Ωμέγα\n\nPlain and Жук together." });
    const r = await t.call(t.owner, "GET", "/api/drive/doc/pdf?path=shared/greek.md");
    expect(r.status).toBe(200);
    const all = (await inspect(r.bytes))[0].text;
    expect(all).toContain("Ωμέγα");
    expect(all).toContain("Жук");
  });
});
