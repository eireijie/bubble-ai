import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CLAUDE_MODES, type HarnessAdapter, type RunInput } from "@bubble-ai/adapters";
import { WispClient } from "@bubble-ai/sdk";
import { NodeDaemon, switchedFullAccess } from "../../node/src/daemon.ts";
import { changeGiven } from "../../node/src/full-access.ts";
import { buildHub } from "../src/app.ts";
import type { Hub } from "../src/hub.ts";

// Full access is switched at the device (its node.json: the app's menu, or `bubble-ai node full-access`),
// takes effect without a restart, and an agent that doesn't have it is told what it can't do and why.
vi.setConfig({ testTimeout: 20_000, hookTimeout: 30_000 });

let dir: string, hub: Hub, close: () => Promise<void>, owner: WispClient, daemon: NodeDaemon;
let desk: string, dm: string, scout: string;
const calls: RunInput[] = [];
let hold = false;

const claude: HarnessAdapter = {
  id: "claude-code",
  label: "Claude Code",
  binary: "claude",
  systemPrompt: true,
  async catalog() {
    return { harness: "claude-code", version: "2.1.358", models: [{ id: "opus", label: "Opus" }], efforts: [], modes: CLAUDE_MODES, defaultMode: "acceptEdits", options: [] };
  },
  async run(input, onEvent) {
    calls.push(input);
    onEvent({ type: "session", id: "s1" });
    if (hold) await new Promise<void>((_, no) => input.signal!.addEventListener("abort", () => no(new Error("stopped"))));
    return { finalText: "ok", sessionId: "s1" };
  },
};

async function waitFor<T>(fn: () => T | undefined | false | null, ms = 15_000): Promise<T> {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 20))) {
    const v = fn();
    if (v) return v;
  }
  throw new Error("timed out");
}

/** What `bubble-ai node full-access on|off` and the app's menu do. */
const atTheDevice = async (on: boolean) => {
  fs.writeFileSync(path.join(dir, "node", "node.json"), JSON.stringify({ allowFullAccess: on }));
  await waitFor(() => hub.store.nodeCapabilities(desk)?.fullAccess === on);
};

const ask = async (text: string) => {
  const n = calls.length;
  await waitFor(() => hub.store.activeRuns(scout).length === 0);
  await owner.send(dm, text);
  return waitFor(() => calls[n]);
};

beforeAll(async () => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "full-access-")));
  const built = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
  hub = built.hub;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  close = () => built.app.close();
  const url = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  const setup = await (await fetch(url + "/api/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "me@example.com", name: "Me", password: "password123" }) })).json();
  owner = new WispClient({ url, token: setup.token });
  const node = await owner.request("POST", "/api/nodes", { name: "desk" });
  desk = node.node.id;
  daemon = new NodeDaemon({ hub: url, token: node.token, name: "desk", dir: path.join(dir, "node"), discoverHome: path.join(dir, "nohome"), noPrepare: true }, () => {}, { "claude-code": claude });
  daemon.start();
  await waitFor(() => hub.isNodeOnline(desk) && hub.store.nodeCapabilities(desk));
  const agent = await owner.request("POST", "/api/agents", { handle: "scout", name: "Scout", harness: "claude-code", nodeId: desk, settings: { access: "full" } });
  scout = agent.id;
  dm = hub.store.dmChannel(agent.workspaceId, setup.user.id, scout).id;
});

