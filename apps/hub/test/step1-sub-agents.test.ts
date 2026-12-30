import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { WispClient } from "@bubble-ai/sdk";
import { buildHub } from "../src/app.ts";
import { workspaceLead } from "../src/lead.ts";
import { spawnRight } from "../src/spawn.ts";
import type { Hub } from "../src/hub.ts";

let dir: string;
let hub: Hub;
let close: () => Promise<void>;
let owner: WispClient;
let ws: string;

const agent = (id: string) => hub.store.agent(id)!;
const setSub = (id: string, subAgents: boolean | null) => owner.request("PATCH", `/api/agents/${id}`, { settings: { subAgents } });

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-step1-sub-"));
  const built = await buildHub({ dataDir: dir, setupCode: false });
  hub = built.hub;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  const url = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  close = () => built.app.close();
  const setup = await (await fetch(url + "/api/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "me@example.com", name: "Me", password: "password123", features: "everything" }) })).json();
  owner = new WispClient({ url, token: setup.token });
  ws = hub.store.firstWorkspace()!.id;
});

afterAll(async () => {
  await close();
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe("a per-agent sub-agent permission", () => {
  it("follows the workspace setting when unset", async () => {
    hub.store.setSetting(ws, "agents.leadsCreateAgents", "false");
    const plain = await owner.request("POST", "/api/agents", { handle: "plain", name: "Plain", harness: "custom" });
    const made = hub.store.createAgent({ workspaceId: ws, handle: "madeone", name: "Made", harness: "custom" });
    hub.store.updateAgent(made.id, { settings: { ...agent(made.id).settings, parentAgentId: plain.id, madeDepth: 1 } });
    expect(spawnRight(hub, agent(made.id))).toMatchObject({ why: expect.stringMatching(/sub-agents is switched off for this workspace/) });
    hub.store.setSetting(ws, "agents.subAgents", "true");
    expect(spawnRight(hub, agent(made.id))).toEqual({ kind: "sub-agent", depth: 2 });
    // an agent no agent made, and no lead: not allowed by the workspace
    expect(spawnRight(hub, agent(plain.id))).toMatchObject({ why: expect.any(String) });
    hub.store.setSetting(ws, "agents.subAgents", "false");
  });

  it("false: this agent never makes sub-agents, even with the workspace on", async () => {
    const made = hub.store.agentByHandle(ws, "madeone")!;
    hub.store.setSetting(ws, "agents.subAgents", "true");
    await setSub(made.id, false);
    expect(spawnRight(hub, agent(made.id))).toMatchObject({ why: expect.stringMatching(/switched off for you/) });
    hub.store.setSetting(ws, "agents.subAgents", "false");
  });

  it("false leaves a lead's own agent-creation alone", async () => {
    hub.store.setSetting(ws, "agents.leadsCreateAgents", "true");
    const lead = workspaceLead(hub.store, ws)!;
    await setSub(lead.id, false);
    expect(spawnRight(hub, agent(lead.id))).toMatchObject({ kind: "agent" });
    await setSub(lead.id, null);
    hub.store.setSetting(ws, "agents.leadsCreateAgents", "false");
  });

  it("true: an agent nobody made may make sub-agents, with the workspace off, within the limits", async () => {
    const other = await owner.request("POST", "/api/agents", { handle: "solo", name: "Solo", harness: "custom" });
    expect(spawnRight(hub, agent(other.id))).toMatchObject({ why: expect.any(String) });
    await setSub(other.id, true);
    expect(spawnRight(hub, agent(other.id))).toEqual({ kind: "sub-agent", depth: 1 });
    // depth still applies
    hub.store.updateAgent(other.id, { settings: { ...agent(other.id).settings, madeDepth: 3 } });
    expect(spawnRight(hub, agent(other.id))).toMatchObject({ why: expect.stringMatching(/levels/) });
    hub.store.updateAgent(other.id, { settings: { ...agent(other.id).settings, madeDepth: 0 } });
    // and so does the workspace cap
    hub.store.setSetting(ws, "agents.maxAgentMade", "1");
    expect(spawnRight(hub, agent(other.id))).toMatchObject({ why: expect.stringMatching(/limit/) });
  });

  it("is accepted and cleared through the agent PATCH", async () => {
    const a = hub.store.agentByHandle(ws, "solo")!;
    expect(agent(a.id).settings.subAgents).toBe(true);
    await setSub(a.id, null);
    expect(agent(a.id).settings.subAgents).toBeNull();
  });
});
