import { atLeast, covers, pathKey, subjectKey, type AccessRule, type MemoryLevel, type Subject } from "@bubble-ai/core";

/** How the Memory page lays out its notes. */
export type MemoryView = "list" | "folders" | "graph";

const VIEW_KEY = "wisp.memory.view";

/** The view picked last time, or the list. */
export function savedView(): MemoryView {
  try {
    const v = localStorage.getItem(VIEW_KEY);
    return v === "folders" || v === "graph" ? v : "list";
  } catch {
    return "list";
  }
}
export function saveView(view: MemoryView) {
  try {
    localStorage.setItem(VIEW_KEY, view);
  } catch {
    // private windows: the choice lasts for this visit only
  }
}

/** The note's text without its front matter and without a first heading that just repeats the title. */
export function bodyOnly(content: string, title: string): string {
  let t = content;
  if (t.startsWith("---")) {
    const end = t.indexOf("\n---", 3);
    if (end >= 0) t = t.slice(end + 4).replace(/^\r?\n/, "");
  }
  const m = t.match(/^\s*#\s+(.+?)\s*\r?\n/);
  if (m && m[1]!.trim().toLowerCase() === title.trim().toLowerCase()) t = t.slice(m[0].length);
  return t;
}

/** "Today", "Yesterday", then the weekday and date: the day a change was made, as the feed groups it. */
export function dayWord(iso: string, now: number = Date.now()): string {
  const d = new Date(iso);
  const n = new Date(now);
  const diff = Math.round((new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime() - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / 86_400_000);
  return diff === 0 ? "Today" : diff === 1 ? "Yesterday" : d.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
}

/** The change feed (newest first) cut into days. */
export function changeDays<C extends { date: string }>(changes: C[], now: number = Date.now()): { day: string; items: C[] }[] {
  const out: { day: string; items: C[] }[] = [];
  for (const c of changes) {
    const day = dayWord(c.date, now);
    const last = out[out.length - 1];
    if (last?.day === day) last.items.push(c);
    else out.push({ day, items: [c] });
  }
  return out;
}

interface LinkGraph {
  nodes: { id: string; path: string | null; title: string }[];
  edges: { source: string; target: string }[];
}
export interface NoteLink {
  /** null for a note that is linked to but nobody wrote yet */
  path: string | null;
  title: string;
}

/** A note's links, both ways: the notes that link to it, and the notes it links to (written or not). */
export function noteLinks(graph: LinkGraph | null, path: string, backlinks: string[]): { from: NoteLink[]; to: NoteLink[] } {
  const byId = new Map(graph?.nodes.map((n) => [n.id, n]) ?? []);
  const name = (p: string) => p.split("/").pop()!.replace(/\.md$/i, "");
  // while looking through an agent, only the notes it can see (the graph holds just those)
  const from = backlinks.filter((p) => !graph || byId.has(p)).map((p) => ({ path: p, title: byId.get(p)?.title ?? name(p) }));
  const seen = new Set<string>();
  const to: NoteLink[] = [];
  for (const e of graph?.edges ?? []) {
    const n = e.source === path ? byId.get(e.target) : undefined;
    if (!n || seen.has(n.id)) continue;
    seen.add(n.id);
    to.push({ path: n.path, title: n.title });
  }
  return { from, to };
}

/** "Not moved: Plan, Release and 2 more": the notes a folder change could not finish, in one line. */
export function leftBehind(what: string, paths: string[]): string {
  const names = paths.map((p) => p.split("/").pop()!.replace(/\.md$/i, ""));
  return `${what}: ${names.slice(0, 3).join(", ")}${names.length > 3 ? ` and ${names.length - 3} more` : ""}`;
}

/** "now", "12m", "3h", "today", "Mon", "Nov 3", "Nov 2025": when a note last changed, in a word. */
export function shortWhen(at: number, now: number = Date.now()): string {
  if (!at) return "";
  const s = Math.max(0, (now - at) / 1000);
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 6 * 3600) return `${Math.floor(s / 3600)}h`;
  const d = new Date(at);
  const today = new Date(now);
  const days = Math.round((new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime() - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / 86_400_000);
  if (days <= 0) return "today";
  if (days < 7) return d.toLocaleDateString([], { weekday: "short" });
  if (d.getFullYear() === today.getFullYear()) return d.toLocaleDateString([], { month: "short", day: "numeric" });
  return d.toLocaleDateString([], { month: "short", year: "numeric" });
}

interface ChangeLike {
  author: string;
  date: string;
  files: { path: string; change: string }[];
}

/** Who last changed each note and when, from the change feed (newest first). */
export function lastAuthors(changes: ChangeLike[]): Map<string, { author: string; at: number }> {
  const out = new Map<string, { author: string; at: number }>();
  for (const c of changes) for (const f of c.files) if (f.change !== "deleted" && !out.has(f.path)) out.set(f.path, { author: c.author, at: Date.parse(c.date) || 0 });
  return out;
}

export interface NoteRow<N> {
  note: N;
  /** who changed it last, as the change feed names them ("@atlas", "Sam"); null when the feed doesn't reach that far back */
  author: string | null;
  at: number;
}

/**
 * The list on the Memory page: every note, newest first. With `only`, just that author's notes:
 * the ones they changed last, plus older ones (`theirs`) nobody is known to have changed since.
 */
export function noteRows<N extends { path: string; title: string; updatedAt: number }>(notes: N[], authors: Map<string, { author: string; at: number }>, only?: string | null, theirs?: Set<string> | null): NoteRow<N>[] {
  const rows = notes.map((note) => {
    const last = authors.get(note.path);
    return { note, author: last?.author ?? null, at: last?.at || note.updatedAt };
  });
  const shown = only ? rows.filter((r) => (r.author ? r.author === only : !!theirs?.has(r.note.path))).map((r) => ({ ...r, author: only })) : rows;
  return shown.sort((a, b) => b.at - a.at || a.note.title.localeCompare(b.note.title));
}

/** "you" → "Only you"; "everyone in the workspace, all agents" → "Everyone, all agents". */
export function accessWord(read: string): string {
  const words = read.replace(/everyone in the workspace/g, "everyone").trim();
  if (!words || words === "nobody") return "Nobody";
  if (words === "you") return "Only you";
  return words[0]!.toUpperCase() + words.slice(1);
}

/** Folders Bubble AI itself keeps (Shared, each agent's and person's notes, team folders): shared, never renamed or deleted. */
export function fixedFolder(path: string): boolean {
  const parts = path.split("/").filter(Boolean);
  const top = parts[0]?.toLowerCase();
  if (top === "shared") return parts.length === 1;
  if (top === "agents" || top === "people" || top === "teams" || top === "groups") return parts.length <= 2;
  return parts.length === 0;
}

const inside = (folder: string, path: string) => path.toLowerCase().startsWith(folder.toLowerCase() + "/");

export interface FolderPlan {
  /** the folder, and those in it on the way to a note */
  folders: string[];
  /** who can see the folder, and the folders in it: set under the new name before a note moves */
  rules: { path: string; subject: Subject; level: MemoryLevel; startup: boolean }[];
  /** what's set on a note goes with it on the server */
  moves: { from: string; to: string }[];
  /** somebody was let in on a note in it by itself */
  opened: boolean;
  /** why it can't be done, when it can't */
  error?: string;
}

/**
 * What renaming a folder takes: each note moves, and so does every access rule set on the folder or
 * inside it. A rule can write the folder's name another way than the list does ("Strasse", "Straße").
 */
export function renameFolderPlan(from: string, to: string, notes: { path: string }[], rules: AccessRule[]): FolderPlan {
  const depth = from.split("/").length;
  const swap = (p: string) => [to, ...p.split("/").slice(depth)].join("/");
  const set = rules.filter((r) => !r.builtin);
  const inIt = set.filter((r) => covers(from, r.path));
  const moves = notes.filter((n) => inside(from, n.path)).map((n) => ({ from: n.path, to: swap(n.path) }));
  const on = (r: AccessRule) => moves.some((m) => pathKey(m.from) === pathKey(r.path));
  const plan: FolderPlan = {
    folders: [...new Set(moves.flatMap((m) => m.from.split("/").slice(depth).map((_, i) => m.from.split("/").slice(0, depth + i).join("/"))))],
    // a rule on a note that's gone stays where its old versions are; a folder can be called "site.md" too
    rules: inIt.filter((r) => !r.path.toLowerCase().endsWith(".md") || (!on(r) && moves.some((m) => covers(r.path, m.from)))).map((r) => ({ path: swap(r.path), subject: r.subject, level: r.level, startup: !!r.startup })),
    moves,
    opened: inIt.some((r) => r.level !== "none" && on(r)),
  };
  if (covers(from, to)) return plan;
  const name = to.split("/").pop();
  // what closed an earlier folder by that name still does, for its old versions: what's open now would be closed there
  const closes = (r: AccessRule, path = r.path) => r.level === "none" && `${pathKey(path)}\n${subjectKey(r.subject)}`;
  const closed = new Set(inIt.map((r) => closes(r, swap(r.path))));
  if (notes.some((n) => inside(to, n.path))) plan.error = `There is already a folder called ${name}`;
  else if (set.some((r) => closes(r) && !closed.has(closes(r)) && moves.some((m) => covers(to, r.path) && covers(r.path, m.to)))) plan.error = `An earlier folder called ${name} was closed to some people. Pick another name, or close this one to them first.`;
  return plan;
}

type Call = <T>(method: string, path: string, body?: unknown) => Promise<T>;
type CallError = Error & { status?: number };

/**
 * Rename a folder on the server (`call` is the page's api). Who can see it goes to the new name first, so no note ever
 * sits in a folder more people can see. Returns the notes that didn't move; throws when none did.
 * `again`: a first try stopped halfway. `ready`: what has to be done before each note moves (noteSaver.saveOpenNotes).
 */
export async function renameFolder(call: Call, from: string, to: string, again = false, ready: () => Promise<unknown> = async () => {}): Promise<string[]> {
  const list = () => call<{ path: string }[]>("GET", "/api/vault/notes");
  // as it is now: somebody may have closed the folder, or added to it, since the page was opened
  const [notes, rules] = await Promise.all([list(), call<AccessRule[]>("GET", "/api/access/rules")]);
  const plan = renameFolderPlan(from, to, notes, rules);
  if (plan.error && !again) throw new Error(plan.error);
  const other = !covers(from, to); // more than its capitals
  const fresh = other && !again;
  const level = (path: string) => call<{ level: MemoryLevel }>("GET", `/api/access?path=${encodeURIComponent(path)}`).then((r) => r.level);
  const put = (r: FolderPlan["rules"][number]): Promise<{ id?: string }> =>
    call<{ id?: string }>("PUT", "/api/access", r).catch((e: CallError) => {
      // somebody it was opened to may be gone since, or only be a guest now
      if ("id" in r.subject && r.level !== "none" && e.status === 404) return {};
      if (r.subject.kind === "user" && atLeast(r.level, "edit") && e.status === 400) return put({ ...r, level: "read" });
      throw e;
    });
  const ids: string[] = [];
  const undo = async () => {
    if (fresh) for (const id of ids) await call("DELETE", `/api/access/${id}`).catch(() => {});
  };
  try {
    // a folder they can't open is closed in a way they aren't told of, and what they can open in it would come out open
    for (const folder of other ? plan.folders : [])
      await level(folder).catch((e: CallError) => {
        throw e.status === 403 ? new Error("part of this folder is closed to you. Ask an owner to rename it.") : e;
      });
    // whom a note in it is open to goes along, and whom an earlier folder by that name was open to comes off
    const theirs = plan.opened || (fresh && rules.some((r) => !r.builtin && r.level !== "none" && covers(to, r.path)));
    if (other && theirs && (await level(to)) !== "manage") throw new Error(`you can't change who has access to ${to}`);
    if (fresh) await freeFolder(call, to);
    for (const r of plan.rules) {
      if (again && r.level !== "none") continue; // the first try did, and it may have been closed to them since
      const { id } = await put(r);
      if (id) ids.push(id);
    }
  } catch (e) {
    await undo();
    throw new Error(`Nothing moved: ${(e as Error).message}`);
  }
  // every note gets its turn: one that fails doesn't stop the rest
  let stuck: string[] = [];
  let why = "";
  for (const move of plan.moves) {
    try {
      await ready();
      await call("POST", "/api/vault/move", { ...move, folder: true });
    } catch (e) {
      stuck.push(move.from);
      why ||= (e as Error).message;
    }
  }
  if (stuck.length) {
    // one may have moved all the same: only the answer got lost, or git couldn't save it at once
    const now = await list().catch(() => null);
    if (now) stuck = stuck.filter((p) => now.some((n) => n.path === p));
    if (now && fresh && stuck.length === plan.moves.length && !now.some((n) => covers(to, n.path))) {
      await undo();
      throw new Error(`${leftBehind("Not moved", stuck)}. ${why}`);
    }
  }
  if (other && !stuck.length) await freeFolder(call, from).catch(() => {});
  return stuck;
}

/**
 * Nothing is in a folder any more, or not yet: what let somebody in comes off its name, or the next folder called that
 * would be open to them. What closes it stays, for the old versions and for a note somebody saved there meanwhile.
 * Throws when not all of it came off.
 */
export async function freeFolder(call: Call, folder: string): Promise<void> {
  let failed: CallError | undefined;
  for (const r of await call<AccessRule[]>("GET", "/api/access/rules"))
    if (r.id && r.level !== "none" && covers(folder, r.path))
      await call("DELETE", `/api/access/${r.id}`).catch((e: CallError) => {
        if (e.status !== 404) failed ??= e;
      });
  if (failed) throw failed;
}

/** A folder's new path when only its own name changes. */
export function renamedFolder(path: string, name: string): string | null {
  const clean = name.trim().replace(/[\\/]+/g, " ").trim();
  if (!clean || clean === "." || clean === "..") return null;
  return [...path.split("/").slice(0, -1), clean].join("/");
}
