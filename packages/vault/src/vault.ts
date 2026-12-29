import { execFile } from "node:child_process";
import { existsSync, readFileSync, realpathSync, renameSync, unlinkSync, watch as watchDir, writeFileSync, type FSWatcher } from "node:fs";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import path from "node:path";
import type Database from "better-sqlite3";
import { programPath } from "@bubble-ai/core/src/programs.ts";
import { fillFrontmatter, guessType, linkNames, mentions, noteWords, overlap } from "./filing.ts";
import { basename, linkKey, normalizeTarget, parseNote, rewriteLinks, withoutCode } from "./markdown.ts";

const exec = promisify(execFile);

/** Who edits made outside Bubble AI (in Obsidian, an editor, a git pull on the hub's machine) are credited to. */
export const OUTSIDE_AUTHOR: CommitAuthor = { name: "Edited in Obsidian", email: "obsidian@localhost" };
const BUBBLE_AUTHOR: CommitAuthor = { name: "Bubble AI", email: "wisp@localhost" };

/** Folders that belong to tools (.git, .obsidian, .trash), never notes; also with something invisible before the dot, which some disks skip. */
export const isHiddenPath = (p: string) => p.replace(/\\/g, "/").split("/").some((s) => /^\p{Cf}*\./u.test(s));

const isNote = (p: string) => p.toLowerCase().endsWith(".md") && !isHiddenPath(p);

export interface NoteMeta {
  path: string; // vault-relative, forward slashes, ends in .md
  title: string;
  tags: string[];
  links: string[];
  updatedAt: number;
}

export interface Note extends NoteMeta {
  content: string;
  frontmatter: Record<string, string | string[]>;
}

/** Who had a name before a note gets it (see Vault.hadName). */
export interface NameBefore {
  /** old versions of another note are kept under it */
  others: boolean;
  /** "itself": this note, until it got the name it has now */
  last: "nobody" | "itself" | "another";
  /** "itself", and it wasn't Bubble AI that gave it the name it has now: what goes with a renaming didn't */
  elsewhere?: boolean;
}

export interface CommitAuthor {
  name: string;
  email: string;
  /** an agent from another workspace: one here can have the same handle, so the same email */
  visitor?: boolean;
}

export interface HistoryEntry {
  hash: string;
  author: string;
  date: string;
  message: string;
}

export interface SearchHit {
  path: string;
  title: string;
  snippet: string;
}

/** Asked right before a note is saved, with nothing left to wait for; it stops the save by throwing. */
export interface SaveChecks {
  before?: () => void;
}

/** What an agent hears back after saving: notes on the same idea, and names it could link. */
export interface SaveHints {
  similar: { path: string; title: string }[];
  /** [[links]] it could add (not `links`, which is what the note already links to) */
  linkable: string[];
  /** [[links]] Bubble AI added itself because the note linked to nothing (a guarded save) */
  linked?: string[];
}

/** A new note sharing this much with an existing one (shared words over all words) says the same thing again. */
export const DUPLICATE_SCORE = 0.8;
/** At most this many links go on the "Related:" line Bubble AI adds to a note that links nothing. */
const AUTO_LINKS = 3;
/** At most this many names it could link are told to whoever saved a note. */
const LINKABLE = 5;

/** A run of consecutive lines last changed by the same commit. */
export interface BlameBlock {
  hash: string;
  author: string;
  date: string;
  lines: string[];
}

export interface Change {
  hash: string;
  author: string;
  date: string;
  message: string;
  files: { path: string; change: "added" | "modified" | "deleted" | "renamed"; from?: string }[];
  /** whether the reader may see what it was called (see `telling`) */
  open: boolean;
}

/**
 * Whether a reader may see what a save was called: it can name any note or file in it, so they must be able to open
 * them all. Up to 0.1.19 a mention made a link was called "Link" and the title of the other note, which isn't in the
 * save: nobody is told those.
 */
const telling = (allow?: (path: string) => boolean) => (save: { message: string; files: { path: string; from?: string }[] }) =>
  !allow || (save.files.length > 0 && !save.message.startsWith("Link ") && save.files.every((f) => allow(f.path) && (!f.from || allow(f.from))));

/**
 * A git-backed folder of markdown notes, compatible with Obsidian.
 * Files on disk are the source of truth; the SQLite index is a rebuildable cache.
 */
export class Vault {
  private gitQueue: Promise<unknown> = Promise.resolve();
  /** saves under way, and git programs running in the folder (also those that only read) */
  private busy = new Set<Promise<unknown>>();
  /** notes Bubble AI is in the middle of saving: the watcher must not mistake them for outside edits */
  private pending = new Map<string, number>();
  /** told after Bubble AI itself saves, moves or deletes notes (watch() hears outside edits only through these) */
  private saved = new Set<() => void>();
  /** the commit the search index is up to date with */
  private indexedHead: string | null = null;
  private authored = new Map<string, string>();

  constructor(
    readonly root: string,
    private db: Database.Database,
  ) {}

