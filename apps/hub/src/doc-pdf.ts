/**
 * A markdown doc as a clean PDF: headings, lists, bold and italic, links, tables, code, quotes and
 * page numbers. Its own small reader, not a full markdown engine; anything else prints as written.
 */
import { PDFDocument, PDFHexString, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { PdfError, PdfFonts, printable } from "./pdf.ts";

export const MAX_EXPORT_CHARS = 300_000;

interface Run {
  text: string;
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
  link?: string;
}

type Block =
  | { type: "heading"; level: number; text: string }
  | { type: "para" | "quote"; text: string }
  | { type: "item"; depth: number; mark: string; text: string }
  | { type: "code"; lines: string[] }
  | { type: "table"; rows: string[][] }
  | { type: "rule" };

const FENCE = /^\s*(```|~~~)/;
// these run on whatever was typed, on the hub's one thread: each must stay quick on any line
const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*)$/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const QUOTE = /^ {0,3}>\s?/;

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "")
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, "|"));

const isRule = (line: string) => /^ {0,3}[-*_]/.test(line) && /^(-{3,}|\*{3,}|_{3,})$/.test(line.replace(/[ \t]+/g, ""));
const isDivider = (line: string) => line.includes("|") && line.includes("-") && cells(line).every((c) => /^:?-+:?$/.test(c));

/** A heading's words, without the closing #s some people write. */
function title(rest: string) {
  const text = rest.trimEnd();
  let end = text.length;
  while (text[end - 1] === "#") end--;
  return end === 0 || /\s/.test(text[end - 1]) ? text.slice(0, end).trimEnd() : text;
}

export function blocks(markdown: string): Block[] {
  const lines = markdown.split("\n");
  const out: Block[] = [];
  let i = 0;
  // front matter is for the app, not the reader
  if (lines[0] === "---") {
    const end = lines.indexOf("---", 1);
    if (end > 0) i = end + 1;
  }
  const tableAt = (n: number) => lines[n].includes("|") && n + 1 < lines.length && isDivider(lines[n + 1]);
  const starts = (n: number) => FENCE.test(lines[n]) || HEADING.test(lines[n]) || isRule(lines[n]) || ITEM.test(lines[n]) || QUOTE.test(lines[n]) || tableAt(n);
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) i++;
    else if (FENCE.test(line)) {
      const fence = FENCE.exec(line)![1];
      const code: string[] = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith(fence); i++) code.push(lines[i]);
      i++;
      out.push({ type: "code", lines: code });
    } else if (HEADING.test(line)) {
      const m = HEADING.exec(line)!;
      out.push({ type: "heading", level: m[1].length, text: title(m[2]) });
      i++;
    } else if (isRule(line)) {
      out.push({ type: "rule" });
      i++;
    } else if (tableAt(i)) {
      const rows = [cells(line)];
      for (i += 2; i < lines.length && lines[i].includes("|") && lines[i].trim(); i++) rows.push(cells(lines[i]));
      out.push({ type: "table", rows });
    } else if (ITEM.test(line)) {
      const m = ITEM.exec(line)!;
      let text = m[3];
      const task = /^\[([ xX])\]\s+/.exec(text);
      if (task) text = text.slice(task[0].length);
      for (i++; i < lines.length && /^\s+\S/.test(lines[i]) && !starts(i); i++) text += ` ${lines[i].trim()}`;
      const depth = Math.min(Math.floor(m[1].replace(/\t/g, "    ").length / 2), 6);
      out.push({ type: "item", depth, mark: task ? (task[1] === " " ? "[ ]" : "[x]") : /\d/.test(m[2]) ? m[2].replace(")", ".") : "•", text });
    } else if (QUOTE.test(line)) {
      const quote: string[] = [];
      for (; i < lines.length && QUOTE.test(lines[i]); i++) quote.push(lines[i].replace(QUOTE, ""));
      out.push({ type: "quote", text: quote.join(" ") });
    } else {
      let text = line.trim();
      for (i++; i < lines.length && lines[i].trim() && !starts(i); i++) text += (/( {2}|\\)$/.test(lines[i - 1]) ? "\n" : " ") + lines[i].trim();
      out.push({ type: "para", text: text.replace(/\\\n/g, "\n") });
    }
  }
  return out;
}

const INLINE = /\\([\\`*_{}[\]()#+\-.!|>~<])|(`+)([^`]|[^`][\s\S]*?[^`])\2(?!`)|(!?)\[((?:[^[\]]|\[[^\]]*\])*)\]\(\s{0,8}<?([^()\s>]*(?:\([^()\s]*\)[^()\s>]*)?)>?(?:\s{1,8}"[^"]*")?\s{0,8}\)|(\*\*|__)(?=\S)([\s\S]*?\S)\7|(\*|_)(?=[^\s*_])([\s\S]*?[^\s\\])\9|~~([\s\S]+?)~~|<((?:https?:\/\/|mailto:)[^\s>]+)>|(https?:\/\/[^\s<>)\]]+)|\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g;

const safeLink = (url: string) => (/^(https?:\/\/|mailto:)/i.test(url) ? url : undefined);

export function runs(text: string, style: Omit<Run, "text"> = {}, depth = 0): Run[] {
  const out: Run[] = [];
  const plain = (t: string) => t && out.push({ ...style, text: t });
  // a very long unbroken paragraph isn't worth searching for marks
  if (depth > 4 || text.length > 20_000) {
    plain(text);
    return out;
  }
  let from = 0;
  for (const m of text.matchAll(INLINE)) {
    const [all, escaped, , code, bang, label, url, strong, strongText, em, emText, struck, angle, bare, wiki, wikiLabel] = m;
    const delimiter = strong ?? em;
    // snake_case and the like aren't emphasis
    if (delimiter?.[0] === "_" && (/[\p{L}\p{N}]/u.test(text[m.index - 1] ?? "") || /[\p{L}\p{N}]/u.test(text[m.index + all.length] ?? ""))) continue;
    plain(text.slice(from, m.index));
    from = m.index + all.length;
    if (escaped !== undefined) plain(escaped);
    else if (code !== undefined) out.push({ ...style, code: true, text: code.trim() });
    else if (label !== undefined) {
      if (bang) plain(label ? `[picture: ${label}]` : "[picture]");
      else out.push(...runs(label || url, { ...style, link: safeLink(url) }, depth + 1));
    } else if (strong) out.push(...runs(strongText, { ...style, bold: true }, depth + 1));
    else if (em) out.push(...runs(emText, { ...style, italic: true }, depth + 1));
    else if (struck !== undefined) out.push(...runs(struck, style, depth + 1));
    else if (angle ?? bare) out.push({ ...style, link: angle ?? bare, text: angle ?? bare });
    else plain(wikiLabel ?? wiki);
  }
  plain(text.slice(from));
  return out;
}

const PAGE = { width: 612, height: 792, margin: 64 };
const BODY = 11;
const LEADING = 1.45;
const WIDTH = PAGE.width - PAGE.margin * 2;
const INK = rgb(0.1, 0.1, 0.1);
const GREY = rgb(0.45, 0.45, 0.45);
const LINE = rgb(0.8, 0.8, 0.8);
const SHADE = rgb(0.955, 0.955, 0.955);
const BLUE = rgb(0.06, 0.33, 0.72);

interface Piece {
  text: string;
  font: PDFFont;
  size: number;
  width: number;
  link?: string;
}

class Sheet {
  page!: PDFPage;
  y = 0;

  constructor(readonly doc: PDFDocument, readonly fonts: PdfFonts, private faces: Record<"plain" | "bold" | "italic" | "both" | "mono", PDFFont>) {
    this.newPage();
  }

  newPage() {
    this.page = this.doc.addPage([PAGE.width, PAGE.height]);
    this.y = PAGE.height - PAGE.margin;
  }

  get atTop() {
    return this.y >= PAGE.height - PAGE.margin;
  }

  room(height: number) {
    if (this.y - height < PAGE.margin && !this.atTop) this.newPage();
  }

  gap(height: number) {
    if (!this.atTop) this.y -= height;
  }

  private face(r: Run): PDFFont {
    if (r.code) return this.faces.mono;
    return this.faces[r.bold && r.italic ? "both" : r.bold ? "bold" : r.italic ? "italic" : "plain"];
  }

  /** Words of these runs, laid into lines no wider than `width`. */
  lines(list: Run[], size: number, width: number): Piece[][] {
    const out: Piece[][] = [[]];
    let used = 0;
    const next = () => {
      out.push([]);
      used = 0;
    };
    for (const run of list) {
      const s = run.code ? size * 0.92 : size;
      for (const token of printable(run.text).split(/(\n| +)/)) {
        if (!token) continue;
        if (token === "\n") {
          next();
          continue;
        }
        const parts = this.fonts.pieces(token, this.face(run)).map((p) => ({ ...p, size: s, link: run.link, width: p.font.widthOfTextAtSize(p.text, s) }));
        const total = parts.reduce((n, p) => n + p.width, 0);
        const space = token.trim() === "";
        if (used + total > width && used > 0) {
          next();
          if (space) continue;
        }
        if (total <= width) {
          out.at(-1)!.push(...parts);
          used += total;
          continue;
        }
        // a word longer than the line breaks where it has to
        for (const p of parts)
          for (const ch of p.text) {
            const w = p.font.widthOfTextAtSize(ch, s);
            if (used + w > width && used > 0) next();
            const last = out.at(-1)!.at(-1);
            if (last && last.font === p.font && last.link === p.link && last.size === s) {
              last.text += ch;
              last.width += w;
            } else out.at(-1)!.push({ ...p, text: ch, width: w });
            used += w;
          }
      }
    }
    return out;
  }

  line(pieces: Piece[], x: number, baseline: number, colour = INK) {
    let linkFrom = x;
    pieces.forEach((p, i) => {
      this.page.drawText(p.text, { x, y: baseline, size: p.size, font: p.font, color: p.link ? BLUE : colour });
      if (p.link && pieces[i - 1]?.link !== p.link) linkFrom = x;
      x += p.width;
      // one underline and one clickable box per link on a line, not one per word
      if (p.link && pieces[i + 1]?.link !== p.link) this.link(p.link, linkFrom, x, baseline, p.size);
    });
  }

  private link(url: string, from: number, to: number, baseline: number, size: number) {
    this.page.drawLine({ start: { x: from, y: baseline - 1.5 }, end: { x: to, y: baseline - 1.5 }, thickness: 0.5, color: BLUE });
    const action = this.doc.context.obj({ Type: "Action", S: "URI", URI: PDFHexString.of(Buffer.from(encodeURI(decodeSafe(url)), "ascii").toString("hex")) });
    this.page.node.addAnnot(this.doc.context.register(this.doc.context.obj({ Type: "Annot", Subtype: "Link", Rect: [from, baseline - 3, to, baseline + size], Border: [0, 0, 0], A: action })));
  }

  /** A wrapped block of text, going to the next page as needed. */
  text(list: Run[], size: number, indent: number, colour = INK, before?: (baseline: number) => void) {
    const step = size * LEADING;
    this.lines(list, size, WIDTH - indent).forEach((pieces, i) => {
      this.room(step);
      const baseline = this.y - size;
      if (i === 0) before?.(baseline);
      this.line(pieces, PAGE.margin + indent, baseline, colour);
      this.y -= step;
    });
  }

  code(source: string[]) {
    const size = 9;
    const step = size * 1.4;
    this.gap(6);
    for (const raw of source.length ? source : [""]) {
      for (const pieces of this.lines([{ text: raw || " ", code: true }], size / 0.92, WIDTH - 16)) {
        this.room(step);
        this.page.drawRectangle({ x: PAGE.margin, y: this.y - step, width: WIDTH, height: step, color: SHADE });
        this.line(pieces, PAGE.margin + 8, this.y - size);
        this.y -= step;
      }
    }
    this.y -= 6;
  }

  table(rows: string[][]) {
    const size = 9.5;
    const step = size * 1.4;
    const pad = 5;
    const count = Math.min(rows.reduce((n, r) => Math.max(n, r.length), 1), 20);
    const content = rows.map((row, i) => Array.from({ length: count }, (_, c) => runs(row[c] ?? "", i === 0 ? { bold: true } : {})));
    const widest = (list: Run[]) => this.lines(list, size, 10_000).reduce((most, l) => Math.max(most, l.reduce((n, p) => n + p.width, 0)), 0);
    const natural = Array.from({ length: count }, (_, c) => content.reduce((most, row) => Math.max(most, widest(row[c])), 0) + pad * 2 + 1);
    const total = natural.reduce((a, b) => a + b, 0);
    // fits: as wide as it needs. Too wide: each column keeps a floor and shares the rest by need
    const floor = Math.min(48, WIDTH / count);
    const spare = WIDTH - floor * count;
    const wide = total <= WIDTH ? natural : natural.map((n) => floor + (spare * n) / total);
    const laid = content.map((row) => row.map((list, c) => this.lines(list, size, wide[c] - pad * 2)));
    const draw = (row: Piece[][][], from: number, to: number, header: boolean) => {
      const height = (to - from) * step + pad * 2;
      let x = PAGE.margin;
      row.forEach((cell, c) => {
        this.page.drawRectangle({ x, y: this.y - height, width: wide[c], height, borderColor: LINE, borderWidth: 0.6, ...(header ? { color: SHADE } : {}) });
        cell.slice(from, to).forEach((pieces, i) => this.line(pieces, x + pad, this.y - pad - size - i * step + 1));
        x += wide[c];
      });
      this.y -= height;
    };
    const tall = (row: Piece[][][]) => Math.max(...row.map((cell) => cell.length));
    const fit = () => Math.floor((this.y - PAGE.margin - pad * 2) / step);
    this.gap(6);
    laid.forEach((row, i) => {
      const height = tall(row) * step + pad * 2;
      if (this.y - height < PAGE.margin && height < PAGE.height - PAGE.margin * 2 - step * 3) {
        this.newPage();
        if (i > 0) draw(laid[0], 0, Math.min(tall(laid[0]), 3), true);
      }
      // a row taller than a page is cut across pages
      for (let from = 0; from < tall(row); ) {
        if (fit() < 1) this.newPage();
        const to = Math.min(tall(row), from + Math.max(1, fit()));
        draw(row, from, to, i === 0);
        from = to;
      }
    });
    this.y -= 8;
  }
}

function decodeSafe(url: string) {
  try {
    return decodeURI(url);
  } catch {
    return url;
  }
}

export async function markdownToPdf(markdown: string, title: string): Promise<Buffer> {
  if (markdown.length > MAX_EXPORT_CHARS) throw new PdfError("This doc is too long to export in one piece. Split it first.", 413);
  const doc = await PDFDocument.create();
  doc.setTitle(title);
  const fonts = new PdfFonts(doc);
  const source = printable(markdown);
  await fonts.prepare([source, "•"]);
  const sheet = new Sheet(doc, fonts, {
    plain: await fonts.standard(StandardFonts.Helvetica),
    bold: await fonts.standard(StandardFonts.HelveticaBold),
    italic: await fonts.standard(StandardFonts.HelveticaOblique),
    both: await fonts.standard(StandardFonts.HelveticaBoldOblique),
    mono: await fonts.standard(StandardFonts.Courier),
  });
  const sizes = [22, 17, 14, 12, 11, 11];
  let previous: Block["type"] | null = null;
  for (const b of blocks(source)) {
    if (previous === "item" && b.type !== "item") sheet.gap(6);
    previous = b.type;
    if (b.type === "heading") {
      const size = sizes[b.level - 1];
      sheet.gap(size * 0.8);
      // a heading never sits alone at the foot of a page
      sheet.room(size * LEADING + BODY * LEADING * 2);
      sheet.text(runs(b.text, { bold: true }), size, 0);
      sheet.gap(4);
    } else if (b.type === "para") {
      sheet.text(runs(b.text), BODY, 0);
      sheet.gap(8);
    } else if (b.type === "quote") {
      sheet.text(runs(b.text), BODY, 16, GREY, () => sheet.page.drawRectangle({ x: PAGE.margin + 2, y: sheet.y - BODY * LEADING + 3, width: 2, height: BODY * LEADING - 2, color: LINE }));
      sheet.gap(8);
    } else if (b.type === "item") {
      const indent = 20 + b.depth * 18;
      const mark = sheet.lines([{ text: b.mark }], BODY, 60)[0];
      const wide = mark.reduce((n, p) => n + p.width, 0);
      sheet.text(runs(b.text), BODY, indent, INK, (baseline) => sheet.line(mark, PAGE.margin + indent - wide - 6, baseline));
      sheet.gap(2);
    } else if (b.type === "code") sheet.code(b.lines);
    else if (b.type === "table") sheet.table(b.rows);
    else {
      sheet.gap(6);
      sheet.room(12);
      sheet.page.drawLine({ start: { x: PAGE.margin, y: sheet.y - 4 }, end: { x: PAGE.margin + WIDTH, y: sheet.y - 4 }, thickness: 0.8, color: LINE });
      sheet.y -= 14;
    }
  }
  const pages = doc.getPages();
  const font = await fonts.standard(StandardFonts.Helvetica);
  pages.forEach((page, i) => {
    const label = `${i + 1} of ${pages.length}`;
    page.drawText(label, { x: (PAGE.width - font.widthOfTextAtSize(label, 9)) / 2, y: 32, size: 9, font, color: GREY });
  });
  return Buffer.from(await doc.save());
}
