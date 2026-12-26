/** What's on one page of the open document: its form fields, its words, and where pictures are drawn. */
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import { rectShown, turnOf, toShown, type Rect, type Turn, type View } from "./geometry.ts";
import { printOf, type Run } from "./model.ts";

/** A form field's box on the page, as PDF.js describes it. */
export interface Widget {
  id: string;
  name: string;
  kind: "text" | "checkbox" | "radio" | "dropdown" | "list" | "signature";
  /** in the page's own space */
  rect: number[];
  view: View;
  /** the field's own rotation on top of the page's */
  turned: number;
  label: string;
  readOnly: boolean;
  multiline?: boolean;
  maxLength?: number;
  align?: "left" | "center" | "right";
  /** the text size the form asks for, in points; 0: to fit */
  fontSize: number;
  /** a radio button's own value */
  value?: string;
  /** which of its field's buttons this is */
  index: number;
  options?: { value: string; label: string }[];
  multiple?: boolean;
}

interface Annotation {
  id: string;
  subtype: string;
  fieldType?: string;
  fieldName?: string;
  rect: number[];
  rotation?: number;
  annotationFlags?: number;
  alternativeText?: string;
  readOnly?: boolean;
  multiLine?: boolean;
  maxLen?: number;
  textAlignment?: number | null;
  defaultAppearanceData?: { fontSize?: number };
  checkBox?: boolean;
  radioButton?: boolean;
  pushButton?: boolean;
  buttonValue?: string;
  options?: { exportValue: string; displayValue: string }[];
  combo?: boolean;
  multiSelect?: boolean;
}

/** Not shown at all: invisible, hidden or "no view" annotations. */
const UNSEEN = 1 | 2 | 32;

export function widgetsOf(annotations: Annotation[], view: View): Widget[] {
  const count = new Map<string, number>();
  const out: Widget[] = [];
  for (const a of annotations) {
    if (a.subtype !== "Widget" || !a.fieldName || (a.annotationFlags ?? 0) & UNSEEN || a.pushButton) continue;
    const kind = a.fieldType === "Tx" ? "text" : a.fieldType === "Sig" ? "signature" : a.fieldType === "Ch" ? (a.combo ? "dropdown" : "list") : a.radioButton ? "radio" : a.checkBox ? "checkbox" : null;
    if (!kind) continue;
    const index = count.get(a.fieldName) ?? 0;
    count.set(a.fieldName, index + 1);
    out.push({
      id: a.id,
      name: a.fieldName,
      kind,
      rect: a.rect,
      view,
      turned: a.rotation ?? 0,
      label: a.alternativeText || a.fieldName,
      readOnly: !!a.readOnly,
      multiline: a.multiLine,
      maxLength: a.maxLen || undefined,
      align: a.textAlignment === 1 ? "center" : a.textAlignment === 2 ? "right" : "left",
      fontSize: a.defaultAppearanceData?.fontSize ?? 0,
      value: a.buttonValue,
      index,
      options: a.options?.map((o) => ({ value: o.exportValue, label: o.displayValue })),
      multiple: a.multiSelect,
    });
  }
  return out;
}

export interface TextItem {
  str: string;
  transform: number[];
  width: number;
  height: number;
}

/** Words that read left to right on the page as shown, with the box each run covers. */
export function runsOf(items: TextItem[], view: View, turn: Turn): Run[] {
  const out: Run[] = [];
  for (const it of items) {
    if (!it.str?.trim()) continue;
    const [a = 1, b = 0, c = 0, d = 1, e = 0, f = 0] = it.transform;
    const along = Math.hypot(a, b) || 1;
    const up = Math.hypot(c, d) || 1;
    const u = { x: a / along, y: b / along };
    const v = { x: c / up, y: d / up };
    const height = it.height || up;
    const start = { x: e - v.x * height * 0.22, y: f - v.y * height * 0.22 };
    const end = { x: start.x + u.x * it.width + v.x * height * 1.15, y: start.y + u.y * it.width + v.y * height * 1.15 };
    const from = toShown(view, turn, e, f);
    const to = toShown(view, turn, e + u.x, f + u.y);
    if (to.x - from.x <= Math.abs(to.y - from.y)) continue;
    out.push({ text: it.str, ...rectShown(view, turn, [start.x, start.y, end.x, end.y]) });
  }
  return out;
}

