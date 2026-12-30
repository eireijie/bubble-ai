/**
 * The things pointed at in a message box, as plain data: how many, their numbers (always 1..n in
 * order), the numbers in the words that mean one of them (and so move with it), and what of them is
 * sent. They live in memory only, never in storage. Pure, so it can all be checked without a browser.
 */
import { pickName, type ScreenPick } from "@bubble-ai/core";

/** One message points at nine things at most: each is numbered with one digit. */
export const MAX_DRAFT_PICKS = 9;
export const TOO_MANY = `Up to ${MAX_DRAFT_PICKS} at a time.`;

/** A pick in a message box: the pick itself, its pictures' bytes until it's sent, and an address to show the picture by. */
export type DraftPick = ScreenPick & { image?: Uint8Array; around?: Uint8Array; url?: string };

/** The parts of a composer draft that picks change. */
export interface PickedDraft {
  text: string;
  picks?: DraftPick[];
  error: string | null;
  /** its message is on its way */
  sending?: boolean;
}
/** Change a draft: what comes back replaces those parts of it. */
export type EditPicks = (change: (draft: PickedDraft) => Partial<PickedDraft>) => void;

/** The pick as it's sent (and as a small chat hands it on): without what only this window holds. */
export function screenPick({ image: _image, around: _around, url: _url, ...pick }: DraftPick): ScreenPick {
  return pick;
}

/**
 * More typed words, after what's there: a space between them unless one's already, or they're
 * punctuation. Words that `follow` were typed on from the last ones, maybe inside a word: none then.
 */
export const joinText = (a: string, b: string, follows = false): string => (follows || !a || !b || /\s$/.test(a) || /^[\s.,!?;:)]/.test(b) ? a + b : `${a} ${b}`);

export interface Numeral {
  at: number;
  length: number;
  n: number;
}

