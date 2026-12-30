import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { sha } from "./auth.ts";
import { newSetupCode } from "./setup-code.ts";

/**
 * The code that proves someone is at the computer Bubble AI runs on: whoever can write to its data folder
 * leaves one there (`bubble-ai reset-password`, or the desktop app: apps/desktop/src/password-reset.cjs
 * writes the same file). What it's for is in password-reset.ts.
 */

export const RESET_FILE = "password-reset";
export const LOCAL_RESET_MS = 15 * 60_000;

/** A code typed off another screen: capitals, spaces and dashes don't matter. */
const typed = (code: string) => code.toLowerCase().replace(/[^a-z0-9]/g, "");

/** At the computer Bubble AI runs on: a code its owner can type, or that the desktop app passes on. */
export function writeLocalReset(dataDir: string, at = Date.now()): string {
  const code = newSetupCode();
  const file = path.join(dataDir, RESET_FILE);
  fs.rmSync(file, { force: true });
  // by the open file, never by its name again: as root, a link put there meanwhile would lead somewhere else
  const fd = fs.openSync(file, "wx", 0o600);
  try {
    fs.writeSync(fd, JSON.stringify({ hash: sha(typed(code)), expiresAt: new Date(at + LOCAL_RESET_MS).toISOString() }) + "\n");
    // in a container this may run as root while the server is someone else
    if (process.getuid?.() === 0) {
      const { uid, gid } = fs.statSync(dataDir);
      fs.fchownSync(fd, uid, gid);
    }
  } finally {
    fs.closeSync(fd);
  }
  return code;
}

export function localReset(dataDir: string, code: string): boolean {
  const file = path.join(dataDir, RESET_FILE);
  let saved: { hash?: unknown; expiresAt?: unknown };
  try {
    if (!fs.lstatSync(file).isFile()) return false;
    saved = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return false;
  }
  const until = typeof saved?.expiresAt === "string" ? Date.parse(saved.expiresAt) : NaN;
  // a date further off than one can be written with isn't one of ours
  if (!(until > Date.now() && until <= Date.now() + LOCAL_RESET_MS)) {
    fs.rmSync(file, { force: true });
    return false;
  }
  const given = Buffer.from(sha(typed(code)));
  const real = Buffer.from(typeof saved.hash === "string" ? saved.hash : "");
  return given.length === real.length && crypto.timingSafeEqual(given, real);
}

/** It was used. */
export const spendLocalReset = (dataDir: string) => fs.rmSync(path.join(dataDir, RESET_FILE), { force: true });
