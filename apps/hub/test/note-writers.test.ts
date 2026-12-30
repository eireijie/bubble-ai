import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildHub } from "../src/app.ts";

/** Agents and people writing the same note: whoever saves last doesn't take the others' words out. */

let dir: string;
let url: string;
let close: () => Promise<void>;
let me: string;
let scout: string;
let piper: string;

const call = async (method: string, at: string, body?: unknown, token = me) => {
  const res = await fetch(url + at, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: (await res.json()) as any };
};
const read = async (p: string, token = me) => (await call("GET", `/api/vault/note?path=${encodeURIComponent(p)}`, undefined, token)).data;
const write = (p: string, content: string, token = me, more = {}) => call("PUT", "/api/vault/note", { path: p, content, ...more }, token);
const add = (p: string, text: string, token = me) => call("POST", "/api/vault/append", { path: p, text }, token);

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "wisp-writers-"));
  const built = await buildHub({ dataDir: dir, setupCode: false });
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  url = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  close = () => built.app.close();
  me = (await call("POST", "/api/setup", { email: "me@example.com", name: "Me", password: "password123", features: "everything" }, "")).data.token;
  const agent = async (handle: string) => (await call("POST", `/api/agents/${(await call("POST", "/api/agents", { handle, name: handle, harness: "custom" })).data.id}/token`, {})).data.token as string;
  scout = await agent("scout");
  piper = await agent("piper");
});
afterAll(async () => {
  await close();
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe("an agent rewriting a whole note", () => {
  it("can't drop what was written since it read it, and is told what to do", async () => {
    const p = "shared/Trip.md";
    await write(p, "# Trip\n\nFly on Friday.\n");
    const old = (await read(p, scout)).content as string;
    await write(p, "# Trip\n\nFly on Friday.\n\nHotel is booked, ask for Mara.\n");
    const r = await write(p, `${old}\nPack the charger.\n`, scout);
    expect(r.status).toBe(409);
    expect(r.data.error).toMatch(/memory_read it again/);
    expect((await read(p)).content).toContain("ask for Mara");
    // read again, and both are in
    const now = (await read(p, scout)).content as string;
    expect((await write(p, `${now}\nPack the charger.\n`, scout)).status).toBe(200);
    expect((await read(p)).content).toMatch(/ask for Mara[\s\S]*Pack the charger/);
  });

  it("goes on writing its own note, and one it never read, as before", async () => {
    const p = "shared/Status.md";
    for (const text of ["one", "two", "three"]) expect((await write(p, `# Status\n\n${text} [[Trip]]\n`, scout)).status, text).toBe(200);
    expect((await write(p, "# Status\n\nfour [[Trip]]\n", piper)).status).toBe(200);
    // scout wrote "three" and never saw "four"
    expect((await write(p, "# Status\n\nfive [[Trip]]\n", scout)).status).toBe(409);
  });

  it("isn't stopped by a save that changed nothing", async () => {
    const p = "shared/Same.md";
    await write(p, "# Same\n\nx [[Trip]]\n");
    await read(p, scout);
    await write(p, "# Same\n\nx [[Trip]]\n");
    expect((await write(p, "# Same\n\ny [[Trip]]\n", scout)).status).toBe(200);
  });

  it("is told once that a note was deleted, before it writes it anew", async () => {
    const p = "shared/Gone.md";
    await write(p, "# Gone\n\nx [[Trip]]\n");
    await read(p, scout);
    await call("DELETE", `/api/vault/note?path=${encodeURIComponent(p)}`);
    const r = await write(p, "# Gone\n\nback [[Trip]]\n", scout);
    expect([r.status, r.data.error]).toEqual([404, expect.stringMatching(/moved or deleted since you read it.*memory_write it again/)]);
    expect((await write(p, "# Gone\n\nback [[Trip]]\n", scout)).status).toBe(200);
    // one it hadn't read is simply made
    await call("DELETE", `/api/vault/note?path=${encodeURIComponent(p)}`);
    expect((await write(p, "# Gone\n\nback again [[Trip]]\n", piper)).status).toBe(200);
  });
});

describe("several adding to one note at the same moment", { timeout: 60_000 }, () => {
  it("each line is there once", async () => {
    const p = "shared/Log.md";
    const lines = Array.from({ length: 24 }, (_, i) => `line ${i}.`);
    // the first of them make the note, all at once
    const all = await Promise.all(lines.map((l, i) => add(p, l, [scout, piper, me][i % 3])));
    expect(all.map((r) => r.status)).toEqual(lines.map(() => 200));
    const text = (await read(p)).content as string;
    for (const l of lines) expect(text.split(l).length - 1, l).toBe(1);
  });
});