/** Where pictures are drawn, in the page's own space, from its drawing instructions. */
export function picturesOf(ops: { fnArray: number[]; argsArray: unknown[] }, OPS: Record<string, number>): number[][] {
  type M = number[];
  const times = (m: M, n: M): M => [m[0]! * n[0]! + m[2]! * n[1]!, m[1]! * n[0]! + m[3]! * n[1]!, m[0]! * n[2]! + m[2]! * n[3]!, m[1]! * n[2]! + m[3]! * n[3]!, m[0]! * n[4]! + m[2]! * n[5]! + m[4]!, m[1]! * n[4]! + m[3]! * n[5]! + m[5]!];
  let ctm: M = [1, 0, 0, 1, 0, 0];
  const saved: M[] = [];
  const out: number[][] = [];
  ops.fnArray.forEach((fn, i) => {
    if (fn === OPS.save) saved.push(ctm);
    else if (fn === OPS.restore) ctm = saved.pop() ?? ctm;
    else if (fn === OPS.transform) ctm = times(ctm, ops.argsArray[i] as M);
    else if (fn === OPS.paintFormXObjectBegin) {
      saved.push(ctm);
      const matrix = (ops.argsArray[i] as [M | null])[0];
      if (matrix) ctm = times(ctm, matrix);
    } else if (fn === OPS.paintFormXObjectEnd) ctm = saved.pop() ?? ctm;
    else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject || fn === OPS.paintImageMaskXObject) {
      const xs = [ctm[4]!, ctm[4]! + ctm[0]!, ctm[4]! + ctm[2]!, ctm[4]! + ctm[0]! + ctm[2]!];
      const ys = [ctm[5]!, ctm[5]! + ctm[1]!, ctm[5]! + ctm[3]!, ctm[5]! + ctm[1]! + ctm[3]!];
      out.push([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]);
    }
  });
  return out;
}

/** Whether a picture sits in a box (a signature already put in its field). */
export const holds = (box: number[], pictures: number[][]) =>
  pictures.some(([x0, y0, x1, y1]) => {
    const x = (x0! + x1!) / 2;
    const y = (y0! + y1!) / 2;
    return x > Math.min(box[0]!, box[2]!) && x < Math.max(box[0]!, box[2]!) && y > Math.min(box[1]!, box[3]!) && y < Math.max(box[1]!, box[3]!);
  });

export interface PageData {
  widgets: Widget[];
  view: View;
  /** widgets of signature fields that already have a picture in them */
  signed: Set<string>;
}

const cache = new WeakMap<PDFDocumentProxy, Map<number, { data?: Promise<PageData>; text?: Promise<TextItem[]> }>>();
function entry(pdf: PDFDocumentProxy, src: number) {
  let pages = cache.get(pdf);
  if (!pages) cache.set(pdf, (pages = new Map()));
  let e = pages.get(src);
  if (!e) pages.set(src, (e = {}));
  return e;
}

export function pageData(pdf: PDFDocumentProxy, src: number, OPS: Record<string, number>): Promise<PageData> {
  return (entry(pdf, src).data ??= (async () => {
    const page: PDFPageProxy = await pdf.getPage(src);
    const view = page.view as View;
    const widgets = widgetsOf((await page.getAnnotations({ intent: "display" })) as Annotation[], view);
    const signed = new Set<string>();
    const signatures = widgets.filter((w) => w.kind === "signature");
    if (signatures.length) {
      const pictures = picturesOf(await page.getOperatorList(), OPS);
      for (const s of signatures) if (holds(s.rect, pictures)) signed.add(s.id);
    }
    return { widgets, view, signed };
  })());
}

function textItems(pdf: PDFDocumentProxy, src: number): Promise<TextItem[]> {
  return (entry(pdf, src).text ??= pdf.getPage(src).then(async (p) => (await p.getTextContent()).items.filter((i) => "str" in i) as unknown as TextItem[]));
}

export async function textRuns(pdf: PDFDocumentProxy, src: number, turn: number): Promise<Run[]> {
  const [page, items] = await Promise.all([pdf.getPage(src), textItems(pdf, src)]);
  return runsOf(items, page.view as View, turnOf(turn));
}

/** The page's words, for knowing it again if the file changes. */
export const pageWords = (pdf: PDFDocumentProxy, src: number): Promise<string> => textItems(pdf, src).then((items) => printOf(items.map((i) => i.str)));

/** Where a widget is on its page turned `turn`. */
export const widgetRect = (w: Widget, turn: Turn): Rect => rectShown(w.view, turn, w.rect);
