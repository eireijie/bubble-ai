/**
 * Reading and editing PDFs (pdf-lib). Everything takes bytes and returns bytes; the drive keeps the
 * versions. Positions are in points from the top-left corner of the page as it's shown (rotation
 * applied), x to the right and y down, so what a screen shows is what you give.
 */
import fs from "node:fs";
import { Worker } from "node:worker_threads";
import fontkit from "@pdf-lib/fontkit";
import {
  BlendMode,
  EncryptedPDFError,
  PDFCheckBox,
  PDFDocument,
  PDFDropdown,
  PDFName,
  PDFOptionList,
  PDFRadioGroup,
  PDFSignature,
  PDFTextField,
  PDFButton,
  StandardFonts,
  degrees,
  rgb,
  type PDFFont,
  type PDFField,
  type PDFForm,
  type PDFPage,
} from "pdf-lib";
import type { PdfFieldInfo, PdfPageInfo } from "@bubble-ai/core";

export const MAX_PDF_BYTES = 50 * 1024 * 1024;
export const MAX_PDF_PAGES = 2000;

export class PdfError extends Error {
  constructor(message: string, readonly status = 422) {
    super(message);
  }
}

export type PdfOp =
  | { type: "fill"; fields: Record<string, string | boolean | string[]> }
  | { type: "text"; page: number; x: number; y: number; text: string; size?: number; width?: number; color?: string }
  | { type: "check"; page: number; x: number; y: number; size?: number; color?: string }
  | { type: "highlight"; page: number; x: number; y: number; width: number; height: number; color?: string }
  | { type: "whiteout"; page: number; x: number; y: number; width: number; height: number }
  | { type: "image"; page: number; x: number; y: number; width: number; height?: number; data: Uint8Array }
  | { type: "add_page"; at?: number; width?: number; height?: number }
  | { type: "add_pdf"; at?: number; data: Uint8Array }
  | { type: "delete_pages"; pages: number[] }
  | { type: "reorder"; order: number[] }
  | { type: "rotate"; pages?: number[]; degrees: number }
  | { type: "flatten" };

// --- fonts ------------------------------------------------------------------------------------

/**
 * Fonts already on the computer that reach past Latin-1, tried in order. The standard PDF fonts
 * can't write anything else, and Bubble AI ships none of its own. (Tests change this list.)
 */
export const pdfFontFiles: string[] = [
  "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
  "/Library/Fonts/Arial Unicode.ttf",
  "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
  "/usr/share/fonts/dejavu/DejaVuSans.ttf",
  "/usr/share/fonts/TTF/DejaVuSans.ttf",
  "/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf",
  "/usr/share/fonts/truetype/droid/DroidSansFallbackFull.ttf",
  "C:\\Windows\\Fonts\\arial.ttf",
  "C:\\Windows\\Fonts\\seguisym.ttf",
];

/** Characters a PDF can't hold as written: tabs become spaces, other control characters go. */
export const printable = (s: string) => s.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\ufeff]/g, "");

const describeChars = (chars: number[]) =>
  chars
    .slice(0, 10)
    .map((c) => `${String.fromCodePoint(c)} (U+${c.toString(16).toUpperCase().padStart(4, "0")})`)
    .join(", ") + (chars.length > 10 ? ` and ${chars.length - 10} more` : "");

/**
 * The fonts for one document: the standard ones, and a fallback from this computer for characters
 * they can't write.
 */
export class PdfFonts {
  private made = new Map<StandardFonts, PDFFont>();
  private extra: PDFFont | null = null;
  private latin: Set<number> | null = null;

  constructor(private doc: PDFDocument) {}

  async standard(name: StandardFonts): Promise<PDFFont> {
    let f = this.made.get(name);
    if (!f) this.made.set(name, (f = await this.doc.embedFont(name)));
    return f;
  }

