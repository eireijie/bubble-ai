/**
 * Markdown as a document model, for editing docs as formatted text. No DOM here (dom.ts does that).
 *
 * The rule that keeps files safe: a file is cut into blocks that keep their exact source (splitDoc
 * puts every byte back), and only a block somebody changed is written again from the model. What the
 * model doesn't understand (HTML, front matter, odd lists) stays as its own source text.
 */

export type Inline =
  | { t: "text"; v: string }
  | { t: "b" | "i" | "s"; d: string; c: Inline[] }
  | { t: "code"; v: string; d: string }
  | { t: "a"; href: string; title?: string; c: Inline[] }
  | { t: "img"; src: string; alt: string; title?: string }
  /** a line break; `d` is how it was written: "" (a plain new line), "  ", "\\" or "<br>" */
  | { t: "br"; d: string }
  /** kept exactly as written and shown as `show`: wikilinks, footnotes, entities, inline HTML */
  | { t: "raw"; v: string; show: string };

export interface ListItem {
  /** null: not a checklist item */
  task: boolean | null;
  c: Inline[];
  sub: ListBlock[];
}
export interface ListBlock {
  t: "list";
  ordered: boolean;
  start: number;
  /** "-", "*", "+" for bullets; "." or ")" for numbers */
  marker: string;
  loose: boolean;
  items: ListItem[];
}
export type Align = "" | "left" | "center" | "right";

export type Block =
  | { t: "p"; c: Inline[] }
  | { t: "h"; level: number; c: Inline[] }
  | ListBlock
  | { t: "table"; align: Align[]; head: Inline[][]; rows: Inline[][][] }
  | { t: "code"; fence: string; info: string; v: string }
  | { t: "quote"; c: Block[] }
  | { t: "hr"; v: string }
  | { t: "source"; v: string };

/** Stands for the caret while a change is worked out on the model (ops.ts). */
export const CARET = "\uE000";

// --- cutting a file into blocks ------------------------------------------------------------------

export interface Piece {
  /** the block's exact source, without its last line ending */
  raw: string;
  /** that line ending and the blank lines after it */
  gap: string;
}
export interface SplitDoc {
  /** blank lines before the first block */
  lead: string;
  pieces: Piece[];
  eol: "\n" | "\r\n";
}

export const joinDoc = (d: SplitDoc) => d.lead + d.pieces.map((p) => p.raw + p.gap).join("");

const bare = (line: string) => line.replace(/\r?\n$/, "");
const blank = (line: string | undefined) => line === undefined || !line.trim();

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const ATX = /^ {0,3}#{1,6}(?=[ \t]|$)/;
const HR = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE = /^ {0,3}>/;
const ITEM = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+|$)/;
const DEFINITION = /^ {0,3}\[[^\]\n]+\]:[ \t]*\S/;
const HTML = /^ {0,3}<(?:!--|![A-Za-z]|\?|\/?[A-Za-z][A-Za-z0-9-]*(?=[ \t/>]|$))/;
const SETEXT = /^ {0,3}(=+|-+)[ \t]*$/;
const INDENTED = /^(?: {4}|\t)/;

const isDelimiterRow = (s: string) => /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/.test(s) && s.includes("-") && (s.includes("|") || s.trim().startsWith(":"));
const tableAt = (lines: string[], i: number) => i + 1 < lines.length && bare(lines[i]).includes("|") && isDelimiterRow(bare(lines[i + 1]));

/** Whether a line can end the paragraph or list above it without a blank line between. */
function interrupts(lines: string[], i: number): boolean {
  const s = bare(lines[i]);
  if (FENCE.test(s) || ATX.test(s) || HR.test(s) || QUOTE.test(s) || HTML.test(s) || tableAt(lines, i)) return true;
  const item = ITEM.exec(s);
  // only a bullet or "1." breaks into a paragraph, as in CommonMark
  return !!item && !!item[3] && s.length > item[0].length && (!/\d/.test(item[2]) || /^1[.)]$/.test(item[2]));
}

