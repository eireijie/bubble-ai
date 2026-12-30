import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { writeLockWorks } from "@bubble-ai/adapters";
import type { Agent, Approval, Message } from "@bubble-ai/core";
import { WispClient } from "@bubble-ai/sdk";
import { NodeDaemon } from "../../node/src/daemon.ts";
import { changeGiven, givenIn } from "../../node/src/full-access.ts";
import { buildHub } from "../src/app.ts";
import type { Hub } from "../src/hub.ts";

const AGENT = fileURLToPath(new URL("./scripted-acp-agent.mjs", import.meta.url));
const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

let dir: string;
/** stands for the person's own files: not in a temp folder, which every app may write */
let person: string;
let url: string;
let hub: Hub;
let close: () => Promise<void>;
let daemon: NodeDaemon | undefined;
let owner: WispClient;
let nodeId: string;
let configFile: string;
let scout: Agent;
let dm: string;

const until = async <T>(fn: () => T | undefined | false | Promise<T | undefined | false>, what = "it", ms = 20_000): Promise<T> => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 40))) {
    const v = await fn();
    if (v) return v;
  }
  throw new Error(`timed out waiting for ${what}`);
};
const setup = async () => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "full-access-")));
  const built = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
  hub = built.hub;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  url = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  close = () => built.app.close();
  const r = await (await fetch(`${url}/api/setup`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "me@example.com", name: "Yuvi", password: "password123", features: "everything" }) })).json();
  owner = new WispClient({ url, token: r.token });
};
const approvals = () => owner.request<Approval[]>("GET", "/api/approvals");
const pending = () => until(async () => (await approvals()).find((a) => a.status === "pending"), "a card");
const messages = async (channel = dm) => (await owner.messages(channel)).messages as Message[];
/** Say something and wait for the agent's reply to it. */
const say = async (text: string) => {
  const sent = await owner.send(dm, text);
  return until(async () => (await messages()).find((m) => m.author.kind === "agent" && m.createdAt > sent.createdAt && !m.parts.some((p) => p.type === "approval"))?.body, `a reply to "${text.slice(0, 40)}"`);
};
const idle = () => until(() => hub.store.activeRuns(scout.id).length === 0, "its work to end");
const level = async (l: string, id = scout.id) => owner.request("PUT", `/api/nodes/${nodeId}/levels/${id}`, { level: l });
const given = () => givenIn(JSON.parse(fs.readFileSync(configFile, "utf8")).fullAccess);

const lock = await writeLockWorks();

