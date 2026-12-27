import { formatVaultRef, parseVaultRef } from "@bubble-ai/core";

/** Pure helpers for the Obsidian-style Memory page: search terms, outlines, tasks, [[ suggestions and tabs. */

export interface Query {
  words: string[];
  phrases: string[];
  tags: string[];
  paths: string[];
  files: string[];
}

/** `tag:#launch path:shared/projects file:plan "exact words" more words`, as the hub's search reads it. */
export function parseQuery(q: string): Query {
  const out: Query = { words: [], phrases: [], tags: [], paths: [], files: [] };
  const re = /(tag|path|file):("[^"]*"|\S+)|"([^"]*)"|(\S+)/gi;
  for (const m of q.matchAll(re)) {
    if (m[1]) {
      const v = m[2]!.replace(/^"|"$/g, "").trim();
      if (!v) continue;
      const key = m[1].toLowerCase();
      if (key === "tag") out.tags.push(v.replace(/^#/, "").toLowerCase());
      else if (key === "path") out.paths.push(v.toLowerCase());
      else out.files.push(v.toLowerCase());
    } else if (m[3] !== undefined) {
      if (m[3].trim()) out.phrases.push(m[3].trim().toLowerCase());
    } else if (m[4] && !/^or$/i.test(m[4])) out.words.push(m[4].toLowerCase());
  }
  return out;
}

export const hasOperators = (q: Query) => q.tags.length + q.paths.length + q.files.length > 0;
const loose = (s: string) => s.toLowerCase().replace(/[-_\s]+/g, " ").trim();

/**
 * Whether a note (by its path, title and tags) passes a query. Words and phrases match the title or
 * path here; the hub's search matches the text too. A tag also matches the tags nested under it.
 */
export function matchesNote(n: { path: string; title: string; tags: string[] }, q: Query): boolean {
  const tags = n.tags.map((t) => t.toLowerCase());
  const file = loose(n.path.split("/").pop()!.replace(/\.md$/i, ""));
  const hay = loose(`${n.title} ${n.path}`);
  return (
    q.tags.every((t) => tags.some((x) => x === t || x.startsWith(t + "/"))) &&
    q.paths.every((p) => n.path.toLowerCase().includes(p)) &&
    q.files.every((f) => file.includes(loose(f))) &&
    [...q.words, ...q.phrases].every((w) => hay.includes(loose(w)))
  );
}

export interface Heading {
  level: number;
  text: string;
  /** which heading of the note this is, counting from 0 (to find it in the rendered page) */
  index: number;
}

/** The note's headings, outside code and front matter. */
export function outline(content: string): Heading[] {
  const out: Heading[] = [];
  let fence = false;
  for (const line of stripFrontmatter(content).split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    if (fence) continue;
    const m = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (m) out.push({ level: m[1]!.length, text: m[2]!.replace(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]/g, (_x, t: string, a?: string) => a ?? t), index: out.length });
  }
  return out;
}

export function stripFrontmatter(content: string): string {
  return content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
}

const TASK = /^(\s*(?:>\s*)*[-*+]\s+\[)( |x|X)(\])/;

/** Tick or untick the `index`-th task (`- [ ]`) in the note, counting outside code. */
export function toggleTask(content: string, index: number): string {
  const lines = content.split("\n");
  let fence = false;
  let n = 0;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(?:>\s*)*(```|~~~)/.test(lines[i]!)) fence = !fence;
    if (fence) continue;
    const m = lines[i]!.match(TASK);
    if (!m) continue;
    if (n++ === index) {
      lines[i] = lines[i]!.replace(TASK, (_x, a: string, mark: string, b: string) => `${a}${mark === " " ? "x" : " "}${b}`);
      return lines.join("\n");
    }
  }
  return content;
}

/** How many words a note has, front matter left out. */
export function wordCount(content: string): number {
  return stripFrontmatter(content).split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

/** While typing `[[nam`, the link being written: where it starts and what's typed so far. */
export function openLink(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const at = before.lastIndexOf("[[");
  if (at < 0) return null;
  const typed = before.slice(at + 2);
  if (/[\]\n]/.test(typed) || typed.length > 80) return null;
  return { start: at, query: typed.replace(/[|#].*$/, "") };
}

/** Notes for a `[[` suggestion: names starting with what's typed first, then names containing it. */
export function suggestNotes<N extends { path: string; title: string; updatedAt: number }>(notes: N[], query: string, limit = 6): N[] {
  const q = loose(query);
  const scored = notes
    .map((n) => {
      const name = loose(n.path.split("/").pop()!.replace(/\.md$/i, ""));
      const title = loose(n.title);
      const score = !q ? 1 : title.startsWith(q) || name.startsWith(q) ? 3 : title.includes(q) || name.includes(q) ? 2 : loose(n.path).includes(q) ? 1 : 0;
      return { n, score };
    })
    .filter((x) => x.score > 0);
  return scored.sort((a, b) => b.score - a.score || b.n.updatedAt - a.n.updatedAt).slice(0, limit).map((x) => x.n);
}

/** The text to put in `[[…]]` for a note: its file name, or its path when another note has that name. */
export function linkText(path: string, all: { path: string }[], title?: string): string {
  const name = path.split("/").pop()!.replace(/\.md$/i, "");
  const same = all.filter((n) => n.path.split("/").pop()!.replace(/\.md$/i, "").toLowerCase() === name.toLowerCase()).length;
  const target = same > 1 ? path.replace(/\.md$/i, "") : name;
  // Obsidian finds notes by file name; the title, when it reads differently, is what the link shows
  const shown = title?.replace(/[[\]|]/g, "").trim();
  return shown && shown.toLowerCase() !== name.toLowerCase() ? `${target}|${shown}` : target;
}

// ---- tabs ------------------------------------------------------------------------------------

/** What a tab shows: a note's path, or the graph. */
export const GRAPH_TAB = "@graph";export const FILES_TAB = "@files";
export const PASSWORDS_TAB = "@passwords";
const FILE_PREFIX = "@file/";
const PASSWORD_PREFIX = "@password/";
export interface Tabs {
  list: string[];
  active: number;
}

/**
 * Opening something: a tab that already shows it comes forward; otherwise it replaces what the
 * current tab shows (as Obsidian does), or gets a tab of its own with `fresh`.
 */
export function openInTabs(t: Tabs, item: string, fresh = false): Tabs {
  const at = t.list.indexOf(item);
  if (at >= 0) return { ...t, active: at };
  if (fresh || !t.list.length) return { list: [...t.list, item], active: t.list.length };
  const list = [...t.list];
  list[t.active] = item;
  return { list, active: t.active };
}

export function closeTab(t: Tabs, index: number): Tabs {
  const list = t.list.filter((_, i) => i !== index);
  const active = index < t.active ? t.active - 1 : index === t.active ? Math.min(index, list.length - 1) : t.active;
  return { list, active: Math.max(0, active) };
}

/** A note moved or was deleted: tabs follow it, or close. */
export function retab(t: Tabs, from: string, to: string | null): Tabs {
  const i = t.list.indexOf(from);
  if (i < 0) return t;
  if (to === null) return closeTab(t, i);
  if (t.list.includes(to)) return closeTab({ ...t, active: t.list.indexOf(to) }, i);
  const list = [...t.list];
  list[i] = to;
  return { ...t, list };
}

/** The tab that shows a vault item (`vault://…`): a note's path, `@file/<id>` or `@password/<id>`; null for anything else. */
export function tabForRef(ref: string): string | null {
  const r = parseVaultRef(ref);
  if (!r) return null;
  return r.kind === "note" ? r.id : r.kind === "file" ? FILE_PREFIX + r.id : PASSWORD_PREFIX + r.id;
}

/** The inverse of tabForRef: the item's canonical ref; null for the graph, the Files and Passwords lists and anything unknown. */
export function refForTab(tab: string): string | null {
  if (tab.startsWith(FILE_PREFIX)) return parseVaultRef(formatVaultRef("file", tab.slice(FILE_PREFIX.length))) ? formatVaultRef("file", tab.slice(FILE_PREFIX.length)) : null;
  if (tab.startsWith(PASSWORD_PREFIX)) return parseVaultRef(formatVaultRef("password", tab.slice(PASSWORD_PREFIX.length))) ? formatVaultRef("password", tab.slice(PASSWORD_PREFIX.length)) : null;
  if (tab.startsWith("@")) return null;
  const r = parseVaultRef(formatVaultRef("note", tab));
  return r ? formatVaultRef("note", r.id) : null;
}

/** Tabs that show something other than a note: the Files and Passwords lists and single files and passwords. */
export function isItemTab(tab: string): boolean {
  return tab === FILES_TAB || tab === PASSWORDS_TAB || tab.startsWith(FILE_PREFIX) || tab.startsWith(PASSWORD_PREFIX);
}

// ---- handoffs ---------------------------------------------------------------------------------

/** "@scout" → "scout", "#web" → "web team" … the people a handoff names, in words. */
export function handoffParty(v: string | string[] | undefined): string {
  const one = (s: string) => (s === "all agents" ? "All agents" : s.startsWith("#") ? `${s.slice(1)} team` : s.replace(/^@/, ""));
  if (!v) return "";
  return (Array.isArray(v) ? v : [v]).map(one).join(", ");
}

/** A line of a note as plain words for a search result: links as their text, no heading marks, ticks or callout tags. */
export function plainSnippet(s: string): string {
  return s
    .replace(/!?\[\[([^\]|]+)\|([^\]]*)\]\]/g, "$2")
    .replace(/!?\[\[([^\]]+)\]\]/g, (_m, t: string) => t.replace(/#.*$/, ""))
    .replace(/>\s*\[![\w-]+\][+-]?\s*/g, "")
    .replace(/(^|\s)#{1,6}\s+/g, "$1")
    .replace(/(^|\s)[-*]\s+\[[ xX]\]\s+/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}
