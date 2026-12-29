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
import { localPage, unreachableLocal } from "../src/api-computers.ts";
import { loopbackHost, type Agent, type Computer } from "@bubble-ai/core";
import type { Hub } from "../src/hub.ts";
import { makeRoomFor } from "./room.ts";

vi.setConfig({ testTimeout: 180_000 });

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
let generalId: string;
const ran: string[] = [];

/** The Mac's own screen, as a device: real device files in a folder standing in for its home, and a shell that echoes. */
class MacHost extends ComputerHost {
  private d: Driver | null = null;
  async capabilities(): Promise<DeviceCapabilities> {
    return { platform: "darwin", arch: "arm64", screen: { ok: true, detail: "fake screen" }, vm: { ok: false, detail: "no" } };
  }
  async driver(_spec: ComputerSpec): Promise<Driver> {
    // as on Linux: find and grep, and the freedesktop Trash. Windows has neither program: there it goes through the folders itself
    const as = process.platform === "win32" ? { platform: "win32" as const, trash: path.join(macHome, ".local/share/Trash/files") } : { platform: "linux" as const };
    this.d ??= { label: "the Mac", deviceFiles: deviceFiles(macHome, { has: async () => false, ...as }), run: async (command: string) => (ran.push(command), { exitCode: 0, output: `ran: ${command}` }) } as unknown as Driver;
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

const waitFor = async <T>(fn: () => Promise<T | undefined> | T | undefined, ms = 60_000): Promise<T> => {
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
  hub.currentRun = ((id: string) => (id === agentId ? ({ id: "r1", requestedBy: ownerId, channelId: generalId, threadId: null } as never) : real(id))) as typeof hub.currentRun;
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
  generalId = (await makeRoomFor(hub, owner, { name: "general" })).data.id;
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
  // both devices share files, so each gives the agent its "ask" default once it reports in; wait for
  // both, or a late one would land after the PATCH below (it replaces the whole list)
  await waitFor(() => hub.isNodeOnline(server) && hub.isNodeOnline(mac) && hub.store.nodeCapabilities(mac)?.fullAccess && !!hub.store.agent(agentId)?.settings.useDevices?.[server] && !!hub.store.agent(agentId)?.settings.useDevices?.[mac]);
  await owner.request("PATCH", `/api/agents/${agentId}`, { settings: { useDevices: { [mac]: "tell", [server]: "ask" } } });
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
    expect(names).toEqual(expect.arrayContaining(["devices_list", "device_run", "device_search", "device_read", "device_list", "device_write", "device_copy", "device_delete", "chat_move_suggest"]));
    const r = await call("devices_list");
    // its own device too: it asks once like any other (owner decision 2 is still open); that one
    // reports the OS of the machine running this test
    const here = process.platform === "darwin" ? "macOS" : process.platform === "win32" ? "Windows" : "Linux";
    expect(r.text).toBe(`You run on linux-server.\nMac mini (macOS): online; allowed; deleting still asks first; you may look, change; its screen is on too (computer_switch)\nlinux-server (${here}): online; asks the person once, the first time; you may look, change; you run here`);
  });