  /** Call with every piece of text before drawing any of it. */
  async prepare(texts: Iterable<string>): Promise<void> {
    this.latin ??= new Set((await this.standard(StandardFonts.Helvetica)).getCharacterSet());
    const odd = new Set<number>();
    for (const t of texts) for (const ch of printable(t)) if (ch !== "\n" && !this.latin.has(ch.codePointAt(0)!)) odd.add(ch.codePointAt(0)!);
    if (!odd.size) return;
    let missing = [...odd];
    for (const file of pdfFontFiles) {
      let bytes: Buffer;
      let lacks: number[];
      try {
        bytes = fs.readFileSync(file);
        const font = fontkit.create(bytes) as unknown as { hasGlyphForCodePoint(c: number): boolean };
        lacks = [...odd].filter((c) => !font.hasGlyphForCodePoint(c));
      } catch {
        continue;
      }
      if (lacks.length) {
        if (lacks.length < missing.length) missing = lacks;
        continue;
      }
      this.doc.registerFontkit(fontkit);
      this.extra = await this.doc.embedFont(bytes, { subset: true });
      return;
    }
    throw new PdfError(`No font on this computer can write these characters into a PDF: ${describeChars(missing)}. Replace them and try again.`);
  }

  /** Whether the standard fonts can write all of `text`. */
  fits(text: string): boolean {
    return [...text].every((ch) => ch === "\n" || this.latin!.has(ch.codePointAt(0)!));
  }

  /** `base`, or the fallback when `base` can't write this text. */
  pick(text: string, base: PDFFont): PDFFont {
    return this.fits(text) ? base : this.extra!;
  }

  /** `text` cut into pieces each one font can write. */
  pieces(text: string, base: PDFFont): { text: string; font: PDFFont }[] {
    const out: { text: string; font: PDFFont }[] = [];
    for (const ch of text) {
      const font = this.pick(ch, base);
      const last = out.at(-1);
      if (last?.font === font) last.text += ch;
      else out.push({ text: ch, font });
    }
    return out;
  }
}

// --- loading ----------------------------------------------------------------------------------

export async function loadPdf(bytes: Uint8Array): Promise<PDFDocument> {
  if (bytes.length > MAX_PDF_BYTES) throw new PdfError(`This PDF is over ${MAX_PDF_BYTES / 1024 / 1024} MB, too big to edit here.`, 413);
  if (!Buffer.from(bytes.subarray(0, 1024)).includes("%PDF-")) throw new PdfError("This isn't a PDF.");
  const damaged = new PdfError("This PDF is damaged and can't be opened.");
  let doc: PDFDocument;
  let pages: number;
  try {
    doc = await PDFDocument.load(bytes, { updateMetadata: false });
    pages = doc.getPages().length;
  } catch (e) {
    if (e instanceof EncryptedPDFError || /encrypted/i.test((e as Error).message)) throw new PdfError("This PDF is password-protected. Remove the password, then add it again.");
    throw damaged;
  }
  if (!pages) throw new PdfError("This PDF has no pages.");
  if (pages > MAX_PDF_PAGES) throw new PdfError(`This PDF has more than ${MAX_PDF_PAGES} pages, too many to edit here.`, 413);
  return doc;
}

/** The document's form, without adding an empty one to a PDF that has none. */
const formOf = (doc: PDFDocument): PDFForm | null => (doc.catalog.getAcroForm() ? doc.getForm() : null);

/** The part of the page a viewer shows: the crop box, kept inside the media box. */
function shownBox(page: PDFPage) {
  // either box may be given from any two opposite corners
  const flat = (b: { x: number; y: number; width: number; height: number }) => ({ x0: Math.min(b.x, b.x + b.width), y0: Math.min(b.y, b.y + b.height), x1: Math.max(b.x, b.x + b.width), y1: Math.max(b.y, b.y + b.height) });
  const media = flat(page.getMediaBox());
  const crop = flat(page.getCropBox());
  const x = Math.max(media.x0, crop.x0);
  const y = Math.max(media.y0, crop.y0);
  const width = Math.min(media.x1, crop.x1) - x;
  const height = Math.min(media.y1, crop.y1) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : { x: media.x0, y: media.y0, width: media.x1 - media.x0, height: media.y1 - media.y0 };
}

