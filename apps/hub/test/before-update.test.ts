import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { buildHub } from "../src/app.ts";
import { COPY, copyBeforeUpdate, dropOldCopy } from "../src/before-update.ts";
import { openDb } from "../src/db.ts";

const GB = 1024 ** 3;
const KEY = '{"key":"sk-in-the-clear"}';
let dir: string;
let said: string[];
const at = (name: string) => path.join(dir, name);
const start = (free = 100 * GB) => copyBeforeUpdate(dir, { free: () => free, log: (line) => said.push(line) });
const copies = () => fs.readdirSync(dir).filter((n) => n.startsWith(COPY));
/** What a database says, opened on its own. */
const inside = (file: string) => {
  const db = new Database(file, { fileMustExist: true });
  const closed = (db.prepare("PRAGMA table_info(files)").all() as { name: string }[]).some((c) => c.name === "closed");
  const out = { closed, keys: db.prepare("SELECT secret_json FROM model_connections").pluck().all(), kept: db.prepare("SELECT v FROM kept").pluck().all() };
  db.close();
  return out;
};
/** A database as 0.1.23 left it: without what 0.1.24 adds, and with a sign-in in the clear. */
const old = () => {
  const db = openDb(at("wisp.db"));
  db.exec("ALTER TABLE files DROP COLUMN closed; CREATE TABLE kept (v TEXT)");
  db.prepare("INSERT INTO kept VALUES ('from 0.1.23')").run();
  db.pragma("foreign_keys = OFF");
  db.prepare("INSERT INTO model_connections (id, workspace_id, user_id, provider, kind, label, secret_json, created_at, updated_at) VALUES ('mc_1', 'w', 'u', 'anthropic', 'key', 'Claude', ?, '2026-12-01', '2026-12-01')").run(KEY);
  return db;
};

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "wisp-before-"));
  said = [];
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("the copy from before an update", () => {
  it("has everything, also what's still in the write-ahead log, and only this account may read it", async () => {
    const db = old();
    db.pragma("wal_checkpoint(TRUNCATE)");
    db.pragma("wal_autocheckpoint = 0");
    db.prepare("INSERT INTO kept VALUES ('only in the log')").run();
    expect(fs.statSync(at("wisp.db-wal")).size).toBeGreaterThan(0);
    expect(await start()).toBe("kept");
    db.close();
    expect(copies()).toEqual([COPY]);
    expect(inside(at(COPY))).toEqual({ closed: false, keys: [KEY], kept: ["from 0.1.23", "only in the log"] });
    if (process.platform !== "win32") expect(fs.statSync(at(COPY)).mode & 0o777).toBe(0o600);
  });

  it("is from before the server changes anything, and is made once", async () => {
    old().close();
    const quiet = vi.spyOn(console, "log").mockImplementation(() => {});
    const { app, hub } = await buildHub({ dataDir: dir, webDir: "/none", setupCode: false });
    // the server itself keeps the sign-in encrypted from now on
    expect(hub.store.db.prepare("SELECT secret_json FROM model_connections").pluck().get()).not.toBe(KEY);
    hub.store.db.prepare("INSERT INTO kept VALUES ('from 0.1.24')").run();
    await app.close();
    const first = fs.readFileSync(at(COPY));
    expect(inside(at(COPY))).toEqual({ closed: false, keys: [KEY], kept: ["from 0.1.23"] });
    expect(await start()).toBe("not needed");
    expect(copies()).toEqual([COPY]);
    expect(inside(at("wisp.db")).kept).toEqual(["from 0.1.23", "from 0.1.24"]);
    expect(first.length).toBeGreaterThan(0);
    // nor another one after it's gone
    fs.rmSync(at(COPY));
    expect([await start(), copies()]).toEqual(["not needed", []]);
    quiet.mockRestore();
  });

  it("is whole when two servers start at once, and never holds what one of them already changed", async () => {
    old().close();
    const both = await Promise.all([start(), start().then((r) => (openDb(at("wisp.db")).close(), r)), start()]);
    expect(both).toContain("kept");
    expect(copies()).toEqual([COPY]);
    expect(inside(at(COPY))).toMatchObject({ closed: false, keys: [KEY], kept: ["from 0.1.23"] });
  });

  it("isn't made for a new server", async () => {
    expect(await start()).toBe("not needed");
    fs.writeFileSync(at("wisp.db"), "");
    expect(await start()).toBe("not needed");
    openDb(at("wisp.db")).close();
    expect([await start(), copies(), said]).toEqual(["not needed", [], []]);
  });

  it("is left out when there isn't plenty of room, and the log says so", async () => {
    old().close();
    expect([await start(GB), copies()]).toEqual(["no copy", []]);
    expect(said).toEqual([expect.stringMatching(/^\[wisp\] no copy .*free space/)]);
  });

  it("never keeps the server from starting: half a copy is taken away again", async () => {
    old().close();
    const failing = vi.spyOn(Database.prototype, "backup").mockImplementation(async (to: string) => {
      fs.writeFileSync(to, "half of it");
      throw new Error("disk full");
    });
    expect([await start(), copies()]).toEqual(["no copy", []]);
    expect(said).toEqual([expect.stringMatching(/disk full/)]);
    failing.mockRestore();
    // a database that can't be read is for the start itself to complain about
    fs.writeFileSync(at("wisp.db"), "not a database at all, but long enough to look at".repeat(100));
    fs.rmSync(at("wisp.db-wal"), { force: true });
    expect([await start(), copies()]).toEqual(["no copy", []]);
  });

  it("doesn't keep people waiting on a slow disk", async () => {
    old().close();
    expect(await copyBeforeUpdate(dir, { free: () => 100 * GB, log: (line) => said.push(line), longest: 0 })).toBe("no copy");
    expect([copies(), said]).toEqual([[], [expect.stringMatching(/took too long/)]]);
  });

  it("is gone after two weeks, as is the half a stopped start left", async () => {
    old().close();
    await start();
    fs.writeFileSync(at(`${COPY}.abcd.part`), "half");
    const day = 24 * 3600_000;
    dropOldCopy(dir);
    expect(copies()).toHaveLength(2);
    dropOldCopy(dir, Date.now() + day);
    expect(copies()).toEqual([COPY]);
    dropOldCopy(dir, Date.now() + 13 * day);
    expect(copies()).toEqual([COPY]);
    dropOldCopy(dir, Date.now() + 15 * day);
    expect(copies()).toEqual([]);
    expect(fs.existsSync(at("wisp.db"))).toBe(true);
  });
});
