import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { RunWorkspace } from "@bubble-ai/core";
import { namedFolders } from "./agent-folders.ts";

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

async function git(at: Place, args: string[]): Promise<string> {
  try {
    const { stdout } = await exec("git", [...GIT_SAFE, ...args], { ...gitOptions(at), maxBuffer: 16 * 1024 * 1024 });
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

/** Repo settings that only describe it. Many others name a program Git runs (filters, diff tools, ssh, signing, includes), so the rest count as if they did. */
const PLAIN_CONFIG = /^(?:core\.(?:repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|symlinks|autocrlf|safecrlf|eol|longpaths|sparsecheckout|sparsecheckoutcone|hookspath|fsmonitor)|remote\..+\.(?:url|pushurl|fetch|push|prune|tagopt|gh-resolved)|branch\..+\.(?:remote|merge|rebase|pushremote|description|gh-merge-base|vscode-merge-base|github-pr-owner-number)|user\.(?:name|email)|extensions\.(?:objectformat|refstorage|worktreeconfig)|(?:pull|push|fetch|rerere|advice|color)\.[a-z]+|init\.defaultbranch|gc\.(?:auto|autodetach|autopacklimit|pruneexpire|reflogexpire|reflogexpireunreachable)|maintenance\.(?:auto|strategy)|core\.(?:quotepath|abbrev)|commit\.verbose|submodule\.active|submodule\..+\.(?:active|url|branch)|merge\.(?:conflictstyle|ff|renames)|diff\.(?:renames|algorithm|colormoved|mnemonicprefix)|lfs\.repositoryformatversion|lfs\..+\.(?:access|locksverify))$/;

/**
 * Refuse a repo whose own settings could run a program, when it's somewhere agents write: their
 * computers' files, and the folders a person named for them. Git goes by a repo's config wherever
 * it's asked to look, and Bubble AI asks outside every limit. (Hooks and the file watcher are off
 * anyway: GIT_SAFE.) A person's own repos elsewhere are used as they are.
 */
async function plainConfig(dir: string, at: string): Promise<void> {
  let named: unknown;
  try {
    named = JSON.parse(fs.readFileSync(path.join(dir, "node.json"), "utf8")).agentFolders;
  } catch {}
  if (![dir, ...namedFolders(named)].some((d) => within(at, d))) return;
  // the repo's own, with what they include: not the computer's or the person's (Apple's Git calls its own "unknown")
  const lines = (await git(at, ["config", "--list", "--includes", "--name-only", "--show-scope"])).split("\n");
  const odd = lines.map((l) => l.split("\t")).find(([scope, name]) => (scope === "local" || scope === "worktree") && !PLAIN_CONFIG.test(name ?? ""));
  if (odd) throw new Error(`the repo in ${path.basename(at)} has its own Git setting ${odd[1]}, which can run a program, so Bubble AI doesn't use it there. Remove it (git config --unset-all ${odd[1]}), or keep the repo outside the folders agents write to`);
}

const ok = (at: Place, args: string[]) => git(at, args).then(() => true, () => false);
const safeName = (branch: string) => branch.replace(/[^\w.-]+/g, "_");

/** A repo given as a path on this device, or null when it's a URL. */
function localPath(repo: string): string | null {
  if (/^(https?|ssh|git|file):\/\/|^[\w.-]+@[\w.-]+:/.test(repo)) return null;
  return path.resolve(repo.replace(/^~(?=$|\/)/, os.homedir()));
}

/**
 * The repo on this device: the path itself for local repos, or Bubble AI's own clone for URLs
 * (shared by every agent here, so branches are visible to each other without pushing).
 */
async function repoRoot(dir: string, repo: string): Promise<{ root: string; remote: boolean }> {
  const local = localPath(repo);
  if (local) {
    // an agent's own folder: whatever makes it a repo there is the agent's to change
    if (within(local, dir)) throw new Error(`${repo} is inside Bubble AI's own folder on this device, where agents write. Move the repo somewhere else, or push it and use its address`);
    if (!(await ok(local, ["rev-parse", "--git-dir"]))) throw new Error(`${repo} isn't a git repository with its files checked out on this device`);
    await plainConfig(dir, local);
    return { root: local, remote: await ok(local, ["remote", "get-url", "origin"]) };
  }
  const root = path.join(dir, "repos", crypto.createHash("sha1").update(repo).digest("hex").slice(0, 12));
  if (!fs.existsSync(path.join(root, ".git"))) {
    fs.mkdirSync(path.dirname(root), { recursive: true });
    await git(path.dirname(root), ["clone", "--quiet", repo, root]);
  }
  return { root, remote: true };
}

const hasRef = (root: Place, ref: string) => ok(root, ["rev-parse", "--verify", "--quiet", ref]);

/** `origin/<name>` when the remote has it, else the local branch. */
async function bestRef(root: string, remote: boolean, name: string): Promise<string | null> {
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

/**
 * A checkout for an agent that works inside its VM: a clone of its own in the folder the VM
 * shares (a worktree wouldn't do: it points at the device's paths, which the VM doesn't have).
 * Its commits come back to the device's copy with `bringBack`, so reviews and merges see them.
 */
export async function prepareClone(dir: string, into: string, w: RunWorkspace): Promise<string> {
  const { root, remote } = await repoRoot(dir, w.repo);
  if (remote) await git(root, ["fetch", "--quiet", "--prune", "origin"]).catch(() => undefined);
  const wt = path.join(into, "repos", w.mode === "work" ? "work" : "review", safeName(w.branch));
  if (!fs.existsSync(path.join(wt, ".git"))) {
    fs.rmSync(wt, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(wt), { recursive: true });
    await git(path.dirname(wt), ["clone", "--quiet", "--no-checkout", root, wt]);
    // inside the VM the device's path means nothing: point origin at the real remote, if any
    if (remote) await git(wt, ["remote", "set-url", "origin", w.repo]);
    else await git(wt, ["remote", "remove", "origin"]);
    await git(wt, ["remote", "add", "device", root]);
  }
  await plainConfig(dir, wt);
  await git(wt, ["fetch", "--quiet", "device", "+refs/heads/*:refs/remotes/device/*", "+refs/remotes/origin/*:refs/remotes/device-origin/*"]);
  if (w.mode === "work") {
    if (await hasRef(wt, `refs/heads/${w.branch}`)) {
      // keep the agent's uncommitted work between runs
      if (!(await git(wt, ["rev-parse", "--abbrev-ref", "HEAD"]).catch(() => "")).includes(w.branch)) await git(wt, ["checkout", "--quiet", w.branch]);
      return wt;
    }
    const start = (await hasRef(wt, `refs/remotes/device/${w.branch}`))
      ? `device/${w.branch}`
      : (await hasRef(wt, `refs/remotes/device/${w.base}`))
        ? `device/${w.base}`
        : (await hasRef(wt, `refs/remotes/device-origin/${w.base}`))
          ? `device-origin/${w.base}`
          : null;
    if (!start) throw new Error(`base branch ${w.base} not found in ${w.repo}`);
    await git(wt, ["checkout", "--quiet", "-b", w.branch, start]);
    return wt;
  }
  const ref = await bestRef(root, remote, w.branch);
  if (!ref) throw new Error(`branch ${w.branch} isn't in ${w.repo} yet${remote ? " (has it been pushed?)" : ""}`);
  await git(wt, ["checkout", "--quiet", "--detach", ref.startsWith("origin/") ? `device-origin/${ref.slice(7)}` : `device/${ref}`]);
  return wt;
}

/** After a run in a VM: the branch's commits go to the device's copy of the repo. */
export async function bringBack(dir: string, clone: string, w: RunWorkspace): Promise<void> {
  if (w.mode !== "work") return;
  await plainConfig(dir, clone);
  if (!(await hasRef(clone, `refs/heads/${w.branch}`))) return;
  const { root } = await repoRoot(dir, w.repo);
  // never move a branch someone has checked out on the device
  const list = await git(root, ["worktree", "list", "--porcelain"]);
  if (list.includes(`branch refs/heads/${w.branch}\n`) || list.endsWith(`branch refs/heads/${w.branch}`)) return;
  await git(root, ["fetch", "--quiet", clone, `+refs/heads/${w.branch}:refs/heads/${w.branch}`]);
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
  const list = await git(root, ["worktree", "list", "--porcelain"]);
  const checkout =
    list
      .split("\n\n")
      .map((b) => ({ path: b.match(/^worktree (.+)$/m)?.[1], branch: b.match(/^branch (.+)$/m)?.[1] }))
      .find((b) => b.branch === `refs/heads/${w.branch}`)?.path ?? null;
  // read as the repo says, not as the checkout does
  const at = checkout ? await checkoutOf(root, checkout) : null;
  return { root, branch, base, checkout: at ? checkout : null, at: at ?? root };
}
