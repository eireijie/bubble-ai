import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildHub } from "../src/app.ts";
import type { Hub } from "../src/hub.ts";

/** One note, many ways to write its path: who may open it doesn't depend on which one is used. */

let dir: string;
let base: string;
let hub: Hub;
let close: () => Promise<void>;
let owner: string;
let workspaceId: string;
let ana: { token: string; id: string };
let ben: { token: string; id: string };
/** does this disk take "A.md" and "a.md" for one file, as Macs and Windows do? */
let oneFile: boolean;

async function api<T = any>(method: string, url: string, body: unknown, token: string): Promise<{ status: number; data: T }> {
  const res = await fetch(base + url, {
    method,
    headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, data: (text ? JSON.parse(text) : null) as T };
}
const read = (p: string, token: string) => api("GET", `/api/vault/note?path=${encodeURIComponent(p)}`, undefined, token);
const listed = async (token: string) => ((await api("GET", "/api/vault/notes", undefined, token)).data as { path: string }[]).map((n) => n.path);

const join = async (name: string) => {
  const { code } = (await api("POST", "/api/invites", { role: "member" }, owner)).data;
  const { token } = (await api("POST", "/api/invites/accept", { code, email: `${name}@example.com`, name, password: "password123" }, "")).data;
  return { token, id: (await api("GET", "/api/me", undefined, token)).data.user.id as string };
};

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "wisp-spelling-"));
  fs.writeFileSync(path.join(dir, "Case"), "");
  oneFile = fs.existsSync(path.join(dir, "case"));
  const built = await buildHub({ dataDir: dir, setupCode: false });
  hub = built.hub;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  close = () => built.app.close();
  owner = (await api("POST", "/api/setup", { email: "o@example.com", name: "Owner", password: "password123", features: "everything", workspaceName: "T" }, "")).data.token;
  workspaceId = (await api("GET", "/api/me", undefined, owner)).data.workspace.id;
  ana = await join("ana");
  ben = await join("ben");
  await api("PUT", "/api/vault/note", { path: `people/${ana.id}/Diary.md`, content: "# Diary\n\nonly for Ana\n" }, ana.token);
});
afterAll(async () => {
  await close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("a private note asked for by another spelling", () => {
  // every id has an "s" in it (usr_…), and a disk that ignores capitals takes "ſ" for one
  const spellings = () => [`people/${ana.id}/Diary.md`, `people/${ana.id.replace("s", "\u017f")}/Diary.md`, `People/${ana.id}/DIARY.md`, `people/${ana.id.replace("s", "\u017f")}/New.md`];

  it("can't be read, changed, moved, deleted or shared by anyone else", async () => {
    for (const p of spellings()) {
      const q = encodeURIComponent(p);
      expect((await read(p, ben.token)).status, `read ${p}`).toBe(403);
      expect((await api("PUT", "/api/vault/note", { path: p, content: "Ben was here" }, ben.token)).status, `write ${p}`).toBe(403);
      expect((await api("POST", "/api/vault/append", { path: p, text: "Ben was here" }, ben.token)).status, `append ${p}`).toBe(403);
      expect((await api("POST", "/api/vault/move", { from: p, to: "shared/Taken.md" }, ben.token)).status, `move ${p}`).toBe(403);
      expect((await api("POST", "/api/vault/move", { from: "shared/Welcome.md", to: p }, ben.token)).status, `move onto ${p}`).toBe(403);
      for (const what of ["history", "blame", "mentions"]) expect((await api("GET", `/api/vault/${what}?path=${q}`, undefined, ben.token)).status, `${what} ${p}`).toBe(403);
      expect((await api("DELETE", `/api/vault/note?path=${q}`, undefined, ben.token)).status, `delete ${p}`).toBe(403);
      expect((await api("GET", `/api/access?path=${q}`, undefined, ben.token)).status, `who may open ${p}`).toBe(403);
      expect((await api("PUT", "/api/access", { path: p, subject: { kind: "members" }, level: "edit" }, ben.token)).status, `open up ${p}`).toBe(403);
    }
    expect((await read(`people/${ana.id}/Diary.md`, ana.token)).data.content).toContain("only for Ana");
  });

  it("isn't given away by the answer: it names the path as it was asked for, there or not", async () => {
    for (const name of ["diary", "no such note"]) {
      const p = `people/${ana.id}/${name}.md`;
      const q = encodeURIComponent(p);
      expect((await read(p, ben.token)).data.error).toBe(`no read access to ${p}`);
      expect((await api("GET", `/api/access?path=${q}`, undefined, ben.token)).data.error).toBe(`no read access to ${p}`);
      expect((await api("PUT", "/api/access", { path: p, subject: { kind: "members" }, level: "edit" }, ben.token)).data.error).toBe(`you can't change who has access to ${p}`);
    }
  });

  it("a rule set on a note covers it however it is asked for", async () => {
    await api("PUT", "/api/vault/note", { path: "shared/Résumé Straße.md", content: "OWNER SECRET" }, owner);
    expect((await api("PUT", "/api/access", { path: "shared/Résumé Straße.md", subject: { kind: "members" }, level: "none" }, owner)).status).toBe(200);
    for (const p of ["shared/Résumé Straße.md", "shared/Résumé Straße.md".normalize("NFD"), "\u017fhared/résumé strasse.md"]) {
      expect((await read(p, ben.token)).status, p).toBe(403);
      expect((await api("PUT", "/api/vault/note", { path: p, content: "x" }, ben.token)).status, p).toBe(403);
    }
    // set again by another spelling, it is the same rule and not a second one beside it
    await api("PUT", "/api/access", { path: "shared/Résumé Straße.md".normalize("NFD"), subject: { kind: "members" }, level: "read" }, owner);
    expect(hub.store.accessRules(workspaceId).filter((r) => r.path.normalize("NFC").startsWith("shared/R")).map((r) => r.level)).toEqual(["read"]);
  });
});

describe("a note keeps the one name it has on disk", () => {
  it("whichever spelling it is saved by", async (t) => {
    if (!oneFile) return t.skip(); // two files here
    await api("PUT", "/api/vault/note", { path: "shared/Trip Plan.md", content: "one" }, owner);
    const saved = await api("PUT", "/api/vault/note", { path: "SHARED/trip plan.md", content: "two" }, owner);
    expect(saved.data.path).toBe("shared/Trip Plan.md");
    expect((await listed(owner)).filter((p) => /trip plan/i.test(p))).toEqual(["shared/Trip Plan.md"]);
    expect((await read("shared/TRIP PLAN.md", owner)).data).toMatchObject({ path: "shared/Trip Plan.md", content: "two" });
    // and it has one history
    expect((await api("GET", `/api/vault/history?path=${encodeURIComponent("shared/trip plan.md")}`, undefined, owner)).data).toHaveLength(2);
  });

  it("and can still be renamed to other capitals, in a folder written another way", async () => {
    await api("PUT", "/api/vault/note", { path: "shared/ideas.md", content: "x" }, owner);
    expect((await api("POST", "/api/vault/move", { from: "shared/ideas.md", to: "shared/Ideas.md" }, owner)).status).toBe(200);
    expect((await listed(owner)).filter((p) => /ideas/i.test(p))).toEqual(["shared/Ideas.md"]);
  });
});
