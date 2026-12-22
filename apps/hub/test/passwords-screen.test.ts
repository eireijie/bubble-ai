import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildHub } from "../src/app.ts";
import { issueToken } from "../src/auth.ts";
import type { Hub } from "../src/hub.ts";

/** What the Passwords screen and the sign-in pages ask of the hub beyond vault-items: "No", and why a code stopped working. */

let dir: string;
let base: string;
let hub: Hub;
let close: () => Promise<void>;
let owner: string;
let member: string;
let guest: string;
let agentId: string;
let agent: string;
let ws: string;

async function api<T = any>(method: string, url: string, body?: unknown, token: string | null = owner): Promise<{ status: number; data: T }> {
  const res = await fetch(base + url, {
    method,
    headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, data: (text ? JSON.parse(text) : null) as T };
}

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "wisp-passwords-screen-"));
  const built = await buildHub({ dataDir: dir, setupCode: false });
  hub = built.hub;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  close = () => built.app.close();
  owner = (await api("POST", "/api/setup", { email: "me@example.com", name: "Alex", password: "password123", features: "everything", workspaceName: "Lab" }, null)).data.token;
  ws = hub.store.firstWorkspace()!.id;
  const join = async (role: "member" | "guest") => {
    await api("POST", "/api/members", { email: `${role}@example.com`, name: role, password: "password123", role });
    return (await api("POST", "/api/auth/login", { email: `${role}@example.com`, password: "password123" }, null)).data.token as string;
  };
  member = await join("member");
  guest = await join("guest");
  agentId = hub.store.createAgent({ workspaceId: ws, handle: "scout", name: "Scout", harness: "claude-code" } as never).id;
  agent = issueToken(hub.store.db, "agent", agentId, ws);
});
afterAll(async () => {
  await close();
  await fs.rm(dir, { recursive: true, force: true });
});

const add = async (body: object) => (await api("POST", "/api/vault/items", body)).data as { id: string };
const login = (name: string, site: string) => add({ type: "login", name, site, username: "orders@example.com", password: "s3cret-pass-1" });
const block = (ref: string, token = owner, on = true) => api(on ? "PUT" : "DELETE", `/api/vault/blocks/${encodeURIComponent(ref)}/${agentId}`, undefined, token);
const item = async (id: string) => ((await api("GET", "/api/vault/items")).data.items as { id: string; grants: { agentId: string }[]; blocked: string[] }[]).find((i) => i.id === id)!;

describe("\"No\" for one agent", () => {
  it("only an owner says it", async () => {
    const it1 = await login("Mill", "mill.example.com");
    expect((await block(`vault:${it1.id}`, member)).status).toBe(403);
    expect((await block(`vault:${it1.id}`, guest)).status).toBe(403);
    expect((await block(`vault:${it1.id}`, agent)).status).toBe(403);
    expect((await api("PUT", `/api/vault/blocks/vault:${it1.id}/${agentId}`, undefined, null)).status).toBe(401);
    expect((await item(it1.id)).blocked).toEqual([]);
  });

  it("takes a grant away, hides the item, and refuses without putting up a card", async () => {
    const it2 = await add({ type: "note", name: "Alarm code", body: "4821" });
    await api("PUT", `/api/vault/grants/vault:${it2.id}/${agentId}`);
    expect((await api("POST", "/api/vault/read", { item: "Alarm code" }, agent)).status).toBe(200);
    expect((await block(`vault:${it2.id}`)).status).toBe(200);
    expect(await item(it2.id)).toMatchObject({ grants: [], blocked: [agentId] });
    expect((await api("GET", "/api/vault/mine", undefined, agent)).data.map((l: { name: string }) => l.name)).not.toContain("Alarm code");
    const refused = await api("POST", "/api/vault/read", { item: "Alarm code" }, agent);
    expect(refused.status).toBe(403);
    expect(refused.data.error).toContain("don't ask for it");
    expect(refused.data.error).not.toContain("4821");
    expect((hub.store.db.prepare("SELECT COUNT(*) AS n FROM approvals WHERE agent_id = ?").get(agentId) as { n: number }).n).toBe(0);
  });

  it("back to asking takes it away again, and a yes clears it", async () => {
    const it3 = await login("Dairy", "dairy.example.com");
    await block(`vault:${it3.id}`);
    await block(`vault:${it3.id}`, owner, false);
    expect((await item(it3.id)).blocked).toEqual([]);
    await block(`vault:${it3.id}`);
    await api("PUT", `/api/vault/grants/vault:${it3.id}/${agentId}`);
    expect(await item(it3.id)).toMatchObject({ blocked: [], grants: [{ agentId }] });
  });

  it("isn't for things that aren't there", async () => {
    expect((await block("vault:nope")).status).toBe(404);
    expect((await block("skill:anything")).status).toBe(404);
  });

  it("goes when the item does", async () => {
    const it4 = await login("Gone", "gone.example.com");
    await block(`vault:${it4.id}`);
    await api("DELETE", `/api/vault/items/${it4.id}`);
    expect((hub.store.db.prepare("SELECT COUNT(*) AS n FROM vault_blocks WHERE item_ref = ?").get(`vault:${it4.id}`) as { n: number }).n).toBe(0);
  });
});

describe("a phone-code key that isn't one", () => {
  it("is turned down plainly, without repeating it", async () => {
    const it5 = await login("Shop", "shop.example.com");
    for (const totp of ["otpauth://totp/x?issuer=y", "otpauth://[", "not base32 !!"]) {
      const r = await api("PATCH", `/api/vault/items/${it5.id}`, { totp });
      expect(r.status, totp).toBe(400);
      expect(r.data.error).toBe("that one-time-code secret isn't valid (it's the base32 text, or an otpauth:// link)");
    }
  });
});

describe("why a phone sign-in code stopped working", () => {
  const start = async () => {
    const s = (await api("POST", "/api/auth/device", {}, null)).data;
    return { ...s, scan: new URL(s.link).searchParams.get("s")! } as { id: string; secret: string; scan: string };
  };
  const look = async (s: { id: string }, scan: string) => (await api("POST", `/api/auth/device/${s.id}/look`, { scan })).data.error as string;

  it("says wrong, turned down and used apart", async () => {
    const a = await start();
    expect(await look(a, "nonsense")).toContain("isn't right");
    await api("POST", `/api/auth/device/${a.id}/deny`, { scan: a.scan });
    expect(await look(a, a.scan)).toContain("turned down");
    await api("POST", `/api/auth/device/${a.id}/status`, { secret: a.secret }, null);
    expect(await look(a, a.scan)).toContain("turned down");

    const b = await start();
    await api("POST", `/api/auth/device/${b.id}/approve`, { scan: b.scan });
    expect(await look(b, b.scan)).toContain("already used");
    await api("POST", `/api/auth/device/${b.id}/status`, { secret: b.secret }, null);
    expect(await look(b, b.scan)).toContain("already used");
    // and only to whoever holds the code itself
    expect(await look(b, "nonsense")).toContain("isn't right");
  });
});
