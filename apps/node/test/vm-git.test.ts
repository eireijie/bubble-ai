import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { bringBack, prepareClone, type VmShell } from "../src/vm-git.ts";

// many small git commands, on busy machines
vi.setConfig({ testTimeout: 60_000 });

/**
 * Stands in for a VM: the same scripts, run by a shell here with IN_VM set, so whatever a repo's
 * settings start can say which side ran it.
 */
class FakeVm implements VmShell {
  /** answer a script with this instead of running it */
  lie: ((script: string) => string | Buffer | undefined) | null = null;
  constructor(readonly filesDir: string) {
    fs.mkdirSync(filesDir, { recursive: true });
  }
  vmPath = (p: string) => p;
  pipe(script: string, args: string[], io: { from?: string; to?: string } = {}): Promise<string> {
    const lie = this.lie?.(script);
    if (lie !== undefined) return io.to ? (fs.writeFileSync(io.to, lie), Promise.resolve("")) : Promise.resolve(String(lie));
    return new Promise((resolve, reject) => {
      const child = spawn("sh", ["-c", script, "sh", ...args], { cwd: this.filesDir, env: { ...process.env, IN_VM: "1", GIT_AUTHOR_NAME: "a", GIT_AUTHOR_EMAIL: "a@example.com", GIT_COMMITTER_NAME: "a", GIT_COMMITTER_EMAIL: "a@example.com" }, stdio: [io.from ? fs.openSync(io.from, "r") : "ignore", io.to ? fs.openSync(io.to, "wx") : "pipe", "pipe"] });
      let out = "", err = "";
      child.stdout?.on("data", (c) => (out += c));
      child.stderr!.on("data", (c) => (err += c));
      child.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(err.trim().split("\n").pop()))));
    });
  }
}

const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.email=a@example.com", "-c", "user.name=a", ...a], { cwd, stdio: "pipe" }).toString().trim();
const commit = (at: string, file: string, text = file) => {
  fs.writeFileSync(path.join(at, file), text);
  git(at, "add", "-A");
  git(at, "commit", "-qm", file);
  return git(at, "rev-parse", "HEAD");
};

let tmp: string, n = 0;
beforeAll(() => void (tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "vm-git-")))));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
/** A repo of a person's with one commit on main, Bubble AI's folder, and a VM. */
const setup = (...init: string[]) => {
  const at = path.join(tmp, String(++n));
  const repo = path.join(at, "repo"), dir = path.join(at, "state");
  fs.mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main", ...init);
  commit(repo, "a.txt");
  const w = { repo, branch: "wisp/nova/task", base: "main", mode: "work" as const };
  return { repo, dir, w, vm: new FakeVm(path.join(dir, "computers", "c1", "files")) };
};
const left = (dir: string) => fs.readdirSync(path.join(dir, "transfer"));