  /**
   * Open the folder as a vault: a new or empty folder, an existing Obsidian vault, or a folder
   * that is already a git repository. Nothing in it is deleted or rewritten; `.obsidian/` and
   * `.trash/` are kept out of git and out of the index.
   */
  async init(): Promise<void> {
    await fs.mkdir(this.root, { recursive: true });
    await fs.mkdir(path.join(this.root, "shared"), { recursive: true });
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS vault_notes (path TEXT PRIMARY KEY, title TEXT, tags TEXT, updated_at INTEGER);
      CREATE TABLE IF NOT EXISTS vault_links (src TEXT, target TEXT);
      CREATE INDEX IF NOT EXISTS vault_links_target ON vault_links(target);
      CREATE VIRTUAL TABLE IF NOT EXISTS vault_fts USING fts5(path UNINDEXED, title, body);
      CREATE TABLE IF NOT EXISTS vault_authors (hash TEXT PRIMARY KEY, name TEXT NOT NULL);
    `);
    // front matter `type:` (person, project, decision…), added after the first release
    const cols = this.db.prepare("PRAGMA table_info(vault_notes)").all() as { name: string }[];
    if (!cols.some((c) => c.name === "type")) this.db.exec("ALTER TABLE vault_notes ADD COLUMN type TEXT");
    // Always run git init: it leaves a working repository (and its history) as it is, and it repairs
    // a .git folder that is empty or half made, which git doesn't count as a repository at all.
    await this.git(["init", "-q"]);
    // Git for Windows turns on core.autocrlf system-wide: notes would be checked out with CRLF and an
    // Obsidian push would leave the vault looking edited. Notes are kept byte for byte.
    if (process.platform === "win32") await this.git(["config", "core.autocrlf", "false"]);
    const started = !!(await this.head());
    const ignoreChanged = await this.ensureIgnore();
    if (!started) {
      const existing = (await walk(this.root)).length;
      await this.commitAll(BUBBLE_AUTHOR, existing ? "Start tracking this folder" : "Initialize vault");
    } else if (ignoreChanged) {
      await this.commit([".gitignore"], BUBBLE_AUTHOR, "Keep Obsidian settings and trash out of memory");
    }
    await this.reindex(true);
  }

  /** Make sure git skips Obsidian's settings and trash. Returns whether .gitignore changed. */
  private async ensureIgnore(): Promise<boolean> {
    const file = path.join(this.root, ".gitignore");
    let text = "";
    try {
      text = await fs.readFile(file, "utf8");
    } catch {}
    const lines = text.split(/\r?\n/).map((l) => l.trim().replace(/^\//, ""));
    const missing = [".obsidian/", ".trash/"].filter((e) => !lines.includes(e) && !lines.includes(e.slice(0, -1)));
    if (!missing.length) return false;
    await fs.writeFile(file, text + (text && !text.endsWith("\n") ? "\n" : "") + missing.join("\n") + "\n");
    return true;
  }

  /** Resolve a vault-relative path safely, refusing anything that escapes the root. */
  resolve(rel: string): string {
    const clean = rel.replace(/\\/g, "/").replace(/^\/+/, "");
    // longer than a disk takes, and dot folders (.git, .obsidian, .trash), which belong to tools, not notes
    if (!clean || clean.length > 1024 || clean.split("/").some((p) => !p) || isHiddenPath(clean)) throw new VaultError("invalid path", 400);
    const abs = path.resolve(this.root, clean);
    if (!abs.startsWith(path.resolve(this.root) + path.sep)) throw new VaultError("invalid path", 400);
    return abs;
  }

  /**
   * The path of a note or folder as the disk spells it. On a Mac or Windows one file answers to many
   * spellings (other capitals, accents written apart, SECRET~1.md); who may open it goes by this one.
   * What isn't there yet keeps the name it was given.
   */
  onDisk(rel: string): string {
    const { there, rest } = this.look(rel);
    return [...there, ...rest].join("/");
  }

  /** The parts of a path that are there, as the disk spells them, and the rest as it was typed. */
  private look(rel: string): { there: string[]; rest: string[] } {
    const typed = path.relative(path.resolve(this.root), this.resolve(rel)).split(path.sep);
    let root: string;
    try {
      root = realpathSync.native(this.root);
    } catch {
      return { there: [], rest: typed }; // the disk is gone
    }
    /** Where its first `n` parts lead, from the vault; null when they aren't there yet. */
    const lead = (n: number): string | null => {
      try {
        return path.relative(root, realpathSync.native(path.join(root, ...typed.slice(0, n))));
      } catch {
        return null;
      }
    };
    let n = typed.length;
    let real = lead(n);
    if (real === null) {
      // how much of it is there, found by halves: a path can be hundreds of folders deep
      n = 0;
      for (let gone = typed.length; gone - n > 1; ) {
        const half = (n + gone) >> 1;
        const found = lead(half);
        if (found === null) gone = half;
        else [n, real] = [half, found];
      }
    }
    // a link that leads out of the vault keeps the name it has here
    while (n > 0 && (real!.startsWith("..") || path.isAbsolute(real!))) real = lead(--n);
    return { there: (real ?? "").split(path.sep).filter(Boolean), rest: typed.slice(n) };
  }

  /**
   * The path the index has a note by, if it's there. That isn't always how the disk spells it: when only
   * its capitals or accents changed outside Bubble AI, Git goes on calling it by the old name, and so do
   * the list and its history.
   */
  listed(rel: string): string | undefined {
    const there = this.onDisk(rel);
    const row = this.db.prepare("SELECT 1 FROM vault_notes WHERE path = ?");
    const joined = there.normalize("NFC");
    const found = [notePath(rel), there, joined].find((p) => row.get(p) && this.onDisk(p) === there);
    if (found) return found;
    // renamed on the disk by its capitals, and asked for by a third way of writing them
    const alike = this.db.prepare("SELECT path FROM vault_notes WHERE path = ? COLLATE NOCASE").all(joined) as { path: string }[];
    return alike.find((r) => this.onDisk(r.path) === there)?.path;
  }

  /**
   * What to call a note that isn't there yet: in its folder as the list has that one ("Shared/x.md" goes to
   * "shared", or the list would show the folder twice), by the name it's given, with its accents joined as git
   * joins them.
   */
  place(rel: string): string {
    const typed = notePath(rel).split("/");
    const { there, rest } = typed.length > 1 ? this.look(typed.slice(0, -1).join("/")) : { there: [], rest: [] };
    const real = there.join("/");
    const joined = real.normalize("NFC");
    const names = [typed.slice(0, -1 - rest.length).join("/"), real, joined].filter((f) => f && this.onDisk(f) === real);
    const used = this.db.prepare("SELECT 1 FROM vault_notes WHERE path > ? AND path < ? LIMIT 1");
    const folder = names.find((f) => used.get(`${f}/`, `${f}0`)) ?? (names.includes(joined) ? joined : real);
    return [folder, ...[...rest, typed.at(-1)!].map((s) => s.normalize("NFC"))].filter(Boolean).join("/");
  }

  async read(rel: string): Promise<Note> {
    const p = notePath(rel);
    let raw: string;
    let stat;
    try {
      raw = await fs.readFile(this.resolve(p), "utf8");
      stat = await fs.stat(this.resolve(p));
    } catch {
      throw new VaultError("note not found", 404);
    }
    const parsed = parseNote(p, raw);
    return { path: p, title: parsed.title, tags: parsed.tags, links: parsed.links, frontmatter: parsed.frontmatter, content: raw, updatedAt: stat.mtimeMs };
  }

  /** Applied to every note before it's saved (the hub hides known secrets with it); by default nothing changes. */
  redact: (text: string) => string = (t) => t;

  /** Called before a note is made (the hub looks at whom an earlier one by its name was open to); by default nothing happens. */
  making: (path: string, author: CommitAuthor) => Promise<void> | void = () => {};

  /**
   * Save a note. Another one may be given its name while this waits, so two things can be asked once nothing is left to
   * wait for: `before`, which stops it by throwing, and that the note still is what `was` was (null: not there), or it
   * throws ChangedMeanwhile.
   */
  async write(rel: string, content: string, author: CommitAuthor, message?: string, opts: SaveChecks & { was?: Pick<Note, "content"> | null } = {}): Promise<NoteMeta> {
    content = this.redact(content);
    const p = notePath(rel);
    const abs = this.resolve(p);
    return this.saving([p], async () => {
      if (!existsSync(abs) && !this.listed(p)) await this.making(p, author);
      await fs.mkdir(path.dirname(abs), { recursive: true });
      opts.before?.();
      if (opts.was !== undefined && (existsSync(abs) ? readFileSync(abs, "utf8") : null) !== (opts.was?.content ?? null)) throw new ChangedMeanwhile(p);
      writeFileSync(abs, content, "utf8");
      const meta = this.indexNote(p, content, Date.now());
      await this.commit([p], author, message ?? `Update ${p}`);
      return meta;
    });
  }

  /** Add to a note, or make it. When it changes meanwhile, it's added to what's there by then. */
  async append(rel: string, text: string, author: CommitAuthor, opts: SaveChecks = {}): Promise<NoteMeta> {
    const p = notePath(rel);
    for (;;) {
      const was = await this.find(p);
      const said = was?.content ?? "";
      const content = `${said}${said && !said.endsWith("\n") ? "\n" : ""}${text}${text.endsWith("\n") ? "" : "\n"}`;
      const saved = await this.write(p, content, author, `Append to ${p}`, { ...opts, was }).catch(unlessChanged);
      if (saved) return saved;
    }
  }

  /** A note, or null when it isn't there. */
  private find(p: string): Promise<Note | null> {
    return this.read(p).catch((e) => {
      if (e instanceof VaultError && e.status === 404) return null;
      throw e;
    });
  }

  /** Whether there's a note at that path on the disk now. */
  has(rel: string): boolean {
    return existsSync(this.resolve(notePath(rel)));
  }

  /**
   * Save a note the way agents do (memory_write, or memory_append with `append`): fill in the
   * front matter it's missing (type, created, updated), save, and return hints. `fill: false`
   * saves the text as given; `allow` limits the hints to notes the writer can read. `guard`
   * keeps the graph tidy: a new note that repeats an existing one is refused (409, naming the
   * note to update), and a note that links to nothing gets a "Related:" line to its closest notes.
   * That line is there for everyone who reads the note: `nameable` says which notes it may name.
   * With `guard`, a new note doesn't replace one that was given its name meanwhile. `before`: as in write().
   */
  async save(
    rel: string,
    text: string,
    author: CommitAuthor,
    opts: { append?: boolean; message?: string; fill?: boolean; allow?: (path: string) => boolean; nameable?: (path: string) => boolean; today?: string; guard?: boolean } & SaveChecks = {},
  ): Promise<NoteMeta & SaveHints> {
    const p = notePath(rel);
    let old = await this.find(p);
    const today = opts.today ?? new Date().toISOString().slice(0, 10);
    const whole = () => {
      let content = text;
      if (opts.append && old) content = old.content + (old.content.endsWith("\n") ? "" : "\n") + text;
      if (opts.append && !content.endsWith("\n")) content += "\n";
      if (opts.fill === false) return content;
      const was = (k: string) => (typeof old?.frontmatter[k] === "string" ? (old.frontmatter[k] as string) : null);
      return fillFrontmatter(content, { type: was("type") ?? guessType(p), created: was("created") ?? today, updated: today });
    };
    let content = whole();
    const found = await this.scoredHints(p, opts.append ? text : content, opts.allow);
    if (opts.guard && !old && !opts.append) {
      const same = found.similar.find((s) => s.body >= DUPLICATE_SCORE || (s.sameTitle && s.body >= 0.5));
      if (same) throw new VaultError(`${same.path} ("${same.title}") already says this. Update that note instead: memory_read it, then memory_write it with your change.`, 409);
    }
    // a note that links nothing is an island in the graph: link what it's closest to
    let linked: string[] = [];
    if (opts.guard && !opts.append && !isMachinery(p) && !this.linksAnything(p, content, opts.allow)) {
      linked = found.links([...found.linkable, ...found.similar.map((s) => s.path)], opts.nameable).slice(0, AUTO_LINKS);
      if (linked.length) content = `${content.replace(/\s+$/, "")}\n\nRelated: ${linked.join(", ")}\n`;
    }
    const save = () => this.write(p, content, author, opts.message ?? (opts.append ? `Append to ${p}` : undefined), { before: opts.before, was: opts.append || (opts.guard && !old) ? old : undefined });
    let meta = opts.append ? await save().catch(unlessChanged) : await save();
    while (!meta) {
      // added to what's there by now
      old = await this.find(p);
      content = whole();
      meta = await save().catch(unlessChanged);
    }
    const hints: SaveHints = { similar: found.similar.slice(0, 3).map(({ path, title }) => ({ path, title })), linkable: found.links(found.linkable).slice(0, LINKABLE).filter((l) => !linked.includes(l)) };
    return { ...meta, ...hints, ...(linked.length ? { linked } : {}) };
  }

  /** Whether a note links to another note that exists, as far as the writer can see. */
  private linksAnything(p: string, content: string, allow?: (path: string) => boolean): boolean {
    return parseNote(p, content).links.some((t) => {
      const to = this.resolveLink(t, p, allow);
      return !!to && to.toLowerCase() !== p.toLowerCase();
    });
  }

  /**
   * Hints for saving `text` at `rel`: up to three existing notes on the same idea (to merge
   * into instead of keeping two), and notes the text names without linking them. Only among those
   * `nameable` accepts too, which is asked about a few notes rather than all of them.
   */
  async hints(rel: string, text: string, allow?: (path: string) => boolean, nameable: (path: string) => boolean = () => true): Promise<SaveHints> {
    const found = await this.scoredHints(rel, text, allow);
    const similar = found.similar.filter((s) => nameable(s.path)).slice(0, 3);
    return { similar: similar.map(({ path, title }) => ({ path, title })), linkable: found.links(found.linkable, nameable).slice(0, LINKABLE) };
  }

  /**
   * The notes `hints` tells about, with how close each similar one is (`body`: shared words over all words), and `links`:
   * the [[links]] that reach some of them.
   */
  private async scoredHints(rel: string, text: string, allow?: (path: string) => boolean) {
    const p = notePath(rel);
    const parsed = parseNote(p, text);
    const readable = (q: string) => q !== p && !isMachinery(q) && (!allow || allow(q));
    const notes = this.list(readable);
    const byName = new Map<string, string[]>();
    for (const { path } of notes) {
      const name = normalizeTarget(basename(path));
      const same = byName.get(name);
      if (same) same.push(path);
      else byName.set(name, [path]);
    }
    // two notes with the same file name need the full path to tell them apart
    const link = (q: string, among: (path: string) => boolean) => `[[${byName.get(normalizeTarget(basename(q)))!.filter(among).length > 1 ? q.replace(/\.md$/i, "") : basename(q)}]]`;
    const links = (paths: string[], nameable: (path: string) => boolean = () => true) => [...new Set(paths.filter(nameable).map((q) => link(q, nameable)))];

    const similar: { path: string; title: string; score: number; body: number; sameTitle: boolean }[] = [];
    const mine = noteWords(`${parsed.title} ${parsed.body}`);
    const myTitle = noteWords(parsed.title);
    if (mine.size >= 3) {
      for (const hit of this.search(`${parsed.title} ${parsed.body}`, readable, 10, "any")) {
        const other = await this.read(hit.path).catch(() => null);
        if (!other) continue;
        const o = parseNote(hit.path, other.content);
        const body = overlap(mine, noteWords(`${o.title} ${o.body}`));
        const title = overlap(myTitle, noteWords(o.title));
        const score = Math.max(body.shared >= 3 ? body.score : 0, title.shared >= 2 ? title.score : 0);
        if (score >= 0.5) similar.push({ path: hit.path, title: o.title, score, body: body.shared >= 3 ? body.score : 0, sameTitle: title.shared >= 2 && title.score === 1 });
      }
    }
    similar.sort((a, b) => b.score - a.score);
    // by the rules there are now that they're read
    const still = similar.filter((s) => readable(s.path));

    const linked = new Set(parsed.links);
    const plain = withoutCode(parsed.body).replace(/!?\[\[[^\]]*\]\]/g, " ").toLowerCase();
    const named: { path: string; weight: number }[] = [];
    for (const n of notes) {
      const name = normalizeTarget(basename(n.path));
      if (linked.has(name) || linked.has(normalizeTarget(n.path))) continue;
      const hit = linkNames(n.path, n.title).filter((m) => mentions(plain, m));
      if (!hit.length) continue;
      named.push({ path: n.path, weight: Math.max(...hit.map((m) => m.length)) });
    }
    named.sort((a, b) => b.weight - a.weight);

    return { similar: still, linkable: named.map((n) => n.path), links };
  }

  async remove(rel: string, author: CommitAuthor): Promise<void> {
    const p = notePath(rel);
    await this.saving([p], async () => {
      try {
        unlinkSync(this.resolve(p));
      } catch {
        throw new VaultError("note not found", 404);
      }
      this.unindex(p);
      await this.commit([p], author, `Delete ${p}`);
    });
  }

  /**
   * Move or rename a note and, as Obsidian does, update the [[links]] that pointed at it in other
   * notes, all in one commit. Only links that resolved to this note and wouldn't any more are
   * rewritten; #headings and |aliases stay. `relink` limits which notes may be changed (the mover's
   * edit access): the others are listed in `notRelinked`. `see` is what the mover can read: links go by
   * those notes alone, or how they come out would tell of one with that name the mover can't see.
   * `around` is handed the renaming itself, for what has to change with it and not a moment later.
   */
  async move(
    from: string,
    to: string,
    author: CommitAuthor,
    opts: { relink?: (path: string) => boolean; see?: (path: string) => boolean; around?: (rename: () => void) => void } = {},
  ): Promise<NoteMeta & { relinked: string[]; notRelinked: string[] }> {
    const a = notePath(from);
    const b = notePath(to);
    const note = await this.read(a);
    const free = () => {
      // "ideas" to "Ideas" is the note itself on a Mac, but can be another one on Linux
      const itself = a.toLowerCase() === b.toLowerCase() && this.onDisk(a) === this.onDisk(b);
      if (!itself && existsSync(this.resolve(b))) throw new VaultError(`there's already a note at ${b}`, 409);
    };
    free();
    const all = this.list(opts.see);
    const stored = (all.find((n) => n.path === a) ?? all.find((n) => n.path.toLowerCase() === a.toLowerCase()))?.path ?? a;
    const movedAll = all.map((n) => (n.path === stored ? { path: b, title: parseNote(b, note.content).title } : n));
    const before = linkResolver(all);
    const after = linkResolver(movedAll);
    // the same by file name and path only: a link that found the note by its name must still find it by name
    const beforeByName = linkResolver(all.map((n) => n.path));
    const afterByName = linkResolver(movedAll.map((n) => n.path));
    const needsRelink = (target: string, src: string, srcAfter: string) =>
      before(target, src) === stored && (beforeByName(target, src) === stored ? afterByName(target, srcAfter) : after(target, srcAfter)) !== b;
    // a link written as a path gets the new path; a name gets the new name, unless another note has it too
    const name = basename(b);
    const nameTaken = movedAll.some((n) => n.path !== b && normalizeTarget(basename(n.path)) === normalizeTarget(name));
    const newTarget = (target: string) => (!target.includes("/") && !nameTaken ? name : b.replace(/\.md$/i, ""));
    const relinkIn = (content: string, src: string, srcAfter: string) => rewriteLinks(content, (t) => (needsRelink(t, src, srcAfter) ? newTarget(t) : null));

