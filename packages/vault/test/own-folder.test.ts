import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { execFileSync } from "node:child_process";
import nodeFs, { existsSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Vault, VaultError } from "../src/index.ts";

const me = { name: "Tester", email: "t@example.com" };
const THEIRS = "# Elsewhere\n\nplatypus, not a note, see [[Soup]]\n";
let base: string;
let dir: string;
let other: string;
let vault: Vault;

const abs = (p: string) => path.join(dir, p);
const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
/** A folder is linked the way every account may do it: on Windows that's a junction. */
const linkDir = (to: string, at: string) => fs.symlink(to, at, "junction");
const open = async (root: string) => {
  const v = new Vault(root, new Database(":memory:"));
  await v.init();
  return v;
};

beforeEach(async () => {
  base = await fs.mkdtemp(path.join(os.tmpdir(), "wisp-own-folder-"));
  dir = path.join(base, "vault");
  other = path.join(base, "other");
  await fs.mkdir(other);
  await fs.writeFile(path.join(other, "o.md"), THEIRS);
  vault = await open(dir);
});
afterEach(async () => {
  await vault.drain();
  await fs.rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** Nothing of the other folder shows anywhere in the notes, and nothing there changed. */
async function apart(v = vault) {
  expect(await fs.readdir(other)).toEqual(["o.md"]);
  expect(await fs.readFile(path.join(other, "o.md"), "utf8")).toBe(THEIRS);
  for (const again of [false, true]) {
    if (again) await v.reindex();
    expect(v.search("platypus")).toEqual([]);
    expect(v.list().filter((n) => n.title === "Elsewhere")).toEqual([]);
    expect(v.graph().nodes.filter((n) => n.title === "Elsewhere")).toEqual([]);
  }
  expect(execFileSync("git", ["log", "-p", "--all"], { cwd: v.root, encoding: "utf8" })).not.toContain("platypus");
}

/** Whatever can be asked about a note, asked about this one. None of it may bring back what's in the other folder. */
async function askAll(p: string) {
  const refused = async (what: Promise<unknown>) => expect(await what.then(() => "done", (e) => (e instanceof VaultError ? "refused" : String(e))), p).toBe("refused");
  await refused(vault.read(p));
  await refused(vault.write(p, "mine\n", me));
  await refused(vault.write(p, "mine\n", me, undefined, { ifVersion: 0 }));
  await refused(vault.append(p, "mine\n", me));
  await refused(vault.save(p, "mine\n", me));
  await refused(vault.save(p, "mine\n", me, { append: true, guard: true }));
  await refused(vault.move(p, "shared/taken.md", me));
  await refused(vault.move("shared/Soup.md", p, me));
  await refused(vault.linkMention(p, "shared/Soup.md", me));
  await refused(vault.mentions(p));
  expect(vault.has(p)).toBe(false);
  expect(await vault.movedTo(p)).toBeNull();
  expect(JSON.stringify([await vault.history(p), await vault.blame(p), vault.backlinks(p), vault.linksOut(p), await vault.hints(p, "platypus")])).not.toMatch(/platypus|Elsewhere/);
  expect(existsSync(abs("shared/taken.md"))).toBe(false);
  expect((await vault.read("shared/Soup.md")).content).toBe("soup\n");
}

describe("notes stay inside their folder", () => {
  beforeEach(() => vault.write("shared/Soup.md", "soup\n", me).then(() => undefined));

  it("with a linked folder in it", async () => {
    await linkDir(other, abs("shared/dir"));
    const loud = existsSync(abs("SHARED")) ? ["SHARED/DIR/O.md"] : [];
    for (const p of ["shared/dir/o.md", "shared/dir/new.md", "shared/dir/deep/er/new.md", ...loud]) await askAll(p);
    await expect(vault.remove("shared/dir/o.md", me)).rejects.toThrow(VaultError);
    await expect(vault.respell({ from: "shared/dir/sub", to: "shared/dir/Sub" }, me)).rejects.toThrow(VaultError);
    await vault.syncFromDisk();
    await apart();
  });

  it("with a linked file in it, which is deleted without what it leads to", async (t) => {
    if (process.platform === "win32") return t.skip(); // making links there takes extra rights
    await fs.symlink(path.join(other, "o.md"), abs("shared/x.md"));
    await askAll("shared/x.md");
    await vault.syncFromDisk();
    await askAll("shared/x.md");
    await vault.remove("shared/x.md", me);
    expect(existsSync(abs("shared/x.md"))).toBe(false);
    await apart();
  });

  it("with links to nothing in it", async (t) => {
    if (process.platform === "win32") return t.skip();
    await fs.symlink(path.join(other, "none.md"), abs("shared/none.md"));
    await fs.symlink(path.join(other, "nowhere"), abs("shared/nowhere"));
    await askAll("shared/none.md");
    await askAll("shared/nowhere/x.md");
    await apart();
  });

  it("with a link to a link, and to the folder above", async () => {
    await linkDir(other, abs("one"));
    await linkDir(abs("one"), abs("two"));
    await linkDir(base, abs("up"));
    for (const p of ["two/o.md", "up/other/o.md"]) await askAll(p);
    await apart();
  });

  it("where a folder of notes gives way to a link", async () => {
    await vault.write("shared/dir/o.md", "mine, about [[Soup]]\n", me);
    await vault.write("shared/dir/kept.md", "kept\n", me);
    await fs.rm(abs("shared/dir"), { recursive: true });
    await linkDir(other, abs("shared/dir"));
    // before anybody looked, and after
    for (const look of [false, true]) {
      if (look) await vault.syncFromDisk();
      expect(JSON.stringify([await vault.blame("shared/dir/o.md"), await vault.mentions("shared/Soup.md")])).not.toContain("platypus");
      await expect(vault.read("shared/dir/o.md")).rejects.toThrow(VaultError);
      await expect(vault.remove("shared/dir/o.md", me)).rejects.toThrow(VaultError);
      expect(vault.search("platypus")).toEqual([]);
    }
    expect(vault.list().map((n) => n.path)).toEqual(["shared/Soup.md"]);
    // its old words are still in the history
    expect((await vault.history("shared/dir/o.md")).length).toBeGreaterThan(0);
    await apart();
  });

  it("while links come and go", async () => {
    await vault.write("shared/dir/o.md", "mine\n", me);
    await vault.write("shared/linking.md", "see [[o]]\n", me);
    const swap = () => {
      renameSync(abs("shared/dir"), abs("shared/was"));
      symlinkSync(other, abs("shared/dir"), "junction");
    };
    const back = () => {
      rmSync(abs("shared/dir"));
      renameSync(abs("shared/was"), abs("shared/dir"));
    };
    // whoever makes a note is asked first, and that takes a while
    vault.making = async () => swap();
    await expect(vault.write("shared/dir/new.md", "x\n", me)).rejects.toThrow(VaultError);
    vault.making = () => {};
    back();
    // the last thing asked before a save, a delete and a move
    for (const act of [
      () => vault.write("shared/dir/o.md", "changed\n", me, undefined, { before: swap }),
      () => vault.remove("shared/dir/o.md", me, { before: swap }),
      () => vault.move("shared/dir/o.md", "shared/taken.md", me, { around: (rename) => (swap(), rename()) }),
      () => vault.move("shared/linking.md", "shared/dir/linking.md", me, { around: (rename) => (swap(), rename()) }),
    ]) {
      await expect(act()).rejects.toThrow();
      expect(await fs.readdir(other)).toEqual(["o.md"]);
      expect(await fs.readFile(path.join(other, "o.md"), "utf8")).toBe(THEIRS);
      back();
      expect(readFileSync(abs("shared/dir/o.md"), "utf8")).toBe("mine\n");
      expect(readFileSync(abs("shared/linking.md"), "utf8")).toBe("see [[o]]\n");
    }
    await apart();
    // and with nothing in the way it all works
    await vault.move("shared/dir/o.md", "shared/dir/p.md", me);
    expect((await vault.read("shared/linking.md")).content).toBe("see [[p]]\n");
  });

  it("goes by a note's own name: another one leading to it doesn't open it", async (t) => {
    if (process.platform === "win32") return t.skip();
    await vault.write("people/ana/diary.md", "secret\n", me);
    await fs.symlink(abs("people/ana/diary.md"), abs("shared/open.md"));
    await linkDir(abs("people/ana"), abs("shared/ana"));
    await vault.syncFromDisk();
    for (const p of ["shared/open.md", "shared/ana/diary.md"]) {
      // who may open it goes by this name
      expect(vault.onDisk(p)).toBe("people/ana/diary.md");
      expect(vault.listed(p)).toBe("people/ana/diary.md");
      await expect(vault.read(p)).rejects.toThrow(VaultError);
      await expect(vault.write(p, "x\n", me)).rejects.toThrow(VaultError);
    }
    // nor what belongs to the tools
    await fs.symlink(abs(".git/config"), abs("shared/config.md"));
    await expect(vault.read("shared/config.md")).rejects.toThrow(VaultError);
    await expect(vault.write("shared/config.md", "x\n", me)).rejects.toThrow(VaultError);
    expect(vault.search("secret").map((h) => h.path)).toEqual(["people/ana/diary.md"]);
    expect((await vault.read("people/ana/diary.md")).content).toBe("secret\n");
  });

  it("whatever else Git counts in", async () => {
    await linkDir(other, abs("shared/dir"));
    const git = vault["git"].bind(vault);
    const taken: string[] = [];
    vault["git"] = async (args, opts) => {
      if (args[0] === "update-index") taken.push(String(opts?.input));
      const said = await git(args, opts);
      return args[0] === "status" ? { ...said, stdout: `${said.stdout}?? shared/dir/o.md\0?? shared/dir/more/p.md\0` } : said;
    };
    await fs.writeFile(abs("shared/typed.md"), "typed outside\n");
    await vault.syncFromDisk();
    vault["git"] = git;
    expect(taken.join()).toContain("shared/typed.md");
    expect(taken.join()).not.toMatch(/o\.md|p\.md/);
    await apart();
  });

  it("a note that can't be opened is still there after a save that didn't go through", async (t) => {
    if (process.platform === "win32" || !process.getuid?.()) return t.skip(); // it can be, there and then
    await fs.chmod(abs("shared/Soup.md"), 0);
    await expect(vault.write("shared/Soup.md", "x\n", me)).rejects.toThrow();
    await fs.chmod(abs("shared/Soup.md"), 0o600);
    expect(await fs.readFile(abs("shared/Soup.md"), "utf8")).toBe("soup\n");
  });

  it("leaves a linked .gitignore to whoever keeps it elsewhere", async (t) => {
    if (process.platform === "win32") return t.skip();
    const root = path.join(base, "dotfiles");
    await fs.mkdir(root);
    // (a folder that's linked to a drive that isn't there keeps nothing from opening either)
    await fs.symlink(path.join(base, "gone"), path.join(root, "shared"));
    await fs.writeFile(path.join(base, "ignore"), "*.log\n");
    await fs.symlink(path.join(base, "ignore"), path.join(root, ".gitignore"));
    await (await open(root)).drain();
    expect(await fs.readFile(path.join(base, "ignore"), "utf8")).toBe("*.log\n");
  });
});

describe("a notes folder that is itself reached by a link", () => {
  it("works as any other", async () => {
    const real = path.join(base, "iCloud", "Ideas");
    await fs.mkdir(real, { recursive: true });
    await fs.writeFile(path.join(real, "Old.md"), "from Obsidian\n");
    await linkDir(path.join(base, "iCloud"), path.join(base, "cloud"));
    const v = await open(path.join(base, "cloud", "Ideas"));
    expect(v.list().map((n) => n.path)).toEqual(["Old.md"]);
    await v.write("shared/new/a.md", "one\n", me);
    await v.append("shared/new/a.md", "two\n", me);
    await v.write("shared/b.md", "see [[a]]\n", me);
    await v.move("shared/new/a.md", "shared/c.md", me);
    expect((await v.read("shared/c.md")).content).toBe("one\ntwo\n");
    expect((await v.read("shared/b.md")).content).toBe("see [[c]]\n");
    await fs.writeFile(path.join(real, "shared", "d.md"), "typed outside\n");
    await v.syncFromDisk();
    await v.remove("Old.md", me);
    expect(v.list().map((n) => n.path)).toEqual(["shared/b.md", "shared/c.md", "shared/d.md"]);
    await fs.appendFile(path.join(real, "shared", "d.md"), "and not seen yet\n");
    expect((await v.blame("shared/d.md")).map((b) => [b.author, b.lines])).toEqual([["Edited in Obsidian", ["typed outside"]], ["Not Committed Yet", ["and not seen yet"]]]);
    expect(await fs.readFile(path.join(real, "shared", "c.md"), "utf8")).toBe("one\ntwo\n");
    await linkDir(other, path.join(real, "shared", "dir"));
    await expect(v.read("shared/dir/o.md")).rejects.toThrow(VaultError);
    await expect(v.write("shared/dir/o.md", "x\n", me)).rejects.toThrow(VaultError);
    await apart(v);
    await v.drain();
  });

  it("on a drive that can't say where a folder really is, and says it isn't there", async () => {
    const native = realpathSync.native;
    realpathSync.native = ((p: string) => {
      throw Object.assign(new Error(`ENOENT: no such file or directory, realpath '${p}'`), { code: "ENOENT" });
    }) as typeof native;
    try {
      vault = await open(dir);
      await vault.write("shared/a.md", "one\n", me);
      expect((await vault.read("shared/a.md")).content).toBe("one\n");
      await vault.reindex();
      expect(vault.list().map((n) => n.path)).toEqual(["shared/a.md"]);
      await expect(vault.read("shared/gone.md")).rejects.toThrow("note not found");
      await linkDir(other, abs("ext"));
      await expect(vault.write("ext/o.md", "mine\n", me)).rejects.toThrow(/link to another place/);
    } finally {
      realpathSync.native = native;
    }
    await apart();
  });

  it("under a folder that only the way through is open for, as on a company's drive", async () => {
    await vault.write("shared/a.md", "one\n", me);
    // looking at every folder on the way, from the top, is refused there
    const real = nodeFs.realpathSync;
    nodeFs.realpathSync = Object.assign(() => {
      throw Object.assign(new Error("EPERM: operation not permitted, lstat"), { code: "EPERM" });
    }, { native: real.native }) as never;
    syncBuiltinESMExports();
    try {
      await vault.write("shared/new.md", "new\n", me);
      await vault.write("agents/ada/memory.md", "new\n", me);
      await vault.move("shared/a.md", "shared/moved.md", me);
      expect((await vault.read("shared/moved.md")).content).toBe("one\n");
    } finally {
      nodeFs.realpathSync = real;
      syncBuiltinESMExports();
    }
    expect(vault.list().map((n) => n.path)).toEqual(["agents/ada/memory.md", "shared/moved.md", "shared/new.md"]);
  });

  it("goes along when that link leads to another place, and comes back when the folder does", async () => {
    const at = path.join(base, "notes");
    await linkDir(dir, at);
    const v = await open(at);
    await v.write("shared/a.md", "one\n", me);
    await fs.rm(at);
    await fs.cp(dir, path.join(base, "moved"), { recursive: true });
    await linkDir(path.join(base, "moved"), at);
    await v.write("shared/a.md", "two\n", me);
    expect(await fs.readFile(path.join(base, "moved", "shared", "a.md"), "utf8")).toBe("two\n");
    expect(await fs.readFile(abs("shared/a.md"), "utf8")).toBe("one\n");
    await v.drain();
  });

  it("with other capitals and accents it's the same note where the disk says so", async () => {
    await vault.write("shared/Été/Crème.md", "one\n", me);
    const same = existsSync(abs("SHARED"));
    for (const p of ["SHARED/été/crème.md".normalize("NFD"), "shared/Été/Crème.md".normalize("NFD")])
      if (existsSync(abs(p))) expect((await vault.read(p)).content).toBe("one\n");
    if (same) await vault.write("shared/ÉTÉ/CRÈME.md", "two\n", me);
    expect((await vault.read("shared/Été/Crème.md")).content).toBe(same ? "two\n" : "one\n");
  });
});
