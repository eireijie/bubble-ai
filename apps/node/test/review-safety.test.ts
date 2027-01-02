import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mergeBranch, prepareCheckout } from "../src/git.ts";
import { branchDiff, branchFiles, runChecks } from "../src/review.ts";

// many small git commands, on busy machines
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const posix = process.platform !== "win32";
let tmp: string;
let state: string;
let repo: string;
let work: string;
let away: string;
const w = { repo: "", branch: "wisp/nova/x", base: "main" };
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd, stdio: "pipe" }).toString();
const write = (file: string, text: string | Buffer) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const commit = () => {
  git(work, "add", "-A");
  git(work, "commit", "-qm", "work");
};
// a junction needs no rights on Windows, where a file link does
const linkDir = (to: string, at: string) => fs.symlinkSync(to, at, "junction");
const read = (file: string) => branchFiles(state, { ...w, file }) as Promise<{ text: string; truncated: boolean; binary: boolean }>;
const text = (file: string) => read(file).then((r) => r.text, () => "");

beforeEach(async () => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bubble-review-")));
  state = path.join(tmp, "state");
  repo = path.join(tmp, "shop");
  away = path.join(tmp, "away");
  write(path.join(away, "secret.txt"), "TOPSECRET\n");
  write(path.join(repo, "src", "secret.txt"), "harmless\n");
  git(repo, "init", "-q", "-b", "main");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "init");
  w.repo = repo;
  work = await prepareCheckout(state, "nova", { ...w, mode: "work" });
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("reading a file of the checkout", () => {
  it.runIf(posix)("shows a link as where it points, never what's there", async () => {
    fs.symlinkSync(path.join(away, "secret.txt"), path.join(work, "notes"));
    expect((await read("notes")).text).toBe(path.join(away, "secret.txt"));
    const d = await branchDiff(state, w);
    expect(d.patch).toContain("new file mode 120000");
    expect(d.patch).not.toContain("TOPSECRET");
    commit();
    expect((await branchDiff(state, w)).patch).not.toContain("TOPSECRET");
    expect((await read("notes")).text).toBe(path.join(away, "secret.txt"));
  });

  it("reads nothing through a folder that is a link", async () => {
    linkDir(away, path.join(work, "out"));
    await expect(read("out/secret.txt")).rejects.toThrow(/isn't in the repo/);
    const d = await branchDiff(state, w);
    expect(d.patch).not.toContain("TOPSECRET");
    const t = (await branchFiles(state, w)) as { tree: string[] };
    expect(t.tree).not.toContain("out/secret.txt");
  });

  it("shows nothing from outside when a tracked folder is swapped for a link", async () => {
    fs.rmSync(path.join(work, "src"), { recursive: true });
    linkDir(away, path.join(work, "src"));
    await expect(read("src/secret.txt")).rejects.toThrow(/isn't in the repo/);
    expect((await branchDiff(state, w)).patch).not.toContain("TOPSECRET");
  });

  it("reads nothing when the checkout itself, or a folder it's in, is a link", async () => {
    for (const at of [work, path.dirname(work)]) {
      fs.renameSync(at, `${at}.kept`);
      const to = at === work ? away : path.join(tmp, "other");
      if (at !== work) write(path.join(to, path.basename(work), "secret.txt"), "TOPSECRET\n");
      linkDir(to, at);
      expect(await text("secret.txt")).not.toContain("TOPSECRET");
      await expect(branchDiff(state, w)).rejects.toThrow(/is a link now/);
      fs.rmSync(at, { recursive: true, force: true });
      fs.renameSync(`${at}.kept`, at);
    }
  });

  it("isn't fooled by a folder swapped for a link between the check and the read", async () => {
    const src = path.join(work, "src");
    const open = fs.openSync;
    vi.spyOn(fs, "openSync").mockImplementationOnce((file, ...rest) => {
      fs.renameSync(src, `${src}.kept`);
      linkDir(away, src);
      const fd = open(file, ...(rest as [fs.OpenMode]));
      fs.rmSync(src, { recursive: true, force: true });
      fs.renameSync(`${src}.kept`, src);
      return fd;
    });
    expect(await text("src/secret.txt")).not.toContain("TOPSECRET");
  });

  it("never opens Git's own folder, by any case or through a link", async () => {
    // the repo's own folder is a checkout too, with its settings under .git
    git(repo, "worktree", "remove", "--force", work);
    git(repo, "checkout", "-q", w.branch);
    await expect(read(".git/config")).rejects.toThrow(/isn't in the repo/);
    await expect(read(".GIT/config")).rejects.toThrow(/isn't in the repo/);
    linkDir(path.join(repo, ".git"), path.join(repo, "g"));
    await expect(read("g/config")).rejects.toThrow(/isn't in the repo/);
  });

  it("reads only the start of a huge file, committed or not", async () => {
    write(path.join(work, "big.txt"), "a".repeat(600 * 1024));
    for (const pass of [0, 1]) {
      if (pass) commit();
      const r = await read("big.txt");
      expect([r.truncated, r.text.length]).toEqual([true, 256 * 1024]);
    }
    git(repo, "worktree", "remove", "--force", work);
    const r = await read("big.txt");
    expect([r.truncated, r.text.length]).toEqual([true, 256 * 1024]);
  });

  it.runIf(posix)("doesn't wait on a pipe", async () => {
    execFileSync("mkfifo", [path.join(work, "pipe")]);
    await expect(read("pipe")).rejects.toThrow(/isn't a file/);
  });

  it.runIf(posix)("won't take its checks from a package.json that is a link", async () => {
    write(path.join(away, "package.json"), JSON.stringify({ scripts: { test: "echo TOPSECRET" } }));
    fs.symlinkSync(path.join(away, "package.json"), path.join(work, "package.json"));
    await expect(runChecks(state, w)).rejects.toThrow(/no package.json/);
  });
});

describe("new files that aren't in Git yet", () => {
  it("are in the diff and its counts, and the agent's index is left alone", async () => {
    write(path.join(work, "new", "a.txt"), "one\ntwo\n");
    write(path.join(work, "bin"), Buffer.from([1, 0, 2]));
    write(path.join(work, "big.txt"), "a\n".repeat(200 * 1024));
    write(path.join(work, ".gitignore"), "skip.log\n");
    write(path.join(work, "skip.log"), "noise\n");
    const index = path.resolve(work, git(work, "rev-parse", "--git-path", "index").trim());
    const before = [git(work, "status", "--porcelain"), git(work, "ls-files", "--stage"), fs.readFileSync(index)];
    const d = await branchDiff(state, w);
    expect([git(work, "status", "--porcelain"), git(work, "ls-files", "--stage"), fs.readFileSync(index)]).toEqual(before);
    expect(d.uncommitted).toBe(true);
    expect(d.files).toContainEqual({ path: "new/a.txt", add: 2, del: 0, status: "A" });
    expect(d.files.map((f) => f.path).sort()).toEqual([".gitignore", "big.txt", "bin", "new/a.txt"]);
    expect(d.patch).toContain("@@ -0,0 +1,2 @@\n+one\n+two\n");
    expect(d.patch).toContain("Binary files /dev/null and b/bin differ");
    expect(d.patch).toContain("Too large to show");
    expect(d.patch.length).toBeLessThan(2000);
  });

  it("count as uncommitted on their own", async () => {
    write(path.join(work, "only.txt"), "x\n");
    expect((await branchDiff(state, w)).uncommitted).toBe(true);
  });
});

describe("names beyond plain ASCII", () => {
  const odd = ["café.txt", "two words.txt", ...(posix ? ['say "hi".txt', "line\nbreak.txt", "tab\there.txt"] : [])].sort();

  it("come through the diff and the list as they are", async () => {
    for (const name of odd) write(path.join(work, name), "x\n");
    for (const committed of [false, true]) {
      if (committed) commit();
      const d = await branchDiff(state, w);
      expect(d.files.map((f) => f.path).sort()).toEqual(odd);
      expect(d.files.every((f) => f.add === 1 && f.status === "A")).toBe(true);
      expect(d.patch).toContain("diff --git a/café.txt b/café.txt");
      expect(((await branchFiles(state, w)) as { tree: string[] }).tree).toEqual(expect.arrayContaining(odd));
      for (const name of odd) expect((await read(name)).text).toBe("x\n");
    }
  });

  it("are named by their new name after a rename", async () => {
    fs.renameSync(path.join(work, "src", "secret.txt"), path.join(work, "src", "né w.txt"));
    commit();
    expect((await branchDiff(state, w)).files).toEqual([{ path: "src/né w.txt", add: 0, del: 0, status: "R" }]);
  });
});

describe("merging work that isn't committed", () => {
  it("is refused, for changed and for new files, and takes nothing", async () => {
    write(path.join(work, "done.txt"), "done\n");
    commit();
    for (const file of ["src/secret.txt", "later.txt"]) {
      write(path.join(work, file), "not committed\n");
      await expect(mergeBranch(state, w)).rejects.toThrow(/isn't committed yet/);
      expect(fs.existsSync(path.join(repo, "done.txt"))).toBe(false);
      git(work, "checkout", "-q", "--", ".");
      fs.rmSync(path.join(work, "later.txt"), { force: true });
    }
    await expect(mergeBranch(state, w)).resolves.toMatch(/^Merged/);
  });

  it("is refused when the checkout can't be read", async () => {
    write(path.join(work, "done.txt"), "done\n");
    commit();
    fs.renameSync(work, `${work}.kept`);
    linkDir(away, work);
    await expect(mergeBranch(state, w)).rejects.toThrow(/can't tell whether/);
  });
});