    const linking = all.filter((n) => n.path !== stored && n.links.some((t) => needsRelink(t, n.path, n.path))).map((n) => n.path);
    const may = (p: string) => !opts.relink || opts.relink(p);
    return this.saving([a, b, ...linking.filter(may)], async () => {
      await fs.mkdir(path.dirname(this.resolve(b)), { recursive: true });
      free(); // somebody else may have taken the name meanwhile
      let there = false;
      const rename = () => {
        renameSync(this.resolve(a), this.resolve(b));
        there = true;
      };
      try {
        if (opts.around) opts.around(rename);
        else rename();
      } catch (e) {
        // what has to change with it couldn't be saved
        if (there) renameSync(this.resolve(b), this.resolve(a));
        throw e;
      }
      // links are changed in what a note says by now, reading and writing it in one go: somebody may have added to it
      const relink = (p: string, was: string) => {
        const text = readFileSync(this.resolve(p), "utf8");
        const content = relinkIn(text, was, p);
        try {
          if (content !== text) writeFileSync(this.resolve(p), content, "utf8");
        } catch (e) {
          // a full disk can leave it cut short
          if (this.has(p) && readFileSync(this.resolve(p), "utf8") !== text) writeFileSync(this.resolve(p), text, "utf8");
          throw e;
        }
        return { path: p, content, changed: content !== text };
      };
      let moved = note.content;
      try {
        moved = relink(b, stored).content;
      } catch {
        // its links to itself stay as they were: the note has moved all the same
      }
      const edits: { path: string; content: string }[] = [];
      const notRelinked: string[] = [];
      for (const p of linking) {
        if (!may(p)) notRelinked.push(p);
        else if (this.has(p))
          try {
            const { changed, ...edit } = relink(p, p);
            if (changed) edits.push(edit);
          } catch {
            notRelinked.push(p); // it can't be read or saved: the note has moved all the same
          }
      }
      const now = Date.now();
      this.unindex(stored);
      const meta = this.indexNote(b, moved, now);
      for (const e of edits) this.indexNote(e.path, e.content, now);
      const relinked = edits.map((e) => e.path);
      await this.commit([stored, b, ...relinked], author, `Move ${a} -> ${b}${relinked.length ? ` and update links in ${relinked.length} note${relinked.length === 1 ? "" : "s"}` : ""}`);
      return { ...meta, relinked, notRelinked };
    });
  }

  /** All notes, optionally only those `allow` accepts (used to apply access rules). */
  list(allow?: (path: string) => boolean): NoteMeta[] {
    const rows = this.db.prepare("SELECT path, title, tags, updated_at FROM vault_notes ORDER BY path").all() as Row[];
    const linkRows = this.db.prepare("SELECT src, target FROM vault_links").all() as { src: string; target: string }[];
    const links = new Map<string, string[]>();
    for (const l of linkRows) links.set(l.src, [...(links.get(l.src) ?? []), l.target]);
    return rows
      .filter((r) => !allow || allow(r.path))
      .map((r) => ({ path: r.path, title: r.title, tags: JSON.parse(r.tags), links: links.get(r.path) ?? [], updatedAt: r.updated_at }));
  }

  /** Notes `allow` accepts whose [[links]] land on `rel` (resolved the way linkResolver does, among those notes). */
  backlinks(rel: string, allow?: (path: string) => boolean): string[] {
    const p = notePath(rel).toLowerCase();
    const resolve = linkResolver(this.list((q) => q.toLowerCase() === p || !allow || allow(q)));
    const rows = this.db.prepare("SELECT src, target FROM vault_links ORDER BY src").all() as { src: string; target: string }[];
    const out = new Set<string>();
    for (const r of rows) if (r.src.toLowerCase() !== p && (!allow || allow(r.src)) && resolve(r.target, r.src)?.toLowerCase() === p) out.add(r.src);
    return [...out];
  }

  /**
   * Where a note's [[links]] go: each target with the note it resolves to among the notes `allow`
   * accepts, or null when there's no such note yet (or none the caller may see). Attachments are left out.
   */
  linksOut(rel: string, allow?: (path: string) => boolean): { target: string; path: string | null }[] {
    const p = notePath(rel).toLowerCase();
    const resolve = linkResolver(this.list(allow));
    const rows = this.db.prepare("SELECT src, target FROM vault_links").all() as { src: string; target: string }[];
    return rows.filter((r) => r.src.toLowerCase() === p && !isAttachment(r.target)).map((r) => ({ target: r.target, path: resolve(r.target, r.src) }));
  }

  /**
   * Obsidian's "Linked mentions" and "Unlinked mentions" for a note, among the notes `allow`
   * accepts. `linked`: notes whose [[links]] land on it (resolved as backlinks does), with the lines
   * holding those links. `unlinked`: up to 20 other notes whose text names it (its title or file
   * name, as whole words, outside code and existing links) without linking it.
   */
  async mentions(rel: string, allow?: (path: string) => boolean): Promise<{ linked: Mention[]; unlinked: Mention[] }> {
    const p = notePath(rel);
    const lower = p.toLowerCase();
    const notes = this.list((q) => q.toLowerCase() === lower || !allow || allow(q));
    const target = notes.find((n) => n.path.toLowerCase() === lower);
    if (!target) throw new VaultError("note not found", 404);
    const resolve = linkResolver(notes);
    const others = notes.filter((n) => n.path !== target.path);

    const linked: Mention[] = [];
    const linkers = new Set<string>();
    for (const n of others) {
      if (!n.links.some((t) => resolve(t, n.path) === target.path)) continue;
      linkers.add(n.path);
      const body = await this.bodyOf(n.path);
      if (body === null) continue;
      const masked = maskCode(body);
      const spans: [number, number][] = [];
      for (const m of masked.matchAll(WIKILINK)) if (resolve(m[1], n.path) === target.path) spans.push([m.index!, m[0].length]);
      linked.push({ path: n.path, title: n.title, snippets: snippetsAt(body, spans) });
    }

    const names = linkNames(target.path, target.title);
    const unlinked: (Mention & { hits: number })[] = [];
    if (names.length) {
      const patterns = names.map(namePattern);
      const candidates = this.ftsCandidates(names);
      for (const n of others) {
        if (linkers.has(n.path) || isMachinery(n.path) || (candidates && !candidates.has(n.path))) continue;
        const body = await this.bodyOf(n.path);
        if (body === null) continue;
        const spans = findNames(maskForMentions(body), patterns);
        if (spans.length) unlinked.push({ path: n.path, title: n.title, snippets: snippetsAt(body, spans), hits: spans.length });
      }
    }
    unlinked.sort((a, b) => b.hits - a.hits || a.path.localeCompare(b.path));
    // by the rules there are now that they're read
    const still = (m: Mention) => !allow || allow(m.path);
    return { linked: linked.filter(still), unlinked: unlinked.filter(still).slice(0, MENTION_NOTES).map(({ hits: _, ...m }) => m) };
  }

  /**
   * Turn the first unlinked mention of `target`'s name in the note at `rel` into a [[link]]
   * (outside front matter, code and existing links). The text stays as written: [[Name]] when it
   * is the target's file name or title and links there as typed, else [[shortest link|text]].
   * Throws 409 when there is no such mention. `see`: as in move().
   */
  async linkMention(rel: string, target: string, author: CommitAuthor, see?: (path: string) => boolean, opts: SaveChecks = {}): Promise<NoteMeta> {
    const p = notePath(rel);
    for (;;) {
      const saved = await this.linkOnce(p, target, author, see, opts).catch(unlessChanged);
      if (saved) return saved;
    }
  }

  private async linkOnce(p: string, target: string, author: CommitAuthor, see: ((path: string) => boolean) | undefined, opts: SaveChecks): Promise<NoteMeta> {
    const all = this.list(see);
    const to = all.find((n) => n.path.toLowerCase() === notePath(target).toLowerCase());
    if (!to) throw new VaultError("note not found", 404);
    if (to.path.toLowerCase() === p.toLowerCase()) throw new VaultError("a note can't link to itself", 400);
    const note = await this.read(p);
    const fm = note.content.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/)?.[0].length ?? 0;
    const body = note.content.slice(fm);
    const spans = findNames(maskForMentions(body), linkNames(to.path, to.title).map(namePattern));
    if (!spans.length) throw new VaultError(`no unlinked mention of "${to.title}" in ${p}`, 409);
    const [at, len] = spans[0];
    const text = body.slice(at, at + len);
    // the shortest link that lands there: the file name, or the path when another note has the same name
    const resolve = linkResolver(all);
    const name = basename(to.path);
    const link = resolve(name, p) === to.path ? name : to.path.replace(/\.md$/i, "");
    const named = [name, to.title].some((n) => linkKey(n) === linkKey(text));
    const wiki = named && resolve(text, p) === to.path && !/[[\]|#^]/.test(text) ? `[[${text}]]` : `[[${link}|${text}]]`;
    const content = note.content.slice(0, fm + at) + wiki + note.content.slice(fm + at + len);
    // by the words in the note, not the title of the other one: whoever reads this note may not know that
    return this.write(p, content, author, `Make "${text}" a link`, { ...opts, was: note });
  }

  /** A note's text without its front matter, or null when it can't be read. */
  private async bodyOf(p: string): Promise<string | null> {
    const note = await this.read(p).catch(() => null);
    return note ? note.content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "") : null;
  }

  /** Notes whose text holds any of these names as a phrase (a cheap first pass before reading notes), or null to read them all. */
  private ftsCandidates(names: string[]): Set<string> | null {
    const out = new Set<string>();
    const stmt = this.db.prepare("SELECT path FROM vault_fts WHERE vault_fts MATCH ?");
    for (const n of names) {
      const words = n.replace(/[^\p{L}\p{N}]+/gu, " ").trim();
      if (!words) return null;
      try {
        for (const r of stmt.all(`body : "${words}"`) as { path: string }[]) out.add(r.path);
      } catch {
        return null;
      }
    }
    return out;
  }

  /** Notes whose front matter says `type: <type>`, newest first. */
  ofType(type: string, allow?: (path: string) => boolean): NoteMeta[] {
    const rows = this.db.prepare("SELECT path, title, tags, updated_at FROM vault_notes WHERE type = ? ORDER BY updated_at DESC").all(type.toLowerCase()) as Row[];
    return rows.filter((r) => !allow || allow(r.path)).map((r) => ({ path: r.path, title: r.title, tags: JSON.parse(r.tags), links: [], updatedAt: r.updated_at }));
  }

  /**
   * The link graph of the notes `allow` accepts: a node per note and an edge per resolved
   * [[link]] between two of them. Links resolve among those notes only, the way the Memory page
   * does, so a hidden note never shows up; links that resolve to nothing become ghost nodes.
   * Skills and souls run agents rather than hold knowledge, so they stay out.
   */
  graph(allow?: (path: string) => boolean): VaultGraph {
    const rows = (this.db.prepare("SELECT path, title, tags, updated_at, type FROM vault_notes ORDER BY path").all() as (Row & { type: string | null })[]).filter((r) => !isMachinery(r.path) && (!allow || allow(r.path)));
    const paths = rows.map((r) => r.path);
    const resolveIn = linkResolver(rows);
    const linkRows = this.db.prepare("SELECT src, target FROM vault_links").all() as { src: string; target: string }[];
    const visible = new Set(paths);
    const edges = new Map<string, GraphEdge>();
    const ghosts = new Map<string, GraphNode>();
    for (const l of linkRows) {
      if (!visible.has(l.src)) continue;
      // attachments (![[photo.png]]) aren't notes
      if (isAttachment(l.target)) continue;
      let to = resolveIn(l.target, l.src);
      if (!to) {
        to = `ghost:${l.target}`;
        if (!ghosts.has(to)) ghosts.set(to, { id: to, path: null, title: l.target.split("/").pop()!, kind: "ghost", type: null, tags: [], updatedAt: null, links: 0, inbound: 0 });
      }
      if (to !== l.src) edges.set(`${l.src}\n${to}`, { source: l.src, target: to });
    }
    const nodes: GraphNode[] = rows.map((r) => ({ id: r.path, path: r.path, title: r.title, kind: folderKind(r.path), type: r.type, tags: JSON.parse(r.tags), updatedAt: r.updated_at, links: 0, inbound: 0 }));
    const byId = new Map([...nodes, ...ghosts.values()].map((n) => [n.id, n]));
    const neighbours = new Map<string, Set<string>>();
    const near = (a: string, b: string) => neighbours.set(a, (neighbours.get(a) ?? new Set()).add(b));
    for (const e of edges.values()) {
      near(e.source, e.target);
      near(e.target, e.source);
      byId.get(e.target)!.inbound++;
    }
    for (const [id, set] of neighbours) byId.get(id)!.links = set.size;
    return { nodes: [...nodes, ...ghosts.values()], edges: [...edges.values()] };
  }

  /** Resolve a wikilink target to a note path (see linkResolver), preferring the linking note's scope. */
  resolveLink(target: string, fromPath?: string, allow?: (path: string) => boolean): string | null {
    return linkResolver(this.list(allow))(target, fromPath);
  }

  /**
   * Full-text search. "all" needs every word (a search box); "any" ranks notes by how well they
   * match any of the meaningful words (finding memory related to a message).
   */
  search(query: string, allow?: (path: string) => boolean, limit = 20, mode: "all" | "any" = "all"): SearchHit[] {
    // a search box takes Obsidian's operators: tag:#x, path:shared/projects, file:name, "a phrase"
    const ops = mode === "all" ? parseSearch(query) : null;
    const only = ops ? this.searchFilter(ops) : null;
    const ok = (p: string) => (!allow || allow(p)) && (!only || only(p));
    const q = ops ? [toFtsQuery(ops.words.join(" ")), ...ops.phrases.map((p) => `"${p}"`)].filter(Boolean).join(" ") : toFtsQuery(query, mode);
    if (!q) {
      if (!only) return [];
      // only operators: the newest notes that pass them
      const rows = this.db.prepare("SELECT n.path, n.title, substr(f.body, 1, 400) AS body FROM vault_notes n LEFT JOIN vault_fts f ON f.path = n.path ORDER BY n.updated_at DESC").all() as { path: string; title: string; body: string | null }[];
      return rows
        .filter((r) => ok(r.path))
        .slice(0, limit)
        .map((r) => ({ path: r.path, title: r.title, snippet: snippetOf(r.body ?? "") }));
    }
    const page = 100;
    const stmt = this.db.prepare(`SELECT path, title, snippet(vault_fts, 2, '**', '**', '…', 12) AS snippet FROM vault_fts WHERE vault_fts MATCH ? ORDER BY rank LIMIT ? OFFSET ?`);
    // filter page by page so notes the caller can't read never crowd out ones it can
    const out: SearchHit[] = [];
    for (let offset = 0; out.length < limit; offset += page) {
      const rows = stmt.all(q, page, offset) as SearchHit[];
      for (const r of rows) if (ok(r.path) && out.push(r) >= limit) break;
      if (rows.length < page) break;
    }
    return out;
  }

  /** The tag:, path: and file: parts of a search as one check, or null when there are none. */
  private searchFilter(ops: SearchQuery): ((path: string) => boolean) | null {
    if (!ops.tags.length && !ops.paths.length && !ops.files.length) return null;
    const tags = new Map<string, string[]>();
    if (ops.tags.length) {
      for (const r of this.db.prepare("SELECT path, tags FROM vault_notes").all() as { path: string; tags: string }[]) tags.set(r.path, (JSON.parse(r.tags) as string[]).map((t) => t.toLowerCase()));
    }
    return (p) =>
      // tag:#work also finds #work/acme, as in Obsidian
      ops.tags.every((t) => (tags.get(p) ?? []).some((have) => have === t || have.startsWith(t + "/"))) &&
      ops.paths.every((x) => p.toLowerCase().includes(x)) &&
      ops.files.every((f) => linkKey(basename(p)).includes(f));
  }

  /** A note's saves, newest first. `allow`: the names the reader may open; what a note was before it had such a name stays out, and so does what else was in a commit. */
  async history(rel: string, limit = 50, allow?: (path: string) => boolean): Promise<HistoryEntry[]> {
    const saves = await this.trail(rel, limit, allow);
    const whole = allow && saves.length ? await this.log(["--no-walk", "--no-renames", ...saves.map((s) => s.hash)]) : [];
    const open = new Set(whole.filter(telling(allow)).map((c) => c.hash));
    return saves.map(({ path: then, did, ...save }) => (!allow || open.has(save.hash) ? save : { ...save, message: `${did} ${then}` }));
  }

  /**
   * A note's commits, each with the name it had then. They're the ones git's --follow finds, up to where that goes
   * on from a new note into another one that reads alike. `alone`: nor into one that had its name, and was gone before
   * this one was made.
   */
  private async trail(rel: string, limit: number, allow?: (path: string) => boolean, alone = false): Promise<(HistoryEntry & { path: string; did: string })[]> {
    let name = notePath(rel);
    this.resolve(name);
    const out: (HistoryEntry & { path: string; did: string })[] = [];
    for (let from = "HEAD"; from && out.length < limit; ) {
      const saves = await this.log([`-n${limit - out.length}`, "--follow", from, "--", name]);
      from = "";
      for (const { files, ...save } of saves) {
        const here = files.find((f) => f.path === name);
        if (!here) continue; // in a folder that once had the note's name
        out.push({ ...save, path: name, did: here.from || here.status === "A" ? "Add" : here.status === "D" ? "Delete" : "Update" });
        if (alone && here.status === "A") return out;
        let older = here.from;
        // it reads like one that is still there: another note, unless the name is the same but for capitals (on a Mac
        // git goes on having "école" beside "École")
        if (here.status === "C" && older!.toUpperCase() !== name.toUpperCase() && existsSync(path.join(this.root, older!))) {
          // so this is a new one, or it was moved and changed at once
          older = (await this.log(["-n1", "-M", save.hash]))[0].files.find((f) => f.path === name)?.from;
          if (!older) return out;
          from = `${save.hash}^@`;
        }
        if (older && allow && !allow(older)) return out;
        name = older ?? name;
        if (from) break;
      }
    }
    return out;
  }

  /**
   * Whose names these were before (names git has versions of): whether any version kept under them is of another note
   * than the one at `rel`, and which had them last.
   */
  async hadName(names: string[], rel: string): Promise<NameBefore> {
    if (!names.length) return { others: false, last: "nobody" };
    const trail = await this.trail(rel, 1_000_000, undefined, true);
    // by commit and name: one commit can hold two notes, such as a renamed one and another that links to it
    const own = new Set(trail.flatMap((save, i) => [save.path, trail[i + 1]?.path].map((name) => `${save.hash} ${name}`)));
    // all of them: where two computers' notes were joined, git leaves out one side
    const saves = await this.log(["--full-history", "--no-merges", "--no-renames", "--", ...names]);
    const ours = saves.map((save) => save.files.every((f) => own.has(`${save.hash} ${f.path}`)));
    // the save that gave it the name it has now: after a third name in between, the one before that says nothing any more
    const came = trail.find((_, i) => trail[i + 1] && trail[i + 1].path.toUpperCase() !== rel.toUpperCase());
    // none: it only came in with a merge
    const others = !ours.length || ours.includes(false);
    return came && ours[0] && saves[0].hash === came.hash ? { others, last: "itself", elsewhere: !came.message.startsWith("Move ") } : { others, last: "another" };
  }

  /** Commits, newest first, with the files in each. They're told apart by NULs, the one thing no name and no message can hold. */
  private async log(args: string[]): Promise<(HistoryEntry & { files: { status: string; path: string; from?: string }[] })[]> {
    // the owner's Git may be set to say who signed a commit, in between them
    const parts = (await this.git(["-c", "log.showSignature=false", "log", "-z", "--name-status", "--format=%x00%x00%H%x00%an%x00%aI%x00%s", ...args])).stdout.split("\0");
    const out: (HistoryEntry & { files: { status: string; path: string; from?: string }[] })[] = [];
    // two empty parts, the commit's four, then a status and a name (two for a rename or a copy) per file
    for (let i = 2; i + 3 < parts.length; i += 2) {
      const [hash, author, date, message] = parts.slice(i, i + 4);
      const files: { status: string; path: string; from?: string }[] = [];
      for (i += 4; parts[i]; i++) {
        const status = parts[i].trim()[0];
        const from = /[RC]/.test(status) ? { from: parts[++i] } : {};
        files.push({ status, path: parts[++i], ...from });
      }
      out.push({ hash, author: this.credit(hash, author), date, message: message.replace(/[\0-\x1f\x7f]+/g, " "), files });
    }
    return out;
  }

  /** Who last changed each line of a note. */
  async blame(rel: string): Promise<BlameBlock[]> {
    const p = notePath(rel);
    this.resolve(p);
    let stdout: string;
    try {
      ({ stdout } = await this.git(["blame", "--line-porcelain", "--", p]));
    } catch {
      return [];
    }
    const blocks: BlameBlock[] = [];
    let cur: { hash: string; author: string; time: number } = { hash: "", author: "", time: 0 };
    for (const line of stdout.split("\n")) {
      const head = line.match(/^([0-9a-f]{40}) \d+ \d+/);
      if (head) cur = { hash: head[1], author: "", time: 0 };
      else if (line.startsWith("author ")) cur.author = line.slice(7);
      else if (line.startsWith("author-time ")) cur.time = Number(line.slice(12));
      else if (line.startsWith("\t")) {
        const last = blocks[blocks.length - 1];
        if (last?.hash === cur.hash) last.lines.push(line.slice(1));
        else blocks.push({ hash: cur.hash, author: this.credit(cur.hash, cur.author), date: new Date(cur.time * 1000).toISOString(), lines: [line.slice(1)] });
      }
    }
    return blocks;
  }

  /** Recent commits across the vault, newest first, with the notes each one touched. */
  async changes(limit = 100, opts: { since?: Date; allow?: (path: string) => boolean } = {}): Promise<Change[]> {
    const told = telling(opts.allow);
    const since = opts.since && !Number.isNaN(opts.since.getTime()) ? [`--since=${opts.since.toISOString()}`] : [];
    const kinds: Record<string, Change["files"][number]["change"]> = { A: "added", M: "modified", D: "deleted", R: "renamed" };
    return (await this.log([`-n${limit}`, ...since, "-M"]))
      .map((c) => ({ ...c, open: told(c), files: c.files.filter((f) => isNote(f.path)).map((f) => ({ path: f.path, change: kinds[f.status] ?? "modified", ...(f.from ? { from: f.from } : {}) })) }))
      // git reads some dates loosely (or not at all, far in the future): check again
      .filter((c) => !since.length || Date.parse(c.date) >= opts.since!.getTime());
  }

  /** A note's text as it was in one of its commits, by the name it had then. `allow`: as in history(). */
  async readAt(rel: string, hash: string, allow?: (path: string) => boolean): Promise<string> {
    const p = notePath(rel);
    this.resolve(p);
    if (!/^[0-9a-f]{7,40}$/.test(hash)) throw new VaultError("invalid revision", 400);
    let then: string | undefined;
    // first among as many as history() shows: a note can have thousands, and those take a second
    for (const many of [50, 1000]) then ??= (await this.trail(p, many, allow)).find((c) => c.hash.startsWith(hash))?.path;
    // a commit's, never a folder's: with that hash "Diary.md" would be the one in there
    const { stdout } = await this.git(["cat-file", "blob", `${hash}^{commit}:${then ?? p}`]).catch((e) => {
      throw typeof (e as { code?: unknown }).code === "number" ? new VaultError("This note has no version from then.", 404) : e;
    });
    return stdout;
  }

  /**
   * Rebuild the index from disk (e.g. after edits made in Obsidian or a git pull). `alone`: the
   * vault is only being opened, so nothing else reads or saves notes meanwhile, and notes go into
   * the index a batch per commit instead of a commit each (most of the time opening a big vault took).
   */
  async reindex(alone = false): Promise<number> {
    this.everCache = undefined; // the history may be another one now
    // by the names git uses, as every later change is: on a Mac it joins accents the disk has apart
    const files = (await walk(this.root)).map((f) => {
      const joined = f.normalize("NFC");
      return joined !== f && this.onDisk(joined) === f ? joined : f;
    });
    this.db.transaction(() => {
      this.db.exec("DELETE FROM vault_notes; DELETE FROM vault_links; DELETE FROM vault_fts;");
    })();
    const batch: [string, string, number][] = [];
    let size = 0;
    const flush = this.db.transaction(() => {
      for (const [f, raw, at] of batch.splice(0)) this.indexNote(f, raw, at);
      size = 0;
    });
    try {
      for (const f of files) {
        const abs = path.join(this.root, f);
        const [raw, stat] = await Promise.all([fs.readFile(abs, "utf8"), fs.stat(abs)]);
        if (!alone) {
          this.indexNote(f, raw, stat.mtimeMs);
          continue;
        }
        batch.push([f, raw, stat.mtimeMs]);
        size += raw.length;
        if (batch.length >= 200 || size > 4_000_000) flush();
      }
    } finally {
      // what was read before a file failed is indexed all the same
      if (batch.length) flush();
    }
    this.indexedHead = await this.head();
    return files.length;
  }

  /**
   * Pick up changes made outside Bubble AI (Obsidian, another editor, a git pull on this machine):
   * commit them to git as `author`, then re-index just the notes that changed. Returns how many
   * notes changed. Notes Bubble AI is saving this moment are left to the save.
   */
  syncFromDisk(author: CommitAuthor = OUTSIDE_AUTHOR, message = "Edited in Obsidian"): Promise<number> {
    return this.serial(() => this.syncNow(author, message));
  }

  private async syncNow(author: CommitAuthor, message: string): Promise<number> {
    const dirty = (await this.dirtyPaths()).filter((p) => !isHiddenPath(p) && !this.pending.has(p));
    if (dirty.length) {
      for (let i = 0; i < dirty.length; i += 200) await this.git(["add", "-A", "--", ...dirty.slice(i, i + 200)]);
      await this.commitStaged(author, message, undefined, false);
    }
    const head = await this.head();
    if (head === this.indexedHead) return 0;
    let changed: string[] | null = null;
    if (head && this.indexedHead) {
      try {
        changed = await this.changedPaths(this.indexedHead, head);
      } catch {} // history was rewritten
    }
    if (!changed) return this.reindex();
    this.indexedHead = head;
    return this.reindexPaths(changed);
  }

  /** Files git sees as changed or new in the working folder. */
  private async dirtyPaths(): Promise<string[]> {
    const { stdout } = await this.git(["status", "--porcelain=v1", "-z", "--no-renames", "-uall"]);
    return stdout
      .split("\0")
      .filter((e) => e.length > 3)
      .map((e) => e.slice(3));
  }

  private async changedPaths(from: string, to: string): Promise<string[]> {
    const { stdout } = await this.git(["diff", "--name-only", "-z", "--no-renames", from, to]);
    return stdout.split("\0").filter(Boolean);
  }

  /** Bring the index in line with these paths on disk. Returns how many notes that touched. */
  private async reindexPaths(paths: string[]): Promise<number> {
    let n = 0;
    for (const p of paths) {
      if (isHiddenPath(p) || !p.toLowerCase().endsWith(".md")) continue;
      n++;
      try {
        const abs = path.join(this.root, p);
        const stat = await fs.lstat(abs);
        if (!stat.isFile()) throw new Error("not a file");
        this.indexNote(p, await fs.readFile(abs, "utf8"), stat.mtimeMs);
      } catch {
        this.unindex(p);
      }
    }
    return n;
  }

  /**
   * Keep watching the folder so edits made in Obsidian show up: a file watcher (with a quiet
   * moment before acting, since editors save in bursts) plus a slow timer in case the watcher
   * misses something. Returns a function that stops it.
   */
  watch(opts: { intervalMs?: number; debounceMs?: number; onChange?: (notes: number) => void } = {}): () => void {
    let timer: NodeJS.Timeout | undefined;
    let stopped = false;
    const run = () => {
      if (stopped) return;
      this.syncFromDisk()
        .then((n) => n && !stopped && opts.onChange?.(n))
        .catch(() => undefined);
    };
    const soon = () => {
      clearTimeout(timer);
      timer = setTimeout(run, opts.debounceMs ?? 1000);
    };
    let watcher: FSWatcher | undefined;
    try {
      watcher = watchDir(this.root, { recursive: true }, (_event, name) => {
        if (!name || !isHiddenPath(name.toString())) soon();
      });
      watcher.on("error", () => undefined);
    } catch {} // not supported here: the timer still catches everything
    const poll = setInterval(run, opts.intervalMs ?? 30_000);
    poll.unref();
    // saves made through Bubble AI are indexed as they happen, so the disk sync never counts them:
    // say so here too, or open apps keep showing the old notes (the memory count went stale)
    let savedTimer: NodeJS.Timeout | undefined;
    const onSaved = () => {
      clearTimeout(savedTimer);
      savedTimer = setTimeout(() => !stopped && opts.onChange?.(1), opts.debounceMs ?? 1000);
    };
    this.saved.add(onSaved);
    return () => {
      stopped = true;
      this.saved.delete(onSaved);
      clearTimeout(savedTimer);
      clearTimeout(timer);
      clearInterval(poll);
      watcher?.close();
    };
  }

  /** Mark commits as made by someone (pushes from Obsidian carry the person's own git name; Activity shows who they are in Bubble AI). */
  attribute(hashes: string[], name: string) {
    const ins = this.db.prepare("INSERT OR REPLACE INTO vault_authors (hash, name) VALUES (?, ?)");
    this.db.transaction(() => hashes.forEach((h) => ins.run(h, name)))();
    for (const h of hashes) this.authored.set(h, name);
  }

  private credit(hash: string, author: string): string {
    const known = this.authored.get(hash);
    if (known) return known;
    const row = this.db.prepare("SELECT name FROM vault_authors WHERE hash = ?").get(hash) as { name: string } | undefined;
    if (row) this.authored.set(hash, row.name);
    return row?.name ?? author;
  }

  /** The commit the vault is at, or null before the first commit. */
  async head(): Promise<string | null> {
    try {
      return (await this.git(["rev-parse", "--verify", "-q", "HEAD"])).stdout.trim() || null;
    } catch {
      return null;
    }
  }

  /** The branch the vault is on, or null when it's detached. */
  async branch(): Promise<string | null> {
    try {
      return (await this.git(["symbolic-ref", "--short", "-q", "HEAD"])).stdout.trim() || null;
    } catch {
      return null;
    }
  }

  /** Every path that has ever been in the vault's history, for deciding what a clone would reveal. */
  async pathsEver(): Promise<string[]> {
    const head = await this.git(["rev-parse", "--verify", "-q", "HEAD"]).then(
      (r) => r.stdout.trim(),
      (e) => {
        if ((e as { code?: unknown }).code === 1) return ""; // nothing was saved yet
        throw e; // git didn't answer, which doesn't mean that there never was a note
      },
    );
    if (!head) return [];
    if (this.everCache?.head !== head) {
      // -c: also what somebody added while joining two versions
      const names = (...range: string[]) => this.git(["log", "-c", "--name-only", "--no-renames", "-z", "--format=", ...range]).then((r) => r.stdout.split("\0").filter(Boolean));
      const { head: from, paths } = this.everCache ?? { head: "", paths: [] };
      // only what came since the last time, or a move in a long history would read all of it again
      const more = from ? await names(`${from}..${head}`).catch(() => null) : null;
      this.everCache = { head, paths: [...new Set(more ? [...paths, ...more] : await names())] };
    }
    return this.everCache.paths;
  }
  private everCache?: { head: string; paths: string[] };

  /** Where git keeps the vault's objects, so another repository can borrow them. */
  async objectsDir(): Promise<string> {
    return (await this.git(["rev-parse", "--path-format=absolute", "--git-path", "objects"])).stdout.trim();
  }

  /**
   * Run `fn` while nothing else changes the vault's git state (no other commits, merges or
   * syncs). Used to take in a push from another computer.
   */
  exclusive<T>(fn: (tx: VaultTx) => Promise<T>): Promise<T> {
    return this.serial(() =>
      fn({
        head: () => this.head(),
        branch: () => this.branch(),
        sync: () => this.syncNow(OUTSIDE_AUTHOR, "Edited in Obsidian"),
        adopt: (source, branch, from, to, who) => this.adopt(source, branch, from, to, who),
      }),
    );
  }

  /** Fast-forward the vault to commits fetched from `source` (the one given as `to`), index what changed and credit `who`. */
  private async adopt(source: string, branch: string, from: string, to: string, who: string): Promise<string[]> {
    if ((await this.head()) !== from) throw new VaultError("memory changed while receiving; pull and try again", 409);
    await this.git(["fetch", "-q", "--no-tags", source, `refs/heads/${branch}`]);
    try {
      await this.git(["merge", "--ff-only", "-q", to]);
    } catch {
      throw new VaultError("Bubble AI is saving changes to the same notes right now; try again in a moment", 409);
    }
    const paths = await this.changedPaths(from, to);
    const commits = (await this.git(["rev-list", `${from}..${to}`])).stdout.split("\n").filter(Boolean);
    this.attribute(commits, who);
    if (this.indexedHead === from) this.indexedHead = to;
    await this.reindexPaths(paths);
    return paths;
  }

  /** Mark notes as being saved by Bubble AI while `fn` runs. */
  private saving<T>(paths: string[], fn: () => Promise<T>): Promise<T> {
    return this.track(this.savingNow(paths, fn));
  }

  private async savingNow<T>(paths: string[], fn: () => Promise<T>): Promise<T> {
    for (const p of paths) this.pending.set(p, (this.pending.get(p) ?? 0) + 1);
    try {
      const result = await fn();
      for (const on of this.saved) on();
      return result;
    } finally {
      for (const p of paths) {
        const n = (this.pending.get(p) ?? 1) - 1;
        if (n > 0) this.pending.set(p, n);
        else this.pending.delete(p);
      }
    }
  }

  private indexNote(p: string, raw: string, updatedAt: number): NoteMeta {
    const parsed = parseNote(p, raw);
    const tx = this.db.transaction(() => {
      this.unindexRows(p);
      const type = typeof parsed.frontmatter.type === "string" ? parsed.frontmatter.type.trim().toLowerCase() || null : null;
      this.db.prepare("INSERT INTO vault_notes (path, title, tags, updated_at, type) VALUES (?, ?, ?, ?, ?)").run(p, parsed.title, JSON.stringify(parsed.tags), Math.round(updatedAt), type);
      const ins = this.db.prepare("INSERT INTO vault_links (src, target) VALUES (?, ?)");
      for (const l of parsed.links) ins.run(p, l);
      this.db.prepare("INSERT INTO vault_fts (path, title, body) VALUES (?, ?, ?)").run(p, parsed.title, parsed.body);
    });
    tx();
    return { path: p, title: parsed.title, tags: parsed.tags, links: parsed.links, updatedAt };
  }

  private unindex(p: string) {
    this.db.transaction(() => this.unindexRows(p))();
  }

  private unindexRows(p: string) {
    this.db.prepare("DELETE FROM vault_notes WHERE path = ?").run(p);
    this.db.prepare("DELETE FROM vault_links WHERE src = ?").run(p);
    this.db.prepare("DELETE FROM vault_fts WHERE path = ?").run(p);
  }

  private commit(paths: string[], author: CommitAuthor, message: string) {
    return this.serial(async () => {
      await this.git(["add", "-A", "--", ...paths]);
      await this.commitStaged(author, message, paths);
    });
  }

  private commitAll(author: CommitAuthor, message: string) {
    return this.serial(async () => {
      await this.git(["add", "-A"]);
      await this.commitStaged(author, message);
    });
  }

  /** Commit what's staged (only `paths`, when given). Does nothing when there's nothing to commit. `indexed`: the commit's notes are already in the index. */
  private async commitStaged(author: CommitAuthor, message: string, paths?: string[], indexed = true) {
    const { stdout } = await this.git(["status", "--porcelain", ...(paths ? ["--", ...paths] : [])]);
    if (!stdout.trim()) return;
    const before = await this.head();
    await this.git(["-c", "commit.gpgsign=false", "commit", "-q", "--no-verify", "-m", message, "--author", `${author.name} <${author.email}>`, ...(paths ? ["--", ...paths] : [])], author);
    // Bubble AI's own saves are already in the index; edits found on disk are not
    if (indexed && this.indexedHead === before) this.indexedHead = await this.head();
  }

  /** git operations must not interleave (index.lock). */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.gitQueue.then(fn, fn);
    this.gitQueue = next.catch(() => undefined);
    return next;
  }

  /**
   * Resolves once every save so far is in git and no git program works in the folder any more: for
   * stopping, and before the folder is moved or deleted (Windows refuses that while a program is in it).
   */
  async drain(): Promise<void> {
    for (let seen: unknown; seen !== this.gitQueue || this.busy.size; ) {
      seen = this.gitQueue;
      await Promise.allSettled([seen, ...this.busy]);
    }
  }

  private async track<T>(work: Promise<T>): Promise<T> {
    this.busy.add(work);
    try {
      return await work;
    } finally {
      this.busy.delete(work);
    }
  }

  private git(args: string[], author?: CommitAuthor) {
    return this.track(this.runGit(args, author));
  }

  private async runGit(args: string[], author?: CommitAuthor) {
    const who = author ?? { name: "Bubble AI", email: "wisp@localhost" };
    try {
      return await exec(programPath("git"), args, {
        cwd: this.root,
        maxBuffer: 32 * 1024 * 1024,
        // a path names one note here: without this Git takes "*" or "[a]" in it for a pattern, and answers for others too
        env: trustVaultGit({ ...process.env, GIT_LITERAL_PATHSPECS: "1", GIT_COMMITTER_NAME: who.name, GIT_COMMITTER_EMAIL: who.email, GIT_AUTHOR_NAME: who.name, GIT_AUTHOR_EMAIL: who.email }),
      });
    } catch (err) {
      // the vault keeps its notes in git: without it, say so instead of a stack trace
      if ((err as NodeJS.ErrnoException).code === "ENOENT") throw new Error("Bubble AI needs Git to keep its notes. Install it from git-scm.com, then start Bubble AI again.");
      // Apple's stand-in /usr/bin/git on a Mac without the command line tools (the desktop app brings its own Git instead)
      if (/xcrun: error|active developer (path|directory)/i.test(String((err as { stderr?: unknown }).stderr ?? ""))) throw new Error("Bubble AI needs Git to keep its notes. Install Apple's command line tools (run xcode-select --install) or Git from git-scm.com, then start Bubble AI again.");
      throw err;
    }
  }
}

