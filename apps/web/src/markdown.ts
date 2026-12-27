import { Marked } from "marked";
import DOMPurify from "dompurify";
import { formatVaultRef, parseVaultRef } from "@bubble-ai/core";

const marked = new Marked({ gfm: true, breaks: true });

const pageOrigin = () => (typeof location !== "undefined" && location.origin && location.origin !== "null" ? location.origin : "http://localhost");

/** True for an image address that would make the browser contact another host. */
export function isRemoteImage(src: string): boolean {
  const s = src.trim();
  if (/^(data|blob):/i.test(s)) return false;
  try {
    const u = new URL(s, pageOrigin());
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    return u.origin !== pageOrigin();
  } catch {
    return true;
  }
}

// Remote images would let any message make the viewer's browser fetch a tracking URL; show a link instead.
let hooked = false;
function hookImages() {
  if (hooked) return;
  hooked = true;
  DOMPurify.addHook("afterSanitizeAttributes", (node) => {
    // a web link opens beside Bubble AI (a new tab, or the browser from the desktop app), never in place of it
    if (node.nodeName === "A") {
      if (/^https?:\/\//i.test(node.getAttribute("href") ?? "")) {
        node.setAttribute("target", "_blank");
        node.setAttribute("rel", "noopener noreferrer");
      }
      return;
    }
    if (node.nodeName !== "IMG") return;
    const src = node.getAttribute("src") ?? "";
    const srcset = node.getAttribute("srcset");
    if (!isRemoteImage(src) && !(srcset && /\bhttps?:|\/\//i.test(srcset))) return;
    let host = "";
    try { host = new URL(src, pageOrigin()).host; } catch { /* keep empty */ }
    const alt = (node.getAttribute("alt") ?? "").trim();
    const a = node.ownerDocument.createElement("a");
    a.setAttribute("href", src);
    a.setAttribute("target", "_blank");
    a.setAttribute("rel", "noopener noreferrer");
    a.setAttribute("class", "remote-image");
    a.textContent = `Image: ${alt || host || "link"}`;
    node.replaceWith(a);
  });
}

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function remoteImageLink(src: string, alt: string): string {
  let host = "";
  try { host = new URL(src, pageOrigin()).host; } catch { /* keep empty */ }
  return `<a class="remote-image" href="${escape(src)}" target="_blank" rel="noopener noreferrer">Image: ${escape(alt.trim() || host || "link")}</a>`;
}

marked.use({
  renderer: {
    image({ href, text }) {
      return isRemoteImage(href) ? remoteImageLink(href, text) : false;
    },
  },
});

// lucide "bot" icon, inlined so mention chips need no extra requests
const BOT_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2M20 14h2M15 13v2M9 13v2"/></svg>';

const KIND_LABEL = { note: "Note", file: "File", password: "Password" } as const;

/**
 * Vault links ([label](vault://…), [[vault://…|label]], <vault://…> and bare ones) as chips the page
 * can follow. The ref is rewritten to its canonical form; anything that isn't a valid ref stays plain
 * text, so no `vault:` address ever becomes a real href. Each chip is handed to `keep` (the code
 * stash) so later rewrites (wikilinks, #tags) never reach inside it.
 */
function vaultLinks(text: string, keep: (html: string) => string): string {
  const chip = (m: string, raw: string, label?: string) => {
    const ref = parseVaultRef(raw);
    // not a valid ref: plain text, also kept from later rewrites (a wikilink or a bare-ref chip inside it)
    if (!ref) return keep(escape(m));
    const shown = label?.trim() || (ref.kind === "note" ? ref.id.split("/").pop()!.replace(/\.md$/i, "") : `${KIND_LABEL[ref.kind]} ${ref.id}`);
    return keep(`<a class="vaultlink" data-vaultref="${escape(formatVaultRef(ref.kind, ref.id))}">${escape(shown)}</a>`);
  };
  return text
    .replace(/!?\[\[\s*(vault:\/\/[^\]|\n]*?)\s*(?:\|([^\]\n]*))?\]\]/g, (m, raw: string, alias?: string) => chip(m, raw, alias))
    .replace(/\[([^\]\n]*)\]\((vault:\/\/[^\s)]*)\)|<(vault:\/\/[^\s<>]*)>|vault:\/\/(?:note|file|password)\/[^\s)\]>"'`<]*/g, (m, label?: string, inLink?: string, auto?: string) =>
      chip(m, inLink ?? auto ?? m, label),
    );
}

