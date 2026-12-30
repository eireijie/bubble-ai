import fs from "node:fs";
import path from "node:path";

/**
 * Programs by their full path. On Windows, Bubble AI starts Git and other programs by where they are,
 * looked up in the folders PATH names in full and nowhere else. On Mac and Linux the name is enough,
 * and stays as it is.
 *
 * Not in the index, which the web app shares: this reads the disk.
 */

export interface ProgramOptions {
  /** the environment it starts in, whose PATH counts */
  env?: NodeJS.ProcessEnv;
  /** take a .bat or .cmd too, as npm installs commands: only cmd.exe can start those */
  scripts?: boolean;
  /** for tests */
  platform?: NodeJS.Platform;
  isFile?: (file: string) => boolean;
}

/** A folder or file named in full: from its drive, or on another computer. Anything less depends on where a program starts. */
const FULL = /^(?:[a-z]:[\\/]|[\\/]{2})/i;

/** Stand-ins for Store apps count: Windows starts those, but Node can't look behind them. */
const onDisk = (file: string) => {
  try {
    return !fs.lstatSync(file).isDirectory();
  } catch {
    return false;
  }
};

/** What this computer runs, also while a test has the rest of the code think it's another. */
const system = process.platform;

/** PATH, whichever way its name is written: of two, Node hands on the first in order. */
const pathOf = (env: NodeJS.ProcessEnv) => env.PATH ?? env[Object.keys(env).filter((k) => k.toUpperCase() === "PATH").sort()[0] ?? "PATH"] ?? "";

/** What was found, by name and PATH. Not scripts: a newer copy somebody installs counts from the next start. */
const found = new Map<string, string>();

/** Where a program is on Windows, or null when no folder on PATH has it. */
export function findProgram(name: string, { env = process.env, scripts = false, isFile = onDisk }: ProgramOptions = {}): string | null {
  const PATH = pathOf(env);
  const key = `${name}\n${PATH}`;
  const known = scripts ? undefined : found.get(key);
  // gone since (updated, installed elsewhere): look again, as for one that wasn't there
  if (known && isFile(known)) return known;
  // a folder with a ; in its name is in quotes
  const folders = (PATH.match(/(?:"[^"]*"|[^;"])+/g) ?? []).map((dir) => dir.replaceAll('"', "")).filter((dir) => FULL.test(dir));
  const files = /\.(?:com|exe|bat|cmd)$/i.test(name) ? [name] : [".com", ".exe", ...(scripts ? [".bat", ".cmd"] : [])].map((ending) => name + ending);
  for (const dir of /[\\/:]/.test(name) ? [""] : folders)
    for (const file of files.map((f) => path.win32.join(dir, f)))
      if (FULL.test(file) && isFile(file)) {
        if (!scripts) found.set(key, file);
        return file;
      }
  return null;
}

/** What to start for a program's name. One that isn't there throws what starting it would have. */
export function programPath(name: string, opts: ProgramOptions = {}): string {
  if ((opts.platform ?? system) !== "win32") return name;
  const file = findProgram(name, opts);
  if (!file) throw Object.assign(new Error(`spawn ${name} ENOENT`), { code: "ENOENT", syscall: `spawn ${name}`, path: name });
  return file;
}