describe.skipIf(!lock)("full access, with a real computer and an app that keeps itself to nothing", () => {
  beforeAll(async () => {
    await setup();
    person = fs.mkdtempSync(path.join(ROOT, "node_modules", ".full-access-test-"));
    const { node, token } = await owner.request("POST", "/api/nodes", { name: "MacBook Air" });
    nodeId = node.id;
    const nodeDir = path.join(person, "bubble");
    configFile = path.join(nodeDir, "node.json");
    fs.mkdirSync(nodeDir);
    fs.writeFileSync(configFile, JSON.stringify({ hub: url, token, name: "MacBook Air", harnesses: { "acp:scripted": { label: "Scripted", command: process.execPath, args: [AGENT] } } }));
    daemon = new NodeDaemon({ hub: url, token, name: "MacBook Air", dir: nodeDir, discoverHome: path.join(dir, "nohome"), harnessHome: path.join(dir, "nohome"), noPrepare: true, harnesses: { "acp:scripted": { label: "Scripted", command: process.execPath, args: [AGENT] } } }, () => {});
    daemon.start();
    scout = await owner.request("POST", "/api/agents", { handle: "scout", name: "Scout", harness: "acp:scripted", nodeId, settings: { access: "edit" } });
    dm = (await owner.request<{ id: string }>("POST", `/api/dm/${scout.id}`)).id;
    await until(() => hub.isNodeOnline(nodeId) && hub.store.nodeCapabilities(nodeId)?.fullAccessAgents, "the computer");
    await idle();
  }, 60_000);

  afterAll(async () => {
    await daemon?.stop(500);
    await close();
    for (const d of [dir, person]) fs.rmSync(d, { recursive: true, force: true });
  });

  it("without it, the app is held to its own folder, and can't reach the switch", async () => {
    expect(await say(`RUN echo mine > note.txt`)).toBe("done");
    expect(await say(`RUN echo x > ${person}/a`)).toBe("refused");
    expect(await say(`RUN cat ${configFile}`)).toBe("refused");
    expect(await say(`RUN echo {} > ${configFile}`)).toBe("refused");
    expect(fs.readdirSync(person)).toEqual(["bubble"]);
  }, 60_000);

  it("asks on a card that can be refused from anywhere, and accepted only at the computer", async () => {
    await owner.send(dm, `LATER echo x > ${person}/b\nASK To install a driver`);
    const card = await pending();
    expect(card).toMatchObject({ summary: "Full access to MacBook Air", details: "To install a driver", fullAccess: { nodeId, deviceName: "MacBook Air" } });
    await idle();
    await expect(owner.request("POST", `/api/approvals/${card.id}/decide`, { approve: true })).rejects.toThrow(/given at MacBook Air itself/);
    await expect(level("full")).rejects.toThrow(/given at MacBook Air itself/);
    expect((await approvals()).find((a) => a.id === card.id)!.status).toBe("pending");
    // setting it to full access on the agent's own page doesn't do it either
    await owner.request("PATCH", `/api/agents/${scout.id}`, { settings: { access: "full" } });
    expect(await say(`RUN echo x > ${person}/a`)).toBe("refused");
    await owner.request("PATCH", `/api/agents/${scout.id}`, { settings: { access: "edit" } });
    await owner.request("POST", `/api/approvals/${card.id}/decide`, { approve: false });
    await idle();
    expect(given()).toEqual({});
    expect(fs.readdirSync(person)).toEqual(["bubble"]);
  }, 60_000);

  it("a yes for the job lasts for the run that answers the card, and no longer", async () => {
    await owner.send(dm, `LATER echo x > ${person}/b\nASK To install a driver`);
    const card = await pending();
    await idle();
    changeGiven(configFile, (all) => (all[scout.id] = { until: "job", at: new Date().toISOString(), approvalId: card.id }));
    await until(() => fs.existsSync(path.join(person, "b")), "the job");
    await idle();
    expect((await approvals()).find((a) => a.id === card.id)).toMatchObject({ status: "approved", fullAccess: { until: "job" } });
    await until(() => !Object.keys(given()).length && !hub.store.nodeCapabilities(nodeId)?.fullAccessAgents?.length, "it to be taken back");
    expect(hub.store.agent(scout.id)!.settings.access).toBe("edit");
    expect(await say(`RUN echo x > ${person}/c`)).toBe("refused");
  }, 60_000);

  it("given for another card, it's no use", async () => {
    changeGiven(configFile, (all) => (all[scout.id] = { until: "job", at: new Date().toISOString(), approvalId: "apr_other" }));
    await until(() => hub.store.nodeCapabilities(nodeId)?.fullAccessAgents?.length, "the computer to say so");
    expect(await say(`RUN echo x > ${person}/c`)).toBe("refused");
    changeGiven(configFile, (all) => delete all[scout.id]);
    await until(() => !hub.store.nodeCapabilities(nodeId)?.fullAccessAgents?.length);
  }, 60_000);

  it("until it's turned off: works that way from then on, and stops at once when it's taken back from anywhere", async () => {
    changeGiven(configFile, (all) => (all[scout.id] = { until: "off", at: new Date().toISOString() }));
    await until(() => hub.store.agent(scout.id)!.settings.access === "full", "the agent to have it");
    expect(await say(`RUN echo x > ${person}/d`)).toBe("done");
    await owner.send(dm, "WAIT");
    const run = await until(() => hub.store.activeRuns(scout.id).find((r) => hub.store.run(r.id)?.status === "running"), "it to work");
    await new Promise((r) => setTimeout(r, 500));
    await level("edit");
    await until(() => hub.store.run(run.id)?.status !== "running", "it to stop");
    await until(() => !Object.keys(given()).length, "the computer to drop it");
    expect(await say(`RUN echo x > ${person}/e`)).toBe("refused");
    // an old yes doesn't come back with the next report
    expect(hub.store.agent(scout.id)!.settings.access).toBe("edit");
  }, 60_000);

  it("a yes and a no arrive at once, while the computer is still slow to look at the rest of itself", async () => {
    const host = (daemon as unknown as { computers: { capabilities: () => Promise<unknown> } }).computers;
    const look = host.capabilities;
    const before = await look.call(host);
    let slow!: () => void;
    // Docker that doesn't answer, say
    host.capabilities = () => new Promise((r) => (slow = () => r(before)));
    const has = () => !!hub.store.nodeCapabilities(nodeId)?.fullAccessAgents?.some((g) => g.agentId === scout.id);
    try {
      changeGiven(configFile, (all) => (all[scout.id] = { until: "off", at: new Date().toISOString() }));
      await until(has, "the yes", 10_000);
      changeGiven(configFile, (all) => delete all[scout.id]);
      await until(() => !has(), "the no", 10_000);
    } finally {
      host.capabilities = look;
      slow?.();
    }
    await until(() => hub.store.agent(scout.id)!.settings.access === "edit", "it to change files again");
  }, 60_000);

  it("only the computer's owner sets levels; an agent can't", async () => {
    const { token } = await owner.request<{ token: string }>("POST", `/api/agents/${scout.id}/token`, {});
    const asAgent = new WispClient({ url, token });
    await expect(asAgent.request("PUT", `/api/nodes/${nodeId}/levels/${scout.id}`, { level: "edit" })).rejects.toThrow(/users only/);
    await expect(level("none")).rejects.toThrow(/runs on MacBook Air/);
    // one that runs elsewhere: files only, one computer at a time
    const juno = await owner.request<Agent>("POST", "/api/agents", { handle: "juno", name: "Juno", harness: "custom" });
    await expect(level("full", juno.id)).rejects.toThrow(/only use files there/);
    expect(await level("read-only", juno.id)).toMatchObject({ level: "read-only" });
    expect(hub.store.agent(juno.id)!.settings).toMatchObject({ useDevices: { [nodeId]: "ask" }, deviceLevels: { [nodeId]: "read-only" } });
    expect(() => hub.deviceUse.use(hub.store.agent(juno.id)!, nodeId, hub.store.node(nodeId)!.ownerId, "", { action: "fs_write", path: "~/x", content: "" })).toThrow(/Read only/);
    expect(await level("none", juno.id)).toMatchObject({ level: "none" });
  }, 60_000);
});