/**
 * Git refuses a repository whose folder seems to belong to someone else ("dubious ownership"). On
 * Windows that happens to folders made by an app running as administrator, or on another drive,
 * and git then says "not in a git directory" for a vault it just made. Bubble AI only runs git in
 * its own vault folders, so it trusts them, for this command only (nothing is written to any config).
 */
export function trustVaultGit(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const n = Number(env.GIT_CONFIG_COUNT) || 0;
  return { ...env, GIT_CONFIG_COUNT: String(n + 1), [`GIT_CONFIG_KEY_${n}`]: "safe.directory", [`GIT_CONFIG_VALUE_${n}`]: "*" };
}

/** What a caller holding the vault exclusively may do. */
export interface VaultTx {
  head(): Promise<string | null>;
  branch(): Promise<string | null>;
  /** commit and index edits made outside Bubble AI first, so the vault is up to date */
  sync(): Promise<number>;
  adopt(source: string, branch: string, from: string, to: string, who: string): Promise<string[]>;
}

export class VaultError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}
/** A note was made or changed between reading it and saving it. */
export class ChangedMeanwhile extends VaultError {
  constructor(p: string) {
    super(`${p} has changed meanwhile. Read it, then save yours again.`, 409);
  }
}
/** For saves that are tried again with what's there by then. */
export const unlessChanged = (e: unknown): undefined => {
  if (!(e instanceof ChangedMeanwhile)) throw e;
};

