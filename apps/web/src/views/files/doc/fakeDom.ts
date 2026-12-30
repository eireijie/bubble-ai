/** Test helper: enough of an HTML parser to read back what dom.ts writes (and simple pasted HTML). */
import type { DomNode } from "./dom.ts";

const VOID = new Set(["BR", "HR", "IMG", "INPUT", "META", "LINK"]);
const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: "\u00a0" };
const unescape = (s: string) => s.replace(/&(#39|\w+);/g, (m, n: string) => ENT[n] ?? m);

interface El extends DomNode {
  childNodes: El[];
  attrs: Record<string, string>;
}

function node(nodeType: number, nodeName: string, nodeValue: string | null, attrs: Record<string, string> = {}): El {
  return {
    nodeType,
    nodeName,
    nodeValue,
    childNodes: [],
    attrs,
    get textContent() {
      return this.nodeType === 3 ? this.nodeValue : this.childNodes.map((c) => c.textContent).join("");
    },
    getAttribute(name: string) {
      return this.attrs[name] ?? null;
    },
  };
}

export function fakeDom(html: string): DomNode {
  const root = node(1, "DIV", null);
  const stack = [root];
  const tokens = html.match(/<!--[\s\S]*?-->|<\/?[a-zA-Z][^\s/>]*(?:\s+[^\s=/>]+(?:="[^"]*")?)*\s*\/?>|[^<]+|</g) ?? [];
  for (const t of tokens) {
    const top = stack[stack.length - 1];
    if (t.startsWith("<!--")) continue;
    const close = /^<\/([^\s>]+)/.exec(t);
    if (close) {
      const name = close[1].toUpperCase();
      const at = stack.map((e) => e.nodeName).lastIndexOf(name);
      if (at > 0) stack.length = at;
      continue;
    }
    const open = /^<([a-zA-Z][^\s/>]*)/.exec(t);
    if (!open) {
      top.childNodes.push(node(3, "#text", unescape(t)));
      continue;
    }
    const attrs: Record<string, string> = {};
    for (const m of t.slice(open[0].length, -1).matchAll(/([^\s=/>]+)(?:="([^"]*)")?/g)) attrs[m[1]] = unescape(m[2] ?? "");
    const el = node(1, open[1].toUpperCase(), null, attrs);
    top.childNodes.push(el);
    // as the browser does: the first newline inside <pre> isn't part of it
    if (el.nodeName === "PRE") el.attrs["data-skip-newline"] = "1";
    if (!VOID.has(el.nodeName) && !t.endsWith("/>")) stack.push(el);
  }
  const trim = (e: El) => {
    if (e.attrs["data-skip-newline"] && e.childNodes[0]?.nodeValue?.startsWith("\n")) e.childNodes[0].nodeValue = e.childNodes[0].nodeValue!.slice(1);
    e.childNodes.forEach(trim);
  };
  trim(root);
  return root;
}
