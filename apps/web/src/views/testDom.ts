/**
 * Enough of a page for the real react-dom, for what only happens when it mounts and takes away real parts of
 * one: refs let go before effects are cleaned up, events that go down and up the tree, focus. Tests whose
 * hooks can be run by hand use testHooks.ts. Call `fakePage()` before react-dom is imported, as it looks for a
 * page when it loads.
 */
import { vi } from "vitest";

type Listener = { type: string; fn: (e: any) => void; capture: boolean };

class PageNode {
  parentNode: PageNode | null = null;
  childNodes: PageNode[] = [];
  listeners: Listener[] = [];
  nodeValue: string | null = null;
  constructor(public nodeType: number, public nodeName: string, public ownerDocument: any) {}
  get firstChild(): PageNode | null { return this.childNodes[0] ?? null; }
  get lastChild(): PageNode | null { return this.childNodes.at(-1) ?? null; }
  get parentElement() { return this.parentNode; }
  private beside(by: number) { const all = this.parentNode?.childNodes ?? []; return all[all.indexOf(this) + by] ?? null; }
  get nextSibling(): PageNode | null { return this.beside(1); }
  get previousSibling(): PageNode | null { return this.parentNode?.childNodes[0] === this ? null : this.beside(-1); }
  get isConnected(): boolean { return this.nodeType === 9 || !!this.parentNode?.isConnected; }
  getRootNode(): PageNode { return this.parentNode?.getRootNode() ?? this; }
  insertBefore(node: PageNode, before: PageNode | null) {
    node.parentNode?.removeChild(node);
    this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, node);
    node.parentNode = this;
    return node;
  }
  appendChild(node: PageNode) { return this.insertBefore(node, null); }
  removeChild(node: PageNode) {
    this.childNodes.splice(this.childNodes.indexOf(node), 1);
    node.parentNode = null;
    // what had the keyboard went with it
    if (node.contains(this.ownerDocument?.activeElement)) this.ownerDocument.activeElement = this.ownerDocument.body;
    return node;
  }
  contains(node: PageNode | null): boolean { for (let n = node; n; n = n.parentNode) if (n === this) return true; return false; }
  get textContent(): string { return this.nodeValue ?? this.childNodes.map((c) => c.textContent).join(""); }
  set textContent(text: string) {
    if (this.nodeType === 3) this.nodeValue = text;
    else {
      [...this.childNodes].forEach((c) => this.removeChild(c));
      if (text) this.appendChild(this.ownerDocument.createTextNode(text));
    }
  }
  all(): PageNode[] { return this.childNodes.flatMap((c) => [c, ...c.all()]); }
  compareDocumentPosition(other: PageNode) {
    const order = this.getRootNode().all();
    return order.indexOf(other) > order.indexOf(this) ? 4 : 2;
  }
  addEventListener(type: string, fn: Listener["fn"], how?: boolean | { capture?: boolean }) { this.listeners.push({ type, fn, capture: typeof how === "object" ? !!how.capture : !!how }); }
  removeEventListener(type: string, fn: Listener["fn"], how?: boolean | { capture?: boolean }) {
    const capture = typeof how === "object" ? !!how.capture : !!how;
    this.listeners = this.listeners.filter((l) => l.type !== type || l.fn !== fn || l.capture !== capture);
  }
  /** Down from the window to this, then up again, as a page's own keys and clicks go. */
  fire(type: string, fields: object = {}) {
    const path: { listeners: Listener[] }[] = [];
    for (let n: PageNode | null = this; n; n = n.parentNode) path.push(n);
    path.push((globalThis as any).window);
    let stopped = false;
    const e: any = { type, target: this, bubbles: true, cancelable: true, defaultPrevented: false, timeStamp: Date.now(), getModifierState: () => false, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, preventDefault: () => (e.defaultPrevented = true), stopPropagation: () => (stopped = true), stopImmediatePropagation: () => (stopped = true), ...fields };
    for (const [nodes, capture] of [[[...path].reverse(), true], [path, false]] as const)
      for (const node of nodes) {
        if (stopped) return e;
        e.currentTarget = node;
        for (const l of [...node.listeners]) if (l.type === type && l.capture === capture) l.fn(e);
      }
    return e;
  }
}

