import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import zlib from "node:zlib";
import { promisify } from "node:util";
import type { RunWorkspace } from "@bubble-ai/core";
import { programPath } from "@bubble-ai/core/src/programs.ts";
import { namedFolders } from "./agent-folders.ts";
import { linkedCheckout } from "./inside.ts";

const exec = promisify(execFile);

/**
 * How Bubble AI's own Git runs in a repo an agent may have made or changed: outside every sandbox, so
 * without the repo's hooks or file watcher, and not in a bare repo's folder, which is only a few
 * plain files with a config that can name commands.
 */
export const GIT_SAFE = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "safe.bareRepository=explicit", "-c", "submodule.recurse=false"];

/** Where Git runs: a repo's own folder, or a checkout of it with what belongs to it spelled out (see checkoutOf). */
export type Place = string | { cwd: string; env: Record<string, string> };
export const gitOptions = (at: Place) => (typeof at === "string" ? { cwd: at } : { cwd: at.cwd, env: { ...process.env, ...at.env } });

export async function git(at: Place, args: string[]): Promise<string> {
  try {
    const { stdout } = await exec(programPath("git"), [...GIT_SAFE, ...args], { ...gitOptions(at), maxBuffer: 16 * 1024 * 1024 });
    return stdout.trim();
  } catch (e) {
    const err = e as { stderr?: string; stdout?: string; message: string };
    throw new Error(`git ${args[0]}: ${(err.stderr || err.stdout || err.message).trim()}`);
  }
}

const real = (p: string) => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
};
const within = (p: string, dir: string) => {
  const rel = path.relative(real(dir), real(p));
  return !rel || (rel.split(path.sep)[0] !== ".." && !path.isAbsolute(rel));
};

/**
 * A checkout of `root` an agent works in, for running Git there without going by anything in it. The
 * agent can change its .git file (and what that leads to) at any moment, and with it whose settings
 * Git reads, so which repo it belongs to comes from the repo's own list. Null when it isn't on it.
 */
async function checkoutOf(root: string, at: string): Promise<Place | null> {
  if (real(at) === real(root)) return root;
  const common = path.resolve(root, await git(root, ["rev-parse", "--git-common-dir"]));
  // the repo's main folder, when `root` is a worktree of it
  if (path.basename(common) === ".git" && real(path.dirname(common)) === real(at)) return { cwd: at, env: { GIT_DIR: common, GIT_COMMON_DIR: common, GIT_WORK_TREE: at } };
  const list = path.join(common, "worktrees");
  for (const name of fs.existsSync(list) ? fs.readdirSync(list) : []) {
    const own = path.join(list, name);
    let gitFile: string;
    try {
      gitFile = path.resolve(own, fs.readFileSync(path.join(own, "gitdir"), "utf8").trim());
    } catch {
      continue;
    }
    if (real(path.dirname(gitFile)) !== real(at)) continue;
    // where the checkout's data says the repo is: told to Git below too, but some commands look here again
    const link = path.join(own, "commondir");
    if (!fs.lstatSync(link, { throwIfNoEntry: false })?.isFile() || real(path.resolve(own, fs.readFileSync(link, "utf8").trim())) !== real(common)) {
      // removed first: a link left there would send the write elsewhere
      fs.rmSync(link, { recursive: true, force: true });
      fs.writeFileSync(link, "../..\n", { flag: "wx" });
    }
    return { cwd: at, env: { GIT_DIR: own, GIT_COMMON_DIR: common, GIT_WORK_TREE: at } };
  }
  return null;
}

/** Repos `ownObjects` has looked through, or is at. */
const owned = new Map<string, Promise<void>>();

/**
 * Take back a repo's own files from copies an older version made for agents inside VMs. It cloned by
 * path, and Git then gives both the same files on disk, so an agent could change what a commit here
 * holds. Once per repo, each shared file is replaced by a copy of its own, and then everything the
 * repo holds is checked against its name: a changed file needn't be shared any more. Copies made
 * since share nothing.
 */
function ownObjects(dir: string, common: string): Promise<void> {
  const key = `${dir}\n${real(common)}`;
  let looking = owned.get(key);
  if (!looking) {
    looking = takeBack(dir, common);
    owned.set(key, looking);
    looking.catch(() => owned.delete(key));
  }
  return looking;
}

