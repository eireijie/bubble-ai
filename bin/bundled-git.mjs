// Bubble AI's own Git, for a computer that has none: the hub can't start without one (the vault is a
// git repository), and the Hermes installer clones with it. The desktop app carries it
// (apps/desktop/scripts/bundle-bubble-ai.mjs: MinGit on Windows, bin/portable-git.mjs on Mac and Linux),
// and install.sh / install.ps1 put the same Git in ~/.bubble-ai/runtime/git when they have to.
// It goes on PATH after the person's own Git, so one they installed still wins. The exception is a Mac
// whose only git is Apple's stub in /usr/bin, which pops up an "install developer tools" dialog
// and fails until those are installed: then Bubble AI's comes first.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Whether Apple's developer tools (Xcode or its Command Line Tools) are installed, so /usr/bin/git works. Asking doesn't open the dialog. */
export function appleDeveloperTools() {
  try {
    const dir = execFileSync("/usr/bin/xcode-select", ["-p"], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }).trim();
    return !!dir && fs.existsSync(path.join(dir, "usr", "bin", "git"));
  } catch {
    return false;
  }
}

/**
 * PATH with Bubble AI's Git (the first of `candidates` that has one) in its place: after the
 * person's own working Git, before a stub, or at the end when there's none. Unchanged when Bubble AI
 * has no Git here (run from source) or it's already on PATH.
 */
export function withBundledGit(pathVar, { platform = process.platform, candidates, exists = fs.existsSync, developerTools = appleDeveloperTools } = {}) {
  const isWin = platform === "win32";
  const p = isWin ? path.win32 : path.posix;
  const exe = isWin ? "git.exe" : "git";
  const same = (a, b) => (isWin ? p.resolve(a).toLowerCase() === p.resolve(b).toLowerCase() : p.resolve(a) === p.resolve(b));
  const own = candidates.find((d) => exists(p.join(d, exe)));
  const dirs = (pathVar ?? "").split(isWin ? ";" : ":").filter(Boolean);
  if (!own || dirs.some((d) => same(d, own))) return pathVar ?? "";
  const first = dirs.find((d) => exists(p.join(d, exe)));
  const stub = !!first && platform === "darwin" && same(first, "/usr/bin") && !developerTools();
  return (stub ? [own, ...dirs] : [...dirs, own]).join(isWin ? ";" : ":");
}

const here = (rel) => fileURLToPath(new URL(rel, import.meta.url));
const candidates = [here("../git/cmd"), path.join(os.homedir(), ".bubble-ai", "runtime", "git", "cmd")];
const placed = withBundledGit(process.env.PATH, { candidates });
if (placed !== (process.env.PATH ?? "")) process.env.PATH = placed;
