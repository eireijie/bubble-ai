import { namesSecret } from "@bubble-ai/core";

/** A private box on a page: what's in it, and what it's called (its label, placeholder and the like). */
export interface PrivateBox {
  v: string;
  names: string[];
  /** an ordinary word anywhere but in its box (a card's year) */
  common?: boolean;
}

/** A value that was in a private box: what finds it, and whether it's too ordinary to look for just anywhere. */
interface Known {
  ordinary: boolean;
  find: RegExp;
}

const HIDDEN = "(private)";
const FILLED = "(private, filled in)";
const UNCHECKED = "(not shown: this page couldn't be checked for private boxes)";
/** Values remembered at once: more than any one sitting types, and never a growing list. */
const MAX_VALUES = 500;
const TEXT_BOXES = new Set(["textbox", "searchbox", "spinbutton", "combobox"]);

/** Half a character, where a long value was cut: it can't be written in an address. */
const HALF = /\p{Cs}/gu;
const oneSpace = (s: string) => s.replace(/\s+/g, " ").trim();
/** A box's name as compared: the page's own look and the tools' outline part ways over stars, colons and spaces. */
const letters = (name: string) => name.replace(/[^\p{L}\p{N}]+/gu, "") || name;
const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A value as it's written between quotes: in JSON, in code and as it is, the longest first. A quote or a backslash in it changes. */
const written = (v: string) => [...new Set([JSON.stringify(v).slice(1, -1), v.replace(/\\/g, "\\\\").replace(/'/g, "\\'"), v])];

/**
 * Takes what's in private boxes (a password, a code, a card) out of what a browser tool answers. It knows
 * the boxes from the page itself (private-boxes.ts); names are the second net, for what was sent or shown
 * before anyone looked. Held in memory only, never written or logged.
 */
export class PrivateValues {
  /** oldest first */
  private values = new Map<string, Known>();
  /** what the last two looks found: before a call and after it */
  private looks: { names: Set<string>; nameless: boolean; values: string[] }[] = [];
  private sure = false;

  get size() {
    return this.values.size;
  }

  /** What the pages said just now; `sure`: the one the agent is on was asked, all of it. */
  learn(boxes: PrivateBox[], sure: boolean) {
    this.sure = sure;
    // several lines are shown one by one, and sent as a whole
    const typed = boxes.filter((b) => !b.common).flatMap((b) => [b.v, ...b.v.split("\n")]).map((v) => v.replace(HALF, "\ufffd").trim());
    // one or two characters are hidden in their box only
    const values = [...new Set(typed)].filter((v) => v.length >= 3);
    // someone still typing: the half of it seen last time is no word to look for
    for (const old of this.looks.at(-1)?.values ?? []) if (!values.includes(old) && values.some((v) => v.startsWith(old))) this.values.delete(old);
    for (const v of values) {
      const known = this.values.get(v);
      this.values.delete(v);
      this.values.set(v, known ?? { ordinary: ordinary(v), find: ordinary(v) ? quoted(v) : pattern(v) });
    }
    for (const v of this.values.keys()) {
      if (this.values.size <= MAX_VALUES) break;
      this.values.delete(v);
    }
    const called = boxes.map((b) => b.names.map(oneSpace).filter(Boolean));
    this.looks = [...this.looks.slice(-1), { names: new Set(called.flat().map(letters)), nameless: called.some((n) => !n.length), values }];
  }

  /** One text of an answer. */
  clean(text: string): string {
    return this.byName(this.byValue(this.boxLines(text)));
  }

  /** Every text in a tool's answer; pictures are left as they are. */
  message<T>(m: T): T {
    const walk = (v: unknown): unknown =>
      typeof v === "string" ? this.clean(v)
      : Array.isArray(v) ? v.map(walk)
      : v && typeof v === "object" ? ((v as { type?: unknown }).type === "image" ? v : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)])))
      : v;
    return walk(m) as T;
  }

  /** The lines of a page's outline that are text boxes: a private one keeps its line, not what's in it. */
  private boxLines(text: string): string {
    /** inside a private box's own lines, deeper than this */
    let inside = -1;
    let says = "";
    return text
      .split("\n")
      .map((line, i, lines) => {
        const at = /^(\s*)- /.exec(line);
        if (!at) return line;
        const indent = at[1].length;
        if (inside >= 0 && indent > inside) return heldLine(line, at[0], says);
        inside = -1;
        const box = readBox(line.slice(at[0].length));
        if (!box || !TEXT_BOXES.has(box.role)) return line;
        const own = under(lines, i);
        // a label that's only an icon gives the tools no name, or a sign for one: then what's in the box tells, however ordinary
        const named = /[\p{L}\p{N}]/u.test(box.name);
        const mine =
          [box.name, own.hint].some(namesSecret) ||
          this.looks.some((l) => (box.name ? l.names.has(letters(box.name)) : l.nameless)) ||
          [...this.values].some(([v, k]) => !(k.ordinary && named) && oneSpace(v) === oneSpace(box.value || own.value));
        if (!mine && this.sure) return line;
        inside = indent;
        says = mine ? FILLED : UNCHECKED;
        return box.value ? `${at[0]}${box.key}: ${says}` : line;
      })
      .join("\n");
  }

  /**
   * What was in a box, wherever else an answer has it. The tool's own marks are never touched ("[ref=e123]"
   * is how the agent presses that button). A short or ordinary value ("123", "admin") is hidden only as a
   * whole quoted string or right after a private name: anywhere else it's just as likely a price, a link
   * or a word, and in the page's outline the quotes are the tool's own.
   */
  private byValue(text: string): string {
    // the longest first, so one that's part of another doesn't leave the rest of it
    const all = [...this.values].sort((a, b) => b[0].length - a[0].length);
    const rare = all.filter(([, k]) => !k.ordinary);
    if (rare.length) text = text.split(MARKS).map((part, i) => (i % 2 ? part : rare.reduce((t, [, k]) => t.replace(k.find, HIDDEN), part))).join("");
    const plain = all.filter(([v, k]) => k.ordinary && written(v).some((w) => text.includes(w)));
    if (!plain.length) return text;
    const line = (l: string) => plain.reduce((t, [, k]) => t.replace(k.find, (all, q: string | undefined, _v: string, at: number) => (q ? `${q}${HIDDEN}${q}` : saidPrivate(t.slice(0, at)) ? HIDDEN : all)), l);
    return text.split("\n").map((l) => (/^\s*- /.test(l) ? l : line(l))).join("\n");
  }

  /** "pin=4821" in an address or a form, and "pin": "4821" in JSON, on its own or inside a string. */
  private byName(text: string): string {
    const named = (key: string) => {
      try {
        return namesSecret(decodeURIComponent(key));
      } catch {
        return namesSecret(key);
      }
    };
    const pair = (all: string, before: string, key: string, value: string) => (value && value !== HIDDEN && named(key) ? `${before}${key}=${HIDDEN}` : all);
    return text
      .replace(/([?&])([\w.%[\]-]{1,80})=([^&#\s"'`<>\\]*)/g, pair)
      // a form's first pair has nothing in front of it; the rest have their "&"
      .replace(/^([\w.%[\]-]{1,80})=([^&\s]*)(?=(?:&[\w.%[\]-]{1,80}=[^&\s]*)*$)/gm, (all, key: string, value: string) => pair(all, "", key, value))
      .replace(/"([^"\\]{1,80})"(\s*:\s*)(?:"[^"\\]*(?:\\.[^"\\]*)*"|-?\d[\d.]*)/g, (all, key: string, colon: string) => (named(key) ? `"${key}"${colon}"${HIDDEN}"` : all))
      // the same, as a string inside another (a request's body)
      .replace(/\\"([^"\\]{1,80})\\"(\s*:\s*)(?:\\"[^"\\]*(?:(?:\\\\\\"|\\[^"])[^"\\]*)*\\"|-?\d[\d.]*)/g, (all, key: string, colon: string) => (named(key) ? `\\"${key}\\"${colon}\\"${HIDDEN}\\"` : all));
  }
}