/**
 * Markdown -> sanitized HTML, with Obsidian [[wikilinks]], @mentions and #tags.
 * `known` decides whether a wikilink target exists (rendered differently if missing).
 * `handles` maps agent handles to display names; mentions of them become chips, tinted with the
 * agent's own color when `colors` has one.
 */
export function renderMarkdown(
  src: string,
  opts: {
    known?: (target: string) => boolean;
    handles?: Set<string> | Map<string, string>;
    colors?: Map<string, string>;
    stripFrontmatter?: boolean;
    /** a memory note: callouts, ticking tasks, and ![[embeds]] as blocks to fill in */
    note?: boolean;
  } = {},
): string {
  let text = src;
  if (opts.stripFrontmatter) text = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");

  // Protect code before rewriting links and mentions.
  const stash: string[] = [];
  text = text.replace(/```[\s\S]*?```|`[^`\n]*`/g, (m) => `\u0000${stash.push(m) - 1}\u0000`);
  // vault:// links first, so a [[vault://…]] is a vault link rather than a note name
  text = vaultLinks(text, (html) => `\u0000${stash.push(html) - 1}\u0000`);

  text = text.replace(/(!?)\[\[([^\]|#]+)(#[^\]|]*)?(?:\|([^\]]*))?\]\]/g, (_m, embed: string, target: string, _h, alias?: string) => {
    const t = target.trim();
    const cls = opts.known && !opts.known(t) ? "wikilink missing" : "wikilink";
    // a note embedded in a note: a box the page fills with that note's text
    if (opts.note && embed && !/\.(png|jpe?g|gif|webp|svg|pdf)$/i.test(t) && cls === "wikilink")
      return `<span class="note-embed" data-embed="${escape(t)}"><a class="wikilink" data-wikilink="${escape(t)}">${escape(alias?.trim() || t)}</a></span>`;
    return `<a class="${cls}" data-wikilink="${escape(t)}">${escape(alias?.trim() || t)}</a>`;
  });
  if (opts.handles) {
    const names = opts.handles;
    text = text.replace(/(^|[^\w@.`])@([a-zA-Z][\w-]{0,31})/g, (m, pre: string, h: string) => {
      const key = h.toLowerCase();
      if (!names.has(key)) return m;
      const label = names instanceof Map ? names.get(key)! : `@${h}`;
      const color = opts.colors?.get(key);
      const tint = color && /^#[0-9a-fA-F]{6}$/.test(color) ? ` agent" style="--agent:${color}` : "";
      return `${pre}<span class="mention${tint}" title="@${escape(key)}">${BOT_ICON}${escape(label)}</span>`;
    });
  }
  text = text.replace(/(^|\s)#([a-zA-Z][\w/-]*)/g, (_m, pre: string, tag: string) => `${pre}<span class="tag">#${escape(tag)}</span>`);
  text = text.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => stash[Number(i)]);

  hookImages();
  let html = opts.note ? noteBlocks(text) : (marked.parse(text, { async: false }) as string);
  // tasks tick from the page: each box knows which task in the note it is
  if (opts.note) {
    let n = 0;
    html = html.replace(/<input([^>]*?)type="checkbox"([^>]*)>/g, (_m, a: string, b: string) => `<input${a.replace(/\sdisabled(="")?/, "")}type="checkbox"${b.replace(/\sdisabled(="")?/, "")} data-task="${n++}">`);
  }
  return DOMPurify.sanitize(html, { ADD_ATTR: ["data-wikilink", "data-vaultref", "target", "data-embed", "data-task", "data-callout"], ADD_TAGS: ["svg", "path", "rect", "circle"] });
}

