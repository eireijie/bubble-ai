import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 40_000, hookTimeout: 40_000 });
import fs from "node:fs/promises";
import http from "node:http";
import type net from "node:net";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import type { ComputerSpec, DeviceCapabilities, NodeToHub } from "@bubble-ai/core";
import type { HarnessAdapter } from "@bubble-ai/adapters";
import { WispClient } from "@bubble-ai/sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createWispMcp } from "../../../packages/mcp/src/server.ts";
import { AgentWindow, findBrowser } from "../../node/src/computers/agent-window.ts";
import { ComputerHost } from "../../node/src/computers/index.ts";
import type { Driver } from "../../node/src/computers/driver.ts";
import { NodeDaemon } from "../../node/src/daemon.ts";
import { buildHub } from "../src/app.ts";
import { IDLE_STOP_MS } from "../src/computers.ts";
import { openDb } from "../src/db.ts";
import type { Hub } from "../src/hub.ts";

const PAGE = `<!doctype html><title>Hollis Mill</title><button style="position:absolute;left:0;top:0;width:200px;height:60px" onclick="document.title='Ordered'">Order</button>`;

let dir: string;
let site: http.Server;
let sitePort: number;
/** what this device says about windows (undefined: an older version) */
let can: DeviceCapabilities["window"] = { ok: true, detail: "Uses Google Chrome", browser: "Google Chrome" };
const windows = new Map<string, AgentWindow>();
let onStatus: (id: string, status: "ready" | "stopped") => void = () => {};

/** The real windows, with the test website's name looked up on this computer. */
class Host extends ComputerHost {
  async capabilities(): Promise<DeviceCapabilities> {
    return { platform: "linux", arch: "x64", screen: { ok: false, detail: "" }, vm: { ok: false, detail: "Install Docker first" }, ...(can ? { window: can } : {}) };
  }
  async driver(spec: ComputerSpec): Promise<Driver> {
    if (spec.kind !== "window") return super.driver(spec);
    let w = windows.get(spec.id);
    if (!w) windows.set(spec.id, (w = new AgentWindow({ dir: path.join(dir, "windows", spec.id), name: spec.name, lookup: async () => ["127.0.0.1"], allowAddress: (_ip, port) => port === sitePort, onStatus: (s) => onStatus(spec.id, s) })));
    return w;
  }
}

const fake: HarnessAdapter = { id: "custom", label: "Fake", binary: "true", run: async () => ({ finalText: "ok", sessionId: "s" }) };

let url: string;
let hub: Hub;
let close: () => Promise<void>;
let daemon: NodeDaemon;
let owner: WispClient;
let ownerToken: string;
let member: WispClient;
let nodeId: string;
let agentId: string;
let win: { id: string };

const waitFor = async <T>(fn: () => Promise<T | undefined | false> | T | undefined | false, ms = 10_000): Promise<T> => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("timed out");
};
const caps = (window: DeviceCapabilities["window"]) => {
  can = window;
  hub.store.setNodeCapabilities(nodeId, { platform: "linux", arch: "x64", screen: { ok: false, detail: "" }, vm: { ok: false, detail: "" }, ...(window ? { window } : {}) } as DeviceCapabilities);
};

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-window-hub-"));
  site = http.createServer((_q, r) => void r.setHeader("content-type", "text/html").end(PAGE));
  await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
  sitePort = (site.address() as net.AddressInfo).port;
  const built = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
  hub = built.hub;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  close = () => built.app.close();
  url = `http://127.0.0.1:${(built.app.server.address() as net.AddressInfo).port}`;
  const post = async (p: string, body: unknown) => (await fetch(url + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json();
  ownerToken = (await post("/api/setup", { email: "me@example.com", name: "Me", password: "password123", features: "everything" })).token;
  owner = new WispClient({ url, token: ownerToken });
  await owner.request("POST", "/api/members", { email: "m@example.com", name: "Mem", password: "password123", role: "member" });
  member = new WispClient({ url, token: (await post("/api/auth/login", { email: "m@example.com", password: "password123" })).token });
  const created = await owner.request("POST", "/api/nodes", { name: "box" });
  nodeId = created.node.id;
  agentId = (await owner.request("POST", "/api/agents", { handle: "scout", name: "Scout", harness: "custom", nodeId, settings: { respondTo: "anyone" } })).id;
  const nodeDir = path.join(dir, "node");
  daemon = new NodeDaemon({ hub: url, token: created.token, name: "box", dir: nodeDir, discoverHome: dir }, () => {}, { custom: fake }, new Host({ dir: nodeDir }));
  onStatus = (computerId, status) => (daemon as unknown as { send(m: NodeToHub): void }).send({ type: "computer_status", computerId, status, text: "" });
  daemon.start();
  await waitFor(() => hub.store.nodeCapabilities(nodeId)?.window?.ok);
});

