/**
 * The editable page: the browser types into it, and everything with a shape (Enter, Backspace at a
 * line's start, Tab, lists, tables, paste, undo) goes through the model so the file stays clean
 * Markdown. No React here; Editor.tsx draws it.
 */
import DOMPurify from "dompurify";
import { blockHtml, readBlocks, safeHref, type DomNode, type Shown } from "./dom.ts";
import { changedPieces, changedRange } from "./merge.ts";
import * as ops from "./ops.ts";
import { assemble, blockMd, CARET, parseBlock, parseDoc, splitDoc, type Block, type Inline, type Kept } from "./md.ts";

export type Command = "heading" | "bold" | "italic" | "list" | "check" | "table" | "undo" | "redo";

export interface SurfaceOptions {
  readOnly: boolean;
  onChange(text: string): void;
  /** an address for a picture in the doc, or null to leave it unloaded */
  image(src: string): Promise<string | null>;
  /** pictures dropped or pasted in: keep them and give back what to write */
  pictures(files: File[]): void;
  onLink(): void;
}

interface Caret {
  block: number;
  offset: number;
}
interface Snapshot {
  html: string;
  caret: Caret | null;
}

const BLOCK_SELECTOR = "p,h1,h2,h3,h4,h5,h6,li,td,th,pre";
const PASTE_TAGS = ["p", "div", "br", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "strong", "b", "em", "i", "del", "s", "code", "pre", "a", "img", "table", "thead", "tbody", "tr", "td", "th", "blockquote", "hr", "span"];

const blockText = (el: Node) => el.textContent ?? "";
const asDom = (el: Element) => ({ childNodes: [el] }) as unknown as DomNode;
const emptyLine = (el: Element) => el.nodeName === "P" && !el.textContent && !el.querySelector("img");

/** The DOM point `offset` characters into an element. */
function pointAt(el: Node, offset: number): [Node, number] {
  const walk = el.ownerDocument!.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let left = offset;
  let last: Node | null = null;
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const length = n.nodeValue!.length;
    if (left <= length && !n.parentElement?.closest("[data-raw]")) return [n, left];
    left -= length;
    last = n;
  }
  if (last) return [last, last.nodeValue!.length];
  return [(el as Element).querySelector?.(BLOCK_SELECTOR) ?? el, 0];
}

export class Surface {
  private meta = { lead: "", tail: "\n", eol: "\n" };
  private records = new Map<number, Kept>();
  private cache = new WeakMap<Element, { html: string; md: string }>();
  private undo: Snapshot[] = [];
  private redo: Snapshot[] = [];
  private lastPush = 0;
  private composing = false;
  private waiting: (() => void)[] = [];
  private text = "";
  private off: (() => void)[] = [];