/** Where it's noted that a repo was looked through. */
const lookedAt = (dir: string, common: string) => path.join(dir, "own-objects", crypto.createHash("sha1").update(real(common)).digest("hex"));

/** Git and the person go on using the repo meanwhile: a file that's gone is no trouble. */
const unlessGone = <T>(p: Promise<T>): Promise<T | null> => p.catch((e: NodeJS.ErrnoException) => (e.code === "ENOENT" ? null : Promise.reject(e)));

async function takeBack(dir: string, common: string): Promise<void> {
  const objects = path.join(common, "objects");
  // written after a whole look: empty, or what didn't check out, which is looked at again each time
  const done = lookedAt(dir, common);
  let check: string[] = [];
  if (fs.existsSync(done)) check = fs.readFileSync(done, "utf8").split("\n").filter(Boolean);
  // any computer here will do: what's in its shared folder is the agent's, and says nothing about what was
  else if (fs.existsSync(objects) && fs.existsSync(path.join(dir, "computers"))) {
    const name = (file: string) => path.relative(objects, file).split(path.sep).join("/");
    const walk = async (at: string): Promise<void> => {
      const entries = (await unlessGone(fs.promises.readdir(at, { withFileTypes: true }))) ?? [];
      for (const e of entries) {
        const file = path.join(at, e.name);
        if (e.isDirectory()) await walk(file);
        else if (e.name.endsWith(".bubble-old")) {
          await putBack(file);
          check.push(name(file).slice(0, -".bubble-old".length));
        }
        else if (e.name.endsWith(".bubble-new")) await fs.promises.rm(file, { force: true });
        else if (e.isFile()) {
          // what Git makes again by itself goes: it can't be checked against a name, and Git believes it
          if (/(?:^|\/)(?:commit-graph|multi-pack-index)|\.(?:bitmap|rev|graph)$/.test(name(file))) await fs.promises.rm(file, { force: true });
          else {
            if (((await unlessGone(fs.promises.lstat(file)))?.nlink ?? 0) > 1) await replaceByCopy(file);
            check.push(name(file));
          }
        }
      }
    };
    await walk(objects);
  }
  const bad: string[] = [];
  for (const rel of check) {
    const file = path.join(objects, ...rel.split("/"));
    const loose = /^([0-9a-f]{2})\/([0-9a-f]{38}|[0-9a-f]{62})$/.exec(rel);
    const good = loose ? await isObject(file, loose[1] + loose[2]) : !rel.endsWith(".idx") || (await ok(common, ["verify-pack", file]));
    // gone means nothing goes by it: packed since, or taken out to put the repo right
    if (!good && fs.existsSync(file) && (loose || fs.existsSync(file.replace(/\.idx$/, ".pack")))) bad.push(rel);
  }
  fs.mkdirSync(path.dirname(done), { recursive: true });
  fs.writeFileSync(done, bad.join("\n"));
  if (bad.length) throw new Error(`files of the repo in ${path.dirname(common)} aren't what they were (${bad.slice(0, 3).join(", ")}): an agent's copy shared them. Get the repo again, or repair it with git fsck, before agents use it`);
}

/** The same file, sharing nothing with any other name it has. At no moment is there none that Git, or `putBack` later, can find. */
async function replaceByCopy(file: string): Promise<void> {
  const mine = `${file}.bubble-new`;
  await fs.promises.rm(mine, { force: true });
  if ((await unlessGone(fs.promises.copyFile(file, mine).then(() => true))) === null) return;
  // Windows doesn't rename over a file that's read-only, as Git's are
  const aside = process.platform === "win32" ? `${file}.bubble-old` : null;
  if (aside) await fs.promises.rename(file, aside);
  await fs.promises.rename(mine, file);
  if (aside) await fs.promises.rm(aside, { force: true });
}

/** A file moved aside by `replaceByCopy` when it was cut short. */
async function putBack(aside: string): Promise<void> {
  const file = aside.slice(0, -".bubble-old".length);
  if (fs.existsSync(file)) await fs.promises.rm(aside, { force: true });
  else {
    await fs.promises.rename(aside, file);
    await replaceByCopy(file);
  }
}

