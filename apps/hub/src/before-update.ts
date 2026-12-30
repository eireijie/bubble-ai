import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

// 0.1.24 changes the database in ways 0.1.23 can't read (saved AI sign-ins are encrypted), so before it first
// opens an older one it keeps a copy of it beside it, for going back. The copy holds those sign-ins as they
// were, in the clear: only this account may read it, no download or backup takes it along, and it's gone after two weeks.

export const COPY = "wisp.db.before-0.1.24";
const KEPT_MS = 14 * 24 * 3600_000;
const GB = 1024 ** 3;
/** Copying more than this, or for longer, would keep people waiting for the start. */
const MOST = 2 * GB;
const LONGEST_MS = 30_000;

/** Whether a database is one 0.1.24 hasn't changed yet: it has people's things in it, and not what 0.1.24 adds. */
function older(db: Database.Database): boolean {
  const columns = (table: string) => db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  return columns("messages").length > 0 && !columns("files").some((c) => c.name === "closed");
}

const sizeOf = (file: string) => (fs.existsSync(file) ? fs.statSync(file).size : 0);
const freeIn = (dir: string) => {
  const s = fs.statfsSync(dir);
  return s.bavail * s.bsize;
};

/**
 * Keep a copy of an older database before it's changed. Whatever goes wrong, the server starts: without
 * room for it there's no copy, and half a copy is taken away again. Says what it did, for the log.
 */
export async function copyBeforeUpdate(dataDir: string, { free = freeIn, log = (line: string) => console.log(line), longest = LONGEST_MS }: { free?: (dir: string) => number; log?: (line: string) => void; longest?: number } = {}): Promise<"kept" | "not needed" | "no copy"> {
  const file = path.join(dataDir, "wisp.db");
  const half = path.join(dataDir, `${COPY}.${crypto.randomBytes(4).toString("hex")}.part`);
  const drop = () => ["", "-wal", "-shm", "-journal"].forEach((s) => fs.rmSync(half + s, { force: true }));
  let db: Database.Database | undefined;
  let copy: Database.Database | undefined;
  try {
    if (!sizeOf(file)) return "not needed";
    db = new Database(file);
    if (!older(db)) return "not needed";
    const size = sizeOf(file) + sizeOf(`${file}-wal`);
    const why = size > MOST ? "it's too big" : free(dataDir) - size < Math.max(GB, size) ? "there isn't enough free space" : null;
    if (why) {
      log(`[wisp] no copy of the database from before this update: ${why}`);
      return "no copy";
    }
    drop();
    fs.closeSync(fs.openSync(half, "wx", 0o600));
    // SQLite's own backup: page for page, with what's still in the write-ahead log
    const began = Date.now();
    await db.backup(half, {
      progress: () => {
        if (Date.now() - began >= longest) throw new Error("copying it took too long");
        return 5000;
      },
    });
    copy = new Database(half, { fileMustExist: true });
    // one file, without a write-ahead log beside it
    copy.pragma("journal_mode = DELETE");
    // another start may have changed the database meanwhile: that's no copy from before
    const good = older(copy) && copy.pragma("quick_check", { simple: true }) === "ok";
    copy.close();
    if (!good) {
      drop();
      return "no copy";
    }
    fs.renameSync(half, path.join(dataDir, COPY));
    log(`[wisp] kept the database from before this update as ${COPY}, for two weeks`);
    return "kept";
  } catch (e) {
    if (copy?.open) copy.close();
    try {
      drop();
    } catch {}
    log(`[wisp] no copy of the database from before this update: ${(e as Error).message}`);
    return "no copy";
  } finally {
    if (db?.open) db.close();
  }
}

/** Takes the copy away once it's two weeks old, and the half of one a start that was cut short left behind. */
export function dropOldCopy(dataDir: string, now = Date.now()) {
  try {
    for (const name of fs.readdirSync(dataDir)) {
      if (!name.startsWith(COPY)) continue;
      const file = path.join(dataDir, name);
      if (now - fs.statSync(file).mtimeMs > (name === COPY ? KEPT_MS : 3600_000)) fs.rmSync(file, { force: true });
    }
  } catch {} // it can't be removed now: tried again in an hour
}
