/**
 * The small picture on a file's card: a PDF's first page, a doc's first lines, a table's first
 * rows, the photo itself. Made only for cards on screen, a few at a time, from as little of the
 * file as will do, and kept by version. Nothing in a file is ever run: words are drawn as words, a
 * PDF is drawn by PDF.js with its scripts off, and a picture goes through <img>.
 */
import type { DriveEntry } from "@bubble-ai/core/src/drive.ts";
import { driveBlob, driveHead } from "./driveApi.ts";
import { kindOf, parseCsv } from "./paths.ts";

export type Preview = { kind: "picture"; url: string } | { kind: "page"; url: string } | { kind: "words"; lines: Line[]; code: boolean } | { kind: "table"; rows: string[][] };
export interface Line {
  text: string;
  head?: boolean;
}

/** how much of a file is read for its picture, and the biggest one that's opened whole */
const HEAD = 24_000;
const WHOLE = { pdf: 20_000_000, image: 20_000_000, sheet: 8_000_000 };
/** a card's picture is at most this wide on a sharp screen */
const WIDE = 560;

/** A doc's first lines as plain words: no heading marks, ticks, links or table bars. */
export function firstLines(text: string, md: boolean, max = 16): Line[] {
  const out: Line[] = [];
  let body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  if (md) body = body.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
  for (const raw of body.split(/\r?\n/)) {
    if (out.length >= max) break;
    if (!md) {
      if (raw.trim() || out.length) out.push({ text: raw.slice(0, 120) });
      continue;
    }
    if (!raw.trim() || /^\s*(```|~~~|---+\s*$|\|?[\s:|-]+\|?$)/.test(raw)) continue;
    const head = /^\s{0,3}#{1,6}\s+/.test(raw);
    const plain = raw
      .replace(/^\s{0,3}#{1,6}\s+/, "")
      .replace(/^\s*>\s?/, "")
      .replace(/^(\s*)[-*+]\s+(\[[ xX]\]\s+)?/, "$1• ")
      .replace(/!?\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/g, (_m, t: string, a?: string) => a ?? t)
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/(\*\*|__|`|~~)/g, "")
      .replace(/^\s*\|\s*|\s*\|\s*$/g, "")
      .replace(/\s*\|\s*/g, "   ");
    if (plain.trim()) out.push({ text: plain.slice(0, 160), ...(head ? { head } : {}) });
  }
  return out;
}

async function picture(blob: Blob, wide: number): Promise<string> {
  try {
    const whole = await createImageBitmap(blob);
    const k = Math.min(1, wide / whole.width);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(whole.width * k));
    canvas.height = Math.max(1, Math.round(whole.height * k));
    canvas.getContext("2d")!.drawImage(whole, 0, 0, canvas.width, canvas.height);
    whole.close();
    const small = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/webp", 0.85));
    if (small) return URL.createObjectURL(small);
  } catch {
    // an SVG, or a kind this browser only shows as an <img>
  }
  return URL.createObjectURL(blob);
}

async function pdfPage(ref: string): Promise<string | null> {
  const { openPdf } = await import("./pdf/pdfjs.ts");
  const doc = await openPdf(await (await driveBlob(ref)).arrayBuffer());
  try {
    const page = await doc.getPage(1);
    const { width } = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: (104 * 2.5) / width });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(Math.min(viewport.height, viewport.width * 1.6));
    await page.render({ canvas, viewport }).promise;
    const shot = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/png"));
    return shot && URL.createObjectURL(shot);
  } finally {
    void doc.loadingTask.destroy();
  }
}

const TYPES: Record<string, string> = { svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", bmp: "image/bmp" };

async function make(e: DriveEntry): Promise<Preview | null> {
  const ref = e.id ?? e.path;
  const size = e.size ?? 0;
  if (!size) return null;
  const words = async () => new TextDecoder().decode(await driveHead(ref, HEAD));
  switch (kindOf(e)) {
    case "image": {
      if (size > WHOLE.image) return null;
      const blob = await driveBlob(ref);
      return { kind: "picture", url: await picture(new Blob([blob], { type: TYPES[e.name.split(".").pop()!.toLowerCase()] ?? blob.type }), WIDE) };
    }
    case "pdf": {
      const url = size > WHOLE.pdf ? null : await pdfPage(ref);
      return url ? { kind: "page", url } : null;
    }
    case "doc":
    case "text": {
      const md = kindOf(e) === "doc";
      const lines = firstLines(await words(), md);
      return lines.length ? { kind: "words", lines, code: !md && !/\.txt$/i.test(e.name) } : null;
    }
    case "csv": {
      const { rows } = parseCsv(await words(), /\.tsv$/i.test(e.name) ? "\t" : ",", 7);
      return rows.length ? { kind: "table", rows } : null;
    }
    case "sheet": {
      if (size > WHOLE.sheet) return null;
      const { sheetHead } = await import("./sheet.ts");
      const rows = await sheetHead(new Uint8Array(await (await driveBlob(ref)).arrayBuffer()));
      return rows.length ? { kind: "table", rows } : null;
    }
    default:
      return null;
  }
}

/** Kinds that have a picture at all; the rest show their icon. */
export const hasPreview = (e: DriveEntry) => e.kind === "file" && !!e.size && ["image", "pdf", "doc", "text", "csv", "sheet"].includes(kindOf(e));
/** One version of one file. */
export const previewKey = (e: DriveEntry) => `${e.id ?? e.path}:${e.version ?? e.updatedAt ?? ""}`;

// --- a few at a time, newest asked for first, and the last couple of hundred kept --------------------

const KEPT = 240;
const AT_ONCE = 3;
const made = new Map<string, Preview | null>();
interface Job {
  key: string;
  entry: DriveEntry;
  tell: ((p: Preview | null) => void)[];
}
let waiting: Job[] = [];
let running = 0;

export const madeAlready = (e: DriveEntry): Preview | null | undefined => made.get(previewKey(e));

function next() {
  while (running < AT_ONCE && waiting.length) {
    const job = waiting.shift()!;
    running++;
    void make(job.entry)
      .catch(() => null)
      .then((p) => {
        made.set(job.key, p);
        for (const [key, old] of made) {
          if (made.size <= KEPT) break;
          made.delete(key);
          if (old && "url" in old) URL.revokeObjectURL(old.url);
        }
        job.tell.forEach((tell) => tell(p));
        running--;
        next();
      });
  }
}

/** Ask for a file's picture; the answer takes it back (scrolled away before its turn came). */
export function askPreview(entry: DriveEntry, tell: (p: Preview | null) => void): () => void {
  const key = previewKey(entry);
  const has = made.get(key);
  if (has !== undefined) return tell(has), () => {};
  let job = waiting.find((j) => j.key === key);
  if (!job) waiting.push((job = { key, entry, tell: [] }));
  job.tell.push(tell);
  next();
  return () => {
    job.tell = job.tell.filter((t) => t !== tell);
    if (!job.tell.length) waiting = waiting.filter((j) => j !== job);
  };
}