/** Does a loose object hold what its name says? */
async function isObject(file: string, name: string): Promise<boolean> {
  const hash = crypto.createHash(name.length === 64 ? "sha256" : "sha1");
  try {
    await pipeline(fs.createReadStream(file), zlib.createInflate(), hash);
    return hash.digest("hex") === name;
  } catch {
    return false;
  }
}

/** The folders on this device a person shares with agents (`bubble-ai node folders add`), which agents' own tools change. */
function sharedFolders(dir: string): string[] {
  try {
    return namedFolders(JSON.parse(fs.readFileSync(path.join(dir, "node.json"), "utf8")).agentFolders);
  } catch {
    return [];
  }
}

const ok = (at: Place, args: string[]) => git(at, args).then(() => true, () => false);
export const safeName = (branch: string) => branch.replace(/[^\w.-]+/g, "_");

/** A repo given by its address, and not as a path on this device. */
export const isAddress = (repo: string) => /^(https?|ssh|git|file):\/\/|^[\w.-]+@[\w.-]+:/.test(repo);

/** A repo given as a path on this device, or null when it's a URL. */
function localPath(repo: string): string | null {
  if (isAddress(repo)) return null;
  return path.resolve(repo.replace(/^~(?=$|\/)/, os.homedir()));
}

/**
 * The repo on this device: the path itself for local repos, or Bubble AI's own clone for URLs
 * (shared by every agent here, so branches are visible to each other without pushing).
 */
export async function repoRoot(dir: string, repo: string): Promise<{ root: string; remote: boolean }> {
  const local = localPath(repo);
  if (local) {
    // somewhere agents write, whatever makes it a repo is theirs to change, even while Git is reading it here
    if (within(local, dir)) throw new Error(`${repo} is inside Bubble AI's own folder on this device, where agents write. Move the repo somewhere else, or push it and use its address`);
    if (!(await ok(local, ["rev-parse", "--git-dir"]))) throw new Error(`${repo} isn't a git repository with its files checked out on this device`);
    // a worktree's settings and commits are where its repo is
    const common = path.resolve(local, await git(local, ["rev-parse", "--git-common-dir"]));
    if (within(common, dir)) throw new Error(`${repo} belongs to a repo inside Bubble AI's own folder on this device, where agents write. Use one that's somewhere else, or its address`);
    const shared = sharedFolders(dir).find((d) => within(local, d) || within(common, d));
    if (shared) throw new Error(`${repo} is in ${shared}, a folder you share with agents here, so they could change its Git settings. Stop sharing it (bubble-ai node folders remove ${shared}): a team's agents get their own checkout. Or push the repo and use its address`);
    await ownObjects(dir, common);
    return { root: local, remote: await ok(local, ["remote", "get-url", "origin"]) };
  }
  const root = path.join(dir, "repos", crypto.createHash("sha1").update(repo).digest("hex").slice(0, 12));
  if (!fs.existsSync(path.join(root, ".git"))) {
    fs.mkdirSync(path.dirname(root), { recursive: true });
    await git(path.dirname(root), ["clone", "--quiet", repo, root]);
    // made just now, so no copy of it shares anything
    const done = lookedAt(dir, path.join(root, ".git"));
    fs.mkdirSync(path.dirname(done), { recursive: true });
    fs.writeFileSync(done, "");
  }
  await ownObjects(dir, path.join(root, ".git"));
  return { root, remote: true };
}

export const hasRef = (root: Place, ref: string) => ok(root, ["rev-parse", "--verify", "--quiet", ref]);

/** `origin/<name>` when the remote has it, else the local branch. */
export async function bestRef(root: string, remote: boolean, name: string): Promise<string | null> {
  if (await hasRef(root, `refs/heads/${name}`)) return name;
  if (remote && (await hasRef(root, `refs/remotes/origin/${name}`))) return `origin/${name}`;
  return null;
}

/**
 * The directory a coding run works in. "work": the agent's own worktree on the task branch
 * (created from the base branch the first time). "review": a detached checkout of that branch.
 */
