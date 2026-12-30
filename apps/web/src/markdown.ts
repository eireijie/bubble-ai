import { Marked, Tokenizer } from "marked";
import DOMPurify from "dompurify";
import { fileAddress, isAddress, type FileOwners } from "./fileLinks.ts";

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

// Nothing somebody wrote may bring its own HTML: it shows as the text it is. Only these few, with
// nothing on them (details may start open), work, plus the stand-ins for what the renderer makes itself
// (see `hold`). <!-- comments --> show too: words hidden from a person are still words an agent reads,
// in a skill or a page from outside.
const MADE = `bbl-${Math.random().toString(36).slice(2, 8)}`;
const WORKS = new RegExp(`(</?(?:br|sub|sup|kbd|details|summary) ?/?>|<details open(?:="(?:open)?")? ?>|</?${MADE}-\\d+>)`, "i");
const typedHtml = (raw: string) => raw.split(WORKS).map((part, i) => (i % 2 ? part : escape(part))).join("");

// A second wall behind that: the cleaner lets through only the classes and the style the renderer writes.
const OUR_CLASS = /^(wikilink( missing)?|mention( agent)?|tag|remote-image|note-embed|callout(-title|-body)?|language-\S*)$/;
export function ourAttribute(name: string, value: string): boolean {
  if (name === "class") return OUR_CLASS.test(value);
  if (name === "style") return /^--agent:#[0-9a-f]{6}$/i.test(value);
  return name !== "id" && name !== "name";
}
const NEVER = ["style", "form", "button", "textarea", "select", "math", "dialog", "video", "audio"];
/** true while a message or note is being cleaned (a doc's paste uses the same cleaner, by its own rules) */
let drawing = false;

