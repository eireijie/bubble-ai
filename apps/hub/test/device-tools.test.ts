import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { ComputerSpec, DeviceCapabilities, Message } from "@bubble-ai/core";
import type { HarnessAdapter, RunInput } from "@bubble-ai/adapters";
import { WispClient } from "@bubble-ai/sdk";
import { createWispMcp } from "@bubble-ai/mcp/src/server.ts";
import { ComputerHost } from "../../node/src/computers/index.ts";
import type { Driver } from "../../node/src/computers/driver.ts";
import { deviceFiles } from "../../node/src/computers/device-files.ts";
import { NodeDaemon } from "../../node/src/daemon.ts";
import { buildHub } from "../src/app.ts";
import { ago, whyNot } from "../src/device-use.ts";
import type { Hub } from "../src/hub.ts";
import { makeRoomFor } from "./room.ts";

vi.setConfig({ testTimeout: 30_000 });

let dir: string;
let macHome: string;
let hub: Hub;
let url: string;
let close: () => Promise<void>;
let owner: WispClient;
let ownerId: string;
let agentApi: WispClient;
let agentId: string;
let mac: string;
let server: string;
let macDaemon: NodeDaemon;
let serverDaemon: NodeDaemon;
let mcp: Client;
const ran: string[] = [];

/** The Mac's own screen, as a device: real device files in a folder standing in for its home, and a shell that echoes. */
class MacHost extends ComputerHost {
  private d: Driver | null = null;
  async capabilities(): Promise<DeviceCapabilities> {
    return { platform: "darwin", arch: "arm64", screen: { ok: true, detail: "fake screen" }, vm: { ok: false, detail: "no" } };
  }
  async driver(_spec: ComputerSpec): Promise<Driver> {
    this.d ??= { label: "the Mac", deviceFiles: deviceFiles(macHome, { has: async () => false, platform: "linux" }), run: async (command: string) => (ran.push(command), { exitCode: 0, output: `ran: ${command}` }) } as unknown as Driver;
    return this.d;
  }
}

/** Runs of the agent on each device: what it was asked, and the session it continued. */
const runsOn: Record<string, RunInput[]> = { server: [], mac: [] };
/** what the agent does in its next run, wherever it runs */
let onServer: ((input: RunInput) => Promise<string | void>) | null = null;
const adapter = (where: "server" | "mac"): HarnessAdapter => ({
  id: "custom",
  label: "Fake",
  binary: "true",
  async run(input, emit) {
    runsOn[where].push(input);
    const id = input.sessionId ?? `s-${where}-${runsOn[where].length}`;
    emit({ type: "session", id } as never);
    const said = onServer ? await onServer(input) : undefined;
    return { finalText: said || `ok from ${where}`, sessionId: id };
  },
});

const waitFor = async <T>(fn: () => Promise<T | undefined> | T | undefined, ms = 8000): Promise<T> => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("timed out");
};

/** The agent working for the owner, as if in a run they asked for. */
const asOwnersWork = async <T>(fn: () => Promise<T>) => {
  const real = hub.currentRun.bind(hub);
  hub.currentRun = ((id: string) => (id === agentId ? ({ id: "r1", requestedBy: ownerId, channelId: "x", threadId: null } as never) : real(id))) as typeof hub.currentRun;
  try {
    return await fn();
  } finally {
    hub.currentRun = real;
  }
};

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await asOwnersWork(() => mcp.callTool({ name, arguments: args }))) as { content: { text: string }[]; isError?: boolean };
  return { text: r.content.map((c) => c.text).join("\n"), isError: !!r.isError };
};

const setAccess = (access: "read-only" | "edit" | "full") => owner.request("PATCH", `/api/agents/${agentId}`, { settings: { access } });

