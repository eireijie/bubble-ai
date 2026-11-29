// The desktop app's own Bubble AI carries Git (apps/desktop/scripts/bundle-bubble-ai.mjs): the hub
// can't start without it (the vault is a git repository), and the Hermes installer clones with it.
// Windows doesn't come with Git, a bare Linux desktop often doesn't either, and a Mac without Xcode's
// command line tools only has Apple's stand-in at /usr/bin/git, which pops an "install developer
// tools" dialog and fails instead of running.
// It goes on PATH after the person's own Git, so one they installed still wins, unless the first one
// on PATH is that Apple stand-in (then Bubble AI's comes first).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const isWin = process.platform === "win32";
/** Where the app keeps its Git: MinGit's cmd folder on Windows, a small `git` launcher on Mac and Linux. */
const bundledDir = fileURLToPath(new URL(isWin ? "../git/cmd" : "../git/bin", import.meta.url));

/** The folder of the first `git` on `dirs`, or null when there is none. */
export function firstGitDir(dirs, platform = process.platform) {
  const exe = platform === "win32" ? "git.exe" : "git";
  return dirs.find((d) => fs.existsSync(path.join(d, exe))) ?? null;
}

/**
 * Whether the `git` in `dir` is Apple's stand-in on a Mac with neither Xcode nor its command line
 * tools. /usr/bin/git only hands over to the developer folder's git; without one it asks to install
 * the tools. This asks xcode-select (which never prompts), never the stand-in itself.
 */
export function isAppleStub(dir, platform = process.platform, developerDir = activeDeveloperDir) {
  if (platform !== "darwin" || path.resolve(dir) !== "/usr/bin") return false;
  const dev = developerDir();
  return !dev || !fs.existsSync(path.join(dev, "usr", "bin", "git"));
}

/** The active developer folder (`xcode-select -p`, which honours DEVELOPER_DIR), or null when there is none. */
function activeDeveloperDir() {
  try {
    return execFileSync("/usr/bin/xcode-select", ["-p"], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
  } catch {
    return null;
  }
}

/** PATH with the app's Git folder added: last, or first when the person's own git is Apple's stand-in. */
export function withBundledGit(pathValue, dir, { platform = process.platform, stub = isAppleStub } = {}) {
  const same = (a, b) => (platform === "win32" ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b));
  const dirs = (pathValue ?? "").split(path.delimiter).filter(Boolean);
  if (dirs.some((d) => same(d, dir))) return dirs.join(path.delimiter);
  const theirs = firstGitDir(dirs, platform);
  return (theirs && stub(theirs, platform) ? [dir, ...dirs] : [...dirs, dir]).join(path.delimiter);
}

/**
 * Where install.sh / install.ps1 put Git when the computer had none: ~/.bubble-ai/runtime/git, laid out
 * like the app's (the same launcher at bin/git on Mac and Linux, MinGit's cmd/git.exe on Windows).
 * Used only when this isn't the desktop app's own copy, which carries its Git beside it.
 */
const installedDir = path.join(os.homedir(), ".bubble-ai", "runtime", "git", isWin ? "cmd" : "bin");

const gitIn = (dir) => fs.existsSync(path.join(dir, isWin ? "git.exe" : "git"));
const own = [bundledDir, installedDir].find(gitIn);
if (own) process.env.PATH = withBundledGit(process.env.PATH, own);