  constructor(
    readonly root: HTMLElement,
    private opts: SurfaceOptions,
  ) {
    const on = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void) => {
      root.addEventListener(type, fn);
      this.off.push(() => root.removeEventListener(type, fn));
    };
    on("beforeinput", (e) => this.beforeInput(e as InputEvent));
    on("input", () => !this.composing && this.changed());
    on("compositionstart", () => {
      this.snapshot();
      this.composing = true;
    });
    on("compositionend", () => {
      this.composing = false;
      this.changed();
      for (const done of this.waiting.splice(0)) done();
    });
    on("keydown", (e) => this.keydown(e));
    on("change", (e) => this.tick(e));
    on("click", (e) => this.click(e));
    on("paste", (e) => this.paste(e));
    on("drop", (e) => this.drop(e));
  }

  destroy() {
    for (const off of this.off) off();
    for (const done of this.waiting.splice(0)) done();
  }

  /** Resolves once no half-composed word is being typed (accents, Japanese, phone keyboards). */
  settled(): Promise<void> {
    return this.composing ? new Promise((done) => this.waiting.push(done)) : Promise.resolve();
  }

  // --- in and out --------------------------------------------------------------------------------

  /** Show a file. Untouched, `value()` gives back exactly this. */
  load(text: string) {
    const split = splitDoc(text);
    this.meta = { lead: split.lead, tail: split.pieces.at(-1)?.gap ?? "\n", eol: split.eol };
    this.records = new Map();
    this.text = text;
    this.root.innerHTML = split.pieces.map((p, i) => blockHtml(parseBlock(p.raw, i === 0), i)).join("");
    for (const el of Array.from(this.root.children)) {
      const id = Number((el as HTMLElement).dataset.id);
      const piece = split.pieces[id];
      this.records.set(id, { raw: piece.raw, gap: piece.gap, base: this.mdOf(el), next: id + 1 < split.pieces.length ? id + 1 : null });
    }
    this.fill();
    this.loadPictures();
  }

  private mdOf(el: Element): string {
    const html = el.outerHTML;
    const hit = this.cache.get(el);
    if (hit?.html === html) return hit.md;
    const md = readBlocks(asDom(el))
      .map((s) => blockMd(s.block))
      .filter(Boolean)
      .join("\n\n");
    this.cache.set(el, { html, md });
    return md;
  }

  value(): string {
    const shown = Array.from(this.root.children).map((el) => {
      const id = (el as HTMLElement).dataset.id;
      return { id: id === undefined ? null : Number(id), md: this.mdOf(el) };
    });
    return assemble(this.meta, this.records, shown);
  }

  private changed() {
    this.tidy();
    const next = this.value();
    if (next === this.text) return;
    this.text = next;
    this.opts.onChange(next);
  }

  /** The browser can leave loose words or wrappers at the top: they become paragraphs. */
  private tidy() {
    let loose: HTMLParagraphElement | null = null;
    for (const node of Array.from(this.root.childNodes)) {
      if (node.nodeType === 1 && /^(P|H[1-6]|UL|OL|TABLE|PRE|BLOCKQUOTE|HR)$/.test(node.nodeName)) {
        loose = null;
        continue;
      }
      if (!loose) {
        const caret = this.caret();
        loose = document.createElement("p");
        this.root.insertBefore(loose, node);
        loose.appendChild(node);
        this.place(caret);
      } else loose.appendChild(node);
    }
    this.fill();
  }

  /** There's always a line to type on. */
  private fill() {
    if (!this.opts.readOnly && !this.root.firstElementChild) this.root.innerHTML = "<p><br data-fill></p>";
  }

  // --- the caret ---------------------------------------------------------------------------------

  private range(): Range | null {
    const s = document.getSelection();
    if (!s || !s.rangeCount) return null;
    const r = s.getRangeAt(0);
    return this.root.contains(r.startContainer) && this.root.contains(r.endContainer) ? r : null;
  }

  private topOf(node: Node): HTMLElement | null {
    let n: Node | null = node;
    while (n && n.parentNode !== this.root) n = n.parentNode;
    return n?.nodeType === 1 ? (n as HTMLElement) : null;
  }

  private caret(): Caret | null {
    const r = this.range();
    const top = r && this.topOf(r.startContainer);
    if (!r || !top) return null;
    const before = document.createRange();
    before.setStart(top, 0);
    before.setEnd(r.startContainer, r.startOffset);
    return { block: Array.prototype.indexOf.call(this.root.children, top), offset: before.toString().length };
  }

  private place(c: Caret | null) {
    if (!c) return;
    const el = this.root.children[Math.min(c.block, this.root.children.length - 1)];
    if (el) this.select(...pointAt(el, c.offset));
  }

  private select(node: Node, offset: number) {
    const r = document.createRange();
    r.setStart(node, offset);
    r.collapse(true);
    const s = document.getSelection()!;
    s.removeAllRanges();
    s.addRange(r);
  }

  focus(atEnd = false) {
    this.root.focus({ preventScroll: true });
    if (atEnd && this.root.lastElementChild) this.select(...pointAt(this.root.lastElementChild, blockText(this.root.lastElementChild).length));
  }

  // --- undo --------------------------------------------------------------------------------------

  private now(): Snapshot {
    return { html: this.root.innerHTML, caret: this.caret() };
  }

  private snapshot() {
    this.undo.push(this.now());
    if (this.undo.length > 200) this.undo.shift();
    this.redo = [];
    this.lastPush = Date.now();
  }

  private travel(from: Snapshot[], to: Snapshot[]) {
    const s = from.pop();
    if (!s) return;
    to.push(this.now());
    this.root.innerHTML = s.html;
    this.place(s.caret);
    this.lastPush = 0;
    this.changed();
  }

  // --- changes with a shape ----------------------------------------------------------------------

  private elements(blocks: Block[], id: string | undefined): HTMLElement[] {
    const box = document.createElement("div");
    box.innerHTML = blocks.map((b, i) => blockHtml(b, i === 0 && id !== undefined ? Number(id) : null)).join("");
    return Array.from(box.children) as HTMLElement[];
  }

  /** Where the marker landed: the caret goes there and the marker goes away. */
  private settle(scope: Node) {
    const walk = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const at = n.nodeValue!.indexOf(CARET);
      if (at < 0) continue;
      const text = n as Text;
      text.nodeValue = text.nodeValue!.slice(0, at) + text.nodeValue!.slice(at + 1);
      const parent = text.parentElement!;
      if (!text.nodeValue) {
        const line = parent.closest(BLOCK_SELECTOR) ?? parent;
        const index = Array.prototype.indexOf.call(parent.childNodes, text);
        text.remove();
        if (!line.textContent && !line.querySelector("br,img")) line.append(document.createElement("br"));
        if (!line.textContent) line.querySelector(":scope > br:last-child")?.setAttribute("data-fill", "");
        this.select(parent, Math.min(index, parent.childNodes.length));
      } else this.select(text, at);
      return;
    }
  }

  /**
   * Run a change from ops.ts on the block the caret is in (and, for Backspace, the one above).
   * Returns false when the model has nothing to say, so the browser can carry on.
   */
  private apply(op: (block: Block, prev: Block | null) => { from: "prev" | "self"; blocks: Block[] } | null): boolean {
    const r = this.range();
    if (!r) return false;
    const before = this.now();
    if (!r.collapsed) r.deleteContents();
    const el = this.topOf(r.startContainer);
    if (!el) return false;
    const marker = document.createTextNode(CARET);
    r.insertNode(marker);
    const read = (e: Element | null) => (e ? (readBlocks(asDom(e))[0]?.block ?? null) : null);
    const prevEl = el.previousElementSibling as HTMLElement | null;
    const made = op(read(el) ?? { t: "p", c: [{ t: "text", v: CARET }] }, read(prevEl) ?? (prevEl ? { t: "p", c: [] } : null));
    if (!made) {
      const prior = marker.previousSibling;
      const offset = prior?.nodeType === 3 ? prior.nodeValue!.length : 0;
      const parent = marker.parentNode!;
      const index = Array.prototype.indexOf.call(parent.childNodes, marker);
      marker.remove();
      if (prior?.nodeType === 3) this.select(prior, offset);
      else this.select(parent, index);
      return false;
    }
    marker.remove();
    this.undo.push(before);
    this.redo = [];
    this.lastPush = 0;
    const target = made.from === "prev" && prevEl ? prevEl : el;
    const fresh = this.elements(made.blocks, target.dataset.id);
    target.replaceWith(...fresh);
    if (target !== el) el.remove();
    // the marker is in the new blocks now
    for (const f of fresh) this.settle(f);
    this.loadPictures();
    this.changed();
    return true;
  }

  private self(fn: (block: Block) => Block[] | null) {
    return this.apply((block) => {
      const blocks = fn(block);
      return blocks && { from: "self", blocks };
    });
  }

  command(name: Command) {
    if (this.opts.readOnly) return;
    if (!this.range()) this.focus(true);
    if (name === "undo") return this.travel(this.undo, this.redo);
    if (name === "redo") return this.travel(this.redo, this.undo);
    if (name === "bold" || name === "italic") {
      this.snapshot();
      document.execCommand("styleWithCSS", false, "false");
      document.execCommand(name);
      return this.changed();
    }
    if (name === "heading") this.self(ops.cycleHeading);
    else if (name === "list") this.self((b) => ops.toggleList(b, false));
    else if (name === "check") this.self((b) => ops.toggleList(b, true));
    else if (name === "table") this.self((b) => [...(b.t === "p" && ops.isEmpty(b.c) ? [] : [stripMarker(b)]), ops.newTable(), { t: "p", c: [] }]);
  }

  private inPre() {
    const r = this.range();
    return !!r && !!(r.startContainer.nodeType === 1 ? (r.startContainer as Element) : r.startContainer.parentElement)?.closest("pre");
  }

  private insert(node: Node, after = node) {
    const r = this.range();
    if (!r) return;
    r.deleteContents();
    r.insertNode(node);
    this.select(after.parentNode!, Array.prototype.indexOf.call(after.parentNode!.childNodes, after) + 1);
  }

  private lineBreak() {
    const r = this.range();
    const top = r && this.topOf(r.startContainer);
    if (!top || /^H[1-6]$/.test(top.nodeName)) return;
    this.snapshot();
    if (this.inPre()) this.insert(document.createTextNode("\n"));
    else {
      const br = document.createElement("br");
      br.setAttribute("data-d", top.nodeName === "TABLE" ? "<br>" : "  ");
      this.insert(br);
    }
    // a break at the very end needs something after it to show as a line
    const at = this.range()!;
    const line = (at.startContainer.nodeType === 1 ? (at.startContainer as Element) : at.startContainer.parentElement!).closest(BLOCK_SELECTOR) ?? top;
    const rest = document.createRange();
    rest.setStart(at.startContainer, at.startOffset);
    rest.setEnd(line, line.childNodes.length);
    const after = rest.cloneContents();
    if (!after.textContent && !after.querySelector("br,img")) {
      const fill = document.createElement("br");
      fill.setAttribute("data-fill", "");
      at.insertNode(fill);
      this.select(fill.parentNode!, Array.prototype.indexOf.call(fill.parentNode!.childNodes, fill));
    }
    this.changed();
  }

  private beforeInput(e: InputEvent) {
    if (this.opts.readOnly) return e.preventDefault();
    const type = e.inputType;
    if (type === "historyUndo" || type === "historyRedo") {
      e.preventDefault();
      return this.command(type === "historyUndo" ? "undo" : "redo");
    }
    if (type === "insertParagraph") {
      e.preventDefault();
      // Enter in code is a new line, until a blank last line leaves it
      if (!this.self(ops.enter)) this.lineBreak();
      return;
    }
    if (type === "insertLineBreak") {
      e.preventDefault();
      return this.lineBreak();
    }
    if (type === "deleteContentBackward" && this.range()?.collapsed && this.apply((block, prev) => ops.backspace(prev, block))) return e.preventDefault();
    // typing is undone a few words at a time
    if (!this.composing && (Date.now() - this.lastPush > 900 || type !== "insertText" || e.data === " ")) this.snapshot();
  }

  private keydown(e: KeyboardEvent) {
    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();
    if (this.opts.readOnly || e.isComposing) return;
    if (mod && !e.altKey && (key === "z" || key === "y")) {
      e.preventDefault();
      this.command(key === "y" || e.shiftKey ? "redo" : "undo");
    } else if (mod && !e.shiftKey && !e.altKey && (key === "b" || key === "i")) {
      e.preventDefault();
      this.command(key === "b" ? "bold" : "italic");
    } else if (mod && key === "k") {
      e.preventDefault();
      // the app's own search opens on the same keys: in a doc they make a link
      e.stopPropagation();
      this.opts.onLink();
    } else if (e.key === "Tab" && !mod && !e.altKey) {
      const r = this.range();
      const top = r && this.topOf(r.startContainer);
      if (top?.nodeName === "TABLE") {
        e.preventDefault();
        this.self((b) => (b.t === "table" ? ops.tableTab(b, e.shiftKey) : null));
      } else if (top?.nodeName === "UL" || top?.nodeName === "OL") {
        e.preventDefault();
        this.self((b) => (b.t === "list" ? (e.shiftKey ? ops.outdent(b) : ops.indent(b)) : null));
      } else if (this.inPre()) {
        e.preventDefault();
        this.snapshot();
        this.insert(document.createTextNode("  "));
        this.changed();
      }
      // anywhere else Tab moves on, as it does on every page
    }
  }

  private tick(e: Event) {
    const box = e.target as HTMLInputElement;
    if (box.type !== "checkbox") return;
    if (this.opts.readOnly) return void (box.checked = !box.checked);
    // the snapshot holds it as it was (the attribute hasn't moved yet)
    this.snapshot();
    box.toggleAttribute("checked", box.checked);
    box.closest("li")?.setAttribute("data-task", box.checked ? "x" : " ");
    this.changed();
  }

  private click(e: MouseEvent) {
    const a = (e.target as Element).closest?.("a");
    if (!a || !this.root.contains(a)) return;
    e.preventDefault();
    const href = safeHref(a.getAttribute("data-href") ?? "");
    // while editing, a plain click puts the caret in the link; with ⌘ or Ctrl it opens
    if (/^(https?:|mailto:)/i.test(href) && (this.opts.readOnly || e.metaKey || e.ctrlKey)) window.open(href, "_blank", "noopener,noreferrer");
  }

  // --- links -------------------------------------------------------------------------------------

  /** What the link button works on: the selection now, and the address it already has. */
  linkTarget(): { href: string; apply(href: string): void } | null {
    if (this.opts.readOnly) return null;
    if (!this.range()) this.focus(true);
    const r = this.range()!.cloneRange();
    const start = r.startContainer.nodeType === 1 ? (r.startContainer as Element) : r.startContainer.parentElement!;
    const found = start.closest("a");
    return {
      href: found?.getAttribute("data-href") ?? "",
      apply: (href) => {
        this.root.focus({ preventScroll: true });
        const s = document.getSelection()!;
        s.removeAllRanges();
        s.addRange(r);
        const to = href.trim();
        const address = to && !/^[a-z][a-z0-9+.-]*:|^[#./]/i.test(to) && /^[\w-]+(\.[\w-]+)+(\/|$)/.test(to) ? `https://${to}` : to;
        if (found) {
          this.snapshot();
          if (!address) found.replaceWith(...Array.from(found.childNodes));
          else {
            found.setAttribute("data-href", address);
            if (safeHref(address)) found.setAttribute("href", address);
            else found.removeAttribute("href");
          }
        } else if (address && safeHref(address)) {
          this.snapshot();
          const a = document.createElement("a");
          a.setAttribute("href", address);
          a.setAttribute("data-href", address);
          if (r.collapsed) a.textContent = to;
          else a.append(r.extractContents());
          r.insertNode(a);
          this.select(a.parentNode!, Array.prototype.indexOf.call(a.parentNode!.childNodes, a) + 1);
        }
        this.changed();
      },
    };
  }

  // --- pictures ----------------------------------------------------------------------------------

  private loadPictures() {
    for (const img of Array.from(this.root.querySelectorAll<HTMLImageElement>("img[data-src]:not([src])"))) {
      void this.opts.image(img.dataset.src!).then((url) => url && img.setAttribute("src", url));
    }
  }

  /** Put a kept picture on its own line under the caret. */
  insertPicture(src: string, alt: string) {
    if (!this.range()) this.focus(true);
    const top = this.topOf(this.range()!.startContainer);
    this.snapshot();
    const [p] = this.elements([{ t: "p", c: [{ t: "img", src, alt }] }], undefined);
    if (top && emptyLine(top)) top.replaceWith(p);
    else if (top) top.after(p);
    else this.root.append(p);
    if (!p.nextElementSibling) p.after(...this.elements([{ t: "p", c: [] }], undefined));
    this.select(p.nextElementSibling!, 0);
    this.loadPictures();
    this.changed();
  }

  // --- paste and drop ----------------------------------------------------------------------------

  private paste(e: ClipboardEvent) {
    e.preventDefault();
    if (this.opts.readOnly || !e.clipboardData) return;
    const files = Array.from(e.clipboardData.files).filter((f) => f.type.startsWith("image/"));
    const html = e.clipboardData.getData("text/html");
    const text = e.clipboardData.getData("text/plain").replace(/\r\n?/g, "\n");
    if (files.length && !text) return this.opts.pictures(files);
    this.put(html, text);
  }

  private put(html: string, text: string) {
    if (!this.range()) this.focus(true);
    if (this.inPre()) {
      this.snapshot();
      this.insert(document.createTextNode(text));
      return this.changed();
    }
    let blocks: Block[] = [];
    if (html) {
      // data-src is how a picture copied from a doc says where it lives
      const clean = DOMPurify.sanitize(html, { ALLOWED_TAGS: PASTE_TAGS, ALLOWED_ATTR: ["href", "src", "alt", "title", "style", "start", "data-src"], ALLOW_DATA_ATTR: false });
      // parsed apart from the page: nothing in it loads or runs
      const body = new DOMParser().parseFromString(clean, "text/html").body;
      // a picture from somewhere else is only worth keeping if its address works from here
      for (const img of Array.from(body.querySelectorAll("img"))) if (!img.hasAttribute("data-src") && !/^https?:/i.test(img.getAttribute("src") ?? "")) img.remove();
      blocks = readBlocks(body as unknown as DomNode, { collapse: true }).map((s: Shown) => s.block);
    }
    if (!blocks.length && text) blocks = parseDoc(text);
    if (!blocks.length) return;
    const top = this.topOf(this.range()!.startContainer);
    const inLine = blocks.length === 1 && blocks[0].t === "p";
    if (inLine || (top && /^(TABLE|UL|OL|H[1-6]|BLOCKQUOTE)$/.test(top.nodeName))) {
      this.snapshot();
      const words: Inline[] = blocks.flatMap((b, i) => [...(i ? [{ t: "text", v: " " } as Inline] : []), ...(b.t === "p" || b.t === "h" ? b.c : [{ t: "text", v: blockMd(b).replace(/\n/g, " ") } as Inline])]);
      const box = document.createElement("div");
      box.innerHTML = blockHtml({ t: "p", c: words });
      const nodes = Array.from(box.firstElementChild!.childNodes).filter((n) => !(n as Element).hasAttribute?.("data-fill"));
      if (nodes.length) {
        const frag = document.createDocumentFragment();
        frag.append(...nodes);
        this.insert(frag, nodes[nodes.length - 1]);
      }
    } else {
      // split the line at the caret and put the pasted blocks between
      if (!this.self(ops.enter)) this.snapshot();
      const after = this.topOf(this.range()?.startContainer ?? this.root);
      const fresh = this.elements(blocks, undefined);
      if (after) after.before(...fresh);
      else this.root.append(...fresh);
      const prior = fresh[0].previousElementSibling;
      if (prior && emptyLine(prior)) prior.remove();
      const last = fresh[fresh.length - 1];
      this.select(...pointAt(last, blockText(last).length));
    }
    this.loadPictures();
    this.changed();
  }

  private drop(e: DragEvent) {
    if (!e.dataTransfer) return;
    const files = Array.from(e.dataTransfer.files);
    e.preventDefault();
    e.stopPropagation();
    if (this.opts.readOnly) return;
    const at = (document as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null }).caretRangeFromPoint?.(e.clientX, e.clientY);
    if (at && this.root.contains(at.startContainer)) this.select(at.startContainer, at.startOffset);
    if (files.length) this.opts.pictures(files.filter((f) => f.type.startsWith("image/")));
    else this.put(e.dataTransfer.getData("text/html"), e.dataTransfer.getData("text/plain"));
  }

  // --- someone else's changes --------------------------------------------------------------------

  /** Show new text (merged, or an agent's) and keep the caret by the words it was in. */
  replace(text: string) {
    const c = this.caret();
    const here = c && this.root.children[c.block] ? this.mdOf(this.root.children[c.block]) : null;
    this.load(text);
    // older states would undo their work along with yours
    this.undo = [];
    this.redo = [];
    if (!c) return;
    const same = Array.from(this.root.children)
      .map((el, i) => ({ i, el }))
      .filter((x) => this.mdOf(x.el) === here)
      .sort((a, b) => Math.abs(a.i - c.block) - Math.abs(b.i - c.block))[0];
    this.place({ block: same?.i ?? c.block, offset: c.offset });
  }

  /** The stretches on screen that hold what changed between two versions of the file. */
  ranges(before: string, after: string): Range[] {
    const theirs = splitDoc(after).pieces;
    const out: Range[] = [];
    const shown = Array.from(this.root.children);
    for (const { index, was } of changedPieces(before, after)) {
      // the screen may hold your own lines too, so find the block by what it says
      const want = blockMd(parseBlock(theirs[index].raw, index === 0));
      const el = shown.find((e) => this.mdOf(e) === want) ?? shown[index];
      if (!el) continue;
      let from = 0;
      let to = blockText(el).length;
      if (was !== null) {
        const box = document.createElement("div");
        box.innerHTML = blockHtml(parseBlock(was, index === 0));
        const span = changedRange(blockText(box), blockText(el));
        // only words were taken out: nothing new to point at
        if (!span) continue;
        ({ from, to } = span);
      }
      const r = document.createRange();
      r.setStart(...pointAt(el, from));
      r.setEnd(...pointAt(el, to));
      if (!r.collapsed) out.push(r);
    }
    return out;
  }
}

/** A block as it was, without the caret marker (for putting something new after it). */
function stripMarker(b: Block): Block {
  return JSON.parse(JSON.stringify(b).replaceAll(CARET, "")) as Block;
}
