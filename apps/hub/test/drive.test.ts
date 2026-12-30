import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import Database from "better-sqlite3";
import { driveName, drivePath } from "@bubble-ai/core";
import { createOrganization } from "../src/api-orgs.ts";
import { buildHub } from "../src/app.ts";
import { driveHub, type DriveHub } from "./drive-helpers.ts";
import { makeRoom } from "./room.ts";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

/** The drive's routes: what each does, and everyone who is turned away. */

let t: DriveHub;
let scout: string; // scout's token, made by the owner
let scoutForMem: string; // scout's token, made by a member

beforeAll(async () => {
  t = await driveHub();
  scout = await t.scout.token();
  scoutForMem = await t.scout.token(t.mem.id);
});
afterAll(() => t.close());

const q = encodeURIComponent;
const get = (token: string, url: string) => t.call(token, "GET", url);
const post = (token: string, url: string, body: unknown) => t.call(token, "POST", url, body);
const list = (token: string, p = "") => get(token, `/api/drive?path=${q(p)}`);
const names = async (token: string, p: string) => (await list(token, p)).data.entries.map((e: any) => e.name);
const save = (token: string, p: string, text: string, extra: object = {}) => t.call(token, "PUT", "/api/drive/doc", { path: p, text, ...extra });
const doc = (token: string, p: string) => get(token, `/api/drive/doc?path=${q(p)}`);

describe("paths", () => {
  it("refuses anything that climbs out or hides what it is, instead of cleaning it up", () => {
    expect(drivePath("/shared//a/b/")).toEqual(["shared", "a", "b"]);
    for (const bad of ["shared/../people", "..", "shared/.", "a\\b", "shared/a\u0000b", "shared/a\nb", "shared/gpj.\u202eexe", "shared/name.", `shared/${"x".repeat(201)}`, "shared/\ud800"]) expect(() => drivePath(bad), bad).toThrow();
    expect(driveName("  Café.md ")).toBe("Café.md");
    // the same name typed two ways is one name
    expect(driveName("Cafe\u0301.md")).toBe("Café.md");
  });
});