  it("finds, reads and edits files there with Can edit files, but runs no commands", async () => {
    // paths come back as ~/…: the device's real home folder stays its own
    const found = await call("device_search", { device: "mac mini", query: "invoice" });
    expect(found.text).toBe("~/Documents/invoice-march.txt");
    const byText = await call("device_search", { device: "Mac mini", query: "300 eur", by: "content" });
    expect(byText.text).toBe("~/Documents/invoice-march.txt:2: Total: 300 EUR");
    const read = await call("device_read", { device: "Mac mini", path: "~/Documents/invoice-march.txt" });
    expect(read.text).toContain("(lines 1-3 of 3)\nInvoice 42\nTotal: 300 EUR");
    expect((await call("device_write", { device: "Mac mini", path: "~/Documents/invoice-march.txt", find: "300", replace: "350" })).text).toMatch(/Replaced 1/);
    expect((await call("device_write", { device: "Mac mini", path: "notes/todo.md", content: "- pay invoice\n" })).text).toMatch(/Wrote 14 bytes/);
    expect(await fs.readFile(path.join(macHome, "Documents", "invoice-march.txt"), "utf8")).toContain("350 EUR");
    expect((await call("device_list", { device: "Mac mini" })).text).toBe("~\nDocuments/\nnotes/");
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
    expect((await call("device_run", { device: "Mac mini", command: "ls" })).text).toMatch(/Mac mini doesn't take commands: full access is off at the device.*Allow Full Access on This Computer/);
    hub.store.setNodeCapabilities(mac, caps);
  });

  it("only looks with Read only", async () => {
    await setAccess("read-only");
    expect((await call("device_read", { device: "Mac mini", path: "notes/todo.md" })).text).toContain("- pay invoice");
    expect((await call("device_write", { device: "Mac mini", path: "notes/todo.md", content: "x" })).text).toMatch(/@scout is Read only, so it can search and read files on Mac mini but not change them/);
    await setAccess("edit");
  });

  it("keeps the home folder's walls", async () => {
    expect((await call("device_read", { device: "Mac mini", path: process.execPath })).text).toMatch(/Only files in your home folder/);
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
    expect((await call("devices_list")).text).toMatch(/Mac mini \(macOS\): asleep or offline, last seen just now; asks the person once, the first time/);
    macDaemon.start();
    await waitFor(() => hub.isNodeOnline(mac));
    await owner.request("PATCH", `/api/agents/${agentId}`, { settings: { useDevices: { [mac]: "tell" } } });    await waitFor(() => !hub.store.activeRunCount(agentId));
  });

  it("copies a file exactly, to its working folder or another place on a device", async () => {
    const bytes = Buffer.from([0, 1, 2, 255, 0x0a, 0x0d, 0x22, 0x2c]);
    await fs.writeFile(path.join(macHome, "Documents", "q3.bin"), bytes);
    const here = path.join(dir, "workdir", "copied.bin");
    const r = await call("device_copy", { from: "Mac mini", path: "~/Documents/q3.bin", dest: here });
    expect(r.text).toMatch(/^Copied ~\/Documents\/q3\.bin on Mac mini to .*copied\.bin in your working folder \(8 bytes, byte for byte\)\.$/);
    expect(Buffer.compare(await fs.readFile(here), bytes)).toBe(0);
    // a file already there is kept: the copy gets " (1)"
    expect((await call("device_copy", { from: "Mac mini", path: "~/Documents/q3.bin", dest: here })).text).toMatch(/copied \(1\)\.bin/);
    // device to device (here the same one): needs change at the target, which Can edit files has
    const d2d = await call("device_copy", { from: "Mac mini", path: "~/Documents/q3.bin", to: "Mac mini", dest: "~/Backup/q3.bin" });
    expect(d2d.text).toBe("Copied ~/Documents/q3.bin on Mac mini to ~/Backup/q3.bin on Mac mini (8 bytes, byte for byte).");
    expect(Buffer.compare(await fs.readFile(path.join(macHome, "Backup", "q3.bin")), bytes)).toBe(0);
    await setAccess("read-only");
    expect((await call("device_copy", { from: "Mac mini", path: "~/Documents/q3.bin", to: "Mac mini", dest: "~/Backup/x.bin" })).text).toMatch(/Read only/);
    await setAccess("edit");
  });

  it("deletes only after a card listing exactly those files, then only those, with Can edit files", async () => {
    await fs.mkdir(path.join(macHome, "Downloads", "keep-folder"), { recursive: true });
    for (const f of ["old-1.pdf", "old-2.txt", "new.txt"]) await fs.writeFile(path.join(macHome, "Downloads", f), f);
    const r = await call("device_delete", { device: "Mac mini", paths: ["~/Downloads/old-1.pdf", "~/Downloads/old-2.txt"], why: "Older than a year." });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/Asked Me to OK deleting these 2 on Mac mini\. End your turn now/);
    // nothing deleted before the yes
    expect((await fs.readdir(path.join(macHome, "Downloads"))).sort()).toEqual(["keep-folder", "new.txt", "old-1.pdf", "old-2.txt"]);
    const card = hub.store.approvals(hub.store.firstWorkspace()!.id, "pending").find((a) => a.device?.step)!;
    expect(card.summary).toBe("Delete 2 files on Mac mini?");
    expect(card.details).toBe("~/Downloads/old-1.pdf\n~/Downloads/old-2.txt\n\nThey go to Mac mini's Trash, so they can be put back.\n\nOlder than a year.");
    await owner.request("POST", `/api/approvals/${card.id}/decide`, { approve: true });
    expect((await fs.readdir(path.join(macHome, "Downloads"))).sort()).toEqual(["keep-folder", "new.txt"]);
    // the Mac stands in as Linux here: the freedesktop Trash, so they can be put back
    expect((await fs.readdir(path.join(macHome, ".local/share/Trash/files"))).sort()).toEqual(["old-1.pdf", "old-2.txt"]);
    // the agent hears what was done in a run of its own; nothing new is said in chat
    await waitFor(() => [...runsOn.server, ...runsOn.mac].find((r) => r.prompt.includes("New message from Me:\nDone, as approved. Moved to the Trash on Mac mini: ~/Downloads/old-1.pdf, ~/Downloads/old-2.txt.")));
    const said = (await owner.messages(card.channelId, { limit: 50 })).messages as Message[];
    expect(said.some((m) => m.body.includes("Done, as approved"))).toBe(false);
    expect(ran).toEqual(["uname -a"]);
    // a no deletes nothing
    await call("device_delete", { device: "Mac mini", paths: ["~/Downloads/new.txt"] });
    const no = hub.store.approvals(hub.store.firstWorkspace()!.id, "pending").find((a) => a.device?.step)!;
    await owner.request("POST", `/api/approvals/${no.id}/decide`, { approve: false });
    expect((await fs.readdir(path.join(macHome, "Downloads"))).sort()).toEqual(["keep-folder", "new.txt"]);    // the answers above wake the agent in the chat: let those replies finish before the next test
    await waitFor(() => !hub.store.activeRunCount(agentId));
  });

