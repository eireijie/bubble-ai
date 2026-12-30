import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { placeIn, wordsOf } from "./inside.ts";

/**
 * Git can lose what it wrote in the last moments: when several of its clean-ups run at once (2.54 did that, see
 * Vault.tidy), or in a power cut. Every save is refused then, or the history ends in the middle. The notes themselves are
 * on the disk all along, and here git gets back what it lost, exactly as it was.
 *
 * What can't be made again stays lost, and the branch is never moved back to an older commit: who may open a note goes by
 * the names there have been, so a history that forgets some could let somebody in.
 */

/** Runs git in the vault, in English, with another index than its own when one is named, and gives what it printed; throws when git fails. */
export type RunGit = (args: string[], opts?: { input?: string; index?: string }) => Promise<string>;

/** A commit as git noted it in the branch's log. */
interface Noted {
  before: string;
  id: string;
  who: string;
  at: number;
  zone: string;
  what: string;
}

/** A commit's files, or the index's: "<mode> <id>" by path. */
type Files = Map<string, string>;

/** At most this many ways are tried to put a lost commit's files together from what changed. */
const GUESSES = 100;
/** The longest the newest commit is worked on when the vault is opened: the desktop app waits 90 seconds for its server. */
const PATIENCE_MS = 30_000;

/**
 * Get back what's missing of the newest commit, or of git's index, which has what goes into the next one: without them
 * nothing can be saved. Returns whether anything was: then what differs on the disk is still to be saved.
 */