export function geometry(page: PDFPage) {
  const box = shownBox(page);
  const r = (((page.getRotation().angle % 360) + 360) % 360) as 0 | 90 | 180 | 270;
  const turned = r === 90 || r === 270;
  return {
    rotation: r,
    width: turned ? box.height : box.width,
    height: turned ? box.width : box.height,
    /** a point on the page as shown, in the page's own coordinates */
    at(x: number, y: number) {
      if (r === 90) return { x: box.x + y, y: box.y + x };
      if (r === 180) return { x: box.x + box.width - x, y: box.y + y };
      if (r === 270) return { x: box.x + box.width - y, y: box.y + box.height - x };
      return { x: box.x + x, y: box.y + box.height - y };
    },
  };
}

const round = (n: number) => Math.round(n * 100) / 100;

function fieldType(f: PDFField): PdfFieldInfo["type"] {
  if (f instanceof PDFTextField) return "text";
  if (f instanceof PDFCheckBox) return "checkbox";
  if (f instanceof PDFRadioGroup) return "radio";
  if (f instanceof PDFDropdown) return "dropdown";
  if (f instanceof PDFOptionList) return "list";
  if (f instanceof PDFSignature) return "signature";
  return f instanceof PDFButton ? "button" : "other";
}

function fieldValue(f: PDFField): PdfFieldInfo["value"] {
  try {
    if (f instanceof PDFTextField) return f.getText() ?? "";
    if (f instanceof PDFCheckBox) return f.isChecked();
    if (f instanceof PDFRadioGroup) return f.getSelected() ?? null;
    if (f instanceof PDFDropdown || f instanceof PDFOptionList) return f.getSelected();
  } catch {
    // rich text and other forms pdf-lib can't read
  }
  return null;
}

export async function readPdf(bytes: Uint8Array): Promise<{ pages: PdfPageInfo[]; fields: PdfFieldInfo[] }> {
  const doc = await loadPdf(bytes);
  try {
    const pages = doc.getPages().map((p, i) => {
      const g = geometry(p);
      return { page: i + 1, width: round(g.width), height: round(g.height), rotation: g.rotation };
    });
    const fields = (formOf(doc)?.getFields() ?? []).map((f) => ({
      name: f.getName(),
      type: fieldType(f),
      value: fieldValue(f),
      ...(f instanceof PDFRadioGroup || f instanceof PDFDropdown || f instanceof PDFOptionList ? { options: f.getOptions() } : {}),
      readOnly: f.isReadOnly(),
    }));
    return { pages, fields };
  } catch (e) {
    if (e instanceof PdfError) throw e;
    throw new PdfError("This PDF is damaged and can't be read.");
  }
}

/** The words on each page, in the order the file has them: "" for a page that's only a picture. `more`: there was more than fits. */
export function pdfText(bytes: Uint8Array, o: { maxPages?: number; maxChars?: number; timeoutMs?: number } = {}): Promise<{ pages: string[]; more: boolean }> {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL("./pdf-text-worker.mjs", import.meta.url), {
      workerData: { bytes: new Uint8Array(bytes), maxPages: o.maxPages ?? 300, maxChars: o.maxChars ?? 400_000 },
      env: {}, execArgv: [], stdout: true, stderr: true, resourceLimits: { maxOldGenerationSizeMb: 512 },
    });
    const done = (f: () => void) => { clearTimeout(timer); void w.terminate(); f(); };
    const timer = setTimeout(() => done(() => reject(new PdfError("This PDF took too long to read."))), o.timeoutMs ?? 20_000);
    w.once("message", (m: { pages: string[]; more: boolean }) => done(() => resolve(m)));
    w.once("error", () => done(() => reject(new PdfError("This PDF's text can't be read."))));
    w.once("exit", () => done(() => reject(new PdfError("This PDF's text can't be read."))));
  });
}

// --- editing ----------------------------------------------------------------------------------

function color(hex: string | undefined, fallback: [number, number, number]) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex ?? "");
  const n = m ? parseInt(m[1], 16) : null;
  return n === null ? rgb(...fallback) : rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

