import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, statSync, unlinkSync, watch as watchDir, type FSWatcher } from "node:fs";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type Database from "better-sqlite3";
import { programPath } from "@bubble-ai/core/src/programs.ts";
import { fillFrontmatter, guessType, linkNames, mentions, noteWords, overlap } from "./filing.ts";
import { dropAt, fold, makeFolder, moveTo, noteOf, placeIn, realOf, wordsOf, writeTo } from "./inside.ts";
import { basename, linkKey, normalizeTarget, parseNote, rewriteLinks, withoutCode } from "./markdown.ts";
import { mendHistory, mendNewest, type RunGit } from "./mend.ts";

const exec = promisify(execFile);

/** Who edits made outside Bubble AI (in Obsidian, an editor, a git pull on the hub's machine) are credited to. */
export const OUTSIDE_AUTHOR: CommitAuthor = { name: "Edited in Obsidian", email: "obsidian@localhost" };
const BUBBLE_AUTHOR: CommitAuthor = { name: "Bubble AI", email: "wisp@localhost" };

/** Which text of a note this is: a save names the one it started from, so it can't drop what was written since. */
export const noteVersion = (content: string) => parseInt(createHash("sha256").update(content).digest("hex").slice(0, 13), 16);

/** Folders that belong to tools (.git, .obsidian, .trash), never notes; also with something invisible before the dot, which some disks skip. */
export const isHiddenPath = (p: string) => p.replace(/\\/g, "/").split("/").some((s) => /^\p{Cf}*\./u.test(s));

const isNote = (p: string) => p.toLowerCase().endsWith(".md") && !isHiddenPath(p);

/** `author`: who a commit is by. `input`: what the command reads. `index`: another index than the vault's own. `literal`: a path is a name, not a pattern. */
interface GitOptions {
  author?: CommitAuthor;
  input?: string | Buffer;
  index?: string;
  literal?: boolean;
  /** only looks, and leaves git's index as it is */
  peek?: boolean;
  env?: NodeJS.ProcessEnv;
}

/** What would point git at another repository than the vault's (a hook or a script may have started the app). */
const ELSEWHERE = /^GIT_(DIR|COMMON_DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|NAMESPACE|PREFIX)$/;

/** A file in git's index: how it's kept and the id of its words. `left`: somebody told git to leave it alone (--assume-unchanged, --skip-worktree). */
interface Entry {
  mode: string;
  id: string;
  left?: boolean;
}

/** A file whose words in git's index aren't the last commit's: how it is there now, and how it was. `open`: in conflict. */
interface Staged {
  now?: Entry;
  last?: Entry;
  open: boolean;
}

/** What git's index keeps of a note in conflict: how it was (stage 1), and how each side has it (2 and 3). */
interface Side {
  path: string;
  mode: string;
  id: string;
  stage: string;
}

/** After how many commits git's index is tidied. */
const TIDY = 20;

/** What the folders are called that hold a copy of git's index while a commit is made, beside git's own. */
const COPY = "bubble-";

const saidBy = (e: unknown) => String((e as { stderr?: unknown })?.stderr ?? "");
/** Somebody else committed each time while this one was made. */
class Outrun extends Error {}
/**
 * Whether git was kept out because something else is using this repository. It can't write a damaged index either, and
 * no waiting helps there (see mend.ts).
 */
const isLocked = (e: unknown) =>
  e instanceof Outrun || /[\\/](index|HEAD|packed-refs|refs[\\/][^\n]+)\.lock'/i.test(saidBy(e)) || (/^fatal: unable to write new index file/im.test(saidBy(e)) && !/null sha1/i.test(saidBy(e)));

/** What's at this place on the disk, or nothing when that can't be told. */
const statOf = (abs: string) => {
  try {
    return lstatSync(abs);
  } catch {
    return undefined;
  }
};

/** The words in a file right now, as they are there, or nothing when there's no such file. (A link's are another file's.) */
const wordsAt = (abs: string): Buffer | undefined => {
  try {
    return statOf(abs)?.isSymbolicLink() ? undefined : readFileSync(abs);
  } catch {
    return undefined;
  }
};

/** Write a file. When that fails half way (a full disk), what was there until then goes back. */
function put(abs: string, content: string, before?: Buffer) {
  let begun = false;
  try {
    writeTo(abs, content, () => (begun = true));
  } catch (e) {
    try {
      if (begun && before) writeTo(abs, before);
      else if (begun) dropAt(abs);
    } catch {}
    throw e;
  }
}

/** How many of git's marks of a conflict are in these words. (They're longer than usual where both sides renamed the note.) */
const marksIn = (words: string | Buffer) => words.toString("utf8").match(/^<{7,} /gm)?.length ?? 0;
const marked = (words: string | Buffer) => marksIn(words) > 0;

/** What each side wrote in the places git marked (with three-way marks, what was there before is left out). */
const sidesIn = (words: string) => [...words.replace(/\r\n/g, "\n").matchAll(/^<{7,} .*\n([\s\S]*?)^(?:\|{7,}.*\n[\s\S]*?^)?={7,}\n([\s\S]*?)^>{7,} /gm)].flatMap((m) => [m[1], m[2]]).filter((side) => side.trim());

/** The id git gives these words, where it takes them as they are. `like`: another id there (git has two kinds). */
const idOf = (words: Buffer, like = "") => createHash(like.length === 64 ? "sha256" : "sha1").update(`blob ${words.length}\0`).update(words).digest("hex");

/** The checksum git ends its index with: the same one, the same index to the last byte. (None where git was told to leave it out.) */
const sumOf = (index: string): string | undefined => {
  try {
    const file = openSync(index, "r");
    try {
      const sum = Buffer.alloc(20);
      const { size } = fstatSync(file);
      return size > 20 && readSync(file, sum, 0, 20, size - 20) === 20 && sum.some(Boolean) ? sum.toString("hex") : undefined;
    } finally {
      closeSync(file);
    }
  } catch {
    return undefined;
  }
};

/** A note as a save left it. `before`: the words that were there until then. */
interface Saved {
  path: string;
  content: string | Buffer;
  before?: Buffer;
}

/** One commit to make: files that go, and files as they are from then on. */
interface Step {
  out: Iterable<string>;
  into: Map<string, Entry>;
  author: CommitAuthor;
  message: string;
}

/** Whether this file can be read. One that's gone counts, and a link, which isn't followed. */
const opens = (abs: string) => {
  try {
    if (!statOf(abs)?.isSymbolicLink()) accessSync(abs, constants.R_OK);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT";
  }
};

/** Paths in portions that fit on a command line: Windows takes 32,767 characters at most. */
function portions(paths: string[]): string[][] {
  const out: string[][] = [];
  let size = Infinity;
  for (const p of paths) {
    if ((size += p.length + 3) > 8000) {
      out.push([]);
      size = p.length + 3;
    }
    out.at(-1)!.push(p);
  }
  return out;
}

