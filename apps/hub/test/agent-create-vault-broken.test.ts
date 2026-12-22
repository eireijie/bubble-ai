import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildHub } from "../src/app.ts";

vi.setConfig({ testTimeout: 30_000 });

let dir: string;
let url: string;
let close: () => Promise<void>;
let token: string;

const call = async (method: string, p: string, body?: unknown) => {
  const res = await fetch(url + p, { method, headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: res.status, json: await res.json() };
};

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-vaultbroken-"));
  const built = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  url = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  close = () => built.app.close();
  const setup = await (await fetch(url + "/api/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "me@example.com", name: "Me", password: "password123", features: "everything" }) })).json();
  token = setup.token;
});

afterAll(async () => {
  await close();
  await fs.rm(dir, { recursive: true, force: true });
});

describe("making an agent when the memory folder can't save", () => {
  it("still makes it and says so, so the next try isn't refused as a taken handle", async () => {
    // what a temp-folder cleaner does: the .git folder stays, its HEAD goes, and git stops counting it as a repository
    const gitDirs = [];
    for await (const f of fs.glob(path.join(dir, "hub", "**", ".git", "HEAD"))) gitDirs.push(f);
    expect(gitDirs.length).toBeGreaterThan(0);
    for (const f of gitDirs) await fs.rm(f);

    const made = await call("POST", "/api/agents", { handle: "perry", name: "Perry", harness: "custom" });
    expect(made.status).toBeLessThan(300);
    expect(made.json.handle).toBe("perry");
    const list = await call("GET", "/api/agents");
    expect((Array.isArray(list.json) ? list.json : list.json.agents).map((a: { handle: string }) => a.handle)).toContain("perry");
  });
});
