/**
 * What Enter, Backspace, Tab and the toolbar do to a doc, on the model. The caret is the CARET
 * character in the text: each change takes the blocks holding it and returns new ones with it where
 * the caret belongs next (Editor.tsx puts it there). Returning null means "let the browser do it".
 */
import { CARET, type Block, type Inline, type ListBlock, type ListItem } from "./md.ts";

const text = (v: string): Inline => ({ t: "text", v });
const paragraph = (c: Inline[]): Block => ({ t: "p", c });

export function hasCaret(x: Block | Inline[] | ListItem): boolean {
  return JSON.stringify(x).includes(CARET);
}

const inlineText = (c: Inline[]): string => c.map((n) => (n.t === "text" ? n.v : n.t === "code" ? n.v : n.t === "raw" || n.t === "img" ? "\u0001" : n.t === "br" ? "\n" : inlineText(n.c))).join("");
/** Nothing typed here (the caret doesn't count). */
export const isEmpty = (c: Inline[]) => !inlineText(c).replaceAll(CARET, "").trim();
export const atStart = (c: Inline[]) => inlineText(c).startsWith(CARET);

/** The words before the caret and after it, formatting kept on both sides. */
export function splitAtCaret(c: Inline[]): [Inline[], Inline[]] | null {
  for (let i = 0; i < c.length; i++) {
    const n = c[i];
    let cut: [Inline[], Inline[]] | null = null;
    if (n.t === "text" || n.t === "code") {
      const at = n.v.indexOf(CARET);
      if (at < 0) continue;
      const a = n.v.slice(0, at);
      const b = n.v.slice(at + 1);
      cut = [a ? [{ ...n, v: a }] : [], b ? [{ ...n, v: b }] : []];
    } else if (n.t === "b" || n.t === "i" || n.t === "s" || n.t === "a") {
      const inner = splitAtCaret(n.c);
      if (!inner) continue;
      cut = [inner[0].length ? [{ ...n, c: inner[0] }] : [], inner[1].length ? [{ ...n, c: inner[1] }] : []];
    } else continue;
    return [
      [...c.slice(0, i), ...cut[0]],
      [...cut[1], ...c.slice(i + 1)],
    ];
  }
  return null;
}

const withCaret = (c: Inline[]): Inline[] => [text(CARET), ...c];
const atEnd = (c: Inline[]): Inline[] => [...c, text(CARET)];

// --- lists ----------------------------------------------------------------------------------------

interface Found {
  /** the lists from the outside in, with the index of the item taken in each */
  path: { list: ListBlock; index: number }[];
}

function findItem(list: ListBlock, path: Found["path"] = []): Found | null {
  for (let index = 0; index < list.items.length; index++) {
    const item = list.items[index];
    const here = [...path, { list, index }];
    if (hasCaret(item.c)) return { path: here };
    for (const sub of item.sub) {
      const found = findItem(sub, here);
      if (found) return found;
    }
  }
  return null;
}

const nonEmpty = (list: ListBlock) => list.items.length > 0;
const tidy = (list: ListBlock): ListBlock => ({ ...list, items: list.items.map((i) => ({ ...i, sub: i.sub.filter(nonEmpty).map(tidy) })) });

/** An item out of its list: the list above it, the item as a paragraph, the list below it. */
function liftOut(list: ListBlock, index: number): Block[] {
  const item = list.items[index];
  const before = list.items.slice(0, index);
  const after = list.items.slice(index + 1);
  const out: Block[] = [];
  if (before.length) out.push({ ...list, items: before });
  out.push(paragraph(item.c));
  out.push(...item.sub);
  if (after.length) out.push({ ...list, start: list.ordered ? list.start + index : 1, items: after });
  return out;
}

/** Move an item one level out. At the top level it stops being a list item. */
export function outdent(list: ListBlock): Block[] | null {
  const copy = structuredClone(list);
  const found = findItem(copy);
  if (!found) return null;
  const here = found.path[found.path.length - 1];
  const up = found.path[found.path.length - 2];
  if (!up) return liftOut(copy, here.index);
  const item = here.list.items[here.index];
  // what followed it stays under it
  const below = here.list.items.splice(here.index).slice(1);
  if (below.length) item.sub.push({ ...here.list, items: below });
  up.list.items.splice(up.index + 1, 0, item);
  return [tidy(copy)];
}

