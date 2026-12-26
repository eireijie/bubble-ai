import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { prepareCheckout } from "../src/git.ts";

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
