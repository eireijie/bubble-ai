import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildHub } from "../src/app.ts";
import { openDb } from "../src/db.ts";
import type { Hub } from "../src/hub.ts";
import { Store } from "../src/store.ts";

vi.setConfig({ testTimeout: 30_000 }); // git is slow on GitHub's Windows machines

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
  // every id has an "s" in it (usr_…), and a disk that ignores capitals takes "ſ" for one; older Mac drives skip invisible characters
  const spellings = () => {
    const short = `people/${ana.id.slice(0, 6)}~1`; // what Windows also calls it, on disks that keep short names
    return [
      `people/${ana.id}/Diary.md`,
      `people/${ana.id.replace("s", "\u017f")}/Diary.md`,
      `People/${ana.id}/DIARY.md`,
      `people/${ana.id.replace("s", "\u017f")}/New.md`,
      `people/${ana.id}\u200d/Diary.md`,
      ...(fs.existsSync(path.join(hub.vaults.primary.root, short)) ? [`${short}/Diary.md`, `${short}/New.md`] : []),
    ];
  };

  it("can't be read, changed, moved, deleted or shared by anyone else", async () => {
    for (const p of spellings()) {
      const q = encodeURIComponent(p);
      expect((await read(p, ben.token)).status, `read ${p}`).toBe(403);
      expect((await api("PUT", "/api/vault/note", { path: p, content: "Ben was here" }, ben.token)).status, `write ${p}`).toBe(403);
      expect((await api("POST", "/api/vault/append", { path: p, text: "Ben was here" }, ben.token)).status, `append ${p}`).toBe(403);
      expect((await api("POST", "/api/vault/move", { from: p, to: "shared/Taken.md" }, ben.token)).status, `move ${p}`).toBe(403);
      expect((await api("POST", "/api/vault/move", { from: "shared/Welcome.md", to: p }, ben.token)).status, `move onto ${p}`).toBe(403);
      for (const what of ["history", "blame", "mentions", "at"]) expect((await api("GET", `/api/vault/${what}?path=${q}`, undefined, ben.token)).status, `${what} ${p}`).toBe(403);
      expect((await api("POST", "/api/vault/link-mention", { path: p, target: "shared/Welcome.md" }, ben.token)).status, `link in ${p}`).toBe(403);
      expect((await api("POST", "/api/vault/link-mention", { path: "shared/Welcome.md", target: p }, ben.token)).status, `link to ${p}`).toBe(403);
      expect((await api("DELETE", `/api/vault/note?path=${q}`, undefined, ben.token)).status, `delete ${p}`).toBe(403);
      expect((await api("GET", `/api/access?path=${q}`, undefined, ben.token)).status, `who may open ${p}`).toBe(403);
      expect((await api("PUT", "/api/access", { path: p, subject: { kind: "members" }, level: "edit" }, ben.token)).status, `open up ${p}`).toBe(403);
      expect((await api("POST", "/api/access/share", { path: p, with: "all agents" }, ben.token)).status, `share ${p}`).toBe(403);
    }
    expect((await read(`people/${ana.id}/Diary.md`, ana.token)).data.content).toContain("only for Ana");
  });

  it("nor made first by anyone else: a private folder is its person's from the start", async () => {
    const cy = await join("cy");
    const others = [`people/${cy.id.replace("s", "\u017f")}`, `PEOPLE/${cy.id.toUpperCase()}`, `people/${cy.id}\u200d`, `people/\ufeff${cy.id}`];
    for (const d of others) expect((await api("PUT", "/api/vault/note", { path: `${d}/Hello.md`, content: "Ben was here" }, ben.token)).status, d).toBe(403);
    await api("PUT", "/api/vault/note", { path: `people/${cy.id}/Diary.md`, content: "only for Cy" }, cy.token);
    for (const d of [`people/${cy.id}`, ...others]) expect((await read(`${d}/Diary.md`, ben.token)).status, d).toBe(403);
    expect((await listed(ben.token)).filter((p) => /people/i.test(p))).toEqual([]);
    expect(await listed(cy.token)).toContain(`people/${cy.id}/Diary.md`);
  });

  it("has no history to show for a path that is a pattern", async () => {
    const own = await api("GET", `/api/vault/history?path=people/${ana.id}/Diary.md`, undefined, ana.token);
    expect(JSON.stringify(own.data)).toContain(ana.id);
    for (const p of ["*", "people/*/*.md", `people/${ana.id}*/*.md`, `peopl[e]/${ana.id}/Diary.md`, `:(top)people/${ana.id}/Diary.md`, ":!shared/x.md"]) {
      const seen = await api("GET", `/api/vault/history?path=${encodeURIComponent(p)}`, undefined, ben.token);
      expect(JSON.stringify(seen.data), p).not.toContain(ana.id);
    }
    // a note may be called one, and has its own history
    for (const p of ["shared/z.md", "shared/z.md", "shared/[z].md"]) await api("PUT", "/api/vault/note", { path: p, content: `${Math.random()}` }, ben.token);
    expect((await api("GET", `/api/vault/history?path=${encodeURIComponent("shared/[z].md")}`, undefined, ben.token)).data).toHaveLength(1);
  });

  it("isn't in the history of a note that only reads like it", async () => {
    const text = "# My week\n\n## Went well\n\n## Went badly\n\n## Next week\n\n";
    await api("PUT", "/api/vault/note", { path: `people/${ana.id}/About Ben.md`, content: `${text}Ben again\n` }, ana.token);
    await api("PUT", "/api/vault/note", { path: "shared/Ben's week.md", content: text }, ben.token);
    const q = encodeURIComponent("shared/Ben's week.md");
    const seen = (await api("GET", `/api/vault/history?path=${q}`, undefined, ben.token)).data;
    expect(seen.map((e: any) => e.message)).toEqual(["Update shared/Ben's week.md"]);
    // nor, once she moves one of hers there, what it was called and said before
    await api("POST", "/api/vault/move", { from: `people/${ana.id}/About Ben.md`, to: "shared/A week.md" }, ana.token);
    const moved = encodeURIComponent("shared/A week.md");
    const hers = (await api("GET", `/api/vault/history?path=${moved}`, undefined, ana.token)).data;
    expect(hers).toHaveLength(2);
    expect((await api("GET", `/api/vault/history?path=${moved}`, undefined, ben.token)).data.map((e: any) => e.message)).toEqual(["Add shared/A week.md"]);
    // nor what a save of hers was called that touched one of his notes: a renamed note takes the links to it along
    await api("PUT", "/api/vault/note", { path: `people/${ana.id}/Old name.md`, content: "x" }, ana.token);
    await api("PUT", "/api/vault/note", { path: "shared/Café links.md", content: "[[Old name]]" }, ana.token);
    await api("POST", "/api/vault/move", { from: `people/${ana.id}/Old name.md`, to: `people/${ana.id}/New name.md` }, ana.token);
    const links = (await api("GET", `/api/vault/history?path=${encodeURIComponent("shared/Café links.md")}`, undefined, ben.token)).data.map((e: any) => e.message);
    expect(links).toEqual(["Update shared/Café links.md", "Update shared/Café links.md"]);
    const fire = `people/${ana.id}/Fire ${process.platform === "win32" ? "'Ben'" : '"Ben"'}.md`; // Windows has no " in names
    await api("PUT", "/api/vault/note", { path: fire, content: "one two three" }, ana.token);
    await api("POST", "/api/vault/move", { from: fire, to: "shared/Handbook.md" }, ana.token);
    const newest = (await api("GET", "/api/vault/changes?limit=1", undefined, ben.token)).data;
    expect(newest).toMatchObject([{ message: "Update shared/Handbook.md", files: [{ path: "shared/Handbook.md" }] }]);
    expect(JSON.stringify(newest)).not.toMatch(/Fire|from/);
    await api("DELETE", "/api/vault/note?path=shared/Handbook.md", undefined, ana.token);
    const changes = (await api("GET", "/api/vault/changes?limit=200", undefined, ben.token)).data.slice(2);
    expect(JSON.stringify(changes)).not.toContain(ana.id);
    expect(changes[0]).toMatchObject({ message: "Update shared/Café links.md", files: [{ path: "shared/Café links.md", change: "modified" }] });
    expect((await api("GET", "/api/vault/changes?limit=4", undefined, ana.token)).data[3].message).toContain("New name.md and update links in 1 note");
    expect((await api("GET", `/api/vault/at?path=${moved}&rev=${hers[1].hash}`, undefined, ana.token)).data.content).toContain("Ben again");
    expect((await api("GET", `/api/vault/at?path=${moved}&rev=${hers[1].hash}`, undefined, ben.token)).status).toBe(404);
  });

  it("isn't among the versions of another, nor in what a save was called that held a private file", async () => {
    const root = hub.vaults.primary.root;
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=O", "-c", "user.email=o@x", ...args], { cwd: root, encoding: "utf8" }).trim();
    // a folder has a hash in git too, and there the note is simply "Diary.md"
    const folder = git("rev-parse", `HEAD:people/${ana.id}`);
    for (const rev of [folder, folder.slice(0, 7)]) expect((await api("GET", `/api/vault/at?path=Diary.md&rev=${rev}`, undefined, ben.token)).status).toBe(404);
    fs.writeFileSync(path.join(root, "people", ana.id, "scan.pdf"), "x");
    fs.writeFileSync(path.join(root, "shared/both.md"), "x");
    git("add", "-A");
    git("commit", "-q", "-m", "What the doctor said");
    await api("POST", "/api/vault/sync", undefined, owner);
    const said = async (token: string) => [(await api("GET", "/api/vault/changes?limit=1", undefined, token)).data[0].message, (await api("GET", "/api/vault/history?path=shared/both.md", undefined, token)).data[0].message];
    expect(await said(owner)).toEqual(["What the doctor said", "What the doctor said"]);
    expect(await said(ben.token)).toEqual(["Update shared/both.md", "Add shared/both.md"]);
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

  it("a folder keeps its rules when it's renamed to another spelling of the same name", async () => {
    for (const [from, to] of [["shared/plans", "shared/Plans"], ["shared/Strasse", "shared/Straße"]]) {
      await api("PUT", "/api/vault/note", { path: `${from}/a.md`, content: "x" }, owner);
      const closed = { subject: { kind: "members" }, level: "none" };
      const old = (await api("PUT", "/api/access", { path: from, ...closed }, owner)).data;
      // as the web app does it: the rules on the new name, then the notes, then the old rules go
      await api("PUT", "/api/access", { path: to, ...closed }, owner);
      await api("POST", "/api/vault/move", { from: `${from}/a.md`, to: `${to}/a.md` }, owner);
      await api("DELETE", `/api/access/${old.id}`, undefined, owner);
      for (const d of [from, to]) expect((await read(`${d}/a.md`, ben.token)).status, d).toBe(403);
    }
  });

  it("a rule from before the update covers it too, and of two that name one path the stricter stays", () => {
    const file = path.join(dir, "old.db");
    const old = openDb(file);
    old.prepare("INSERT INTO workspaces (id, name, created_at) VALUES ('ws_1', 'Old', '2026-01-01')").run();
    const rule = (id: string, p: string, level: string) => old.prepare("INSERT INTO access_rules (id, workspace_id, path, path_key, subject, level, created_at) VALUES (?, 'ws_1', ?, ?, 'members', ?, '2026-01-01')").run(id, p, p.toLowerCase(), level);
    rule("plain", "shared/Plans", "none");
    rule("accents", "shared/Résumé.md".normalize("NFD"), "none");
    rule("wide", "shared/Straße", "edit");
    rule("strict", "shared/Strasse", "none");
    rule("strict-too", "shared/Maße", "none");
    rule("wide-too", "shared/Masse", "read");
    old.close();
    const db = openDb(file);
    const store = new Store(db);
    expect(Object.fromEntries(store.accessRules("ws_1").map((r) => [r.id, r.level]))).toEqual({ plain: "none", accents: "none", strict: "none", "strict-too": "none" });
    for (const [p, id] of [["shared/plans", "plain"], ["shared/Résumé.md", "accents"], ["shared/STRASSE", "strict"], ["shared/masse", "strict-too"]]) expect(store.accessRuleAt("ws_1", p, { kind: "members" })?.id, p).toBe(id);
    db.close();
  });
});

