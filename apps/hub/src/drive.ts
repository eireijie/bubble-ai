/**
 * The drive: folders and files per workspace. Names and versions are in SQLite, bytes on disk under
 * <data>/drive/blobs by hash. Every method takes the person or agent asking (Who) and checks them
 * itself, so no caller can forget to.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import {
  DRIVE_VERSIONS,
  DrivePathError,
  MAX_DOC_CHARS,
  MAX_DRIVE_BYTES,
  atLeast,
  driveChecker,
  driveKey,
  drivePath,
  driveRules,
  teamChain,
  type Actor,
  type DriveAccess,
  type DriveEntry,
  type DriveTrashEntry,
  type DriveVersion,
  type MemoryLevel,
  type Role,
  type Viewer,
} from "@bubble-ai/core";
import { id, now } from "./auth.ts";
import type { Hub } from "./hub.ts";
import { HIDDEN } from "./redact.ts";

export class DriveError extends Error {
  constructor(message: string, readonly status = 400, readonly extra: Record<string, unknown> = {}) {
    super(message);
  }
}

/** Who is asking, and what they may do in each top folder. */
export interface Who {
  workspaceId: string;
  actor: Actor;
  role?: Role;
  /** the person an agent is working for (themselves, for a person) */
  requester: string | null;
  level(root: string): MemoryLevel;
  /** whether a top folder belongs to someone or something that's still here */
  exists(root: string): boolean;
  /** an agent set to Read only: it changes files in its own folder and nowhere else */
  readOnly: boolean;
}

/** A path inside the drive: its top folder ("shared", "people/usr_1") and the names under it. */
export interface Target {
  root: string;
  rest: string[];
  path: string;
}

interface Row {
  id: string;
  workspace_id: string;
  path: string;
  path_key: string;
  name: string;
  kind: "file" | "folder";
  mime: string | null;
  size: number | null;
  sha256: string | null;
  version: number | null;
  updated_by_kind: "user" | "agent";
  updated_by_id: string;
  created_at: string;
  updated_at: string;
  trashed_at: string | null;
  trash_id: string | null;
  trashed_by_kind: "user" | "agent" | null;
  trashed_by_id: string | null;
}

interface VersionRow {
  version: number;
  sha256: string;
  size: number;
  mime: string;
  by_kind: "user" | "agent";
  by_id: string;
  at: string;
  source: string;
  kept: number;
}

export interface WriteOptions {
  /** the version the writer last saw (0: it must not exist yet); a different one answers 409 */
  ifVersion?: number;
  /** replace a file that's there even without ifVersion (its old bytes stay as a version) */
  replace?: boolean;
  mime?: string;
  /** "pdf_edit" pins the copy from before it, so the original is never pruned */
  source?: "pdf_edit" | "restore";
}

