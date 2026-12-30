import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { WispClient } from "@bubble-ai/sdk";
import { buildHub } from "../src/app.ts";
import { closeOldTaughtPictures, dropUnsentPictures } from "../src/taught-pictures.ts";
import type { Hub } from "../src/hub.ts";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

/** Pictures of a person's screen taken while they teach are theirs, the agent's and the owner's: nobody else can list or open them. */
let dir: string;
let hub: Hub;
let close: () => Promise<void>;
let url: string;
let ws: string;
const who: Record<"owner" | "teacher" | "member" | "guest", WispClient> = {} as never;
let agent: { id: string; api: WispClient };
let otherAgent: { id: string; api: WispClient };

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
const code = (p: Promise<unknown>) => p.then(() => 200, (e: { status?: number }) => e.status ?? -1);
const opens = (c: WispClient, id: string) => code(c.downloadFile(id));
const lists = async (c: WispClient, id: string) => (await c.request<{ id: string }[]>("GET", "/api/files")).some((f) => f.id === id);
const upload = (c: WispClient, name: string, headers: Record<string, string> = {}) =>
  c.request<{ id: string }>("POST", "/api/files", JPEG, { "content-type": "application/octet-stream", "x-filename": name, "x-mime-type": "image/jpeg", ...headers });
const teach = (steps: object[]) => who.teacher.request("POST", "/api/routines/teach", { agentId: agent.id, name: "File expenses", steps, durationMs: 1000 });

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-taught-pictures-"));
  const built = await buildHub({ dataDir: dir, setupCode: false });
  hub = built.hub;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  close = () => built.app.close();
  url = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  const post = async (p: string, body: object) => (await fetch(url + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json();
  who.owner = new WispClient({ url, token: (await post("/api/setup", { email: "o@example.com", name: "Olive", password: "password123", features: "everything" })).token });
  ws = hub.store.firstWorkspace()!.id;
  for (const [key, role] of [["teacher", "member"], ["member", "member"], ["guest", "guest"]] as const) {
    await who.owner.request("POST", "/api/members", { email: `${key}@example.com`, name: key, password: "password123", role });
    who[key] = new WispClient({ url, token: (await post("/api/auth/login", { email: `${key}@example.com`, password: "password123" })).token });
  }
  const make = async (handle: string) => {
    const a = await who.owner.request("POST", "/api/agents", { handle, name: handle, harness: "custom", greet: "later", settings: { respondTo: "anyone" } });
    return { id: a.id as string, api: new WispClient({ url, token: (await who.owner.request("POST", `/api/agents/${a.id}/token`)).token }) };
  };
  agent = await make("scout");
  otherAgent = await make("nova");
});