type Row = { path: string; title: string; tags: string; updated_at: number };

/** The built-in top folders a note lives under, or "other" for folders people made. */
export type FolderKind = "people" | "agents" | "teams" | "groups" | "shared" | "other";
export interface GraphNode {
  /** the note's path, or "ghost:<target>" for a link to a note that doesn't exist (or that you can't see) */
  id: string;
  path: string | null;
  title: string;
  kind: FolderKind | "ghost";
  /** front matter `type:` (person, project, topic, decision, journal, reference), lowercased */
  type: string | null;
  tags: string[];
  updatedAt: number | null;
  /** how many notes it's linked with, either way */
  links: number;
  /** how many notes link to it */
  inbound: number;
}
export interface GraphEdge {
  source: string;
  target: string;
}
export interface VaultGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

const KINDS = new Set(["people", "agents", "teams", "groups", "shared"]);
export function folderKind(p: string): FolderKind {
  const top = p.split("/")[0]!.toLowerCase();
  return p.includes("/") && KINDS.has(top) ? (top as FolderKind) : "other";
}

/**
 * Obsidian-style link resolution among `notes` (paths, or notes with their titles), the way
 * people expect a [[link]] to land: the exact path, then a note with exactly that file name, then
 * the same with case, spaces, dashes and underscores ignored ([[Cloudflare Pages]] finds
 * `cloudflare-pages.md`; [[topics/cloudflare pages]] finds `shared/topics/cloudflare-pages.md`),
 * then a note with that title. Among several, one in the linking note's own scope (`shared/`, or
 * `agents/<id>/`, `people/<id>/`…) wins.
 */