const MIME: Record<string, string> = {
  md: "text/markdown", markdown: "text/markdown", txt: "text/plain", log: "text/plain", csv: "text/csv", tsv: "text/tab-separated-values",
  json: "application/json", yaml: "text/yaml", yml: "text/yaml", xml: "application/xml", html: "text/html", css: "text/css", js: "text/javascript", ts: "text/plain",
  pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml", heic: "image/heic",
  mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm", mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav",
  zip: "application/zip", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

export const mimeFor = (name: string, fallback = "application/octet-stream") => MIME[path.extname(name).slice(1).toLowerCase()] ?? fallback;

const PREFIX = "drv";

const rootOf = (p: string) => {
  const [space, owner] = p.split("/");
  return space === "shared" ? "shared" : `${space}/${owner}`;
};
/** Everything under a folder: its key + "/" up to (not including) + "0", the character after "/". */
const under = (key: string) => [`${key}/`, `${key}0`] as const;
const parentKey = (key: string) => key.slice(0, key.lastIndexOf("/"));

export class Drive {
  private blobDir: string;
  private locks = new Map<string, Promise<unknown>>();

  constructor(private hub: Hub, dataDir: string) {
    this.blobDir = path.join(dataDir, "drive", "blobs");
  }

  private get db() {
    return this.hub.store.db;
  }

  // --- who ------------------------------------------------------------------------------------

  private teams(workspaceId: string) {
    return this.hub.store.teams(workspaceId);
  }

  private shape(workspaceId: string) {
    const store = this.hub.store;
    const teams = this.teams(workspaceId);
    return {
      agents: store.agents(workspaceId),
      // guests can't change anything, so they have no folder of their own: just shared/
      people: store.members(workspaceId).filter((m) => m.role !== "guest"),
      teams: teams.map((t) => ({
        id: t.id,
        name: t.name,
        above: teamChain(t, teams),
        onlyPeople: store.channel(t.channelId)?.private
          ? store.channelMembers(t.channelId).filter((m) => m.kind === "user" && ["owner", "member"].includes(store.role(workspaceId, m.id) ?? "")).map((m) => m.id)
          : null,
      })),
    };
  }

  /**
   * `requester` is the person an agent is working for. The agent gets nothing they couldn't open
   * themselves, and their private folder only while it works for them.
   */
  who(c: { workspaceId: string; actor: Actor; viewer: Viewer }, requester: string | null): Who {
    const { workspaceId, actor, viewer } = c;
    const shape = this.shape(workspaceId);
    const personRole = actor.kind === "agent" && requester ? (this.hub.store.role(workspaceId, requester) ?? undefined) : undefined;
    const workingFor: Viewer | null = personRole ? { actor: { kind: "user", id: requester! }, role: personRole } : null;
    const rules = driveRules(shape, workingFor ? { agentId: actor.id, userId: requester! } : null);
    const check = driveChecker(viewer, rules, workingFor);
    const here = new Set(["shared", ...shape.people.map((p) => `people/${p.id}`), ...shape.agents.map((a) => `agents/${a.id}`), ...shape.teams.map((t) => `teams/${t.id}`)]);
    const exists = (root: string) => here.has(root);
    const readOnly = actor.kind === "agent" && this.hub.store.agent(actor.id)?.settings.access === "read-only";
    const allowed = (root: string): MemoryLevel => {
      const level = check(root);
      return readOnly && root !== `agents/${actor.id}` && atLeast(level, "read") ? "read" : level;
    };
    return {
      workspaceId,
      actor,
      role: viewer.role,
      requester: actor.kind === "user" ? actor.id : workingFor ? requester : null,
      // a folder whose person, agent or team is gone is only for owners to sort out
      level: (root) => (exists(root) ? allowed(root) : viewer.role === "owner" ? "manage" : "none"),
      exists,
      readOnly,
    };
  }

  private need(who: Who, root: string, level: "read" | "edit") {
    if (atLeast(who.level(root), level)) return;
    if (who.role === "guest" && level === "edit") throw new DriveError("Guests can open files but not change them.", 403);
    if (who.readOnly && level === "edit" && atLeast(who.level(root), "read")) throw new DriveError("You're set to Read only, so you can only change files in me/. A person can change that on your page (Permissions).", 403);
    throw new DriveError(level === "read" ? "You don't have access to that folder." : "You can't change files in that folder.", 403);
  }

  // --- paths ----------------------------------------------------------------------------------

  /**
   * A path or item id as a place in the drive. "me/" is your own folder, "person/" the one of the
   * person an agent is working for, and agents and teams can be named by handle or team name.
   */
  target(who: Who, ref: string): Target {
    if (ref.startsWith(`${PREFIX}_`) && !ref.includes("/")) {
      const row = this.db.prepare("SELECT * FROM drive_items WHERE id = ? AND workspace_id = ? AND trashed_at IS NULL").get(ref, who.workspaceId) as Row | undefined;
      if (!row) throw new DriveError("There's no file there.", 404);
      return this.target(who, row.path);
    }
    let parts: string[];
    try {
      parts = drivePath(ref);
    } catch (e) {
      if (e instanceof DrivePathError) throw new DriveError(e.message);
      throw e;
    }
    const first = (parts.shift() ?? "").toLowerCase();
    const at = (root: string): Target => ({ root, rest: parts, path: [root, ...parts].join("/") });
    if (first === "shared") return at("shared");
    if (first === "me") return at(`${who.actor.kind === "agent" ? "agents" : "people"}/${who.actor.id}`);
    if (first === "person") {
      if (!who.requester) throw new DriveError("You're not working for anyone right now, so there's no person/ folder.", 403);
      return at(`people/${who.requester}`);
    }
    if (first === "people" || first === "agents" || first === "teams") {
      const given = parts.shift();
      if (!given) throw new DriveError(`Say whose folder: ${first}/<name>/…`);
      return at(`${first}/${this.ownerId(who.workspaceId, first, given)}`);
    }
    throw new DriveError("Start the path with shared/, me/, person/, agents/ or teams/.");
  }

  private ownerId(workspaceId: string, space: "people" | "agents" | "teams", given: string): string {
    const want = given.toLowerCase();
    const bare = want.replace(/^[@#]/, "");
    if (space === "people") return this.hub.store.members(workspaceId).find((m) => m.id.toLowerCase() === want)?.id ?? given;
    if (space === "agents") return this.hub.store.agents(workspaceId).find((a) => a.id.toLowerCase() === want || a.handle.toLowerCase() === bare)?.id ?? given;
    return this.teams(workspaceId).find((t) => t.id.toLowerCase() === want || t.name.toLowerCase() === bare)?.id ?? given;
  }

  private row(workspaceId: string, p: string): Row | undefined {
    return this.db.prepare("SELECT * FROM drive_items WHERE workspace_id = ? AND path_key = ? AND trashed_at IS NULL").get(workspaceId, driveKey(p)) as Row | undefined;
  }

  private entry(who: Who, r: Row): DriveEntry {
    return {
      id: r.id,
      path: r.path,
      name: r.name,
      kind: r.kind,
      size: r.size,
      mime: r.mime,
      version: r.version,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      updatedBy: { kind: r.updated_by_kind, id: r.updated_by_id },
      access: atLeast(who.level(rootOf(r.path)), "edit") ? "edit" : "read",
    };
  }

  private rootEntry(who: Who, root: string, name: string): DriveEntry {
    return { id: null, path: root, name, kind: "folder", size: null, mime: null, version: null, createdAt: null, updatedAt: null, updatedBy: null, access: atLeast(who.level(root), "edit") ? "edit" : "read" };
  }

  /** The top folders this person or agent may open. */
  roots(who: Who): DriveEntry[] {
    const store = this.hub.store;
    const all: [string, string][] = [
      ["shared", "Shared"],
      ...store.members(who.workspaceId).map((m) => [`people/${m.id}`, m.name] as [string, string]),
      ...store.agents(who.workspaceId).map((a) => [`agents/${a.id}`, a.name] as [string, string]),
      ...this.teams(who.workspaceId).map((t) => [`teams/${t.id}`, t.name] as [string, string]),
    ];
    return this.counted(who.workspaceId, all.filter(([root]) => who.exists(root) && atLeast(who.level(root), "read")).map(([root, name]) => this.rootEntry(who, root, name)));
  }

  /** How much is directly inside each folder of a listing. */
  private counted(workspaceId: string, entries: DriveEntry[]): DriveEntry[] {
    const dirs = entries.filter((e) => e.kind === "folder");
    if (!dirs.length) return entries;
    const rows = this.db
      .prepare(`SELECT parent_key, COUNT(*) AS items, SUM(kind = 'folder') AS folders FROM drive_items WHERE workspace_id = ? AND trashed_at IS NULL AND parent_key IN (${dirs.map(() => "?").join(",")}) GROUP BY parent_key`)
      .all(workspaceId, ...dirs.map((e) => driveKey(e.path))) as { parent_key: string; items: number; folders: number }[];
    const by = new Map(rows.map((r) => [r.parent_key, r]));
    return entries.map((e) => (e.kind === "folder" ? { ...e, items: by.get(driveKey(e.path))?.items ?? 0, folders: by.get(driveKey(e.path))?.folders ?? 0 } : e));
  }

  /**
   * Who can open the top folder a path is in, by the same rules every request goes through. Agents
   * working for a person also reach that person's folder while they do: that isn't listed here.
   */
  access(who: Who, ref: string): DriveAccess {
    const t = this.target(who, ref);
    this.need(who, t.root, "read");
    const store = this.hub.store;
    const rules = driveRules(this.shape(who.workspaceId));
    const out: DriveAccess = { root: t.root, people: [], agents: [] };
    const add = (into: DriveAccess["people"], id: string, level: MemoryLevel) => {
      if (atLeast(level, "read")) into.push({ id, level: atLeast(level, "edit") ? "edit" : "read" });
    };
    for (const m of store.members(who.workspaceId)) add(out.people, m.id, driveChecker({ actor: { kind: "user", id: m.id }, role: m.role }, rules)(t.root));
    for (const a of store.agents(who.workspaceId)) {
      const level = driveChecker(this.hub.access.agentViewer(a), rules)(t.root);
      // Read only agents change their own folder and nothing else
      add(out.agents, a.id, a.settings.access === "read-only" && t.root !== `agents/${a.id}` && atLeast(level, "read") ? "read" : level);
    }
    return out;
  }

  /** The item at a target the caller may read (or edit), or 404. */
  private item(who: Who, ref: string, level: "read" | "edit"): { t: Target; row: Row } {
    const t = this.target(who, ref);
    this.need(who, t.root, level);
    if (!t.rest.length) throw new DriveError("That's a top folder, not a file.");
    const row = this.row(who.workspaceId, t.path);
    if (!row) throw new DriveError("There's no file there.", 404);
    return { t, row };
  }

  private fileRow(who: Who, ref: string, level: "read" | "edit"): Row {
    const { row } = this.item(who, ref, level);
    if (row.kind !== "file") throw new DriveError("That's a folder.");
    return row;
  }

  info(who: Who, ref: string): DriveEntry {
    return this.entry(who, this.item(who, ref, "read").row);
  }

  /** The item there, or null: for writers deciding between making and replacing. */
  find(who: Who, ref: string): DriveEntry | null {
    const t = this.target(who, ref);
    this.need(who, t.root, "read");
    const row = t.rest.length ? this.row(who.workspaceId, t.path) : undefined;
    return row ? this.entry(who, row) : null;
  }

  list(who: Who, ref: string): { path: string; entries: DriveEntry[] } {
    if (!ref.split("/").some(Boolean)) return { path: "", entries: this.roots(who) };
    const t = this.target(who, ref);
    this.need(who, t.root, "read");
    let at = t.root;
    if (t.rest.length) {
      const row = this.row(who.workspaceId, t.path);
      if (!row) throw new DriveError("There's no folder there.", 404);
      if (row.kind !== "folder") throw new DriveError("That's a file, not a folder.");
      at = row.path;
    } else if (!who.exists(t.root) && who.role !== "owner") throw new DriveError("There's no folder there.", 404);
    const rows = this.db
      .prepare("SELECT * FROM drive_items WHERE workspace_id = ? AND parent_key = ? AND trashed_at IS NULL ORDER BY kind = 'file', name_key")
      .all(who.workspaceId, driveKey(at)) as Row[];
    return { path: at, entries: this.counted(who.workspaceId, rows.map((r) => this.entry(who, r))) };
  }

  search(who: Who, query: string, within?: string): DriveEntry[] {
    const like = `%${driveKey(query).replace(/[\\%_]/g, "\\$&")}%`;
    let range: readonly [string, string] | null = null;
    if (within) {
      const t = this.target(who, within);
      this.need(who, t.root, "read");
      range = under(driveKey(t.path));
    }
    const rows = this.db
      .prepare(`SELECT * FROM drive_items WHERE workspace_id = ? AND trashed_at IS NULL AND name_key LIKE ? ESCAPE '\\'${range ? " AND path_key >= ? AND path_key < ?" : ""} ORDER BY updated_at DESC`)
      .all(who.workspaceId, like, ...(range ?? [])) as Row[];
    // one access answer per top folder, not one per row
    const seen = new Map<string, boolean>();
    const may = (root: string) => seen.get(root) ?? seen.set(root, atLeast(who.level(root), "read")).get(root)!;
    return rows.filter((r) => may(rootOf(r.path))).slice(0, 200).map((r) => this.entry(who, r));
  }

  // --- blobs ----------------------------------------------------------------------------------

  private blob(sha: string) {
    return path.join(this.blobDir, sha.slice(0, 2), sha);
  }

  private async putBlob(data: Buffer): Promise<string> {
    if (data.length > MAX_DRIVE_BYTES) throw new DriveError(`Files bigger than ${MAX_DRIVE_BYTES / 1024 / 1024} MB can't be kept here.`, 413);
    const sha = crypto.createHash("sha256").update(data).digest("hex");
    const dest = this.blob(sha);
    if (!fs.existsSync(dest)) {
      await fsp.mkdir(path.dirname(dest), { recursive: true });
      const tmp = `${dest}.${crypto.randomBytes(6).toString("hex")}.tmp`;
      await fsp.writeFile(tmp, data, { mode: 0o600 });
      await fsp.rename(tmp, dest);
    }
    return sha;
  }

  /** Remove bytes nothing points at any more. Synchronous, so no commit can slip in between. */
  private gc(shas: Iterable<string>) {
    const used = this.db.prepare("SELECT 1 FROM drive_versions WHERE sha256 = ? LIMIT 1");
    for (const sha of new Set(shas)) if (!used.get(sha)) fs.rmSync(this.blob(sha), { force: true });
  }

  async bytes(sha: string): Promise<Buffer> {
    try {
      return await fsp.readFile(this.blob(sha));
    } catch {
      throw new DriveError("That file's contents are missing on the hub. Restore an earlier version.", 404);
    }
  }

  // --- changes --------------------------------------------------------------------------------

  private changed(workspaceId: string) {
    this.hub.broadcast(workspaceId, { type: "drive_changed" });
  }

  private requireRoot(who: Who, root: string) {
    if (!who.exists(root)) throw new DriveError("There's no folder there.", 404);
  }

  private insert(who: Who, p: string, kind: "file" | "folder", file?: { sha: string; size: number; mime: string }): string {
    const itemId = id(PREFIX);
    const name = p.slice(p.lastIndexOf("/") + 1);
    const key = driveKey(p);
    const at = now();
    this.db
      .prepare("INSERT INTO drive_items (id, workspace_id, path, path_key, parent_key, name, name_key, kind, mime, size, sha256, version, updated_by_kind, updated_by_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(itemId, who.workspaceId, p, key, parentKey(key), name, driveKey(name), kind, file?.mime ?? null, file?.size ?? null, file?.sha ?? null, file ? 1 : null, who.actor.kind, who.actor.id, at, at);
    return itemId;
  }

  /** Make the folders leading to a place; returns the last one's path as it's really spelled. */
  private folders(who: Who, root: string, names: string[]): string {
    let at = root;
    for (const name of names) {
      const row = this.row(who.workspaceId, `${at}/${name}`);
      if (row && row.kind !== "folder") throw new DriveError(`${row.name} is a file, not a folder.`, 409);
      at = row?.path ?? `${at}/${name}`;
      if (!row) this.insert(who, at, "folder");
    }
    return at;
  }

  mkdir(who: Who, ref: string): DriveEntry {
    const t = this.target(who, ref);
    this.need(who, t.root, "edit");
    this.requireRoot(who, t.root);
    if (!t.rest.length) throw new DriveError("Give the new folder a name.");
    const made = this.db.transaction(() => {
      const parent = this.folders(who, t.root, t.rest.slice(0, -1));
      const p = `${parent}/${t.rest.at(-1)}`;
      if (this.row(who.workspaceId, p)) throw new DriveError("Something with that name is already there.", 409);
      this.insert(who, p, "folder");
      return this.row(who.workspaceId, p)!;
    })();
    this.changed(who.workspaceId);
    return this.entry(who, made);
  }

  /** Save bytes at a path, making a new file or a new version of the one there. */
  async write(who: Who, ref: string, data: Buffer, opts: WriteOptions = {}): Promise<DriveEntry> {
    const t = this.target(who, ref);
    this.need(who, t.root, "edit");
    if (!t.rest.length) throw new DriveError("Give the file a name.");
    const sha = await this.putBlob(data);
    try {
      return this.commit(who, t, sha, data, opts);
    } catch (e) {
      this.gc([sha]);
      throw e;
    }
  }

  /** The check and the change in one synchronous transaction, so two writers can't both win. */
  private commit(who: Who, t: Target, sha: string, data: Buffer | null, opts: WriteOptions, size = data!.length): DriveEntry {
    let dropped: string[] = [];
    let changed = true;
    const row = this.db.transaction(() => {
      this.requireRoot(who, t.root);
      const parent = this.folders(who, t.root, t.rest.slice(0, -1));
      const cur = this.row(who.workspaceId, `${parent}/${t.rest.at(-1)}`);
      if (cur?.kind === "folder") throw new DriveError("A folder has that name.", 409);
      if (opts.ifVersion !== undefined && opts.ifVersion !== (cur?.version ?? 0))
        throw new DriveError(cur ? "This file changed since you opened it. Load it again, then save." : "That file isn't there any more.", 409, { version: cur?.version ?? 0 });
      if (cur && opts.ifVersion === undefined && !opts.replace) throw new DriveError(`${cur.name} is already there. Use another name, or replace it.`, 409, { version: cur.version });
      // a delete of unused bytes may have run since they were written
      if (data && !fs.existsSync(this.blob(sha))) {
        fs.mkdirSync(path.dirname(this.blob(sha)), { recursive: true });
        fs.writeFileSync(this.blob(sha), data, { mode: 0o600 });
      }
      const p = cur?.path ?? `${parent}/${t.rest.at(-1)}`;
      const mime = opts.mime ?? mimeFor(p);
      if (cur && cur.sha256 === sha) {
        changed = false;
        return cur;
      }
      const version = (cur?.version ?? 0) + 1;
      const at = now();
      let itemId: string;
      if (!cur) itemId = this.insert(who, p, "file", { sha, size, mime });
      else {
        itemId = cur.id;
        if (opts.source === "pdf_edit") this.db.prepare("UPDATE drive_versions SET kept = 1 WHERE item_id = ? AND version = ? AND source != 'pdf_edit'").run(itemId, cur.version);
        this.db
          .prepare("UPDATE drive_items SET sha256 = ?, size = ?, mime = ?, version = ?, updated_by_kind = ?, updated_by_id = ?, updated_at = ? WHERE id = ?")
          .run(sha, size, mime, version, who.actor.kind, who.actor.id, at, itemId);
      }
      this.db
        .prepare("INSERT INTO drive_versions (item_id, version, sha256, size, mime, by_kind, by_id, at, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(itemId, version, sha, size, mime, who.actor.kind, who.actor.id, at, opts.source ?? "");
      const old = `FROM drive_versions WHERE item_id = ? AND kept = 0 AND version NOT IN (SELECT version FROM drive_versions WHERE item_id = ? ORDER BY version DESC LIMIT ${DRIVE_VERSIONS})`;
      dropped = (this.db.prepare(`SELECT sha256 ${old}`).all(itemId, itemId) as { sha256: string }[]).map((r) => r.sha256);
      if (dropped.length) this.db.prepare(`DELETE ${old}`).run(itemId, itemId);
      return this.row(who.workspaceId, p)!;
    })();
    this.gc(dropped);
    if (changed) this.changed(who.workspaceId);
    return this.entry(who, row);
  }

  /** Rename or move. `to` is the new path, or a folder to move it into. */
  move(who: Who, ref: string, to: string, ifVersion?: number): DriveEntry {
    const { row } = this.item(who, ref, "edit");
    const dest = this.target(who, to);
    this.need(who, dest.root, "edit");
    this.requireRoot(who, dest.root);
    if (ifVersion !== undefined && ifVersion !== row.version) throw new DriveError("This file changed since you opened it. Load it again, then move it.", 409, { version: row.version });
    const moved = this.db.transaction(() => {
      const there = dest.rest.length ? this.row(who.workspaceId, dest.path) : undefined;
      // onto a folder (not itself being renamed) means into it
      const into = !dest.rest.length || (there?.kind === "folder" && there.id !== row.id);
      const names = into ? [...dest.rest, row.name] : dest.rest;
      const from = driveKey(row.path);
      if (driveKey([dest.root, ...names].join("/")).startsWith(`${from}/`)) throw new DriveError("A folder can't go inside itself.");
      const parent = this.folders(who, dest.root, names.slice(0, -1));
      const p = `${parent}/${names.at(-1)}`;
      if (p === row.path) return row;
      const other = this.row(who.workspaceId, p);
      if (other && other.id !== row.id) throw new DriveError(`${other.name} is already there. Choose another name.`, 409);
      const inside = this.db.prepare("SELECT * FROM drive_items WHERE workspace_id = ? AND trashed_at IS NULL AND path_key >= ? AND path_key < ?").all(who.workspaceId, ...under(from)) as Row[];
      this.place(row.id, p);
      for (const child of inside) this.place(child.id, p + child.path.slice(row.path.length));
      this.db.prepare("UPDATE drive_items SET updated_by_kind = ?, updated_by_id = ?, updated_at = ? WHERE id = ?").run(who.actor.kind, who.actor.id, now(), row.id);
      return this.row(who.workspaceId, p)!;
    })();
    this.changed(who.workspaceId);
    return this.entry(who, moved);
  }

  private place(itemId: string, p: string) {
    const key = driveKey(p);
    const name = p.slice(p.lastIndexOf("/") + 1);
    this.db.prepare("UPDATE drive_items SET path = ?, path_key = ?, parent_key = ?, name = ?, name_key = ? WHERE id = ?").run(p, key, parentKey(key), name, driveKey(name), itemId);
  }

  // --- trash ----------------------------------------------------------------------------------

  trash(who: Who, ref: string): { id: string; path: string } {
    const { row } = this.item(who, ref, "edit");
    this.db
      .prepare("UPDATE drive_items SET trashed_at = ?, trash_id = ?, trashed_by_kind = ?, trashed_by_id = ? WHERE workspace_id = ? AND trashed_at IS NULL AND (id = ? OR (path_key >= ? AND path_key < ?))")
      .run(now(), row.id, who.actor.kind, who.actor.id, who.workspaceId, row.id, ...under(driveKey(row.path)));
    this.changed(who.workspaceId);
    return { id: row.id, path: row.path };
  }

  /** What was thrown away from folders the caller may change. */
  trashList(who: Who): DriveTrashEntry[] {
    const rows = this.db.prepare("SELECT * FROM drive_items WHERE workspace_id = ? AND trashed_at IS NOT NULL AND id = trash_id ORDER BY trashed_at DESC").all(who.workspaceId) as Row[];
    return rows
      .filter((r) => atLeast(who.level(rootOf(r.path)), "edit"))
      .map((r) => ({ id: r.id, path: r.path, name: r.name, kind: r.kind, size: r.size, trashedAt: r.trashed_at!, trashedBy: { kind: r.trashed_by_kind!, id: r.trashed_by_id! } }));
  }

  restore(who: Who, trashId: string, to?: string): DriveEntry {
    const row = this.db.prepare("SELECT * FROM drive_items WHERE id = ? AND workspace_id = ? AND trash_id = id AND trashed_at IS NOT NULL").get(trashId, who.workspaceId) as Row | undefined;
    // someone else's trash is as good as missing
    if (!row || !atLeast(who.level(rootOf(row.path)), "edit")) throw new DriveError("That isn't in the trash.", 404);
    const dest = this.target(who, to ?? row.path);
    this.need(who, dest.root, "edit");
    this.requireRoot(who, dest.root);
    if (!dest.rest.length) throw new DriveError("Give it a name.");
    const back = this.db.transaction(() => {
      const parent = this.folders(who, dest.root, dest.rest.slice(0, -1));
      const p = `${parent}/${dest.rest.at(-1)}`;
      if (this.row(who.workspaceId, p)) throw new DriveError("Something there has that name now. Restore it under another name.", 409);
      const items = this.db.prepare("SELECT * FROM drive_items WHERE workspace_id = ? AND trash_id = ?").all(who.workspaceId, row.id) as Row[];
      for (const item of items) {
        this.place(item.id, p + item.path.slice(row.path.length));
        this.db.prepare("UPDATE drive_items SET trashed_at = NULL, trash_id = NULL, trashed_by_kind = NULL, trashed_by_id = NULL WHERE id = ?").run(item.id);
      }
      return this.row(who.workspaceId, p)!;
    })();
    this.changed(who.workspaceId);
    return this.entry(who, back);
  }

  /** Delete everything in the trash for good. Routes allow only a workspace owner. */
  emptyTrash(who: Who): number {
    const shas = (this.db.prepare("SELECT v.sha256 FROM drive_versions v JOIN drive_items i ON i.id = v.item_id WHERE i.workspace_id = ? AND i.trashed_at IS NOT NULL").all(who.workspaceId) as { sha256: string }[]).map((r) => r.sha256);
    const gone = this.db.prepare("DELETE FROM drive_items WHERE workspace_id = ? AND trashed_at IS NOT NULL").run(who.workspaceId).changes;
    this.gc(shas);
    if (gone) this.changed(who.workspaceId);
    return gone;
  }

  // --- reading and versions -------------------------------------------------------------------

  /** A file's bytes. For an agent, known secrets in a text file are hidden however it asks for it. */
  async read(who: Who, ref: string, version?: number): Promise<{ entry: DriveEntry; data: Buffer; mime: string }> {
    const row = this.fileRow(who, ref, "read");
    const v = version === undefined || version === row.version ? { sha256: row.sha256!, mime: row.mime! } : this.versionRow(row.id, version);
    return { entry: this.entry(who, row), data: this.viewBytes(who, await this.bytes(v.sha256), v.mime), mime: v.mime };
  }

  private viewBytes(who: Who, data: Buffer, mime: string): Buffer {
    // pictures, PDFs and archives aren't text, and rewriting inside them would break them
    if (who.actor.kind !== "agent" || /^(image\/(?!svg)|audio\/|video\/)|pdf|zip|officedocument/.test(mime)) return data;
    const red = this.hub.vaultItems.redactor(who.workspaceId);
    if (!red.size || data.includes(0)) return data;
    const text = data.toString("utf8");
    return red.has(text) && Buffer.from(text, "utf8").equals(data) ? Buffer.from(red.redact(text), "utf8") : data;
  }

  private versionRow(itemId: string, version: number): VersionRow {
    const v = this.db.prepare("SELECT * FROM drive_versions WHERE item_id = ? AND version = ?").get(itemId, version) as VersionRow | undefined;
    if (!v) throw new DriveError("That version isn't kept.", 404);
    return v;
  }

  versions(who: Who, ref: string): DriveVersion[] {
    const row = this.fileRow(who, ref, "read");
    const rows = this.db.prepare("SELECT * FROM drive_versions WHERE item_id = ? ORDER BY version DESC").all(row.id) as VersionRow[];
    return rows.map((v) => ({ version: v.version, size: v.size, mime: v.mime, at: v.at, by: { kind: v.by_kind, id: v.by_id }, kept: !!v.kept }));
  }

  /** An earlier version comes back as a new one, so what was there is still in the list. */
  restoreVersion(who: Who, ref: string, version: number, ifVersion?: number): DriveEntry {
    const row = this.fileRow(who, ref, "edit");
    const v = this.versionRow(row.id, version);
    return this.commit(who, this.target(who, row.path), v.sha256, null, { ifVersion, replace: true, mime: v.mime, source: "restore" }, v.size);
  }

  // --- text -----------------------------------------------------------------------------------

  private decode(data: Buffer): string {
    if (data.length > MAX_DOC_CHARS * 4) throw new DriveError("That file is too big to open as text.", 413);
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(data);
    } catch {
      throw new DriveError("That isn't a text file.", 415);
    }
    if (text.includes("\u0000")) throw new DriveError("That isn't a text file.", 415);
    if (text.length > MAX_DOC_CHARS) throw new DriveError("That file is too big to open as text.", 413);
    return text;
  }

  /** Text as this caller may see it: agents never see the secrets the hub knows. */
  private view(who: Who, text: string): string {
    return who.actor.kind === "agent" ? this.hub.redact(who.workspaceId, text) : text;
  }

  async readText(who: Who, ref: string): Promise<{ entry: DriveEntry; text: string }> {
    const { entry, data } = await this.read(who, ref);
    return { entry, text: this.view(who, this.decode(data)) };
  }

  /**
   * What an agent wrote, ready to store. It saw secrets as [hidden]: those are put back where it
   * left them, and a change that lost or added one is refused. Known secrets it typed itself are
   * hidden, like in memory notes.
   */
  private fromAgent(who: Who, before: string, after: string): string {
    if (after.length > MAX_DOC_CHARS) throw new DriveError("That's too long for one file.", 413);
    if (who.actor.kind !== "agent") return after;
    const red = this.hub.vaultItems.redactor(who.workspaceId);
    const secrets = red.matches(before);
    const clean = red.redact(after);
    if (!secrets.length) return clean;
    const pieces = clean.split(HIDDEN);
    if (before.includes(HIDDEN) || pieces.length - 1 !== secrets.length)
      throw new DriveError("This file has hidden values. Change only the parts around them, and keep each [hidden] where it is.", 409);
    return pieces.reduce((all, piece, i) => all + secrets[i - 1] + piece);
  }

  /** One change at a time per file, for edits that read before they write. */
  private lock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const run = (this.locks.get(key) ?? Promise.resolve()).then(fn);
    const settled = run.catch(() => {}).then(() => {
      if (this.locks.get(key) === settled) this.locks.delete(key);
    });
    this.locks.set(key, settled);
    return run;
  }

  /** Save a whole text file. Replacing one needs the version it was read at. */
  async saveText(who: Who, ref: string, text: string, opts: WriteOptions = {}): Promise<DriveEntry> {
    const t = this.target(who, ref);
    this.need(who, t.root, "edit");
    return this.lock(`${who.workspaceId}:${driveKey(t.path)}`, async () => {
      const cur = t.rest.length ? this.row(who.workspaceId, t.path) : undefined;
      // only an agent needs what was there, to put its hidden values back
      const before = cur?.kind === "file" && who.actor.kind === "agent" ? await this.bytes(cur.sha256!).then((d) => this.decode(d)).catch(() => "") : "";
      return this.write(who, t.path, Buffer.from(this.fromAgent(who, before, text), "utf8"), opts);
    });
  }

  /** Read, change and save a text file. Without ifVersion it starts over if someone else got in first. */
  async editText(who: Who, ref: string, change: (text: string) => string, ifVersion?: number): Promise<DriveEntry> {
    const first = this.fileRow(who, ref, "edit");
    return this.lock(`${who.workspaceId}:${driveKey(first.path)}`, async () => {
      for (let tries = 0; ; tries++) {
        const row = this.fileRow(who, first.path, "edit");
        if (ifVersion !== undefined && ifVersion !== row.version) throw new DriveError("This file changed since you opened it. Load it again, then save.", 409, { version: row.version });
        const before = this.decode(await this.bytes(row.sha256!));
        const next = this.fromAgent(who, before, change(this.view(who, before)));
        try {
          return await this.write(who, row.path, Buffer.from(next, "utf8"), { ifVersion: row.version!, mime: row.mime! });
        } catch (e) {
          if (ifVersion !== undefined || !(e instanceof DriveError) || e.status !== 409 || tries >= 3) throw e;
        }
      }
    });
  }

  /** Add to the end of a text file, on a line of its own; makes the file if it isn't there. */
  async append(who: Who, ref: string, text: string): Promise<DriveEntry> {
    if (!this.find(who, ref)) {
      try {
        return await this.saveText(who, ref, text, { ifVersion: 0 });
      } catch (e) {
        // someone made it just now: add to theirs
        if (!(e instanceof DriveError) || e.status !== 409 || !this.find(who, ref)) throw e;
      }
    }
    return this.editText(who, ref, (cur) => cur + (cur && !cur.endsWith("\n") ? "\n" : "") + text);
  }

  async replaceText(who: Who, ref: string, find: string, replace: string, opts: { all?: boolean; ifVersion?: number } = {}): Promise<{ entry: DriveEntry; replaced: number }> {
    let replaced = 0;
    const entry = await this.editText(
      who,
      ref,
      (text) => {
        const parts = text.split(find);
        replaced = parts.length - 1;
        if (!replaced) throw new DriveError("That text isn't in the file. Read it again and copy it exactly.", 409);
        if (replaced > 1 && !opts.all) throw new DriveError(`That text is in the file ${replaced} times. Give more of it, or replace all.`, 409);
        return parts.join(replace);
      },
      opts.ifVersion,
    );
    return { entry, replaced };
  }

  /** One change at a time per file, for PDF edits and anything else that reads before it writes. */
  exclusive<T>(who: Who, ref: string, fn: () => Promise<T>): Promise<T> {
    return this.lock(`${who.workspaceId}:${driveKey(this.target(who, ref).path)}`, fn);
  }

  /** Whether anyone's asking could find a PDF here: the PDF tools are only offered when there is one. */
  hasPdf(who: Who): boolean {
    const rows = this.db.prepare("SELECT path FROM drive_items WHERE workspace_id = ? AND trashed_at IS NULL AND mime = 'application/pdf'").all(who.workspaceId) as { path: string }[];
    return rows.some((r) => atLeast(who.level(rootOf(r.path)), "read"));
  }
}