describe("files and folders", () => {
  it("makes folders, uploads, lists and downloads with a filename header that survives odd names", async () => {
    expect((await post(t.owner, "/api/drive/folder", { path: "shared/Clients" })).data).toMatchObject({ path: "shared/Clients", kind: "folder" });
    const name = `Q3 "final" (résumé)'s.txt`;
    const up = await t.upload(t.mem.token, "shared/Clients", name, "hello");
    expect(up.data).toMatchObject({ path: `shared/Clients/${name}`, size: 5, version: 1, mime: "text/plain", updatedBy: { kind: "user", id: t.mem.id } });
    expect(await names(t.owner, "shared/Clients")).toEqual([name]);
    // a path with capitals typed differently finds the same folder
    expect(await names(t.owner, "SHARED/clients")).toEqual([name]);
    const down = await get(t.owner, `/api/drive/file?path=${q(up.data.path)}`);
    expect(down.bytes.toString()).toBe("hello");
    const header = down.headers.get("content-disposition")!;
    expect(header).toContain(`filename="Q3 _final_ (r_sum_)'s.txt"`);
    expect(decodeURIComponent(header.match(/filename\*=UTF-8''([^;]+)$/)![1])).toBe(name);
    expect(header.split("UTF-8''")[1]).not.toMatch(/['()"]/);
    expect(down.headers.get("x-content-type-options")).toBe("nosniff");
    // by id as well as by path
    expect((await get(t.owner, `/api/drive/file?path=${up.data.id}`)).bytes.toString()).toBe("hello");
  });

  it("never serves a kept file as a page", async () => {
    await t.upload(t.owner, "shared", "evil.html", "<script>alert(1)</script>");
    const down = await get(t.owner, "/api/drive/file?path=shared/evil.html");
    expect(down.headers.get("content-type")).toBe("application/octet-stream");
    expect(down.headers.get("content-disposition")).toMatch(/^attachment/);
    expect(down.headers.get("content-security-policy")).toContain("sandbox");
  });

  it("refuses odd names and traversal on upload and in every path", async () => {
    for (const name of ["..", ".", "a.", "x\u202egpj"]) expect((await t.upload(t.owner, "shared", name, "x")).status, name).toBe(400);
    // slashes in an uploaded name become underscores, so it can't land elsewhere
    expect((await t.upload(t.owner, "shared", "../../etc/passwd", "x")).data.path).toBe("shared/.._.._etc_passwd");
    for (const p of ["shared/../people", "shared/a/../../..", "etc/passwd", "/", "shared/a\\b"]) {
      expect((await post(t.owner, "/api/drive/folder", { path: p })).status, p).toBe(400);
      expect((await save(t.owner, p, "x")).status, p).toBe(400);
    }
    expect((await t.upload(t.owner, "shared/..", "a.txt", "x")).status).toBe(400);
    expect(fs.existsSync(path.join(t.dir, "etc"))).toBe(false);
  });

  it("treats names that differ only by capitals as the same file", async () => {
    await t.upload(t.owner, "shared", "Report.txt", "one");
    const clash = await t.upload(t.owner, "shared", "report.TXT", "two");
    expect(clash.status).toBe(409);
    expect(clash.data).toMatchObject({ version: 1, error: expect.stringContaining("Report.txt is already there") });
    expect((await post(t.owner, "/api/drive/folder", { path: "shared/REPORT.txt" })).status).toBe(409);
    const replaced = await t.upload(t.owner, "shared", "report.txt", "two", "&replace=1");
    expect(replaced.data).toMatchObject({ name: "Report.txt", version: 2 });
    // a file in the way of a folder
    expect((await t.upload(t.owner, "shared/Report.txt", "x.txt", "x")).status).toBe(409);
  });

  it("renames and moves, taking a folder's contents along", async () => {
    await save(t.owner, "shared/Work/Drafts/plan.md", "plan");
    const renamed = await post(t.owner, "/api/drive/move", { path: "shared/Work/Drafts/plan.md", to: "shared/Work/Drafts/Plan.md" });
    expect(renamed.data.name).toBe("Plan.md");
    const moved = await post(t.owner, "/api/drive/move", { path: "shared/Work", to: "shared/Projects" });
    expect(moved.data.path).toBe("shared/Projects");
    expect((await doc(t.owner, "shared/Projects/Drafts/Plan.md")).data.text).toBe("plan");
    expect((await doc(t.owner, "shared/Work/Drafts/Plan.md")).status).toBe(404);
    // onto a folder means into it
    await post(t.owner, "/api/drive/folder", { path: "shared/Archive" });
    expect((await post(t.owner, "/api/drive/move", { path: "shared/Projects/Drafts/Plan.md", to: "shared/Archive" })).data.path).toBe("shared/Archive/Plan.md");
    expect((await post(t.owner, "/api/drive/move", { path: "shared/Archive/Plan.md", to: "shared" })).data.path).toBe("shared/Plan.md");

    expect((await post(t.owner, "/api/drive/move", { path: "shared/Projects", to: "shared/Projects/Drafts/again" })).status).toBe(400);
    expect((await post(t.owner, "/api/drive/move", { path: "shared", to: "shared/x" })).status).toBe(400);
    await save(t.owner, "shared/other.md", "other");
    expect((await post(t.owner, "/api/drive/move", { path: "shared/Plan.md", to: "shared/OTHER.md" })).status).toBe(409);
    expect((await post(t.owner, "/api/drive/move", { path: "shared/Plan.md", to: "shared/new.md", ifVersion: 9 })).status).toBe(409);
    expect((await post(t.owner, "/api/drive/move", { path: "shared/nothing.md", to: "shared/x.md" })).status).toBe(404);
  });

  it("trashes, restores, and only an owner empties the trash", async () => {
    await save(t.owner, "shared/Old/a.md", "a-unique-bytes");
    await save(t.owner, "shared/Old/b.md", "b");
    const gone = await post(t.mem.token, "/api/drive/trash", { path: "shared/Old" });
    expect(gone.status).toBe(200);
    expect((await doc(t.owner, "shared/Old/a.md")).status).toBe(404);
    const trash = (await get(t.mem.token, "/api/drive/trash")).data.entries;
    expect(trash.find((e: any) => e.id === gone.data.id)).toMatchObject({ path: "shared/Old", kind: "folder", trashedBy: { kind: "user", id: t.mem.id } });
    // only the folder is listed, not everything in it
    expect(trash.some((e: any) => e.path === "shared/Old/a.md")).toBe(false);
    expect((await post(t.mem.token, "/api/drive/restore", { id: gone.data.id })).data.path).toBe("shared/Old");
    expect((await doc(t.owner, "shared/Old/a.md")).data.text).toBe("a-unique-bytes");

    const file = (await post(t.owner, "/api/drive/trash", { path: "shared/Old/b.md" })).data;
    await save(t.owner, "shared/Old/b.md", "new b");
    expect((await post(t.owner, "/api/drive/restore", { id: file.id })).status).toBe(409);
    expect((await post(t.owner, "/api/drive/restore", { id: file.id, to: "shared/Old/b (old).md" })).data.path).toBe("shared/Old/b (old).md");
    expect((await post(t.owner, "/api/drive/restore", { id: file.id })).status).toBe(404);

    // restoring into a folder that has since gone makes it again
    const a = (await post(t.owner, "/api/drive/trash", { path: "shared/Old/a.md" })).data;
    const folder = (await post(t.owner, "/api/drive/trash", { path: "shared/Old" })).data;
    expect((await post(t.owner, "/api/drive/restore", { id: a.id })).data.path).toBe("shared/Old/a.md");
    expect((await post(t.owner, "/api/drive/restore", { id: folder.id })).status).toBe(409);

    const blobs = () => fs.readdirSync(path.join(t.dir, "drive", "blobs"), { recursive: true }).filter((f) => String(f).length > 40).length;
    const before = blobs();
    await post(t.owner, "/api/drive/trash", { path: "shared/Old/a.md" });
    expect((await t.call(t.mem.token, "DELETE", "/api/drive/trash")).status).toBe(403);
    expect((await t.call(scout, "DELETE", "/api/drive/trash")).status).toBe(403);
    expect((await t.call(t.owner, "DELETE", "/api/drive/trash")).data.deleted).toBeGreaterThan(0);
    expect((await get(t.owner, "/api/drive/trash")).data.entries).toEqual([]);
    expect(blobs()).toBeLessThan(before);
  });

  it("searches by name, only where the caller may look", async () => {
    await save(t.owner, "me/zebra-owner.md", "x");
    await save(t.mem.token, "me/zebra-mem.md", "x");
    await save(t.owner, "shared/deep/er/Zebra.md", "x");
    await save(t.owner, "shared/100%_zebra.md", "x");
    const found = async (token: string, query: string, within?: string) =>
      (await get(token, `/api/drive/search?q=${q(query)}${within ? `&path=${q(within)}` : ""}`)).data.entries.map((e: any) => e.name).sort();
    expect(await found(t.mem.token, "zebra")).toEqual(["100%_zebra.md", "Zebra.md", "zebra-mem.md"]);
    expect(await found(t.guest.token, "zebra")).toEqual(["100%_zebra.md", "Zebra.md"]);
    expect(await found(scout, "zebra")).toEqual(["100%_zebra.md", "Zebra.md", "zebra-owner.md"]);
    // wildcards are only characters
    expect(await found(t.owner, "%_")).toEqual(["100%_zebra.md"]);
    expect(await found(t.owner, "zebra", "shared/deep")).toEqual(["Zebra.md"]);
    expect((await get(t.pat.token, `/api/drive/search?q=zebra&path=${q(`people/${t.mem.id}`)}`)).status).toBe(403);
  });

  it("keeps the last 20 versions and brings one back as a new version", async () => {
    let v = 0;
    for (let i = 1; i <= 23; i++) v = (await save(t.owner, "shared/log.md", `line ${i}`, i === 1 ? {} : { ifVersion: v })).data.version;
    const versions = (await get(t.owner, "/api/drive/versions?path=shared/log.md")).data.versions;
    expect(versions.map((x: any) => x.version)).toEqual(Array.from({ length: 20 }, (_, i) => 23 - i));
    expect((await get(t.owner, "/api/drive/file?path=shared/log.md&version=5")).bytes.toString()).toBe("line 5");
    expect((await get(t.owner, "/api/drive/file?path=shared/log.md&version=2")).status).toBe(404);
    expect((await post(t.owner, "/api/drive/versions/restore", { path: "shared/log.md", version: 5, ifVersion: 22 })).status).toBe(409);
    const back = await post(t.owner, "/api/drive/versions/restore", { path: "shared/log.md", version: 5, ifVersion: 23 });
    expect(back.data.version).toBe(24);
    expect((await doc(t.owner, "shared/log.md")).data.text).toBe("line 5");
    expect((await post(t.guest.token, "/api/drive/versions/restore", { path: "shared/log.md", version: 6 })).status).toBe(403);
  });

  it("keeps a chat attachment in the drive, only if you can see it", async () => {
    const secret = makeRoom(t.hub, { workspaceId: t.workspaceId, userId: t.ownerId }, { name: "private-room", private: true }).data;
    const up = (await t.call(t.owner, "POST", "/api/files", Buffer.from("attached"), { "x-filename": "note.txt", "x-channel-id": secret.id })).data;
    expect((await post(t.mem.token, "/api/drive/import", { path: "shared/note.txt", fileId: up.id })).status).toBe(404);
    expect((await post(t.owner, "/api/drive/import", { path: "shared/note.txt", fileId: up.id })).data.size).toBe(8);
    expect((await post(t.owner, "/api/drive/import", { path: "shared/note.txt", fileId: up.id })).status).toBe(409);
  });

  it("refuses files over the upload limit before reading them", async () => {
    // announce the size and send nothing: the hub answers from the headers
    const status = await new Promise<number>((resolve, reject) => {
      const req = http.request(`${t.base}/api/drive/upload?path=shared`, { method: "POST", headers: { authorization: `Bearer ${t.owner}`, "content-type": "application/octet-stream", "content-length": String(100 * 1024 * 1024 + 1), "x-filename": "huge.bin" } }, (res) => {
        resolve(res.statusCode!);
        req.destroy();
      });
      req.on("error", reject);
      req.flushHeaders();
    });
    expect(status).toBe(413);
  });
});

describe("docs", () => {
  it("saves only over the version you read", async () => {
    expect((await save(t.owner, "shared/doc.md", "one")).data.version).toBe(1);
    expect((await save(t.owner, "shared/doc.md", "two")).status).toBe(409);
    expect((await save(t.owner, "shared/doc.md", "two", { ifVersion: 1 })).data.version).toBe(2);
    const stale = await save(t.mem.token, "shared/doc.md", "three", { ifVersion: 1 });
    expect(stale.status).toBe(409);
    expect(stale.data.version).toBe(2);
    expect((await save(t.owner, "shared/missing.md", "x", { ifVersion: 3 })).status).toBe(409);
    expect((await doc(t.owner, "shared/doc.md")).data).toMatchObject({ text: "two", entry: { version: 2 } });
  });

  it("appends and replaces, saying when the text isn't there or is there twice", async () => {
    await post(t.owner, "/api/drive/doc/append", { path: "shared/notes.md", text: "alpha" });
    await post(t.owner, "/api/drive/doc/append", { path: "shared/notes.md", text: "beta beta" });
    expect((await doc(t.owner, "shared/notes.md")).data.text).toBe("alpha\nbeta beta");
    const edit = (body: object) => post(t.owner, "/api/drive/doc/edit", { path: "shared/notes.md", ...body });
    expect((await edit({ find: "gamma", replace: "x" })).status).toBe(409);
    expect((await edit({ find: "beta", replace: "x" })).status).toBe(409);
    expect((await edit({ find: "alpha", replace: "$& ALPHA" })).data.replaced).toBe(1);
    expect((await edit({ find: "beta", replace: "b", all: true })).data.replaced).toBe(2);
    expect((await doc(t.owner, "shared/notes.md")).data.text).toBe("$& ALPHA\nb b");
    expect((await edit({ find: "b b", replace: "c", ifVersion: 1 })).status).toBe(409);
  });

  it("won't open a binary file as text", async () => {
    await t.upload(t.owner, "shared", "blob.bin", Buffer.from([0, 1, 2, 255]));
    expect((await doc(t.owner, "shared/blob.bin")).status).toBe(415);
    expect((await post(t.owner, "/api/drive/doc/append", { path: "shared/blob.bin", text: "x" })).status).toBe(415);
  });

  it("never shows an agent a known secret, and keeps it in place when the agent edits around it", async () => {
    t.hub.vaultItems.passingThrough(t.workspaceId, "hunter2-sekret-value");
    await save(t.owner, "shared/creds.md", "user: olive\npass: hunter2-sekret-value\nnote: old");
    expect((await doc(t.owner, "shared/creds.md")).data.text).toContain("hunter2-sekret-value");
    expect((await doc(scout, "shared/creds.md")).data.text).toBe("user: olive\npass: [hidden]\nnote: old");
    expect((await post(scout, "/api/drive/doc/edit", { path: "shared/creds.md", find: "note: old", replace: "note: new" })).status).toBe(200);
    expect((await doc(t.owner, "shared/creds.md")).data.text).toBe("user: olive\npass: hunter2-sekret-value\nnote: new");
    // searching for the secret tells it nothing
    expect((await post(scout, "/api/drive/doc/edit", { path: "shared/creds.md", find: "hunter2", replace: "x" })).data.error).toContain("isn't in the file");
    // nor can it get the secret by downloading, an old version, or sharing the file into a chat
    await t.upload(t.owner, "shared", "keys.env", "KEY=hunter2-sekret-value");
    for (const url of ["/api/drive/file?path=shared/creds.md", "/api/drive/file?path=shared/creds.md&version=1", "/api/drive/file?path=shared/keys.env"]) {
      expect((await get(scout, url)).bytes.toString(), url).not.toContain("hunter2");
      expect((await get(t.owner, url)).bytes.toString(), url).toContain("hunter2");
    }
    const room = makeRoom(t.hub, { workspaceId: t.workspaceId, userId: t.ownerId }, { name: "creds-room", members: [{ kind: "agent", id: t.scout.id }] }).data;
    const shared = (await post(scout, "/api/drive/share", { path: "shared/keys.env", channelId: room.id })).data;
    expect((await get(t.owner, `/api/files/${shared.id}`)).bytes.toString()).toBe("KEY=[hidden]");
    // losing the hidden value is refused
    const lost = await save(scout, "shared/creds.md", "all gone", { ifVersion: 2 });
    expect(lost.status).toBe(409);
    expect((await save(scout, "shared/creds.md", "pass: [hidden]\nrewritten", { ifVersion: 2 })).status).toBe(200);
    expect((await doc(t.owner, "shared/creds.md")).data.text).toBe("pass: hunter2-sekret-value\nrewritten");
    // and one it writes itself is hidden, as in memory notes
    await save(scout, "shared/leak.md", "it is hunter2-sekret-value");
    expect((await doc(t.owner, "shared/leak.md")).data.text).toBe("it is [hidden]");
  });
});

describe("who may open what", () => {
  it("lets guests read shared/ and nothing else", async () => {
    await save(t.owner, "shared/for-all.md", "hi");
    expect((await doc(t.guest.token, "shared/for-all.md")).data.text).toBe("hi");
    expect((await list(t.guest.token)).data.entries.map((e: any) => [e.path, e.access])).toEqual([["shared", "read"]]);
    for (const p of [`people/${t.ownerId}`, `people/${t.guest.id}-x`, `agents/${t.scout.id}`]) expect((await list(t.guest.token, p)).status, p).toBeGreaterThanOrEqual(403);
    for (const [url, body] of [
      ["/api/drive/folder", { path: "shared/g" }],
      ["/api/drive/move", { path: "shared/for-all.md", to: "shared/x.md" }],
      ["/api/drive/trash", { path: "shared/for-all.md" }],
      ["/api/drive/doc/append", { path: "shared/for-all.md", text: "x" }],
      ["/api/drive/doc/edit", { path: "shared/for-all.md", find: "hi", replace: "x" }],
    ] as const)
      expect((await post(t.guest.token, url, body)).status, url).toBe(403);
    expect((await save(t.guest.token, "shared/g.md", "x")).status).toBe(403);
    expect((await t.upload(t.guest.token, "shared", "g.txt", "x")).status).toBe(403);
    expect((await t.upload(t.guest.token, "me", "g.txt", "x")).status).toBe(403);
    expect((await get(t.guest.token, "/api/drive/trash")).data.entries).toEqual([]);
  });

  it("has no folder for a guest, so nobody can leave things in one", async () => {
    for (const token of [t.mem.token, scout, t.guest.token]) expect((await save(token, `people/${t.guest.id}/x.md`, "x")).status).toBe(403);
    expect((await save(t.owner, `people/${t.guest.id}/x.md`, "x")).status).toBe(404);
    expect((await list(t.owner)).data.entries.some((e: any) => e.path === `people/${t.guest.id}`)).toBe(false);
  });

  it("keeps a person's folder to them (and owners)", async () => {
    await save(t.mem.token, "me/diary.md", "mine");
    const p = `people/${t.mem.id}/diary.md`;
    expect((await doc(t.owner, p)).data.text).toBe("mine");
    for (const [method, url, body] of [
      ["GET", `/api/drive/doc?path=${q(p)}`],
      ["GET", `/api/drive/file?path=${q(p)}`],
      ["GET", `/api/drive/info?path=${q(p)}`],
      ["GET", `/api/drive/versions?path=${q(p)}`],
      ["GET", `/api/drive?path=${q(`people/${t.mem.id}`)}`],
      ["PUT", "/api/drive/doc", { path: p, text: "x", ifVersion: 1 }],
      ["POST", "/api/drive/trash", { path: p }],
      ["POST", "/api/drive/move", { path: p, to: "shared/stolen.md" }],
      ["POST", "/api/drive/move", { path: "shared/for-all.md", to: `people/${t.mem.id}/planted.md` }],
      ["POST", "/api/drive/doc/pdf", { path: p, to: "shared/out.pdf" }],
    ] as const)
      expect((await t.call(t.pat.token, method, url, body)).status, `${method} ${url}`).toBe(403);
    const id = (await get(t.mem.token, `/api/drive/info?path=${q(p)}`)).data.id;
    expect((await get(t.pat.token, `/api/drive/file?path=${id}`)).status).toBe(403);
    expect((await list(t.pat.token)).data.entries.some((e: any) => e.path === `people/${t.mem.id}`)).toBe(false);
    // trash of a private file is private too
    await post(t.mem.token, "/api/drive/trash", { path: p });
    expect((await get(t.pat.token, "/api/drive/trash")).data.entries.some((e: any) => e.id === id)).toBe(false);
    expect((await post(t.pat.token, "/api/drive/restore", { id })).status).toBe(404);
    expect((await post(t.mem.token, "/api/drive/restore", { id })).status).toBe(200);
  });

  it("gives an agent its folders, and a person's only while working for them", async () => {
    await save(t.owner, "me/owner-only.md", "owner's");
    await save(t.mem.token, "me/mem-only.md", "member's");
    await save(t.owner, `agents/${t.helper.id}/notes.md`, "helper's");
    expect((await save(scout, "me/mine.md", "scout's")).data.path).toBe(`agents/${t.scout.id}/mine.md`);
    // the owner's token: the owner's folder, not the member's
    expect((await doc(scout, "person/owner-only.md")).data.text).toBe("owner's");
    expect((await doc(scout, `people/${t.mem.id}/mem-only.md`)).status).toBe(403);
    // the member's token: the other way round
    expect((await doc(scoutForMem, "person/mem-only.md")).data.text).toBe("member's");
    expect((await doc(scoutForMem, `people/${t.ownerId}/owner-only.md`)).status).toBe(403);
    // another agent's folder is never its own
    for (const token of [scout, scoutForMem]) {
      expect((await doc(token, "agents/helper/notes.md")).status).toBe(403);
      expect((await save(token, "agents/helper/x.md", "x")).status).toBe(403);
      expect((await post(token, "/api/drive/move", { path: "me/mine.md", to: "agents/@helper/mine.md" })).status).toBe(403);
    }
    expect((await list(scoutForMem)).data.entries.map((e: any) => e.path).sort()).toEqual([`agents/${t.scout.id}`, `people/${t.mem.id}`, "shared"]);
  });

  it("lets an agent set to Read only look anywhere it could, and change only its own folder", async () => {
    await save(t.owner, "shared/recipe.md", "rye");
    const access = (level: string) => t.call(t.owner, "PATCH", `/api/agents/${t.scout.id}`, { settings: { access: level } });
    expect((await access("read-only")).status).toBe(200);
    try {
      expect((await doc(scout, "shared/recipe.md")).data.text).toBe("rye");
      expect((await list(scout, "shared")).data.entries.find((e: any) => e.name === "recipe.md").access).toBe("read");
      const refused = [
        await save(scout, "shared/recipe.md", "wheat", { ifVersion: 1 }),
        await save(scout, "shared/new.md", "x"),
        await save(scout, "person/new.md", "x"),
        await post(scout, "/api/drive/move", { path: "shared/recipe.md", to: "me/recipe.md" }),
        await post(scout, "/api/drive/trash", { path: "shared/recipe.md" }),
      ];
      for (const r of refused) expect([r.status, r.data.error]).toEqual([403, expect.stringContaining("Read only")]);
      expect((await save(scout, "me/copy.md", "rye")).status).toBe(200);
    } finally {
      await access("edit");
    }
    expect((await save(scout, "shared/recipe.md", "wheat", { ifVersion: 1 })).status).toBe(200);
    await post(t.owner, "/api/drive/trash", { path: "shared/recipe.md" });
  });

  it("goes by whoever asked for what the agent is doing now", async () => {
    const dm = t.hub.store.dmChannel(t.workspaceId, t.mem.id, t.scout.id);
    const run = t.hub.store.createRun({ agentId: t.scout.id, channelId: dm.id, threadId: null, triggerMessageId: "msg_x", hop: 0, requestedBy: t.mem.id });
    t.hub.store.db.prepare("UPDATE runs SET status = 'running' WHERE id = ?").run(run);
    try {
      expect((await doc(scout, "person/mem-only.md")).data.text).toBe("member's");
      expect((await doc(scout, `people/${t.ownerId}/owner-only.md`)).status).toBe(403);
    } finally {
      t.hub.store.db.prepare("UPDATE runs SET status = 'done' WHERE id = ?").run(run);
    }
    expect((await doc(scout, "person/owner-only.md")).status).toBe(200);
  });

  it("gives a team chat's folder to its agents, and keeps a private one from people outside it", async () => {
    const team = makeRoom(
      t.hub,
      { workspaceId: t.workspaceId, userId: t.ownerId },
      { name: "launch", private: true, members: [{ kind: "user", id: t.mem.id }, { kind: "agent", id: t.scout.id }], settings: { team: { nodes: [{ agentId: t.scout.id, lead: true, x: 0, y: 0 }], edges: [] } as any } },
    ).data;
    expect((await save(t.mem.token, "teams/launch/brief.md", "brief")).data.path).toBe(`teams/${team.id}/brief.md`);
    expect((await doc(scout, "teams/launch/brief.md")).data.text).toBe("brief");
    expect((await list(t.owner)).data.entries.find((e: any) => e.path === `teams/${team.id}`).name).toBe("launch");
    // not in the chat
    expect((await doc(t.pat.token, "teams/launch/brief.md")).status).toBe(403);
    // not on the team
    expect((await doc(await t.helper.token(), "teams/launch/brief.md")).status).toBe(403);
    // on the team, but working for someone who isn't in the chat: no more than they have
    expect((await doc(await t.scout.token(t.pat.id), "teams/launch/brief.md")).status).toBe(403);
    expect((await doc(t.guest.token, "teams/launch/brief.md")).status).toBe(403);
    t.hub.store.updateChannel(team.id, { private: false });
    expect((await doc(t.pat.token, "teams/launch/brief.md")).data.text).toBe("brief");
    expect((await doc(t.guest.token, "teams/launch/brief.md")).status).toBe(403);
  });

  it("shuts out other workspaces", async () => {
    const id = (await save(t.owner, "shared/home-only.md", "home")).data.id;
    const shop = (await createOrganization(t.hub, t.hub.store.user(t.ownerId)!, "Shop")).id;
    const inShop = (await post((await post("", "/api/auth/login", { email: "me@example.com", password: "password123" })).data.token, `/api/orgs/${shop}/switch`, {})).data.token;
    expect((await list(inShop, "shared")).data.entries).toEqual([]);
    expect((await get(inShop, `/api/drive/file?path=${id}`)).status).toBe(404);
    expect((await doc(inShop, "shared/home-only.md")).status).toBe(404);
    expect((await list(inShop, `agents/${t.scout.id}`)).data.entries).toEqual([]);
    expect((await save(inShop, `people/${t.mem.id}/x.md`, "x")).status).toBe(404);
    expect((await save(inShop, `agents/${t.scout.id}/x.md`, "x")).status).toBe(404);
    expect((await post(inShop, "/api/drive/restore", { id })).status).toBe(404);
    // an agent naming a workspace it wasn't let into, or one it was: the drive isn't part of a visit
    expect((await t.call(scout, "GET", "/api/drive", undefined, { "x-bubble-workspace": shop })).status).toBe(403);
    t.hub.store.grantAgent(t.scout.id, shop, "edit", t.ownerId);
    expect((await t.call(scout, "GET", "/api/drive?path=shared", undefined, { "x-bubble-workspace": shop })).status).toBe(403);
    expect((await list("", "shared")).status).toBe(401);
  });

  it("leaves a removed person's files to owners", async () => {
    await save(t.pat.token, "me/pats.md", "pat's");
    expect((await t.call(t.owner, "DELETE", `/api/members/${t.pat.id}`)).status).toBe(200);
    expect((await doc(t.owner, `people/${t.pat.id}/pats.md`)).data.text).toBe("pat's");
    expect((await doc(t.mem.token, `people/${t.pat.id}/pats.md`)).status).toBe(403);
    expect((await doc(scout, `people/${t.pat.id}/pats.md`)).status).toBe(403);
    expect((await save(t.owner, `people/${t.pat.id}/new.md`, "x")).status).toBe(404);
  });
});

describe("places", () => {
  it("lists the drive, connected storage for owners, and computers each person may open", async () => {
    await t.call(t.owner, "PUT", "/api/features", { storage: true });
    t.hub.store.db
      .prepare("INSERT INTO storage_connections (id, workspace_id, name, service, kind, url, sign_in, created_by, created_at) VALUES ('sto_1', ?, 'NAS', 'webdav', 'webdav', 'http://127.0.0.1:1', 'app-password', ?, ?)")
      .run(t.workspaceId, t.ownerId, new Date().toISOString());
    const node = t.hub.store.createNode(t.workspaceId, "Mac", t.ownerId);
    const nodeId = typeof node === "string" ? node : node.id;
    t.hub.store.db.prepare("INSERT INTO computers (id, workspace_id, name, kind, node_id, created_at) VALUES ('com_1', ?, 'Work VM', 'vm', ?, ?)").run(t.workspaceId, nodeId, new Date().toISOString());
    const places = async (token: string) => (await get(token, "/api/drive/places")).data.places;
    expect(await places(t.owner)).toEqual([
      { kind: "drive", id: "drive", name: "Files", list: "/api/drive", access: "edit" },
      { kind: "storage", id: "sto_1", name: "NAS", list: "/api/storage/sto_1/browse", access: "read" },
      { kind: "computer", id: "com_1", name: "Work VM", list: "/api/computers/com_1/files", access: "edit", online: false },
    ]);
    // a member: not the owner's storage, and not a VM on the owner's unshared device
    expect((await places(t.mem.token)).map((p: any) => p.kind)).toEqual(["drive"]);
    expect((await places(t.guest.token))).toEqual([{ kind: "drive", id: "drive", name: "Files", list: "/api/drive", access: "read" }]);
    expect((await get(scout, "/api/drive/places")).status).toBe(403);
  });
});

describe("two writers at once", () => {
  it("lets exactly one save over the same version", async () => {
    await save(t.owner, "shared/race.md", "start");
    const results = await Promise.all(Array.from({ length: 12 }, (_, i) => save(i % 2 ? t.mem.token : t.owner, "shared/race.md", `writer ${i}`, { ifVersion: 1 })));
    const won = results.map((r, i) => (r.status === 200 ? i : -1)).filter((i) => i >= 0);
    expect(won).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(11);
    expect((await doc(t.owner, "shared/race.md")).data).toMatchObject({ text: `writer ${won[0]}`, entry: { version: 2 } });
  });

  it("lets exactly one of two uploads take a new name", async () => {
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => t.upload(t.owner, "shared/racing", i % 2 ? "New.txt" : "new.txt", `bytes ${i}`)));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(await names(t.owner, "shared/racing")).toHaveLength(1);
  });

  it("loses no append or edit made at the same time", async () => {
    const appends = await Promise.all(Array.from({ length: 15 }, (_, i) => post(i % 2 ? scout : t.owner, "/api/drive/doc/append", { path: "shared/together.md", text: `[${i}]` })));
    expect(appends.map((r) => r.status)).toEqual(Array(15).fill(200));
    const text = (await doc(t.owner, "shared/together.md")).data.text;
    expect(text.split("\n").sort()).toEqual(Array.from({ length: 15 }, (_, i) => `[${i}]`).sort());
    const edits = await Promise.all([3, 7, 11].map((i) => post(t.mem.token, "/api/drive/doc/edit", { path: "shared/together.md", find: `[${i}]`, replace: `done ${i}` })));
    expect(edits.map((r) => r.status)).toEqual([200, 200, 200]);
    const after = (await doc(t.owner, "shared/together.md")).data.text;
    for (const i of [3, 7, 11]) expect(after).toContain(`done ${i}`);
  });
});

