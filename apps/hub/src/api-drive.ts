/**
 * /api/drive: a workspace's files, docs and PDFs, for people and agents alike. Access is checked in
 * drive.ts for every call; guests can open shared/ and change nothing.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { DrivePathError, MAX_DOC_CHARS, MAX_DRIVE_BYTES, driveName, type DrivePlace } from "@bubble-ai/core";
import { INLINE_FILE, fileName, type Caller } from "./api.ts";
import { markdownToPdf } from "./doc-pdf.ts";
import { Drive, DriveError, mimeFor, type Who } from "./drive.ts";
import type { Hub } from "./hub.ts";
import type { FileRecord } from "./store.ts";
import { MAX_PDF_PAGES, PdfError, editPdf, mergePdfs, pdfText, readPdf, type PdfOp } from "./pdf.ts";

interface Helpers {
  need(req: FastifyRequest, reply: FastifyReply, opts?: { user?: boolean; owner?: boolean; member?: boolean }): Caller | null;
  parse<S extends z.ZodTypeAny>(schema: S, data: unknown, reply: FastifyReply): z.output<S> | null;
  requesterOf(c: Caller): string | null;
  channelVisible(c: Caller, channelId: string): unknown;
  filesFor(c: Caller): (f: FileRecord | undefined) => f is FileRecord;
  dataDir: string;
  filesDir: string;
}

const REF = z.string().min(1).max(4096);
const VERSION = z.number().int().min(0);
const TEXT = z.string().max(MAX_DOC_CHARS);

const num = z.number().finite().min(-20_000).max(20_000);
const size = z.number().finite().min(1).max(20_000);
const page = z.number().int().min(1).max(MAX_PDF_PAGES);
const spot = { page, x: num, y: num };
const box = { ...spot, width: size, height: size };
/** A PDF of up to 20 MB sent along with an edit, as base64. */
const MAX_SENT_PDF = 28_000_000;
const tint = z.string().regex(/^#?[0-9a-fA-F]{6}$/, "a colour like #ff8800").optional();
const PDF_OP = z.discriminatedUnion("type", [
  z.object({ type: z.literal("fill"), fields: z.record(z.union([z.string().max(20_000), z.boolean(), z.array(z.string().max(2000)).max(100)])) }),
  z.object({ type: z.literal("text"), ...spot, text: z.string().min(1).max(20_000), size: z.number().min(4).max(200).optional(), width: size.optional(), color: tint }),
  z.object({ type: z.literal("check"), ...spot, size: z.number().min(4).max(200).optional(), color: tint }),
  z.object({ type: z.literal("highlight"), ...box, color: tint }),
  z.object({ type: z.literal("whiteout"), ...box }),
  // the picture comes as base64 (`data`, what a signature pad gives) or from a file (`image`: a drive path or an attachment's id)
  z.object({ type: z.literal("image"), ...spot, width: size, height: size.optional(), data: z.string().max(4_000_000).optional(), image: REF.optional() }),
  z.object({ type: z.literal("add_page"), at: page.optional(), width: size.optional(), height: size.optional() }),
  // the pages of another PDF, given like a picture: base64 or a file (a drive path or an attachment's id)
  z.object({ type: z.literal("add_pdf"), at: page.optional(), data: z.string().max(MAX_SENT_PDF).optional(), from: REF.optional() }),
  z.object({ type: z.literal("delete_pages"), pages: z.array(page).min(1).max(MAX_PDF_PAGES) }),
  z.object({ type: z.literal("reorder"), order: z.array(page).min(1).max(MAX_PDF_PAGES) }),
  z.object({ type: z.literal("rotate"), pages: z.array(page).min(1).max(MAX_PDF_PAGES).optional(), degrees: z.number().int().min(-270).max(270) }),
  z.object({ type: z.literal("flatten") }),
]);

/** A download's name, for old clients and (RFC 5987) for everyone else. */
function disposition(name: string, inline: boolean) {
  const plain = name.replace(/[^\x20-\x7e]|["\\]/g, "_");
  const full = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${inline ? "inline" : "attachment"}; filename="${plain}"; filename*=UTF-8''${full}`;
}

export function registerDriveApi(app: FastifyInstance, hub: Hub, h: Helpers) {
  const { need, parse } = h;
  const { store } = hub;
  const drive = new Drive(hub, h.dataDir);

  const fail = (reply: FastifyReply, err: unknown) => {
    if (err instanceof DriveError) return reply.code(err.status).send({ error: err.message, ...err.extra });
    if (err instanceof PdfError) return reply.code(err.status).send({ error: err.message });
    if (err instanceof DrivePathError) return reply.code(400).send({ error: err.message });
    throw err;
  };

  /** One route: who's asking, the input checked, and drive errors turned into answers. */
  const route = <S extends z.ZodTypeAny>(method: "get" | "post" | "put" | "delete", url: string, schema: S, fn: (who: Who, input: z.output<S>, c: Caller, req: FastifyRequest, reply: FastifyReply) => unknown, options: { bodyLimit?: number } = {}) =>
    app[method](url, options, async (req, reply) => {
      const c = need(req, reply);
      if (!c) return;
      const input = parse(schema, (method === "get" || method === "delete" ? req.query : req.body) ?? {}, reply);
      if (!input) return;
      try {
        return await fn(drive.who(c, h.requesterOf(c)), input, c, req, reply);
      } catch (e) {
        return fail(reply, e);
      }
    });

  const send = (reply: FastifyReply, name: string, mime: string, data: Buffer) => {
    // only plain media and PDFs show in the browser; nothing kept here may run as part of the page
    const inline = INLINE_FILE.test(mime);
    reply
      .header("content-type", inline ? mime : "application/octet-stream")
      .header("content-disposition", disposition(name, inline))
      .header("x-content-type-options", "nosniff")
      .header("cache-control", "private, no-store");
    if (mime !== "application/pdf") reply.header("content-security-policy", "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox; frame-ancestors 'self'");
    return reply.send(data);
  };

  /** An attachment the caller may open, as bytes. */
  const attachment = async (who: Who, c: Caller, fileId: string) => {
    const f = store.file(fileId);
    if (!h.filesFor(c)(f) || f.workspaceId !== who.workspaceId) throw new DriveError("There's no file with that id.", 404);
    return { name: f.name, mime: f.mime, data: await fsp.readFile(path.join(h.filesDir, f.sha256.slice(0, 2), f.sha256)) };
  };

  // --- browsing ---------------------------------------------------------------------------------

  route("get", "/api/drive", z.object({ path: z.string().max(4096).default("") }), (who, q) => drive.list(who, q.path));
  route("get", "/api/drive/info", z.object({ path: REF }), (who, q) => drive.info(who, q.path));
  /** Who can open this folder. Not for guests (or agents): it names everyone who can. */
  app.get("/api/drive/access", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const q = parse(z.object({ path: REF }), req.query, reply);
    if (!q) return;
    try {
      return drive.access(drive.who(c, c.actor.id), q.path);
    } catch (e) {
      return fail(reply, e);
    }
  });
  route("get", "/api/drive/search", z.object({ q: z.string().trim().min(1).max(200), path: REF.optional() }), (who, q) => ({ entries: drive.search(who, q.q, q.path) }));

  /** Everywhere this person can look for a file. Each entry says which existing endpoint lists it. */
  app.get("/api/drive/places", async (req, reply) => {
    const c = need(req, reply, { user: true });
    if (!c) return;
    const role = c.viewer.role;
    const places: DrivePlace[] = [{ kind: "drive", id: "drive", name: "Files", list: "/api/drive", access: role === "guest" ? "read" : "edit" }];
    // browsing connected storage is the owner's (api-storage.ts)
    if (role === "owner" && hub.storage.on(c.workspaceId))
      for (const s of hub.storage.list(c.workspaceId)) places.push({ kind: "storage", id: s.id, name: s.name, list: `/api/storage/${s.id}/browse`, access: "read" });
    if (role !== "guest")
      for (const comp of store.computers(c.workspaceId))
        if (comp.kind !== "device" && hub.computers.canUse(comp, c.actor.id)) places.push({ kind: "computer", id: comp.id, name: comp.name, list: `/api/computers/${comp.id}/files`, access: "edit", online: hub.computers.online(comp) });
    return { places };
  });

  /** Whether an agent has any PDF in reach, so it's only shown the PDF tools when it does. */
  route("get", "/api/drive/agent", z.object({}), (who, _q, c) => {
    const attached = c.actor.kind === "agent" && !!store.db.prepare("SELECT 1 FROM files f JOIN channel_members m ON (m.channel_id = f.channel_id OR m.channel_id IN (SELECT channel_id FROM file_chats WHERE file_id = f.id)) AND m.member_kind = 'agent' AND m.member_id = ? WHERE f.workspace_id = ? AND f.mime = 'application/pdf' LIMIT 1").get(c.actor.id, who.workspaceId);
    return { pdf: attached || drive.hasPdf(who) };
  });

  // --- files ------------------------------------------------------------------------------------

  route("post", "/api/drive/folder", z.object({ path: REF }), (who, b) => drive.mkdir(who, b.path));

  /** The body is the file (application/octet-stream); `?path=` the folder, X-Filename its name. */
  app.post("/api/drive/upload", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    const q = parse(z.object({ path: REF, replace: z.enum(["1", "true"]).optional(), ifVersion: z.coerce.number().int().min(0).optional() }), req.query, reply);
    if (!q) return;
    const buf = req.body;
    if (!Buffer.isBuffer(buf)) return reply.code(400).send({ error: "send the file as application/octet-stream" });
    if (buf.length > MAX_DRIVE_BYTES) return reply.code(413).send({ error: `Files bigger than ${MAX_DRIVE_BYTES / 1024 / 1024} MB can't be kept here.` });
    try {
      const who = drive.who(c, h.requesterOf(c));
      const name = driveName(fileName(req.headers["x-filename"]));
      return await drive.write(who, `${q.path.replace(/\/+$/, "")}/${name}`, buf, { replace: !!q.replace, ifVersion: q.ifVersion });
    } catch (e) {
      return fail(reply, e);
    }
  });

  /** Keep a chat attachment in the drive. */
  route("post", "/api/drive/import", z.object({ path: REF, fileId: REF, replace: z.boolean().optional(), ifVersion: VERSION.optional() }), async (who, b, c) => {
    const f = await attachment(who, c, b.fileId);
    return drive.write(who, b.path, f.data, { replace: b.replace, ifVersion: b.ifVersion });
  });

  route("get", "/api/drive/file", z.object({ path: REF, version: z.coerce.number().int().min(1).optional() }), async (who, q, _c, _req, reply) => {
    const f = await drive.read(who, q.path, q.version);
    return send(reply, f.entry.name, f.mime, f.data);
  });

  route("post", "/api/drive/move", z.object({ path: REF, to: REF, ifVersion: VERSION.optional() }), (who, b) => drive.move(who, b.path, b.to, b.ifVersion));
  route("post", "/api/drive/trash", z.object({ path: REF }), (who, b) => drive.trash(who, b.path));
  route("get", "/api/drive/trash", z.object({}), (who) => ({ entries: drive.trashList(who) }));
  route("post", "/api/drive/restore", z.object({ id: REF, to: REF.optional() }), (who, b) => drive.restore(who, b.id, b.to));

  app.delete("/api/drive/trash", async (req, reply) => {
    const c = need(req, reply, { owner: true, user: true });
    if (!c) return;
    return { deleted: drive.emptyTrash(drive.who(c, c.actor.id)) };
  });

  route("get", "/api/drive/versions", z.object({ path: REF }), (who, q) => ({ versions: drive.versions(who, q.path) }));
  route("post", "/api/drive/versions/restore", z.object({ path: REF, version: z.number().int().min(1), ifVersion: VERSION.optional() }), (who, b) => drive.restoreVersion(who, b.path, b.version, b.ifVersion));

  // --- docs and text ----------------------------------------------------------------------------

  route("get", "/api/drive/doc", z.object({ path: REF }), (who, q) => drive.readText(who, q.path));
  route("put", "/api/drive/doc", z.object({ path: REF, text: TEXT, ifVersion: VERSION.optional(), replace: z.boolean().optional() }), (who, b) => drive.saveText(who, b.path, b.text, { ifVersion: b.ifVersion, replace: b.replace }));
  route("post", "/api/drive/doc/append", z.object({ path: REF, text: TEXT.min(1) }), (who, b) => drive.append(who, b.path, b.text));
  route("post", "/api/drive/doc/edit", z.object({ path: REF, find: TEXT.min(1), replace: TEXT, all: z.boolean().optional(), ifVersion: VERSION.optional() }), (who, b) => drive.replaceText(who, b.path, b.find, b.replace, { all: b.all, ifVersion: b.ifVersion }));

  const exportDoc = async (who: Who, ref: string) => {
    const { entry, text } = await drive.readText(who, ref);
    const title = entry.name.replace(/\.(md|markdown|txt)$/i, "");
    return { entry, name: `${title}.pdf`, data: await markdownToPdf(text, title) };
  };

  route("get", "/api/drive/doc/pdf", z.object({ path: REF }), async (who, q, _c, _req, reply) => {
    const out = await exportDoc(who, q.path);
    return send(reply, out.name, "application/pdf", out.data);
  });

  /** Export into the drive: next to the doc, or at `to`. Exporting again makes a new version. */
  route("post", "/api/drive/doc/pdf", z.object({ path: REF, to: REF.optional() }), async (who, b) => {
    // it replaces what's there, so it may only ever be a PDF
    if (b.to && !/\.pdf$/i.test(b.to)) throw new DriveError("Give the export a name ending in .pdf.");
    const out = await exportDoc(who, b.path);
    const to = b.to ?? `${out.entry.path.slice(0, out.entry.path.lastIndexOf("/"))}/${out.name}`;
    return drive.write(who, to, out.data, { replace: true, mime: "application/pdf" });
  });

  // --- PDFs -------------------------------------------------------------------------------------

  const pdfFile = async (who: Who, ref: string) => {
    const f = await drive.read(who, ref);
    if (f.entry.mime !== "application/pdf") throw new DriveError("That isn't a PDF.");
    return f;
  };

  /** `text=1`: the words on each page too */
  route("get", "/api/drive/pdf", z.object({ path: REF, text: z.literal("1").optional() }), async (who, q) => {
    const f = await pdfFile(who, q.path);
    const info = { ...(await readPdf(f.data)), ...(q.text ? { text: await pdfText(f.data) } : {}) };
    // field values are text like any other: agents don't see known secrets in them
    return { entry: f.entry, ...(who.actor.kind === "agent" ? hub.vaultItems.redactor(who.workspaceId).deep(info) : info) };
  });

  route("post", "/api/drive/pdf/edit", z.object({ path: REF, ops: z.array(PDF_OP).min(1).max(500), ifVersion: VERSION.optional(), to: REF.optional() }), (who, b, c) =>
    drive.exclusive(who, b.path, async () => {
      const f = await pdfFile(who, b.path);
      if (b.ifVersion !== undefined && b.ifVersion !== f.entry.version) throw new DriveError("This file changed since you opened it. Load it again, then save.", 409, { version: f.entry.version });
      const hide = (s: string) => (who.actor.kind === "agent" ? hub.redact(who.workspaceId, s) : s);
      /** bytes sent along, or a file the caller may open */
      const given = async (data: string | undefined, file: string | undefined, what: string) => {
        if (!data === !file) throw new DriveError(`Give the ${what}, one of them.`);
        return data ? Buffer.from(data, "base64") : file!.startsWith("file_") ? (await attachment(who, c, file!)).data : (await drive.read(who, file!)).data;
      };
      const ops: PdfOp[] = [];
      for (const op of b.ops) {
        if (op.type === "image") {
          ops.push({ type: "image", page: op.page, x: op.x, y: op.y, width: op.width, height: op.height, data: await given(op.data, op.image, "picture as data or image") });
        } else if (op.type === "add_pdf") {
          ops.push({ type: "add_pdf", at: op.at, data: await given(op.data, op.from, "PDF as data or from") });
        } else if (op.type === "text") ops.push({ ...op, text: hide(op.text) });
        else if (op.type === "fill") ops.push({ type: "fill", fields: Object.fromEntries(Object.entries(op.fields).map(([k, v]) => [k, typeof v === "string" ? hide(v) : v])) });
        else ops.push(op);
      }
      const out = await editPdf(f.data, ops);
      // to another file, the original isn't touched at all
      if (b.to) return drive.write(who, b.to, out, { mime: "application/pdf" });
      return drive.write(who, f.entry.path, out, { ifVersion: f.entry.version!, mime: "application/pdf", source: "pdf_edit" });
    }),
    { bodyLimit: MAX_SENT_PDF + 2 * 1024 * 1024 },
  );

  route("post", "/api/drive/pdf/merge", z.object({ paths: z.array(REF).min(2).max(50), to: REF }), async (who, b) => {
    const files: Buffer[] = [];
    let total = 0;
    for (const ref of b.paths) {
      const f = await pdfFile(who, ref);
      total += f.data.length;
      // stop before holding more in memory than a merge would accept
      if (total > MAX_DRIVE_BYTES) throw new DriveError("Together these are too big to merge.", 413);
      files.push(f.data);
    }
    return drive.write(who, b.to, await mergePdfs(files), { mime: "application/pdf" });
  });

  // --- into a chat ------------------------------------------------------------------------------

  /**
   * A drive file as a chat attachment, ready to post in that chat. An agent must already be in it.
   * With no chat named, it goes with the reply the agent is writing now, as an upload does.
   */
  route("post", "/api/drive/share", z.object({ path: REF, channelId: REF.optional(), asPdf: z.boolean().optional() }), async (who, b, c, req) => {
    const run = !b.channelId && c.actor.kind === "agent" && !c.visit ? (hub.runFor(c.actor.id, req.headers["x-wisp-run"]) ?? hub.currentRun(c.actor.id)) : undefined;
    const channelId = b.channelId ?? run?.channelId;
    if (!channelId) throw new DriveError("Say which chat to send it in.", 400);
    const ch = h.channelVisible(c, channelId) ? store.channel(channelId) : undefined;
    if (!ch) throw new DriveError("channel not found", 404);
    if (who.role === "guest") throw new DriveError("Guests can't share files from the drive.", 403);
    if (c.actor.kind === "agent" && !store.isMember(ch.id, c.actor)) throw new DriveError("You're not in that chat. Share it in one you're in.", 403);
    let out: { name: string; mime: string; data: Buffer };
    let from: string;
    if (b.asPdf) {
      const doc = await exportDoc(who, b.path);
      from = doc.entry.path;
      out = { name: doc.name, mime: "application/pdf", data: doc.data };
    } else {
      const f = await drive.read(who, b.path);
      from = f.entry.path;
      out = { name: f.entry.name, mime: f.entry.mime ?? mimeFor(f.entry.name), data: f.data };
    }
    // a private file only goes where its person can see it
    const owner = /^people\/([^/]+)\//.exec(from)?.[1];
    if (owner && (ch.private || ch.kind === "dm") && !store.isMember(ch.id, { kind: "user", id: owner })) throw new DriveError("That's a private file, and its person isn't in that chat.", 403);
    const sha = crypto.createHash("sha256").update(out.data).digest("hex");
    const dest = path.join(h.filesDir, sha.slice(0, 2), sha);
    if (!fs.existsSync(dest)) {
      await fsp.mkdir(path.dirname(dest), { recursive: true });
      await fsp.writeFile(dest, out.data);
    }
    const file = store.insertFile({ workspaceId: who.workspaceId, sha256: sha, name: out.name, mime: out.mime, size: out.data.length, uploader: who.actor, channelId: ch.id });
    if (run) hub.attachToRun(run.id, file);
    return { id: file.id, name: out.name, size: out.data.length };
  });

  return drive;
}
