/**
 * The model on screen and back: blocks to HTML (every value escaped, addresses checked), and a DOM
 * tree to blocks. Reading takes anything with childNodes, so it also cleans pasted HTML: only the
 * things a doc can hold come through, and scripts, styles and attributes are simply never read.
 */
import { normalize, type Align, type Block, type Inline, type ListBlock, type ListItem } from "./md.ts";

export interface DomNode {
  nodeType: number;
  nodeName: string;
  nodeValue: string | null;
  textContent: string | null;
  childNodes: ArrayLike<DomNode>;
  getAttribute?(name: string): string | null;
}

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Web, mail and relative addresses only. */
export const safeHref = (href: string) => (/^(https?:|mailto:|#)/i.test(href.trim()) || !/^[a-z][a-z0-9+.-]*:/i.test(href.trim()) ? href : "");

const attr = (name: string, value: string | undefined | null) => (value === undefined || value === null ? "" : ` ${name}="${esc(value)}"`);
const FILL = "<br data-fill>";

export function inlineHtml(nodes: Inline[]): string {
  return nodes
    .map((n) => {
      switch (n.t) {
        case "text":
          return esc(n.v);
        case "b":
          return `<strong data-d="${esc(n.d)}">${inlineHtml(n.c)}</strong>`;
        case "i":
          return `<em data-d="${esc(n.d)}">${inlineHtml(n.c)}</em>`;
        case "s":
          return `<del data-d="${esc(n.d)}">${inlineHtml(n.c)}</del>`;
        case "code":
          return `<code data-d="${esc(n.d)}">${esc(n.v)}</code>`;
        case "a": {
          const href = safeHref(n.href);
          return `<a${href ? attr("href", href) : ""} data-href="${esc(n.href)}"${attr("title", n.title)} rel="noopener noreferrer">${inlineHtml(n.c)}</a>`;
        }
        case "img":
          // the address goes in data-src: the page decides what's safe to load (Editor.tsx)
          return `<img data-src="${esc(n.src)}" alt="${esc(n.alt)}"${attr("title", n.title)} contenteditable="false">`;
        case "br":
          return `<br data-d="${esc(n.d)}">`;
        case "raw":
          return `<span class="md-raw" data-raw="${esc(n.v)}" contenteditable="false">${esc(n.show)}</span>`;
      }
    })
    .join("");
}

const filled = (nodes: Inline[]) => inlineHtml(nodes) || FILL;

function listHtml(list: ListBlock, id: string): string {
  const tag = list.ordered ? "ol" : "ul";
  const items = list.items
    .map((item) => {
      const task = item.task === null ? "" : ` data-task="${item.task ? "x" : " "}"`;
      const box = item.task === null ? "" : `<input type="checkbox" data-ui contenteditable="false" aria-label="Done"${item.task ? " checked" : ""}>`;
      return `<li${task}>${box}${filled(item.c)}${item.sub.map((s) => listHtml(s, "")).join("")}</li>`;
    })
    .join("");
  return `<${tag}${id} data-marker="${esc(list.marker)}"${list.loose ? " data-loose" : ""}${list.ordered ? ` start="${list.start}"` : ""}>${items}</${tag}>`;
}

/** One block as HTML; `id` marks which piece of the file it came from. */
export function blockHtml(b: Block, id?: number | null): string {
  const own = id === undefined || id === null ? "" : ` data-id="${id}"`;
  switch (b.t) {
    case "p":
      return `<p${own}>${filled(b.c)}</p>`;
    case "h":
      return `<h${b.level}${own}>${filled(b.c)}</h${b.level}>`;
    case "list":
      return listHtml(b, own);
    case "table": {
      const style = (i: number) => (b.align[i] ? ` style="text-align:${b.align[i]}"` : "");
      const row = (cells: Inline[][], tag: "th" | "td") => `<tr>${cells.map((c, i) => `<${tag}${tag === "th" ? ' scope="col"' : ""}${style(i)}>${filled(c)}</${tag}>`).join("")}</tr>`;
      return `<table${own} data-align="${b.align.join(",")}"><thead>${row(b.head, "th")}</thead><tbody>${b.rows.map((r) => row(r, "td")).join("")}</tbody></table>`;
    }
    case "code":
      return `<pre${own} data-fence="${esc(b.fence)}" data-info="${esc(b.info)}" spellcheck="false">${preHtml(b.v)}</pre>`;
    case "quote":
      return `<blockquote${own}>${b.c.map((x) => blockHtml(x)).join("")}</blockquote>`;
    case "hr":
      return `<hr${own} data-v="${esc(b.v)}" contenteditable="false">`;
    case "source":
      return `<pre${own} data-source${/^---\n/.test(b.v) ? " data-front" : ""} spellcheck="false">${preHtml(b.v)}</pre>`;
  }
}

// a <br> at the end keeps an empty last line clickable; the leading one survives HTML's rule of dropping it
const preHtml = (v: string) => `${v.startsWith("\n") ? "\n" : ""}${esc(v)}${!v || v.endsWith("\n") ? FILL : ""}`;

// --- reading -------------------------------------------------------------------------------------

const get = (n: DomNode, name: string) => n.getAttribute?.(name) ?? null;
const has = (n: DomNode, name: string) => get(n, name) !== null;
const kids = (n: DomNode) => Array.from(n.childNodes);
const isElement = (n: DomNode) => n.nodeType === 1;

const DROP = new Set(["SCRIPT", "STYLE", "TEMPLATE", "HEAD", "META", "TITLE", "NOSCRIPT", "IFRAME", "OBJECT", "EMBED", "SVG", "INPUT", "BUTTON", "SELECT", "TEXTAREA", "LINK", "CANVAS", "VIDEO", "AUDIO"]);
const BLOCKS = new Set(["P", "DIV", "H1", "H2", "H3", "H4", "H5", "H6", "UL", "OL", "LI", "TABLE", "PRE", "BLOCKQUOTE", "HR", "SECTION", "ARTICLE", "HEADER", "FOOTER", "MAIN", "BODY", "HTML", "FIGURE", "NAV", "ASIDE"]);

interface Reading {
  /** pasted HTML: its line breaks and runs of spaces are layout, not words */
  collapse?: boolean;
}

export function readInline(nodes: ArrayLike<DomNode>, opts: Reading = {}): Inline[] {
  const out: Inline[] = [];
  const walk = (list: ArrayLike<DomNode>, into: Inline[]) => {
    for (const n of Array.from(list)) {
      if (n.nodeType === 3) {
        // the browser types non-breaking spaces; the file's own ones are kept apart (md.ts)
        const text = (n.nodeValue ?? "").replace(/\u00a0/g, " ");
        const v = opts.collapse ? text.replace(/[ \t\r\n]+/g, " ") : text;
        if (v) into.push({ t: "text", v });
        continue;
      }
      if (!isElement(n)) continue;
      const tag = n.nodeName.toUpperCase();
      if (has(n, "data-raw")) {
        into.push({ t: "raw", v: get(n, "data-raw")!, show: n.textContent ?? "" });
        continue;
      }
      if (DROP.has(tag) || has(n, "data-ui")) continue;
      const wrap = (t: "b" | "i" | "s", d: string) => {
        const c: Inline[] = [];
        walk(n.childNodes, c);
        into.push({ t, d: get(n, "data-d") || d, c });
      };
      const style = get(n, "style") ?? "";
      if (tag === "BR") {
        if (!has(n, "data-fill")) into.push({ t: "br", d: get(n, "data-d") ?? "" });
      } else if ((tag === "STRONG" || tag === "B") && !/font-weight:\s*(normal|400)/i.test(style)) wrap("b", "**");
      else if (tag === "EM" || tag === "I") wrap("i", "*");
      else if (tag === "DEL" || tag === "S" || tag === "STRIKE") wrap("s", "~~");
      else if (tag === "CODE") into.push({ t: "code", v: (n.textContent ?? "").replace(/\n/g, " "), d: get(n, "data-d") || "`" });
      else if (tag === "IMG") {
        const src = get(n, "data-src") ?? get(n, "src") ?? "";
        if (src && safeHref(src)) into.push({ t: "img", src, alt: get(n, "alt") ?? "", ...(get(n, "title") ? { title: get(n, "title")! } : {}) });
      } else if (tag === "A") {
        const c: Inline[] = [];
        walk(n.childNodes, c);
        const own = get(n, "data-href");
        const href = own ?? safeHref(get(n, "href") ?? "");
        if (href || own !== null) into.push({ t: "a", href, ...(get(n, "title") ? { title: get(n, "title")! } : {}), c });
        else into.push(...c);
      } else if (/font-weight:\s*(bold|[6-9]00)/i.test(style)) wrap("b", "**");
      else if (/font-style:\s*italic/i.test(style)) wrap("i", "*");
      else {
        // a block the browser put inside a line starts a new line
        if (BLOCKS.has(tag) && into.length && into[into.length - 1].t !== "br") into.push({ t: "br", d: "" });
        walk(n.childNodes, into);
      }
    }
  };
  walk(nodes, out);
  // the browser leaves a <br> at the end of a line it wants to keep open
  while (out[out.length - 1]?.t === "br") out.pop();
  return normalize(out);
}

/** The text of a code or source block, line breaks included. */
export function preText(el: DomNode): string {
  let out = "";
  const walk = (n: DomNode) => {
    for (const c of kids(n)) {
      if (c.nodeType === 3) out += c.nodeValue ?? "";
      else if (c.nodeName === "BR") {
        if (!has(c, "data-fill")) out += "\n";
      } else if (isElement(c) && !has(c, "data-ui")) {
        if ((c.nodeName === "DIV" || c.nodeName === "P") && out && !out.endsWith("\n")) out += "\n";
        walk(c);
      }
    }
  };
  walk(el);
  return out.replace(/\u00a0/g, " ");
}

function readList(el: DomNode, opts: Reading): ListBlock {
  const ordered = el.nodeName === "OL";
  const items: ListItem[] = [];
  for (const li of kids(el)) {
    if (!isElement(li)) continue;
    if (li.nodeName === "UL" || li.nodeName === "OL") {
      // a list straight inside a list belongs to the item above it
      items.at(-1)?.sub.push(readList(li, opts));
      continue;
    }
    const inner = kids(li);
    const nested = inner.filter((n) => n.nodeName === "UL" || n.nodeName === "OL");
    const box = inner.find((n) => n.nodeName === "INPUT" && get(n, "type") === "checkbox");
    const task = get(li, "data-task") ?? (box ? (has(box, "checked") ? "x" : " ") : null);
    items.push({ task: task === null ? null : task !== " ", c: readInline(inner.filter((n) => !nested.includes(n)), opts), sub: nested.map((n) => readList(n, opts)) });
  }
  const start = Number(get(el, "start") ?? 1);
  return { t: "list", ordered, start: Number.isFinite(start) ? start : 1, marker: get(el, "data-marker") ?? (ordered ? "." : "-"), loose: has(el, "data-loose"), items };
}

function readTable(el: DomNode, opts: Reading): Block | null {
  const rows: DomNode[] = [];
  const find = (n: DomNode) => {
    for (const c of kids(n)) {
      if (c.nodeName === "TR") rows.push(c);
      else if (c.nodeName === "THEAD" || c.nodeName === "TBODY" || c.nodeName === "TFOOT") find(c);
    }
  };
  find(el);
  const cells = rows.map((r) => kids(r).filter((c) => c.nodeName === "TD" || c.nodeName === "TH").map((c) => readInline(c.childNodes, opts)));
  const width = Math.max(0, ...cells.map((r) => r.length));
  if (!width) return null;
  const square = cells.map((r) => Array.from({ length: width }, (_, i) => r[i] ?? []));
  const given = (get(el, "data-align") ?? "").split(",") as Align[];
  return { t: "table", align: Array.from({ length: width }, (_, i) => given[i] ?? ""), head: square[0], rows: square.slice(1) };
}

export interface Shown {
  id: number | null;
  block: Block;
}

/** The blocks under a root: what's on screen, or what was pasted. */
export function readBlocks(root: DomNode, opts: Reading = {}): Shown[] {
  const out: Shown[] = [];
  let loose: DomNode[] = [];
  const flush = () => {
    const c = readInline(loose, opts);
    if (c.length && !(c.length === 1 && c[0].t === "text" && !c[0].v.trim())) out.push({ id: null, block: { t: "p", c } });
    loose = [];
  };
  for (const n of kids(root)) {
    const tag = n.nodeName.toUpperCase();
    if (isElement(n) && (DROP.has(tag) || has(n, "data-ui"))) continue;
    if (!isElement(n) || !BLOCKS.has(tag)) {
      // pasted wrappers (spans, Google Docs' <b style="font-weight:normal">) may hold whole blocks
      if (isElement(n) && !has(n, "data-raw") && kids(n).some((c) => BLOCKS.has(c.nodeName))) {
        flush();
        out.push(...readBlocks(n, opts));
      } else if (n.nodeType !== 8) loose.push(n);
      continue;
    }
    flush();
    const raw = get(n, "data-id");
    const id = raw === null ? null : Number(raw);
    const one = (block: Block | null) => block && out.push({ id, block });
    if (/^H[1-6]$/.test(tag)) one({ t: "h", level: Number(tag[1]), c: readInline(n.childNodes, opts) });
    else if (tag === "UL" || tag === "OL") one(readList(n, opts));
    else if (tag === "LI") one({ t: "list", ordered: false, start: 1, marker: "-", loose: false, items: [{ task: null, c: readInline(n.childNodes, opts), sub: [] }] });
    else if (tag === "TABLE") one(readTable(n, opts));
    else if (tag === "PRE") {
      const v = preText(n);
      one(has(n, "data-source") ? { t: "source", v } : { t: "code", fence: get(n, "data-fence") ?? "```", info: get(n, "data-info") ?? "", v: opts.collapse ? v.replace(/\n$/, "") : v });
    } else if (tag === "BLOCKQUOTE") one({ t: "quote", c: readBlocks(n, opts).map((s) => s.block) });
    else if (tag === "HR") one({ t: "hr", v: get(n, "data-v") ?? "---" });
    else if (tag !== "P" && kids(n).some((c) => BLOCKS.has(c.nodeName))) {
      const inner = readBlocks(n, opts);
      if (inner.length) out.push(...inner.map((s, i) => ({ id: i ? s.id : (s.id ?? id), block: s.block })));
    } else one({ t: "p", c: readInline(n.childNodes, opts) });
  }
  flush();
  return out;
}