const listKind = (marker: string) => (/\d/.test(marker) ? marker.slice(-1) : marker);
const indentOf = (s: string) => /^[ \t]*/.exec(s)![0].replace(/\t/g, "    ").length;

/** Where the block starting at line `i` ends (the index after its last line). */
function blockEnd(lines: string[], i: number): number {
  const s = bare(lines[i]);
  let j = i + 1;
  const fence = FENCE.exec(s);
  if (fence) {
    const close = new RegExp(`^ {0,3}${fence[1][0]}{${fence[1].length},}[ \\t]*$`);
    for (; j < lines.length; j++) if (close.test(bare(lines[j]))) return j + 1;
    return lines.length;
  }
  if (ATX.test(s)) return j;
  if (HR.test(s) && !ITEM.test(s.replace(/^[ \t]*([-*])[ \t]*\1.*/, "x"))) return j;
  if (HTML.test(s)) {
    const until = /^ {0,3}<!--/.test(s) ? /-->/ : /^ {0,3}<(pre|script|style|textarea)(?=[ \t>]|$)/i.test(s) ? /<\/(pre|script|style|textarea)>/i : null;
    if (until) {
      for (j = i; j < lines.length; j++) if (until.test(bare(lines[j]))) return j + 1;
      return lines.length;
    }
    while (j < lines.length && !blank(lines[j])) j++;
    return j;
  }
  if (tableAt(lines, i)) {
    for (j = i + 2; j < lines.length && !blank(lines[j]) && bare(lines[j]).includes("|"); j++);
    return j;
  }
  if (QUOTE.test(s)) {
    while (j < lines.length && !blank(lines[j]) && (QUOTE.test(bare(lines[j])) || !interrupts(lines, j))) j++;
    return j;
  }
  const item = ITEM.exec(s);
  if (item && indentOf(s) < 4) {
    const kind = listKind(item[2]);
    const base = indentOf(s);
    for (; j < lines.length; j++) {
      const t = bare(lines[j]);
      if (blank(t)) {
        let k = j + 1;
        while (k < lines.length && blank(lines[k])) k++;
        if (k >= lines.length) return j;
        const next = bare(lines[k]);
        const m = ITEM.exec(next);
        if (indentOf(next) >= base + 2 || (m && indentOf(next) === base && listKind(m[2]) === kind && !HR.test(next))) {
          j = k - 1;
          continue;
        }
        return j;
      }
      const m = ITEM.exec(t);
      if (m && indentOf(t) <= base + 1) {
        if (listKind(m[2]) !== kind || HR.test(t)) return j;
        continue;
      }
      if (!m && indentOf(t) <= base && interrupts(lines, j)) return j;
    }
    return j;
  }
  if (INDENTED.test(s)) {
    let end = j;
    for (; j < lines.length; j++) {
      if (blank(lines[j])) continue;
      if (!INDENTED.test(bare(lines[j]))) break;
      end = j + 1;
    }
    return end;
  }
  if (DEFINITION.test(s)) {
    while (j < lines.length && DEFINITION.test(bare(lines[j]))) j++;
    return j;
  }
  for (; j < lines.length; j++) {
    const t = bare(lines[j]);
    if (blank(t)) return j;
    if (SETEXT.test(t)) return j + 1;
    if (interrupts(lines, j)) return j;
  }
  return j;
}

export function splitDoc(text: string): SplitDoc {
  const lines: string[] = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const eol = /\r\n/.test(text) ? "\r\n" : "\n";
  let lead = "";
  let i = 0;
  while (i < lines.length && blank(lines[i])) lead += lines[i++];
  const pieces: Piece[] = [];
  while (i < lines.length) {
    let end = 0;
    // front matter, only at the very top
    if (!pieces.length && i === 0 && bare(lines[0]) === "---") {
      for (let j = 1; j < lines.length && !end; j++) if (/^(---|\.\.\.)$/.test(bare(lines[j]))) end = j + 1;
    }
    end ||= blockEnd(lines, i);
    const whole = lines.slice(i, end).join("");
    const raw = bare(whole);
    let gap = whole.slice(raw.length);
    let j = end;
    while (j < lines.length && blank(lines[j])) gap += lines[j++];
    pieces.push({ raw, gap });
    i = j;
  }
  return { lead, pieces, eol };
}

