import { pathKey, personDir } from "@bubble-ai/core";
import { VaultError, noteVersion, parseNote, unlessChanged, unlessTaken, type CommitAuthor, type Vault } from "@bubble-ai/vault";

/** What agents remember about a person. "did" is a dated journal of what they did. */
export const MEMORY_KINDS = ["preference", "plan", "did", "detail"] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];

const FOLDER: Record<MemoryKind, string> = { preference: "preferences", plan: "plans", did: "journal", detail: "details" };
const KIND_OF_FOLDER = Object.fromEntries(Object.entries(FOLDER).map(([k, v]) => [v, k])) as Record<string, MemoryKind>;

/** How many of a person's memories one message in a chat already under way can bring along. */
const NEWS_ITEMS = 5;

export interface MemoryItem {
  path: string;
  kind: MemoryKind;
  text: string;
  title: string;
  /** who wrote it: "@atlas" or a person's name */
  by: string | null;
  /** where it came from, e.g. "#launch" */
  source: string | null;
  /** message it came from, for linking back */
  messageId: string | null;
  channelId: string | null;
  created: string | null;
  updated: string | null;
  pinned: boolean;
  /** plans: active, done or dropped */
  status: string | null;
  due: string | null;
  /** journal entries: the day, and the entry's line in that day's note */
  date: string | null;
  line: number | null;
}

export interface Origin {
  by: string;
  source?: string | null;
  messageId?: string | null;
  channelId?: string | null;
}

