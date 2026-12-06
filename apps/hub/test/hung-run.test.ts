import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import type { HarnessAdapter } from "@bubble-ai/adapters";
import { NodeDaemon } from "../../node/src/daemon.ts";
import { buildHub } from "../src/app.ts";
import type { Hub } from "../src/hub.ts";

/**
 * A harness that hangs must not block its agent forever, nor anyone else's: a run with no output for a while
 * is cancelled, its queue moves on, and the chat says it stopped responding. A device that stays offline
 * has its still-running runs ended too.
 */

let dir: string;
let base: string;
let token = "";
let hub: Hub;
let close: () => Promise<void>;
let daemon: NodeDaemon;
let nodeId = "";
const env0 = { stall: process.env.BUBBLE_RUN_STALL_MS, off: process.env.BUBBLE_OFFLINE_FAIL_MS };

const api = async (method: string, url: string, body?: unknown) => {
  const r = await fetch(base + url, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return (await r.json()) as any;
};
const waitFor = async <T,>(fn: () => Promise<T | undefined> | T | undefined, ms = 8000): Promise<T> => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("timed out");
};

/** hangs forever on a prompt that says "hang", and ignores the abort like a wedged process would; answers anything else */
const stub: HarnessAdapter = {
  id: "codex",
  label: "Codex",
  binary: "node",
  async run(input) {
    const last = input.prompt.trim().split("\n").pop() ?? "";
    if (last.includes("hang")) return new Promise(() => {});
    return { finalText: `answered: ${last.slice(0, 60)}`, sessionId: null };
  },
};

beforeAll(async () => {
  process.env.BUBBLE_RUN_STALL_MS = "400";
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-hung-"));
  const built = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
  hub = built.hub;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  close = () => built.app.close();
  token = (await api("POST", "/api/setup", { email: "me@example.com", name: "Me", password: "password123", features: "everything" })).token;
  const n = await api("POST", "/api/nodes", { name: "box" });
  nodeId = n.node.id;
  for (const handle of ["harvey", "nova"]) await api("POST", "/api/agents", { handle, name: handle[0].toUpperCase() + handle.slice(1), harness: "codex", nodeId });
  daemon = new NodeDaemon({ hub: base, token: n.token, name: "box", dir: path.join(dir, "node") }, () => {}, { codex: stub });
  void daemon.start();
  await waitFor(async () => (await api("GET", "/api/agents")).find((a: any) => a.handle === "harvey" && a.status === "online"));
});

afterAll(async () => {
  await daemon.stop().catch(() => {});
  await close();
  for (const [k, v] of [["BUBBLE_RUN_STALL_MS", env0.stall], ["BUBBLE_OFFLINE_FAIL_MS", env0.off]] as const) v === undefined ? delete process.env[k] : (process.env[k] = v);
  await fs.rm(dir, { recursive: true, force: true });
});

const dmOf = async (handle: string) => {
  const agent = (await api("GET", "/api/agents")).find((a: any) => a.handle === handle);
  const dm = await api("POST", `/api/dm/${agent.id}`);
  return { agent, ch: (dm?.id ?? dm?.channel?.id) as string };
};
const texts = async (ch: string) => ((await api("GET", `/api/channels/${ch}/messages`)).messages as any[]).map((m) => `${m.author.id}|${m.body}|${(m.parts ?? []).map((p: any) => p.text ?? p.type).join(" ")}`);
const say = (ch: string, body: string) => api("POST", `/api/channels/${ch}/messages`, { body });

describe("a hung harness", () => {
  it("is stopped with a plain message, the agent answers again, and other agents never notice", async () => {
    const harvey = await dmOf("harvey");
    const nova = await dmOf("nova");
    await say(harvey.ch, "please hang");
    // the other agent keeps working while harvey's harness hangs
    await say(nova.ch, "hello nova");
    await waitFor(async () => (await texts(nova.ch)).find((t) => t.includes("answered: hello nova")));
    // harvey's run is cut after the silence, and the chat says so
    const stopped = await waitFor(async () => (await texts(harvey.ch)).find((t) => t.includes("stopped responding")), 6000);
    expect(stopped).toContain("Harvey stopped responding");
    const runs = hub.store.db.prepare("SELECT status FROM runs WHERE agent_id = ? AND kind IS NULL").all(harvey.agent.id) as { status: string }[];
    expect(runs.map((r) => r.status)).toEqual(["failed"]);
    // its queue is free: the next message is answered
    await say(harvey.ch, "are you back?");
    await waitFor(async () => (await texts(harvey.ch)).find((t) => t.includes("answered: are you back?")), 6000);
  }, 30_000);
});

describe("a device that stays offline", () => {
  it("has its running runs ended with a plain message, but a quick reconnect keeps them", async () => {
    process.env.BUBBLE_OFFLINE_FAIL_MS = "600";
    // a second device (raw socket) takes a run and goes away without answering
    const n2 = await api("POST", "/api/nodes", { name: "laptop" });
    const agent = await api("POST", "/api/agents", { handle: "zed", name: "Zed", harness: "codex", nodeId: n2.node.id });
    const { ch } = await dmOf("zed");
    const connect = async () => {
      const ws = new WebSocket(base.replace("http", "ws") + "/ws/node", { headers: { authorization: `Bearer ${n2.token}` } });
      const got: any[] = [];
      await new Promise<void>((resolve) =>
        ws.on("message", (raw) => {
          const msg = JSON.parse(raw.toString());
          got.push(msg);
          if (msg.type === "welcome") {
            ws.send(JSON.stringify({ type: "hello", nodeName: "laptop", agents: [] }));
            ws.send(JSON.stringify({ type: "capabilities", capabilities: { platform: "linux", arch: "x64", screen: { ok: false, detail: "off" }, vm: { ok: false, detail: "none" }, paused: false } }));
            resolve();
          }
        }),
      );
      return { ws, got };
    };
    let a = await connect();
    await say(ch, "work on this");
    await waitFor(() => a.got.find((m) => m.type === "run"));
    // dropped, back inside the grace time: nothing happens to the run
    a.ws.close();
    await new Promise((r) => setTimeout(r, 200));
    a = await connect();
    await new Promise((r) => setTimeout(r, 900));
    const status = () => (hub.store.db.prepare("SELECT status FROM runs WHERE agent_id = ? AND kind IS NULL").get(agent.id) as { status: string }).status;
    expect(status()).toBe("running");
    // gone for good: it ends, and the chat says why
    a.ws.close();
    await waitFor(() => status() === "failed" || undefined);
    const line = await waitFor(async () => (await texts(ch)).find((t) => t.includes("went offline")));
    expect(line).toContain("Try again");
  }, 30_000);
});