/** Letters that make a number part of a word ("v1", "1st"). Not Chinese or Japanese, which don't space words. */
const LETTER = /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Armenian}\p{Script=Georgian}]/u;
/** A price, a tag, a path, a negative number: what stands right before it. */
const BEFORE = /[\p{Sc}#@_%+=/\\~−-]/u;

function standsAlone(text: string, from: number, to: number): boolean {
  const [b3, b2, b1] = [text[from - 3] ?? "", text[from - 2] ?? "", text[from - 1] ?? ""];
  const [a1, a2] = [text[to] ?? "", text[to + 1] ?? ""];
  if (LETTER.test(b1) || LETTER.test(a1) || /\d/.test(a1)) return false;
  if (BEFORE.test(b1) || /[\p{Sc}%‰°_]/u.test(a1)) return false;
  // "1.5", "1,000", "10:1", "1-2" and "1/2" are one thing, not two
  if (/[.,:]/.test(b1) && /\d/.test(b2)) return false;
  if (/[.,:]/.test(a1) && /\d/.test(a2)) return false;
  if (/[-−/+×*=]/.test(a1) && /[\d\p{Script=Latin}]/u.test(a2)) return false;
  // ".5", "p.1", "x[1]", "f(1)"
  if (b1 === "." && (!b2 || /[\s(]/.test(b2) || (LETTER.test(b2) && !LETTER.test(b3)))) return false;
  if (/[([]/.test(b1) && (LETTER.test(b2) || /[)\]]/.test(b2))) return false;
  // the number of a list item: "1. Call them" or "2) Send it" at the start of a line
  if (/[.)]/.test(a1) && (!a2 || /\s/.test(a2)) && !text.slice(text.lastIndexOf("\n", from - 1) + 1, from).trim()) return false;
  return true;
}

/** The numbers in the words that mean a pick: a one or two digit number standing on its own. */
export function numeralsIn(text: string, numbers: ReadonlySet<number>): Numeral[] {
  const found: Numeral[] = [];
  if (!numbers.size) return found;
  for (const m of text.matchAll(/\d+/g)) {
    const [digits, at] = [m[0], m.index!];
    const n = Number(digits);
    if (digits.length > 2 || digits !== String(n) || !numbers.has(n) || !standsAlone(text, at, at + digits.length)) continue;
    found.push({ at, length: digits.length, n });
  }
  return found;
}

/** Rewrite the numbers that mean picks, all at once (swapping two is safe). Nothing else changes. */
export function rewriteNumerals(text: string, numbers: ReadonlySet<number>, to: (n: number) => string): string {
  let out = "";
  let from = 0;
  for (const m of numeralsIn(text, numbers)) {
    out += text.slice(from, m.at) + to(m.n);
    from = m.at + m.length;
  }
  return out + text.slice(from);
}

const numbered = (picks: DraftPick[]): DraftPick[] => picks.map((p, i) => (p.n === i + 1 ? p : { ...p, n: i + 1 }));
const numbersOf = (picks: readonly DraftPick[]) => new Set(picks.map((p) => p.n));

/** Drag or keys: a pick moves to another place, and the words follow the numbers. */
export function movePick(draft: Pick<PickedDraft, "text" | "picks">, id: string, to: number): { text: string; picks: DraftPick[] } {
  const picks = draft.picks ?? [];
  const from = picks.findIndex((p) => p.id === id);
  const at = Math.max(0, Math.min(picks.length - 1, to));
  if (from < 0 || from === at) return { text: draft.text, picks };
  const order = [...picks];
  order.splice(at, 0, ...order.splice(from, 1));
  const next = new Map(order.map((p, i) => [p.n, i + 1]));
  return { text: rewriteNumerals(draft.text, numbersOf(picks), (n) => String(next.get(n) ?? n)), picks: numbered(order) };
}

const plainName = (p: DraftPick) => p.name.replace(/\s+/g, " ").trim() || pickName(p);

/** The words as they read without what was pointed at: its names where they said its numbers. */
export const namedWords = (draft: Pick<PickedDraft, "text" | "picks">): string => {
  const picks = draft.picks ?? [];
  return rewriteNumerals(draft.text, numbersOf(picks), (n) => plainName(picks.find((p) => p.n === n)!));
};

/** One is taken out: the others move up, and where the words said its number they now say its name. */
export function removePick(draft: Pick<PickedDraft, "text" | "picks">, id: string): { text: string; picks: DraftPick[] } {
  const picks = draft.picks ?? [];
  const gone = picks.find((p) => p.id === id);
  if (!gone) return { text: draft.text, picks };
  const rest = picks.filter((p) => p !== gone);
  const next = new Map(rest.map((p, i) => [p.n, i + 1]));
  const name = plainName(gone);
  return { text: rewriteNumerals(draft.text, numbersOf(picks), (n) => (n === gone.n ? name : String(next.get(n) ?? n))), picks: numbered(rest) };
}

/** A new name; an empty one keeps the old. */
export function renamePick(picks: readonly DraftPick[], id: string, name: string): DraftPick[] {
  const clean = name.replace(/\s+/g, " ").trim().slice(0, 120);
  return picks.map((p) => (p.id === id && clean ? { ...p, name: clean } : p));
}

/** Newly pointed at, after the ones already there, numbered in order. Past nine they're dropped. */
export function addPicks(picks: readonly DraftPick[], incoming: readonly DraftPick[]): { picks: DraftPick[]; added: DraftPick[]; dropped: DraftPick[] } {
  // one that arrived without a name is called by what it is
  const fresh = incoming.filter((p, i) => !picks.some((x) => x.id === p.id) && incoming.findIndex((x) => x.id === p.id) === i).map((p) => (p.name.trim() ? p : { ...p, name: pickName(p) }));
  const room = Math.max(0, MAX_DRAFT_PICKS - picks.length);
  return { picks: numbered([...picks, ...fresh.slice(0, room)]), added: fresh.slice(0, room), dropped: fresh.slice(room) };
}

/**
 * One box's words and picks after another's (what was just pointed at and typed, or a lone box moved to
 * another agent): the newcomers take the next numbers, and where their words said the old number they
 * now say the new one (or the name, past nine).
 */
export function joinDrafts(into: Pick<PickedDraft, "text" | "picks">, from: Pick<PickedDraft, "text" | "picks"> & { follows?: boolean }): { text: string; picks: DraftPick[]; dropped: DraftPick[] } {
  const coming = from.picks ?? [];
  const { picks, dropped } = addPicks(into.picks ?? [], coming);
  const now = new Map(coming.map((p) => [p.n, picks.find((x) => x.id === p.id)?.n]));
  const words = rewriteNumerals(from.text, new Set(now.keys()), (n) => String(now.get(n) ?? coming.find((p) => p.n === n)!.name));
  return { text: joinText(into.text, words, from.follows), picks, dropped };
}

/** A tag, quoted attributes and all: a ">" inside one doesn't end it. */
const TAG = /(<(?:[^<>"']|"[^"]*"|'[^']*')*>)/;

/** A sent message's words with the numbers that mean its picks drawn as numerals (not in code or links). The words stay the same. */
export function numberedHtml(html: string, numbers: ReadonlySet<number>): string {
  let inside = 0;
  return html
    .split(TAG)
    .map((part, i) => {
      // every other part is a tag
      if (i % 2) {
        const tag = /^<(\/?)(a|code|pre)\b/i.exec(part);
        if (tag) inside += tag[1] ? -1 : 1;
        return part;
      }
      if (inside > 0 || !part) return part;
      let out = "";
      let from = 0;
      for (const m of numeralsIn(part, numbers)) {
        out += `${part.slice(from, m.at)}<span class="msg-num">${part.slice(m.at, m.at + m.length)}</span>`;
        from = m.at + m.length;
      }
      return out + part.slice(from);
    })
    .join("");
}

/** A picture's file name: the pick's name, without what a file name can't hold. */
export function pictureName(name: string, suffix = ""): string {
  const clean = name
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, " ")
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "")
    .trim();
  return `${Array.from(clean).slice(0, 60).join("").trim() || "Picture"}${suffix}.jpg`;
}

/** The pictures in a paste; none when it also holds words (a spreadsheet cell is both, and the words win). */
export function pastedImages(data: Pick<DataTransfer, "files" | "getData"> | null | undefined): File[] {
  if (!data) return [];
  const images = Array.from(data.files ?? []).filter((f) => f.type.startsWith("image/"));
  return images.length && !data.getData("text/plain") ? images : [];
}