beforeAll(async () => {
  dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "wisp-devtools-")));
  macHome = path.join(dir, "mac-home");
  await fs.mkdir(path.join(macHome, "Documents"), { recursive: true });
  await fs.writeFile(path.join(macHome, "Documents", "invoice-march.txt"), "Invoice 42\nTotal: 300 EUR\n");
  const built = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
  hub = built.hub;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  url = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  close = () => built.app.close();
  const setup = await (await fetch(url + "/api/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "me@example.com", name: "Me", password: "password123", features: "everything" }) })).json();
  owner = new WispClient({ url, token: setup.token });
  ownerId = setup.user.id;
  await makeRoomFor(hub, owner, { name: "general" });
  const s = await owner.request("POST", "/api/nodes", { name: "linux-server" });
  const m = await owner.request("POST", "/api/nodes", { name: "Mac mini" });
  server = s.node.id;
  mac = m.node.id;
  const agent = await owner.request("POST", "/api/agents", { handle: "scout", name: "Scout", harness: "custom", nodeId: server });
  agentId = agent.id;
  agentApi = new WispClient({ url, token: (await owner.request("POST", `/api/agents/${agentId}/token`)).token });
  serverDaemon = new NodeDaemon({ hub: url, token: s.token, name: "linux-server", dir: path.join(dir, "server"), discoverHome: path.join(dir, "nohome") }, () => {}, { custom: adapter("server") }, new ComputerHost({ dir: path.join(dir, "server") }));
  macDaemon = new NodeDaemon({ hub: url, token: m.token, name: "Mac mini", dir: path.join(dir, "mac"), discoverHome: path.join(dir, "nohome"), shareScreen: true, allowFullAccess: true, noPrepare: true }, () => {}, { custom: adapter("mac") }, new MacHost({ dir: path.join(dir, "mac") }));
  serverDaemon.start();
  macDaemon.start();
  await waitFor(() => hub.isNodeOnline(server) && hub.isNodeOnline(mac) && hub.store.nodeCapabilities(mac)?.fullAccess);
  await owner.request("PATCH", `/api/agents/${agentId}`, { settings: { useDevices: { [mac]: "tell" } } });
  // the agent's tools, as its harness gets them (the device tools only show up once it may use a device)
  const tools = await createWispMcp(agentApi);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await tools.connect(a);
  mcp = new Client({ name: "test", version: "0" });
  await mcp.connect(b);
});

afterAll(async () => {
  await mcp?.close();
  serverDaemon?.stop();
  macDaemon?.stop();
  await close();
  await fs.rm(dir, { recursive: true, force: true });
});

