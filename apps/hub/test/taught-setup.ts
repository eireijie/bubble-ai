import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createWispMcp } from "@bubble-ai/mcp/src/server.ts";
import { WispClient } from "@bubble-ai/sdk";
import type { TaskPlan } from "@bubble-ai/core";
import { buildHub } from "../src/app.ts";
import type { Hub } from "../src/hub.ts";

export const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);

export interface Person {
  id: string;
  api: WispClient;
  token: string;
}
export interface Helper {
  id: string;
  handle: string;
  api: WispClient;
  token: string;
}

/** A hub with an owner (Olive), the teacher (Tess, a member), another member (Mo), a guest (Gus) and two agents. */
export async function taughtHub() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-taught-"));
  const built = await buildHub({ dataDir: dir, setupCode: false });
  const hub: Hub = built.hub;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  const url = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  const post = async (p: string, body: object) => (await fetch(url + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json();
  const setup = await post("/api/setup", { email: "o@example.com", name: "Olive", password: "password123", features: "everything" });
  const olive = new WispClient({ url, token: setup.token });
  const ws = hub.store.firstWorkspace()!.id;
  const person = (token: string, id: string): Person => ({ id, token, api: new WispClient({ url, token }) });
  const owner = person(setup.token, setup.user.id);
  const join = async (name: string, email: string, role: "member" | "guest") => {
    const added = await olive.request<{ id: string }>("POST", "/api/members", { email, name, password: "password123", role });
    const token = (await post("/api/auth/login", { email, password: "password123" })).token;
    return person(token, added.id ?? hub.store.members(ws).find((m) => m.name === name)!.id);
  };
  const teacher = await join("Tess", "t@example.com", "member");
  const member = await join("Mo", "m@example.com", "member");
  const guest = await join("Gus", "g@example.com", "guest");
  const agent = async (handle: string, extra: object = {}): Promise<Helper> => {
    // answers anyone, so a member can ask it for things
    const a = await olive.request<{ id: string }>("POST", "/api/agents", { handle, name: handle[0].toUpperCase() + handle.slice(1), harness: "custom", greet: "later", settings: { respondTo: "anyone" }, ...extra });
    const token = (await olive.request<{ token: string }>("POST", `/api/agents/${a.id}/token`)).token;
    return { id: a.id, handle, token, api: new WispClient({ url, token }) };
  };
  const scout = await agent("scout");
  const nova = await agent("nova");

  /** A request the hub made for `messageId`, running as if its device took it. `api`: the agent's calls on it. */
  const running = (who: Helper, messageId: string) => {
    const row = hub.store.db.prepare("SELECT id FROM runs WHERE agent_id = ? AND trigger_message_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1").get(who.id, messageId) as { id: string } | undefined;
    if (!row) throw new Error(`no request for ${messageId}`);
    hub.store.setRunStatus(row.id, "running");
    return { id: row.id, api: new WispClient({ url, token: who.token, runId: row.id }) };
  };
  const finish = (runId: string, status: "done" | "failed" = "done", error?: string) => hub.store.setRunStatus(runId, status, error);
  /** What the agent reads with that request. */
  const prompt = async (runId: string) => {
    const run = hub.store.run(runId)!;
    const p = await hub.buildRunParts(run.agentId, run.channelId, run.threadId, run.triggerMessageId, run);
    return [p.system, p.context, p.prompt].join("\n");
  };
  const mcp = async (api: WispClient) => {
    const [a, b] = InMemoryTransport.createLinkedPair();
    await (await createWispMcp(api, { run: true })).connect(a);
    const client = new Client({ name: "test", version: "0" });
    await client.connect(b);
    return client;
  };
  const say = async (client: Client, name: string, args: object) => {
    const r = (await client.callTool({ name, arguments: args as Record<string, unknown> })) as { content: { text: string }[]; isError?: boolean };
    return { text: r.content.map((c) => c.text).join("\n"), isError: !!r.isError };
  };
  const upload = (who: Person, name = "step-1.jpg", bytes: Uint8Array = JPEG, headers: Record<string, string> = { "x-private": "1" }) =>
    who.api.request<{ id: string }>("POST", "/api/files", bytes, { "content-type": "application/octet-stream", "x-filename": name, "x-mime-type": "image/jpeg", ...headers });
  const code = (p: Promise<unknown>) => p.then(() => 200, (e: { status?: number }) => e.status ?? -1);
  /** The newest line a person or agent wrote in a thread (not Bubble AI's own notices). */
  const lastSaid = (channelId: string, threadId: string | null = null) => hub.store.messages(channelId, { threadId, limit: 50 }).filter((m) => m.author.id !== "system").at(-1)!;
  const clearGuard = () => (hub.guard as unknown as { runs: Map<string, number[]> }).runs.clear();
  const filePath = (fileId: string) => {
    const f = hub.store.file(fileId);
    return f ? path.join(dir, "files", f.sha256.slice(0, 2), f.sha256) : null;
  };
  const close = async () => {
    await built.app.close();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  };
  return { dir, hub, url, ws, owner, teacher, member, guest, scout, nova, agent, running, finish, prompt, mcp, say, upload, code, lastSaid, clearGuard, filePath, close };
}

export type TaughtHub = Awaited<ReturnType<typeof taughtHub>>;

/** Tess showing how to file expenses, on her own computer. */
export const recording = (over: Record<string, unknown> = {}) => ({
  name: "File expenses",
  on: { kind: "mine" },
  durationMs: 5000,
  steps: [
    { id: "a", at: 1000, kind: "click", on: { app: "Chrome", url: "https://expenses.example.com/new", role: "button", name: "New expense" } },
    { id: "b", at: 2000, kind: "fill", on: { app: "Chrome", role: "textbox", name: "Month" }, text: "December" },
    { id: "c", at: 3000, kind: "click", on: { app: "Chrome", role: "button", name: "Send report" }, important: true },
  ],
  ...over,
});

export const plan = (over: Partial<TaskPlan> = {}): Record<string, unknown> => ({
  name: "File expenses",
  description: "Send in the month's expenses",
  says: ["file my expenses"],
  inputs: [{ key: "month", label: "Month", usual: "last month", example: "December" }],
  steps: [
    { id: "p1", say: "Open a new expense", from: ["a"] },
    { id: "p2", say: "Fill in {{month}}", from: ["b"], check: "the total shows" },
    { id: "p3", say: "Send the report", from: ["c"], final: true },
  ],
  result: "a line in this chat",
  ...over,
});
