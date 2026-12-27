import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { RunWorkspace } from "@bubble-ai/core";
import { programPath } from "@bubble-ai/core/src/programs.ts";
import { GIT_SAFE, bestRef, checkedOut, git, hasRef, isAddress, repoRoot, safeName } from "./git.ts";

/**
 * A repo for an agent that works inside its VM. The agent can change anything in its copy at any
 * moment, settings and hooks included, and Git goes by those wherever it runs, so on this device it
 * never runs there. The device packs commits from its own copy of the repo and hands them over as
 * data; everything in the agent's copy happens in the VM, as the agent; and its commits come back as
 * a bundle, which Git takes the way it takes any stranger's.
 */
export interface VmShell {
  /** the folder the VM shares, as this device sees it */
  readonly filesDir: string;
  /** a path in it, as the VM sees it */
  vmPath(hostPath: string): string;
  /** a shell script in the VM, as the agent's user: `from` is a file here it reads, `to` a new one its output goes to (else it's returned) */
  pipe(script: string, args: string[], io?: { from?: string; to?: string }): Promise<string>;
  /** a folder in the VM the agent's user can write in, made when it isn't there; `deep` gives it all that's in it too */
  ownFolder(vmPath: string, deep?: boolean): Promise<void>;
}

const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** Git here with input and output as files, for packs too big to hold. */
function packTo(root: string, file: string, input: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const git = programPath("git");
    const out = fs.openSync(file, "wx", 0o600);
    const child = spawn(git, [...GIT_SAFE, "pack-objects", "--revs", "--thin", "--delta-base-offset", "--stdout", "-q"], { cwd: root, stdio: ["pipe", out, "pipe"] });
    fs.closeSync(out);
    let err = "";
    child.stderr!.setEncoding("utf8").on("data", (c: string) => (err = (err + c).slice(-4000)));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`git pack-objects: ${err.trim() || `exit ${code}`}`))));
    child.stdin!.on("error", () => {});
    child.stdin!.end(input);
  });
}

/** Which of these commits (and tags) the repo here has. What the VM says it has is only believed this far. */
async function known(root: string, shas: string[]): Promise<string[]> {
  if (!shas.length) return [];
  return new Promise((resolve, reject) => {
    const child = spawn(programPath("git"), [...GIT_SAFE, "cat-file", "--batch-check=%(objecttype) %(objectname)"], { cwd: root, stdio: ["pipe", "pipe", "ignore"] });
    let out = "";
    child.stdout.setEncoding("utf8").on("data", (c: string) => (out += c));
    child.on("error", reject);
    child.on("close", () => resolve(out.split("\n").flatMap((l) => /^(?:commit|tag) (\S+)$/.exec(l)?.[1] ?? [])));
    child.stdin.on("error", () => {});
    child.stdin.end(shas.join("\n") + "\n");
  });
}

/** Every script's start. A copy an older version made belongs to the device's user, which Git in the VM would refuse. */
const START = `set -e
git() { command git -c safe.directory='*' "$@"; }`;

/** The agent's copy, made when it isn't there, and the commits it has already. */
const OPEN = `${START}
if [ ! -e "$1/.git" ]; then
  rm -rf -- "$1"; mkdir -p -- "$1"
  git init -q --object-format="$2" "$1"
  [ -z "$3" ] || git -C "$1" remote add origin "$3"
  echo new
fi
cd "$1"
git for-each-ref --format='%(objectname)' | sort -u`;

/** Take the device's commits, a pack on stdin ($2: where a shallow repo ends). */
const TAKE = `${START}
cd "$1"
git index-pack --stdin --fix-thin > /dev/null
[ -z "$2" ] || printf '%s\\n' "$2" > "$(git rev-parse --git-path shallow)"`;

/**
 * Where the device's branches and tags are now, as update-ref lines on stdin; ones it no longer has
 * go. Its tags are the agent's to change too, so what the device sent is noted under refs/bubble,
 * and one of the agent's own that's in the way only costs the tags.
 */
