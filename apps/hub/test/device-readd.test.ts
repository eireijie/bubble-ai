import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { HarnessAdapter } from "@bubble-ai/adapters";
import { WispClient } from "@bubble-ai/sdk";
import { NodeDaemon } from "../../node/src/daemon.ts";
import { changeGiven } from "../../node/src/full-access.ts";
import { buildHub } from "../src/app.ts";
import type { Hub } from "../src/hub.ts";

// Forget this computer, then add it again: it's gone at once, stays gone, and comes back working.
let dir: string;
let url: string;
let hub: Hub;
let close: () => Promise<void>;
let owner: WispClient;
let daemons: NodeDaemon[];

const fake: HarnessAdapter = { id: "codex", label: "Fake", binary: "true", run: async () => ({ finalText: "hi", sessionId: "s" }) };
const waitFor = async <T>(fn: () => Promise<T | undefined | false>, ms = 5000): Promise<T> => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("timed out");
};
const nodes = () => owner.request<any[]>("GET", "/api/nodes");

/** Add a computer and connect it, as the desktop app does. `home`: its own folder, kept from one time to the next. */
async function connect(name: string, home?: string) {
  const { node, token } = await owner.request<any>("POST", "/api/nodes", { name });
  const daemon = new NodeDaemon({ hub: url, token, name, dir: home ?? path.join(dir, node.id) }, () => {}, { codex: fake });
  const rejected: boolean[] = [];
  daemon.onRejected = (forgotten) => rejected.push(forgotten);
  daemons.push(daemon);
  daemon.start();
  await waitFor(async () => (await nodes()).find((n) => n.id === node.id && n.online));
  return { id: node.id as string, token: token as string, rejected };
}

beforeEach(async () => {
  daemons = [];
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-readd-"));
  const built = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
  hub = built.hub;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  url = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  close = () => built.app.close();
  const setup = await (await fetch(url + "/api/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "me@example.com", name: "Me", password: "password123", features: "everything" }) })).json();
  owner = new WispClient({ url, token: setup.token });
});
afterEach(async () => {
  await Promise.all(daemons.map((d) => d.stop()));
  await close();
  await fs.rm(dir, { recursive: true, force: true });
});

describe("forgetting a computer and adding it again", () => {
  it("disconnects it at once and tells it that it was forgotten, not just turned down", async () => {
    const mac = await connect("Mac");
    await owner.request("DELETE", `/api/nodes/${mac.id}`);
    expect(await nodes()).toEqual([]);
    expect(hub.isNodeOnline(mac.id)).toBe(false);
    await waitFor(async () => mac.rejected.length > 0);
    expect(mac.rejected).toEqual([true]);
  });

  it("tells a computer with an old token only that it was turned down", async () => {
    const { node, token } = await owner.request<any>("POST", "/api/nodes", { name: "Mac" });
    await owner.request("DELETE", `/api/nodes/${node.id}`);
    const rejected: boolean[] = [];
    const daemon = new NodeDaemon({ hub: url, token, name: "Mac", dir: path.join(dir, "old") }, () => {}, { codex: fake });
    daemon.onRejected = (forgotten) => rejected.push(forgotten);
    daemons.push(daemon);
    daemon.start();
    await waitFor(async () => rejected.length > 0);
    expect(rejected).toEqual([false]);
  });

  it("gives the agents of the only computer back to it once it's added again", async () => {
    const mac = await connect("Mac");
    const bolt = await owner.request<any>("POST", "/api/agents", { handle: "bolt", name: "Bolt", harness: "codex", nodeId: mac.id });
    await owner.request("DELETE", `/api/nodes/${mac.id}`);
    expect((await owner.agents()).find((a) => a.id === bolt.id)?.nodeId).toBeNull();
    const again = await connect("Mac");
    expect(again.id).not.toBe(mac.id);
    expect(await waitFor(async () => (await owner.agents()).find((a) => a.id === bolt.id && a.nodeId === again.id))).toMatchObject({ status: "online" });
  });

  it("never moves a forgotten computer's agents onto another computer by itself", async () => {
    await connect("Server");
    const mac = await connect("Mac");
    const bolt = await owner.request<any>("POST", "/api/agents", { handle: "bolt", name: "Bolt", harness: "codex", nodeId: mac.id });
    await owner.request("DELETE", `/api/nodes/${mac.id}`);
    const agent = (await owner.agents()).find((a) => a.id === bolt.id)!;
    expect(agent.nodeId).toBeNull();
    expect(agent.settings.waitsForDevice).toBeFalsy();
  });

  it("doesn't bring back full access given before it was forgotten: that takes a new yes there", async () => {
    const home = path.join(dir, "mac");
    const has = (nodeId: string) => hub.store.nodeCapabilities(nodeId)?.fullAccessAgents?.map((a) => a.agentId);
    const mac = await connect("Mac", home);
    const bolt = await owner.request<any>("POST", "/api/agents", { handle: "bolt", name: "Bolt", harness: "codex", nodeId: mac.id, settings: { access: "full" } });
    changeGiven(path.join(home, "node.json"), (given) => (given[bolt.id] = { until: "off", at: new Date().toISOString() }));
    await waitFor(async () => has(mac.id)?.includes(bolt.id), 15_000);

    await owner.request("DELETE", `/api/nodes/${mac.id}`);
    await waitFor(async () => mac.rejected.length > 0);
    const again = await connect("Mac", home);
    await waitFor(async () => (await owner.agents()).find((a) => a.id === bolt.id && a.nodeId === again.id));
    await waitFor(async () => has(again.id));
    expect(has(again.id)).toEqual([]);
    expect(JSON.parse(await fs.readFile(path.join(home, "node.json"), "utf8")).fullAccess).toBeUndefined();
  }, 30_000);
});