  it("uses files with the screen off, and not when files are off at the device", async () => {
    // someone at the Mac turns its screen off: its files still work, its screen doesn't
    await fs.writeFile(path.join(dir, "mac", "node.json"), JSON.stringify({ shareScreen: false }));
    (macDaemon as unknown as { onLocalChange: () => void }).onLocalChange();
    await waitFor(() => hub.store.nodeCapabilities(mac)?.screen.off);
    expect((await call("device_read", { device: "Mac mini", path: "~/Documents/invoice-march.txt" })).text).toContain("Invoice 42");
    expect((await call("devices_list")).text).toMatch(/^Mac mini \(macOS\): online; allowed; deleting still asks first; you may look, change$/m);
    const shot = (await asOwnersWork(() => agentApi.computer({ action: "screenshot" }, { device: "Mac mini" }).then(() => "", (e: Error) => e.message))) as string;
    expect(shot).toMatch(/Mac mini's screen is off for agents, so only its files can be used.*Let Me Use This Screen from Bubble AI/);
    // and files off: said plainly, at the hub and at the device
    await fs.writeFile(path.join(dir, "mac", "node.json"), JSON.stringify({ shareScreen: false, shareFiles: false }));
    (macDaemon as unknown as { onLocalChange: () => void }).onLocalChange();
    await waitFor(() => hub.store.nodeCapabilities(mac)?.files === false);
    expect((await call("device_read", { device: "Mac mini", path: "~/Documents/invoice-march.txt" })).text).toMatch(/Mac mini doesn't share its files with agents: that's turned off at the device.*bubble-ai node files on/);
    const caps = hub.store.nodeCapabilities(mac)!;
    hub.store.setNodeCapabilities(mac, { ...caps, files: true });
    expect((await call("device_read", { device: "Mac mini", path: "~/Documents/invoice-march.txt" })).text).toMatch(/doesn't share its files with agents; only someone at the device can turn that on/);
    await fs.writeFile(path.join(dir, "mac", "node.json"), JSON.stringify({ shareScreen: true }));
    (macDaemon as unknown as { onLocalChange: () => void }).onLocalChange();
    await waitFor(() => hub.store.nodeCapabilities(mac)?.files === true && !hub.store.nodeCapabilities(mac)?.screen.off);
  });

  it("asks once per device: a yes moves it to go-ahead, unless its owner chose to be asked each time", async () => {
    // newly allowed, asking first (as the hub's default does)
    await owner.request("PATCH", `/api/agents/${agentId}`, { settings: { useDevices: {} } });
    await owner.request("PATCH", `/api/agents/${agentId}`, { settings: { useDevices: { [mac]: "ask" } } });
    const ws = hub.store.firstWorkspace()!.id;
    const asked = await call("device_read", { device: "Mac mini", path: "~/Documents/invoice-march.txt", why: "To total the invoice." });
    expect(asked.text).toMatch(/Asked Me whether you can use Mac mini\. The card already asks them, so end your turn now/);
    const card = hub.store.approvals(ws, "pending").find((a) => a.device && !a.device.step)!;
    const msgs = (await owner.messages(card.channelId, { limit: 80 })).messages as Message[];
    expect(msgs.some((m) => m.body === "Can I use your Mac mini? To total the invoice. I'll only ask this once; I'll still ask before deleting anything.")).toBe(true);
    await owner.request("POST", `/api/approvals/${card.id}/decide`, { approve: true });
    expect(hub.store.agent(agentId)!.settings.useDevices).toEqual({ [mac]: "tell" });
    const after = (await owner.messages(card.channelId, { limit: 80 })).messages as Message[];
    // it's pointed at the device tools, never the screen tool for files
    expect(after.some((m) => m.body.includes("Go ahead"))).toBe(false);
    await waitFor(() => [...runsOn.server, ...runsOn.mac].find((r) => r.prompt.includes('New message from Me:\nGo ahead: you can use Mac mini from now on, without asking again. Use the device tools with device "Mac mini": device_search')));
    expect((await call("device_read", { device: "Mac mini", path: "~/Documents/invoice-march.txt" })).text).toContain("Invoice 42");
    // the owner puts it back to asking by hand: a yes then lasts the task only
    await owner.request("PATCH", `/api/agents/${agentId}`, { settings: { useDevices: { [mac]: "ask" } } });
    await call("device_read", { device: "Mac mini", path: "~/Documents/invoice-march.txt" });
    const again = hub.store.approvals(ws, "pending").find((a) => a.device && !a.device.step)!;
    await owner.request("POST", `/api/approvals/${again.id}/decide`, { approve: true });
    expect(hub.store.agent(agentId)!.settings.useDevices).toEqual({ [mac]: "ask" });
    expect((await call("device_read", { device: "Mac mini", path: "~/Documents/invoice-march.txt" })).text).toContain("Invoice 42");
    await owner.request("PATCH", `/api/agents/${agentId}`, { settings: { useDevices: { [mac]: "tell" } } });    await waitFor(() => !hub.store.activeRunCount(agentId));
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

describe("localhost pages on a computer that isn't where the agent runs", () => {
  const agent = (over: Partial<Agent> = {}) => ({ id: "a", nodeId: "mac", computerId: null, settings: {}, ...over }) as unknown as Agent;
  const vm = (nodeId: string) => ({ id: "vm1", kind: "vm", name: "Shared computer", nodeId }) as unknown as Computer;

  it("knows a localhost address", () => {
    for (const t of ["http://127.0.0.1:4812/", "localhost:3000", "https://localhost/a", "http://app.localhost:5173", "http://[::1]:8080", "http://0.0.0.0:80", "127.0.0.1:4812/cart", "view-source:http://127.0.0.1:4812/"]) expect(loopbackHost(t)).not.toBeNull();
    for (const t of ["https://example.com", "http://10.0.0.5:4812", "file:///tmp/x", "~/Documents/a.pdf", "Safari", "http://localhost.example.com"]) expect(loopbackHost(t)).toBeNull();
  });

  it("opens it through the device when the shared computer runs there, else says why and what to do", () => {
    expect(localPage(agent(), vm("mac"), "http://127.0.0.1:4812/")).toBe("via-host");
    expect(localPage(agent(), vm("server"), "http://127.0.0.1:4812/")).toBe("unreachable");
    expect(localPage(agent(), vm("mac"), "https://example.com")).toBeNull();
    // running inside its own computer, localhost is that computer: left alone
    expect(localPage(agent({ computerId: "vm1", settings: { runIn: "computer" } }), vm("server"), "http://localhost:3000")).toBeNull();
    const msg = unreachableLocal({ node: (id) => (id === "mac" ? { name: "MacBook" } : undefined) }, agent(), vm("server"), "http://127.0.0.1:4812/");
    expect(msg).toBe("http://127.0.0.1:4812/ is a page on MacBook (localhost means the machine you run on), and Shared computer is a separate machine, so its browser can't reach it. Open it with your own tools on MacBook, where you run, or ask the person for its address on their network (like http://192.168.1.20:4812) and open that. Tell them which in a line.");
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
    const before = runsOn.server.length;
    await owner.send(dmId, "still there?");
    await waitFor(() => runsOn.server.length > before);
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