describe("an older database", () => {
  it("gets the drive's tables when a new hub opens it, keeping what it had", async () => {
    const other = await driveHub();
    try {
      await other.stop();
      const file = fs.readdirSync(other.dir).find((f) => f.endsWith(".sqlite") || f.endsWith(".db"))!;
      const db = new Database(path.join(other.dir, file));
      db.exec("DROP TABLE drive_versions; DROP TABLE drive_items;");
      db.close();
      const again = await buildHub({ dataDir: other.dir, setupCode: false });
      try {
        await again.app.listen({ port: 0, host: "127.0.0.1" });
        const url = `http://127.0.0.1:${(again.app.server.address() as { port: number }).port}`;
        const res = await fetch(`${url}/api/drive/doc`, { method: "PUT", headers: { "content-type": "application/json", authorization: `Bearer ${other.owner}` }, body: JSON.stringify({ path: "shared/after.md", text: "works" }) });
        expect(res.status).toBe(200);
        expect(again.hub.store.db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'drive_%' AND type = 'table' ORDER BY name").all()).toEqual([{ name: "drive_items" }, { name: "drive_versions" }]);
        expect(again.hub.store.members(other.workspaceId).length).toBeGreaterThan(1);
      } finally {
        await again.app.close();
      }
    } finally {
      await fs.promises.rm(other.dir, { recursive: true, force: true });
    }
  });
});

describe("what the Files screen asks for", () => {
  it("counts what's directly inside each folder, leaving out what was thrown away", async () => {
    await post(t.owner, "/api/drive/folder", { path: "shared/Counted/Inside" });
    await save(t.owner, "shared/Counted/a.md", "a");
    await save(t.owner, "shared/Counted/Inside/b.md", "b");
    await save(t.owner, "shared/Counted/gone.md", "c");
    await post(t.owner, "/api/drive/trash", { path: "shared/Counted/gone.md" });
    const shared = (await list(t.owner, "shared")).data.entries.find((e: any) => e.name === "Counted");
    expect(shared).toMatchObject({ items: 2, folders: 1 });
    const inner = (await list(t.owner, "shared/Counted")).data.entries.find((e: any) => e.name === "Inside");
    expect(inner).toMatchObject({ items: 1, folders: 0 });
    expect((await list(t.owner, "")).data.entries.find((e: any) => e.path === "shared").items).toBeGreaterThan(0);
  });

  it("says who can open a folder, and tells guests and agents nothing", async () => {
    const who = async (token: string, p: string) => get(token, `/api/drive/access?path=${q(p)}`);
    const shared = (await who(t.mem.token, "shared")).data;
    expect(shared.root).toBe("shared");
    expect(shared.people.find((x: any) => x.id === t.mem.id)).toMatchObject({ level: "edit" });
    expect(shared.agents.find((x: any) => x.id === t.scout.id)).toMatchObject({ level: "edit" });
    const mine = (await who(t.mem.token, "me/")).data;
    expect(mine.people.map((x: any) => x.id)).toContain(t.mem.id);
    expect(mine.agents).toEqual([]);
    expect((await who(scout, "shared")).status).toBe(403);
    expect((await who(t.guest.token, "shared")).status).toBe(403);
  });
});