describe("a computer that can't hold an app to its folder", () => {
  let ws: WebSocket;
  const sent: { type: string; run?: { runId: string; answers?: string } }[] = [];
  const report = (fullAccessAgents: { agentId: string; until: "job" | "off"; at: string }[], fullAccess = false, more: object = {}) =>
    ws.send(JSON.stringify({ type: "capabilities", capabilities: { platform: "win32", arch: "x64", screen: { ok: false, off: true, detail: "" }, vm: { ok: false, detail: "none" }, paused: false, files: true, fullAccess, fullAccessAgents, writeLock: false, ...more } }));

  beforeAll(async () => {
    await setup();
    const { node, token } = await owner.request("POST", "/api/nodes", { name: "Shop PC" });
    nodeId = node.id;
    ws = new WebSocket(`${url.replace("http", "ws")}/ws/node`, { headers: { authorization: `Bearer ${token}` } });
    ws.on("message", (d, binary) => !binary && sent.push(JSON.parse(String(d))));
    await new Promise((r) => ws.once("open", r));
    ws.send(JSON.stringify({ type: "hello", nodeName: "Shop PC", agents: [] }));
    report([]);
    await until(() => hub.store.nodeCapabilities(nodeId), "the computer");
    scout = await owner.request("POST", "/api/agents", { handle: "scout", name: "Scout", harness: "hermes", nodeId, settings: { access: "edit" } });
    dm = (await owner.request<{ id: string }>("POST", `/api/dm/${scout.id}`)).id;
  }, 60_000);
  afterAll(async () => {
    ws.close();
    await close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("starts nothing there before a yes, asks once, then answers what was asked", async () => {
    await owner.send(dm, "What's on the till?");
    await owner.send(dm, "Hello?");
    const card = await pending();
    await idle();
    expect((await approvals()).length).toBe(1);
    expect((await messages()).filter((m) => m.author.kind === "agent").map((m) => m.body).slice(1)).toEqual(["I need your OK before I can work on Shop PC: Hermes can't be kept to its own folder there."]);
    expect(sent.some((m) => m.type === "run")).toBe(false);
    report([{ agentId: scout.id, until: "off", at: new Date().toISOString() }]);
    const run = await until(() => sent.find((m) => m.type === "run")?.run, "the work to go out");
    expect(run.answers).toBe(card.id);
    expect((await approvals())[0]).toMatchObject({ status: "approved", fullAccess: { until: "off" } });
    expect(hub.store.agent(scout.id)!.settings.access).toBe("full");
  }, 60_000);

  it("taken back at the computer, the agent is set back too", async () => {
    report([]);
    await until(() => hub.store.agent(scout.id)!.settings.access === "edit");
    // and one the hub knows nothing of there is told off
    report([{ agentId: "agt_gone", until: "off", at: new Date().toISOString() }]);
    await until(() => sent.some((m) => m.type === "full_access_off"));
  }, 60_000);

  it("a server nobody sits at takes its owner's yes from anywhere", async () => {
    report([], true);
    await until(() => hub.store.nodeCapabilities(nodeId)?.fullAccess);
    for (const r of sent.filter((m) => m.type === "run")) ws.send(JSON.stringify({ type: "run_done", runId: r.run!.runId, finalText: "ok" }));
    await idle();
    sent.length = 0;
    await owner.send(dm, "And now?");
    const card = await pending();
    expect(card.fullAccess).toMatchObject({ anywhere: true });
    expect(await owner.request("POST", `/api/approvals/${card.id}/decide`, { approve: true })).toMatchObject({ status: "approved", fullAccess: { until: "off" } });
    await until(() => sent.some((m) => m.type === "run" && m.run?.answers === card.id), "the work to go out");
    expect(hub.store.agent(scout.id)!.settings.access).toBe("full");
  }, 60_000);

  it("a cloud server from before, with full access off: its container doesn't check, so work goes out; asked for more, the message has the command that gives it", async () => {
    const over = async () => {
      for (const r of sent.filter((m) => m.type === "run")) ws.send(JSON.stringify({ type: "run_done", runId: r.run!.runId, finalText: "ok" }));
      await idle();
      sent.length = 0;
    };
    await over();
    const cli = "cd /opt/wisp && docker compose exec device bubble-ai";
    const server = { platform: "linux", cli };
    report([], false, { ...server, writeLock: undefined });
    await until(() => hub.store.nodeCapabilities(nodeId)?.cli);
    await owner.send(dm, "Still there?");
    await until(() => sent.some((m) => m.type === "run"), "the work to go out");
    expect((await approvals()).some((a) => a.status === "pending")).toBe(false);
    await over();
    report([], false, server);
    await until(() => hub.store.nodeCapabilities(nodeId)?.writeLock === false);
    await owner.send(dm, "Install it");
    const card = await pending();
    expect(card.fullAccess).toMatchObject({ platform: null });
    expect(card.fullAccess!.anywhere).toBeUndefined();
    expect((await messages()).find((m) => m.parts.some((p) => p.type === "approval" && p.approvalId === card.id))!.body).toContain(`run this in Shop PC's terminal (over SSH):\n\n\`\`\`\n${cli} node allow @scout\n`);
  }, 60_000);
});