describe("a tool's folder", () => {
  it("is never opened as notes, also with something invisible before its dot", async () => {
    const trash = path.join(hub.vaults.primary.root, ".trash");
    fs.mkdirSync(trash, { recursive: true });
    fs.writeFileSync(path.join(trash, "Old.md"), "thrown away");
    for (const p of [".trash/Old.md", "\u200d.trash/Old.md", "\ufeff.trash/New.md", "shared/\u200e.git/x.md"]) {
      expect((await read(p, owner)).status, p).toBe(400);
      expect((await api("PUT", "/api/vault/note", { path: p, content: "x" }, owner)).status, p).toBe(400);
    }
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

  it("and a new one goes into the folder that's there, not beside it", async (t) => {
    if (!oneFile) return t.skip();
    await api("PUT", "/api/vault/note", { path: "shared/menus/one.md", content: "one" }, owner);
    for (const [asked, name] of [["Shared/MENUS/two.md", "shared/menus/two.md"], ["SHARED/Empty/three.md", "shared/Empty/three.md"], ["shared/MENUS/Four.md", "shared/menus/Four.md"]]) {
      expect((await api("PUT", "/api/vault/note", { path: asked, content: asked }, owner)).data.path, asked).toBe(name);
    }
    expect((await api("POST", "/api/vault/move", { from: "shared/menus/Four.md", to: "shared/MENUS/five.md" }, owner)).status).toBe(200);
    expect((await listed(owner)).filter((p) => /menus|empty/i.test(p)).sort()).toEqual(["shared/Empty/three.md", "shared/menus/five.md", "shared/menus/one.md", "shared/menus/two.md"]);
  });

  it("also when its accents or capitals are written another way outside Bubble AI", async () => {
    const shared = path.join(hub.vaults.primary.root, "shared");
    const one = async (re: RegExp) => {
      await api("POST", "/api/vault/sync", undefined, owner);
      const [p, ...more] = (await listed(owner)).filter((x) => re.test(x));
      expect(more).toEqual([]);
      return p;
    };
    // accents written apart, as old drives and zips do; Git on a Mac joins them
    fs.writeFileSync(path.join(shared, "Müsli Café.md".normalize("NFD")), "# M\none\n");
    await api("PUT", "/api/vault/note", { path: "shared/recipes.md", content: "# R\none\n" }, owner);
    await one(/recipes/i);
    fs.renameSync(path.join(shared, "recipes.md"), path.join(shared, "Recipes.md"));
    for (const re of [/sli Caf/, /recipes/i]) {
      const p = await one(re);
      expect((await api("PUT", "/api/vault/note", { path: p, content: "# M\ntwo\n" }, owner)).status).toBe(200);
      expect(await one(re)).toBe(p);
      // nor does a third way of writing it make another
      if (oneFile) expect((await api("POST", "/api/vault/append", { path: p.replace("recipes", "RECIPES"), text: "three" }, owner)).status).toBe(200);
      expect(await one(re)).toBe(p);
      // a rule keeps the name the list has, which is how the apps match the two
      expect((await api("PUT", "/api/access", { path: p, subject: { kind: "members" }, level: "read" }, owner)).data.path).toBe(p);
      expect((await api("GET", `/api/vault/mentions?path=${encodeURIComponent(p)}`, undefined, owner)).status, p).toBe(200);
      expect((await api("GET", `/api/vault/history?path=${encodeURIComponent(p)}`, undefined, owner)).data.length, p).toBeGreaterThan(1);
      expect((await api("DELETE", `/api/vault/note?path=${encodeURIComponent(p)}`, undefined, owner)).status, p).toBe(200);
      expect(await one(re)).toBeUndefined();
    }
  });

  it("and a folder can be given other capitals, with its rules, all its notes and their history", async (t) => {
    if (!oneFile) return t.skip();
    for (const n of ["soup", "bread", "old/pie"]) await api("PUT", "/api/vault/note", { path: `shared/cooking/${n}.md`, content: `[[soup]] ${n}` }, owner);
    const closed = { subject: { kind: "members" }, level: "none" };
    const old = (await api("PUT", "/api/access", { path: "shared/cooking", ...closed }, owner)).data;
    // as the web app does it
    await api("PUT", "/api/access", { path: "shared/Cooking", ...closed }, owner);
    for (const n of ["soup", "bread", "old/pie"]) expect((await api("POST", "/api/vault/move", { from: `shared/cooking/${n}.md`, to: `shared/Cooking/${n}.md` }, owner)).data.path, n).toBe(`shared/Cooking/${n}.md`);
    await api("DELETE", `/api/access/${old.id}`, undefined, owner);
    const there = async () => (await listed(owner)).filter((p) => /cooking/i.test(p)).sort();
    const names = ["shared/Cooking/bread.md", "shared/Cooking/old/pie.md", "shared/Cooking/soup.md"];
    expect(await there()).toEqual(names);
    expect(fs.readdirSync(path.join(hub.vaults.primary.root, "shared"))).toContain("Cooking");
    await api("POST", "/api/vault/sync", undefined, owner);
    expect(await there()).toEqual(names);
    for (const n of names) {
      expect((await api("GET", `/api/vault/history?path=${encodeURIComponent(n)}`, undefined, owner)).data, n).toHaveLength(2);
      expect((await read(n, ben.token)).status, n).toBe(403);
    }
    expect((await api("GET", "/api/vault/mentions?path=shared/Cooking/soup.md", undefined, owner)).status).toBe(200);
    // somebody's own folder keeps the name Bubble AI gave it
    await api("POST", "/api/vault/move", { from: `people/${ana.id}/Diary.md`, to: `people/${ana.id.toUpperCase()}/Diary.md` }, ana.token);
    expect(await listed(ana.token)).toContain(`people/${ana.id}/Diary.md`);
  });

  it("and can still be renamed to other capitals, in a folder written another way", async () => {
    await api("PUT", "/api/vault/note", { path: "shared/ideas.md", content: "x" }, owner);
    expect((await api("POST", "/api/vault/move", { from: "shared/ideas.md", to: "shared/Ideas.md" }, owner)).status).toBe(200);
    expect((await listed(owner)).filter((p) => /ideas/i.test(p))).toEqual(["shared/Ideas.md"]);
    // its history comes along, later saves are in it, and it's still one note after a look at the disk
    await api("PUT", "/api/vault/note", { path: "shared/Ideas.md", content: "y" }, owner);
    await api("POST", "/api/vault/sync", undefined, owner);
    expect((await listed(owner)).filter((p) => /ideas/i.test(p))).toEqual(["shared/Ideas.md"]);
    expect((await api("GET", "/api/vault/history?path=shared/Ideas.md", undefined, owner)).data.map((e: any) => e.message)).toEqual(["Update shared/Ideas.md", "Move shared/ideas.md -> shared/Ideas.md", "Update shared/ideas.md"]);
    expect((await api("DELETE", "/api/vault/note?path=shared/Ideas.md", undefined, owner)).status).toBe(200);
  });
});

describe("where a note went", () => {
  const went = (p: string, token: string) => api("GET", `/api/vault/moved?path=${encodeURIComponent(p)}`, undefined, token);
  it("is said to those who may open it there, and to others as if it had been deleted", async () => {
    await api("PUT", "/api/vault/note", { path: "shared/Idea.md", content: "an idea\n" }, ana.token);
    expect((await went("shared/Idea.md", ben.token)).data).toEqual({ path: null, here: true });
    await api("POST", "/api/vault/move", { from: "shared/Idea.md", to: "shared/Plan.md" }, ana.token);
    for (const who of [ana, ben]) expect((await went("shared/Idea.md", who.token)).data).toEqual({ path: "shared/Plan.md" });
    const hers = `people/${ana.id}/Plan.md`;
    await api("POST", "/api/vault/move", { from: "shared/Plan.md", to: hers }, ana.token);
    expect((await went("shared/Idea.md", ana.token)).data).toEqual({ path: hers });
    for (const p of ["shared/Idea.md", "shared/Plan.md", "shared/Never there.md"]) expect((await went(p, ben.token)).data, p).toEqual({ path: null });
    // what a note of hers is called now is none of his business either, wherever it is
    await api("POST", "/api/vault/move", { from: hers, to: "shared/Plan again.md" }, ana.token);
    expect((await went(hers, ben.token)).status).toBe(403);
    expect((await went("shared/Idea.md", ben.token)).data).toEqual({ path: null });
    expect((await went("shared/Idea.md", ana.token)).data).toEqual({ path: "shared/Plan again.md" });
    expect((await went("shared/Plan again.md", ana.token)).data).toEqual({ path: null, here: true });
    await api("POST", "/api/vault/move", { from: "shared/Plan again.md", to: "shared/plan Again.md" }, ana.token);
    expect((await went("shared/Plan again.md", ana.token)).data).toMatchObject({ path: "shared/plan Again.md" });
    expect((await went("../outside", ana.token)).status).toBe(400);
    expect((await went("shared/Idea.md", "")).status).toBe(401);
  });
});
