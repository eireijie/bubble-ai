import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildHub } from "../src/app.ts";

let dir: string;
let url: string;
let token: string;
let close: () => Promise<void>;

const call = async (method: string, at: string, body?: unknown) => {
  const res = await fetch(url + at, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: (await res.json()) as any };
};
const put = (p: string, content: string, more: { version?: number; message?: string } = {}) => call("PUT", "/api/vault/note", { path: p, content, ...more });
const get = async (p: string) => (await call("GET", `/api/vault/note?path=${encodeURIComponent(p)}`)).data;

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "wisp-overwrite-"));
  const built = await buildHub({ dataDir: dir, setupCode: false });
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  url = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  close = () => built.app.close();
  token = (await call("POST", "/api/setup", { email: "me@example.com", name: "Me", password: "password123" })).data.token;
});
afterAll(async () => {
  await close();
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe("making a note never replaces one", () => {
  it("refuses a new note where one is, in any casing, and says which", async () => {
    await put("shared/Plans.md", "# Plans\nOpen on Monday.\n");
    for (const p of ["shared/Plans.md", "shared/plans.md"]) {
      const r = await put(p, "# Plans\n\n", { version: 0 });
      expect(r).toMatchObject({ status: 409, data: { error: "There's already a note called Plans in this folder.", details: "shared/Plans.md" } });
    }
    expect((await get("shared/Plans.md")).content).toBe("# Plans\nOpen on Monday.\n");
  });

  it("protects it from the iPhone app and older pages too, which only say so in the message", async () => {
    expect((await put("shared/Plans.md", "# Plans\n\n", { message: "Create shared/Plans.md" })).status).toBe(409);
    expect((await put("shared/Other.md", "# Other\n\n", { message: "Create shared/Other.md" })).status).toBe(200);
  });
});

describe("saving a note that changed meanwhile", () => {
  it("refuses a save that started from an older version, and takes one from the newest", async () => {
    const made = (await put("shared/Menu.md", "Soup\n", { version: 0 })).data;
    // the page compares both with what it reads later
    expect(await get("shared/Menu.md")).toMatchObject({ version: made.version, updatedAt: made.updatedAt });
    const theirs = (await put("shared/Menu.md", "Soup\n\nBread\n", { version: made.version })).data;
    expect(await put("shared/Menu.md", "Stew\n", { version: made.version })).toMatchObject({ status: 409, data: { error: "This note changed since you opened it, so yours wasn't saved. Copy your words, open the note again and add them." } });
    expect((await get("shared/Menu.md")).content).toBe("Soup\n\nBread\n");
    expect((await put("shared/Menu.md", "Stew\n\nBread\n", { version: theirs.version })).status).toBe(200);
  });

  it("sees a change made to the file on disk", async () => {
    await put("shared/Disk.md", "one\n");
    const { version } = await get("shared/Disk.md");
    const vault = (await call("GET", "/api/memory/storage")).data;
    await fs.writeFile(path.join(vault.path, "shared/Disk.md"), "one\n\nfrom Obsidian\n");
    expect((await put("shared/Disk.md", "two\n", { version })).status).toBe(409);
  });

  it("doesn't bring back a note that was deleted or moved meanwhile", async () => {
    const at = (await put("trips/Rome.md", "a\n", { version: 0 })).data.version;
    await call("POST", "/api/vault/move", { from: "trips/Rome.md", to: "shared/Rome.md" });
    const late = await put("trips/Rome.md", "a b\n", { version: at });
    expect([late.status, late.data.error]).toEqual([404, expect.stringMatching(/moved or deleted since you opened it/)]);
    await call("DELETE", "/api/vault/note?path=shared%2FRome.md");
    expect((await put("shared/Rome.md", "a b\n", { version: at })).status).toBe(404);
    // adding a line to one that's gone makes it anew, as before
    expect((await call("POST", "/api/vault/append", { path: "shared/Rome.md", text: "c" })).status).toBe(200);
    expect((await get("shared/Rome.md")).content).toBe("c\n");
    const vault = (await call("GET", "/api/memory/storage")).data;
    await expect(fs.access(path.join(vault.path, "trips/Rome.md"))).rejects.toThrow();
  });

  it("saves as before when no version is named", async () => {
    await put("shared/Old.md", "a\n");
    expect((await put("shared/Old.md", "b\n")).status).toBe(200);
    expect((await get("shared/Old.md")).content).toBe("b\n");
  });
});
