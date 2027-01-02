import fs from "node:fs";
import path from "node:path";

/**
 * Reading a file of a checkout an agent works in. The agent (or the repo) can put a link anywhere in
 * it, and swap one in at any moment, so nothing is followed and what was opened is checked again.
 */

const WIN = process.platform === "win32";
const outside = () => new Error("that file isn't in the repo");

const stat = (p: string) => fs.lstatSync(p, { bigint: true, throwIfNoEntry: false });

/**
 * Is this checkout, or a folder it's in below Bubble AI's own folder, a link? Git records checkouts
 * by their real path, so one that is now a link leads somewhere else.
 */
export function linkedCheckout(dir: string, checkout: string): boolean {
  const link = (p: string) => !!stat(p)?.isSymbolicLink();
  const within = (top: string) => {
    const rel = path.relative(top, checkout);
    return !!rel && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
  };
  let own = path.resolve(dir);
  if (!within(own)) {
    try {
      own = fs.realpathSync.native(own);
    } catch {
      // no folder there: nothing of Bubble AI's is in it
    }
  }
  // another checkout than Bubble AI's own: only its folder
  if (!within(own)) return link(checkout);
  for (let p = path.resolve(checkout); p !== own && p !== path.dirname(p); p = path.dirname(p)) if (link(p)) return true;
  return false;
}

/** The parts of a path in a checkout, or an error: never `..`, never Git's own folder. */
function partsOf(file: string): string[] {
  const parts = file.split(WIN ? /[\\/]/ : "/").filter((p) => p && p !== ".");
  // Git's folder by any name a disk gives it: any case, and on Windows trailing dots, streams and short names
  const gits = (p: string) => {
    const name = (WIN ? p.replace(/(::.*|[. ]+)$/, "") : p).toLowerCase();
    return name === ".git" || (WIN && name === "git~1");
  };
  if (!parts.length || parts.some((p) => p === ".." || gits(p) || (WIN && p.includes(":")))) throw outside();
  return parts;
}

/** Is a folder on the way to this file a link? */
export function behindLink(checkout: string, file: string): boolean {
  let at = checkout;
  return file.split("/").slice(0, -1).some((part) => !!stat((at = path.join(at, part)))?.isSymbolicLink());
}

export interface Inside {
  /** a link's `text` is where it points, as Git stores it: never what's there */
  link: boolean;
  text: Buffer;
  /** the whole file's size */
  size: number;
  executable: boolean;
}

/** Up to `max` bytes of one file in `checkout`. Only a plain file or a link, never through a link. */
export function readInside(dir: string, checkout: string, file: string, max: number): Inside {
  const parts = partsOf(file);
  // the folders the file is reached through, and those the checkout is: swapping one in changes them
  const stamp = () => {
    if (linkedCheckout(dir, checkout)) throw outside();
    let at = path.resolve(checkout);
    const seen = [stat(path.dirname(at))];
    for (const part of ["", ...parts.slice(0, -1)]) {
      at = path.join(at, part);
      const s = stat(at);
      if (!s?.isDirectory()) throw outside();
      seen.push(s);
    }
    return seen.map((s) => `${s?.ino}:${s?.mtimeNs}:${s?.ctimeNs}`).join();
  };
  const before = stamp();
  const full = path.join(path.resolve(checkout), ...parts);
  const found = stat(full);
  if (!found) throw outside();
  const unchanged = () => {
    if (stamp() !== before) throw new Error("the files changed while they were read; try again");
  };
  if (found.isSymbolicLink()) {
    const text = fs.readlinkSync(full, "buffer");
    unchanged();
    return { link: true, text, size: text.length, executable: false };
  }
  // a pipe, socket or device is never opened: reading one can wait for ever
  if (!found.isFile()) throw new Error("that isn't a file");
  const fd = fs.openSync(full, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
  try {
    const opened = fs.fstatSync(fd, { bigint: true });
    // (Windows numbers a disk differently when asked of an open file)
    if (!opened.isFile() || opened.ino !== found.ino || (!WIN && opened.dev !== found.dev)) throw outside();
    // the disk's own name for it, which a short name or another case doesn't hide
    const rel = path.relative(fs.realpathSync.native(checkout), fs.realpathSync.native(full));
    partsOf(rel);
    if (path.isAbsolute(rel)) throw outside();
    const text = Buffer.alloc(Math.min(Number(opened.size), max));
    let read = 0;
    for (let n = 1; n && read < text.length; read += n) n = fs.readSync(fd, text, read, text.length - read, read);
    unchanged();
    return { link: false, text: text.subarray(0, read), size: Number(opened.size), executable: !WIN && (Number(opened.mode) & 0o111) !== 0 };
  } finally {
    fs.closeSync(fd);
  }
}