const REFS = `${START}
cd "$1"
new=$(mktemp); trap 'rm -f "$new"' EXIT; cat > "$new"
git for-each-ref --format='delete %(refname)' refs/remotes/device refs/remotes/device-origin | git update-ref --stdin
grep -v '^update refs/tags/' "$new" | git update-ref --stdin
{ git for-each-ref --format='%(objectname) %(refname)' refs/tags refs/bubble/tags | awk '
  $2 ~ /^refs\\/tags\\// { there[substr($2, 11)] = $1 }
  $2 ~ /^refs\\/bubble\\/tags\\// { sent[substr($2, 18)] = $1 }
  END { for (t in sent) { print "delete refs/bubble/tags/" t; if (there[t] == sent[t]) print "delete refs/tags/" t } }' | git update-ref --stdin; } || true
sed -n 's,^update refs/tags/\\(.*\\),&\\nupdate refs/bubble/tags/\\1,p' "$new" | git update-ref --stdin 2> /dev/null || true`;

/** On the task's branch, keeping the agent's uncommitted work between runs; or at one commit, to review it. */
const CHECKOUT = `${START}
cd "$1"
if [ -n "$4" ]; then git checkout -q --detach "$4"; exit; fi
if git show-ref -q --verify "refs/heads/$2"; then
  [ "$(git symbolic-ref -q --short HEAD)" = "$2" ] || git checkout -q "$2" --
  exit
fi
for from in "device/$2" "device/$3" "device-origin/$3"; do
  if git show-ref -q --verify "refs/remotes/$from"; then git checkout -q --no-track -b "$2" "refs/remotes/$from"; exit; fi
done
echo "base branch $3 not found" >&2; exit 1`;

const scratch = (dir: string, name: string) => {
  const folder = path.join(dir, "transfer");
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  return path.join(folder, `${crypto.randomBytes(8).toString("hex")}.${name}`);
};

/** Where the agent's copy for this work is, as this device names it (it's only ever opened in the VM). */
const cloneFolder = (vm: VmShell, w: RunWorkspace) => path.join(vm.filesDir, "repos", w.mode === "work" ? "work" : "review", safeName(w.branch));

/**
 * The agent's own copy of the repo in its VM, up to date with this device's and on the right branch.
 * (A worktree wouldn't do: it points at the device's paths, which the VM doesn't have.) Its commits
 * come back with `bringBack`, so reviews and merges see them.
 */
export async function prepareClone(dir: string, vm: VmShell, w: RunWorkspace, notice: (text: string) => void = () => {}): Promise<string> {
  const { root, remote } = await repoRoot(dir, w.repo);
  if (remote) await git(root, ["fetch", "--quiet", "--prune", "origin"]).catch(() => undefined);
  let review = "";
  if (w.mode !== "work") {
    const ref = await bestRef(root, remote, w.branch);
    if (!ref) throw new Error(`branch ${w.branch} isn't in ${w.repo} yet${remote ? " (has it been pushed?)" : ""}`);
    review = await git(root, ["rev-parse", "--verify", `${ref}^{commit}`]);
  }
  const clone = cloneFolder(vm, w);
  const there = vm.vmPath(clone);
  for (const folder of ["repos", w.mode === "work" ? "repos/work" : "repos/review"]) await vm.ownFolder(vm.vmPath(path.join(vm.filesDir, folder)));
  if ((await vm.pipe('[ ! -e "$1/.git" ] || echo there', [there])).trim()) await vm.ownFolder(there, true);
  const format = await git(root, ["rev-parse", "--show-object-format"]).catch(() => "sha1");
  // origin is the team's address. A local repo's own remote isn't passed on: it can have a password in it
  const said = (await vm.pipe(OPEN, [there, format, isAddress(w.repo) ? w.repo : ""])).split("\n");
  const isNew = said[0]?.trim() === "new";
  const has = await known(root, said.filter((l) => SHA.test(l)).slice(0, 50_000));

  const refs: string[] = [];
  const wanted = new Set<string>(review ? [review] : []);
  for (const line of (await git(root, ["for-each-ref", "--format=%(objectname) %(objecttype) %(refname)", "refs/heads", "refs/remotes/origin", "refs/tags"])).split("\n")) {
    const [sha, type, ref] = line.split(" ");
    if ((type !== "commit" && type !== "tag") || !ref || ref === "refs/remotes/origin/HEAD") continue;
    wanted.add(sha);
    if (ref.startsWith("refs/tags/")) {
      refs.push(`update ${ref} ${sha}`);
      continue;
    }
    const local = ref.startsWith("refs/heads/");
    refs.push(`update refs/remotes/${local ? "device" : "device-origin"}/${ref.slice(local ? 11 : 20)} ${sha}`);
    // what's on the real remote, as a clone would know it; from then on the agent's own fetches say
    if (!local && isNew) refs.push(`update ${ref} ${sha}`);
  }
  const missing = [...wanted].filter((sha) => !has.includes(sha));
  const pack = scratch(dir, "pack"), list = scratch(dir, "refs");
  try {
    if (missing.length) {
      await packTo(root, pack, [...missing, ...has.map((sha) => `^${sha}`)].join("\n") + "\n");
      const ends = path.resolve(root, await git(root, ["rev-parse", "--git-path", "shallow"]));
      const shallow = fs.existsSync(ends) ? fs.readFileSync(ends, "utf8").trim() : "";
      await vm.pipe(TAKE, [there, shallow], { from: pack });
    }
    fs.writeFileSync(list, refs.map((l) => `${l}\n`).join(""), { flag: "wx", mode: 0o600 });
    await vm.pipe(REFS, [there], { from: list });
  } finally {
    for (const f of [pack, list]) fs.rmSync(f, { force: true });
  }
  await vm.pipe(CHECKOUT, [there, w.branch, w.base, review]).catch((e: Error) => {
    throw /base branch .* not found/.test(e.message) ? new Error(`base branch ${w.base} not found in ${w.repo}`) : e;
  });
  // the checkout ran here before, with the person's Git LFS; in there it takes one of the VM's own
  if ((await vm.pipe(NO_LFS, [there])).trim()) notice("This repo keeps some files in Git LFS, which this agent's computer doesn't have, so those are small text stand-ins there.");
  return clone;
}