export function linkResolver(notes: (string | { path: string; title?: string })[]): (target: string, from?: string | null) => string | null {
  const exact = new Map<string, string>();
  const loose = new Map<string, string>();
  const byName = new Map<string, string[]>();
  const byLooseName = new Map<string, string[]>();
  const byTitle = new Map<string, string[]>();
  const add = (m: Map<string, string[]>, k: string, p: string) => m.set(k, [...(m.get(k) ?? []), p]);
  const all: string[] = [];
  for (const n of notes) {
    const p = typeof n === "string" ? n : n.path;
    all.push(p);
    exact.set(normalizeTarget(p), p);
    if (!loose.has(linkKey(p))) loose.set(linkKey(p), p);
    add(byName, normalizeTarget(basename(p)), p);
    add(byLooseName, linkKey(basename(p)), p);
    const title = typeof n === "string" ? "" : (n.title ?? "");
    if (title.trim()) add(byTitle, linkKey(title), p);
  }
  return (target, from) => {
    const t = normalizeTarget(target);
    if (!t) return null;
    const hit = exact.get(t);
    if (hit) return hit;
    const scope = from?.split("/").slice(0, from.startsWith("shared/") ? 1 : 2).join("/");
    const pick = (named: string[] | undefined) => (named?.length ? (scope && named.find((p) => p.startsWith(scope + "/"))) || named[0] : null);
    const k = linkKey(t);
    if (t.includes("/")) {
      // a partial path ([[topics/cloudflare-pages]]) ends a full one
      return pick(all.filter((p) => normalizeTarget(p).endsWith("/" + t))) ?? loose.get(k) ?? pick(all.filter((p) => linkKey(p).endsWith("/" + k)));
    }
    return pick(byName.get(t)) ?? pick(byLooseName.get(k)) ?? pick(byTitle.get(k));
  };
}