/** The tool's own marks on an element: how an agent names it, and where it is. */
const MARKS = /(\[(?:ref|level|box|cursor)=[^\]\s]*\])/;

/** A line inside a private box (a paragraph, a link, a chosen option): what it is stays, what it says goes. */
function heldLine(line: string, before: string, says: string): string {
  const rest = line.slice(before.length);
  // the choices of a list, and a box's hint, aren't what's in it
  if (/^\/placeholder:/.test(rest)) return line;
  if (/^'?option\b/.test(rest)) return line.replace(" [selected]", "");
  const box = readBox(rest);
  if (!box) return `${before}${says}`;
  const marks = MARKS.exec(rest)?.[1];
  const kept = `${before}${box.role}${marks ? ` ${marks}` : ""}`;
  // one that only holds other lines says nothing itself
  return box.name || box.value ? `${kept}: ${says}` : `${kept}${rest.endsWith(":") ? ":" : ""}`;
}

/** Does what comes right before a value say it's private ("pin is ", "code: ")? */
function saidPrivate(before: string): boolean {
  const near = before.slice(-80);
  const name = (/([\p{L}\p{N}_-]+(?: [\p{L}\p{N}_-]+){0,2})(?:\s*(?:[:=]|=>|->)\s*|\s+(?:is|was)\s+)$/u.exec(near) ?? /([\p{L}\p{N}_-]+)\s+$/u.exec(near))?.[1];
  return !!name && namesSecret(name);
}

/** Short, or a plain word or a few: found in prices, links and sentences that have nothing to do with the box. A long run of letters is a passphrase, not a word. */
const ordinary = (v: string) => v.length < 8 || (v.length < 16 && /^[\p{L}' -]+$/u.test(v));

/** That value as a whole quoted string (not a key), or by itself, for who asks what's before it. */
function quoted(v: string): RegExp {
  const any = written(v).map(escaped).join("|");
  return new RegExp(`(?<![\\p{L}\\p{N}])(\\\\?["'\`])(${any})\\1(?!\\s*:)|(?<![\\p{L}\\p{N}/.$€£])(?:${any})(?![\\p{L}\\p{N}/])`, "gu");
}

/** A line of the outline, as `role "name" [marks]: value`; the key may be quoted when it holds a colon. */
function readBox(line: string): { key: string; role: string; name: string; value: string } | null {
  const quoted = /^'((?:[^']|'')*)'(?::(?: (.*))?)?$/.exec(line);
  const plain = quoted ? null : /^([a-z]+(?: "(?:[^"\\]|\\.)*")?(?: \[[^\]]*\])*)(?::(?: (.*))?)?$/.exec(line);
  const m = quoted ?? plain;
  if (!m) return null;
  const body = quoted ? m[1].replace(/''/g, "'") : m[1];
  const parts = /^([a-z]+)(?: ("(?:[^"\\]|\\.)*"))?/.exec(body);
  return parts && { key: quoted ? `'${m[1]}'` : m[1], role: parts[1], name: parts[2] ? oneSpace(unquote(parts[2])) : "", value: unquote(m[2] ?? "") };
}