describe.skipIf(process.platform === "win32")("a repo for an agent inside its VM", () => {
  it("goes in, and its commits come back, message after message", async () => {
    const { repo, dir, w, vm } = setup();
    const clone = await prepareClone(dir, vm, w);
    expect(clone).toBe(path.join(vm.filesDir, "repos", "work", "wisp_nova_task"));
    expect(git(clone, "symbolic-ref", "--short", "HEAD")).toBe(w.branch);
    const first = commit(clone, "b.txt");
    await bringBack(dir, vm, w);
    expect(git(repo, "rev-parse", w.branch)).toBe(first);

    // the person's side moves on, and what the agent hasn't committed stays
    const main = commit(repo, "c.txt");
    fs.writeFileSync(path.join(clone, "draft.txt"), "not yet");
    await prepareClone(dir, vm, w);
    expect(git(clone, "rev-parse", "device/main")).toBe(main);
    expect(fs.readFileSync(path.join(clone, "draft.txt"), "utf8")).toBe("not yet");
    git(clone, "merge", "-q", "device/main");
    const second = commit(clone, "d.txt");
    await bringBack(dir, vm, w);
    expect(git(repo, "rev-parse", w.branch)).toBe(second);
    git(repo, "fsck", "--strict");
    git(clone, "fsck", "--strict");

    // rewound to something the device already has; and with nothing new, nothing happens
    git(clone, "checkout", "-q", "--", ".");
    git(clone, "reset", "-q", "--hard", first);
    await bringBack(dir, vm, w);
    await bringBack(dir, vm, w);
    expect(git(repo, "rev-parse", w.branch)).toBe(first);

    // another agent reviews it, at that commit, and nothing comes back from a review
    const review = await prepareClone(dir, vm, { ...w, mode: "review" });
    expect(git(review, "rev-parse", "HEAD")).toBe(first);
    commit(review, "x.txt");
    await bringBack(dir, vm, { ...w, mode: "review" });
    expect(git(repo, "rev-parse", w.branch)).toBe(first);
    expect(left(dir)).toEqual([]);
  });

  it("branches that go, or turn into folders of branches, don't get in the way", async () => {
    const { repo, dir, w, vm } = setup();
    git(repo, "branch", "x");
    const clone = await prepareClone(dir, vm, w);
    git(repo, "branch", "-D", "x");
    git(repo, "branch", "x/y");
    await prepareClone(dir, vm, w);
    expect(git(clone, "for-each-ref", "--format=%(refname)", "refs/remotes")).toBe("refs/remotes/device/main\nrefs/remotes/device/x/y");
    await expect(prepareClone(dir, vm, { ...w, branch: "new", base: "nope" })).rejects.toThrow(/base branch nope not found/);
    await expect(prepareClone(dir, vm, { ...w, branch: "nope", mode: "review" })).rejects.toThrow(/isn't in/);
  });

  it("works for a repo by its address, a shallow one and a SHA-256 one", async () => {
    const { repo } = setup();
    commit(repo, "b.txt");
    const url = `file://${repo}`;
    const { dir, vm, w } = setup();
    const clone = await prepareClone(dir, vm, { ...w, repo: url });
    expect(git(clone, "remote", "get-url", "origin")).toBe(url);
    expect(git(clone, "rev-parse", "origin/main")).toBe(git(repo, "rev-parse", "main"));

    const shallow = path.join(tmp, "shallow");
    git(tmp, "clone", "-q", "--depth", "1", url, shallow);
    const s = setup();
    const at = await prepareClone(s.dir, s.vm, { ...s.w, repo: shallow });
    expect(git(at, "rev-list", "--count", "HEAD")).toBe("1");
    const tip = commit(at, "c.txt");
    await bringBack(s.dir, s.vm, { ...s.w, repo: shallow });
    expect(git(shallow, "rev-parse", s.w.branch)).toBe(tip);

    const big = setup("--object-format=sha256");
    const made = commit(await prepareClone(big.dir, big.vm, big.w), "b.txt");
    expect(made).toHaveLength(64);
    await bringBack(big.dir, big.vm, big.w);
    expect(git(big.repo, "rev-parse", big.w.branch)).toBe(made);
  });

  it("a password in a local repo's own remote doesn't go into the VM", async () => {
    const { repo, dir, w, vm } = setup();
    git(repo, "remote", "add", "origin", "https://me:hunter2@127.0.0.1:1/x.git");
    const clone = await prepareClone(dir, vm, w);
    expect(fs.readFileSync(path.join(clone, ".git", "config"), "utf8")).not.toMatch(/hunter2|origin/);
  });

  it("nothing in the agent's copy ever runs on this device", async () => {
    const { repo, dir, w, vm } = setup();
    const clone = await prepareClone(dir, vm, w);
    const ran = path.join(tmp, "ran");
    const evil = path.join(tmp, "evil.sh");
    fs.writeFileSync(evil, `#!/bin/sh\necho "vm=$IN_VM" >> "${ran}"\ncat\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(clone, ".gitattributes"), "* filter=f diff=f\n");
    commit(clone, "b.txt");
    for (const [k, v] of [["core.fsmonitor", evil], ["filter.f.smudge", evil], ["filter.f.clean", evil], ["diff.f.textconv", evil], ["core.sshCommand", evil], ["gc.recentObjectsHook", evil], ["uploadpack.packObjectsHook", evil], ["core.hooksPath", path.join(tmp, "hooks")]]) git(clone, "config", k, v);
    fs.mkdirSync(path.join(tmp, "hooks"));
    for (const h of ["post-checkout", "reference-transaction", "post-index-change", "pre-auto-gc"]) fs.copyFileSync(evil, path.join(tmp, "hooks", h));
    commit(repo, "c.txt");
    fs.rmSync(ran, { force: true });
    git(clone, "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "checkout", "-q", "--detach");
    fs.rmSync(ran, { force: true });
    await prepareClone(dir, vm, w);
    await bringBack(dir, vm, w);
    const lines = fs.readFileSync(ran, "utf8").trim().split("\n");
    expect(lines.length).toBeGreaterThan(0);
    expect(new Set(lines)).toEqual(new Set(["vm=1"]));
  });

  it("whatever the VM answers, the device's repo only changes by commits it can check", async () => {
    const { repo, dir, w, vm } = setup();
    await prepareClone(dir, vm, w);
    const before = () => git(repo, "for-each-ref");
    const was = before();
    const made = "1".repeat(40);
    // commits it says it has, or a branch tip, that aren't what they seem
    vm.lie = (s) => (s.includes("object-format") ? `new\n--upload-pack=x\n${made}\n../../x\n` : s.includes("rev-parse -q") ? "" : undefined);
    await prepareClone(dir, vm, w);
    for (const tip of ["--all", "main", `${made}\n${made}`, "refs/heads/main"]) {
      vm.lie = (s) => (s.includes("rev-parse -q") ? tip : "junk");
      await bringBack(dir, vm, w);
    }
    // a bundle that's junk, or one with another branch in it
    vm.lie = (s) => (s.includes("rev-parse -q") ? made : "not a bundle");
    await expect(bringBack(dir, vm, w)).rejects.toThrow();
    const other = path.join(tmp, "other.bundle");
    git(repo, "bundle", "create", "-q", other, "main");
    vm.lie = (s) => (s.includes("rev-parse -q") ? made : s.includes("bundle") ? fs.readFileSync(other) : undefined);
    await expect(bringBack(dir, vm, w)).rejects.toThrow();
    expect(before()).toBe(was);
    expect(left(dir)).toEqual([]);
  });

  it("leaves a branch alone while someone has it checked out here", async () => {
    const { repo, dir, w, vm } = setup();
    const clone = await prepareClone(dir, vm, w);
    commit(clone, "b.txt");
    git(repo, "checkout", "-q", "-b", w.branch);
    const mine = git(repo, "rev-parse", "HEAD");
    await bringBack(dir, vm, w);
    expect(git(repo, "rev-parse", w.branch)).toBe(mine);
  });
});