/** Lines no wider than `width`, broken at spaces (or inside a word too long for a line). */
function wrap(text: string, width: number | undefined, measure: (s: string) => number): string[] {
  const out: string[] = [];
  for (const paragraph of text.split("\n")) {
    if (!width) {
      out.push(paragraph);
      continue;
    }
    let line = "";
    for (const word of paragraph.split(/(?<= )/)) {
      if (measure((line + word).trimEnd()) <= width) line += word;
      else {
        if (line) out.push(line.trimEnd());
        line = "";
        for (const ch of word) {
          if (line && measure((line + ch).trimEnd()) > width) {
            out.push(line);
            line = "";
          }
          line += ch;
        }
      }
    }
    out.push(line.trimEnd());
  }
  return out;
}

function pageAt(doc: PDFDocument, n: number): PDFPage {
  const pages = doc.getPages();
  if (!Number.isInteger(n) || n < 1 || n > pages.length) throw new PdfError(`There's no page ${n}: this PDF has ${pages.length}.`);
  return pages[n - 1];
}

function fill(form: PDFForm, values: Record<string, string | boolean | string[]>) {
  const fields = form.getFields();
  for (const [name, value] of Object.entries(values)) {
    const f = fields.find((x) => x.getName() === name);
    if (!f) throw new PdfError(`There's no field called "${name}". The fields are: ${fields.map((x) => x.getName()).join(", ") || "none"}.`);
    if (f.isReadOnly()) throw new PdfError(`"${name}" is read-only in this PDF.`);
    const one = Array.isArray(value) ? value[0] : value;
    const many = (Array.isArray(value) ? value : [value]).map(String);
    const allowed = (options: string[]) => {
      const bad = many.find((v) => !options.includes(v));
      if (bad !== undefined) throw new PdfError(`"${name}" can't be "${bad}". Choose from: ${options.join(", ")}.`);
    };
    if (f instanceof PDFTextField) {
      const text = printable(String(one ?? ""));
      const max = f.getMaxLength();
      if (max !== undefined && text.length > max) throw new PdfError(`"${name}" holds at most ${max} characters.`);
      if (text.includes("\n")) f.enableMultiline();
      f.setText(text);
    } else if (f instanceof PDFCheckBox) {
      if (value === true || /^(true|yes|on|checked)$/i.test(String(one))) f.check();
      else if (value === false || /^(false|no|off|unchecked|)$/i.test(String(one))) f.uncheck();
      else throw new PdfError(`"${name}" is a check box: give true or false.`);
    } else if (f instanceof PDFRadioGroup) {
      allowed(f.getOptions());
      f.select(many[0]);
    } else if (f instanceof PDFDropdown || f instanceof PDFOptionList) {
      allowed(f.getOptions());
      f.select(f.isMultiselect() ? many : many[0]);
    } else throw new PdfError(`"${name}" can't be filled in here.`);
  }
}

/** Draw any field that needs it, with a font that can write its value. */
async function settle(doc: PDFDocument, fonts: PdfFonts) {
  const form = formOf(doc);
  if (!form) return;
  const stale = form.getFields().filter((f) => f.needsAppearancesUpdate());
  const shown = (f: PDFField) => [fieldValue(f)].flat().filter((v): v is string => typeof v === "string").join("\n");
  await fonts.prepare(stale.map(shown));
  const base = await fonts.standard(StandardFonts.Helvetica);
  for (const f of stale) {
    const font = fonts.pick(printable(shown(f)), base);
    if (f instanceof PDFTextField || f instanceof PDFDropdown || f instanceof PDFOptionList) f.updateAppearances(font);
    else f.defaultUpdateAppearances(base);
  }
}

/** Keep a page's size, fonts and rotation with it: some PDFs set them on the folder of pages it's leaving. */
function ownAttributes(page: PDFPage) {
  for (const key of ["Resources", "MediaBox", "CropBox", "Rotate"]) {
    const name = PDFName.of(key);
    const value = page.node.getInheritableAttribute(name);
    if (value && !page.node.get(name)) page.node.set(name, value);
  }
}

/** Another PDF, ready to have its pages copied: filled-in forms become fixed text first, since fields don't survive copying. */
async function addable(bytes: Uint8Array): Promise<PDFDocument> {
  try {
    const doc = await loadPdf(bytes);
    return formOf(doc)?.getFields().length ? await PDFDocument.load(await editPdf(bytes, [{ type: "flatten" }])) : doc;
  } catch (e) {
    if (e instanceof PdfError) throw new PdfError(`The PDF you're adding can't be used. ${e.message}`, e.status);
    throw new PdfError("The PDF you're adding is damaged.");
  }
}

