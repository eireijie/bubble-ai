import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Folders on this device the person named for agents to change with their own tools at "Can edit
 * files" (`bubble-ai node folders add <path>`), besides each agent's working folder. Only real
 * folders count, and never the whole home folder or one that holds it: that would undo the limit.
 */
export function namedFolders(list: unknown, home = os.homedir()): string[] {
  if (!Array.isArray(list)) return [];
  const out = new Set<string>();
  for (const entry of list) {
    if (typeof entry !== "string" || !entry.trim()) continue;
    const full = path.resolve(expandHome(entry.trim(), home));
    if (holds(full, home)) continue;
    try {
      if (fs.statSync(full).isDirectory()) out.add(fs.realpathSync(full));
    } catch {}
  }
  return [...out];
}

/** Why a folder can't be named, or null when it can. */
export function folderProblem(entry: string, home = os.homedir()): string | null {
  const full = path.resolve(expandHome(entry.trim(), home));
  if (holds(full, home)) return `${full} holds your whole home folder; name a folder inside it instead`;
  try {
    if (!fs.statSync(full).isDirectory()) return `${full} isn't a folder`;
  } catch {
    return `${full} doesn't exist`;
  }
  return null;
}

/** The environment that keeps package caches in a folder the agent may write (`dir`), not ~/.npm and the like. */
export function cacheEnv(dir: string): Record<string, string> {
  return { npm_config_cache: path.join(dir, "npm"), PIP_CACHE_DIR: path.join(dir, "pip"), UV_CACHE_DIR: path.join(dir, "uv") };
}

export function expandHome(p: string, home = os.homedir()): string {
  return p === "~" ? home : p.startsWith("~/") ? path.join(home, p.slice(2)) : p;
}

/** Is `dir` the home folder or one of its parents? */
function holds(dir: string, home: string): boolean {
  const rel = path.relative(dir, home);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}
