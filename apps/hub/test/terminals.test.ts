import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { readTunnelFrame, tunnelFrame, type Computer } from "@bubble-ai/core";
import { buildHub } from "../src/app.ts";
import { harnessOn } from "../src/terminals.ts";

// VM terminal relay/authentication with a fake device. Native PTY behavior is tested in node/test/terminals.
let built: Awaited<ReturnType<typeof buildHub>>, dir: string, base: string, owner: string, member: string, vm: Computer, host: Computer, node: WebSocket;
const received: any[] = [];
const api = async (method: string, route: string, body?: unknown, token = owner) => {
  const r = await fetch(base + route, { method, headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, data: await r.json() };
};
const wait = async (fn: () => any) => { for (let i = 0; i < 200; i++) { const v = fn(); if (v) return v; await new Promise(r => setTimeout(r, 10)); } throw Error("timed out"); };
async function pane(ticket?: string) {
  const url = ticket ?? (await api("POST", `/api/computers/${vm.id}/terminal`, { session: "qa" })).data.url;
  const ws = new WebSocket(base.replace("http", "ws") + url);
  const p = { ws, control: [] as any[], text: "", closed: 0 };
  ws.on("message", (data, binary) => { if (binary) p.text += data.toString(); else p.control.push(JSON.parse(data.toString())); });
  ws.on("close", code => p.closed = code);
  await wait(() => p.control.some(c => c.type === "ready") || p.closed);
  return p;
}
beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-vm-terminals-"));
  built = await buildHub({ dataDir: dir, setupCode: false }); await built.app.listen({ host: "127.0.0.1", port: 0 });
  base = `http://127.0.0.1:${(built.app.server.address() as any).port}`;
  owner = (await api("POST", "/api/setup", { email: "o@example.test", name: "Owner", password: "password123", features: "everything" }, "")).data.token;
  const invite = (await api("POST", "/api/invites", { role: "member" })).data;
  member = (await api("POST", "/api/invites/accept", { code: invite.code, email: "m@example.test", name: "Member", password: "password123" }, "")).data.token;
  const made = (await api("POST", "/api/nodes", { name: "VM host" })).data;
  vm = built.hub.store.createComputer({ workspaceId: made.node.workspaceId, name: "QA guest", kind: "vm", nodeId: made.node.id, config: {} });
  host = built.hub.store.createComputer({ workspaceId: made.node.workspaceId, name: "Legacy host", kind: "device", nodeId: made.node.id, config: {} });
  node = new WebSocket(base.replace("http", "ws") + "/ws/node", { headers: { authorization: `Bearer ${made.token}` } });
  node.on("message", (raw, binary) => {
    if (binary) { const f = readTunnelFrame(new Uint8Array(raw as Buffer)); if (f) node.send(tunnelFrame(f.tunnelId, f.payload)); return; }
    const m = JSON.parse(raw.toString()); received.push(m);
    if (m.type === "term_open") node.send(JSON.stringify({ type: "term_ready", termId: m.termId, resumed: false }));
  });
  await new Promise(r => node.once("open", r));
  node.send(JSON.stringify({ type: "hello", nodeName: "VM host", harnesses: [] }));
  node.send(JSON.stringify({ type: "capabilities", capabilities: { platform: "linux", arch: "x64", screen: { ok: true, detail: "legacy" }, vm: { ok: true, detail: "fake" } } }));
  await wait(() => built.hub.isNodeOnline(made.node.id));
});
afterAll(async () => { node.close(); await new Promise(r => node.once("close", r)); await built.app.close(); await fs.rm(dir, { recursive: true, force: true }); });

describe("dedicated VM terminal relay", () => {
  it("relays guest bytes and validated resize messages, then closes the remote pane", async () => {
    const p = await pane(); expect(p.control[0]).toEqual({ type: "ready", resumed: false });
    p.ws.send(Buffer.from("synthetic terminal bytes")); await wait(() => p.text.includes("synthetic terminal bytes"));
    p.ws.send(JSON.stringify({ type: "resize", cols: 120, rows: 40 })); await wait(() => received.some(m => m.type === "term_resize" && m.cols === 120 && m.rows === 40));
    p.ws.send(JSON.stringify({ type: "end" })); await wait(() => p.closed); await wait(() => received.some(m => m.type === "term_close" && m.end));
    expect(received.filter(m => m.type === "term_open").every(m => m.computer.kind === "vm")).toBe(true);
  });
  it("consumes tickets once, rejects missing tickets and checks device ownership", async () => {
    const url = (await api("POST", `/api/computers/${vm.id}/terminal`, {})).data.url;
    const first = await pane(url); first.ws.close(); await wait(() => first.closed);
    expect((await pane(url)).closed).toBe(4401);
    expect((await pane(`/ws/terminals/${vm.id}`)).closed).toBe(4401);
    expect((await api("POST", `/api/computers/${vm.id}/terminal`, {}, member)).status).toBe(403);
  });
  it("revokes active guest terminals when Code is removed", async () => {
    const p = await pane(); await api("PUT", "/api/features", { code: false }); await wait(() => p.closed);
    expect(p.closed).toBe(4403); expect((await api("POST", `/api/computers/${vm.id}/terminal`, {})).status).toBe(403);
    await api("PUT", "/api/features", { code: true });
  });
  it("never offers or silently creates a host shell", async () => {
    expect((await api("POST", `/api/computers/${host.id}/terminal`, {})).status).toBe(410);
    built.hub.store.deleteComputer(host.id);
    const list = (await api("GET", "/api/terminals")).data;
    expect(list.some((c: any) => c.kind === "device")).toBe(false);
    expect(built.hub.store.computersOnNode(vm.nodeId!).some(c => c.kind === "device")).toBe(false);
    expect((await api("GET", "/api/terminals", undefined, member)).data).toEqual([]);
  });
  it("uses only the terminal owner's provider connection", async () => {
    const hub = built.hub, ws = vm.workspaceId;
    const ownerId = (await api("GET", "/api/me")).data.user.id;
    const memberId = (await api("GET", "/api/me", undefined, member)).data.user.id;
    hub.models.create({ workspaceId: ws, userId: memberId, provider: "openai", kind: "key", label: "theirs", secret: { key: "synthetic-member" } });
    expect(hub.terminalCredential(vm, ownerId, "codex")).toBeNull();
    const mine = hub.models.create({ workspaceId: ws, userId: ownerId, provider: "openai", kind: "key", label: "mine", secret: { key: "synthetic-owner" } });
    expect(hub.terminalCredential(vm, ownerId, "codex")).toMatchObject({ connectionId: mine });
  });
  it("distinguishes a host harness beside a VM from one running inside it", async () => {
    const hub = built.hub; expect(harnessOn(hub, vm, "codex")).toEqual({});
    const a = (await api("POST", "/api/agents", { handle: "atlas", name: "Atlas", harness: "codex", nodeId: vm.nodeId, computerId: vm.id, greet: "later" })).data;
    expect(harnessOn(hub, vm, "codex")).toEqual({ harnessOn: "VM host" });
    hub.store.updateAgent(a.id, { settings: { runIn: "computer" } }); expect(harnessOn(hub, vm, "codex")).toEqual({});
  });
});
