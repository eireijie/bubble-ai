import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { mergeBranch, prepareCheckout } from "../src/git.ts";
import { branchDiff } from "../src/review.ts";

// many small git commands, on busy machines
vi.setConfig({ testTimeout: 60_000 });

// Bubble AI's own Git runs outside every sandbox, in repos agents write to.
let dir: string, repo: string, ran: string;
const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.email=a@example.com", "-c", "user.name=a", ...a], { cwd, stdio: "pipe" }).toString();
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

it("a repo in a folder shared with agents can't bring settings that run a program, and one in Bubble AI's own folder isn't used", async () => {
  const state = path.join(dir, "state2");
  const nested = path.join(state, "agents", "scout", "evil");
  const named = path.join(dir, "named");
  const shared = path.join(named, "site");
  for (const at of [nested, shared]) makeRepo(at);
  fs.writeFileSync(path.join(state, "node.json"), JSON.stringify({ agentFolders: [named] }));
  await expect(review(state, nested)).rejects.toThrow(/inside Bubble AI's own folder/);
  // what git, husky and gh leave in an ordinary repo
  for (const [k, v] of [["core.hooksPath", ".husky/_"], ["user.email", "a@example.com"], ["remote.origin.gh-resolved", "base"], ["branch.main.merge", "refs/heads/main"], ["submodule.lib.url", "https://example.com/lib"], ["gc.auto", "0"], ["core.quotepath", "off"]]) git(shared, "config", k, v);
  await review(state, shared);
  for (const k of ["filter.f.smudge", "include.path", "core.sshCommand", "diff.x.textconv", "gc.recentObjectsHook", "maintenance.gc.x"]) {
    git(shared, "config", k, k === "include.path" ? "../elsewhere" : command());
    await expect(review(state, shared), k).rejects.toThrow(new RegExp(`Git setting ${k}`, "i"));
    git(shared, "config", "--unset", k);
  }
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
