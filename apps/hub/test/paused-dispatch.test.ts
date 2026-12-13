import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import type { DeviceCapabilities } from "@bubble-ai/core";
import { WispClient } from "@bubble-ai/sdk";
import { buildHub } from "../src/app.ts";
import type { Hub } from "../src/hub.ts";
import { makeRoomFor } from "./room.ts";

const caps = (o: { paused?: boolean; vm?: boolean } = {}): DeviceCapabilities => ({
  platform: "linux",
  arch: "x64",
  screen: { ok: false, detail: "off" },
  vm: { ok: !!o.vm, detail: o.vm ? "docker" : "none" },
  paused: !!o.paused,
});

describe("paused devices keep queued work", () => {
  let dir: string;
  let url: string;
  let dataDir: string;
  let close: () => Promise<void>;
  let hub: Hub;
  let owner: WispClient;
  let token: string;
  let nodeId: string;
  let nodeToken: string;

  const room = async (name: string) => (await makeRoomFor(hub, owner, { name })).data;
  const nodes = () => owner.request("GET", "/api/nodes") as Promise<{ id: string; paused: boolean }[]>;

  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "wisp-paused-"));
    dataDir = path.join(dir, "hub");
    const built = await buildHub({ dataDir, setupCode: false });
    hub = built.hub;
    await built.app.listen({ port: 0, host: "127.0.0.1" });
    url = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
    close = () => built.app.close();
    const setup = await (await fetch(url + "/api/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "me@example.com", name: "Me", password: "password123", features: "simple" }) })).json();
    token = setup.token;
    owner = new WispClient({ url, token });
    const made = await owner.request("POST", "/api/nodes", { name: "box" });
    nodeId = made.node.id;
    nodeToken = made.token;
    await owner.request("POST", "/api/agents", { handle: "bolt", name: "Bolt", harness: "custom", nodeId });
  });

  afterAll(async () => {
    await close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  /** A device socket. Resolves once the hub has said welcome, before this test sends hello. */
  function connect() {
    const runs: string[] = [];
    const ws = new WebSocket(url.replace("http", "ws") + "/ws/node", { headers: { authorization: `Bearer ${nodeToken}` } });
    const opened = new Promise<void>((resolve, reject) => {
      ws.on("message", (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === "welcome") resolve();
        if (msg.type === "run") runs.push(msg.run.prompt as string);
      });
      ws.on("error", reject);
    });
    return { ws, runs, opened, send: (msg: unknown) => ws.send(JSON.stringify(msg)) };
  }

  it("does not hand queued runs out on hello, and still knows pause after a restart", async () => {
    const ch = await room("pausing");
    const first = connect();
    await first.opened;
    first.send({ type: "hello", nodeName: "box", agents: [] });
    first.send({ type: "capabilities", capabilities: caps({ paused: true }) });
    for (let i = 0; i < 40 && !(await nodes()).find((n) => n.id === nodeId)?.paused; i++) await new Promise((r) => setTimeout(r, 25));
    expect((await nodes()).find((n) => n.id === nodeId)?.paused).toBe(true);

    await owner.send(ch.id, "@bolt hold this");
    const queued = await (async () => {
      for (let i = 0; i < 40; i++) {
        const texts = (await owner.messages(ch.id)).messages.flatMap((m: { body: string; parts?: { type: string; text?: string }[] }) => [m.body, ...(m.parts ?? []).map((p) => p.text ?? "")]);
        if (texts.some((t: string) => t.includes("queued"))) return texts;
        await new Promise((r) => setTimeout(r, 25));
      }
      return (await owner.messages(ch.id)).messages;
    })();
    expect(queued).toEqual(expect.arrayContaining([expect.stringContaining("queued until")]));
    expect(first.runs).toEqual([]);

    // gone, but still paused: hello must not deliver what was waiting
    first.ws.close();
    await new Promise((r) => setTimeout(r, 50));
    expect((await nodes()).find((n) => n.id === nodeId)?.paused).toBe(true);
    // a new hub, same data: pause was stored with the capabilities, not only in memory
    const restarted = await buildHub({ dataDir, setupCode: false });
    expect(restarted.hub.isNodePaused(nodeId)).toBe(true);
    await restarted.app.close();

    const again = connect();
    await again.opened;
    again.send({ type: "hello", nodeName: "box", agents: [] });
    await new Promise((r) => setTimeout(r, 200));
    expect(again.runs).toEqual([]);
    again.send({ type: "capabilities", capabilities: caps({ paused: false }) });
    for (let i = 0; i < 40 && again.runs.length === 0; i++) await new Promise((r) => setTimeout(r, 25));
    expect(again.runs.some((p) => p.includes("hold this"))).toBe(true);
    again.ws.close();
  });

  it("places the shared computer from the capabilities just received, not the ones stored last time", async () => {
    const made = await owner.request("POST", "/api/agents", { handle: "wait", name: "Wait", harness: "codex" });
    const agent = hub.store.agent(made.id)!;
    hub.store.updateAgent(agent.id, { nodeId: null, computerId: null, settings: { ...agent.settings, waitsForShared: true, headless: undefined, noShared: undefined } });

    const sock = connect();
    await sock.opened;
    sock.send({ type: "hello", nodeName: "box", agents: [] });
    sock.send({ type: "capabilities", capabilities: caps({ vm: false }) });
    for (let i = 0; i < 40 && !hub.store.agent(agent.id)?.nodeId; i++) await new Promise((r) => setTimeout(r, 25));
    expect(hub.store.agent(agent.id)?.nodeId).toBe(nodeId);
    expect(hub.store.agent(agent.id)?.computerId).toBeNull();

    sock.send({ type: "capabilities", capabilities: caps({ vm: true }) });
    for (let i = 0; i < 40 && !hub.store.agent(agent.id)?.computerId; i++) await new Promise((r) => setTimeout(r, 25));
    const computerId = hub.store.agent(agent.id)?.computerId;
    expect(computerId).toBeTruthy();
    expect(hub.store.computer(computerId!)?.name).toBe("Shared computer");
    sock.ws.close();
  });
});