/** A box with a hint has that, and what's in it, on lines of its own right under it. A search of the page (browser_find) may leave the hint out. */
function under(lines: string[], at: number): { hint: string; value: string } {
  const own = lines[at].endsWith(":") ? lines.slice(at + 1, at + 3) : [];
  const read = (start: string) => unquote(own.map((l) => l.trimStart()).find((l) => l.startsWith(start))?.slice(start.length) ?? "");
  return { hint: read("- /placeholder: "), value: read("- text: ") };
}

function unquote(s: string): string {
  if (!/^".*"$/.test(s)) return s;
  try {
    return JSON.parse(s.replace(/\\x([0-9a-f]{2})/g, "\\u00$1")) as string;
  } catch {
    return s.slice(1, -1);
  }
}

/** The ways a value that's nobody's ordinary word turns up in an answer: as it is, in JSON, in code, in an address or a form, in HTML, or a card number with other spacing. */
function pattern(v: string): RegExp {
  const forms = new Set<string>();
  const uri = encodeURIComponent(v);
  for (const f of [...written(v), uri, uri.replace(/'/g, "%27"), uri.replace(/'/g, "%27").replace(/%20/g, "+"), uri.replace(/%20/g, "+"), v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;")])
    forms.add(escaped(f).replace(/\s+/g, "\\s+"));
  // digits, whatever is put between them
  const digits = /^[\d\s-]+$/.test(v) ? v.replace(/\D/g, "") : "";
  if (digits.length >= 8) forms.add([...digits].join("[ -]?"));
  const any = `(?:${[...forms].sort((a, b) => b.length - a.length).join("|")})`;
  // digits aren't part of a longer number
  return new RegExp(digits ? `(?<!\\d)${any}(?!\\d)` : any, "gu");
}
