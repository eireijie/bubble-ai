import { closeSync, constants, existsSync, fstatSync, ftruncateSync, lstatSync, mkdirSync, openSync, readFileSync, readlinkSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

/**
 * Notes stay inside their folder. A link in it (on Windows also a junction) is only a link: nothing is read or written
 * where it leads. The notes folder itself may be reached by one, as in iCloud or on another drive.
 */

/** Two names a disk may take for one read the same this way; whether it does, the disk itself says (`Vault.onDisk`). */
export const fold = (p: string) => p.normalize("NFD").toUpperCase().normalize("NFD");

const isGone = (e: unknown) => /^(ENOENT|ENOTDIR)$/.test((e as NodeJS.ErrnoException).code ?? "");

/**
 * This path without any link in it, as the disk spells it. (Some drives on Windows can't say that, or say it isn't there:
 * then every part is looked at, and that fails when it's really gone.)
 */
export const realOf = (abs: string): string => {
  try {
    return realpathSync.native(abs);
  } catch (e) {
    try {
      return realpathSync(abs);
    } catch (again) {
      // (that needs a look at every folder on the way, which isn't always allowed)
      throw isGone(e) ? e : again;
    }
  }
};

/**
 * Where the file or folder `rel` of the folder `root` is, without any link on the way there; null when there is one, also
 * one that leads nowhere or to another place in `root`. What isn't there yet gets the place it would have.
 */
export function placeIn(root: string, rel: string): string | null {
  let real: string;
  try {
    real = realOf(root);
  } catch (e) {
    if (isGone(e)) return path.resolve(root, rel); // it's made with the first note
    throw e;
  }
  const parts = rel.split(path.sep === "/" ? "/" : /[\\/]/).filter(Boolean);
  for (let n = parts.length; n; n--) {
    const there = path.join(real, ...parts.slice(0, n));
    try {
      if (fold(path.relative(real, realOf(there))) !== fold(path.join(...parts.slice(0, n)))) return null;
      break;
    } catch (e) {
      if (!isGone(e)) throw e;
      if (lstatSync(there, { throwIfNoEntry: false })?.isSymbolicLink()) return null;
    }
  }
  return path.join(real, ...parts);
}

/** Opening a file, links aren't followed: on a Mac nowhere in its path (O_NOFOLLOW_ANY, which Node has no name for), elsewhere not at its end. */
const NO_LINKS = process.platform === "darwin" ? 0x20000000 : (constants.O_NOFOLLOW ?? 0);

/** Whether this open file is the one at `abs`, however things moved meanwhile. */
function isAt(file: number, abs: string): boolean {
  if (process.platform === "darwin") return true;
  if (process.platform === "linux") return fold(readlinkSync(`/proc/self/fd/${file}`)) === fold(abs);
  return fold(realOf(abs)) === fold(abs) && lstatSync(abs, { bigint: true }).ino === fstatSync(file, { bigint: true }).ino;
}

/** How often a file is opened again that somebody put a new one in place of meanwhile, as most editors do when they save. */
const TRIES = 5;
const elsewhere = (abs: string) => Object.assign(new Error(`${abs} is somewhere else by now`), { code: "ELOOP" });

/** Open a file or folder at a place without links (`placeIn`), and no other one. */
function openAt(abs: string, flags: number): number {
  for (let tries = 0; tries < TRIES; tries++) {
    const file = openSync(abs, flags | NO_LINKS);
    try {
      if (isAt(file, abs)) return file;
    } catch (e) {
      closeSync(file);
      throw e;
    }
    closeSync(file);
  }
  throw elsewhere(abs);
}

/** The words of the file at `abs`, right now. */
export function wordsOf(abs: string): Buffer {
  const file = openAt(abs, constants.O_RDONLY);
  try {
    return readFileSync(file);
  } finally {
    closeSync(file);
  }
}

/** The same without keeping everybody waiting (a note in iCloud may have to come down first), and when it was last written. */
export async function noteOf(abs: string): Promise<{ raw: string; mtimeMs: number }> {
  for (let tries = 0; tries < TRIES; tries++) {
    const file = await fs.open(abs, constants.O_RDONLY | NO_LINKS);
    try {
      if (isAt(file.fd, abs)) return { raw: await file.readFile("utf8"), mtimeMs: (await file.stat()).mtimeMs };
    } finally {
      await file.close();
    }
  }
  throw elsewhere(abs);
}

/**
 * Do something in the folder at `abs`, and in no other one. `at` names a file in it by the folder itself, whatever is on
 * the way there by now: Linux and Macs have such names (/proc, /.vol). Where there are none (Windows, and drives that
 * can't have links on a Mac), it's the path that was right a moment ago.
 */
function inFolder<T>(abs: string, act: (at: (name: string) => string) => T): T {
  if (process.platform === "win32") return act((name) => path.join(abs, name));
  const folder = openAt(abs, constants.O_RDONLY);
  try {
    let held = abs;
    if (process.platform === "linux") held = `/proc/self/fd/${folder}`;
    else if (process.platform === "darwin") {
      const { dev, ino } = fstatSync(folder, { bigint: true });
      if (existsSync(`/.vol/${dev}/${ino}`)) held = `/.vol/${dev}/${ino}`;
    }
    return act((name) => path.join(held, name));
  } finally {
    closeSync(folder);
  }
}

/** Write the file at `abs`. Nothing in it is touched before it's sure which one it is: then `begun` is told. */
export function writeTo(abs: string, words: string | Buffer, begun?: () => void): void {
  const [folder, name] = [path.dirname(abs), path.basename(abs)];
  const how = constants.O_WRONLY | constants.O_CREAT;
  // (a new one is made in its folder, and nowhere else)
  const file = process.platform === "linux" ? inFolder(folder, (at) => openSync(at(name), how | NO_LINKS)) : openAt(abs, how);
  try {
    begun?.();
    ftruncateSync(file);
    writeFileSync(file, words);
  } finally {
    closeSync(file);
  }
}

/** Make the folder at `abs`, and those it's in. */
export function makeFolder(abs: string): void {
  if (existsSync(abs)) return;
  makeFolder(path.dirname(abs));
  inFolder(path.dirname(abs), (at) => mkdirSync(at(path.basename(abs)), { recursive: true }));
}

/** Give the file or folder at `from` the place `to`. A link is only itself. */
export function moveTo(from: string, to: string): void {
  inFolder(path.dirname(from), (was) => inFolder(path.dirname(to), (is) => renameSync(was(path.basename(from)), is(path.basename(to)))));
}

/** Delete the file at `abs`, or the link that is there. */
export function dropAt(abs: string): void {
  inFolder(path.dirname(abs), (at) => unlinkSync(at(path.basename(abs))));
}