export class PageElement extends PageNode {
  attributes = new Map<string, string>();
  style = new Proxy({} as Record<string, unknown>, { get: (t, k: string) => (k === "setProperty" ? (n: string, v: string) => (t[n] = v) : (t[k] ?? "")), set: (t, k: string, v) => ((t[k] = v), true) });
  offsetParent = {};
  offsetWidth = 0; offsetHeight = 0; clientWidth = 640; clientHeight = 400;
  constructor(tag: string, doc: any, public namespaceURI = "http://www.w3.org/1999/xhtml") { super(1, tag.toUpperCase(), doc); }
  get tagName() { return this.nodeName; }
  get disabled() { return this.attributes.has("disabled"); }
  setAttribute(k: string, v: unknown) { this.attributes.set(k, String(v)); }
  getAttribute(k: string) { return this.attributes.get(k) ?? null; }
  hasAttribute(k: string) { return this.attributes.has(k); }
  removeAttribute(k: string) { this.attributes.delete(k); }
  getBoundingClientRect() { return { left: 0, top: 0, right: 640, bottom: 400, x: 0, y: 0, width: 640, height: 400 }; }
  focus() { if (this.ownerDocument) this.ownerDocument.activeElement = this; }
  blur() { if (this.ownerDocument?.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body; }
  /** tag, .class, [attribute], [attribute='value'], :disabled and :not(…) of those, joined and in a list */
  matches(selector: string): boolean {
    return selector.split(/,\s*(?![^(]*\))/).some((one) => {
      const parts = one.trim().match(/:not\([^)]*\)|:disabled|\[[^\]]*\]|\.[\w-]+|^[\w-]+|\*/g) ?? [];
      return parts.every((p) => {
        if (p.startsWith(":not(")) return !this.matches(p.slice(5, -1));
        if (p === ":disabled") return this.disabled;
        if (p.startsWith("[")) { const [k, v] = p.slice(1, -1).split("="); return v === undefined ? this.hasAttribute(k) : this.getAttribute(k) === v.replace(/^['"]|['"]$/g, ""); }
        if (p.startsWith(".")) return (this.getAttribute("class") ?? "").split(/\s+/).includes(p.slice(1));
        return p === "*" || this.nodeName === p.toUpperCase();
      });
    });
  }
  closest(selector: string): PageElement | null { for (let n: any = this; n instanceof PageElement; n = n.parentNode) if (n.matches(selector)) return n; return null; }
  querySelectorAll(selector: string): PageElement[] { return this.all().filter((n): n is PageElement => n instanceof PageElement && n.matches(selector)); }
  querySelector(selector: string) { return this.querySelectorAll(selector)[0] ?? null; }
}

/** A page with a body, put where the code under test looks for one. `see`: what IntersectionObserver says of each element watched. */
export function fakePage() {
  const document: any = new PageNode(9, "#document", null);
  const window: any = Object.assign(new PageNode(0, "window", null), { document, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }), HTMLIFrameElement: class {}, innerWidth: 1280, innerHeight: 800 });
  Object.assign(document, {
    defaultView: window, visibilityState: "visible", fullscreenElement: null,
    createElement: (tag: string) => new PageElement(tag, document),
    createElementNS: (ns: string, tag: string) => new PageElement(tag, document, ns),
    createTextNode: (text: string) => Object.assign(new PageNode(3, "#text", document), { nodeValue: text }),
  });
  const html = document.appendChild(new PageElement("html", document));
  const body = html.appendChild(new PageElement("body", document));
  Object.assign(document, { documentElement: html, body, activeElement: body });
  const watched = new Map<PageElement, (entries: { isIntersecting: boolean }[]) => void>();
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", document);
  vi.stubGlobal("location", { hash: "", pathname: "/", search: "", host: "localhost", protocol: "http:", origin: "http://localhost" });
  vi.stubGlobal("Node", Object.assign(PageNode, { DOCUMENT_POSITION_FOLLOWING: 4 }));
  vi.stubGlobal("HTMLElement", PageElement);
  vi.stubGlobal("Element", PageElement);
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("IntersectionObserver", class {
    constructor(private on: (entries: { isIntersecting: boolean }[]) => void) {}
    observe(el: PageElement) { watched.set(el, this.on); }
    disconnect() { for (const [el, on] of watched) if (on === this.on) watched.delete(el); }
  });
  return { window, document, body: body as PageElement, see: (yes: boolean, only?: PageElement) => watched.forEach((on, el) => (!only || el === only) && on([{ isIntersecting: yes }])) };
}
