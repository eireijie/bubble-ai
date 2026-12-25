import fs from "node:fs/promises";
import path from "node:path";

/** The part of a path that exists, with its links followed, and the rest as given. */
async function real(p: string): Promise<string> {
  for (let at = path.resolve(p), rest = ""; ; rest = path.join(path.basename(at), rest), at = path.dirname(at)) {
    const found = await fs.realpath(at).catch(() => null);
    if (found) return path.join(found, rest);
    if (at === path.dirname(at)) return path.resolve(p);
  }
}

/**
 * Refuse to save outside `dirs` (no list: anywhere). An agent's own shell can't write elsewhere at
 * "Can edit files", but this server isn't in that sandbox, so a download could.
 */
export async function savable(target: string, dirs: string[] | undefined): Promise<void> {
  if (!dirs) return;
  const at = await real(target);
  for (const d of dirs) {
    const rel = path.relative(await real(d), at);
    if (!rel.startsWith("..") && !path.isAbsolute(rel)) return;
  }
  throw new Error(`You can only save files in your working folder here${dirs[0] ? ` (${dirs[0]})` : ""}. To put one somewhere else on a computer, use device_write or device_copy with that device's name.`);
}
