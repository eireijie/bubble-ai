import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildHub } from "../src/app.ts";
import type { Hub } from "../src/hub.ts";

let dir: string;
let base: string;
let hub: Hub;
let close: () => Promise<void>;
let owner: string;

async function api<T = any>(method: string, url: string, body?: unknown, token: string | null = owner): Promise<{ status: number; data: T }> {
  const res = await fetch(base + url, {
    method,
    headers: { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/150.0 Safari/537.36", ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, data: (text ? JSON.parse(text) : null) as T };
}
const start = async () => {
  const s = (await api("POST", "/api/auth/device", {}, null)).data;
  return { ...s, scan: new URL(s.link).searchParams.get("s")! } as { id: string; secret: string; code: string; link: string; scan: string };
};
const status = (s: { id: string }, secret: string) => api("POST", `/api/auth/device/${s.id}/status`, { secret }, null);

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "wisp-device-signin-"));
  const built = await buildHub({ dataDir: dir, setupCode: false });
  hub = built.hub;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  close = () => built.app.close();
  owner = (await api("POST", "/api/setup", { email: "me@example.com", name: "Alex", password: "password123", features: "everything", workspaceName: "Lab" }, null)).data.token;
});
afterAll(async () => {
  await close();
  await fs.rm(dir, { recursive: true, force: true });
});

describe("signing in with your phone", () => {
  it("signs the new screen in once a signed-in person says yes, and only once", async () => {
    const s = await start();
    expect(s.code).toMatch(/^\d{6}$/);
    expect((await status(s, s.secret)).data).toEqual({ state: "waiting" });
    const look = (await api("POST", `/api/auth/device/${s.id}/look`, { scan: s.scan })).data;
    expect(look).toMatchObject({ device: "Chrome on Mac", code: s.code });
    expect((await api("POST", `/api/auth/device/${s.id}/approve`, { scan: s.scan })).status).toBe(200);
    const done = (await status(s, s.secret)).data;
    expect(done.state).toBe("approved");
    expect((await api("GET", "/api/me", undefined, done.token)).data).toMatchObject({ kind: "user", user: { email: "me@example.com" } });
    expect((await status(s, s.secret)).status).toBe(404);
  });

  it("a photo of the code gets nothing", async () => {
    const s = await start();
    expect(s.link).not.toContain(s.secret);
    // what's in the code neither collects the sign-in nor says yes without being signed in
    expect((await status(s, s.scan)).status).toBe(404);
    expect((await api("POST", `/api/auth/device/${s.id}/approve`, { scan: s.scan }, null)).status).toBe(401);
    // and the new screen can't say yes for itself
    expect((await api("POST", `/api/auth/device/${s.id}/approve`, { scan: s.secret })).status).toBe(404);
    expect((await status(s, s.secret)).data).toEqual({ state: "waiting" });
  });

  it("no means no", async () => {
    const s = await start();
    expect((await api("POST", `/api/auth/device/${s.id}/deny`, { scan: s.scan })).status).toBe(200);
    expect((await api("POST", `/api/auth/device/${s.id}/approve`, { scan: s.scan })).status).toBe(404);
    expect((await status(s, s.secret)).data).toEqual({ state: "denied" });
  });

  it("an agent can't say yes", async () => {
    const s = await start();
    const { issueToken } = await import("../src/auth.ts");
    const ws = hub.store.firstWorkspace()!;
    const agent = hub.store.createAgent({ workspaceId: ws.id, handle: "scout", name: "Scout", harness: "claude-code" } as never);
    const token = issueToken(hub.store.db, "agent", agent.id, ws.id);
    expect((await api("POST", `/api/auth/device/${s.id}/approve`, { scan: s.scan }, token)).status).toBe(403);
  });

  it("a yes from someone removed since then doesn't count", async () => {
    await api("POST", "/api/members", { email: "sam@example.com", name: "Sam", password: "password456" });
    const sam = (await api("POST", "/api/auth/login", { email: "sam@example.com", password: "password456" }, null)).data.token;
    const s = await start();
    expect((await api("POST", `/api/auth/device/${s.id}/approve`, { scan: s.scan }, sam)).status).toBe(200);
    const samId = (await api("GET", "/api/members")).data.find((m: { email: string }) => m.email === "sam@example.com").id;
    await api("DELETE", `/api/members/${samId}`);
    expect((await status(s, s.secret)).data).toEqual({ state: "denied" });
  });

  it("asking over and over only drops your own oldest", async () => {
    const first = await start();
    for (let i = 0; i < 10; i++) await start();
    expect((await status(first, first.secret)).status).toBe(404);
  });
});
