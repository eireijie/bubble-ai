/**
 * What's been changed in an open PDF, before and after it's saved. A change names its page by a key,
 * not a number, so it still means the same page after pages are moved or deleted; numbers are worked
 * out only when the change is sent (toOps). Positions are points on the page as shown (geometry.ts).
 */
import { inside, round, turnOf, turnRect, type Rect, type Size, type Turn } from "./geometry.ts";

export type FieldValue = string | boolean | string[] | null;
export type Values = Record<string, FieldValue>;

/** One page as it stands: the loaded document's page `src`, turned to `turn`. */
export interface Sheet extends Size {
  key: string;
  /** 1-based page of the loaded document, or null for one that document doesn't have (added since) */
  src: number | null;
  /** its whole rotation, not just what changed */
  turn: Turn;
}

export interface Mark extends Rect {
  id: string;
  type: "text" | "check" | "highlight" | "whiteout" | "image";
  page: string;
  /** the page's rotation when this was put on it */
  turn: Turn;
  text?: string;
  /** text size in points */
  size?: number;
  /** a picture, as a data: URL */
  data?: string;
  /** the words on the page when this was made, to know the page again if the file changes */
  print?: string;
}

export type Edit =
  | { kind: "fill"; name: string; value: FieldValue; before: FieldValue; label?: string }
  | { kind: "mark"; mark: Mark }
  | { kind: "rotate"; page: string; degrees: 90 | 180 | 270 }
  | { kind: "delete"; pages: string[] }
  | { kind: "order"; order: string[]; before: string[] }
  | { kind: "add"; key: string; at: number; width: number; height: number }
  | { kind: "insert"; from?: string; data?: string; at: number; pages: (Size & { key: string })[] };

/** One thing the person did: undone and redone as a whole. */
export interface Step {
  id: string;
  edits: Edit[];
}

/** The server's operations (apps/hub/src/pdf.ts), as far as this screen uses them. */
export type Op =
  | { type: "fill"; fields: Record<string, string | boolean | string[]> }
  | { type: "text"; page: number; x: number; y: number; text: string; size: number; width?: number }
  | { type: "check"; page: number; x: number; y: number; size: number }
  | { type: "highlight" | "whiteout"; page: number; x: number; y: number; width: number; height: number }
  | { type: "image"; page: number; x: number; y: number; width: number; height: number; data: string }
  | { type: "rotate"; pages: number[]; degrees: number }
  | { type: "delete_pages"; pages: number[] }
  | { type: "reorder"; order: number[] }
  | { type: "add_page"; at: number; width: number; height: number }
  | { type: "add_pdf"; at: number; from?: string; data?: string };

