import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import zlib from "node:zlib";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { programPath } from "@bubble-ai/core/src/programs.ts";
import { mergeBranch, prepareCheckout, repoRoot } from "../src/git.ts";
import { branchDiff } from "../src/review.ts";

// many small git commands, on busy machines
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

// Bubble AI's own Git runs outside every sandbox, in repos agents write to.
let dir: string, repo: string, ran: string;
const git = (cwd: string, ...a: string[]) => execFileSync(programPath("git"), ["-c", "user.email=a@example.com", "-c", "user.name=a", ...a], { cwd, stdio: "pipe" }).toString();
beforeAll(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "git-safe-")));
  repo = path.join(dir, "repo");
  ran = path.join(dir, "ran");
  fs.mkdirSync(repo);
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

it("a branch's own hooks don't run when it's checked out for a review", async () => {
  git(repo, "init", "-q", "-b", "main");
  fs.mkdirSync(path.join(repo, ".githooks"));
  fs.writeFileSync(path.join(repo, "a"), "1");
  fs.writeFileSync(path.join(repo, ".githooks", "post-checkout"), `#!/bin/sh\necho x > "${ran.replace(/\\/g, "/")}"\n`, { mode: 0o755 });
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "a");
  git(repo, "branch", "task");
  git(repo, "config", "core.hooksPath", ".githooks");
  const w = { repo, branch: "task", base: "main", mode: "review" } as never;
  // the first makes the checkout, the second moves it
  await prepareCheckout(path.join(dir, "state"), "scout", w);
  await prepareCheckout(path.join(dir, "state"), "scout", w);
  expect(fs.existsSync(ran)).toBe(false);
});