/** A web address somewhere in a link's words: with its // or, for the usual endings, without (README.md and Notes.app are files). */
const ADDRESS = /\/\/([^\s/?#"'<>()[\]]+)|(?<![@\p{L}\p{N}._-])((?:[\p{L}\p{N}-]+\.)+(?:com|net|org|gov|edu|bank|io|co|ai|dev|info|biz|us|uk|de|fr|eu|ca|au))(?![\p{L}\p{N}_-]|\.[\p{L}\p{N}])/giu;

/**
 * Where a link really goes, when its words name another site than that (else null). `alone`: the words
 * are nothing but a full address, so the real one belongs in its place. Other words get the site after
 * them (Socket.io is a name too).
 */
export function opensElsewhere(words: string, href: string): { url: string; site: string; alone: boolean } | null {
  let to: URL;
  try { to = new URL(href, pageOrigin()); } catch { return null; }
  if (!/^https?:$/.test(to.protocol) || to.origin === pageOrigin()) return null;
  const site = (host: string) => host.toLowerCase().replace(/:\d*$/, "").replace(/^www\.|\.+$/g, "");
  const real = site(to.hostname);
  // full-width letters and dots, and marks nobody sees, count as what they look like
  const said = words.normalize("NFKC").replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, "").replace(/\u3002/g, ".");
  // the same site or a part of it is fine; a name before an @ is there to look like another site
  const honest = [...said.matchAll(ADDRESS)].every(([, full, bare]) => {
    const named = site(full ?? bare!);
    return !named.includes("@") && (real === named || real.endsWith(`.${named}`) || real === toAscii(named));
  });
  if (honest) return null;
  to.username = to.password = "";
  return { url: to.href, site: to.host, alone: /^\W*(https?:|www\.)\S*$/i.test(said.trim()) };
}
/** "münchen.de" as a link opens it */
function toAscii(host: string): string {
  try { return new URL(`http://${host}`).hostname; } catch { return host; }
}

// Remote images would let any message make the viewer's browser fetch a tracking URL; show a link instead.
let hooked = false;
/** in a chat or a skill, an address like "pic.png" leads nowhere (a memory note's pictures may be beside it) */
let nowhere = false;
/** A picture address that points at nothing in a chat: no site, no leading slash. */
export const leadsNowhere = (src: string) => !/^(data:image\/|blob:|https?:|\/)/i.test(src.trim());
function hookImages() {
  if (hooked) return;
  hooked = true;
  DOMPurify.addHook("uponSanitizeAttribute", (_node, data) => {
    if (drawing && !ourAttribute(data.attrName, data.attrValue)) data.keepAttr = false;
  });
  DOMPurify.addHook("afterSanitizeAttributes", (node) => {
    // a web link opens beside Bubble AI (a new tab, or the browser from the desktop app), never in place of it
    if (node.nodeName === "A") {
      const href = node.getAttribute("href") ?? "";
      // (a remote picture's link says "Image: " before the words somebody wrote, and a picture that can't be shown leaves its words)
      const words = [node.textContent, ...Array.from(node.querySelectorAll("img"), (i) => i.getAttribute("alt"))].join(" ").trim();
      const real = drawing && href ? opensElsewhere(words.replace(/^Image: /, ""), href) : null;
      if (real?.alone) node.textContent = real.url;
      else if (real) node.append(` (${real.site})`);
      // what shows when the pointer rests on it can't name another site either
      const title = drawing && node.getAttribute("title");
      if (title && opensElsewhere(title, href)) node.removeAttribute("title");
      // ("//host/x" is another site too, and without this it would load over the app)
      if (/^(https?:\/\/|[\\/]{2})/i.test(href)) {
        node.setAttribute("target", "_blank");
        node.setAttribute("rel", "noopener noreferrer");
      }
      return;
    }
    if (node.nodeName !== "IMG") return;
    const src = node.getAttribute("src") ?? "";
    const srcset = node.getAttribute("srcset");
    if (nowhere && leadsNowhere(src) && !srcset) {
      node.replaceWith(node.ownerDocument.createTextNode((node.getAttribute("alt") ?? "").trim()));
      return;
    }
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

/** set while a chat message is drawn: its links that are paths open inside the app (see fileLinks.ts) */
let linking: FileOwners | null = null;
/** "[words](shared/My File.pdf)": Markdown wants no spaces in an address, and agents write them anyway */
const SPACED = /^!?\[((?:\\.|[^[\]\\\n]|\[[^[\]\n]{0,200}\]){0,500})\]\(((?:[^()<>\n]|\([^()<>\n]{0,200}\)){1,500})\)/;
// with spaces in it, only what is plainly a path: anything else in brackets is somebody's words, and must stay on screen
const FILE_START = /^(\/|\.\/|~\/|(bubble-file|file|sandbox):|(files\/)?(shared|person|me|people|agents|teams)\/)(?!\s)/i;
const FILE_END = /(\.(?=\d{0,7}[a-z])[a-z0-9]{1,8}((:\d+){1,2}|#L\d+(-L?\d+)?|#[^./]*)?|\/)$/i;
/** the "[words](" a link starts with */
const LINK_START = /^!?\[(?:\[(?:\\.|[^[\]\\])*\]|\\.|`[^`]*`|[^[\]\\`])*?\]\(\s*/;
/** Whether nothing ends the address that starts here, so it's no link: neither a ")" in it, nor a title or a ")" after it. */
function unended(src: string): boolean {
  const start = LINK_START.exec(src);
  if (!start) return false;
  const rest = src.slice(start[0].length);
  // (the two ways marked reads an address; other kinds of space are part of one)
  return ![/^[^ \x00-\x1f]*/, /^<(?:\\.|[^\n<>\\])+>/].some((way) => {
    const address = way.exec(rest)?.[0];
    return address !== undefined && (address.includes(")") || /^\s*["'()]/.test(rest.slice(address.length)));
  });
}
/** "[My File](out/My File.pdf)", or a file on the message itself: plainly that file, so no words are lost */
function named(words: string, to: string): boolean {
  const name = to.split("/").pop()!;
  return [name, name.replace(/\.[a-z0-9]{1,8}$/i, "")].includes(words.trim()) || !!linking?.attached?.includes(name);
}

/** Whether "[[x]]" in a chat names a note: lists, tables and tests in code are written the same way ("[[0, 1]]", "df[[x]]", "[[ -z $a ]]"). */
const namesNote = (x: string, before = "") => !/[\p{L}\p{N}_)\]]/u.test(before) && !/^[\s"'$-]|\s$|^[\d\s.,]*$/.test(x);

/** How many "*" and "_" a text has: counted once, as marked asks about every one of them. */
let counted = { text: "", marks: 0 };
function marksIn(text: string): number {
  if (counted.text !== text) counted = { text, marks: text.split(/[*_]/).length - 1 };
  return counted.marks;
}

/** `words` (HTML) as a link that opens the file or note at `path` inside the app. */
function pathLink(path: string, words: string, title?: string | null): string {
  return `<a href="${escape(fileAddress(path, linking!))}" data-file="${escape(path)}"${title ? ` title="${escape(title)}"` : ""}>${words}</a>`;
}

marked.use({
  renderer: {
    link(token) {
      if (!linking) return false;
      // "www.example.com" without its https:// is a web address all the same
      if (/^www\./i.test(token.href.trim())) token.href = `https://${token.href.trim()}`;
      if (isAddress(token.href)) {
        // written as it was judged: a leading space or a backslash would be encoded into a page of this server
        token.href = token.href.replace(/[\t\n\r]/g, "").trim().replace(/^[\\/]{2,}/, "//").replace(/^\/#/, "#");
        return false;
      }
      return pathLink(token.href, this.parser.parseInline(token.tokens), token.title);
    },
    image({ href, title, text, tokens }) {
      if (isRemoteImage(href)) return remoteImageLink(href, text);
      // marked's own leaves the picture's words unescaped, so HTML written there would get through
      const alt = tokens ? this.parser.parseInline(tokens, this.parser.textRenderer) : text;
      const safe = alt.replace(/[<>"]|&(?!(?:#\d+|#x[\da-f]+|\w+);)/gi, escape);
      // in a chat the page can't fetch a picture in Files by its path: its words link to it
      if (linking && !isAddress(href) && !/^(data|blob):/i.test(href.trim())) return pathLink(href, safe || "Image", title);
      let to: string;
      // an address with a broken character can't be encoded: just the words, as marked does
      try { to = encodeURI(href).replace(/%25/g, "%"); } catch { return safe; }
      return `<img src="${to}" alt="${safe}"${title ? ` title="${escape(title)}"` : ""}>`;
    },
    html({ text, block }) {
      const shown = typedHtml(text);
      if (!block) return shown;
      // what's in a details block flows on as it always has
      if (/^ *<\/?(details|summary)\b/i.test(shown)) return shown;
      // other HTML keeps its lines and indents
      return `<p>${shown.trimEnd().replace(/^ +/gm, (s) => "&nbsp;".repeat(s.length)).replace(/\n/g, "<br>\n")}</p>\n`;
    },
  },
  tokenizer: {
    // marked reads the rest of the text for every "*" that nothing closes: a long message of nothing but "*a " held
    // the page for many seconds, so in a text with that many, bold and italic words end within 2,000 characters
    emStrong(src, masked, prev) {
      const far = src.length - 2000;
      return far > 0 && marksIn(masked) > 400 ? Tokenizer.prototype.emStrong.call(this, src.slice(0, -far), masked.slice(0, -far), prev) : false;
    },
    link(src) {
      const m = linking && SPACED.exec(src);
      const to = m ? m[2]!.trim() : "";
      // (one with a "title" is Markdown's own to read)
      if (!m || !/\s/.test(to) || /["']$/.test(to) || isAddress(to) || !(FILE_END.test(to) && (FILE_START.test(to) || named(m[1]!, to))))
        // (as with "*", and many times over, marked reads the rest of the text for every "[a](")
        return unended(src) ? undefined : false;
      const was = this.lexer.state.inLink;
      this.lexer.state.inLink = true;
      const tokens = this.lexer.inlineTokens(m[1]!);
      this.lexer.state.inLink = was;
      return { type: "link", raw: m[0], href: to, title: null, text: m[1]!, tokens };
    },
    // after a typed <pre> or <kbd>, marked would pass the words that follow through unescaped
    inlineText() {
      this.lexer.state.inRawBlock = false;
      return false;
    },
  },
});

// lucide "bot" icon, inlined so mention chips need no extra requests
const BOT_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2M20 14h2M15 13v2M9 13v2"/></svg>';

/**
 * Markdown -> sanitized HTML, with Obsidian [[wikilinks]], @mentions and #tags.
 * `known` decides whether a wikilink target exists (rendered differently if missing).
 * `handles` maps agent handles to display names; mentions of them become chips, tinted with the
 * agent's own color when `colors` has one. It never throws: a text that can't be drawn shows as it is.
 */
export function renderMarkdown(src: string, opts: Parameters<typeof draw>[1] = {}): string {
  try {
    return draw(src, opts);
  } catch {
    return `<p>${escape(src).replace(/\n/g, "<br>")}</p>`;
  }
}

function draw(
  src: string,
  opts: {
    known?: (target: string) => boolean;
    handles?: Set<string> | Map<string, string>;
    colors?: Map<string, string>;
    stripFrontmatter?: boolean;
    /** a memory note: callouts, ticking tasks, and ![[embeds]] as blocks to fill in */
    note?: boolean;
    /** a chat message: links to files and notes open inside the app */
    files?: FileOwners;
  },
): string {
  // a typed NUL would be taken for the marker that protects code, below
  let text = src.replace(/\u0000/g, "");
  if (opts.stripFrontmatter) text = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");

  // What is made here waits behind a stand-in while marked runs, so it isn't taken for typed HTML.
  // In code (or an address) the stand-in turns back into the words that were typed.
  const made: { html: string; typed: string }[] = [];
  const hold = (html: string, typed: string) => {
    const tag = `${MADE}-${made.push({ html, typed }) - 1}`;
    return `<${tag}></${tag}>`;
  };

  // "\@name" and "\[[page]]" are how people write them as plain text: an odd run of backslashes before one
  const escaped = (s: string, at: number) => {
    let n = 0;
    while (s[at - 1 - n] === "\\") n++;
    return n % 2 === 1;
  };

  // Protect code before rewriting links and mentions.
  const stash: string[] = [];
  // in a chat, where a link goes is a path too: "Report #final.pdf" or "@kai.md" there is no tag or mention
  // (and "[[1]](https://…)", as agents write their sources, is a link and no note's name)
  text = text.replace(opts.files ? /```[\s\S]*?```|`[^`\n]*`|(?<!\])\]\((?:[^()\n]|\([^()\n]*\))*\)|(?:\[\[[^[\]\n]{1,500})?\]\]\((?=[^\s()]*[:/])(?:[^\s()]|\([^\s()]*\))+\)/g : /```[\s\S]*?```|`[^`\n]*`/g, (m) => `\u0000${stash.push(m) - 1}\u0000`);
  const withCode = (s: string) => s.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => stash[Number(i)]!);

  // (names have an end, so a message of nothing but "[[" isn't read over and over; in a chat that's the end of their
  // line or the next "[", so brackets nothing closes don't take the words after them along)
  const noteNames = opts.files ? /(!?)\[\[([^[\]|#\n]{1,500})(#[^[\]|\n]{0,500})?(?:\|([^[\]\n]{0,500}))?\]\]/g : /(!?)\[\[([^\]|#]{1,500})(#[^\]|]{0,500})?(?:\|([^\]]{0,500}))?\]\]/g;
  text = text.replace(noteNames, (m, embed: string, target: string, _h, alias: string | undefined, at: number, all: string) => {
    // ("\![[page]]" escapes only the "!": the link after it still works)
    const bang = escaped(all, at);
    if ((bang && !embed) || (opts.files && !namesNote(target, all[at - 1]))) return m;
    const t = withCode(target.trim());
    // its words may be bold or `code`, but not another link
    const words = (marked.parseInline(withCode(alias?.trim() || t), { async: false }) as string).replace(/<\/?a\b[^>]*>/g, "");
    const cls = opts.known && !opts.known(t) ? "wikilink missing" : "wikilink";
    // a note embedded in a note: a box the page fills with that note's text
    if (opts.note && embed && !bang && !/\.(png|jpe?g|gif|webp|svg|pdf)$/i.test(t) && cls === "wikilink")
      return hold(`<span class="note-embed" data-embed="${escape(t)}"><a class="wikilink" data-wikilink="${escape(t)}">${words}</a></span>`, withCode(m));
    // (in a chat the click finds the note: useFileLinks.tsx)
    const link = hold(`<a class="${cls}"${opts.files ? ' href="#/vault"' : ""} data-wikilink="${escape(t)}">${words}</a>`, withCode(m).slice(bang ? 1 : 0));
    return bang ? `!${link}` : link;
  });
  if (opts.handles) {
    const names = opts.handles;
    text = text.replace(/(^|[^\w@.`])@([a-zA-Z][\w-]{0,31})/g, (m, pre: string, h: string, at: number, all: string) => {
      const key = h.toLowerCase();
      if (!names.has(key) || escaped(all, at + pre.length)) return m;
      const label = names instanceof Map ? names.get(key)! : `@${h}`;
      const color = opts.colors?.get(key);
      const tint = color && /^#[0-9a-fA-F]{6}$/.test(color) ? ` agent" style="--agent:${color}` : "";
      return pre + hold(`<span class="mention${tint}" title="@${escape(key)}">${BOT_ICON}${escape(label)}</span>`, `@${h}`);
    });
  }
  text = text.replace(/(^|\s)#([a-zA-Z][\w/-]*)/g, (_m, pre: string, tag: string) => pre + hold(`<span class="tag">#${escape(tag)}</span>`, `#${tag}`));
  text = withCode(text);

  hookImages();
  nowhere = !opts.note;
  let html: string;
  linking = opts.files ?? null;
  try {
    html = opts.note ? noteBlocks(text) : (marked.parse(text, { async: false }) as string);
  } finally {
    linking = null;
  }
  html = html
    .replace(new RegExp(`<${MADE}-(\\d+)></${MADE}-\\1>`, "g"), (_m, i: string) => made[Number(i)]!.html)
    // (as an address, marked takes its outer < > for the ones addresses may stand in)
    .replace(new RegExp(`(?:&lt;|%3C)?${MADE}-(\\d+)(?:&gt;|%3E)(?:&lt;|%3C)/${MADE}-\\1(?:&gt;|%3E)?`, "g"), (m, i: string) =>
      m.includes("%3E") ? encodeURI(made[Number(i)]!.typed) : escape(made[Number(i)]!.typed),
    );
  // tasks tick from the page: each box knows which task in the note it is
  if (opts.note) {
    let n = 0;
    html = html.replace(/<input([^>]*?)type="checkbox"([^>]*)>/g, (_m, a: string, b: string) => `<input${a.replace(/\sdisabled(="")?/, "")}type="checkbox"${b.replace(/\sdisabled(="")?/, "")} data-task="${n++}">`);
  }
  drawing = true;
  try {
    return DOMPurify.sanitize(html, { ADD_ATTR: ["data-wikilink", "target", "data-embed", "data-task", "data-callout"], ADD_TAGS: ["svg", "path", "rect", "circle"], FORBID_TAGS: NEVER });
  } finally {
    drawing = false;
  }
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
const recent = new Map<string, { handles: unknown; colors: unknown; files: string | undefined; html: string }>();
const RECENT = 2000;
export function renderMessage(src: string, opts: { handles?: Set<string> | Map<string, string>; colors?: Map<string, string>; files?: FileOwners }): string {
  const hit = recent.get(src);
  // the same words from someone else may link to another folder
  const files = JSON.stringify(opts.files);
  if (hit && hit.handles === opts.handles && hit.colors === opts.colors && hit.files === files) return hit.html;
  const html = renderMarkdown(src, opts);
  recent.delete(src);
  recent.set(src, { handles: opts.handles, colors: opts.colors, files, html });
  // the oldest goes first (a Map keeps the order things were added)
  if (recent.size > RECENT) recent.delete(recent.keys().next().value!);
  return html;
}