let counter = 0;
export const newKey = (prefix = "k") => `${prefix}${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

// --- replay -------------------------------------------------------------------------------------

const put = <T>(all: T[], at: number, more: T[]): T[] => [...all.slice(0, at), ...more, ...all.slice(at)];

function applyEdit(sheets: Sheet[], e: Edit): Sheet[] {
  switch (e.kind) {
    case "rotate":
      return sheets.map((s) => (s.key === e.page ? { ...s, turn: turnOf(s.turn + e.degrees), ...(e.degrees % 180 ? { width: s.height, height: s.width } : {}) } : s));
    case "delete":
      return sheets.filter((s) => !e.pages.includes(s.key));
    case "order": {
      const at = new Map(e.order.map((k, i) => [k, i]));
      return [...sheets].sort((a, b) => (at.get(a.key) ?? sheets.length) - (at.get(b.key) ?? sheets.length));
    }
    case "add":
      return put(sheets, e.at - 1, [{ key: e.key, src: null, turn: 0, width: e.width, height: e.height }]);
    case "insert":
      return put(sheets, e.at - 1, e.pages.map((p) => ({ ...p, src: null, turn: 0 })));
    default:
      return sheets;
  }
}

/** The pages after these changes. */
export const replay = (sheets: Sheet[], steps: Step[]): Sheet[] => steps.reduce((all, step) => step.edits.reduce(applyEdit, all), sheets);

/** What each form field holds after these changes. */
export function fieldValues(base: Values, steps: Step[]): Values {
  const out = { ...base };
  for (const step of steps) for (const e of step.edits) if (e.kind === "fill") out[e.name] = e.value;
  return out;
}

export const marksOf = (steps: Step[]): Mark[] => steps.flatMap((s) => s.edits.flatMap((e) => (e.kind === "mark" ? [e.mark] : [])));

/** A mark's place on its page as the page is turned now. */
export function placeOf(mark: Mark, sheet: Sheet): Rect {
  const by = turnOf(sheet.turn - mark.turn);
  return turnRect(mark, by % 180 ? { width: sheet.height, height: sheet.width } : sheet, by);
}

// --- to the server ------------------------------------------------------------------------------

/** These steps as server operations, starting from the pages the server has; `sheets` is how it ends up. */
export function toOps(start: Sheet[], steps: Step[]): { ops: Op[]; sheets: Sheet[] } {
  const ops: Op[] = [];
  let sheets = start;
  const number = (key: string) => sheets.findIndex((s) => s.key === key) + 1;
  for (const e of steps.flatMap((s) => s.edits)) {
    switch (e.kind) {
      case "fill": {
        if (e.value === null) break;
        const last = ops.at(-1);
        if (last?.type === "fill") last.fields[e.name] = e.value;
        else ops.push({ type: "fill", fields: { [e.name]: e.value } });
        break;
      }
      case "mark": {
        const page = number(e.mark.page);
        if (!page) break;
        const at = placeOf(e.mark, sheets[page - 1]!);
        const m = e.mark;
        const spot = { page, x: round(at.x), y: round(at.y) };
        const box = { ...spot, width: round(Math.max(1, at.width)), height: round(Math.max(1, at.height)) };
        if (m.type === "text") ops.push({ type: "text", ...spot, text: m.text ?? "", size: m.size ?? 12, width: round(Math.max(1, at.width)) });
        else if (m.type === "check") ops.push({ type: "check", ...spot, size: round(at.width) });
        else if (m.type === "image") ops.push({ type: "image", ...box, data: (m.data ?? "").replace(/^data:[^,]*,/, "") });
        else ops.push({ type: m.type, ...box });
        break;
      }
      case "rotate": {
        const page = number(e.page);
        if (page) ops.push({ type: "rotate", pages: [page], degrees: e.degrees });
        break;
      }
      case "delete": {
        const pages = e.pages.map(number).filter(Boolean);
        if (pages.length && pages.length < sheets.length) ops.push({ type: "delete_pages", pages });
        break;
      }
      case "order": {
        const after = applyEdit(sheets, e);
        const order = after.map((s) => number(s.key));
        if (order.some((n, i) => n !== i + 1)) ops.push({ type: "reorder", order });
        break;
      }
      case "add":
        ops.push({ type: "add_page", at: Math.min(e.at, sheets.length + 1), width: round(e.width), height: round(e.height) });
        break;
      case "insert":
        ops.push({ type: "add_pdf", at: Math.min(e.at, sheets.length + 1), from: e.from, data: e.data });
        break;
    }
    sheets = applyEdit(sheets, e);
  }
  return { ops, sheets };
}

/** The change that takes `e` back without going to an earlier version, when there is one. */
export function invert(e: Edit): Edit | null {
  switch (e.kind) {
    case "fill":
      // a radio button or list can't be set back to nothing
      return e.before === null || (e.before === "" && e.value !== "" && typeof e.value !== "boolean" && e.label === "choice") ? null : { ...e, value: e.before, before: e.value };
    case "rotate":
      return { ...e, degrees: turnOf(360 - e.degrees) as 90 | 180 | 270 };
    case "order":
      return { kind: "order", order: e.before, before: e.order };
    case "add":
      return { kind: "delete", pages: [e.key] };
    default:
      return null;
  }
}

/** A whole step taken back, or null when any part of it can't be. */
export function invertStep(step: Step): Step | null {
  const edits = [...step.edits].reverse().map(invert);
  return edits.every((e): e is Edit => e !== null) ? { id: newKey("s"), edits } : null;
}

// --- when the file changed under us ---------------------------------------------------------------

const same = (a: FieldValue | undefined, b: FieldValue | undefined) => JSON.stringify(a ?? "") === JSON.stringify(b ?? "");
const sized = (a: Size, b: Size) => Math.abs(a.width - b.width) < 1 && Math.abs(a.height - b.height) < 1;

/** A page's words, for knowing it again. */
export const printOf = (words: string[]) => words.map((w) => w.trim()).filter(Boolean).join("\n").slice(0, 3000);
/** Whether a page still has everything it said before (more may have been added). */
export function stillThere(before: string, now: string): boolean {
  const have = new Set(now.split("\n"));
  return before.split("\n").every((w) => !w || have.has(w));
}

export interface Clash {
  label: string;
  /** what to do if the person says to add it anyway; null when it can't be done safely */
  mine: Edit | null;
}

export interface Rebased {
  /** the new document's pages, keeping the old keys where the page is the same one */
  sheets: Sheet[];
  steps: Step[];
  clashes: Clash[];
}

export function describeEdit(e: Edit, sheets: Sheet[]): string {
  const n = (key: string) => sheets.findIndex((s) => s.key === key) + 1;
  switch (e.kind) {
    case "fill":
      return e.name;
    case "mark": {
      const what = { text: "Your text", check: "A check mark", highlight: "A highlight", whiteout: "White out", image: "Your signature" }[e.mark.type];
      return `${what} on page ${n(e.mark.page) || "?"}`;
    }
    case "rotate":
      return `Turning page ${n(e.page) || "?"}`;
    case "delete":
      return e.pages.length === 1 ? `Deleting page ${n(e.pages[0]!) || "?"}` : "Deleting pages";
    case "order":
      return "The new page order";
    case "add":
      return "A blank page";
    case "insert":
      return "Pages from another PDF";
  }
}

/**
 * Put changes that aren't saved yet onto a document someone else has changed. `was` and `wasValues`
 * are the file as we last knew it on the server; `fresh` is the new document's pages (with keys of
 * their own). A change is kept when it still means what it did; otherwise it's a clash to ask about.
 */
export async function rebase(was: Sheet[], wasValues: Values, fresh: Sheet[], values: Values, steps: Step[], words: (src: number) => Promise<string>): Promise<Rebased> {
  const unmoved = fresh.length === was.length && fresh.every((s, i) => sized(s, was[i]!) && s.turn === was[i]!.turn);
  const sheets = fresh.map((s) => ({ ...s }));
  const taken = new Set<number>();
  const claim = (i: number, key: string) => {
    sheets[i] = { ...sheets[i]!, key };
    taken.add(i);
  };
  // pages that carry something of ours, found again by their words
  const marks = marksOf(steps);
  const found = new Map<string, number>();
  for (const mark of marks) {
    const i = was.findIndex((s) => s.key === mark.page);
    if (i < 0 || found.has(mark.page)) continue;
    const here = fresh[i] && sized(fresh[i]!, was[i]!);
    if (here && (!mark.print || stillThere(mark.print, await words(fresh[i]!.src!)))) found.set(mark.page, i);
    else if (mark.print) {
      const matches: number[] = [];
      // a few hundred pages at most are worth reading for this
      for (let j = 0; j < Math.min(fresh.length, 500) && matches.length < 2; j++) if (sized(fresh[j]!, was[i]!) && (await words(fresh[j]!.src!)) === mark.print) matches.push(j);
      if (matches.length === 1) found.set(mark.page, matches[0]!);
    }
  }
  for (const [key, i] of found) if (!taken.has(i)) claim(i, key);
  // and the rest where they were
  was.forEach((s, i) => {
    if (fresh[i] && !taken.has(i) && !sheets.some((x) => x.key === s.key) && sized(fresh[i]!, s)) claim(i, s.key);
  });

  const clashes: Clash[] = [];
  const kept: Step[] = [];
  const known = [...was];
  for (const step of steps) {
    const edits: Edit[] = [];
    for (const e of step.edits) {
      if (e.kind === "fill") {
        const now = values[e.name];
        if (now === undefined) clashes.push({ label: describeEdit(e, known), mine: null });
        else if (same(now, e.before) || same(now, e.value)) edits.push(e);
        else clashes.push({ label: describeEdit(e, known), mine: { ...e, before: now } });
      } else if (e.kind === "mark") {
        const at = sheets.findIndex((s) => s.key === e.mark.page);
        // a page added by an earlier change of ours is added again with the same key
        if (at >= 0 || replay(sheets, [...kept, { id: "", edits }]).some((s) => s.key === e.mark.page)) edits.push(e);
        else {
          const i = Math.min(Math.max(0, was.findIndex((s) => s.key === e.mark.page)), sheets.length - 1);
          clashes.push({ label: describeEdit(e, known), mine: { kind: "mark", mark: { ...e.mark, page: sheets[i]!.key } } });
        }
      } else if (unmoved) edits.push(e);
      else if (e.kind === "rotate") {
        const now = sheets.find((s) => s.key === e.page);
        const before = was.find((s) => s.key === e.page);
        if (now && before && now.turn === before.turn) edits.push(e);
        else clashes.push({ label: describeEdit(e, known), mine: now ? e : null });
      } else if (e.kind === "add" || e.kind === "insert") clashes.push({ label: describeEdit(e, known), mine: e });
      else clashes.push({ label: describeEdit(e, known), mine: null });
    }
    if (edits.length) kept.push({ ...step, edits });
  }
  return { sheets, steps: kept, clashes };
}

// --- form fields ----------------------------------------------------------------------------------

export interface Placed extends Rect {
  name: string;
}

/** Fields in reading order: top to bottom, and left to right along a row. */
export function readingOrder<T extends Rect>(fields: T[]): T[] {
  const rows: { middle: number; height: number; fields: T[] }[] = [];
  for (const f of [...fields].sort((a, b) => a.y + a.height / 2 - (b.y + b.height / 2) || a.x - b.x)) {
    const middle = f.y + f.height / 2;
    const row = rows.at(-1);
    if (row && Math.abs(middle - row.middle) <= Math.min(row.height, f.height) / 2) row.fields.push(f);
    else rows.push({ middle, height: f.height, fields: [f] });
  }
  return rows.flatMap((r) => r.fields.sort((a, b) => a.x - b.x));
}

// --- highlighting text ------------------------------------------------------------------------

export interface Run extends Rect {
  text: string;
}

/** Runs of text on the same line, top line first. */
function lines(runs: Run[]): Run[][] {
  const out: Run[][] = [];
  for (const r of [...runs].sort((a, b) => a.y + a.height / 2 - (b.y + b.height / 2))) {
    const line = out.at(-1);
    const first = line?.[0];
    if (first && Math.abs(r.y + r.height / 2 - (first.y + first.height / 2)) <= Math.min(first.height, r.height) / 2) line.push(r);
    else out.push([r]);
  }
  return out.map((l) => l.sort((a, b) => a.x - b.x));
}

/** Widen a span inside a run to whole words, going by how wide its letters are (`measure`). */
function wholeWords(run: Run, from: number, to: number, measure: (s: string) => number): [number, number] | null {
  const full = measure(run.text) || 1;
  const at = (i: number) => run.x + (measure(run.text.slice(0, i)) / full) * run.width;
  let start = -1;
  let end = -1;
  for (const m of run.text.matchAll(/\S+/g)) {
    const a = at(m.index);
    const b = at(m.index + m[0].length);
    // a word counts when the drag covers any of its middle
    if (b - (b - a) * 0.25 <= from || a + (b - a) * 0.25 >= to) continue;
    if (start < 0) start = a;
    end = b;
  }
  return start < 0 ? null : [start, end];
}

/**
 * The boxes to highlight for a drag from one point to another, following the text like selecting
 * it: the first line from where the drag began, whole lines between, the last up to where it ended.
 * Empty when there's no text there (the caller then highlights the box itself).
 */
export function textBoxes(runs: Run[], from: { x: number; y: number }, to: { x: number; y: number }, measure: (s: string) => number = (s) => s.length): Rect[] {
  const [first, last] = from.y <= to.y ? [from, to] : [to, from];
  const hit = lines(runs.filter((r) => r.text.trim())).filter((l) => {
    const top = Math.min(...l.map((r) => r.y));
    const bottom = Math.max(...l.map((r) => r.y + r.height));
    return bottom > first.y && top < last.y + 0.01;
  });
  // only lines that the drag goes near: not ones far off to the side
  const out: Rect[] = [];
  hit.forEach((line, i) => {
    const a = hit.length === 1 ? Math.min(from.x, to.x) : i === 0 ? first.x : -Infinity;
    const b = hit.length === 1 ? Math.max(from.x, to.x) : i === hit.length - 1 ? last.x : Infinity;
    let box: Rect | null = null;
    for (const run of line) {
      if (run.x + run.width <= a || run.x >= b) continue;
      const span = wholeWords(run, a, b, measure);
      if (!span) continue;
      const right: number = Math.max(span[1], box ? box.x + box.width : -Infinity);
      const x: number = Math.min(span[0], box ? box.x : Infinity);
      const y: number = Math.min(run.y, box ? box.y : Infinity);
      const bottom: number = Math.max(run.y + run.height, box ? box.y + box.height : -Infinity);
      box = { x, y, width: right - x, height: bottom - y };
    }
    if (box) out.push(box);
  });
  return out;
}

/** A new mark's box, kept on its page. */
export const onPage = (r: Rect, sheet: Sheet): Rect => inside(r, sheet);