// --- inline ---------------------------------------------------------------------------------------

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0", copy: "©", reg: "®", trade: "™", mdash: "—", ndash: "–", hellip: "…", deg: "°", times: "×", rarr: "→", larr: "←" };
const PUNCT = /[\p{P}\p{S}]/u;
const SPACE = /\s/;

function push(out: Inline[], text: string) {
  if (!text) return;
  const last = out[out.length - 1];
  if (last?.t === "text") last.v += text;
  else out.push({ t: "text", v: text });
}

/** The index after a code span starting at `i`, or 0 when it never closes. */
function codeEnd(s: string, i: number): number {
  let n = 0;
  while (s[i + n] === "`") n++;
  for (let j = i + n; j < s.length; ) {
    if (s[j] !== "`") {
      j++;
      continue;
    }
    let m = 0;
    while (s[j + m] === "`") m++;
    if (m === n) return j + m;
    j += m;
  }
  return 0;
}

/** The "]" matching the "[" at `i`, or -1. */
function bracketEnd(s: string, i: number): number {
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    const c = s[j];
    if (c === "\\") j++;
    else if (c === "`") j = (codeEnd(s, j) || j + 1) - 1;
    else if (c === "[") depth++;
    else if (c === "]" && !--depth) return j;
  }
  return -1;
}