export async function mendNewest(run: RunGit, root: string, patience = 1000): Promise<boolean> {
  const git = asking(run, root);
  const index = await git.place("index");
  const cut = await damaged(git, index, patience);
  if (cut) await fs.rename(index, `${index}.damaged`);
  /** The index again, as the newest commit has it. */
  const renew = async () => {
    await fs.rm(`${index}.lock`, { force: true });
    await run(["reset", "-q"]).catch(() => undefined);
  };
  // a clone that leaves things out on purpose isn't missing them (and would go and fetch them)
  if (await git.ok(["config", "--get-regexp", "^(extensions\\.partialclone|remote\\..*\\.promisor)$"])) {
    if (cut) await renew();
    return cut;
  }
  const whole = async () => (await git.ok(["rev-list", "--objects", "--quiet", "--no-walk", "HEAD"])) && !(await wordless(run)).length;
  for (let looks = 1; !(await whole()); looks++) {
    if (looks < 4) {
      await new Promise((r) => setTimeout(r, patience)); // somebody's clean-up may be moving things right now
      continue;
    }
    // what a power cut left empty counts as there, and would never be written again
    const until = Date.now() + PATIENCE_MS;
    const shut = !(await git.opens("HEAD"));
    const objects = await git.place("objects");
    for (const dir of (await fs.readdir(objects)).filter((d) => /^[0-9a-f]{2}$/.test(d)))
      for (const name of (await fs.readdir(path.join(objects, dir))).filter((n) => /^[0-9a-f]+$/.test(n))) {
        const file = path.join(objects, dir, name);
        if ((await fs.stat(file)).size === 0) await fs.rm(file, { force: true });
      }
    await remakeLost(run, root, until).catch(() => undefined);
    // the words git is missing of notes, where the disk still has them (one that reads differently by now is saved as it is)
    const names = (await wordless(run)).flatMap(([name, id]) => (says(root, name, id) ? [name] : []));
    // all at once, but for names that would read as something else in a list, and those behind one that can't be read
    await run(["hash-object", "-w", "--stdin-paths"], { input: names.map((n) => (/^"|[\r\n]/.test(n) ? "" : `${n}\n`)).join("") }).catch(() => undefined);
    for (const [name, id] of names.length ? await wordless(run) : []) if (Date.now() < until && says(root, name, id)) await run(["hash-object", "-w", "--", name]).catch(() => undefined);
    // left by a save that broke off: with no newest commit to go on from, nobody can be in the middle of one
    if (shut) await fs.rm(`${index}.lock`, { force: true });
    if (cut) await renew();
    return true;
  }
  if (cut) await renew();
  return cut;
}

/**
 * Whether git's index is damaged, as a power cut can leave it. It ends with a checksum of all that's before it. Git doesn't
 * look at that: it reads on, trips over what it makes of it, and refuses every save.
 */
async function damaged(git: ReturnType<typeof asking>, index: string, patience: number): Promise<boolean> {
  const all = await fs.readFile(index).catch(() => null);
  if (!all) return false; // there's none, or it can't be read now
  if (all.toString("latin1", 0, 4) !== "DIRC") return true;
  // some are written without one, by a setting that may not be known here, and some have a part in another file, which
  // can be lost: then git says whether it can read it. (Not only for a moment, as when another program has it open)
  const reads = async () => {
    for (let looks = 1; !(await git.ok(["ls-files", "-s", "-z"])); looks++) {
      if (looks === 4) return false;
      await new Promise((r) => setTimeout(r, patience));
    }
    return true;
  };
  if (!all.subarray(-20).some(Boolean)) return !(await reads());
  const fits = (kind: string, size: number) => createHash(kind).update(all.subarray(0, -size)).digest().equals(all.subarray(-size));
  return (!fits("sha1", 20) && !fits("sha256", 32)) || !(await reads());
}

/** Make the commits again that are missing further back, where the history would end. Saves can go on meanwhile. */
export async function mendHistory(run: RunGit, root: string): Promise<void> {
  const git = asking(run, root);
  /** What's missing, in short; "" when nothing is. */
  const lost = async () => {
    const { gone } = await git.log();
    if (!gone.size && (await git.ok(["rev-list", "--quiet", "HEAD"]))) return "";
    return createHash("sha256").update([...gone].join()).digest("hex");
  };
  const now = await lost();
  // not again at every start, when it was in vain. (By a name that Vault.init doesn't take for a leftover)
  const tried = await git.place("lost-to-bubble");
  if (!now || (await fs.readFile(tried, "utf8").catch(() => "")) === now) return;
  await remakeLost(run, root);
  const left = await lost();
  if (left) await fs.writeFile(tried, left);
}

/** The files in git's index whose words it's missing, and what those are called. */
async function wordless(run: RunGit): Promise<[name: string, id: string][]> {
  const files = [...(await filesOf(run))].flatMap(([name, f]): [string, string][] => (f.startsWith("100") ? [[name, f.split(" ")[1]]] : []));
  const gone = await missing(run, files.map(([, id]) => id));
  return files.filter(([, id]) => gone.has(id));
}

/** Whether a file in the vault (never one that a link leads to) says these words, with its line ends or with git's. */
function says(root: string, name: string, id: string): boolean {
  try {
    const abs = placeIn(root, name);
    if (!abs) return false;
    const words = wordsOf(abs);
    return [words, Buffer.from(words.toString("latin1").replaceAll("\r\n", "\n"), "latin1")].some((w) => sha(id).update(`blob ${w.length}\0`).update(w).digest("hex") === id);
  } catch {
    return false; // it isn't there, or can't be read
  }
}

/**
 * Make lost commits again, exactly as they were. Git noted who made each, when, and what it was called; which files were
 * in it shows between the commit before it and the one after, and among the folders and words that nothing uses any more.
 * A commit's id is made from all of that, so it's either the very same one or it isn't kept.
 */
async function remakeLost(run: RunGit, root: string, until = Infinity): Promise<void> {
  const git = asking(run, root);
  const { noted, gone } = await git.log();
  const has = (id: string) => !gone.has(`${id}^{tree}`);
  // with little time, only the newest and those right before it (the others have mendHistory's)
  let first = 0;
  if (until < Infinity) for (first = noted.length - 1; first > 0 && !has(noted[first - 1].id); ) first--;
  const index = await git.place(`bubble-mend-${randomUUID()}`);
  const mine = new Set<string>();
  let unused: ReturnType<typeof git.unused> | undefined;
  try {
    for (const [i, c] of noted.entries()) {
      if (i < first || (has(c.id) && !(i === noted.length - 1 && !(await git.opens(c.id))))) continue;
      if (!c.what.startsWith("commit: ") || !has(c.before) || !(await git.opens(c.before))) continue;
      // git may still have the commit itself, and only not know any more which files were in it
      const known = /^tree (\S+)/.exec(await run(["cat-file", "commit", c.id]).catch(() => ""))?.[1];
      const is = (tree: string) => (known ? tree === known : !!wording(c, tree));
      const later = noted.slice(i + 1).find((n) => has(n.id))?.id;
      const [before, after] = [await filesOf(run, c.before), await filesOf(run, later && (await git.opens(later)) ? later : undefined)];
      const changed = [...new Set([...before.keys(), ...after.keys()])].filter((name) => before.get(name) !== after.get(name));

      // what its name says it did, whatever became of those notes right after
      const said = c.what.slice("commit: ".length);
      const [, note] = /^(?:Update|Append to) (.+)$/.exec(said) ?? [];
      const [, from, to] = /^Move (.+?) -> (.+?)(?: and update links in \d+ notes?)?$/.exec(said) ?? [];
      const [, end] = /^Delete (.+)$/.exec(said) ?? [];
      const told = new Map<string, string | undefined>(from ? [[from, undefined], [to, before.get(from)]] : end ? [[end, undefined]] : []);
      const touched = [...new Set([...changed, ...told.keys(), ...(note ? [note] : [])])];

      await run(["read-tree", c.before], { index });
      /** Its folders, if these files changed in it and no others. */
      const folders = async (files: Map<string, string | undefined>) => {
        const input = touched.map((name) => `${(files.has(name) ? files : before).get(name) ?? `0 ${"0".repeat(c.id.length)}`}\t${name}\0`).join("");
        await run(["update-index", "-z", "--index-info"], { input, index });
        const tree = (await run(["write-tree", "--missing-ok"], { index })).trim();
        mine.add(tree);
        return tree;
      };
      const find = async (): Promise<string | undefined> => {
        let left = GUESSES;
        for (const files of guesses(changed, after, c.what, told)) {
          if (!left-- || Date.now() > until) break;
          const tree = await folders(files);
          if (is(tree)) return tree;
        }
        const { trees, words } = await (unused ??= git.unused(mine));
        const whole = trees.find(is);
        if (whole) return whole;
        // a note that was saved again right after: what it said in between is in neither of them
        const used = new Set([...before.values(), ...after.values()].map((f) => f.split(" ")[1]));
        const others = words.filter((id) => !used.has(id));
        for (const name of [...new Set([...(note ? [note] : []), ...touched])].slice(0, 8)) {
          const mode = (after.get(name) ?? before.get(name) ?? "100644").split(" ")[0];
          const would = await foldersWith(run, c.before, name, mode);
          for (const [n, id] of others.entries()) {
            if (n % 200 === 199) await new Promise((r) => setImmediate(r)); // (others are waiting)
            if (Date.now() > until) return undefined;
            if (is(would(id))) return folders(new Map([[name, `${mode} ${id}`]]));
          }
        }
        return undefined;
      };
      const tree = await find();
      if (!tree) continue;
      const text = known ? undefined : wording(c, tree);
      if (text) await run(["hash-object", "-t", "commit", "-w", "--stdin"], { input: text });
      gone.delete(`${c.id}^{tree}`);
    }
  } finally {
    await Promise.all(["", ".lock"].map((end) => fs.rm(index + end, { force: true })));
  }
}

/** Which of the files that changed may have changed in a commit, the likeliest first. `told`: what its name says. */
function* guesses(changed: string[], after: Files, what: string, told: Map<string, string | undefined>): Generator<Map<string, string | undefined>> {
  const only = (names: string[]) => new Map(names.map((name) => [name, after.get(name)]));
  if (told.size) {
    yield told;
    yield new Map([...only(changed), ...told]);
  }
  yield only(changed.filter((name) => what.includes(name)));
  yield only(changed);
  for (const name of changed) {
    yield only([name]);
    yield only(changed.filter((n) => n !== name));
  }
  if (changed.length <= 6) for (let some = 1; some < 1 << changed.length; some++) yield only(changed.filter((_, i) => some & (1 << i)));
}

/** The commit's own text, when it had this tree. It was made a moment before it was noted, and began a moment before that. */
function wording(c: Noted, tree: string): string | undefined {
  for (let made = c.at; made >= c.at - 3; made--)
    for (let began = made; began >= made - 3; began--) {
      const text = `tree ${tree}\nparent ${c.before}\nauthor ${c.who} ${began} ${c.zone}\ncommitter ${c.who} ${made} ${c.zone}\n\n${c.what.slice("commit: ".length)}\n`;
      const id = sha(c.id).update(`commit ${Buffer.byteLength(text)}\0${text}`).digest("hex");
      if (id === c.id) return text;
    }
  return undefined;
}

/** The kind of hash a repository's ids are. */
const sha = (id: string) => createHash(id.length === 64 ? "sha256" : "sha1");

/** Works out what a commit's top folder would be called if this note said other words. Nothing is written: there can be thousands to try. */
async function foldersWith(run: RunGit, commit: string, note: string, mode: string): Promise<(words: string) => string> {
  const parts = note.split("/");
  const around: [Buffer, Buffer][] = [];
  // in git's order: a folder comes where its name with a slash would
  const key = (name: string, folder: boolean) => Buffer.from(folder ? `${name}/` : name);
  for (let depth = parts.length - 1; depth >= 0; depth--) {
    const file = depth === parts.length - 1;
    const listed = await run(["ls-tree", "-z", `${commit}:${parts.slice(0, depth).join("/")}`]).catch(() => ""); // (a new folder)
    const others = listed.split("\0").flatMap((line) => {
      const m = /^0*(\d+) (\w+) (\w+)\t(.+)$/s.exec(line);
      return m && m[4] !== parts[depth] ? [{ mode: m[1], folder: m[2] === "tree", id: m[3], name: m[4] }] : [];
    });
    const raw = (e: (typeof others)[number]) => Buffer.concat([Buffer.from(`${e.mode} ${e.name}\0`), Buffer.from(e.id, "hex")]);
    const at = others.filter((e) => Buffer.compare(key(e.name, e.folder), key(parts[depth], !file)) < 0).length;
    around.push([Buffer.concat([...others.slice(0, at).map(raw), Buffer.from(`${file ? mode : "40000"} ${parts[depth]}\0`)]), Buffer.concat(others.slice(at).map(raw))]);
  }
  return (words) =>
    around.reduce((id, [before, after]) => {
      const own = Buffer.from(id, "hex");
      return sha(id).update(`tree ${before.length + own.length + after.length}\0`).update(before).update(own).update(after).digest("hex");
    }, words);
}

function asking(run: RunGit, root: string) {
  const ok = (args: string[]) =>
    run([...PLAIN, ...args]).then(
      () => true,
      (e) => {
        if (typeof (e as { code?: unknown }).code !== "number") throw e; // git didn't answer
        return false;
      },
    );
  /** Where git keeps this. */
  const place = async (name: string) => path.resolve(root, (await run(["rev-parse", "--git-path", name])).trim());
  return {
    ok,
    place,
    /** whether a commit is there with all of its folders */
    opens: (commit: string) => ok(["ls-tree", "-r", "-d", "--name-only", commit]),
    /** What git noted about the branch's commits, oldest first, and which of them it hasn't got (as "<id>^{tree}"). */
    async log() {
      const branch = (await run(["symbolic-ref", "-q", "HEAD"])).trim(); // (throws when it's on none)
      const noted = (await fs.readFile(await place(`logs/${branch}`), "utf8")).split("\n").flatMap((line): Noted[] => {
        const m = /^([0-9a-f]{40,64}) ([0-9a-f]{40,64}) (.*>) (\d+) ([-+]\d{4})\t(.*)$/.exec(line);
        return m ? [{ before: m[1], id: m[2], who: m[3], at: Number(m[4]), zone: m[5], what: m[6] }] : [];
      });
      return { noted, gone: await missing(run, noted.map((c) => `${c.id}^{tree}`)) };
    },
    /** Folders and words that nothing git has leads to (`but` these), with the words in those folders: what lost commits had is among them. */
    async unused(but: Set<string>) {
      // (it fails, as things are missing, and says what it found all the same)
      const said = await run([...PLAIN, "fsck", "--connectivity-only", "--no-progress"]).catch((e) => String((e as { stdout?: unknown }).stdout ?? ""));
      const ends = (kind: string) => [...said.matchAll(new RegExp(`^dangling ${kind} (\\w+)$`, "gm"))].map((m) => m[1]);
      const trees = ends("tree").filter((id) => !but.has(id));
      const words = new Set(ends("blob"));
      for (const tree of trees.slice(0, GUESSES)) for (const f of (await filesOf(run, tree).catch((): Files => new Map())).values()) words.add(f.split(" ")[1]);
      return { trees, words: [...words] };
    },
  };
}

/** Git's list of its commits, made for speed, can go on naming one that's gone. */
const PLAIN = ["-c", "core.commitGraph=false"];

/** Which of these git doesn't have. */
async function missing(run: RunGit, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const said = await run([...PLAIN, "cat-file", "--batch-check"], { input: `${ids.join("\n")}\n` });
  return new Set(said.split("\n").flatMap((line) => (line.endsWith(" missing") ? [line.slice(0, -" missing".length)] : [])));
}

/** A commit's files, or those in the index (but for the ones in an open conflict). */
async function filesOf(run: RunGit, commit?: string): Promise<Files> {
  const said = await run(commit ? ["ls-tree", "-r", "-z", commit] : ["ls-files", "-s", "-z"]);
  const files: Files = new Map();
  for (const line of said.split("\0")) {
    const m = commit ? /^(\d+) \w+ (\w+)\t(.+)$/s.exec(line) : /^(\d+) (\w+) 0\t(.+)$/s.exec(line);
    if (m) files.set(m[3], `${m[1]} ${m[2]}`);
  }
  return files;
}