/** Make an item part of the one above it. */
export function indent(list: ListBlock): Block[] | null {
  const copy = structuredClone(list);
  const found = findItem(copy);
  if (!found) return null;
  const { list: own, index } = found.path[found.path.length - 1];
  if (!index) return [copy];
  const [item] = own.items.splice(index, 1);
  const above = own.items[index - 1];
  const last = above.sub.at(-1);
  if (last) last.items.push(item);
  else above.sub.push({ ...own, start: 1, loose: false, items: [item] });
  return [copy];
}

// --- Enter ----------------------------------------------------------------------------------------

export function enter(block: Block): Block[] | null {
  if (block.t === "p" || block.t === "h") {
    const cut = splitAtCaret(block.c);
    if (!cut) return null;
    const [a, b] = cut;
    // Enter at the start of a heading opens a line above it
    if (block.t === "h" && !a.length && b.length) return [paragraph([]), { ...block, c: withCaret(b) }];
    return [{ ...block, c: a }, paragraph(withCaret(b))];
  }
  if (block.t === "list") {
    const copy = structuredClone(block);
    const found = findItem(copy);
    if (!found) return null;
    const { list, index } = found.path[found.path.length - 1];
    const item = list.items[index];
    // Enter on an empty item leaves the list (or goes one level out)
    if (isEmpty(item.c) && !item.sub.length) {
      return outdent(block);
    }
    const cut = splitAtCaret(item.c)!;
    const next: ListItem = { task: item.task === null ? null : false, c: withCaret(cut[1]), sub: item.sub };
    item.c = cut[0];
    item.sub = [];
    list.items.splice(index + 1, 0, next);
    return [copy];
  }
  if (block.t === "quote") {
    const i = block.c.findIndex(hasCaret);
    if (i < 0) return null;
    const inner = block.c[i];
    // an empty line at the end of a quote leaves it
    if (inner.t === "p" && isEmpty(inner.c) && i === block.c.length - 1) {
      const rest = block.c.slice(0, i);
      return [...(rest.length ? [{ ...block, c: rest }] : []), paragraph([text(CARET)])];
    }
    const made = enter(inner);
    if (!made) return null;
    return [{ ...block, c: [...block.c.slice(0, i), ...made, ...block.c.slice(i + 1)] }];
  }
  if (block.t === "table") return tableDown(block);
  if (block.t === "code" || block.t === "source") {
    // a blank last line, then Enter again: out of the block
    if (!block.v.endsWith(`\n${CARET}`)) return null;
    return [{ ...block, v: block.v.slice(0, -2) }, paragraph([text(CARET)])];
  }
  return null;
}

// --- Backspace at the start of a line ----------------------------------------------------------