const CALLOUT_ICONS: Record<string, string> = {
  note: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/>',
  tip: '<path d="M9 18h6M10 22h4M12 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 12 2z"/>',
  warning: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4M12 17h.01"/>',
  danger: '<path d="M13 2 3 14h9l-1 8 10-12h-9z"/>',
  success: '<path d="M20 6 9 17l-5-5"/>',
  question: '<circle cx="12" cy="12" r="9"/><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01"/>',
  quote: '<path d="M3 21c3 0 7-1 7-8V5H3v8h4M14 21c3 0 7-1 7-8V5h-7v8h4"/>',
  handoff: '<path d="M22 2 11 13"/><path d="M22 2 15 22l-4-9-9-4z"/>',
  todo: '<circle cx="12" cy="12" r="9"/><path d="m9 12 2 2 4-4"/>',
};
const CALLOUT_ALIASES: Record<string, string> = { abstract: "info", summary: "info", tldr: "info", hint: "tip", important: "tip", caution: "warning", attention: "warning", error: "danger", bug: "danger", failure: "danger", check: "success", done: "success", help: "question", faq: "question", cite: "quote", example: "info" };

/** Obsidian callouts (`> [!note] Title`) as boxes; everything else as ordinary Markdown. */
function noteBlocks(text: string): string {
  const lines = text.split("\n");
  const parts: string[] = [];
  let plain: string[] = [];
  const flush = () => {
    if (plain.length) parts.push(marked.parse(plain.join("\n"), { async: false }) as string);
    plain = [];
  };
  let fence = false;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(```|~~~)/.test(lines[i]!)) fence = !fence;
    const head = fence ? null : lines[i]!.match(/^>\s*\[!([\w-]+)\]([+-]?)\s*(.*)$/);
    if (!head) {
      plain.push(lines[i]!);
      continue;
    }
    flush();
    const body: string[] = [];
    while (i + 1 < lines.length && /^>/.test(lines[i + 1]!)) body.push(lines[++i]!.replace(/^>\s?/, ""));
    const raw = head[1]!.toLowerCase();
    const kind = CALLOUT_ICONS[raw] ? raw : (CALLOUT_ALIASES[raw] ?? "note");
    const title = head[3]!.trim() || raw[0]!.toUpperCase() + raw.slice(1);
    const icon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${CALLOUT_ICONS[kind]}</svg>`;
    const inner = body.join("\n").trim() ? (marked.parse(body.join("\n"), { async: false }) as string) : "";
    parts.push(`<div class="callout" data-callout="${kind}"><div class="callout-title">${icon}<span>${marked.parseInline(title, { async: false }) as string}</span></div>${inner ? `<div class="callout-body">${inner}</div>` : ""}</div>\n`);
  }
  flush();
  return parts.join("");
}

/**
 * The same for a message in a chat. A chat's messages turn into the same HTML every time the chat
 * is opened, so the most recent ones are remembered instead of parsed and sanitized again.
 * (Not for text that's still being written: every word would be a new entry.)
 */
const recent = new Map<string, { handles: unknown; colors: unknown; html: string }>();
const RECENT = 2000;
export function renderMessage(src: string, opts: { handles?: Set<string> | Map<string, string>; colors?: Map<string, string> }): string {
  const hit = recent.get(src);
  if (hit && hit.handles === opts.handles && hit.colors === opts.colors) return hit.html;
  const html = renderMarkdown(src, opts);
  recent.delete(src);
  recent.set(src, { handles: opts.handles, colors: opts.colors, html });
  // the oldest goes first (a Map keeps the order things were added)
  if (recent.size > RECENT) recent.delete(recent.keys().next().value!);
  return html;
}