export async function prepareCheckout(dir: string, handle: string, w: RunWorkspace): Promise<string> {
  const { root, remote } = await repoRoot(dir, w.repo);
  if (remote) await git(root, ["fetch", "--quiet", "--prune", "origin"]).catch(() => undefined);
  await git(root, ["worktree", "prune"]).catch(() => undefined);
  const wt = path.join(dir, "agents", handle, w.mode === "work" ? "work" : "review", safeName(w.branch));
  const exists = fs.existsSync(path.join(wt, ".git"));
  if (!exists && fs.existsSync(wt)) fs.rmSync(wt, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(wt), { recursive: true });

  if (w.mode === "work") {
    // an existing checkout keeps the agent's uncommitted work between runs
    if (exists) return wt;
    if (await hasRef(root, `refs/heads/${w.branch}`)) await git(root, ["worktree", "add", "--quiet", wt, w.branch]);
    else if (remote && (await hasRef(root, `refs/remotes/origin/${w.branch}`))) await git(root, ["worktree", "add", "--quiet", "-b", w.branch, wt, `origin/${w.branch}`]);
    else {
      const base = await bestRef(root, remote, w.base);
      if (!base) throw new Error(`base branch ${w.base} not found in ${w.repo}`);
      await git(root, ["worktree", "add", "--quiet", "-b", w.branch, wt, base]);
    }
    return wt;
  }

  const ref = await bestRef(root, remote, w.branch);
  if (!ref) throw new Error(`branch ${w.branch} isn't in ${w.repo} yet${remote ? " (has it been pushed?)" : ""}`);
  const place = exists ? await checkoutOf(root, wt) : null;
  if (place) {
    await git(place, ["checkout", "--quiet", "--detach", ref]);
    return wt;
  }
  if (exists) fs.rmSync(wt, { recursive: true, force: true });
  await git(root, ["worktree", "prune"]);
  await git(root, ["worktree", "add", "--quiet", "--detach", wt, ref]);
  return wt;
}

/** Is this branch checked out in some folder on this device? */
export async function checkedOut(root: string, branch: string): Promise<boolean> {
  return (await git(root, ["worktree", "list", "--porcelain"])).split("\n").includes(`branch refs/heads/${branch}`);
}

/** The folder on this device that has `branch` checked out, as the repo records it. */
async function holderOf(root: string, branch: string): Promise<string | null> {
  const list = await git(root, ["worktree", "list", "--porcelain"]);
  return (
    list
      .split("\n\n")
      .map((b) => ({ path: b.match(/^worktree (.+)$/m)?.[1], branch: b.match(/^branch (.+)$/m)?.[1] }))
      .find((b) => b.branch === `refs/heads/${branch}`)?.path ?? null
  );
}

/**
 * A merge takes what's committed on the branch, and the review shows what's in its checkout too:
 * they're the same only once everything there is committed. Nothing is committed for the agent.
 */
async function allCommitted(dir: string, root: string, branch: string): Promise<void> {
  const holder = await holderOf(root, branch);
  if (!holder || !fs.existsSync(holder)) return;
  const there = linkedCheckout(dir, holder) ? null : await checkoutOf(root, holder);
  if (!there) throw new Error(`can't tell whether the work on ${branch} is committed: ${holder} isn't a checkout of this repo any more`);
  const left = await git(there, ["status", "--porcelain", "--untracked-files=normal", "--ignore-submodules=dirty"]);
  if (left) throw new Error(`The work on ${branch} isn't committed yet. Have it committed in ${holder}, then merge.`);
}

/**
 * Merge `branch` into `base` without touching anyone's working copy: the merge happens in a
 * temporary worktree, then goes to the remote, or (for a local repo) moves the base branch,
 * fast-forwarding the checkout that has it when that checkout is clean.
 */
