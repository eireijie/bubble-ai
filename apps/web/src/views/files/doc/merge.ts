/**
 * Putting two people's changes to one doc together. Both started from `base`; changes to different
 * paragraphs are both kept, and the same paragraph changed two ways is a conflict for a person to
 * settle. Also: which words changed, for showing what an agent just wrote.
 */
import { splitDoc, type Piece } from "./md.ts";

interface Hunk {
  from: number;
  to: number;
  add: Piece[];
}

const same = (a: Piece, b: Piece) => a.raw.replace(/\r\n/g, "\n") === b.raw.replace(/\r\n/g, "\n");

/** Which of `a` are still in `b`, as index pairs (longest common subsequence). */
function matches(a: Piece[], b: Piece[]): [number, number][] {
  let start = 0;
  while (start < a.length && start < b.length && same(a[start], b[start])) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && same(a[endA - 1], b[endB - 1])) (endA--, endB--);
  const out: [number, number][] = [];
  for (let i = 0; i < start; i++) out.push([i, i]);
  const n = endA - start;
  const m = endB - start;
  // a doc with thousands of changed paragraphs at once is treated as rewritten
  if (n * m <= 4_000_000) {
    const table = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) table[i][j] = same(a[start + i], b[start + j]) ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    for (let i = 0, j = 0; i < n && j < m; ) {
      if (same(a[start + i], b[start + j])) (out.push([start + i, start + j]), i++, j++);
      else if (table[i + 1][j] >= table[i][j + 1]) i++;
      else j++;
    }
  }
  for (let i = endA, j = endB; i < a.length; i++, j++) out.push([i, j]);
  return out;
}

/** What turned `base` into `next`, as replaced stretches of base. */
function hunks(base: Piece[], next: Piece[]): Hunk[] {
  const out: Hunk[] = [];
  let i = 0;
  let j = 0;
  for (const [a, b] of [...matches(base, next), [base.length, next.length] as [number, number]]) {
    if (a > i || b > j) {
      // as many paragraphs out as in: each is its own change, so neighbours don't collide
      if (a - i === b - j) for (let k = 0; k < a - i; k++) out.push({ from: i + k, to: i + k + 1, add: [next[j + k]] });
      else out.push({ from: i, to: a, add: next.slice(j, b) });
    }
    i = a + 1;
    j = b + 1;
  }
  return out;
}

const overlaps = (x: Hunk, y: Hunk) => {
  if (x.from === x.to && y.from === y.to) return x.from === y.from;
  if (x.from === x.to) return x.from > y.from && x.from < y.to;
  if (y.from === y.to) return y.from > x.from && y.from < x.to;
  return x.from < y.to && y.from < x.to;
};

const equal = (x: Hunk, y: Hunk) => x.from === y.from && x.to === y.to && x.add.length === y.add.length && x.add.every((p, i) => same(p, y.add[i]));

export type Merge = { ok: true; text: string } | { ok: false };

/**
 * With `both`, a paragraph changed two ways isn't a conflict: theirs stays and mine follows it, so a
 * person can read the two and delete one.
 */
export function merge(base: string, mine: string, theirs: string, both = false): Merge {
  if (mine === theirs || theirs === base) return { ok: true, text: mine };
  if (mine === base) return { ok: true, text: theirs };
  const b = splitDoc(base);
  const m = splitDoc(mine);
  const t = splitDoc(theirs);
  const ours = hunks(b.pieces, m.pieces);
  const other = hunks(b.pieces, t.pieces);
  let kept = [...ours];
  for (const h of other) {
    if (ours.some((x) => equal(x, h))) continue;
    const hit = kept.filter((x) => overlaps(x, h));
    if (!hit.length) {
      kept.push(h);
      continue;
    }
    if (!both) return { ok: false };
    // one change covering all of it: theirs first, then mine
    const from = Math.min(h.from, ...hit.map((x) => x.from));
    const to = Math.max(h.to, ...hit.map((x) => x.to));
    const side = (changes: Hunk[]) => {
      const out: Piece[] = [];
      let i = from;
      for (const c of [...changes].sort((x, y) => x.from - y.from)) {
        out.push(...b.pieces.slice(i, c.from), ...c.add);
        i = c.to;
      }
      return [...out, ...b.pieces.slice(i, to)];
    };
    kept = [...kept.filter((x) => !hit.includes(x)), { from, to, add: [...side([h]), ...side(hit)] }];
  }
  // by place; at the same place, something added goes before what replaces the paragraph there
  kept.sort((x, y) => x.from - y.from || x.to - x.from - (y.to - y.from));
  const out: Piece[] = [];
  let i = 0;
  for (const h of kept) {
    out.push(...b.pieces.slice(i, h.from), ...h.add);
    i = h.to;
  }
  out.push(...b.pieces.slice(i));
  const eol = t.eol;
  // the file ends the way it did, unless one of them changed that
  const ending = (d: typeof b) => d.pieces.at(-1)?.gap ?? "";
  const tail = ending(t) !== ending(b) ? ending(t) : ending(m);
  const text = out
    .map((p, n) => {
      if (n === out.length - 1) return p.raw + tail;
      return p.raw + (p.gap.includes("\n") && /\n[ \t]*\r?\n/.test(p.gap) ? p.gap : follows(p, out[n + 1], [b.pieces, m.pieces, t.pieces]) ? p.gap : eol + eol);
    })
    .join("");
  return { ok: true, text: (t.lead !== b.lead ? t.lead : m.lead) + text };
}

/** Whether these two already stood next to each other, so their spacing can stay. */
const follows = (a: Piece, b: Piece, docs: Piece[][]) => docs.some((d) => d.some((p, i) => p === a && d[i + 1] === b));

/** The stretch of `next` that isn't in `prev`, as character offsets (null when nothing was added). */
export function changedRange(prev: string, next: string): { from: number; to: number } | null {
  if (prev === next) return null;
  let from = 0;
  while (from < prev.length && from < next.length && prev[from] === next[from]) from++;
  let end = 0;
  while (end < prev.length - from && end < next.length - from && prev[prev.length - 1 - end] === next[next.length - 1 - end]) end++;
  let to = next.length - end;
  if (to <= from) return null;
  // whole words
  while (from > 0 && /[\p{L}\p{N}]/u.test(next[from - 1]) && /[\p{L}\p{N}]/u.test(next[from])) from--;
  while (to < next.length && /[\p{L}\p{N}]/u.test(next[to]) && /[\p{L}\p{N}]/u.test(next[to - 1])) to++;
  return { from, to };
}

/** For each block on the new side, whether it's new or different, and what it replaced. */
export function changedPieces(prev: string, next: string): { index: number; was: string | null }[] {
  const a = splitDoc(prev).pieces;
  const b = splitDoc(next).pieces;
  const out: { index: number; was: string | null }[] = [];
  let i = 0;
  let j = 0;
  for (const [x, y] of [...matches(a, b), [a.length, b.length] as [number, number]]) {
    for (let k = j; k < y; k++) out.push({ index: k, was: i + (k - j) < x ? a[i + (k - j)].raw : null });
    i = x + 1;
    j = y + 1;
  }
  return out;
}