/** Take out the form fields that sit on pages about to go, so no field is left without a page. */
function dropFields(doc: PDFDocument, pages: number[]) {
  const form = formOf(doc);
  if (!form) return;
  const going = new Set(pages.flatMap((n) => doc.getPages()[n - 1].node.Annots()?.asArray() ?? []));
  for (const field of form.getFields()) {
    const widgets = field.acroField.getWidgets();
    const gone = widgets.map((w, i) => (going.has(doc.context.getObjectRef(w.dict)!) ? i : -1)).filter((i) => i >= 0);
    if (!gone.length) continue;
    if (gone.length === widgets.length) form.removeField(field);
    else for (const i of gone.reverse()) field.acroField.removeWidget(i);
  }
}

async function apply(doc: PDFDocument, fonts: PdfFonts, op: PdfOp): Promise<void> {
  switch (op.type) {
    case "fill": {
      const form = formOf(doc);
      if (!form) throw new PdfError("This PDF has no form fields. Place text on the page instead.");
      fill(form, op.fields);
      return settle(doc, fonts);
    }
    case "text": {
      const page = pageAt(doc, op.page);
      const g = geometry(page);
      const text = printable(op.text);
      await fonts.prepare([text]);
      const font = fonts.pick(text, await fonts.standard(StandardFonts.Helvetica));
      const size = op.size ?? 12;
      wrap(text, op.width, (s) => font.widthOfTextAtSize(s, size)).forEach((line, i) => {
        if (line) page.drawText(line, { ...g.at(op.x, op.y + i * size * 1.25 + size * 0.8), size, font, color: color(op.color, [0, 0, 0]), rotate: degrees(g.rotation) });
      });
      return;
    }
    case "check": {
      const page = pageAt(doc, op.page);
      const g = geometry(page);
      const s = op.size ?? 14;
      const p = (dx: number, dy: number) => g.at(op.x + dx * s, op.y + dy * s);
      const line = { thickness: s * 0.14, color: color(op.color, [0, 0, 0]) };
      page.drawLine({ start: p(0.1, 0.55), end: p(0.4, 0.85), ...line });
      page.drawLine({ start: p(0.4, 0.85), end: p(0.92, 0.15), ...line });
      return;
    }
    case "highlight":
    case "whiteout": {
      const page = pageAt(doc, op.page);
      const g = geometry(page);
      const a = g.at(op.x, op.y);
      const b = g.at(op.x + op.width, op.y + op.height);
      const box = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
      if (op.type === "whiteout") page.drawRectangle({ ...box, color: rgb(1, 1, 1) });
      else page.drawRectangle({ ...box, color: color(op.color, [1, 0.92, 0.23]), opacity: 0.45, blendMode: BlendMode.Multiply });
      return;
    }
    case "image": {
      const page = pageAt(doc, op.page);
      const g = geometry(page);
      const png = op.data[0] === 0x89 && op.data[1] === 0x50;
      const jpg = op.data[0] === 0xff && op.data[1] === 0xd8;
      if (!png && !jpg) throw new PdfError("Only PNG and JPG pictures can be placed on a PDF.");
      let image;
      try {
        image = png ? await doc.embedPng(op.data) : await doc.embedJpg(op.data);
      } catch {
        throw new PdfError("That picture is damaged.");
      }
      const height = op.height ?? (op.width * image.height) / image.width;
      page.drawImage(image, { ...g.at(op.x, op.y + height), width: op.width, height, rotate: degrees(g.rotation) });
      return;
    }
    case "add_page": {
      const count = doc.getPageCount();
      if (count >= MAX_PDF_PAGES) throw new PdfError(`A PDF can't have more than ${MAX_PDF_PAGES} pages here.`, 413);
      const at = op.at ?? count + 1;
      if (at < 1 || at > count + 1) throw new PdfError(`A new page can go at 1 to ${count + 1}.`);
      const like = geometry(pageAt(doc, Math.min(at, count)));
      doc.insertPage(at - 1, [op.width ?? like.width, op.height ?? like.height]);
      return;
    }
    case "add_pdf": {
      const at = op.at ?? doc.getPageCount() + 1;
      if (at < 1 || at > doc.getPageCount() + 1) throw new PdfError(`New pages can go at 1 to ${doc.getPageCount() + 1}.`);
      const added = await addable(op.data);
      if (doc.getPageCount() + added.getPageCount() > MAX_PDF_PAGES) throw new PdfError(`A PDF can't have more than ${MAX_PDF_PAGES} pages here.`, 413);
      (await doc.copyPages(added, added.getPageIndices())).forEach((page, i) => doc.insertPage(at - 1 + i, page));
      return;
    }
    case "delete_pages": {
      const gone = [...new Set(op.pages)].sort((a, b) => b - a);
      for (const n of gone) pageAt(doc, n);
      if (gone.length >= doc.getPageCount()) throw new PdfError("A PDF needs at least one page.");
      dropFields(doc, gone);
      for (const n of gone) doc.removePage(n - 1);
      return;
    }
    case "reorder": {
      const pages = doc.getPages();
      if (op.order.length !== pages.length || new Set(op.order).size !== pages.length || op.order.some((n) => !pages[n - 1]))
        throw new PdfError(`Give every page number from 1 to ${pages.length} once, in the new order.`);
      pages.forEach(ownAttributes);
      op.order.forEach((n, i) => {
        const page = pages[n - 1];
        const now = doc.getPages().indexOf(page);
        if (now === i) return;
        doc.removePage(now);
        doc.insertPage(i, page);
      });
      return;
    }
    case "rotate": {
      if (op.degrees % 90) throw new PdfError("Pages turn by 90, 180 or 270 degrees.");
      for (const n of op.pages ?? doc.getPages().map((_, i) => i + 1)) {
        const page = pageAt(doc, n);
        page.setRotation(degrees((((page.getRotation().angle + op.degrees) % 360) + 360) % 360));
      }
      return;
    }
    case "flatten": {
      const form = formOf(doc);
      if (!form) return;
      await settle(doc, fonts);
      form.flatten({ updateFieldAppearances: false });
      return;
    }
  }
}