afterAll(async () => {
  await close();
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe("pictures taken while teaching", () => {
  it("are only their uploader's until the task is handed over", async () => {
    const f = await upload(who.teacher, "step-1.jpg", { "x-private": "1" });
    expect(await opens(who.teacher, f.id)).toBe(200);
    for (const c of [who.owner, who.member, who.guest, agent.api, otherAgent.api]) expect(await opens(c, f.id)).toBe(404);
    for (const c of Object.values(who)) expect(await lists(c, f.id)).toBe(false);
  });

  it("then open for the teacher, the agent and the owner, and still aren't in anyone's list", async () => {
    // an app from before sends them with no chat and no mark at all
    const f = await upload(who.teacher, "step-1.jpg");
    await teach([{ at: 0, kind: "click", x: 1, y: 1, imageFileId: f.id }]);
    for (const c of [who.teacher, who.owner, agent.api]) expect(await opens(c, f.id)).toBe(200);
    for (const c of [who.member, who.guest, otherAgent.api]) expect(await opens(c, f.id)).toBe(404);
    for (const c of [...Object.values(who), agent.api]) expect(await lists(c, f.id)).toBe(false);
  });

  it("have to be the teacher's own pictures", async () => {
    const theirs = await upload(who.member, "step-1.jpg");
    await expect(teach([{ at: 0, kind: "click", x: 1, y: 1, imageFileId: theirs.id }])).rejects.toThrow(/picture/i);
    // and taking it over didn't happen on the way
    expect(await opens(who.member, theirs.id)).toBe(200);
    expect(await opens(agent.api, theirs.id)).toBe(404);
  });
});

describe("pictures from before", () => {
  it("are closed once: the ones a recording names go to its chat, ones nobody used to whoever uploaded them", async () => {
    const teacherId = hub.store.members(ws).find((m) => m.name === "teacher")!.id;
    const [used, left, mine, posted] = [await upload(who.teacher, "step-1.jpg"), await upload(who.teacher, "step-2.jpg"), await upload(who.teacher, "holiday.jpg"), await upload(who.teacher, "step-3.jpg")];
    await hub.vault(ws).write(`agents/${agent.id}/lessons/old.md`, `# Recording: Old\n\n## Steps\n1. [0:01] clicked at (4, 8) (screen before: file ${used.id})\n`, { name: "t", email: "t@x" }, "rec");
    const room = hub.store.dmChannel(ws, teacherId, otherAgent.id);
    hub.postMessage({ channelId: room.id, author: { kind: "user", id: teacherId }, body: "look", parts: [{ type: "file", fileId: posted.id, name: "step-3.jpg" }], route: false });
    hub.store.setSetting(ws, "files.taughtClosed", null);
    await closeOldTaughtPictures(hub);
    for (const c of [who.teacher, who.owner, agent.api]) expect(await opens(c, used.id)).toBe(200);
    for (const c of [who.member, who.guest, otherAgent.api]) expect(await opens(c, used.id)).toBe(404);
    expect(await opens(who.teacher, left.id)).toBe(200);
    for (const c of [who.owner, who.guest, agent.api]) expect(await opens(c, left.id)).toBe(404);
    // anything else keeps working as it did: another picture, and one that was posted somewhere
    expect(await opens(who.teacher, mine.id)).toBe(200);
    expect(await opens(who.owner, mine.id)).toBe(200);
    expect(await opens(otherAgent.api, posted.id)).toBe(200);
  });
});

describe("a recording that was never sent", () => {
  it("leaves no pictures behind: a day later they're gone, and nothing that's used or anyone else's upload is", async () => {
    // as the server does when it starts: from now on
    dropUnsentPictures(hub, path.join(dir, "files"));
    const files = path.join(dir, "files");
    const JPEGS = (n: number) => new Uint8Array([0xff, 0xd8, n, 0xff, 0xd9]);
    const up = (name: string, n: number, headers: Record<string, string> = { "x-private": "1" }) =>
      who.teacher.request<{ id: string }>("POST", "/api/files", JPEGS(n), { "content-type": "application/octet-stream", "x-filename": name, "x-mime-type": "image/jpeg", ...headers });
    const [left, sent, plain, photo] = [await up("step-1.jpg", 1), await up("step-2.jpg", 2), await up("step-3.jpg", 3, {}), await up("holiday.jpg", 4)];
    await teach([{ at: 0, kind: "click", x: 1, y: 1, imageFileId: sent.id }]);
    const bytes = (id: string) => ((sha) => path.join(files, sha.slice(0, 2), sha))(hub.store.file(id)!.sha256);
    const where = bytes(left.id);
    await fs.access(where);
    const day = 24 * 60 * 60_000;
    dropUnsentPictures(hub, files, Date.now() + day - 60_000);
    expect(hub.store.file(left.id)).toBeDefined();
    // not while old recordings that may name them haven't all been read
    hub.store.setSetting(ws, "files.taughtClosed", null);
    dropUnsentPictures(hub, files, Date.now() + day + 60_000);
    expect(hub.store.file(left.id)).toBeDefined();
    hub.store.setSetting(ws, "files.taughtClosed", "1");
    // nor one from before this was here: that isn't cleared behind anyone's back
    const since = hub.store.setting(ws, "files.unsentSince")!;
    hub.store.setSetting(ws, "files.unsentSince", new Date(Date.now() + 1000).toISOString());
    dropUnsentPictures(hub, files, Date.now() + day + 60_000);
    expect(hub.store.file(left.id)).toBeDefined();
    hub.store.setSetting(ws, "files.unsentSince", since);
    dropUnsentPictures(hub, files, Date.now() + day + 60_000);
    expect(hub.store.file(left.id)).toBeUndefined();
    await expect(fs.access(where)).rejects.toThrow();
    for (const f of [sent, plain, photo]) {
      expect(hub.store.file(f.id)).toBeDefined();
      await fs.access(bytes(f.id));
    }
  });
});

describe("a private chat that's deleted", () => {
  it("doesn't hand its files to everyone", async () => {
    const teacherId = hub.store.members(ws).find((m) => m.name === "teacher")!.id;
    const room = hub.store.createChannel(ws, "plans", "channel", "");
    hub.store.updateChannel(room.id, { private: true });
    hub.store.addChannelMember(room.id, { kind: "user", id: teacherId });
    const f = await upload(who.teacher, "plans.jpg", { "x-channel-id": room.id });
    expect(await opens(who.guest, f.id)).toBe(404);
    hub.store.deleteChannel(room.id);
    expect(await opens(who.teacher, f.id)).toBe(200);
    for (const c of [who.member, who.guest]) {
      expect(await opens(c, f.id)).toBe(404);
      expect(await lists(c, f.id)).toBe(false);
    }
  });
});

describe("files given with a task", () => {
  it("belong to the chat the task is in", async () => {
    const f = await upload(who.teacher, "brief.jpg");
    await who.teacher.request("POST", "/api/tasks", { to: agent.id, title: "Look at this", brief: "", fileIds: [f.id] });
    for (const c of [who.teacher, agent.api]) expect(await opens(c, f.id)).toBe(200);
    expect(await opens(who.guest, f.id)).toBe(404);
  });
});
