import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { buildHub } from "../src/app.ts";
import { issueToken } from "../src/auth.ts";
import type { Hub } from "../src/hub.ts";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 }); // git is slow on GitHub's Windows machines

/** Notes stay inside their folder, whoever asks for them and however: people, agents and a computer that syncs. */

const THEIRS = "# Elsewhere\n\nplatypus\n";
const run = promisify(execFile);
let tmp: string;
let other: string;
let base: string;
let hub: Hub;
let close: () => Promise<void>;
let ws: string;
let owner: string;
let ownerId: string;
let ana: string; // a member
let scout: string; // an agent

const abs = (p: string) => path.join(hub.vault(ws).root, p);
/** On Windows a link to a folder is a junction, which every account may make; one to a file takes extra rights. */
const linkDir = (to: string, at: string) => fs.symlinkSync(to, abs(at), "junction");
async function api(method: string, url: string, body: unknown, token: string) {
  const res = await fetch(base + url, {
    method,
    headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = Buffer.from(await res.arrayBuffer()).toString("latin1");
  return { status: res.status, text, data: (res.headers.get("content-type")?.includes("json") ? JSON.parse(text) : null) as any };
}
const q = encodeURIComponent;
const everyone = () => [owner, ana, scout];

/** Everything that can be done with a note by its name. */
const deeds: [string, (p: string) => [string, string, unknown]][] = [
  ["read", (p) => ["GET", `/api/vault/note?path=${q(p)}`, undefined]],
  ["save", (p) => ["PUT", "/api/vault/note", { path: p, content: "# Mine\n\nmine\n" }]],
  ["create", (p) => ["PUT", "/api/vault/note", { path: p, content: "# Mine\n\nmine\n", version: 0 }]],
  ["append", (p) => ["POST", "/api/vault/append", { path: p, text: "mine" }]],
  ["move", (p) => ["POST", "/api/vault/move", { from: p, to: "shared/taken.md" }]],
  ["move there", (p) => ["POST", "/api/vault/move", { from: "shared/Soup.md", to: p }]],
  ["mentions", (p) => ["GET", `/api/vault/mentions?path=${q(p)}`, undefined]],
  ["link", (p) => ["POST", "/api/vault/link-mention", { path: p, target: "shared/Soup.md" }]],
];
/** What only tells about notes: it may answer, but never with what's elsewhere. */
const askAll = (p: string, who: string) => Promise.all([
  `history?path=${q(p)}`,
  `blame?path=${q(p)}`,
  `moved?path=${q(p)}`,
  `at?path=${q(p)}&rev=HEAD`,
  `resolve?target=${q(p.split("/").pop()!)}`,
  "notes",
  "graph",
  "changes?limit=200",
  "search?q=platypus",
  "search?q=Elsewhere",
].map(async (what) => ({ url: what, ...(await api("GET", `/api/vault/${what}`, undefined, who)) })));

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "wisp-own-folder-"));
  other = path.join(tmp, "other");
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, "o.md"), THEIRS);
  delete process.env.BUBBLE_VAULT_DIR;
  const built = await buildHub({ dataDir: path.join(tmp, "data"), setupCode: false });
  hub = built.hub;
  hub.autoMemory.stop();
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  close = () => built.app.close();
  owner = (await api("POST", "/api/setup", { email: "me@example.com", name: "Me", password: "password123", features: "everything" }, "")).data.token;
  ownerId = (await api("GET", "/api/me", undefined, owner)).data.user.id;
  ws = hub.store.firstWorkspace()!.id;
  const { code } = (await api("POST", "/api/invites", { role: "member" }, owner)).data;
  ana = (await api("POST", "/api/invites/accept", { code, email: "ana@example.com", name: "Ana", password: "password123" }, "")).data.token;
  const { id } = (await api("POST", "/api/agents", { handle: "scout", name: "Scout", harness: "codex" }, owner)).data;
  scout = issueToken(hub.store.db, "agent", id, ws, "test");
});
afterAll(async () => {
  await close();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
beforeEach(async () => {
  expect((await api("PUT", "/api/vault/note", { path: "shared/Soup.md", content: "# Soup\n\nsoup\n" }, owner)).status).toBe(200);
});

describe("notes stay inside their folder", () => {
  it("for everybody, and whatever they do with a note", async () => {
    linkDir(other, "shared/dir");
    const names = ["shared/dir/o.md", "shared/dir/new.md", "shared/dir/more/new.md"];
    if (process.platform !== "win32") {
      fs.symlinkSync(path.join(other, "o.md"), abs("shared/x.md"));
      fs.symlinkSync(path.join(other, "none.md"), abs("shared/none.md"));
      names.push("shared/x.md", "shared/none.md");
    }
    for (const looked of [false, true]) {
      if (looked) await hub.vault(ws).syncFromDisk();
      for (const who of everyone())
        for (const p of names) {
          for (const [what, deed] of deeds) {
            const { status, text } = await api(...deed(p), who);
            expect([400, 403, 404, 409], `${what} ${p}`).toContain(status);
            expect(text).not.toContain("platypus");
          }
          for (const { url, status, text } of await askAll(p, who)) {
            expect(status, url).toBeLessThan(500);
            expect(text, url).not.toMatch(/platypus|"title":"Elsewhere"/);
          }
          expect((await api("GET", `/api/vault/moved?path=${q(p)}`, undefined, who)).data).toEqual({ path: null });
        }
      expect((await api("DELETE", `/api/vault/note?path=${q("shared/dir/o.md")}`, undefined, owner)).status).toBe(400);
      expect((await api("GET", "/api/memory/context?q=platypus", undefined, scout)).text).not.toContain("platypus");
      expect((await api("GET", "/api/export/vault.zip", undefined, owner)).text).not.toContain("platypus");
    }
    // in words somebody can do something with
    expect((await api("PUT", "/api/vault/note", { path: "shared/dir/o.md", content: "x" }, ana)).data.error).toMatch(/link to another place.*Keep the note itself in your notes folder/);
    expect(fs.readdirSync(other)).toEqual(["o.md"]);
    expect(fs.readFileSync(path.join(other, "o.md"), "utf8")).toBe(THEIRS);
    expect(fs.existsSync(abs("shared/taken.md"))).toBe(false);
    expect((await api("GET", "/api/vault/note?path=shared/Soup.md", undefined, ana)).data.content).toBe("# Soup\n\nsoup\n");
  });

  it("with a push from another computer too", async () => {
    linkDir(other, "shared/pushed");
    fs.appendFileSync(abs(".gitignore"), "shared/pushed\n");
    await hub.vault(ws).syncFromDisk();
    const { token } = (await api("POST", "/api/memory/tokens", { label: "Laptop" }, owner)).data;
    const laptop = path.join(tmp, "laptop");
    const git = (cwd: string, ...args: string[]) =>
      run("git", ["-c", "user.name=Laptop", "-c", "user.email=l@example.com", ...args], { cwd, env: { ...process.env, GIT_CONFIG_GLOBAL: process.platform === "win32" ? "/dev/null" : os.devNull, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" } }).then((r) => r.stdout + r.stderr, (e: { stderr: string }) => `failed: ${e.stderr}`);
    await git(tmp, "clone", "-q", base.replace("http://", `http://x:${token}@`) + "/git/vault.git", laptop);
    expect(await git(laptop, "log", "-p", "--all")).not.toContain("platypus");
    fs.mkdirSync(path.join(laptop, "shared/pushed"), { recursive: true });
    fs.writeFileSync(path.join(laptop, "shared/pushed/o.md"), "from the laptop\n");
    await git(laptop, "add", "-f", ".");
    await git(laptop, "commit", "-qm", "more");
    expect(await git(laptop, "push")).toMatch(/failed:[^]*behind a link/);
    expect(fs.readdirSync(other)).toEqual(["o.md"]);
    expect(fs.readFileSync(path.join(other, "o.md"), "utf8")).toBe(THEIRS);
    // without the link it goes in
    fs.rmSync(abs("shared/pushed"));
    expect(await git(laptop, "push")).not.toContain("failed:");
    expect((await api("GET", "/api/vault/note?path=shared/pushed/o.md", undefined, ana)).data.content).toBe("from the laptop\n");
  });
});

it("a note is as open as it is by its own name, also where a link leads to it", async () => {
  const diary = `people/${ownerId}/diary.md`;
  expect((await api("PUT", "/api/vault/note", { path: diary, content: "# Diary\n\nwombat, and Soup\n" }, owner)).status).toBe(200);
  for (const kind of ["members", "all_agents"]) expect((await api("PUT", "/api/access", { path: diary, subject: { kind }, level: "none" }, owner)).status).toBe(200);
  linkDir(abs(`people/${ownerId}`), "shared/me");
  const names = ["shared/me/diary.md"];
  if (process.platform !== "win32") {
    fs.symlinkSync(abs(diary), abs("shared/open.md"));
    names.push("shared/open.md");
  }
  for (const looked of [false, true]) {
    if (looked) await hub.vault(ws).syncFromDisk();
    for (const p of names) {
      for (const who of [ana, scout]) {
        for (const [what, deed] of deeds.filter(([what]) => what !== "move there")) expect((await api(...deed(p), who)).status, `${what} ${p}`).toBe(403);
        expect((await api("DELETE", `/api/vault/note?path=${q(p)}`, undefined, who)).status).toBe(403);
        for (const { url, text } of await askAll(p, who)) expect(text, url).not.toMatch(/wombat|Diary/);
        expect((await api("GET", "/api/vault/search?q=wombat", undefined, who)).data).toEqual([]);
      }
      // whoever may read it gets the note itself, by its own name
      expect((await api("GET", `/api/vault/note?path=${q(p)}`, undefined, owner)).data).toMatchObject({ path: diary, content: "# Diary\n\nwombat, and Soup\n" });
    }
  }
});