afterAll(async () => {
  await Promise.all([...windows.values()].map((w) => w.stop()));
  await daemon?.stop(0);
  await close();
  site.close();
  site.closeAllConnections();
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

describe("giving an agent its own window", () => {
  it("only on your own device or one shared with you, and only where there's a browser for it", async () => {
    await expect(member.request("POST", "/api/computers", { kind: "window", nodeId, name: "x" })).rejects.toThrow(/Me's device/);
    caps(undefined);
    await expect(owner.request("POST", "/api/computers", { kind: "window", nodeId, name: "x" })).rejects.toThrow(/Update Bubble AI on box first/);
    caps({ ok: false, detail: "Needs Google Chrome or Microsoft Edge on this computer" });
    await expect(owner.request("POST", "/api/computers", { kind: "window", nodeId, name: "x" })).rejects.toThrow(/Needs Google Chrome/);
    caps({ ok: true, detail: "Uses Google Chrome", browser: "Google Chrome" });
    // a device that can't run virtual computers can still do this
    win = await owner.request("POST", "/api/computers", { kind: "window", nodeId, name: "Scout's window" });
    expect(win).toMatchObject({ kind: "window", status: "stopped", transport: "frames", online: true });
    await owner.request("PATCH", `/api/agents/${agentId}`, { computerId: win.id });
  });

  it("is told about it as what it is: a window for websites, not a computer with a shell", async () => {
    const said = hub.computerSection(agentId);
    expect(said).toContain("a browser window of your own on box");
    expect(said).toContain("public websites only");
    expect(said).not.toMatch(/computer_run|login_fill|~\/files/);
  });

  it("keeps other people out: a member can't watch it, take it, move files or give it to their agent", async () => {
    const of = (p: string) => `/api/computers/${win.id}${p}`;
    await expect(member.request("POST", of("/view"), {})).rejects.toThrow(/Only Me can use it/);
    await expect(member.request("POST", of("/control"), { take: true })).rejects.toThrow(/Only Me can use it/);
    await expect(member.request("DELETE", of(""))).rejects.toThrow();
    const theirs = await owner.request("POST", "/api/nodes", { name: "mem box" });
    hub.store.db.prepare("UPDATE nodes SET owner_id = (SELECT id FROM users WHERE email = 'm@example.com') WHERE id = ?").run(theirs.node.id);
    const a = await member.request("POST", "/api/agents", { handle: "fern", name: "Fern", harness: "custom", nodeId: theirs.node.id });
    await expect(member.request("PATCH", `/api/agents/${a.id}`, { computerId: win.id })).rejects.toThrow(/unknown computer/);
    // sharing the device lets them, as with virtual computers
    await owner.request("PATCH", `/api/nodes/${nodeId}`, { shared: true });
    await member.request("POST", of("/view"), {});
    await owner.request("PATCH", `/api/nodes/${nodeId}`, { shared: false });
    await expect(owner.request("POST", of("/terminal"), { session: "main" })).rejects.toThrow(/no terminal/);
  });

  it("isn't opened just to draw a thumbnail", async () => {
    await expect(owner.request("GET", `/api/computers/${win.id}/screen`)).rejects.toThrow(/is off/);
    expect(windows.get(win.id)?.running ?? false).toBe(false);
  });
});

describe.skipIf(!findBrowser())("an agent working in its window", () => {
  let mcp: Client;
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await mcp.callTool({ name, arguments: args })) as { isError?: boolean; content: { type: string; text?: string; data?: string }[] };
    return { error: !!r.isError, text: r.content.map((c) => c.text ?? "").join("\n"), images: r.content.filter((c) => c.type === "image").length };
  };

  beforeAll(async () => {
    const token = (await owner.request("POST", `/api/agents/${agentId}/token`)).token;
    const server = await createWispMcp(new WispClient({ url, token }));
    const [a, b] = InMemoryTransport.createLinkedPair();
    mcp = new Client({ name: "test", version: "1" });
    await Promise.all([server.connect(a), mcp.connect(b)]);
  });

  it("opens a website, sees where it is, and clicks", async () => {
    const names = (await mcp.listTools()).tools.map((t) => t.name);
    expect(names).toContain("computer_open");
    expect(names).not.toContain("computer_run");
    const opened = await call("computer_open", { target: `http://hollismill.test:${sitePort}/` });
    expect(opened).toMatchObject({ error: false, images: 1 });
    expect(opened.text).toContain(`Page: "Hollis Mill" at http://hollismill.test:${sitePort}/`);
    expect((await owner.request("GET", `/api/computers/${win.id}`)).status).toBe("ready");
    const clicked = await call("computer_click", { x: 50, y: 30 });
    expect(clicked.text).toContain('Page: "Ordered"');
    // people see the site and path by the picture, not what comes after "?"
    await call("computer_open", { target: `http://hollismill.test:${sitePort}/orders?token=secret` });
    const picture = await fetch(`${url}/api/computers/${win.id}/screen?maxAge=1000`, { headers: { authorization: `Bearer ${ownerToken}` } });
    expect(decodeURIComponent(picture.headers.get("x-page-url")!)).toBe(`hollismill.test:${sitePort}/orders`);
  });

  it("can't open Bubble AI or a file through it", async () => {
    expect(await call("computer_open", { target: url })).toMatchObject({ error: true, text: expect.stringContaining("public websites only") });
    expect(await call("computer_open", { target: "http://hub.internal.test:4747/" })).toMatchObject({ error: true, text: expect.stringContaining("public websites only") });
    expect(await call("computer_open", { target: "file:///etc/passwd" })).toMatchObject({ error: true, text: expect.stringContaining("websites only") });
  });

  it("a person watches it live, takes over, and the agent waits", async () => {
    const view = await owner.request("POST", `/api/computers/${win.id}/view`, {});
    expect(view.transport).toBe("frames");
    const ws = new WebSocket(new URL(view.url, url.replace("http", "ws")));
    const seen: any[] = [];
    ws.on("message", (m) => seen.push(JSON.parse(m.toString())));
    await waitFor(() => seen.find((m) => m.type === "frame" && m.page?.url.includes("hollismill.test")));
    await owner.request("POST", `/api/computers/${win.id}/control`, { take: true });
    expect(await call("computer_click", { x: 50, y: 30 })).toMatchObject({ error: true, text: expect.stringContaining("is using Scout's window right now") });
    seen.length = 0;
    ws.send(JSON.stringify({ type: "input", action: { action: "key", keys: "ctrl+r" } }));
    await waitFor(() => seen.find((m) => m.type === "frame" && m.page?.title === "Hollis Mill"));
    await owner.request("POST", `/api/computers/${win.id}/control`, { take: false });
    ws.close();
    expect((await call("computer_click", { x: 50, y: 30 })).error).toBe(false);
  });

  it("closes when nobody has used it for a while, and opens again when needed", async () => {
    hub.computers.stopIdle(Date.now());
    await waitFor(() => !hub.computers.inUse(hub.store.computer(win.id)!));
    hub.computers.stopIdle(Date.now());
    expect(hub.computers.stopIdle(Date.now() + IDLE_STOP_MS + 1000)).toContain(win.id);
    await waitFor(() => hub.store.computer(win.id)!.status === "stopped" && !windows.get(win.id)!.running);
    expect((await call("computer_open", { target: `http://hollismill.test:${sitePort}/` })).error).toBe(false);
    expect(hub.store.computer(win.id)!.status).toBe("ready");
  });

  it("removing it closes the browser and deletes its folder", async () => {
    const folder = path.join(dir, "windows", win.id);
    await fs.stat(folder);
    await owner.request("DELETE", `/api/computers/${win.id}`);
    await waitFor(() => fs.stat(folder).then(() => false, () => true));
    expect(windows.get(win.id)!.running).toBe(false);
  });
});

describe("the computers table", () => {
  it("is rebuilt to allow windows, keeping computers, their history and who uses them", () => {
    const file = path.join(dir, "old.db");
    let db = openDb(file);
    db.prepare("INSERT INTO workspaces (id, name, created_at) VALUES ('ws', 'Lab', 'now')").run();
    const now = (db.prepare("SELECT sql FROM sqlite_master WHERE name = 'computers'").get() as { sql: string }).sql;
    // the table as it first shipped
    db.pragma("foreign_keys = OFF");
    db.exec("DROP TABLE computers");
    db.exec(now.replace("'window',", ""));
    db.pragma("foreign_keys = ON");
    db.prepare("INSERT INTO computers (id, workspace_id, name, kind, created_at) VALUES ('c1', 'ws', 'Desk', 'vm', 'now')").run();
    db.prepare("INSERT INTO agents (id, workspace_id, handle, name, harness, computer_id, created_at) VALUES ('a1', 'ws', 'a', 'A', 'custom', 'c1', 'now')").run();
    const add = "INSERT INTO computers (id, workspace_id, name, kind, created_at) VALUES ('c2', 'ws', 'Window', 'window', 'now')";
    expect(() => db.prepare(add).run()).toThrow(/CHECK/);
    db.close();

    db = openDb(file);
    expect(db.prepare("SELECT id, name, kind, status FROM computers").all()).toEqual([{ id: "c1", name: "Desk", kind: "vm", status: "ready" }]);
    expect(db.prepare("SELECT computer_id FROM agents WHERE id = 'a1'").get()).toEqual({ computer_id: "c1" });
    db.prepare(add).run();
    expect(db.pragma("foreign_key_check")).toEqual([]);
    const after = (db.prepare("SELECT sql FROM sqlite_master WHERE name = 'computers'").get() as { sql: string }).sql;
    db.close();
    // opening again leaves it alone
    db = openDb(file);
    expect((db.prepare("SELECT sql FROM sqlite_master WHERE name = 'computers'").get() as { sql: string }).sql).toBe(after);
    db.close();
  });
});
