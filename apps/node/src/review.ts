import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { programPath } from "@bubble-ai/core/src/programs.ts";
import { GIT_SAFE, branchHome, gitOptions, type Place } from "./git.ts";
import { behindLink, readInside } from "./inside.ts";

/**
 * The review side of the Code mod, read from the repo on this device: what a branch changed
 * (with what's not committed yet in the agent's own checkout), its files, and its checks.
 */

const exec = promisify(execFile);
const PATCH_MAX = 400 * 1024;
const FILE_MAX = 256 * 1024;
/** New files that aren't in Git yet: how many are listed, and how much of them is read for the diff. */
const NEW_MAX = 5000;
const NEW_READ_MAX = 4 * 1024 * 1024;

async function git(at: Place, args: string[], max = 16 * 1024 * 1024): Promise<string> {
  try {
    const { stdout } = await exec(programPath("git"), [...GIT_SAFE, ...args], { ...gitOptions(at), maxBuffer: max });
    return stdout;
  } catch (e) {
    const err = e as { stderr?: string; message: string };
    throw new Error(`git ${args[0]}: ${(err.stderr || err.message).trim()}`);
  }
}

/** The start of a file as the branch has it: one byte over `max` says there's more, and no more is read. */
function blobHead(at: Place, spec: string, max: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn(programPath("git"), [...GIT_SAFE, "cat-file", "blob", spec], { ...gitOptions(at), stdio: ["ignore", "pipe", "pipe"] });
    const out: Buffer[] = [];
    let size = 0;
    let said = "";
    child.stdout.on("data", (b: Buffer) => {
      out.push(b);
      if ((size += b.length) > max) child.kill();
    });
    child.stderr.on("data", (b) => (said += b));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 || size > max ? resolve(Buffer.concat(out).subarray(0, max + 1)) : reject(new Error(`git cat-file: ${said.trim()}`))));
  });
}

/** What a list of NUL-ended names holds, however odd the names. */
const names = (s: string) => s.split("\0").filter(Boolean);