/** A note that mentions another one, with up to three lines showing where. */
export interface Mention {
  path: string;
  title: string;
  snippets: string[];
}

/** At most this many notes are listed under unlinked mentions, with this many lines each, each about this long. */
const MENTION_NOTES = 20;
const MENTION_LINES = 3;
const SNIPPET_CHARS = 160;

const WIKILINK = /!?\[\[([^[\]|#\n]+)(?:#[^\]|\n]*)?(?:\|[^\]\n]*)?\]\]/g;
const blank = (m: string) => m.replace(/[^\n]/g, " ");

/** The text with code blanked out, so offsets still line up with the original. */
function maskCode(text: string): string {
  return text.replace(/```[\s\S]*?```|`[^`\n]*`/g, blank);
}

/** The text with everything that can't become a [[link]] blanked out: code, links of either kind, web addresses and #tags. */
function maskForMentions(text: string): string {
  return maskCode(text)
    .replace(/!?\[\[[^\]\n]*\]\]/g, blank)
    .replace(/!?\[[^\]\n]*\]\([^)\n]*\)/g, blank)
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, blank)
    .replace(/(^|\s)(#[\w/-]+)/g, (_m, pre: string, tag: string) => pre + blank(tag));
}

/** A note's name as whole words, any case, with spaces, dashes or underscores between them (as `mentions` matches). */
function namePattern(name: string): RegExp {
  const words = name
    .split(" ")
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("[ \\t_-]+");
  return new RegExp(`(?<![\\p{L}\\p{N}])${words}(?![\\p{L}\\p{N}])`, "giu");
}

/** Where any of the names appear, in order, as [offset, length]; the longest wins where two start together, and none overlap. */
function findNames(text: string, patterns: RegExp[]): [number, number][] {
  const hits: [number, number][] = [];
  for (const re of patterns) for (const m of text.matchAll(re)) hits.push([m.index!, m[0].length]);
  hits.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const out: [number, number][] = [];
  for (const h of hits) if (!out.length || h[0] >= out[out.length - 1][0] + out[out.length - 1][1]) out.push(h);
  return out;
}

/** The lines holding these spans (one snippet per line, at most three), each cut to about 160 characters around the span. */
function snippetsAt(text: string, spans: [number, number][]): string[] {
  const out: string[] = [];
  const seen = new Set<number>();
  for (const [at, len] of spans) {
    const start = text.lastIndexOf("\n", at - 1) + 1;
    if (seen.has(start)) continue;
    seen.add(start);
    const end = text.indexOf("\n", at) === -1 ? text.length : text.indexOf("\n", at);
    const line = text.slice(start, end).replace(/\r$/, "");
    if (line.length <= SNIPPET_CHARS) out.push(line.trim());
    else {
      const centre = at - start + len / 2;
      const to = Math.min(line.length, Math.max(0, Math.round(centre - SNIPPET_CHARS / 2)) + SNIPPET_CHARS);
      const from = Math.max(0, to - SNIPPET_CHARS);
      out.push(`${from > 0 ? "…" : ""}${line.slice(from, to).trim()}${to < line.length ? "…" : ""}`);
    }
    if (out.length >= MENTION_LINES) break;
  }
  return out;
}

/** A link to a picture, file or canvas (![[photo.png]]) rather than a note. */
const isAttachment = (target: string) => /\.(png|jpe?g|gif|svg|webp|pdf|mp[34]|mov|wav|canvas)$/i.test(target);

/** Notes that run agents rather than hold knowledge (skills, souls): never suggested as links or merges. */
const isMachinery = (p: string) => /(^|\/)skills\/[^/]+\/SKILL\.md$/i.test(p) || /(^|\/)SOUL\.md$/i.test(p);

/** A note's vault path: forward slashes, no leading slash, ending in .md. */
export function notePath(rel: string): string {
  const clean = rel.replace(/\\/g, "/").replace(/^\/+/, "");
  return clean.toLowerCase().endsWith(".md") ? clean : clean + ".md";
}

const STOPWORDS = new Set(
  "a an and are as at be but by can could did do does for from had has have how i if in into is it its just me my of on or our so than that the their them then there these they this to was we were what when where which who why will with would you your about please thanks hey hi ok okay".split(" "),
);

/** A search box query taken apart: plain words, "quoted phrases", and tag:/path:/file: filters (lowercased). */
export interface SearchQuery {
  words: string[];
  phrases: string[];
  tags: string[];
  paths: string[];
  files: string[];
}

/** Read Obsidian-style search operators: `tag:#x` or `tag:x`, `path:shared/projects`, `file:name`, `"a phrase"` (values can be quoted too). */
export function parseSearch(query: string): SearchQuery {
  const out: SearchQuery = { words: [], phrases: [], tags: [], paths: [], files: [] };
  for (const m of query.matchAll(/\b(tag|path|file):(?:"([^"]*)"|(\S+))|"([^"]*)"|(\S+)/gi)) {
    const [, op, quoted, bare, phrase, word] = m;
    if (op) {
      const v = (quoted ?? bare ?? "").trim().toLowerCase();
      if (!v) continue;
      if (op.toLowerCase() === "tag") out.tags.push(v.replace(/^#/, ""));
      else if (op.toLowerCase() === "path") out.paths.push(v.replace(/^\/+/, ""));
      else out.files.push(linkKey(v));
    } else if (phrase !== undefined) {
      const p = phrase.replace(/"/g, " ").trim();
      if (p) out.phrases.push(p);
    } else if (word) out.words.push(word);
  }
  return out;
}

const snippetOf = (body: string) => {
  const s = withoutCode(body).replace(/^#+\s+.*$/m, "").replace(/\s+/g, " ").trim();
  return s.length > 160 ? s.slice(0, 160) + "…" : s;
};

/** Turn free text into a safe FTS5 prefix query: every word ("all"), or any meaningful word ("any"). */
function toFtsQuery(q: string, mode: "all" | "any" = "all"): string {
  if (mode === "any") {
    const words = q.toLowerCase().replace(/[^\p{L}\p{N}_]+/gu, " ").split(" ");
    return [...new Set(words.filter((w) => w.length > 2 && !STOPWORDS.has(w)))]
      .slice(0, 24)
      .map((t) => `"${t}"*`)
      .join(" OR ");
  }
  return q
    .split(/\s+/)
    .map((t) => t.replace(/["*^():]/g, ""))
    .filter(Boolean)
    .map((t) => `"${t}"*`)
    .join(" ");
}

async function walk(root: string, dir = ""): Promise<string[]> {
  const out: string[] = [];
  for (const e of await fs.readdir(path.join(root, dir), { withFileTypes: true })) {
    if (e.name.startsWith(".")) continue;
    const rel = dir ? `${dir}/${e.name}` : e.name;
    // links to other places aren't followed: a note must really live in the vault
    if (e.isDirectory()) out.push(...(await walk(root, rel)));
    else if (e.isFile() && e.name.toLowerCase().endsWith(".md")) out.push(rel);
  }
  return out;
}
