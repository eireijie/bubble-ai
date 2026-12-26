import { constants } from "node:fs";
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
 * What an AI app or Git in a folder reads its settings from. They can name commands that run outside
 * the app's own limits (a hook), so an agent's tools don't write there. Claude Code and Codex keep
 * their own shells out of them too.
 */
const APP_SETTINGS = new Set([".claude", ".codex", ".gemini", ".mcp.json", ".git"]);
export const holdsAppSettings = (rel: string) => rel.split(/[\\/]/).some((part) => APP_SETTINGS.has(part.toLowerCase()));

/**
 * Refuse to save outside `dirs` (no list: anywhere). An agent's own shell can't write elsewhere at
 * "Can edit files", but this server isn't in that sandbox, so a download could.
 */
export async function savable(target: string, dirs: string[] | undefined): Promise<void> {
  if (!dirs) return;
  const at = await real(target);
  for (const d of dirs) {
    const rel = path.relative(await real(d), at);
    if (rel.startsWith("..") || path.isAbsolute(rel)) continue;
    if (holdsAppSettings(rel)) throw new Error("That's where an AI app or Git keeps its settings, so files can't be saved there. Save it somewhere else in your working folder.");
    return;
  }
  throw new Error(`You can only save files in your working folder here${dirs[0] ? ` (${dirs[0]})` : ""}. To put one somewhere else on a computer, use device_write or device_copy with that device's name.`);
}

/**
 * Is it the same file, seen open and by its path? Some Node versions on Windows (22.12-22.16, 24.0-24.1)
 * give the disk's number in 64 bits one way and 32 the other, so only the part both have counts. Exported for tests.
 */
export const sameFile = (a: { ino: bigint; dev: bigint }, b: { ino: bigint; dev: bigint }) => a.ino === b.ino && BigInt.asUintN(32, a.dev) === BigInt.asUintN(32, b.dev);

/**
 * Write a file only if it's still where `allowed` lets it be once it's open. A path that was checked
 * and then opened can lead somewhere else by then: an agent's shell can swap a folder for a link in
 * between, or leave a link to a file that isn't there yet. Nothing is written or cut short until the
 * open file itself has been checked.
 */
export async function writeChecked(target: string, data: string | Uint8Array, allowed: (real: string) => Promise<void> | void, opts: { replace?: boolean } = {}): Promise<void> {
  // Windows has no O_NOFOLLOW, so look first there
  if (await fs.lstat(target).then((s) => s.isSymbolicLink(), () => false)) throw new Error(`${path.basename(target)} is a link; give the path of the file itself`);
  const file = await fs.open(target, constants.O_WRONLY | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0) | (opts.replace ? 0 : constants.O_EXCL));
  try {
    const at = await fs.realpath(target);
    const [open, there] = [await file.stat({ bigint: true }), await fs.lstat(at, { bigint: true })];
    if (!sameFile(open, there)) throw new Error(`${path.basename(target)} moved while it was being saved; try again`);
    // one file under two names: the other could be anywhere
    if (open.nlink > 1n) throw new Error(`${path.basename(target)} is linked from more than one place, so it can't be changed here`);
    await allowed(at);
    await file.truncate(0);
    await file.writeFile(data);
  } finally {
    await file.close();
  }
}

/** Save a download: `savable`, checked again on the file itself. */
export async function saveFile(target: string, data: Uint8Array, dirs: string[] | undefined, opts: { replace?: boolean } = {}): Promise<void> {
  await savable(target, dirs);
  await fs.mkdir(path.dirname(target), { recursive: true });
  if (!dirs) return fs.writeFile(target, data, opts.replace ? undefined : { flag: "wx" });
  await writeChecked(await real(target), data, (at) => savable(at, dirs), opts);
}