async function finish(doc: PDFDocument, fonts: PdfFonts): Promise<Buffer> {
  await settle(doc, fonts);
  return Buffer.from(await doc.save({ updateFieldAppearances: false }));
}

/** The PDF with the changes made, in order. All of them or none. */
export async function editPdf(bytes: Uint8Array, ops: PdfOp[]): Promise<Buffer> {
  const doc = await loadPdf(bytes);
  const fonts = new PdfFonts(doc);
  try {
    for (const op of ops) await apply(doc, fonts, op);
    return await finish(doc, fonts);
  } catch (e) {
    if (e instanceof PdfError) throw e;
    throw new PdfError(`That edit couldn't be made: ${(e as Error).message.slice(0, 200)}`);
  }
}

/** PDFs one after another. Filled-in forms become fixed text, since fields don't survive copying. */
export async function mergePdfs(files: Uint8Array[]): Promise<Buffer> {
  if (files.reduce((n, f) => n + f.length, 0) > MAX_PDF_BYTES) throw new PdfError(`Together these are over ${MAX_PDF_BYTES / 1024 / 1024} MB, too big to merge.`, 413);
  const out = await PDFDocument.create();
  for (const bytes of files) {
    let doc = await loadPdf(bytes);
    try {
      if (formOf(doc)?.getFields().length) doc = await PDFDocument.load(await editPdf(bytes, [{ type: "flatten" }]));
      for (const page of await out.copyPages(doc, doc.getPageIndices())) out.addPage(page);
    } catch (e) {
      if (e instanceof PdfError) throw e;
      throw new PdfError("One of these PDFs is damaged and can't be merged.");
    }
    if (out.getPageCount() > MAX_PDF_PAGES) throw new PdfError(`Together these have more than ${MAX_PDF_PAGES} pages.`, 413);
  }
  return Buffer.from(await out.save());
}