/** `(address "title")` starting at `i`: the parts and the index after ")". */
function destination(s: string, i: number): { href: string; title?: string; end: number } | null {
  if (s[i] !== "(") return null;
  const m = /^\([ \t\n]*(<[^<>\n]*>|(?:\\.|\((?:\\.|[^()\s\\])*\)|[^()\s\\])*)(?:[ \t\n]+(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'))?[ \t\n]*\)/.exec(s.slice(i));
  if (!m) return null;
  const href = m[1].startsWith("<") ? m[1].slice(1, -1) : m[1];
  const title = m[2] ?? m[3];
  return { href, ...(title !== undefined ? { title } : {}), end: i + m[0].length };
}

function flanks(s: string, start: number, len: number): { left: boolean; right: boolean } {
  const before = start === 0 ? " " : s[start - 1];
  const after = start + len >= s.length ? " " : s[start + len];
  const left = !SPACE.test(after) && (!PUNCT.test(after) || SPACE.test(before) || PUNCT.test(before));
  const right = !SPACE.test(before) && (!PUNCT.test(before) || SPACE.test(after) || PUNCT.test(after));
  if (s[start] !== "_") return { left, right };
  // underscores inside a word are just underscores
  return { left: left && (!right || PUNCT.test(before)), right: right && (!left || PUNCT.test(after)) };
}

/** Where a run of at least `n` of `ch` can close emphasis opened before `i`. */
function closer(s: string, i: number, ch: string, n: number): number {
  for (let j = i; j < s.length; ) {
    const c = s[j];
    if (c === "\\") j += 2;
    else if (c === "`") j = codeEnd(s, j) || j + 1;
    else if (c === "[") {
      const end = bracketEnd(s, j);
      j = end > 0 ? end + 1 : j + 1;
    } else if (c === ch) {
      let len = 0;
      while (s[j + len] === ch) len++;
      const f = flanks(s, j, len);
      // an exact run, or a longer one closing several at once ("***both***")
      if (f.right && j > i && (len === n || len >= 3)) return j + len - n;
      // a nested opener: step over its own closer first
      if (f.left && len !== n) {
        const inner = closer(s, j + len, ch, len);
        j = inner > 0 ? inner + len : j + len;
      } else j += len;
    } else j++;
  }
  return -1;
}

export function parseInline(s: string): Inline[] {
  const out: Inline[] = [];
  let i = 0;
  const rest = () => s.slice(i);
  while (i < s.length) {
    const c = s[i];
    let m: RegExpExecArray | null;
    if (c === "\\" && s[i + 1] === "\n") {
      out.push({ t: "br", d: "\\" });
      i += 2;
    } else if (c === "\\" && s[i + 1] !== undefined && PUNCT.test(s[i + 1])) {
      push(out, s[i + 1]);
      i += 2;
    } else if (c === " " && (m = /^ {2,}\n/.exec(rest()))) {
      out.push({ t: "br", d: "  " });
      i += m[0].length;
    } else if (c === "\n" || (c === " " && s[i + 1] === "\n")) {
      out.push({ t: "br", d: "" });
      i += c === " " ? 2 : 1;
    } else if (c === "`") {
      const end = codeEnd(s, i);
      let n = 0;
      while (s[i + n] === "`") n++;
      if (end) {
        let v = s.slice(i + n, end - n).replace(/\n/g, " ");
        if (v.length > 1 && v.startsWith(" ") && v.endsWith(" ") && v.trim()) v = v.slice(1, -1);
        out.push({ t: "code", v, d: "`".repeat(n) });
        i = end;
      } else {
        push(out, "`".repeat(n));
        i += n;
      }
    } else if (c === "[" && s[i + 1] === "[" && (m = /^\[\[([^\]\n|]+)(?:\|([^\]\n]*))?\]\]/.exec(rest()))) {
      out.push({ t: "raw", v: m[0], show: (m[2] ?? m[1]).trim() });
      i += m[0].length;
    } else if (c === "[" && s[i + 1] === "^" && (m = /^\[\^[^\]\n]+\]/.exec(rest()))) {
      out.push({ t: "raw", v: m[0], show: m[0] });
      i += m[0].length;
    } else if (c === "[" || (c === "!" && s[i + 1] === "[")) {
      const open = c === "!" ? i + 1 : i;
      const close = bracketEnd(s, open);
      const dest = close > 0 ? destination(s, close + 1) : null;
      if (dest) {
        const text = s.slice(open + 1, close);
        if (c === "!") out.push({ t: "img", src: dest.href, alt: text.replace(/\\(.)/g, "$1"), ...(dest.title !== undefined ? { title: dest.title } : {}) });
        else out.push({ t: "a", href: dest.href, ...(dest.title !== undefined ? { title: dest.title } : {}), c: parseInline(text) });
        i = dest.end;
      } else if (close > 0 && (m = /^\[[^\]\n]*\]/.exec(s.slice(close + 1)))) {
        const v = s.slice(i, close + 1) + m[0];
        out.push({ t: "raw", v, show: s.slice(open + 1, close) });
        i += v.length;
      } else {
        push(out, c);
        i++;
      }
    } else if (c === "<" && (m = /^<((?:https?|ftp|mailto):[^\s<>]*|[^\s<>@]+@[^\s<>@]+\.[^\s<>]+)>/.exec(rest()))) {
      out.push({ t: "raw", v: m[0], show: m[1] });
      i += m[0].length;
    } else if (c === "<" && (m = /^<br[ \t]*\/?>/i.exec(rest()))) {
      out.push({ t: "br", d: "<br>" });
      i += m[0].length;
    } else if (c === "<" && (m = /^(?:<!--[\s\S]*?-->|<\/?[A-Za-z][A-Za-z0-9-]*(?:\s+[A-Za-z_:][\w.:-]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*\s*\/?>)/.exec(rest()))) {
      out.push({ t: "raw", v: m[0], show: m[0] });
      i += m[0].length;
    } else if (c === "&" && (m = /^&(#\d{1,7}|#x[0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]{1,31});/.exec(rest()))) {
      const name = m[1];
      const code = name[0] === "#" ? parseInt(name.slice(name[1] === "x" ? 2 : 1), name[1] === "x" ? 16 : 10) : NaN;
      const show = Number.isFinite(code) ? (code <= 0x10ffff ? String.fromCodePoint(code) : m[0]) : (ENTITIES[name] ?? m[0]);
      out.push({ t: "raw", v: m[0], show });
      i += m[0].length;
    } else if (c === "\u00a0") {
      // a real non-breaking space is kept apart: the browser makes its own while you type
      out.push({ t: "raw", v: c, show: c });
      i++;
    } else if (c === "*" || c === "_" || c === "~") {
      let n = 0;
      while (s[i + n] === c) n++;
      const use = c === "~" ? (n <= 2 ? n : 0) : n <= 3 ? n : 0;
      const end = use && flanks(s, i, n).left ? closer(s, i + n, c, use) : -1;
      if (end > 0) {
        const inner = parseInline(s.slice(i + n, end));
        const d = c.repeat(use);
        if (c === "~") out.push({ t: "s", d, c: inner });
        else if (use === 1) out.push({ t: "i", d, c: inner });
        else if (use === 2) out.push({ t: "b", d, c: inner });
        else out.push({ t: "i", d: c, c: [{ t: "b", d: c + c, c: inner }] });
        i = end + use;
      } else {
        push(out, c.repeat(n));
        i += n;
      }
    } else {
      push(out, c);
      i++;
    }
  }
  return out;
}

/** Put two bits of inline text side by side, joining what would otherwise read "**a****b**". */
export function normalize(nodes: Inline[]): Inline[] {
  const out: Inline[] = [];
  for (const node of nodes) {
    if (node.t === "text") {
      push(out, node.v);
      continue;
    }
    if (node.t === "b" || node.t === "i" || node.t === "s") {
      const c = normalize(node.c);
      if (!c.length) continue;
      // "**word **" isn't bold in Markdown: the spaces go outside
      let lead = "";
      let tail = "";
      const first = c[0];
      if (first.t === "text") {
        lead = /^\s*/.exec(first.v)![0];
        first.v = first.v.slice(lead.length);
        if (!first.v) c.shift();
      }
      const last = c[c.length - 1];
      if (last?.t === "text") {
        tail = /\s*$/.exec(last.v)![0];
        last.v = last.v.slice(0, last.v.length - tail.length);
        if (!last.v) c.pop();
      }
      push(out, lead);
      if (c.length) {
        const prev = out[out.length - 1];
        if (prev && prev.t === node.t) prev.c = normalize([...prev.c, ...c]);
        else out.push({ ...node, c });
      }
      push(out, tail);
      continue;
    }
    if (node.t === "a") out.push({ ...node, c: normalize(node.c) });
    else out.push(node);
  }
  return out;
}

/** What it means, whatever way it was written. */
const shape = (nodes: Inline[]): unknown[] =>
  nodes.map((n) => {
    switch (n.t) {
      case "text":
        return n.v;
      case "b":
      case "i":
      case "s":
        return [n.t, shape(n.c)];
      case "a":
        return ["a", n.href, n.title ?? "", shape(n.c)];
      case "img":
        return ["img", n.src, n.alt, n.title ?? ""];
      case "br":
        return "br";
      case "code":
        return ["code", n.v];
      case "raw":
        return ["raw", n.v];
    }
  });

const escapeText = (s: string) =>
  s
    .replace(/[\\`*[\]]/g, "\\$&")
    // underscores inside a word never start anything, so they're left alone
    .replace(/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, "\\_")
    .replace(/<(?=[A-Za-z!/?])/g, "\\<")
    .replace(/~~/g, "\\~\\~")
    .replace(/&(?=#?\w+;)/g, "\\&");

interface InlineOptions {
  /** how a line break comes out ("\n" in a paragraph, "<br>" in a table cell) */
  br: (d: string) => string;
  escape: boolean;
}

function writeInline(nodes: Inline[], o: InlineOptions): string {
  let out = "";
  for (const n of nodes) {
    switch (n.t) {
      case "text":
        out += o.escape ? escapeText(n.v) : n.v;
        break;
      case "b":
      case "i":
      case "s":
        out += n.d + writeInline(n.c, o) + n.d;
        break;
      case "code": {
        let fence = n.d || "`";
        while (n.v.split(/[^`]+/).includes(fence)) fence += "`";
        const pad = n.v.startsWith("`") || n.v.endsWith("`") ? " " : "";
        out += fence + pad + n.v + pad + fence;
        break;
      }
      case "a":
      case "img": {
        const to = n.t === "a" ? n.href : n.src;
        const address = /[\s<>]/.test(to) || !balanced(to) ? `<${to.replace(/[<>\n]/g, encodeURIComponent)}>` : to;
        const title = n.title !== undefined ? ` "${n.title.replace(/"/g, '\\"')}"` : "";
        const label = n.t === "a" ? writeInline(n.c, o) : n.alt.replace(/[\\[\]]/g, "\\$&");
        out += `${n.t === "img" ? "!" : ""}[${label}](${address}${title})`;
        break;
      }
      case "br":
        out += o.br(n.d);
        break;
      case "raw":
        out += n.v;
        break;
    }
  }
  return out;
}

const balanced = (s: string) => {
  let depth = 0;
  for (const c of s) {
    if (c === "(") depth++;
    else if (c === ")" && --depth < 0) return false;
  }
  return depth === 0;
};

/** Inline text as Markdown. Typed symbols are left as typed unless that would change what's shown. */
export function inlineMd(nodes: Inline[], br: (d: string) => string = (d) => (d === "<br>" ? d : `${d}\n`)): string {
  const clean = normalize(nodes);
  const plain = writeInline(clean, { br, escape: false });
  const again = normalize(parseInline(plain));
  if (JSON.stringify(shape(again)) === JSON.stringify(shape(clean))) return plain;
  return writeInline(clean, { br, escape: true });
}

// --- blocks ---------------------------------------------------------------------------------------

const columns = (row: string) => {
  const cells = row.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "").split(/(?<!\\)\|/);
  return cells.map((c) => c.trim().replace(/\\\|/g, "|"));
};

const source = (v: string): Block => ({ t: "source", v });

/** A list's lines as items, or null when it holds more than this model can (it's then kept as source). */
function parseList(lines: string[]): ListBlock | null {
  const first = ITEM.exec(lines[0])!;
  const base = indentOf(lines[0]);
  const ordered = /\d/.test(first[2]);
  const list: ListBlock = { t: "list", ordered, start: ordered ? parseInt(first[2], 10) : 1, marker: ordered ? first[2].slice(-1) : first[2], loose: false, items: [] };
  let i = 0;
  while (i < lines.length) {
    const m = ITEM.exec(lines[i]);
    if (!m || indentOf(lines[i]) !== base) return null;
    const column = base + m[2].length + Math.max(1, Math.min(m[3].length, 4));
    const own = [lines[i].slice(m[0].length)];
    const nested: string[] = [];
    let gapped = false;
    for (i++; i < lines.length; i++) {
      const line = lines[i];
      if (!line.trim()) {
        gapped = true;
        continue;
      }
      const next = ITEM.exec(line);
      const indent = indentOf(line);
      if (next && indent <= base + 1) break;
      if (next && indent >= base + 2) {
        nested.push(line);
        if (gapped) list.loose = true;
      } else if (nested.length) {
        // words belonging to a nested item
        if (gapped) return null;
        nested.push(line);
      } else {
        // a second paragraph, code or a quote inside an item: more than we model
        if (gapped || FENCE.test(line.trim()) || QUOTE.test(line.trim()) || ATX.test(line.trim()) || line.includes("|")) return null;
        own.push(line.slice(Math.min(indent, column)));
      }
      gapped = false;
    }
    if (gapped && i < lines.length) list.loose = true;
    let text = own.join("\n");
    let task: boolean | null = null;
    const box = /^\[([ xX])\](?:[ \t]+|$)/.exec(text);
    if (box) {
      task = box[1] !== " ";
      text = text.slice(box[0].length);
    }
    if (FENCE.test(text) || QUOTE.test(text) || ATX.test(text) || ITEM.test(text)) return null;
    const sub: ListBlock[] = [];
    if (nested.length) {
      const inner = splitDoc(nested.map((l) => l.slice(Math.min(indentOf(l), column))).join("\n"));
      for (const piece of inner.pieces) {
        const child = parseList(piece.raw.split("\n"));
        if (!child) return null;
        sub.push(child);
      }
    }
    list.items.push({ task, c: parseInline(text.trim()), sub });
  }
  return list;
}

/** One piece of a file as a block of the model. */
export function parseBlock(raw: string, first = false): Block {
  const text = raw.replace(/\r\n/g, "\n");
  const lines = text.split("\n");
  const s = lines[0];
  if (first && s === "---" && lines.length > 1 && /^(---|\.\.\.)$/.test(lines[lines.length - 1])) return source(text);
  const fence = FENCE.exec(s);
  if (fence) {
    const closed = lines.length > 1 && new RegExp(`^ {0,3}${fence[1][0]}{${fence[1].length},}[ \\t]*$`).test(lines[lines.length - 1]);
    if (!closed || /^ /.test(s)) return source(text);
    return { t: "code", fence: fence[1], info: s.slice(fence[0].length).trim(), v: lines.slice(1, -1).join("\n") };
  }
  if (ATX.test(s) && lines.length === 1) {
    const m = /^ {0,3}(#{1,6})[ \t]*(.*?)(?:[ \t]+#+)?[ \t]*$/.exec(s)!;
    return { t: "h", level: m[1].length, c: parseInline(m[2]) };
  }
  if (lines.length === 1 && HR.test(s)) return { t: "hr", v: s };
  if (HTML.test(s) || DEFINITION.test(s)) return source(text);
  if (lines.length > 1 && s.includes("|") && isDelimiterRow(lines[1])) {
    const head = columns(s);
    const delims = columns(lines[1]);
    const rows = lines.slice(2).map(columns);
    // cells with no column would be lost on rewrite
    if (head.length !== delims.length || rows.some((r) => r.length > head.length)) return source(text);
    return {
      t: "table",
      align: delims.map((d): Align => (d.startsWith(":") ? (d.endsWith(":") ? "center" : "left") : d.endsWith(":") ? "right" : "")),
      head: head.map(parseInline),
      rows: rows.map((r) => head.map((_, i) => parseInline(r[i] ?? ""))),
    };
  }
  if (QUOTE.test(s)) {
    if (!lines.every((l) => QUOTE.test(l)) || /^ {0,3}>[ \t]*\[!/.test(s)) return source(text);
    const inner = splitDoc(lines.map((l) => l.replace(/^ {0,3}> ?/, "")).join("\n")).pieces.map((p) => parseBlock(p.raw));
    if (!inner.length) return source(text);
    return inner.every((b) => b.t === "p" || b.t === "h" || b.t === "list") ? { t: "quote", c: inner } : source(text);
  }
  if (ITEM.test(s) && indentOf(s) < 4) return parseList(lines) ?? source(text);
  if (INDENTED.test(s)) return { t: "code", fence: "", info: "", v: lines.map((l) => l.replace(INDENTED, "")).join("\n") };
  const last = lines[lines.length - 1];
  if (lines.length > 1 && SETEXT.test(last)) return { t: "h", level: last.trim()[0] === "=" ? 1 : 2, c: parseInline(lines.slice(0, -1).map((l) => l.trim()).join("\n")) };
  return { t: "p", c: parseInline(lines.map((l, i) => (i ? l.replace(/^[ \t]+/, "") : l)).join("\n")) };
}

/** A paragraph's line that would be read as something else, kept as text. */
const escapeStart = (line: string) =>
  line
    .replace(/^(\s*)(#{1,6}(?=[ \t]|$)|>|[-+*](?=[ \t])|(?:[-*_][ \t]*){3,}$|=+[ \t]*$|-+[ \t]*$|```|~~~)/, "$1\\$2")
    .replace(/^(\s*\d{1,9})([.)])(?=[ \t]|$)/, "$1\\$2");

function writeList(list: ListBlock, indent: string): string {
  const lines: string[] = [];
  list.items.forEach((item, i) => {
    const marker = list.ordered ? `${list.start + i}${list.marker}` : list.marker;
    const pad = " ".repeat(marker.length + 1);
    const box = item.task === null ? "" : item.task ? "[x] " : "[ ] ";
    const text = inlineMd(item.c).split("\n").join(`\n${indent}${pad}`);
    lines.push(`${indent}${marker} ${box}${text}`.replace(/[ \t]+$/, ""));
    for (const child of item.sub) lines.push(writeList(child, indent + pad));
  });
  return lines.join(list.loose ? "\n\n" : "\n");
}

const cell = (c: Inline[]) => inlineMd(c, () => "<br>").replace(/\n/g, " ").replace(/(?<!\\)\|/g, "\\|");

/** A block as Markdown, without a line ending. "" means there's nothing to write. */
export function blockMd(b: Block): string {
  switch (b.t) {
    case "p": {
      const text = inlineMd(b.c);
      return text.trim() ? text.split("\n").map(escapeStart).join("\n").replace(/\n+$/, "") : "";
    }
    case "h":
      return `${"#".repeat(b.level)} ${inlineMd(b.c, () => " ")}`.trimEnd();
    case "list":
      return writeList(b, "");
    case "table": {
      const row = (cells: string[]) => `| ${cells.join(" | ")} |`;
      const delim = b.align.map((a) => ({ "": "---", left: ":--", center: ":-:", right: "--:" })[a]);
      return [row(b.head.map(cell)), row(delim), ...b.rows.map((r) => row(r.map(cell)))].join("\n");
    }
    case "code": {
      if (!b.fence && !b.info) return b.v.split("\n").map((l) => (l ? `    ${l}` : "")).join("\n");
      let fence = b.fence || "```";
      while (b.v.split("\n").some((l) => l.trim().startsWith(fence))) fence += fence[0];
      return `${fence}${b.info}\n${b.v ? `${b.v}\n` : ""}${fence}`;
    }
    case "quote":
      return b.c
        .map(blockMd)
        .filter(Boolean)
        .join("\n\n")
        .split("\n")
        .map((l) => (l ? `> ${l}` : ">"))
        .join("\n");
    case "hr":
      return b.v;
    case "source":
      return b.v;
  }
}

export const parseDoc = (text: string): Block[] => splitDoc(text).pieces.map((p, i) => parseBlock(p.raw, i === 0));
export const writeDoc = (blocks: Block[]) => blocks.map(blockMd).filter(Boolean).join("\n\n");

// --- what a block came from ------------------------------------------------------------------------

export interface Kept {
  raw: string;
  gap: string;
  /** what the block on screen wrote when it was loaded: the same now means it wasn't touched */
  base: string;
  /** the record that followed it in the file */
  next: number | null;
}

/**
 * The file again from what's on screen: an untouched block is its own bytes, a changed or new one is
 * written from the model, and the spacing between stays as it was.
 */
export function assemble(doc: { lead: string; tail: string; eol: string }, records: Map<number, Kept>, shown: { id: number | null; md: string }[]): string {
  const used = new Set<number>();
  const list = shown
    .map((b) => {
      // the same record can't stand twice (a split paragraph carries its id to both halves)
      const rec = b.id !== null && !used.has(b.id) ? records.get(b.id) : undefined;
      if (rec) used.add(b.id!);
      const same = rec && b.md === rec.base;
      return { id: rec ? b.id : null, rec, text: same ? rec.raw : b.md.replace(/\n/g, doc.eol) };
    })
    .filter((b) => b.text);
  if (!list.length) return "";
  let out = doc.lead;
  list.forEach((b, i) => {
    out += b.text;
    const next = list[i + 1];
    if (!next) out += doc.tail;
    else if (b.rec && next.id !== null && b.rec.next === next.id) out += b.rec.gap;
    else out += b.rec && /\n[ \t]*\r?\n/.test(b.rec.gap) ? b.rec.gap : doc.eol + doc.eol;
  });
  return out;
}