/** `prev` is the block above; returns the blocks that replace the pair (or just the one). */
export function backspace(prev: Block | null, block: Block): { from: "prev" | "self"; blocks: Block[] } | null {
  if (block.t === "h") return atStart(block.c) ? { from: "self", blocks: [paragraph(block.c)] } : null;
  if (block.t === "list") {
    const found = findItem(block);
    if (!found) return null;
    const { list, index } = found.path[found.path.length - 1];
    if (!atStart(list.items[index].c)) return null;
    const made = outdent(block);
    return made && { from: "self", blocks: made };
  }
  if (block.t === "quote") {
    const first = block.c[0];
    if (!first || first.t !== "p" || !atStart(first.c)) return null;
    const rest = block.c.slice(1);
    return { from: "self", blocks: [paragraph(first.c), ...(rest.length ? [{ ...block, c: rest }] : [])] };
  }
  if (block.t !== "p" || !atStart(block.c) || !prev) return null;
  const words = block.c;
  if (prev.t === "p" || prev.t === "h") return { from: "prev", blocks: [{ ...prev, c: [...prev.c, ...words] }] };
  if (prev.t === "list") {
    const copy = structuredClone(prev);
    let item = copy.items[copy.items.length - 1];
    while (item.sub.length) {
      const list = item.sub[item.sub.length - 1];
      item = list.items[list.items.length - 1];
    }
    item.c = [...item.c, ...words];
    return { from: "prev", blocks: [copy] };
  }
  if (isEmpty(words)) {
    if (prev.t === "code" || prev.t === "source") return { from: "prev", blocks: [{ ...prev, v: prev.v + CARET }] };
    if (prev.t === "hr") return { from: "prev", blocks: [paragraph([text(CARET)])] };
    if (prev.t === "table") {
      const copy = structuredClone(prev);
      const row = copy.rows.at(-1) ?? copy.head;
      row[row.length - 1] = atEnd(row[row.length - 1]);
      return { from: "prev", blocks: [copy] };
    }
    if (prev.t === "quote") {
      const last = prev.c[prev.c.length - 1];
      if (last.t === "p") return { from: "prev", blocks: [{ ...prev, c: [...prev.c.slice(0, -1), { ...last, c: atEnd(last.c) }] }] };
    }
  }
  return null;
}

// --- tables ---------------------------------------------------------------------------------------

type Table = Extract<Block, { t: "table" }>;

const grid = (t: Table) => [t.head, ...t.rows];

function cellOf(t: Table): { row: number; col: number } | null {
  const rows = grid(t);
  for (let row = 0; row < rows.length; row++) for (let col = 0; col < rows[row].length; col++) if (hasCaret(rows[row][col])) return { row, col };
  return null;
}

const stripCaret = (c: Inline[]): Inline[] => {
  const cut = splitAtCaret(c);
  return cut ? [...cut[0], ...cut[1]] : c;
};

/** The same table with the caret at the end of one cell, adding a row when it's past the last. */
function moveCaret(t: Table, row: number, col: number): Table {
  const rows = grid(t).map((r) => r.map(stripCaret));
  if (row >= rows.length) rows.push(rows[0].map(() => []));
  rows[row][col] = atEnd(rows[row][col]);
  return { ...t, head: rows[0], rows: rows.slice(1) };
}

export function tableTab(t: Table, back: boolean): Block[] | null {
  const at = cellOf(t);
  if (!at) return null;
  const width = t.head.length;
  const next = at.row * width + at.col + (back ? -1 : 1);
  if (next < 0) return [t];
  return [moveCaret(t, Math.floor(next / width), next % width)];
}

function tableDown(t: Table): Block[] | null {
  const at = cellOf(t);
  return at && [moveCaret(t, at.row + 1, at.col)];
}

export const newTable = (): Block => ({ t: "table", align: ["", "", ""], head: [[text(CARET)], [], []], rows: [[[], [], []], [[], [], []]] });

// --- the toolbar ----------------------------------------------------------------------------------

/** Text → Heading → Smaller heading → Text. */
export function cycleHeading(block: Block): Block[] | null {
  if (block.t === "p") return [{ t: "h", level: 2, c: block.c }];
  if (block.t === "h") return [block.level < 3 ? { t: "h", level: block.level + 1, c: block.c } : paragraph(block.c)];
  return null;
}

/** Turn lines into a list or checklist, switch between the two, or back into lines. */
export function toggleList(block: Block, check: boolean): Block[] | null {
  if (block.t === "p" || block.t === "h") return [{ t: "list", ordered: false, start: 1, marker: "-", loose: false, items: [{ task: check ? false : null, c: block.c, sub: [] }] }];
  if (block.t !== "list") return null;
  const found = findItem(block);
  if (!found) return null;
  const { list, index } = found.path[found.path.length - 1];
  const isCheck = list.items[index].task !== null;
  const copy = structuredClone(block);
  const own = findItem(copy)!.path.at(-1)!;
  if (isCheck === check) {
    // the same button again: this item goes back to being a line
    if (own.list !== copy) return outdent(block);
    return liftOut(copy, own.index);
  }
  for (const item of own.list.items) item.task = check ? (item.task ?? false) : null;
  return [copy];
}