afterAll(async () => {
  await daemon?.stop();
  await close?.();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("full access, switched at the device", () => {
  it("is off until someone there turns it on, and the agent hears how", async () => {
    const caps = hub.store.nodeCapabilities(desk)!;
    expect(caps.fullAccess).toBe(false);
    // what it's told depends on the system: here a Mac's, the next one a Windows PC's
    hub.store.setNodeCapabilities(desk, { ...caps, platform: "darwin" });
    const run = await ask("run the test");
    expect(run.access).toBe("edit");
    expect(run.system).toMatch(/You're set to full access, but desk has it off\. .*ask with full_access_request/);
    // a computer too old to be asked for one agent has only its own switch
    const { fullAccessAgents: _, ...older } = hub.store.nodeCapabilities(desk)!;
    hub.store.setNodeCapabilities(desk, older);
    expect((await ask("run it there")).system).toMatch(/desk has it off\. .*works once someone at desk allows it\. .*Allow Full Access on This Computer/);
    hub.store.setNodeCapabilities(desk, { ...caps, platform: "darwin" });
    // Bubble AI's own tools save only where it may change files
    expect(JSON.parse(run.mcp!.env.BUBBLE_SAVE_DIRS)[0]).toBe(run.cwd);
  });

  it("on Windows, tells Claude Code's agents plainly that commands don't run", async () => {
    const caps = hub.store.nodeCapabilities(desk)!;
    hub.store.setNodeCapabilities(desk, { ...caps, platform: "win32" });
    const full = (await ask("run it on Windows")).system!;
    expect(full).toMatch(/can't run programs on desk yet: it's a Windows PC.*ask with full_access_request/);
    expect(full).not.toContain("Your own shell and file tools can read anywhere");
    // one that isn't set to full access, on a computer too old to be asked for one agent, needs that first
    await owner.request("PATCH", `/api/agents/${scout}`, { settings: { mode: "acceptEdits" } });
    const { fullAccessAgents: _, ...older } = hub.store.nodeCapabilities(desk)!;
    hub.store.setNodeCapabilities(desk, older);
    expect((await ask("and now")).system).toMatch(/works once a person gives you full access on your page \(Permissions\), and someone at desk allows it/);
    hub.store.setNodeCapabilities(desk, { ...caps, platform: "win32" });
    await owner.request("PATCH", `/api/agents/${scout}`, { settings: { mode: "bypassPermissions" } });
    hub.store.setNodeCapabilities(desk, { ...hub.store.nodeCapabilities(desk)!, platform: process.platform });
  });

  it("works from the next message once it's on, without a restart", async () => {
    await atTheDevice(true);
    const run = await ask("run the test again");
    expect(run).toMatchObject({ access: "full", mode: "bypassPermissions" });
    expect(run.folders).toBeUndefined();
    expect(run.mcp!.env.BUBBLE_SAVE_DIRS).toBeUndefined();
    expect(run.system).not.toMatch(/has it off|can't run programs|change files only in your working folder/);
  });

  it("without it, a command app somebody typed waits for a yes at the device, and a saved key can't change what programs run", async () => {
    await atTheDevice(false);
    const conn = await owner.request("POST", "/api/connectors", { ownPassword: "password123", kind: "mcp-stdio", name: "Mine", command: process.execPath, args: ["-e", "0"], agentIds: [scout] });
    const key = await owner.request("POST", "/api/connectors", { kind: "secret", name: "Key", env: { NODE_OPTIONS: "--import data:text/javascript,1", SHOP_KEY: "k" }, agentIds: [scout] });
    const run = await ask("use mine");
    expect(run.connectors ?? []).not.toContainEqual(expect.objectContaining({ kind: "mcp-stdio" }));
    expect(run.env).not.toHaveProperty("NODE_OPTIONS");
    await waitFor(() => JSON.stringify(hub.store.messages(dm, { limit: 5 })).includes("Connected app mine didn't start: Commands from Bubble AI are off on desk."));
    fs.writeFileSync(path.join(dir, "node", "node.json"), JSON.stringify({ allowFullAccess: false, ownCommands: true }));
    await waitFor(() => hub.store.nodeCapabilities(desk)?.ownCommands === true);
    expect((await ask("now use it")).connectors).toContainEqual(expect.objectContaining({ kind: "mcp-stdio", command: process.execPath }));
    for (const c of [conn, key]) await owner.request("DELETE", `/api/connectors/${c.id}`);
    await atTheDevice(true);
  });

  it("turned off while a run is being set up, that run never starts", async () => {
    const real = (daemon as any).mcpSpec.bind(daemon);
    const settingUp = vi.spyOn(daemon as any, "mcpSpec").mockImplementationOnce(async (...a: unknown[]) => {
      fs.writeFileSync(path.join(dir, "node", "node.json"), JSON.stringify({ allowFullAccess: false }));
      return real(...a);
    });
    await waitFor(() => hub.store.activeRuns(scout).length === 0);
    const n = calls.length;
    await owner.send(dm, "just before it's off");
    await waitFor(() => settingUp.mock.calls.length && JSON.stringify(hub.store.messages(dm, { limit: 5 })).includes("full access was turned off on desk"));
    expect(calls).toHaveLength(n);
    settingUp.mockRestore();
    await atTheDevice(true);
  });

  it("is what node.json says: a setting that's gone, or a file that can't be read, is off", () => {
    const nodeDir = path.join(dir, "another");
    fs.mkdirSync(nodeDir);
    const d = new NodeDaemon({ hub: "http://127.0.0.1:1", token: "t", name: "x", dir: nodeDir, allowFullAccess: true }, () => {}, {});
    const now = () => (d as any).readLocal().onForAll;
    expect(now()).toBe(true); // started with it, and nothing saved yet
    for (const [text, on] of [['{"allowFullAccess":true}', true], ["{}", false], ['{"allowFullAccess":tr', false], ['{"allowFullAccess":"yes"}', false]] as const) {
      fs.writeFileSync(path.join(nodeDir, "node.json"), text);
      expect(now(), text).toBe(on);
    }
  });

  it("turned off, stops what is working with it, and the next message has less again", async () => {
    hold = true;
    const run = await ask("a long one");
    expect(run.access).toBe("full");
    await atTheDevice(false);
    await waitFor(() => run.signal!.aborted);
    await waitFor(() => JSON.stringify(hub.store.messages(dm, { limit: 20 })).includes("full access was turned off on desk"));
    // and the chat's one line is that reason, not "Couldn't finish."
    expect(hub.store.messages(dm, { limit: 20 }).flatMap((m) => m.parts).filter((p) => p.type === "run_failed").at(-1)).toMatchObject({ why: "Full access was turned off on desk." });
    hold = false;
    expect((await ask("try again")).access).toBe("edit");
  });

  it("given to this agent alone, works while the switch is off, and turning the switch on and off takes it back", async () => {
    const file = path.join(dir, "node", "node.json");
    const alone = () => hub.store.nodeCapabilities(desk)?.fullAccessAgents?.some((g) => g.agentId === scout);
    changeGiven(file, (all) => (all[scout] = { until: "off", at: new Date().toISOString() }));
    await waitFor(alone);
    expect(hub.store.nodeCapabilities(desk)!.fullAccess).toBe(false);
    const run = await ask("on your own");
    expect(run.access).toBe("full");
    expect(run.system).not.toMatch(/has it off|can't run programs|change files only in your working folder|full_access_request/);

    hold = true;
    const long = await ask("a long one of your own");
    const now = () => JSON.parse(fs.readFileSync(file, "utf8"));
    fs.writeFileSync(file, JSON.stringify({ ...now(), ...switchedFullAccess(true) }));
    await waitFor(() => hub.store.nodeCapabilities(desk)?.fullAccess);
    // on for everyone now too: nothing it's doing stops
    expect(long.signal!.aborted).toBe(false);
    fs.writeFileSync(file, JSON.stringify({ ...now(), ...switchedFullAccess(false) }));
    await waitFor(() => long.signal!.aborted);
    await waitFor(() => hub.store.nodeCapabilities(desk)?.fullAccess === false && !alone());
    hold = false;
    expect((await ask("and after")).access).toBe("edit");
  });
});
