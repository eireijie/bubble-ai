// The desktop app's own Bubble AI carries Node.js with npm (apps/desktop/scripts/bundle-bubble-ai.mjs).
// The app runs Bubble AI with itself as Node, which has no npm, and most harnesses install with npm
// and run on Node, so a computer without Node.js would otherwise get an error instead of an agent.
// It goes on PATH after the person's own Node.js, so one they installed still wins, unless theirs is
// too old for the harnesses (then Bubble AI's comes first).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The oldest Node.js the harnesses Bubble AI installs all run on. */
export const MIN_NODE = 20;

const isWin = process.platform === "win32";
const dir = fileURLToPath(new URL(isWin ? "../node" : "../node/bin", import.meta.url));
const same = (a, b) => (isWin ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b));

/** The major version of the first `node` on `dirs`, 0 when it won't say, or null when there is none. */
function firstNode(dirs) {
  for (const d of dirs) {
    const bin = path.join(d, isWin ? "node.exe" : "node");
    if (!fs.existsSync(bin)) continue;
    try {
      return Number(execFileSync(bin, ["-v"], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }).trim().replace(/^v/, "").split(".")[0]) || 0;
    } catch {
      return 0;
    }
  }
  return null;
}

if (fs.existsSync(path.join(dir, isWin ? "node.exe" : "node"))) {
  const dirs = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  if (!dirs.some((d) => same(d, dir))) {
    const theirs = firstNode(dirs);
    process.env.PATH = (theirs !== null && theirs < MIN_NODE ? [dir, ...dirs] : [...dirs, dir]).join(path.delimiter);
  }
}