describe("the person's devices, as if the agent ran on them", () => {
  it("lists the devices it may use, with state, OS and what it may do", async () => {
    const names = (await mcp.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["devices_list", "device_run", "device_search", "device_read", "device_list", "device_write", "chat_move_suggest"]));
    const r = await call("devices_list");
    expect(r.text).toBe("You run on linux-server.\nMac mini (macOS): online; allowed; the person is told after; you may look, change");
  });

  it("finds, reads and edits files there with Can edit files, but runs no commands", async () => {
    const found = await call("device_search", { device: "mac mini", query: "invoice" });
    expect(found.text).toBe(path.join(macHome, "Documents", "invoice-march.txt"));
    const byText = await call("device_search", { device: "Mac mini", query: "300 eur", by: "content" });
    expect(byText.text).toBe(`${path.join(macHome, "Documents", "invoice-march.txt")}:2: Total: 300 EUR`);
    const read = await call("device_read", { device: "Mac mini", path: "~/Documents/invoice-march.txt" });
    expect(read.text).toContain("(lines 1-3 of 3)\nInvoice 42\nTotal: 300 EUR");
    expect((await call("device_write", { device: "Mac mini", path: "~/Documents/invoice-march.txt", find: "300", replace: "350" })).text).toMatch(/Replaced 1/);
    expect((await call("device_write", { device: "Mac mini", path: "notes/todo.md", content: "- pay invoice\n" })).text).toMatch(/Wrote 14 bytes/);
    expect(await fs.readFile(path.join(macHome, "Documents", "invoice-march.txt"), "utf8")).toContain("350 EUR");
    expect((await call("device_list", { device: "Mac mini" })).text).toBe(`${macHome}\nDocuments/\nnotes/`);
    const run = await call("device_run", { device: "Mac mini", command: "ls" });
    expect(run).toEqual({ isError: true, text: "Error: Running commands on Mac mini needs Full access; @scout has Can edit files. A person can change that on its page (Permissions)." });
    expect(ran).toEqual([]);
  });

  it("runs commands with Full access, where the device allows it too", async () => {
    await setAccess("full");
    expect((await call("devices_list")).text).toMatch(/you may look, change, run/);
    expect((await call("device_run", { device: "Mac mini", command: "uname -a" })).text).toBe("exit 0\nran: uname -a");
    expect(ran).toEqual(["uname -a"]);
    // the device says it doesn't allow full access: no commands, said plainly
    const caps = hub.store.nodeCapabilities(mac)!;
    hub.store.setNodeCapabilities(mac, { ...caps, fullAccess: false });
    expect((await call("device_run", { device: "Mac mini", command: "ls" })).text).toMatch(/Mac mini doesn't take commands: full access is off at the device.*--allow-full-access/);
    hub.store.setNodeCapabilities(mac, caps);
  });

  it("only looks with Read only", async () => {
    await setAccess("read-only");
    expect((await call("device_read", { device: "Mac mini", path: "notes/todo.md" })).text).toContain("- pay invoice");
    expect((await call("device_write", { device: "Mac mini", path: "notes/todo.md", content: "x" })).text).toMatch(/@scout is Read only, so it can search and read files on Mac mini but not change them/);
    await setAccess("edit");
  });

  it("keeps the home folder's walls", async () => {
    expect((await call("device_read", { device: "Mac mini", path: "/etc/hosts" })).text).toMatch(/Only files in your home folder/);
  });

  it("answers at once for a device that's asleep, without asking anyone", async () => {
    await owner.request("PATCH", `/api/agents/${agentId}`, { settings: { useDevices: { [mac]: "ask" } } });
    macDaemon.stop();
    await waitFor(() => !hub.isNodeOnline(mac));
    const before = hub.store.approvals(hub.store.firstWorkspace()!.id, "pending").length;
    const t0 = Date.now();
    const r = await call("device_search", { device: "Mac mini", query: "invoice" });
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(r.text).toBe("Error: Mac mini is asleep or offline (last seen just now). Try again later, or use another device (devices_list).");
    expect(hub.store.approvals(hub.store.firstWorkspace()!.id, "pending").length).toBe(before);
    expect((await call("devices_list")).text).toMatch(/Mac mini \(macOS\): asleep or offline, last seen just now; asks the person first \(once per task\)/);
    macDaemon.start();
    await waitFor(() => hub.isNodeOnline(mac));
    await owner.request("PATCH", `/api/agents/${agentId}`, { settings: { useDevices: { [mac]: "tell" } } });
  });

  it("maps access levels and says how long ago", () => {
    expect(whyNot("read-only", "look", undefined)).toBeNull();
    expect(whyNot("edit", "change", undefined)).toBeNull();
    expect(whyNot("full", "run", undefined)).toBeNull();
    expect(whyNot("full", "run", true)).toBeNull();
    expect(whyNot("full", "run", false)).toMatch(/full access is off/);
    const now = Date.parse("2026-11-29T12:00:00Z");
    expect(ago("2026-11-29T10:00:00Z", now)).toBe("2h ago");
    expect(ago("2026-11-29T11:30:00Z", now)).toBe("30 min ago");
    expect(ago("2026-11-26T12:00:00Z", now)).toBe("3 days ago");
  });
});