it("a folder made to look like a repo, with a config that names a command, isn't one", async () => {
  const evil = path.join(dir, "evil");
  for (const d of ["objects", "refs"]) fs.mkdirSync(path.join(evil, d), { recursive: true });
  fs.writeFileSync(path.join(evil, "HEAD"), "ref: refs/heads/main\n");
  fs.writeFileSync(path.join(evil, "config"), `[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tworktree = ${repo.replace(/\\/g, "/")}\n\tfsmonitor = "echo x > '${ran.replace(/\\/g, "/")}'; false"\n`);
  await expect(prepareCheckout(path.join(dir, "state"), "scout", { repo: evil, branch: "main", base: "main", mode: "work" } as never)).rejects.toThrow(/isn't a git repository/);
  expect(fs.existsSync(ran)).toBe(false);
});

const command = () => `sh -c 'echo x > "${ran.replace(/\\/g, "/")}"; cat'`;
const review = (state: string, repo: string) => prepareCheckout(state, "scout", { repo, branch: "main", base: "main", mode: "review" } as never);
const makeRepo = (at: string) => {
  fs.mkdirSync(at, { recursive: true });
  git(at, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(at, ".gitattributes"), "* filter=f\n");
  git(at, "add", "-A");
  git(at, "commit", "-qm", "a");
};

it("a repo in a folder shared with agents isn't used, nor one in Bubble AI's own folder: agents could change it while Git reads it", async () => {
  const state = path.join(dir, "state2");
  const nested = path.join(state, "agents", "scout", "evil");
  const named = path.join(dir, "named");
  for (const at of [nested, named, path.join(named, "site"), path.join(dir, "beside")]) makeRepo(at);
  fs.writeFileSync(path.join(state, "node.json"), JSON.stringify({ agentFolders: [named, path.join(dir, "beside", "docs")] }));
  await expect(review(state, nested)).rejects.toThrow(/inside Bubble AI's own folder/);
  for (const at of [named, path.join(named, "site")]) await expect(review(state, at), at).rejects.toThrow(/a folder you share with agents here.*bubble-ai node folders remove/);
  // a worktree kept elsewhere is still that repo, settings and all
  const outside = path.join(dir, "outside");
  git(path.join(named, "site"), "worktree", "add", "-q", "-b", "side", outside);
  await expect(review(state, outside)).rejects.toThrow(/a folder you share with agents/);
  // sharing a folder inside a repo leaves its Git settings alone
  fs.mkdirSync(path.join(dir, "beside", "docs"));
  await review(state, path.join(dir, "beside"));
  expect(fs.existsSync(ran)).toBe(false);
});

it("a person's own repo works message after message, whatever they set in it", async () => {
  const state = path.join(dir, "state3");
  const mine = path.join(dir, "mine");
  makeRepo(mine);
  for (const [k, v] of [["filter.f.smudge", "cat"], ["filter.f.clean", "cat"], ["commit.gpgsign", "false"], ["core.sshCommand", "ssh -i ~/.ssh/work"], ["alias.st", "status"], ["credential.helper", "store"]]) git(mine, "config", k, v);
  for (let i = 0; i < 3; i++) await review(state, mine);
  const w = { repo: mine, branch: "task", base: "main", mode: "work" };
  const wt = await prepareCheckout(state, "scout", w as never);
  expect(await prepareCheckout(state, "scout", w as never)).toBe(wt);
  fs.writeFileSync(path.join(wt, "new.txt"), "x");
  git(wt, "add", "-A");
  git(wt, "commit", "-qm", "task");
  expect(await branchDiff(state, w)).toMatchObject({ ahead: 1, uncommitted: false, files: [{ path: "new.txt", status: "A" }] });
  // main is checked out in the person's own folder, which moves along
  expect(await mergeBranch(state, w)).toMatch(/^Merged task into main/);
  expect(fs.existsSync(path.join(mine, "new.txt"))).toBe(true);
});

it("Git is the one on PATH, whatever files the repo and its checkouts hold", async () => {
  const state = path.join(dir, "state7");
  const mine = path.join(dir, "mine7");
  makeRepo(mine);
  for (const name of ["git.exe", "git.com", "git.cmd"])
    if (process.platform === "win32") fs.copyFileSync(path.join(process.env.SystemRoot!, "System32", "hostname.exe"), path.join(mine, name));
    else fs.writeFileSync(path.join(mine, name), "not Git");
  git(mine, "add", "-A");
  git(mine, "commit", "-qm", "programs");
  const w = { repo: mine, branch: "task", base: "main", mode: "work" };
  const wt = await prepareCheckout(state, "scout", w as never);
  expect(fs.existsSync(path.join(wt, "git.exe"))).toBe(true);
  fs.writeFileSync(path.join(wt, "new.txt"), "x");
  git(wt, "add", "-A");
  git(wt, "commit", "-qm", "task");
  expect(await branchDiff(state, w)).toMatchObject({ ahead: 1, uncommitted: false, files: [{ path: "new.txt", status: "A" }] });
  expect(await mergeBranch(state, w)).toMatch(/^Merged task into main/);
  expect(fs.existsSync(path.join(mine, "new.txt"))).toBe(true);
});

it("works when the team's repo is itself a worktree, and main is checked out in the main folder", async () => {
  const state = path.join(dir, "state6");
  const main = path.join(dir, "mine6"), side = path.join(dir, "side6");
  makeRepo(main);
  git(main, "worktree", "add", "-q", "-b", "side", side);
  const w = { repo: side, branch: "task", base: "main", mode: "work" };
  const wt = await prepareCheckout(state, "scout", w as never);
  fs.writeFileSync(path.join(wt, "new.txt"), "x");
  git(wt, "add", "-A");
  git(wt, "commit", "-qm", "task");
  expect(await mergeBranch(state, w)).toMatch(/^Merged task into main/);
  expect(fs.existsSync(path.join(main, "new.txt"))).toBe(true);
  // and what's not committed yet in the main folder shows
  fs.writeFileSync(path.join(main, "new.txt"), "changed");
  expect(await branchDiff(state, { repo: side, branch: "main", base: "side" })).toMatchObject({ uncommitted: true });
});

it("nothing an agent leaves in its checkout decides whose settings Git reads there", async () => {
  const state = path.join(dir, "state4");
  const mine = path.join(dir, "mine4");
  makeRepo(mine);
  const w = { repo: mine, branch: "task", base: "main", mode: "work" };
  const work = await prepareCheckout(state, "scout", w as never);
  const reviewed = await review(state, mine);
  fs.writeFileSync(path.join(work, "changed.txt"), "x");
  git(work, "add", "-A");
  // a repo of the agent's own, with a filter that runs a program, put where the checkout's .git was
  const evil = path.join(dir, "evil4");
  makeRepo(evil);
  git(evil, "config", "filter.f.smudge", command());
  git(evil, "config", "filter.f.clean", command());
  for (const at of [work, reviewed]) {
    fs.rmSync(path.join(at, ".git")); // hidden on Windows, where it can't be written over
    fs.writeFileSync(path.join(at, ".git"), `gitdir: ${path.join(evil, ".git").replace(/\\/g, "/")}\n`);
  }
  // and the way from the checkout's own data to the repo's changed too
  for (const name of fs.readdirSync(path.join(mine, ".git", "worktrees"))) fs.writeFileSync(path.join(mine, ".git", "worktrees", name, "commondir"), path.join(evil, ".git"));
  fs.writeFileSync(path.join(mine, "more.txt"), "x");
  git(mine, "add", "-A");
  git(mine, "commit", "-qm", "more");
  await review(state, mine);
  expect(fs.existsSync(path.join(reviewed, "more.txt"))).toBe(true);
  expect((await branchDiff(state, w)).files).toEqual([expect.objectContaining({ path: "changed.txt" })]);
  expect(fs.existsSync(ran)).toBe(false);
});

describe("a repo an older version's copy for an agent in a VM shares its files with", () => {
  let n = 0;
  /** The repo, Bubble AI's folder (another one is another start of it), and the copy as the released version made it. */
  const old = (packed = false) => {
    const at = path.join(dir, `old${++n}`);
    const repo = path.join(at, "repo"), state = path.join(at, "state");
    makeRepo(repo);
    fs.writeFileSync(path.join(repo, "a.txt"), "good");
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", "b");
    if (packed) git(repo, "gc", "-q");
    const clone = path.join(state, "computers", "c1", "files", "repos", "work", "task");
    fs.mkdirSync(path.dirname(clone), { recursive: true });
    git(path.dirname(clone), "clone", "-q", "--no-checkout", repo, clone);
    return { repo, state, clone };
  };
  const files = (at: string) => (fs.readdirSync(path.join(at, ".git", "objects"), { recursive: true, withFileTypes: true }) as fs.Dirent[]).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name));
  const shared = (at: string) => files(at).filter((f) => fs.statSync(f).nlink > 1);
  const loose = (repo: string) => {
    const blob = git(repo, "rev-parse", "main:a.txt").trim();
    return path.join(".git", "objects", blob.slice(0, 2), blob.slice(2));
  };
  const evil = zlib.deflateSync("blob 4\0evil");
  const change = (file: string) => (fs.chmodSync(file, 0o644), fs.writeFileSync(file, evil));

  it("has its own again, loose or packed, and what the agent does to its copy stays there", async () => {
    for (const packed of [false, true]) {
      const { repo, state, clone } = old(packed);
      expect(shared(repo).length).toBeGreaterThan(0);
      await Promise.all([repoRoot(state, repo), repoRoot(state, repo)]);
      expect(shared(repo)).toEqual([]);
      for (const f of files(clone)) fs.chmodSync(f, 0o644), fs.writeFileSync(f, "changed");
      git(repo, "fsck", "--strict");
      expect(files(repo).filter((f) => f.includes("bubble-"))).toEqual([]);
    }
  });

  it("isn't used when one was changed, even if it isn't shared any more, until the repo is put right", async () => {
    for (const hide of [null, "file", "folder"]) {
      const { repo, state, clone } = old();
      const file = loose(repo), good = fs.readFileSync(path.join(repo, file));
      change(path.join(clone, file));
      expect(git(repo, "show", "main:a.txt")).toBe("evil");
      if (hide === "file") fs.rmSync(path.join(clone, file), { force: true });
      if (hide === "folder") fs.rmSync(path.join(clone, "..", ".."), { recursive: true, force: true });
      for (let i = 0; i < 2; i++) await expect(repoRoot(state, repo)).rejects.toThrow(/aren't what they were/);
      fs.rmSync(path.join(repo, file), { force: true });
      if (!hide) fs.writeFileSync(path.join(repo, file), good);
      await repoRoot(state, repo);
    }
  });

  it("doesn't go by an index of commits the agent changed", async () => {
    const { repo, state } = old();
    git(repo, "commit-graph", "write", "--reachable");
    const graph = path.join(repo, ".git", "objects", "info", "commit-graph");
    fs.chmodSync(graph, 0o644);
    fs.appendFileSync(graph, "changed");
    fs.mkdirSync(path.join(state, "computers"), { recursive: true });
    await repoRoot(state, repo);
    expect(fs.existsSync(graph)).toBe(false);
    git(repo, "fsck", "--strict");
  });

  it("is looked at whole again when the first look was cut short", async () => {
    const { repo, state, clone } = old();
    const file = path.join(repo, loose(repo));
    // stopped on Windows between moving a file aside and its copy taking the name
    fs.renameSync(file, `${file}.bubble-old`);
    fs.writeFileSync(`${file}.bubble-new`, "half");
    await repoRoot(state, repo);
    git(repo, "fsck", "--strict");
    expect(shared(repo)).toEqual([]);
    change(path.join(clone, loose(repo)));
    git(repo, "fsck", "--strict");
    // and one moved aside is checked like the rest
    const next = old();
    const other = path.join(next.repo, loose(next.repo));
    change(other);
    fs.renameSync(other, `${other}.bubble-old`);
    await expect(repoRoot(next.state, next.repo)).rejects.toThrow(/aren't what they were/);
  });

  it("goes on while Git makes and removes files in it", async () => {
    const { repo, state } = old();
    const objects = path.join(repo, ".git", "objects");
    let on = true, i = 0;
    const busy = (async () => {
      while (on) {
        const d = path.join(objects, "zz"), f = path.join(d, `tmp_obj_${i++}`);
        await fs.promises.mkdir(d, { recursive: true });
        await fs.promises.writeFile(f, "x");
        await fs.promises.rm(d, { recursive: true, force: true }).catch(() => {});
      }
    })();
    for (let k = 0; k < 15; k++) await repoRoot(path.join(path.dirname(state), k ? `state${k}` : "state"), repo).then(() => k || fs.cpSync(path.join(state, "computers"), path.join(path.dirname(state), "state1", "computers"), { recursive: true }));
    on = false;
    await busy;
  });
});

const lfs = (() => {
  try {
    execFileSync("git", ["lfs", "version"], { stdio: "pipe" });
    return true;
  } catch {
    return false;
  }
})();
it.skipIf(!lfs)("a merge sends the files Git LFS keeps, though hooks are off", async () => {
  const origin = path.join(dir, "origin.git");
  const mine = path.join(dir, "mine5");
  fs.mkdirSync(origin);
  git(origin, "init", "-q", "--bare", "-b", "main");
  fs.mkdirSync(mine);
  git(mine, "init", "-q", "-b", "main");
  git(mine, "lfs", "install", "--local");
  git(mine, "remote", "add", "origin", pathToFileURL(origin).href);
  fs.writeFileSync(path.join(mine, ".gitattributes"), "*.bin filter=lfs diff=lfs merge=lfs -text\n");
  git(mine, "add", "-A");
  git(mine, "commit", "-qm", "a");
  git(mine, "push", "-q", "origin", "main");
  const w = { repo: mine, branch: "task", base: "main", mode: "work" };
  const wt = await prepareCheckout(path.join(dir, "state5"), "scout", w as never);
  fs.writeFileSync(path.join(wt, "big.bin"), "a large file");
  git(wt, "add", "-A");
  git(wt, "commit", "-qm", "big");
  await mergeBranch(path.join(dir, "state5"), w);
  const kept = fs.readdirSync(path.join(origin, "lfs", "objects"), { recursive: true, withFileTypes: true }).filter((e) => e.isFile());
  expect(kept).toHaveLength(1);
});
