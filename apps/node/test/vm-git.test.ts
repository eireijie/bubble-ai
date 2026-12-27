import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { DockerVm } from "../src/computers/docker.ts";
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
  /** folders its root had to hand over */
  given: string[] = [];
  async ownFolder(p: string, deep = false): Promise<void> {
    const mine = deep ? '[ -w "$1" ] && [ -w "$1/.git" ]' : '{ mkdir -p -- "$1" 2> /dev/null || true; } && [ -d "$1" ] && [ -w "$1" ]';
    if ((await this.pipe(`if ${mine}; then echo yes; fi`, [p])).trim() === "yes") return;
    this.given.push(p);
    execFileSync("sh", ["-c", 'chmod u+w "$(dirname "$1")" && mkdir -p "$1" && chmod -R u+w "$1"', "sh", p]);
  }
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

  it.skipIf(process.getuid?.() === 0)("a shared folder the agent's user can't write in is put right, once", async () => {
    const { repo, dir, w, vm } = setup();
    fs.chmodSync(vm.filesDir, 0o555);
    const clone = await prepareClone(dir, vm, w);
    expect(vm.given).toEqual([path.join(vm.filesDir, "repos")]);
    vm.given = [];
    const tip = commit(clone, "b.txt");
    await prepareClone(dir, vm, w);
    await bringBack(dir, vm, w);
    expect(vm.given).toEqual([]);
    expect(git(repo, "rev-parse", w.branch)).toBe(tip);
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
    vm.lie = (s) => (s.includes("object-format") ? `new\n--upload-pack=x\n${made}\n../../x\n` : s.includes("refs/heads/$2") ? "" : undefined);
    await prepareClone(dir, vm, w);
    for (const tip of ["--all", "main", `${made}\n${made}`, "refs/heads/main"]) {
      vm.lie = (s) => (s.includes("for-each-ref") ? tip : "junk");
      await expect(bringBack(dir, vm, w), tip).rejects.toThrow(/didn't say/);
    }
    // a bundle that's junk, or one with another branch in it
    vm.lie = (s) => (s.includes("for-each-ref") ? made : "not a bundle");
    await expect(bringBack(dir, vm, w)).rejects.toThrow();
    const other = path.join(tmp, "other.bundle");
    git(repo, "bundle", "create", "-q", other, "main");
    vm.lie = (s) => (s.includes("for-each-ref") ? made : s.includes("bundle") ? fs.readFileSync(other) : undefined);
    await expect(bringBack(dir, vm, w)).rejects.toThrow();
    expect(before()).toBe(was);
    expect(left(dir)).toEqual([]);
  });

  it("a machine that can't answer isn't one with nothing to bring back", async () => {
    const { repo, dir, w, vm } = setup();
    commit(await prepareClone(dir, vm, w), "b.txt");
    const real = vm.pipe.bind(vm);
    vm.pipe = () => Promise.reject(new Error("fork: Resource temporarily unavailable"));
    await expect(bringBack(dir, vm, w)).rejects.toThrow(/fork/);
    vm.pipe = real;
    vm.lie = (s) => (s.includes("for-each-ref --format='%(objectname)' \"refs/heads/$2\"") ? "nonsense" : undefined);
    await expect(bringBack(dir, vm, w)).rejects.toThrow(/didn't say/);
    vm.lie = null;
    await bringBack(dir, vm, w);
    expect(git(repo, "log", "-1", "--format=%s", w.branch)).toBe("b.txt");
    // no copy at all is nothing to bring back
    await bringBack(dir, vm, { ...w, branch: "never" });
  });

  it("brings the repo's tags, and says when files are in Git LFS", async () => {
    const { repo, dir, w, vm } = setup();
    git(repo, "tag", "-a", "v1.2.3", "-m", "one");
    git(repo, "tag", "light");
    const said: string[] = [];
    const clone = await prepareClone(dir, vm, w, (t) => said.push(t));
    expect(git(clone, "describe")).toBe("v1.2.3");
    expect(git(clone, "rev-parse", "light")).toBe(git(repo, "rev-parse", "light"));
    expect(said).toEqual([]);
    fs.writeFileSync(path.join(repo, ".gitattributes"), "*.bin filter=lfs\n");
    commit(repo, "c.txt");
    const has = (() => { try { return !!execFileSync("git-lfs", ["version"]); } catch { return false; } })();
    await prepareClone(dir, vm, { ...w, branch: "lfs" }, (t) => said.push(t));
    expect(said).toEqual(has ? [] : [expect.stringMatching(/keeps some files in Git LFS/)]);
  });

  /** An agent's copy as the released version made it: Git gives both the same object files. */
  const oldCopy = (repo: string, vm: FakeVm, name: string) => {
    const clone = path.join(vm.filesDir, "repos", "work", name);
    fs.mkdirSync(path.dirname(clone), { recursive: true });
    git(path.dirname(clone), "clone", "-q", "--no-checkout", repo, clone);
    git(clone, "remote", "remove", "origin");
    git(clone, "remote", "add", "device", repo);
    return clone;
  };
  const files = (at: string) => (fs.readdirSync(path.join(at, ".git", "objects"), { recursive: true, withFileTypes: true }) as fs.Dirent[]).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name));

  it("takes back object files an older version's copy shares with the person's repo", async () => {
    for (const packed of [false, true]) {
      const { repo, dir, w, vm } = setup();
      if (packed) git(repo, "gc", "-q");
      const clone = oldCopy(repo, vm, "wisp_nova_task");
      expect(files(repo).some((f) => fs.statSync(f).nlink > 1)).toBe(true);
      await prepareClone(dir, vm, w);
      expect(files(repo).filter((f) => fs.statSync(f).nlink > 1)).toEqual([]);
      git(repo, "fsck", "--strict");
      // what the agent does to its files from now on is its own business
      for (const f of files(clone)) fs.chmodSync(f, 0o644), fs.writeFileSync(f, "changed");
      git(repo, "fsck", "--strict");
    }
  });

  it("doesn't use a repo whose files were changed through such a copy, until it's put right", async () => {
    const { repo, dir, w, vm } = setup();
    const blob = git(repo, "rev-parse", "main:a.txt");
    const rel = path.join(".git", "objects", blob.slice(0, 2), blob.slice(2));
    const good = fs.readFileSync(path.join(repo, rel));
    const clone = oldCopy(repo, vm, "wisp_nova_task");
    fs.chmodSync(path.join(clone, rel), 0o644);
    fs.writeFileSync(path.join(clone, rel), zlib.deflateSync("blob 4\0evil"));
    expect(git(repo, "show", "main:a.txt")).toBe("evil");
    for (let i = 0; i < 2; i++) await expect(prepareClone(dir, vm, w)).rejects.toThrow(/aren't what they were/);
    fs.rmSync(path.join(repo, rel));
    fs.writeFileSync(path.join(repo, rel), good);
    fs.rmSync(clone, { recursive: true });
    await prepareClone(dir, vm, w);
  });

  it("a VM that answers without end is stopped", async () => {
    const at = path.join(tmp, "endless");
    fs.mkdirSync(at);
    const bin = path.join(at, "engine");
    fs.writeFileSync(bin, "#!/bin/sh\nexec yes\n", { mode: 0o755 });
    const vm = new DockerVm({ id: "x", name: "x", kind: "vm", config: {} } as never, at, { bin, kind: "docker" });
    vm.ready = async () => {};
    await expect(vm.pipe("", [], {}, { max: 100_000 })).rejects.toThrow(/sent more than/);
    const to = path.join(at, "out");
    await expect(vm.pipe("", [], { to }, { max: 100_000 })).rejects.toThrow(/sent more than/);
    expect(fs.statSync(to).size).toBeLessThanOrEqual(100_000);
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