const STOP = new Set("a an and are as at be but by for from has have i in is it its of on or that the this to was with their they them he she his her you your".split(" "));
const words = (t: string) => new Set(t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").split(" ").filter((w) => w.length > 2 && !STOP.has(w)));

/** How alike two memories are: shared meaningful words over all of them (0..1). */
export function similarity(a: string, b: string): number {
  const x = words(a);
  const y = words(b);
  if (!x.size || !y.size) return 0;
  let both = 0;
  for (const w of x) if (y.has(w)) both++;
  return both / (x.size + y.size - both);
}

const oneLine = (t: string) => t.replace(/\s+/g, " ").trim();
const yaml = (v: string) => JSON.stringify(oneLine(v).replace(/"/g, "'"));
const slug = (t: string) =>
  oneLine(t)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .split("-")
    .slice(0, 7)
    .join("-")
    .slice(0, 60)
    .replace(/(-[^-]{1,2})+$/, "") || "memory";
const today = () => new Date().toISOString().slice(0, 10);

function render(kind: MemoryKind, text: string, meta: { title: string; origin: Origin | null; created: string; updated?: string; pinned?: boolean; status?: string | null; due?: string | null }): string {
  const fm = [
    `kind: ${kind}`,
    `title: ${yaml(meta.title)}`,
    meta.origin ? `by: ${yaml(meta.origin.by)}` : "",
    meta.origin?.source ? `source: ${yaml(meta.origin.source)}` : "",
    meta.origin?.channelId ? `channel: ${meta.origin.channelId}` : "",
    meta.origin?.messageId ? `message: ${meta.origin.messageId}` : "",
    `created: ${meta.created}`,
    meta.updated ? `updated: ${meta.updated}` : "",
    meta.pinned ? "pinned: true" : "",
    kind === "plan" ? `status: ${meta.status ?? "active"}` : "",
    meta.due ? `due: ${meta.due}` : "",
  ].filter(Boolean);
  return `---\n${fm.join("\n")}\n---\n${text.trim()}\n`;
}

/** What's being saved about somebody, one at a time: each looks first at what's there already, and another one would change that. */
const turns = new WeakMap<Vault, Map<string, Promise<unknown>>>();

/** Notes under people/<id>/: one note per preference, plan and detail, and a journal note per day. */
export class Profiles {
  constructor(private vault: Vault) {}

  /** What's saved about a person, as far as `canRead` goes: single notes in there can be closed to someone who may open the rest. `versions` gets the noteVersion() of each. */
  async items(userId: string, canRead: (path: string) => boolean, versions?: Map<string, number>): Promise<MemoryItem[]> {
    const dir = personDir(userId) + "/";
    const out: MemoryItem[] = [];
    for (const meta of this.vault.list((p) => p.startsWith(dir) && canRead(p))) {
      const folder = meta.path.slice(dir.length).split("/")[0];
      const kind = KIND_OF_FOLDER[folder];
      if (!kind) continue;
      let raw: string;
      try {
        raw = (await this.vault.read(meta.path)).content;
      } catch {
        continue;
      }
      if (!canRead(meta.path)) continue; // asked again: that name may be another note's by now
      versions?.set(meta.path, noteVersion(raw));
      const { frontmatter: fm, body } = parseNote(meta.path, raw);
      const str = (k: string) => (typeof fm[k] === "string" && fm[k] ? (fm[k] as string) : null);
      const base = { path: meta.path, kind, by: str("by"), source: str("source"), messageId: str("message"), channelId: str("channel"), created: str("created"), updated: str("updated"), pinned: fm.pinned === "true", status: str("status"), due: str("due"), date: null, line: null };
      if (kind === "did") {
        // one entry per "- " line; "— @atlas" at the end says who wrote it
        const date = meta.path.match(/(\d{4}-\d{2}-\d{2})\.md$/)?.[1] ?? null;
        body.split("\n").forEach((l, i) => {
          const m = l.match(/^\s*[-*]\s+(.*?)(?:\s+—\s+(@[\w-]+|[^—]+))?\s*$/);
          if (m && m[1]) out.push({ ...base, text: m[1], title: m[1], by: m[2]?.trim() ?? base.by, date, line: i, created: date });
        });
      } else {
        const text = body.trim();
        if (text) out.push({ ...base, text, title: str("title") ?? meta.title });
      }
    }
    // by the rules there are now that they're all read
    return out.filter((i) => canRead(i.path)).sort((a, b) => (b.updated ?? b.created ?? "").localeCompare(a.updated ?? a.created ?? ""));
  }

  /**
   * Save one memory about a person. A new preference, plan or detail that reads like one already
   * saved is not written; the caller gets the similar ones back and can pass `replaces` instead.
   * Every answer goes by what the caller may do there first, so none tells of a memory they can't open.
   */
  remember(...memory: Parameters<Profiles["rememberNow"]>): ReturnType<Profiles["rememberNow"]> {
    const [userId] = memory;
    const waiting = turns.get(this.vault) ?? new Map<string, Promise<unknown>>();
    turns.set(this.vault, waiting);
    const turn = (waiting.get(userId) ?? Promise.resolve()).then(() => this.rememberNow(...memory));
    const over: Promise<void> = turn.then(() => {}, () => {}).then(() => {
      if (waiting.get(userId) === over) waiting.delete(userId);
    });
    waiting.set(userId, over);
    return turn;
  }

  private async rememberNow(
    userId: string,
    m: { kind: MemoryKind; text?: string; title?: string; status?: string | null; due?: string | null; pinned?: boolean; replaces?: string; force?: boolean },
    origin: Origin,
    author: CommitAuthor,
    can: { read: (path: string) => boolean; edit: (path: string) => boolean },
  ): Promise<{ saved: true; path: string } | { saved: false; similar: MemoryItem[]; error?: string }> {
    const dir = personDir(userId);
    const text = m.text?.trim() ?? "";
    /** Asked right before it's saved: whether they still may. */
    const still = (path: string) => () => {
      if (!can.edit(path)) throw new VaultError(`no edit access to ${path}`, 403);
    };
    if (m.kind === "did") {
      if (!text) return { saved: false, similar: [], error: "say what they did" };
      const path = `${dir}/journal/${today()}.md`;
      if (!can.edit(path)) return { saved: false, similar: [], error: `no edit access to ${path}` };
      await unlessChanged(async () => {
        const was = await this.vault.read(path).catch(() => null);
        const existing = was?.content || render("did", "", { title: today(), origin: null, created: today() });
        await this.vault.write(path, `${existing}${existing.endsWith("\n") ? "" : "\n"}- ${oneLine(text)} — ${origin.by}\n`, author, `Journal: ${oneLine(text).slice(0, 60)}`, { ifVersion: was ? noteVersion(was.content) : 0, before: still(path) });
      });
      return { saved: true, path };
    }

    if (m.replaces) {
      // one memory in there closed to them reads like one that isn't there
      if (!can.edit(can.read(m.replaces) ? m.replaces : dir)) return { saved: false, similar: [], error: `no edit access to ${m.replaces}` };
      return unlessChanged(async () => {
        const versions = new Map<string, number>();
        const alike = (await this.items(userId, can.read, versions)).filter((i) => pathKey(i.path) === pathKey(m.replaces!) && i.kind !== "did");
        const old = alike.find((i) => i.path === m.replaces) ?? alike[0];
        if (!old) return { saved: false as const, similar: [], error: `no ${m.kind} at ${m.replaces} to replace` };
        const body = text || old.text;
        const keep: Origin | null = old.by ? { by: old.by, source: old.source, messageId: old.messageId, channelId: old.channelId } : origin;
        const content = render(old.kind, body, {
          title: m.title ?? (text ? oneLine(text).slice(0, 80) : old.title),
          origin: keep,
          created: old.created ?? today(),
          updated: new Date().toISOString(),
          pinned: m.pinned ?? old.pinned,
          status: m.status ?? old.status,
          due: m.due !== undefined ? m.due : old.due,
        });
        await this.vault.write(old.path, content, author, `Update memory: ${oneLine(body).slice(0, 60)}`, { ifVersion: versions.get(old.path), before: still(old.path) });
        return { saved: true as const, path: old.path };
      });
    }

    if (!text) return { saved: false, similar: [], error: "nothing to remember" };
    const folder = `${dir}/${FOLDER[m.kind]}`;
    const closed = { saved: false as const, similar: [], error: `no edit access to ${folder}` };
    if (!can.edit(folder)) return closed;
    if (!m.force) {
      const similar = (await this.items(userId, can.read)).filter((i) => i.kind === m.kind && similarity(i.text, text) >= 0.6);
      if (similar.length) return { saved: false, similar };
    }
    const content = render(m.kind, text, { title: m.title ?? oneLine(text).slice(0, 80), origin, created: new Date().toISOString(), pinned: m.pinned, status: m.kind === "plan" ? (m.status ?? "active") : null, due: m.due ?? null });
    const names = new Set(this.vault.list((p) => p.startsWith(`${dir}/`)).map((n) => n.path.toLowerCase()));
    for (let n = 1; ; n++) {
      if (!can.edit(folder)) return closed; // by now: no name in there would do
      const path = `${folder}/${slug(m.title ?? text)}${n > 1 ? `-${n}` : ""}.md`;
      // a name that's taken, also just now, or closed to them on its own
      if (!can.edit(path) || names.has(path.toLowerCase())) continue;
      const saved = await this.vault.write(path, content, author, `Remember: ${oneLine(text).slice(0, 60)}`, { ifVersion: 0, before: still(path) }).catch(unlessTaken);
      if (saved) return { saved: true, path };
    }
  }

  /**
   * What an agent should know about a person when it starts working: every preference, active
   * plans, the last week of what they did, and the details most related to the message. With
   * `kinds`, only those.
   */
  async context(userId: string, query: string, canRead: (path: string) => boolean, budget = 6000, opts: { shown?: Set<string>; kinds?: readonly MemoryKind[] } = {}): Promise<string> {
    const items = (await this.items(userId, canRead)).filter((i) => !opts.kinds || opts.kinds.includes(i.kind));
    if (!items.length) return "";
    const line = (i: MemoryItem, extra = "") => ({ text: `- ${oneLine(i.text)}${extra} (${i.path})`, path: i.path });
    const weekAgo = new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10);
    const q = words(query);
    const relevance = (i: MemoryItem) => [...words(i.text)].filter((w) => q.has(w)).length;
    const sections: [string, { text: string; path: string }[]][] = [
      ["Preferences", items.filter((i) => i.kind === "preference").sort((a, b) => Number(b.pinned) - Number(a.pinned)).map((i) => line(i))],
      ["Plans", items.filter((i) => i.kind === "plan" && (i.status ?? "active") === "active").map((i) => line(i, i.due ? ` (due ${i.due})` : ""))],
      [
        "What they did recently",
        items
          .filter((i) => i.kind === "did" && (i.date ?? "") >= weekAgo)
          .sort((a, b) => (a.date ?? "").localeCompare(b.date ?? "") || (a.line ?? 0) - (b.line ?? 0))
          .slice(-25)
          .map((i) => ({ text: `- ${i.date}: ${oneLine(i.text)}`, path: i.path })),
      ],
      ["Details", items.filter((i) => i.kind === "detail").sort((a, b) => Number(b.pinned) - Number(a.pinned) || relevance(b) - relevance(a)).map((i) => line(i))],
    ];
    let left = budget;
    const out: string[] = [];
    for (const [title, lines] of sections) {
      if (!lines.length) continue;
      const kept: string[] = [];
      for (const l of lines) {
        if (l.text.length + 1 > left) break;
        kept.push(l.text);
        opts.shown?.add(l.path.toLowerCase());
        left -= l.text.length + 1;
      }
      if (kept.length) out.push(`### ${title}\n${kept.join("\n")}${kept.length < lines.length ? `\n- …and ${lines.length - kept.length} more in ${personDir(userId)}/` : ""}`);
    }
    return out.join("\n\n");
  }

  /**
   * For a chat that already began with `context`: only what this message brings up, and what was
   * saved or changed elsewhere since the agent last spoke here. Usually nothing, so a chat doesn't
   * grow by the whole profile with every message.
   */
  async news(userId: string, query: string, canRead: (path: string) => boolean, opts: { since: string; self: string; channelId: string; shown?: Set<string>; kinds?: readonly MemoryKind[] }): Promise<string> {
    const items = (await this.items(userId, canRead)).filter((i) => (!opts.kinds || opts.kinds.includes(i.kind)) && (i.kind !== "plan" || (i.status ?? "active") === "active"));
    if (!items.length) return "";
    const q = words(query);
    const each = items.map((i) => ({ i, words: words(i.text) }));
    // a word that's in much of what's saved ("likes", their shop's name) says nothing about which one is meant
    const telling = [...q].filter((w) => {
      const n = each.filter((e) => e.words.has(w)).length;
      return n > 0 && n <= Math.max(3, items.length / 5);
    });
    const fresh = (i: MemoryItem) => i.kind !== "did" && (i.updated ?? i.created ?? "") > opts.since && !(i.by === opts.self && i.channelId === opts.channelId);
    const picked = each
      .map((e) => ({ i: e.i, n: telling.filter((w) => e.words.has(w)).length, fresh: fresh(e.i) }))
      .filter((e) => e.fresh || e.n > 0)
      .sort((a, b) => Number(b.fresh) - Number(a.fresh) || b.n - a.n)
      .slice(0, NEWS_ITEMS);
    for (const p of picked) opts.shown?.add(p.i.path.toLowerCase());
    return picked.map(({ i, fresh }) => `- ${i.kind === "did" && i.date ? `${i.date}: ` : ""}${oneLine(i.text)}${i.due ? ` (due ${i.due})` : ""} (${i.path}${fresh ? ", new since you last spoke here" : ""})`).join("\n");
  }
}