/** A name the way Git writes it in a patch: quoted when it holds what a line can't. */
function quoted(name: string): string {
  if (!/["\\\x00-\x1f\x7f]/.test(name)) return name;
  const plain: Record<string, string> = { '"': '\\"', "\\": "\\\\", "\t": "\\t", "\n": "\\n", "\r": "\\r" };
  return `"${name.replace(/["\\\x00-\x1f\x7f]/g, (c) => plain[c] ?? `\\${c.charCodeAt(0).toString(8).padStart(3, "0")}`)}"`;
}

/** Files in the checkout that Git doesn't have yet (and doesn't ignore). */
const newFiles = async (at: Place) => names(await git(at, ["ls-files", "-z", "--others", "--exclude-standard"], 64 * 1024 * 1024));

/**
 * New files as a patch, each read here (never by Git through a link) and nothing written: the
 * agent's index stays as it is. `budget` is how much of them is still read.
 */
function newFile(dir: string, checkout: string, file: string, budget: number): { add: number; patch: string; read: number } {
  const a = quoted(`a/${file}`);
  const b = quoted(`b/${file}`);
  const head = (mode: string) => `diff --git ${a} ${b}\nnew file mode ${mode}\n`;
  const skipped = (why: string) => ({ add: 0, patch: `${head("100644")}${why}\n`, read: 0 });
  // another repo's folder, which Git names with a slash at the end
  if (file.endsWith("/")) return skipped("A folder with its own Git repository");
  if (budget <= 0) return skipped("Too long to show here");
  let f;
  try {
    f = readInside(dir, checkout, file, FILE_MAX);
  } catch {
    return skipped("Couldn't be read");
  }
  const mode = f.link ? "120000" : f.executable ? "100755" : "100644";
  if (f.size > f.text.length) return { add: 0, patch: `${head(mode)}Too large to show\n`, read: f.text.length };
  if (f.text.subarray(0, 8000).includes(0)) return { add: 0, patch: `${head(mode)}Binary files /dev/null and ${b} differ\n`, read: f.text.length };
  const text = f.text.toString("utf8");
  if (!text) return { add: 0, patch: head(mode), read: 0 };
  const ends = text.endsWith("\n");
  const lines = (ends ? text.slice(0, -1) : text).split("\n");
  const body = lines.map((l) => `+${l}`).join("\n") + (ends ? "\n" : "\n\\ No newline at end of file\n");
  return { add: lines.length, patch: `${head(mode)}--- /dev/null\n+++ ${b}\n@@ -0,0 +1,${lines.length} @@\n${body}`, read: f.text.length };
}

export interface ChangedFile {
  path: string;
  add: number;
  del: number;
  /** A added, D deleted, M modified, R renamed */
  status: string;
}

export interface BranchDiff {
  files: ChangedFile[];
  patch: string;
  truncated: boolean;
  /** commits on the branch that the base doesn't have */
  ahead: number;
  /** changes in the agent's checkout it hasn't committed yet */
  uncommitted: boolean;
}

/** What `branch` changed since it left `base`, including the agent's uncommitted work. */
export async function branchDiff(dir: string, w: { repo: string; branch: string; base: string }): Promise<BranchDiff> {
  const home = await branchHome(dir, w);
  const base = await git(home.root, ["merge-base", home.base, home.branch]).then((s) => s.trim());
  const ahead = Number((await git(home.root, ["rev-list", "--count", `${base}..${home.branch}`])).trim()) || 0;
  // in the agent's own checkout: committed and not yet committed, against where the branch began
  // (a submodule's own folder isn't looked into: Git would go by the settings in it)
  const cwd = home.at;
  const checkout = home.checkout;
  const range = checkout ? [base] : [base, home.branch];
  const uncommitted = checkout ? (await git(cwd, ["--no-optional-locks", "status", "--porcelain", "--untracked-files=normal", "--ignore-submodules=dirty"])).length > 0 : false;
  const diff = ["diff", "--ignore-submodules=dirty", "-M"];
  // -z: names as they are, with a rename's two names after its line
  const listed = names(await git(cwd, [...diff, "--name-status", "-z", ...range]));
  const status = new Map<string, string>();
  for (let i = 0; i < listed.length; i += 2) {
    const s = listed[i][0];
    if (s === "R" || s === "C") i++;
    status.set(listed[i + 1], s);
  }
  // Windows' Git reads through a junction: what's behind a link is named, never shown
  const hidden = checkout ? [...status].filter(([p, s]) => s !== "D" && behindLink(checkout, p)).map(([p]) => p) : [];
  const only = hidden.length ? ["--", ".", ...hidden.map((p) => `:(exclude,literal)${p}`)] : [];
  const counts = (await git(cwd, [...diff, "--numstat", "-z", ...range, ...only])).split("\0");
  const files: ChangedFile[] = [];
  for (let i = 0; i < counts.length; i++) {
    const m = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(counts[i]);
    if (!m) continue;
    // a rename: its old and new names come next
    const p = m[3] || counts[(i += 2)];
    files.push({ path: p, add: m[1] === "-" ? 0 : Number(m[1]), del: m[2] === "-" ? 0 : Number(m[2]), status: status.get(p) ?? "M" });
  }
  for (const p of hidden) files.push({ path: p, add: 0, del: 0, status: status.get(p)! });
  // the same headers whatever the person's diff settings are
  let patch = await git(cwd, ["-c", "core.quotePath=false", ...diff, "--no-color", "--src-prefix=a/", "--dst-prefix=b/", ...range, ...only], 64 * 1024 * 1024);
  let more = false;
  if (checkout) {
    const added = await newFiles(cwd);
    more = added.length > NEW_MAX;
    let budget = NEW_READ_MAX;
    for (const file of added.slice(0, NEW_MAX)) {
      const path = file.replace(/\/$/, "");
      const f = newFile(dir, checkout, file, patch.length > PATCH_MAX ? 0 : budget);
      budget -= f.read;
      // taken out of the index but still there: it's listed once, as it is now
      const was = files.findIndex((x) => x.path === path);
      if (was >= 0) files.splice(was, 1);
      files.push({ path, add: f.add, del: 0, status: "A" });
      if (patch.length <= PATCH_MAX) patch += f.patch;
    }
  }
  const truncated = more || patch.length > PATCH_MAX;
  if (patch.length > PATCH_MAX) patch = patch.slice(0, PATCH_MAX);
  return { files, patch, truncated, ahead, uncommitted };
}

/** Every file on the branch (as the agent has it now), or one file's text. */
export async function branchFiles(dir: string, w: { repo: string; branch: string; base: string; file?: string }): Promise<{ tree: string[] } | { file: string; text: string; truncated: boolean; binary: boolean }> {
  const home = await branchHome(dir, w);
  if (w.file !== undefined) {
    const file = w.file.replace(/^\/+/, "");
    if (!file || file.split("/").some((p) => p === ".." || p.toLowerCase() === ".git")) throw new Error("that file isn't in the repo");
    let buf: Buffer;
    let size: number;
    if (home.checkout) ({ text: buf, size } = readInside(dir, home.checkout, file, FILE_MAX));
    else {
      buf = await blobHead(home.root, `${home.branch}:${file}`, FILE_MAX);
      size = buf.length;
    }
    const binary = buf.subarray(0, 8000).includes(0);
    return { file, text: binary ? "" : buf.subarray(0, FILE_MAX).toString("utf8"), truncated: size > FILE_MAX, binary };
  }
  const checkout = home.checkout;
  const listed = checkout
    ? [...names(await git(home.at, ["ls-files", "-z", "--cached"])), ...(await newFiles(home.at)).filter((p) => !behindLink(checkout, p))]
    : names(await git(home.root, ["ls-tree", "-r", "-z", "--name-only", home.branch]));
  return { tree: [...new Set(listed)].sort().slice(0, 5000) };
}

export interface CheckResult {
  name: string;
  ok: boolean;
  /** the end of what it printed */
  output: string;
  ms: number;
}

/** The package.json scripts that count as checks, in the order a person would run them. */
export const CHECK_SCRIPTS = ["typecheck", "lint", "test", "build"];

/**
 * Run the branch's checks in the agent's checkout: its package.json scripts for types, lint,
 * tests and build, one after another. Only the computer's owner asks for this.
 */
export async function runChecks(dir: string, w: { repo: string; branch: string; base: string }, timeoutMs = 10 * 60_000): Promise<CheckResult[]> {
  const home = await branchHome(dir, w);
  const cwd = home.checkout;
  if (!cwd) throw new Error("the branch has no checkout on this device yet; checks run once its agent has worked on it here");
  let scripts: Record<string, string> = {};
  try {
    const own = readInside(dir, cwd, "package.json", 1024 * 1024);
    if (own.link) throw new Error("a link");
    scripts = JSON.parse(own.text.toString("utf8")).scripts ?? {};
  } catch {
    throw new Error("no package.json in the repo, so there are no checks to run yet");
  }
  const names = CHECK_SCRIPTS.filter((s) => typeof scripts[s] === "string");
  if (!names.length) throw new Error(`package.json has none of these scripts: ${CHECK_SCRIPTS.join(", ")}`);
  // on Windows npm is a script, which only the shell starts, and its folder can have a space in it
  const npm = process.platform === "win32" ? `"${programPath("npm", { scripts: true })}"` : "npm";
  const out: CheckResult[] = [];
  for (const name of names) {
    const started = Date.now();
    try {
      const r = await exec(npm, ["run", "--silent", name], { cwd, shell: process.platform === "win32", timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, CI: "1", FORCE_COLOR: "0" } });
      out.push({ name, ok: true, output: tail(`${r.stdout}\n${r.stderr}`), ms: Date.now() - started });
    } catch (e) {
      const err = e as { stdout?: string; stderr?: string; killed?: boolean; message: string };
      out.push({ name, ok: false, output: tail(`${err.stdout ?? ""}\n${err.stderr ?? ""}\n${err.killed ? "stopped: took too long" : ""}`) || err.message, ms: Date.now() - started });
    }
  }
  return out;
}

function tail(s: string, lines = 40) {
  return s.trim().split("\n").slice(-lines).join("\n").slice(-6000);
}