/** Says so when the checkout has files Git LFS would have to fetch and it isn't there to. */
const NO_LFS = `${START}
cd "$1"
command -v git-lfs > /dev/null || [ -z "$(git ls-files -- .gitattributes '**/.gitattributes' | head -n 1)" ] || { git grep -q 'filter=lfs' -- .gitattributes '**/.gitattributes' && echo lfs; } || true`;

/** Where the branch is, or nothing when there's none. A failure is one, and not "none": it would leave the agent's work behind without a word. */
const TIP = `${START}
[ -e "$1/.git" ] || exit 0
git -C "$1" for-each-ref --format='%(objectname)' "refs/heads/$2"`;

/** The branch's commits the device doesn't have, as a bundle ($3: all of it, when the short one didn't fit). */
const GIVE = `${START}
cd "$1"
if [ -n "$3" ]; then git bundle create -q - "refs/heads/$2"; exit; fi
git bundle create -q - "refs/heads/$2" --not --remotes=device --remotes=device-origin`;

/** After a run in a VM: the branch's commits go to the device's copy of the repo. */
export async function bringBack(dir: string, vm: VmShell, w: RunWorkspace): Promise<void> {
  if (w.mode !== "work") return;
  const there = vm.vmPath(cloneFolder(vm, w));
  const tip = (await vm.pipe(TIP, [there, w.branch])).trim();
  if (!tip) return; // no such branch, or no copy
  if (!SHA.test(tip)) throw new Error("its copy of the repo didn't say where the branch is");
  const { root } = await repoRoot(dir, w.repo);
  const ref = `refs/heads/${w.branch}`;
  // never move a branch someone has checked out on the device
  if (await checkedOut(root, w.branch)) return;
  if ((await hasRef(root, ref)) && (await git(root, ["rev-parse", ref])) === tip) return;
  if ((await known(root, [tip])).length) return void (await git(root, ["update-ref", ref, tip]));
  for (const all of ["", "all"]) {
    const bundle = scratch(dir, "bundle");
    try {
      await vm.pipe(GIVE, [there, w.branch, all], { to: bundle });
      return void (await git(root, ["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules", bundle, `+${ref}:${ref}`]));
    } catch (e) {
      if (all) throw e;
    } finally {
      fs.rmSync(bundle, { force: true });
    }
  }
}