export async function mergeBranch(dir: string, w: { repo: string; branch: string; base: string }): Promise<string> {
  const { root, remote } = await repoRoot(dir, w.repo);
  if (remote) await git(root, ["fetch", "--quiet", "--prune", "origin"]).catch(() => undefined);
  const from = await bestRef(root, remote, w.branch);
  if (!from) throw new Error(`branch ${w.branch} not found${remote ? " (has it been pushed?)" : ""}`);
  await allCommitted(dir, root, w.branch);
  const onto = remote && (await hasRef(root, `refs/remotes/origin/${w.base}`)) ? `origin/${w.base}` : w.base;
  if (!(await hasRef(root, onto))) throw new Error(`base branch ${w.base} not found`);

  const tmp = path.join(dir, "merges", `${safeName(w.branch)}-${Date.now()}`);
  fs.mkdirSync(path.dirname(tmp), { recursive: true });
  await git(root, ["worktree", "add", "--quiet", "--detach", tmp, onto]);
  try {
    // commits need an identity; use the device's, or Bubble AI's when it has none
    const who = (await ok(tmp, ["config", "user.email"])) ? [] : ["-c", "user.name=Bubble AI", "-c", "user.email=wisp@localhost"];
    try {
      await git(tmp, [...who, "merge", "--no-ff", "--no-edit", "-m", `Merge ${w.branch} into ${w.base}`, from]);
    } catch (e) {
      await git(tmp, ["merge", "--abort"]).catch(() => undefined);
      throw new Error(`${w.branch} doesn't merge cleanly into ${w.base}; it needs the conflicts fixed on the branch first.\n${(e as Error).message}`);
    }
    const sha = await git(tmp, ["rev-parse", "HEAD"]);
    if (remote) {
      // Git LFS sends its files from a hook before a push, and hooks are off here
      if (await git(tmp, ["grep", "-l", "filter=lfs", "--", ".gitattributes", "**/.gitattributes"]).catch(() => ""))
        await git(tmp, ["lfs", "push", "origin", "HEAD"]).catch((e: Error) => {
          if (!/is not a git command/.test(e.message)) throw e;
        });
      await git(tmp, ["push", "--quiet", "origin", `HEAD:refs/heads/${w.base}`]);
      return `Merged ${w.branch} into ${w.base} (${sha.slice(0, 8)}) and pushed it.`;
    }
    // a local repo: if someone has the base branch checked out, only a clean fast-forward is safe
    const list = await git(root, ["worktree", "list", "--porcelain"]);
    const holder = list
      .split("\n\n")
      .map((b) => ({ path: b.match(/^worktree (.+)$/m)?.[1], branch: b.match(/^branch (.+)$/m)?.[1] }))
      .find((b) => b.branch === `refs/heads/${w.base}`);
    if (holder?.path) {
      const there = await checkoutOf(root, holder.path);
      if (!there) throw new Error(`${w.base} is checked out at ${holder.path}, which isn't a checkout of this repo any more`);
      if (await git(there, ["status", "--porcelain", "--untracked-files=no", "--ignore-submodules=dirty"])) throw new Error(`${w.base} is checked out at ${holder.path} with uncommitted changes. Commit or stash them, then run there: git merge ${w.branch}`);
      await git(there, ["merge", "--quiet", "--ff-only", sha]);
    } else {
      const old = await git(root, ["rev-parse", `refs/heads/${w.base}`]);
      await git(root, ["update-ref", `refs/heads/${w.base}`, sha, old]);
    }
    return `Merged ${w.branch} into ${w.base} (${sha.slice(0, 8)}).`;
  } finally {
    await git(root, ["worktree", "remove", "--force", tmp]).catch(() => fs.rmSync(tmp, { recursive: true, force: true }));
  }
}

/**
 * Where a task branch lives on this device: the repo, the refs for it and its base, and the
 * agent's own checkout of it (with its uncommitted work) when there is one.
 */
export async function branchHome(dir: string, w: { repo: string; branch: string; base: string }): Promise<{ root: string; branch: string; base: string; checkout: string | null; at: Place }> {
  const { root, remote } = await repoRoot(dir, w.repo);
  const branch = await bestRef(root, remote, w.branch);
  if (!branch) throw new Error(`branch ${w.branch} isn't on this device yet`);
  const base = (await bestRef(root, remote, w.base)) ?? (remote && (await hasRef(root, `refs/remotes/origin/${w.base}`)) ? `origin/${w.base}` : null);
  if (!base) throw new Error(`base branch ${w.base} not found`);
  const checkout = await holderOf(root, w.branch);
  // leaving it out would pass off the branch alone as all there is
  if (checkout && fs.existsSync(checkout) && linkedCheckout(dir, checkout)) throw new Error(`the checkout of ${w.branch} at ${checkout} is a link now, so it isn't read`);
  // read as the repo says, not as the checkout does
  const at = checkout ? await checkoutOf(root, checkout) : null;
  return { root, branch, base, checkout: at ? checkout : null, at: at ?? root };
}