/** `fn` for each, a few at a time. */
async function inTurn<T, R>(atOnce: number, items: T[], fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(atOnce, items.length) }, async () => {
    for (let i = next++; i < items.length; i = next++) out[i] = await fn(items[i]);
  }));
  return out;
}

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
  /** the last commit, as far as we know */
  private tip: string | null = null;
  private authored = new Map<string, string>();
  /** notes being added to, each with the last one waiting its turn */
  private turns = new Map<string, Promise<void>>();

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
    if (!statOf(path.join(this.root, "shared"))) await fs.mkdir(path.join(this.root, "shared"), { recursive: true });
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS vault_notes (path TEXT PRIMARY KEY, title TEXT, tags TEXT, updated_at INTEGER);
      CREATE TABLE IF NOT EXISTS vault_links (src TEXT, target TEXT);
      CREATE INDEX IF NOT EXISTS vault_links_target ON vault_links(target);
      CREATE VIRTUAL TABLE IF NOT EXISTS vault_fts USING fts5(path UNINDEXED, title, body);
      CREATE TABLE IF NOT EXISTS vault_authors (hash TEXT PRIMARY KEY, name TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS vault_unrecorded (path TEXT PRIMARY KEY);
    `);
    // front matter `type:` (person, project, decision…), added after the first release
    const cols = this.db.prepare("PRAGMA table_info(vault_notes)").all() as { name: string }[];
    if (!cols.some((c) => c.name === "type")) this.db.exec("ALTER TABLE vault_notes ADD COLUMN type TEXT");
    // A working repository is left as it is: a second git init breaks some kinds of them, and one that's cut off leaves
    // a lock behind. A .git folder that's empty or half made, which git doesn't count as one, is repaired by it.
    const theirs = existsSync(path.join(this.root, ".git", "HEAD"));
    if (!(await this.git(["rev-parse", "--git-dir"]).then((r) => r.stdout.trim() === ".git", () => false))) await this.git(["init", "-q"]);
    // Git for Windows turns on core.autocrlf system-wide: notes would be checked out with CRLF and an
    // Obsidian push would leave the vault looking edited. Notes are kept byte for byte. (Somebody's own
    // repository goes on as they have it: changed there, every line of every note would count as edited.)
    if (process.platform === "win32" && !theirs) await this.git(["config", "core.autocrlf", "false"]);
    const started = !!(await this.head());
    const mended = started && (await mendNewest(this.runs, this.root, this.patience).catch(() => false));
    const ignoreChanged = await this.ensureIgnore();
    if (!started) {
      const existing = (await walk(this.root)).length;
      await this.serial(async () => {
        // (what git can't take stays out, and keeps the rest from nothing)
        const { changed } = await this.dirtyPaths();
        await this.stage(changed.filter((p) => opens(path.join(this.root, p))));
        await this.record(changed, BUBBLE_AUTHOR, existing ? "Start tracking this folder" : "Initialize vault");
      });
    } else if (ignoreChanged) {
      await this.serial(async () => {
        if (!(await this.tracks(".gitignore"))) return;
        await this.stage([".gitignore"]);
        await this.record([".gitignore"], BUBBLE_AUTHOR, "Keep Obsidian settings and trash out of memory");
      }).catch(() => undefined);
    }
    // (whatever git says to these two, the notes open)
    if (started) await this.respelled(await walk(this.root, "", true)).catch(() => undefined);
    // copies of git's index that a forced stop left
    const { dir } = await this.places();
    for (const f of await fs.readdir(dir)) if (f.startsWith(COPY) && Date.now() - (statOf(path.join(dir, f))?.mtimeMs ?? 0) > 10 * 60_000) await fs.rm(path.join(dir, f), { recursive: true, force: true }).catch(() => undefined);
    await this.reindex(true);
    // (if that fails, it's saved with the next edits found on the disk)
    if (mended) await this.syncFromDisk(BUBBLE_AUTHOR, "Save again what was lost from the history").catch(() => undefined);
    if (started) void this.track(mendHistory(this.runs, this.root)).catch(() => undefined);
  }

  /** git for mend.ts */
  private runs: RunGit = async (args, opts) => (await this.git(args, { ...opts, env: { LC_ALL: "C" } })).stdout;
  /** how long to wait before looking again whether something is really missing (see mendNewest) */
  private patience = 1000;

  /** Make sure git skips Obsidian's settings and trash. Returns whether .gitignore changed. */
  private async ensureIgnore(): Promise<boolean> {
    const file = path.join(this.root, ".gitignore");
    if (statOf(file)?.isSymbolicLink()) return false; // it's kept elsewhere, and git doesn't follow it either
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

  /** Resolve a vault-relative path safely, refusing anything that escapes the root by its words alone (`at` also looks at the disk). */
  resolve(rel: string): string {
    const clean = rel.replace(/\\/g, "/").replace(/^\/+/, "");
    // longer than a disk takes, and dot folders (.git, .obsidian, .trash), which belong to tools, not notes
    if (!clean || clean.length > 1024 || clean.split("/").some((p) => !p) || isHiddenPath(clean)) throw new VaultError("invalid path", 400);
    const abs = path.resolve(this.root, clean);
    if (!abs.startsWith(path.resolve(this.root) + path.sep)) throw new VaultError("invalid path", 400);
    return abs;
  }

  /**
   * Where a note or folder is on the disk by this very name, for whatever is done with it there: to be asked right before,
   * as a link can get in there at any moment (see inside.ts). `itself`: it may be a link, when that's what is meant.
   */
  private at(rel: string, itself = false): string {
    const parts = path.relative(path.resolve(this.root), this.resolve(rel)).split(path.sep);
    const last = itself ? parts.pop()! : "";
    const abs = placeIn(this.root, parts.join("/"));
    if (!abs) throw new VaultError("There's a link to another place there, and Bubble AI doesn't follow those. Keep the note itself in your notes folder.", 400);
    return path.join(abs, last);
  }

  /** Make the folder a note goes in, where it isn't there yet (nor is, in a new or emptied place, the notes folder itself). */
  private folderFor(p: string) {
    mkdirSync(this.root, { recursive: true });
    makeFolder(path.dirname(this.at(p)));
  }

  /** Whether the folder this file is in is one of ours, and not behind a link. */
  private within(p: string): boolean {
    try {
      return !!placeIn(this.root, p.slice(0, Math.max(0, p.lastIndexOf("/"))));
    } catch {
      return true; // that can't be told now: whoever opens the file asks again
    }
  }

  /** The words a note has right now, or nothing when there's no such file. */
  private words(p: string): Buffer | undefined {
    try {
      return wordsOf(this.at(p));
    } catch {
      return undefined;
    }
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
    let got: Awaited<ReturnType<typeof noteOf>>;
    try {
      got = await noteOf(this.at(p));
    } catch {
      throw new VaultError("note not found", 404);
    }
    const { raw, mtimeMs } = got;
    const parsed = parseNote(p, raw);
    return { path: p, title: parsed.title, tags: parsed.tags, links: parsed.links, frontmatter: parsed.frontmatter, content: raw, updatedAt: mtimeMs };
  }

  /** Applied to every note before it's saved (the hub hides known secrets with it); by default nothing changes. */
  redact: (text: string) => string = (t) => t;

  /** Called before a note is made (the hub looks at whom an earlier one by its name was open to); by default nothing happens. */
  making: (path: string, author: CommitAuthor) => Promise<void> | void = () => {};

  /**
   * `ifVersion` is the noteVersion() of the text the writer started from (0: it's a new note and must
   * not replace one). Left out, the text is saved over whatever is there. `before` is asked once nothing is left to
   * wait for, and stops the save by throwing: another note may have been given the name meanwhile.
   */
  async write(rel: string, content: string, author: CommitAuthor, message?: string, opts: { ifVersion?: number; before?: () => void } = {}): Promise<NoteMeta & { version: number }> {
    content = this.redact(content);
    const p = notePath(rel);
    const abs = this.at(p);
    return this.saving([p], async () => {
      // (whether they may comes first: what else is wrong is told only to somebody who may)
      const fits = () => {
        opts.before?.();
        if (opts.ifVersion !== undefined) this.unchanged(p, content, opts.ifVersion);
      };
      if (!existsSync(abs) && !this.listed(p)) {
        fits(); // (a save that's refused makes no note)
        await this.making(p, author);
      }
      // checked and written without a pause, so two writers can't both win
      fits();
      const before = this.words(p);
      this.folderFor(p);
      put(this.at(p), content, before);
      // the file's own time, as read() gives it: an open page tells by it whether the note was saved since
      const updatedAt = statSync(abs).mtimeMs;
      const meta = this.enlist(p, content, Date.now());
      await this.commit([{ path: meta.path, content, before }], author, message ?? `Update ${meta.path}`);
      return { ...meta, updatedAt, version: noteVersion(content) };
    });
  }

  private unchanged(p: string, content: string, ifVersion: number) {
    const now = this.words(p)?.toString("utf8") ?? null;
    if (ifVersion === 0) {
      // "plans" is "Plans" too: on a Mac they are one file. (One that was deleted outside Bubble AI may still be listed.)
      const there = this.list().find((n) => n.path.toLowerCase() === p.toLowerCase() && this.has(n.path))?.path ?? (now === null ? null : p);
      if (there) throw new VaultError(`There's already a note called ${basename(there)} in this folder.`, 409, there, there === p);
    } else if (now === null) {
      throw new VaultError("This note was moved or deleted since you opened it, so yours wasn't saved. Copy your words before you leave.", 404, undefined, true);
    } else if (now !== content && noteVersion(now) !== ifVersion) {
      throw new VaultError("This note changed since you opened it, so yours wasn't saved. Copy your words, open the note again and add them.", 409, undefined, true);
    }
  }

  async append(rel: string, text: string, author: CommitAuthor, opts: { before?: () => void } = {}): Promise<NoteMeta> {
    return this.adding(rel, async () => {
      const old = await this.existing(rel);
      const sep = old && !old.content.endsWith("\n") ? "\n" : "";
      return this.write(rel, (old?.content ?? "") + sep + text + (text.endsWith("\n") ? "" : "\n"), author, `Append to ${notePath(rel)}`, { ifVersion: old ? noteVersion(old.content) : 0, before: opts.before });
    });
  }

  private existing(rel: string): Promise<Note | null> {
    return this.read(rel).catch((e) => {
      if (e instanceof VaultError && e.status === 404) return null;
      throw e;
    });
  }

  /** Several may add to one note at the same moment: each waits its turn, and if it's saved over in between adds to what's there then. */
  private adding<T>(rel: string, add: () => Promise<T>): Promise<T> {
    const key = notePath(rel).toLowerCase();
    const mine = (this.turns.get(key) ?? Promise.resolve()).then(() => unlessChanged(add));
    const over: Promise<void> = mine.then(() => {}, () => {}).then(() => {
      if (this.turns.get(key) === over) this.turns.delete(key);
    });
    this.turns.set(key, over);
    return mine;
  }

  /**
   * Save a note the way agents do (memory_write, or memory_append with `append`): fill in the
   * front matter it's missing (type, created, updated), save, and return hints. `fill: false`
   * saves the text as given; `allow` limits the hints to notes the writer can read. `guard`
   * keeps the graph tidy: a new note that repeats an existing one is refused (409, naming the
   * note to update), and a note that links to nothing gets a "Related:" line to its closest notes.
   * That line is there for everyone who reads the note: `nameable` says which notes it may name.
   * `ifVersion`: as in write(); left out, only a save made while this one was being prepared is refused.
   * `before`: as in write().
   */
  async save(
    rel: string,
    text: string,
    author: CommitAuthor,
    opts: { append?: boolean; message?: string; fill?: boolean; allow?: (path: string) => boolean; nameable?: (path: string) => boolean; today?: string; guard?: boolean; ifVersion?: number; before?: () => void } = {},
  ): Promise<NoteMeta & SaveHints & { version: number }> {
    if (opts.append) return this.adding(rel, () => this.saveOnce(rel, text, author, opts));
    return this.saveOnce(rel, text, author, opts);
  }

  private async saveOnce(rel: string, text: string, author: CommitAuthor, opts: NonNullable<Parameters<Vault["save"]>[3]>): Promise<NoteMeta & SaveHints & { version: number }> {
    const p = notePath(rel);
    const old = await this.existing(p);
    let content = text;
    if (opts.append && old) content = old.content + (old.content.endsWith("\n") ? "" : "\n") + text;
    if (opts.append && !content.endsWith("\n")) content += "\n";
    if (opts.fill !== false) {
      const today = opts.today ?? new Date().toISOString().slice(0, 10);
      const was = (k: string) => (typeof old?.frontmatter[k] === "string" ? (old.frontmatter[k] as string) : null);
      content = fillFrontmatter(content, { type: was("type") ?? guessType(p), created: was("created") ?? today, updated: today });
    }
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
    const meta = await this.write(p, content, author, opts.message ?? (opts.append ? `Append to ${p}` : undefined), { ifVersion: opts.ifVersion ?? (old ? noteVersion(old.content) : 0), before: opts.before });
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
        if (!other || !readable(hit.path)) continue; // asked again: that name may be another note's by now
        const o = parseNote(hit.path, other.content);
        const body = overlap(mine, noteWords(`${o.title} ${o.body}`));
        const title = overlap(myTitle, noteWords(o.title));
        const score = Math.max(body.shared >= 3 ? body.score : 0, title.shared >= 2 ? title.score : 0);
        if (score >= 0.5) similar.push({ path: hit.path, title: o.title, score, body: body.shared >= 3 ? body.score : 0, sameTitle: title.shared >= 2 && title.score === 1 });
      }
    }
    // by the rules there are now that they're all read
    const still = similar.filter((s) => readable(s.path)).sort((a, b) => b.score - a.score);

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

  /** `before`: as in write(). */
  async remove(rel: string, author: CommitAuthor, opts: { before?: () => void } = {}): Promise<void> {
    const p = notePath(rel);
    await this.saving([p], async () => {
      // (a link is deleted itself, not what it leads to)
      const name = statOf(this.at(p, true))?.isSymbolicLink() ? p : this.spelled(p);
      const before = this.words(p);
      opts.before?.();
      try {
        // at once with taking it off the list: a save in between would leave a note that isn't listed
        dropAt(this.at(p, true));
      } catch {
        throw new VaultError("note not found", 404);
      }
      this.unindex(p);
      if (name !== p) this.unindex(name);
      await this.commit([], author, `Delete ${p}`, { path: name, before });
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
      if (!itself && existsSync(this.at(b))) throw new VaultError(`there's already a note at ${b}`, 409);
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

    const linking: string[] = [];
    const notRelinked: string[] = [];
    for (const n of all) {
      if (n.path === stored || !n.links.some((t) => needsRelink(t, n.path, n.path))) continue;
      if (opts.relink && !opts.relink(n.path)) notRelinked.push(n.path);
      else linking.push(n.path);
    }
    return this.saving([a, b, ...linking], async () => {
      // Done without a pause, on the words as they are right now: what somebody saved since the look above is kept.
      free();
      this.folderFor(b);
      const was = this.spelled(a);
      const now = Date.now();
      const saved: Saved[] = [];
      const gone = { path: was, before: this.words(a) };
      const relink = (from: string, to: string, always: boolean) => {
        const before = wordsOf(this.at(from));
        const words = before.toString("utf8");
        // (a note from before UTF-8 would lose its accents: it stays as it is)
        const plain = Buffer.from(words).equals(before);
        if (from === to && !plain) throw new VaultError("this note isn't in UTF-8", 409);
        let content = plain ? relinkIn(words, from === to ? from : stored, to) : words;
        if (content === words && !always) return null;
        if (from !== to) this.renamed(from, to, before, opts.around);
        try {
          if (content !== words) put(this.at(to), content, before);
        } catch (e) {
          // a note kept from writing has moved all the same: its links to itself stay as they were
          if (from === to || !this.words(to)?.equals(before)) throw e;
          content = words;
        }
        for (const p of from === to ? [] : new Set([stored, was])) this.unindex(p);
        const meta = this.enlist(to, content, now);
        // (the words of the moved note were there by its old name)
        // (nor do they change when no link in them did, whatever a program from another time wrote there)
        saved.push({ path: meta.path, content: content === words ? before : content, ...(from === to && { before }) });
        return meta;
      };
      let meta: NoteMeta;
      try {
        meta = relink(a, b, true)!;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") throw new VaultError("note not found", 404);
        throw e;
      }
      for (const p of linking) {
        // asked again: that name may be another note's by now
        if (opts.relink && !opts.relink(p)) {
          if (!opts.see || opts.see(p)) notRelinked.push(p);
          continue;
        }
        try {
          relink(p, p, false);
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "ENOENT") notRelinked.push(p); // not moved or deleted meanwhile, but kept from writing
        }
      }
      const relinked = saved.slice(1).map((n) => n.path);
      await this.commit(saved, author, `Move ${a} -> ${b}${relinked.length ? ` and update links in ${relinked.length} note${relinked.length === 1 ? "" : "s"}` : ""}`, gone);
      return { ...meta, relinked, notRelinked };
    });
  }

  /** Give a note its new name, with what has to change with it. When that can't be saved, the note keeps its old one. */
  private renamed(from: string, to: string, words: Buffer, around?: (rename: () => void) => void) {
    let there = false;
    const rename = () => {
      moveTo(this.at(from), this.at(to));
      there = true;
      // (what was read a moment ago is what has moved, and not another file that got in its place)
      if (!this.words(to)?.equals(words)) throw new VaultError("This note changed while it was moved, so it stays where it was. Try again.", 409);
    };
    try {
      if (around) around(rename);
      else rename();
    } catch (e) {
      if (there) moveTo(this.at(to, true), this.at(from));
      throw e;
    }
  }

  /**
   * The folder a move renames when that's all it does: "recipes" to "Recipes", one folder on a Mac, so no note
   * moves anywhere. Null for any other move, and for the folders Bubble AI names itself.
   */
  respelling(from: string, to: string): { from: string; to: string } | null {
    const [a, b] = [from, notePath(to).normalize("NFC")].map((p) => p.split("/"));
    const at = a.findIndex((s, i) => s !== b[i]);
    const [was, now] = [a, b].map((p) => p.slice(0, at + 1).join("/"));
    const own = /^shared$/i.test(a[0]) ? 1 : /^(agents|people|teams|groups)$/i.test(a[0]) ? 2 : 0;
    if (at < own || at === a.length - 1 || now + from.slice(was.length) !== b.join("/")) return null;
    return this.onDisk(was) === this.onDisk(now) ? { from: was, to: now } : null;
  }

  async respell({ from, to }: { from: string; to: string }, author: CommitAuthor): Promise<void> {
    await this.saving([from, to], async () => {
      moveTo(this.at(from), this.at(to));
      this.db.transaction(() => {
        for (const [table, column] of [["vault_notes", "path"], ["vault_links", "src"], ["vault_fts", "path"]])
          for (const sql of [
            // (one that's listed by both names already is one note)
            `DELETE FROM ${table} WHERE ${column} IN (SELECT ? || substr(${column}, ?) FROM ${table} WHERE ${column} > ? AND ${column} < ?)`,
            `UPDATE ${table} SET ${column} = ? || substr(${column}, ?) WHERE ${column} > ? AND ${column} < ?`,
          ]) this.db.prepare(sql).run(to, [...from].length + 1, `${from}/`, `${from}0`);
      })();
      // only the names change: what somebody changed in there outside the app is theirs, and the next look at the disk takes it in
      await this.serial(async () => {
        await this.settle();
        const index = await this.known();
        const names = new Map<string, string>();
        for (const p of index.keys()) if (p.startsWith(`${from}/`)) names.set(p, to + p.slice(from.length));
        this.listedTo(await this.rename(names, index, author, `Rename ${from} -> ${to}`));
      });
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
      if (body === null || (allow && !allow(n.path))) continue; // asked again: that name may be another note's by now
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
        if (body === null || (allow && !allow(n.path))) continue;
        const spans = findNames(maskForMentions(body), patterns);
        if (spans.length) unlinked.push({ path: n.path, title: n.title, snippets: snippetsAt(body, spans), hits: spans.length });
      }
    }
    unlinked.sort((a, b) => b.hits - a.hits || a.path.localeCompare(b.path));
    // by the rules there are now that they're all read
    const still = (n: Mention) => !allow || allow(n.path);
    return { linked: linked.filter(still), unlinked: unlinked.filter(still).slice(0, MENTION_NOTES).map(({ hits: _, ...m }) => m) };
  }

  /**
   * Turn the first unlinked mention of `target`'s name in the note at `rel` into a [[link]]
   * (outside front matter, code and existing links). The text stays as written: [[Name]] when it
   * is the target's file name or title and links there as typed, else [[shortest link|text]].
   * Throws 409 when there is no such mention. `see`: as in move().
   */
  linkMention(rel: string, target: string, author: CommitAuthor, see?: (path: string) => boolean, opts: { before?: () => void } = {}): Promise<NoteMeta> {
    return this.adding(rel, () => this.linkOnce(rel, target, author, see, opts));
  }

  private async linkOnce(rel: string, target: string, author: CommitAuthor, see: ((path: string) => boolean) | undefined, opts: { before?: () => void }): Promise<NoteMeta> {
    const p = notePath(rel);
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
    return this.write(p, content, author, `Make "${text}" a link`, { ifVersion: noteVersion(note.content), before: opts.before });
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
      // Where git found another name, it looked for a file that reads alike. A folder can have several of those: when all
      // of it gets other capitals at once, a note comes from the one with its own name, whatever else reads like it
      const guessed = saves.filter((save) => save.files.some((f) => f.from && fold(f.from) !== fold(f.path))).map((save) => save.hash);
      const whole = new Map<string, string[]>();
      for (const some of portions(guessed)) for (const c of await this.log(["--no-walk", "--no-renames", ...some])) whole.set(c.hash, c.files.filter((f) => f.status === "D").map((f) => f.path));
      for (const { files, ...save } of saves) {
        const here = files.find((f) => f.path === name);
        if (!here) continue; // in a folder that once had the note's name
        out.push({ ...save, path: name, did: here.from || here.status === "A" ? "Add" : here.status === "D" ? "Delete" : "Update" });
        if (alone && here.status === "A") return out;
        let older = here.from;
        const itself = older && whole.get(save.hash)?.find((p) => fold(p) === fold(name));
        if (itself && itself !== older) [older, from] = [itself, `${save.hash}^@`];
        // it reads like one that is still there: another note, unless the name is the same but for capitals (on a Mac
        // git goes on having "école" beside "École")
        if (here.status === "C" && fold(older!) !== fold(name) && (existsSync(path.join(this.root, older!)) || !(await this.gaveUp(older!, save.hash)))) {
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
   * Whether a file that was still there after this commit only lost its name then: it was renamed outside, and git got the
   * new name first. One that was saved again since, or deleted or moved in the app, was another note.
   */
  private async gaveUp(name: string, since: string): Promise<boolean> {
    const [last, ...more] = await this.log(["-n2", "--no-renames", `${since}..HEAD`, "--", name]);
    return !!last && !more.length && last.files.some((f) => f.status === "D") && !/^(Delete|Move) /.test(last.message);
  }

  /**
   * Whose names these were before (names git has versions of): whether any version kept under them is of another note
   * than the one at `rel`, and which had them last.
   */
  async hadName(names: string[], rel: string): Promise<NameBefore> {
    // git is kept out right now, and doesn't know of the last saves yet: nobody can say
    if (this.owed.length) return { others: true, last: "another" };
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

  /** Whether there's a note by this name right now, whoever made it. */
  has(rel: string): boolean {
    const p = notePath(rel);
    this.resolve(p);
    try {
      return existsSync(this.at(p));
    } catch {
      return false;
    }
  }

  /**
   * What a note is called now that was moved or renamed, here or outside. Null when it's still there by this name, when
   * it was deleted, and when a name it got since is one `allow` doesn't show them.
   */
  async movedTo(rel: string, allow?: (path: string) => boolean): Promise<string | null> {
    let name = notePath(rel);
    for (let names = 0, waited = false; names < 20; ) {
      if (this.has(name)) return names ? name : null;
      const [gone] = await this.log(["-n1", "--no-renames", "--diff-filter=D", "HEAD", "--", name]);
      // Moved in the app, the message says where to. Outside, only a file with the very same words is the same one: git's guess
      // would take a new note made from the same template for it
      const [commit] = gone ? await this.log(["-n1", "-M100%", gone.hash]) : [];
      const to = commit?.files.find((f) => f.from === name || (f.status === "A" && commit.message.startsWith(`Move ${name} -> ${f.path}`)))?.path;
      if (!to && !waited) {
        // a move that's being recorded right now, or one made outside that nobody looked at yet
        waited = true;
        await this.syncFromDisk();
        continue;
      }
      if (!to || (allow && !allow(to))) return null;
      [name, waited] = [to, false];
      names++;
    }
    return null;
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
    const words = this.words(p);
    if (!words) return [];
    let stdout: string;
    try {
      // (the words as everything here reads them, and not as git finds them)
      ({ stdout } = await this.git(["blame", "--line-porcelain", "--contents", "-", "--", p], { input: words }));
    } catch {
      return [];
    }
    const blocks: BlameBlock[] = [];
    let cur: { hash: string; author: string; time: number } = { hash: "", author: "", time: 0 };
    for (const line of stdout.split("\n")) {
      const head = line.match(/^([0-9a-f]{40}) \d+ \d+/);
      if (head) cur = { hash: head[1], author: "", time: 0 };
      else if (line.startsWith("author ")) cur.author = /^0+$/.test(cur.hash) ? "Not Committed Yet" : line.slice(7);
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
    const files = (await walk(this.root)).map((f) => this.joined(f));
    const root = realOf(this.root);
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
        const got = await noteOf(path.join(root, f)).catch(() => null);
        if (!got) continue; // it can't be read, or is gone by now: the others are there without it
        const { raw, mtimeMs } = got;
        if (!alone) {
          this.indexNote(f, raw, mtimeMs);
          continue;
        }
        batch.push([f, raw, mtimeMs]);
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

  /**
   * Git doesn't notice a file renamed outside by its capitals alone, on a disk that takes both names for one,
   * and goes on with the old one. Tell it, so that git, the disk and the list agree on what it's called.
   */
  private async respelled(files: string[]): Promise<void> {
    if (!this.folds()) return; // names differ here, so git sees it itself
    const there = new Map<string, string>();
    const names = new Set<string>();
    for (const f of files) {
      const name = f.normalize("NFC");
      there.set(fold(name), name);
      names.add(f).add(name);
    }
    const index = await this.known();
    const now = new Map<string, string>();
    for (const p of index.keys()) {
      const name = names.has(p) || isHiddenPath(p) ? undefined : there.get(fold(p));
      // (alike to us isn't always alike to the disk)
      if (name && !this.saves(p) && !this.saves(name) && this.onDisk(p) === this.onDisk(name)) now.set(p, name);
    }
    await this.rename(now, index, OUTSIDE_AUTHOR, "Renamed in Obsidian");
  }

  private async syncNow(author: CommitAuthor, message: string): Promise<number> {
    await this.settle();
    const there = await walk(this.root, "", true);
    await this.respelled(there);
    const dirty = await this.dirtyPaths();
    const [seen, takenOut] = [dirty.changed, dirty.takenOut].map((l) => l.filter((p) => !isHiddenPath(p) && !this.saves(p)));
    const changed = seen.filter((p) => opens(path.join(this.root, p)));
    if (changed.length) await this.stage(changed);
    // a save that began since then may have its words in there by now: it has its own turn, under its own name
    const busy = changed.filter((p) => this.saves(p));
    for (const some of portions(busy)) await this.git(["reset", "-q", "--", ...some]);
    await this.record([...changed.filter((p) => !busy.includes(p)), ...takenOut], author, message);
    const n = (await this.catchUp()) + this.relist(there);
    await this.tidy();
    return n;
  }

  /** Bring the list up to the commit git is at. Returns how many notes that touched. */
  private async catchUp(): Promise<number> {
    const head = await this.head();
    if (head === this.indexedHead) return 0;
    let changed: { path: string; gone: boolean }[] | null = null;
    if (head && this.indexedHead) {
      try {
        changed = await this.changedPaths(this.indexedHead, head);
      } catch {} // history was rewritten
    }
    if (!changed) return this.reindex();
    this.indexedHead = head;
    return this.reindexPaths(changed);
  }

  /**
   * The list against the files that are there. When a save and a change outside meet in the same moment, the list can keep
   * a note that's gone, or miss one: it's put right here, not at the next start. Returns how many notes that touched.
   */
  private relist(files: string[]): number {
    const there = new Set(files.filter(isNote).map((f) => this.joined(f)));
    const listed = new Set((this.db.prepare("SELECT path FROM vault_notes").all() as { path: string }[]).map((r) => r.path));
    let n = 0;
    for (const p of new Set([...listed, ...there])) {
      if (listed.has(p) === there.has(p) || this.saves(p)) continue;
      try {
        // (the files were looked up a moment ago: what counts is how it is now)
        const abs = placeIn(this.root, p);
        const stat = abs ? lstatSync(abs, { throwIfNoEntry: false }) : undefined;
        const is = !!stat?.isFile() && this.spelled(p) === p;
        if (is === listed.has(p)) continue;
        if (is) this.indexNote(p, wordsOf(abs!).toString("utf8"), stat!.mtimeMs);
        else this.unindex(p);
        n++;
      } catch {} // it can't be read now
    }
    return n;
  }

  /**
   * Files git sees as changed or new in the working folder, and those that were only taken out of git: by a save that
   * didn't get to its end, or by somebody who doesn't want them in there any more.
   *
   * A conflict that somebody has to settle is theirs, with everything else that's staged in it, so none of that is among
   * them. It's settled once its marks are gone from the note. (One in a hidden file, which nobody sees here, holds up nothing.)
   */
  private async dirtyPaths(): Promise<{ changed: string[]; takenOut: string[] }> {
    // (it's only told to write down what it found out about the files when the index is tidied anyway)
    const { stdout } = await this.git(["status", "--porcelain=v1", "-z", "--no-renames", "-uall"], { peek: this.made < TIDY });
    // (a repository inside the vault is written with a slash at the end)
    const all = stdout.split("\0").filter((e) => e.length > 3).map((e) => ({ how: e.slice(0, 2), path: e.slice(3).replace(/\/$/, "") }))
      // (only what's in this folder itself: on Windows git counts more than that)
      .filter((e) => e.how.includes("D") || this.within(e.path));
    const conflicts = all.filter((e) => /U|AA|DD/.test(e.how) && !isHiddenPath(e.path));
    const open = new Set<string>();
    if (conflicts.length) {
      const unknown = all.filter((e) => e.how === "??" && isNote(e.path)).map((e) => [e.path, this.words(e.path)] as const);
      if (await this.renamedInConflict(conflicts.filter((e) => e.how !== "DD").map((e) => e.path), unknown)) return this.dirtyPaths();
      const kept = await this.unmerged();
      for (const { how, path: p } of conflicts) if (!(await this.settled(how, p, kept.filter((e) => e.path === p)))) open.add(p);
    }
    const ours = open.size ? all.filter((e) => !open.has(e.path) && !e.how.endsWith(" ")) : all;
    const taken = (e: { how: string }) => e.how === "D ";
    return { changed: ours.filter((e) => !taken(e)).map((e) => e.path), takenOut: ours.filter(taken).map((e) => e.path) };
  }

  /**
   * Notes in conflict that were renamed outside, marks and all, take their conflict along. `unknown`: notes git doesn't
   * know, and the words they have, or had until this save. Returns whether there were any.
   */
  private async renamedInConflict(conflicts: string[], unknown: (readonly [string, string | Buffer | undefined])[]): Promise<boolean> {
    const torn = new Map(unknown.flatMap(([p, words]) => (words && marked(words) ? [[p, sidesIn(words.toString("utf8"))] as const] : [])));
    let any = false;
    for (const p of conflicts) {
      const abs = path.join(this.root, p);
      let to: string | undefined;
      if (statOf(abs)) to = marked(this.words(p) ?? "") ? this.spelled(p) : p; // (by its capitals)
      else if (torn.size) {
        // a note about git can have such marks too: this one has the words that met in the conflict
        const both = await inTurn(3, await this.unmerged(p), async (e) => (await this.git(["cat-file", "blob", e.id])).stdout.replace(/\r\n/g, "\n"));
        to = [...torn].find(([, sides]) => sides.some((side) => both.some((b) => b.includes(side))))?.[0];
      }
      if (!to || to === p) continue;
      torn.delete(to);
      any = (await this.follow(p, to)) || any;
    }
    return any;
  }

  /** What git keeps for notes in conflict: how each was, and how each side has it. */
  private async unmerged(p?: string): Promise<Side[]> {
    const key = this.folds() ? fold : (s: string) => s;
    const { stdout } = await this.git(["ls-files", "-u", "-z"]);
    return stdout.split("\0").filter(Boolean).flatMap((line) => {
      const [mode, id, stage] = line.slice(0, line.indexOf("\t")).split(" ");
      const name = line.slice(line.indexOf("\t") + 1);
      return p === undefined || key(name) === key(p) ? [{ path: name, mode, id, stage }] : [];
    });
  }

  /** A note in conflict has another name now: git's index gets it by that name, as unsettled as it is. Returns whether it's in conflict there. */
  private async follow(from: string, to: string): Promise<boolean> {
    const was = (await this.unmerged(from)).filter((e) => e.path !== to);
    if (!was.length) return (await this.unmerged(to)).length > 0;
    const none = "0".repeat(was[0].id.length);
    const lines = [...new Set(was.map((e) => `0 ${none}\t${e.path}`)), ...was.map((e) => `${e.mode} ${e.id} ${e.stage}\t${to}`)];
    await this.git(["update-index", "-z", "--index-info"], { input: lines.join("\0") + "\0" });
    return true;
  }

  /** Whether the two sides of a conflict were made one in the note itself. */
  private async settled(how: string, p: string, kept: Side[]): Promise<boolean> {
    const abs = path.join(this.root, p);
    if (!statOf(abs)) return true; // deleted, whatever the other side did with it
    const words = this.words(p);
    if (!words || (await this.torn(words, kept))) return false;
    // one side deleted or moved it: what's there has every word there is, and stays. In a picture, or a note git can't
    // read, that both changed, it shows only this side's and leaves no marks: then only they can say
    return (how !== "UU" && how !== "AA") || (isNote(p) && !words.includes(0));
  }

  /** Whether the marks git put into a note in conflict are still in it. One about git can have some of its own: each side has those too. */
  private async torn(words: string | Buffer, kept: Side[]): Promise<boolean> {
    if (!marked(words)) return false;
    const sides = kept.filter((e) => e.stage !== "1");
    if (!sides.length || kept.length < 2) return true; // (where both sides renamed it, git keeps one version, and that has the marks too)
    for (const { id } of sides) if (!this.ownMarks.has(id)) this.ownMarks.set(id, marksIn((await this.git(["cat-file", "blob", id])).stdout));
    return marksIn(words) > Math.max(...sides.map((e) => this.ownMarks.get(e.id)!));
  }
  /** How many such marks the words with this id have themselves. */
  private ownMarks = new Map<string, number>();

  private async changedPaths(from: string, to: string): Promise<{ path: string; gone: boolean }[]> {
    const parts = (await this.git(["diff", "--name-status", "-z", "--no-renames", from, to])).stdout.split("\0");
    return parts.flatMap((path, i) => (i % 2 ? [{ path, gone: parts[i - 1] === "D" }] : []));
  }

  /** Bring the index in line with these paths on disk. Returns how many notes that touched. */
  private async reindexPaths(changed: { path: string; gone: boolean }[]): Promise<number> {
    let n = 0;
    const notes = changed.filter(({ path: p }) => !isHiddenPath(p) && p.toLowerCase().endsWith(".md"));
    const now = new Set(notes.filter((c) => !c.gone).map((c) => this.onDisk(c.path)));
    for (const { path: p, gone } of notes) {
      // each is read and listed without a pause: moved or deleted in the app in between, it would be listed for good
      try {
        // "soup" is gone once it's "Soup", though a Mac still finds the file by its old name
        if (gone && now.has(this.onDisk(p))) throw new Error("renamed");
        const abs = this.at(p);
        const stat = lstatSync(abs);
        if (!stat.isFile()) throw new Error("not a file");
        this.enlist(p, wordsOf(abs).toString("utf8"), stat.mtimeMs);
      } catch {
        this.unindex(p);
      }
      if (++n % 50 === 0) await new Promise((r) => setImmediate(r));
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
      // counted from the first of them: notes saved one after another don't keep the news back
      savedTimer ??= setTimeout(() => {
        savedTimer = undefined;
        if (!stopped) opts.onChange?.(1);
      }, opts.debounceMs ?? 1000);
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
      return (this.tip = (await this.git(["rev-parse", "--verify", "-q", "HEAD"])).stdout.trim() || null);
    } catch {
      return (this.tip = null);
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

  /**
   * Every path that has ever been in the vault's history, for deciding what a clone would reveal and whose a name was
   * before. Also those in saves that git couldn't take yet, or refused: their notes were on the disk all the same.
   */
  async pathsEver(): Promise<string[]> {
    const head = await this.git(["rev-parse", "--verify", "-q", "HEAD"]).then(
      (r) => r.stdout.trim(),
      (e) => {
        if ((e as { code?: unknown }).code === 1) return ""; // nothing was saved yet
        throw e; // git didn't answer, which doesn't mean that there never was a note
      },
    );
    const waiting = this.owed.flatMap((save) => save.names);
    if (!head) return waiting;
    if (this.everCache?.head !== head) {
      // -c: also what somebody added while joining two versions
      const names = (...range: string[]) => this.git(["log", "-c", "--name-only", "--no-renames", "-z", "--format=", ...range]).then((r) => r.stdout.split("\0").filter(Boolean));
      const { head: from, paths } = this.everCache ?? { head: "", paths: [] };
      // only what came since the last time, or a move in a long history would read all of it again
      const more = from ? await names(`${from}..${head}`).catch(() => null) : null;
      this.everCache = { head, paths: [...new Set(more ? [...paths, ...more] : await names())] };
    }
    for (const r of this.db.prepare("SELECT path FROM vault_unrecorded").all() as { path: string }[]) waiting.push(r.path);
    return waiting.length ? [...new Set([...this.everCache.paths, ...waiting])] : this.everCache.paths;
  }
  private everCache?: { head: string; paths: string[] };

  /** Where git keeps the vault's objects, so another repository can borrow them. */
  async objectsDir(): Promise<string> {
    return (await this.git(["rev-parse", "--path-format=absolute", "--git-path", "objects"])).stdout.trim();
  }

  /**
   * Resolves once every save so far is in git and no git program works in the folder any more: for
   * stopping, and before the folder is moved or deleted (Windows refuses that while a program is in it).
   */
  async drain(): Promise<void> {
    const quiet = async () => {
      for (let seen: unknown; seen !== this.gitQueue || this.busy.size; ) {
        seen = this.gitQueue;
        await Promise.allSettled([seen, ...this.busy]);
      }
    };
    await quiet();
    if (!this.owed.length) return;
    await this.serial(() => this.settle()).catch(() => undefined);
    await quiet();
  }

  private async track<T>(work: Promise<T>): Promise<T> {
    this.busy.add(work);
    try {
      return await work;
    } finally {
      this.busy.delete(work);
    }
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
    const changed = await this.changedPaths(from, to);
    // (a link that the push takes away itself is in nobody's way)
    const away = changed.find(({ path: p }) => !this.within(p) && !changed.some((c) => c.gone && p.startsWith(`${c.path}/`)));
    if (away) throw new VaultError(`${away.path} is behind a link in the notes folder on the Bubble server; memory only takes notes that are in that folder themselves.`, 409);
    try {
      await this.git(["merge", "--ff-only", "-q", to]);
    } catch {
      if (existsSync(path.join((await this.places()).dir, "MERGE_HEAD"))) throw new VaultError("a Git merge in the notes folder on the Bubble server isn't finished; finish it there, then push again", 409);
      throw new VaultError("Bubble AI is saving changes to the same notes right now; try again in a moment", 409);
    }
    const commits = (await this.git(["rev-list", `${from}..${to}`])).stdout.split("\n").filter(Boolean);
    this.attribute(commits, who);
    if (this.indexedHead === from) this.indexedHead = to;
    await this.reindexPaths(changed);
    return changed.map((c) => c.path);
  }

  /** Whether Bubble AI is saving this file, or renaming a folder it's in, right now. */
  private saves(p: string): boolean {
    if (!this.pending.size) return false;
    const key = this.folds() ? fold : (s: string) => s;
    const name = `${key(p)}/`;
    for (const busy of this.pending.keys()) if (name.startsWith(`${key(busy)}/`)) return true;
    return false;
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

  /** List a note that was just saved, by the name the disk has for it: its capitals may have changed outside since it was opened. */
  private enlist(p: string, raw: string, updatedAt: number): NoteMeta {
    const name = this.spelled(p);
    if (name !== p) this.unindex(p);
    return this.indexNote(name, raw, updatedAt);
  }

  private unindex(p: string) {
    this.db.transaction(() => this.unindexRows(p))();
  }

  private unindexRows(p: string) {
    this.db.prepare("DELETE FROM vault_notes WHERE path = ?").run(p);
    this.db.prepare("DELETE FROM vault_links WHERE src = ?").run(p);
    this.db.prepare("DELETE FROM vault_fts WHERE path = ?").run(p);
  }

  /**
   * Record one save in git just as it was made: the words these notes got, and the name that's `gone`. The disk isn't
   * asked again, so a note that has moved on or been deleted by now is no error, later saves have their own turn, and
   * what was changed outside meanwhile stays for the next look at the disk.
   */
  private commit(notes: Saved[], author: CommitAuthor, message: string, gone?: { path: string; before?: Buffer }) {
    const save = Object.assign(() => this.recordSave(notes, author, message, gone), { names: [...notes.map((n) => n.path), ...(gone ? [gone.path] : [])] });
    return this.serial(async () => {
      try {
        await this.settle();
        await save();
      } catch (e) {
        if (!isLocked(e)) {
          this.unrecorded(save.names);
          throw e;
        }
        // somebody keeps git to themselves (a commit by hand, with its editor open): the save is done, and gets its place in History once they let go
        this.owed.push(save);
      }
    });
  }

  /** Git refused a save. The notes are on the disk by now, and can be opened to somebody: their names count as used (see pathsEver). */
  private unrecorded(names: string[]) {
    const ins = this.db.prepare("INSERT OR IGNORE INTO vault_unrecorded (path) VALUES (?)");
    for (const p of names) ins.run(p);
  }

  /** Saves that git couldn't take yet, oldest first. */
  private owed: ((() => Promise<void>) & { names: string[] })[] = [];

  /** Record the saves git couldn't take. Nothing goes in ahead of them: it would take their words for somebody else's. */
  private async settle() {
    while (this.owed.length) {
      const save = this.owed[0];
      await save().catch((e) => {
        if (isLocked(e)) throw e;
        this.unrecorded(save.names);
      });
      this.owed.shift();
    }
  }

  private async recordSave(notes: Saved[], author: CommitAuthor, message: string, gone?: { path: string; before?: Buffer }) {
    // a note in conflict takes it along to its new name, and nothing of it goes in before it's settled
    if (gone && notes[0] && marked(notes[0].content) && (await this.follow(gone.path, notes[0].path))) [notes, gone] = [notes.slice(1), undefined];
    if (!notes.length && !gone) return;
    // renamed outside a moment ago, before anybody looked
    const withMarks = [...notes.map((n) => [n.path, marked(n.content) ? n.content : n.before] as const), ...(gone ? [[gone.path, gone.before] as const] : [])].filter(([, words]) => words && marked(words));
    if (withMarks.length) {
      const [known, conflicts] = [await this.known(), (await this.unmerged()).filter((e) => e.stage !== "1" && !isHiddenPath(e.path)).map((e) => e.path)];
      await this.renamedInConflict([...new Set(conflicts)], withMarks.filter(([p]) => !known.has(p) && !conflicts.includes(p)));
    }
    // (what doesn't wait for anything goes first, all at once: a note that's new is probably new to git too)
    const written = inTurn(8, notes, (n) => this.blob(n.path, n.content));
    const asked = inTurn(8, notes.filter((n) => !n.before), async (n) => [n.path, await this.tracks(this.spelled(n.path))] as const);
    for (const p of [written, asked]) p.catch(() => undefined);
    this.listedTo(await this.onTop(async (head, copy) => {
      const [index, staged, ids, taken] = await Promise.all([this.known(copy), this.staged(head, copy), written, asked.then((l) => new Map(l))]);
      const conflicts = [...staged].flatMap(([q, s]) => (s.open ? [q] : []));
      const takes = await inTurn(8, notes, async (n) => !index.has(n.path) && (taken.get(n.path) ?? this.tracks(this.spelled(n.path))));
      // what isn't new to git is known to it by the name it had before its capitals changed outside
      const alike = (p: string) => (this.folds() ? [...index.keys(), ...conflicts].filter((q) => fold(q) === fold(p)) : []);
      const out = new Set<string>();
      const into = new Map<string, Entry>();
      const here: string[] = [];
      // words this save replaces that git never got: typed outside a moment ago, before anybody looked (what a conflict that's open left there isn't)
      const typed = new Map<string, Entry>();
      const had = async (name: string, was: Entry | undefined, before?: Buffer) => {
        // (the index may have this save's words already, from a try that somebody's commit came before)
        const known = [was?.id, staged.get(name)?.last?.id];
        if (!before || staged.get(name)?.open || known.includes(idOf(before, known.find(Boolean)))) return;
        const id = await this.blob(name, before);
        if (!known.includes(id)) typed.set(name, { mode: was?.mode ?? "100644", id });
      };
      for (const [i, id] of ids.entries()) {
        const p = notes[i].path;
        const same = index.has(p) ? [p] : alike(p).filter((q) => this.onDisk(q) === this.onDisk(p));
        const name = index.has(p) ? p : this.spelled(p);
        const was = index.get(p) ?? index.get(same[0]);
        const mode = was?.mode ?? (takes[i] ? "100644" : "");
        if (was?.left || !mode.startsWith("100")) continue; // a link, or a note git is told to leave alone
        const at = same[0] ?? p;
        if (staged.get(at)?.open && marked(notes[i].content) && (await this.torn(notes[i].content, await this.unmerged(at)))) continue; // a line more in it doesn't settle its conflict
        for (const q of same) if (q !== name) out.add(q);
        into.set(name, { mode, id });
        here.push(name);
        await had(same[0] ?? name, was, notes[i].before);
      }
      let was = gone && (index.has(gone.path) || staged.has(gone.path) ? gone.path : alike(gone.path).find((q) => !existsSync(path.join(this.root, q)) || here.includes(this.spelled(q))));
      if (gone && was) {
        const entry = index.get(was) ?? staged.get(was)?.last;
        if (entry && !entry.left && entry.mode.startsWith("100")) await had(was, entry, gone.before);
      } else if (gone?.before && !notes.length && (await this.tracks(gone.path))) {
        // made outside a moment ago, and deleted before git knew of it. (Moved, its words go along, and its old name is nobody's business)
        await had(gone.path, undefined, gone.before);
        was = gone.path;
      }
      if (was && !here.includes(was)) out.add(was);
      const files = [...out, ...into.keys()];
      // what somebody staged outside in one of these notes is theirs and goes in first, under their own name. (Not this save's
      // own words, staged by somebody who stages whatever is there.) Whatever else they staged stays as it is
      const theirs = files.filter((f) => staged.get(f)?.open === false && staged.get(f)!.now?.id !== into.get(f)?.id);
      const outside = { author: OUTSIDE_AUTHOR, message: "Edited in Obsidian" };
      const steps: Step[] = [];
      if (theirs.length) steps.push({ out: theirs.filter((f) => !staged.get(f)!.now), into: new Map(theirs.flatMap((f) => (staged.get(f)!.now ? [[f, staged.get(f)!.now!] as const] : []))), ...outside });
      if (typed.size) steps.push({ out: [], into: typed, ...outside });
      /** How the commit before this save's own has a file. */
      const last = (f: string) => (typed.get(f) ?? (staged.has(f) && !theirs.includes(f) ? staged.get(f)!.last : index.get(f)))?.id;
      // git may never have seen the old name, or be told to leave the new one alone: then that name is nobody's business
      const what = gone && !was ? `Update ${here[0]}` : gone && notes.length && !here.length ? `Delete ${was}` : message;
      if (files.some((f) => last(f) !== into.get(f)?.id)) steps.push({ out, into, author, message: what });
      return { steps, alone: !staged.size, main: { out, into } };
    }));
  }

  /** Give files other names in git, with the words it has for them, and nothing else with it. */
  private async rename(names: Map<string, string>, index: Map<string, Entry>, author: CommitAuthor, message: string) {
    if (!names.size) return null;
    // words that lie ready there go in by the old name first, so this is a rename and nothing else
    await this.record([...names.keys()], OUTSIDE_AUTHOR, "Edited in Obsidian");
    const into = new Map<string, Entry>();
    for (const [p, to] of names) if (!index.has(to)) into.set(to, index.get(p)!);
    await this.enter(names.keys(), into);
    return this.record([...names].flat(), author, message);
  }

  /**
   * What's staged in git's index and not in this commit: how the index has it now, and how the commit had it last (or
   * nothing, where it isn't there). `open`: a conflict nobody settled yet.
   */
  private async staged(head: string | null, index?: string): Promise<Map<string, Staged>> {
    const file = index ?? (await this.places()).index;
    const sum = sumOf(file);
    if (sum && this.told?.sum === sum && this.told.staged?.head === head) return this.told.staged.files;
    const raw = ["--cached", "--raw", "--no-abbrev", "--no-renames", "-z"];
    const parts = (await this.git(head ? ["diff-index", ...raw, head] : ["diff", ...raw], { index })).stdout.split("\0");
    const entry = (mode: string, id: string) => (/^0+$/.test(id) ? undefined : { mode, id });
    const files = new Map(parts.flatMap((f, i) => {
      if (i % 2 === 0) return [];
      const [was, mode, last, id, how] = parts[i - 1].slice(1).split(" ");
      return [[f, { now: entry(mode, id), last: entry(was, last), open: how === "U" }] as const];
    }));
    if (sum && sumOf(file) === sum) this.told = { ...(this.told?.sum === sum && this.told), sum, staged: { head, files } };
    return files;
  }

  /**
   * What git said about its index, and about what's staged in it on top of that commit. As long as both are the same, to
   * the last byte, the answers are too, and it isn't asked again: each question is a process, and on Windows those are slow.
   */
  private told?: { sum: string; entries?: Map<string, Entry>; staged?: { head: string | null; files: Map<string, Staged> } };

  /** Git's index: the files it has, each with its mode and the id of its words. */
  private async known(index?: string): Promise<Map<string, Entry>> {
    const file = index ?? (await this.places()).index;
    const sum = sumOf(file);
    if (sum && this.told?.sum === sum && this.told.entries) return this.told.entries;
    const { stdout } = await this.git(["ls-files", "-s", "-v", "-z"], { index });
    const out = new Map<string, Entry>();
    for (const line of stdout.split("\0")) {
      const [tag, mode, id, stage] = line.slice(0, line.indexOf("\t")).split(" ");
      if (stage === "0") out.set(line.slice(line.indexOf("\t") + 1), { mode, id, ...(/[a-zS]/.test(tag) && { left: true }) });
    }
    if (sum && sumOf(file) === sum) this.told = { ...(this.told?.sum === sum && this.told), sum, entries: out };
    return out;
  }

  /** Change git's index in one step: these names out, these files in. Nothing of it is done when git refuses. */
  private async enter(out: Iterable<string>, into: Map<string, Entry>, index?: string) {
    const none = "0".repeat(this.tip?.length ?? 40);
    const lines = [
      ...[...out].map((p) => `0 ${none}\t${p}`),
      ...[...into].map(([p, { mode, id }]) => `${mode} ${id}\t${p}`),
    ];
    if (lines.length) await this.git(["update-index", "-z", "--index-info"], { input: lines.join("\0") + "\0", index });
  }

  /** Put a note's words in git's store. Returns their id. */
  private async blob(p: string, content: string | Buffer): Promise<string> {
    // The same words at the same moment go in one after the other: on Windows two programs can't write one file.
    const words = idOf(Buffer.from(content as string));
    const written = (this.writing.get(words) ?? Promise.resolve()).then(() => this.writeBlob(p, content));
    const turn = written.then(() => undefined, () => undefined);
    this.writing.set(words, turn);
    void turn.then(() => this.writing.get(words) === turn && this.writing.delete(words));
    return written;
  }
  private writing = new Map<string, Promise<void>>();

  private async writeBlob(p: string, content: string | Buffer): Promise<string> {
    // where git changes line ends by itself ("text=auto"), it leaves a note alone that it has with Windows ones already
    const asIs = content.includes("\r\n") && /^i\/(crlf|mixed)\s+\S+\s+attr\/(?!text\s)/.test((await this.git(["ls-files", "--eol", "--", p])).stdout);
    return (await this.git(["hash-object", "-w", "--stdin", asIs ? "--no-filters" : `--path=${p}`], { input: content })).stdout.trim();
  }

  /** Whether git takes this new file: not one that .gitignore leaves out, a link, or a file behind one. */
  private async tracks(p: string): Promise<boolean> {
    if (statOf(path.join(this.root, p))?.isSymbolicLink()) return false;
    // (this command refuses GIT_LITERAL_PATHSPECS, and only reads a ":" at the start as more than a name)
    return this.git(["check-ignore", "-q", "--", `./${p}`], { literal: false }).then(() => false, (e: { code?: unknown }) => e.code === 1);
  }

  /** Take these files into git's index as the disk has them now, or out of it when they're gone. One that git can't take is left out, and the rest goes in. */
  private async stage(files: string[], so = { took: false, refused: 0 }): Promise<void> {
    try {
      await this.git(["update-index", "--add", "--remove", "--replace", "-z", "--stdin"], { input: files.join("\0") + "\0" });
      so.took = true;
    } catch (e) {
      if (isLocked(e)) throw e;
      if (files.length === 1) {
        if (++so.refused === 20 && !so.took) throw e; // it takes nothing at all: that's not these files' fault (a full disk)
        return;
      }
      const half = files.length >> 1;
      await this.stage(files.slice(0, half), so);
      await this.stage(files.slice(half), so);
    }
  }

  /** A note's name as the disk spells it, with its accents joined where that's the same file: how git and the list have it. */
  private spelled(p: string): string {
    return this.joined(this.onDisk(p));
  }

  /** The name of a file on the disk with its accents joined, unless that's another file here. */
  private joined(f: string): string {
    const joined = f.normalize("NFC");
    return joined !== f && this.onDisk(joined) === this.onDisk(f) ? joined : f;
  }

  /** Whether this disk takes "Soup.md" and "soup.md" for one file. */
  private folds(): boolean {
    return (this.foldsNames ??= existsSync(path.join(this.root, ".GIT")));
  }
  private foldsNames?: boolean;

  /** Where git keeps this vault's things: ".git" in it, but for a worktree elsewhere. */
  private async places() {
    return (this.kept ??= await this.git(["rev-parse", "--absolute-git-dir", "--git-path", "index", "--git-path", "hooks"]).then(({ stdout }) => {
      const [dir, index, hooks] = stdout.split(/\r?\n/).map((p) => path.resolve(this.root, p));
      return { dir, index, hooks };
    }));
  }
  private kept?: { dir: string; index: string; hooks: string };

  /**
   * Put commits on top of the last one, all of them or none. What goes in is decided on a copy of git's index and on the
   * commit that's the last one then, and made apart from both. If somebody committed meanwhile, it's decided anew on top of
   * theirs. So whatever others do with git in that moment, nothing of theirs is taken along, or taken back.
   * `alone`: there's nothing in the index but the last commit and these. `main`: what git's own index gets.
   */
  private async onTop(decide: (head: string | null, copy: string) => Promise<{ steps: Step[]; alone: boolean; main?: Pick<Step, "out" | "into"> }>): Promise<{ from: string | null; to: string | null }> {
    const { dir, index, hooks } = await this.places();
    for (let tries = 1; ; tries++) {
      const from = this.tip ?? (await this.head());
      const apart = await fs.mkdtemp(path.join(dir, COPY));
      try {
        const copy = path.join(apart, "index");
        for (const until = Date.now() + 2000; ; await new Promise((r) => setTimeout(r, 50))) {
          try {
            await fs.copyFile(index, copy);
            break;
          } catch (e) {
            if ((e as NodeJS.ErrnoException).code === "ENOENT") break; // nothing in git yet
            if (Date.now() > until) throw e; // (on Windows a program that has it open keeps others out for a moment)
          }
        }
        const was = sumOf(copy);
        const { steps, alone, main } = await decide(from, copy);
        if (!steps.length) return { from, to: from };
        // Git's own index gets it before the commit is the last one: words that are staged and nowhere else are safe there,
        // while an index behind the last commit would look as if somebody had staged the old words
        const entered = main && this.enter(main.out, main.into);
        entered?.catch(() => undefined);
        const base = alone ? copy : path.join(apart, "own");
        if (!alone) await this.git(from ? ["read-tree", from] : ["read-tree", "--empty"], { index: base });
        let to = from;
        let said = "";
        let sum: string | undefined;
        for (const { out, into, author, message } of steps) {
          said = message.replace(/[\0-\x09\x0b-\x1f\x7f]+/g, " ");
          if (main || !alone) await this.enter(out, into, base); // (else it's all that's staged there)
          if (alone && steps.length === 1) sum = sumOf(base);
          const tree = (await this.git(["write-tree", "--missing-ok"], { index: base })).stdout.trim();
          to = (await this.git(["commit-tree", tree, ...(to ? ["-p", to] : []), "-m", said], { author })).stdout.trim();
        }
        await entered;
        if (await this.advance(from, to!, said, steps.at(-1)!.author)) {
          this.made += steps.length;
          // git's own index is the one this commit was made from, to the last byte, so there's no need to ask what's in it
          if (sum && sumOf(index) === sum) {
            const entries = was && this.told?.sum === was ? this.told.entries : undefined;
            for (const p of main?.out ?? []) entries?.delete(p);
            for (const [p, entry] of main?.into ?? []) entries?.set(p, entry);
            this.told = { sum, entries, staged: { head: to, files: new Map() } };
          }
          // (as after any commit: some people send their notes on with it)
          if (existsSync(path.join(hooks, "post-commit"))) await this.git(["hook", "run", "post-commit"]).catch(() => undefined);
          return { from, to };
        }
      } catch (e) {
        // The commit we took for the last one may not even be there any more: somebody put another history in its place while
        // the app runs (a backup, a new start). Then it's decided anew on what's there now.
        if (isLocked(e) || tries === 10 || (await this.head()) === from) throw e;
      } finally {
        await fs.rm(apart, { recursive: true, force: true }).catch(() => undefined); // (the save is done, whether that goes or not)
      }
      if (tries === 10) throw new Outrun("Something else keeps committing to these notes, so this couldn't be recorded yet.");
      await new Promise((r) => setTimeout(r, Math.random() * 20 * tries));
    }
  }

  /** Make `to` the last commit, if `from` still is. */
  private async advance(from: string | null, to: string, message: string, author: CommitAuthor): Promise<boolean> {
    try {
      await this.git(["update-ref", "-m", `commit: ${message}`, "HEAD", to, from ?? "0".repeat(to.length)], { author }); // (whose it was is noted too, as git commit does: see mend.ts)
      this.tip = to;
      return true;
    } catch (e) {
      if (isLocked(e) || (await this.head()) === from) throw e;
      return false;
    }
  }

  /** The list has these notes already, so it's up to date with that commit, unless something else came in before it. */
  private listedTo(made: { from: string | null; to: string | null } | null) {
    if (made && made.from === this.indexedHead) this.indexedHead = made.to;
  }

  /**
   * Finish a merge that somebody began and that has nothing left to settle, as git does it: with these files, or with
   * nothing more when the last conflict was settled by a save in the app. Until then git takes no pull and no push here.
   */
  private async finishMerge(files: string[], author: CommitAuthor, message: string) {
    const { dir } = await this.places();
    const under = (f: string) => existsSync(path.join(dir, f));
    if (!under("MERGE_HEAD") && !under("CHERRY_PICK_HEAD") && !under("REVERT_HEAD")) return null;
    const from = await this.head();
    const staged = await this.staged(from);
    // (what it changed in hidden files, which nobody sees here, belongs to it)
    if ([...staged].some(([f, s]) => s.open || !(files.includes(f) || isHiddenPath(f)))) return null;
    // with none of these files in it, only one that had stopped at a conflict: any other is held open by somebody on purpose
    const stopped = () => under("MERGE_HEAD") && /Conflicts:/.test(wordsAt(path.join(dir, "MERGE_MSG"))?.toString("utf8") ?? "");
    if (!files.some((f) => staged.has(f)) && !stopped()) return null;
    const by = ["--author", `${author.name} <${author.email}>`];
    const done = await this.git(["-c", "commit.gpgsign=false", "commit", "-q", "--no-verify", "-m", message, ...by], { author }).then(() => true, (e) => {
      if (isLocked(e)) throw e;
      return false; // then these files go in like any others
    });
    return done ? { from, to: await this.head() } : null;
  }

  /** Commit what's staged of these files, and nothing but them. */
  private async record(files: string[], author: CommitAuthor, message: string) {
    const merged = await this.finishMerge(files, author, message);
    if (merged || !files.length) return merged;
    return this.onTop(async (head, copy) => {
      const staged = await this.staged(head, copy);
      const ours = files.filter((f) => staged.get(f)?.open === false);
      const into = new Map(ours.flatMap((f) => (staged.get(f)!.now ? [[f, staged.get(f)!.now!] as const] : [])));
      return { steps: ours.length ? [{ out: ours.filter((f) => !into.has(f)), into, author, message }] : [], alone: ours.length === staged.size };
    });
  }

  /**
   * What `git commit` does by itself, and these commits are made without: note in the index which folders are as the last
   * commit has them, so the next one is quick, and pack a repository that's in many pieces.
   */
  private async tidy() {
    if (this.made < TIDY) return;
    this.unpacked += this.made;
    this.made = 0;
    await this.git(["write-tree", "--missing-ok"]).catch(() => undefined); // (not while a conflict is open)
    if (this.unpacked < 100) return;
    this.unpacked = 0;
    await this.git(["gc", "--auto", "--quiet"]).catch(() => undefined);
  }
  /** Commits since the index was tidied, and since it was asked whether to pack (the first look after a start asks too). */
  private made = TIDY;
  private unpacked = 100;

  /** git operations must not interleave (index.lock). */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.gitQueue.then(fn, fn);
    this.gitQueue = next.catch(() => undefined);
    return next;
  }

  /**
   * Run git in the vault. Another program using git here at that moment (Obsidian's Git plugin, a terminal) is waited
   * for. A lock that's still there after minutes was left by one that crashed, and would keep every save out: it goes.
   */
  private async git(args: string[], opts: GitOptions = {}): Promise<{ stdout: string; stderr: string }> {
    for (let until = 0, denied = 0; ; ) {
      try {
        return await this.track(this.runGit(args, opts));
      } catch (e) {
        // (on Windows nobody can write a file while another program has it open, such as the same words saved by it at this moment)
        if (process.platform === "win32" && /^(hash-object|write-tree|commit-tree)$/.test(args[0]) && /Permission denied/i.test(saidBy(e)) && denied++ < 5) {
          await new Promise((r) => setTimeout(r, 40 * denied));
          continue;
        }
        if (!isLocked(e)) throw e;
        until ||= Date.now() + (this.owed.length ? 200 : 2000); // (when it was in vain a moment ago, not that long again)
        const left = this.leftLock(saidBy(e));
        if (left) unlinkSync(left);
        else if (Date.now() > until) throw e;
        else await new Promise((r) => setTimeout(r, 50));
      }
    }
  }

  /** The lock git says is in its way, when it's this vault's and nobody can still be using it. */
  private leftLock(said: string): string | undefined {
    const name = /[\\/]\.git[\\/]([^\n]+?\.lock)'/.exec(said)?.[1];
    if (!name || name.split(/[\\/]/).includes("..")) return undefined;
    const lock = path.join(this.root, ".git", name);
    const since = statOf(lock)?.mtimeMs;
    return since && Date.now() - since > 10 * 60_000 ? lock : undefined;
  }

  private async runGit(args: string[], { author, input, index, literal = true, peek, env }: GitOptions) {
    const { name, email } = author ?? { name: "Bubble AI", email: "wisp@localhost" };
    const who = { name: /[^\s\x00-\x1f.,:;<>"'\\]/.test(name) ? name : "Somebody", email }; // (git takes no name of nothing but such signs)
    try {
      const run = exec(programPath("git"), args, {
        cwd: this.root,
        windowsHide: true,
        maxBuffer: 256 * 1024 * 1024,
        // a path names one note here: without this Git takes "*" or "[a]" in it for a pattern, and answers for others too
        // (nor does it go looking for a repository in the folders above, when this one is damaged)
        env: trustVaultGit({ ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !ELSEWHERE.test(k))), ...(index ? { GIT_INDEX_FILE: index } : {}), ...(peek ? { GIT_OPTIONAL_LOCKS: "0" } : {}), GIT_CEILING_DIRECTORIES: path.dirname(this.root), GIT_LITERAL_PATHSPECS: literal ? "1" : "0", GIT_COMMITTER_NAME: who.name, GIT_COMMITTER_EMAIL: who.email, GIT_AUTHOR_NAME: who.name, GIT_AUTHOR_EMAIL: who.email, ...env }),
      });
      run.child.stdin?.on("error", () => undefined); // git may stop before it has read it all: it says why itself
      run.child.stdin?.end(input);
      return await run;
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
 * Nor may Git clean up by itself after a merge, a fetch or a commit: 2.54 can run several at once, and
 * together they lose what was just saved (see mend.ts). Vault.tidy asks for it, and that's one at a time.
 */
export function trustVaultGit(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const n = Number(env.GIT_CONFIG_COUNT) || 0;
  return {
    ...env,
    GIT_CONFIG_COUNT: String(n + 2),
    [`GIT_CONFIG_KEY_${n}`]: "safe.directory",
    [`GIT_CONFIG_VALUE_${n}`]: "*",
    [`GIT_CONFIG_KEY_${n + 1}`]: "maintenance.auto",
    [`GIT_CONFIG_VALUE_${n + 1}`]: "false",
  };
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
    /** the note in the way, for the page to offer */
    readonly details?: string,
    /** somebody saved it in the meantime: with what's there now it may go through */
    readonly changed = false,
  ) {
    super(message);
  }
}

/** Do something that looks at a note and then saves it, and do it anew each time somebody saved the note in between. */
export async function unlessChanged<T>(save: () => Promise<T>): Promise<T> {
  for (let left = 10; ; left--)
    try {
      return await save();
    } catch (e) {
      if (!left || !(e instanceof VaultError && e.changed)) throw e;
    }
}

/** For a new note (`ifVersion: 0`): nothing instead of an error when there's one by that name by now. */
export const unlessTaken = (e: unknown): undefined => {
  if (!(e instanceof VaultError && e.status === 409)) throw e;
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

/** The notes in the vault. `all`: every file there, also pictures and links. */
async function walk(root: string, dir = "", all = false): Promise<string[]> {
  const out: string[] = [];
  // (a folder that can't be read, or that's gone by now, keeps the others from nothing)
  for (const e of await fs.readdir(path.join(root, dir), { withFileTypes: true }).catch((err) => { if (dir) return []; throw err; })) {
    if (e.name.startsWith(".")) continue;
    const rel = dir ? `${dir}/${e.name}` : e.name;
    // links to other places aren't followed: a note must really live in the vault
    if (e.isDirectory()) out.push(...(await walk(root, rel, all)));
    else if (all || (e.isFile() && e.name.toLowerCase().endsWith(".md"))) out.push(rel);
  }
  return out;
}