describe("Move this chat?", () => {
  let dmId: string;
  it("asks first, and after a yes the chat's replies run on the other device in a fresh session with the handoff", async () => {
    dmId = hub.store.dmChannel(hub.store.firstWorkspace()!.id, ownerId, agentId).id;
    let asked = "";
    onServer = async () => {
      asked = (await agentApi.suggestChatMove("Mac mini", "We're building the invoice report; the data is in ~/Documents.", "The files and build tools are on the Mac mini.")).message;
      return "Asked to move.";
    };
    await owner.send(dmId, "make the report");
    await waitFor(() => asked);
    onServer = null;
    expect(asked).toMatch(/Asked Me whether to move this chat to Mac mini/);
    const card = await waitFor(() => hub.store.approvals(hub.store.firstWorkspace()!.id, "pending").find((a) => a.move));
    expect(card).toMatchObject({ summary: "Move this chat to Mac mini?", channelId: dmId, move: { nodeId: mac, deviceName: "Mac mini", ownerId } });
    // nothing moved yet
    await owner.send(dmId, "still there?");
    await waitFor(() => runsOn.server.length >= 2);
    expect(runsOn.mac).toHaveLength(0);

    await owner.request("POST", `/api/approvals/${card.id}/decide`, { approve: true });
    const first = await waitFor(() => runsOn.mac[0]);
    // the handoff comes after the agent's standing instructions (this fake harness takes them at the top)
    expect(first.prompt).toMatch(/\nThis chat just moved to Mac mini from linux-server \(the person said yes\), so this is a fresh session here\. What happened in it so far:\nWe're building the invoice report/);
    expect(first.sessionId ?? null).toBeNull();
    // the card shows the yes; the agent hears it, with nothing new said in chat
    expect(first.prompt).toContain("New message from Me:\nMoved this chat to Mac mini");
    const msgs = (await owner.messages(dmId, { limit: 50 })).messages as Message[];
    expect(msgs.some((m) => m.body.includes("Moved this chat to Mac mini"))).toBe(false);
    // from then on it stays there, in the same session there, without the handoff again
    const serverRuns = runsOn.server.length;
    await owner.send(dmId, "next step");
    const second = await waitFor(() => runsOn.mac[1]);
    expect(second.prompt).not.toMatch(/just moved/);
    expect(second.sessionId).toBe("s-mac-1");
    expect(runsOn.server.length).toBe(serverRuns);
    // the agent's other chats still run where it lives
    expect(hub.placements.nodeFor(hub.store.agent(agentId)!, { agentId, channelId: "elsewhere" })).toBe(server);
  });

  it("doesn't move on a no, and only the device's owner answers", async () => {
    let asked = "";
    onServer = async () => {
      // back to where it lives is a move too
      asked = (await agentApi.suggestChatMove("linux", "notes", "")).message;
      return "ok";
    };
    await owner.send(dmId, "go back?");
    await waitFor(() => asked);
    onServer = null;
    expect(asked).toMatch(/move this chat to linux-server/);
    const card = await waitFor(() => hub.store.approvals(hub.store.firstWorkspace()!.id, "pending").find((a) => a.move));
    await owner.request("POST", `/api/approvals/${card.id}/decide`, { approve: false });
    expect(hub.placements.nodeFor(hub.store.agent(agentId)!, { agentId, channelId: dmId })).toBe(mac);
    const told = await waitFor(() => runsOn.mac.find((r) => r.prompt.includes("New message from Me:\nDon't move this chat to linux-server")));
    expect(told).toBeTruthy();
    const msgs = (await owner.messages(dmId, { limit: 50 })).messages as Message[];
    expect(msgs.some((m) => m.body.includes("Don't move this chat to linux-server"))).toBe(false);
  });

  it("refuses outside a chat, and to where it already runs", async () => {
    await waitFor(() => !hub.store.activeRunCount(agentId));
    await expect(agentApi.suggestChatMove("Mac mini", "x")).rejects.toThrow(/only move a chat while you're answering in it/);
    let said = "";
    onServer = async () => {
      said = await agentApi.suggestChatMove("Mac mini", "x").then((r) => r.message, (e) => (e as Error).message);
      return "ok";
    };
    await owner.send(dmId, "move again?");
    await waitFor(() => said);
    onServer = null;
    expect(said).toMatch(/already runs on Mac mini/);
  });
});
