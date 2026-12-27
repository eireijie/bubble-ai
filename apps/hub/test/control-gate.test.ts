import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import WebSocket, { WebSocketServer } from "ws";
import type { ComputerAction, ComputerSpec, DeviceCapabilities, VmConfig } from "@bubble-ai/core";
import { WispClient } from "@bubble-ai/sdk";
import { ComputerHost } from "../../node/src/computers/index.ts";
import type { Driver } from "../../node/src/computers/driver.ts";
import { NodeDaemon } from "../../node/src/daemon.ts";
import { buildHub } from "../src/app.ts";
import { vncAuthResponse } from "../src/vnc-relay.ts";
import type { Hub } from "../src/hub.ts";

// "Take control" enforced: what a viewer's live connection may send, and what an agent may do meanwhile.
vi.setConfig({ testTimeout: 30_000 });

const JPEG = Buffer.from("/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=", "base64");

/** What one connection to a computer's VNC server was sent. */
interface Conn {
  got: Buffer[];
  closed: boolean;
}
const conns: Conn[] = [];
let rfbPort = 0;

/** What reached the device as actions, and whose screen each was for. */
const acted: { action: string; screen?: string }[] = [];

class FakeHost extends ComputerHost {
  private fake: Driver = {
    label: "fake",
    screenSize: async () => ({ width: 1280, height: 800 }),
    screenshot: async () => ({ jpeg: JPEG, width: 1280, height: 800 }),
    move: async () => {},
    click: async () => {},
    mouse: async () => {},
    drag: async () => {},
    scroll: async () => {},
    type: async () => {},
    key: async () => {},
    open: async () => {},
    start: async () => {},
    stop: async () => {},
    status: async () => ({ status: "ready" as const, detail: "" }),
    vnc: async () => net.connect(rfbPort, "127.0.0.1"),
  };
  async capabilities(): Promise<DeviceCapabilities> {
    return { platform: "linux", arch: "x64", screen: { ok: false, detail: "none" }, vm: { ok: true, detail: "fake" } };
  }
  async driver(_spec: ComputerSpec): Promise<Driver> {
    return this.fake;
  }
  async act(spec: ComputerSpec, action: ComputerAction, screen?: string) {
    acted.push({ action: action.action, screen });
    return super.act(spec, action, screen);
  }
}

let dir: string;
let url: string;
let hub: Hub;
let close: () => Promise<void>;
let daemon: NodeDaemon;
let owner: WispClient;
let member: WispClient;
let rfb: net.Server;
let websockify: WebSocketServer;
/** what the cloud computer's screen was sent after the hub signed in */
const cloud: Conn = { got: [], closed: false };
let vmId: string;
let sharedId: string;
let cloudId: string;
let nova: { id: string; api: WispClient };
let pip: { id: string; api: WispClient };

const waitFor = async <T>(fn: () => Promise<T | undefined> | T | undefined, ms = 5000): Promise<T> => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("timed out");
};

// --- what a viewer sends -----------------------------------------------------------------------------

const CTRL = 0xffe3;
const key = (sym: number, down: boolean) => {
  const b = Buffer.alloc(8);
  b[0] = 4;
  b[1] = down ? 1 : 0;
  b.writeUInt32BE(sym, 4);
  return b;
};
const pointer = (x: number, y: number, mask: number) => {
  const b = Buffer.alloc(6);
  b[0] = 5;
  b[1] = mask;
  b.writeUInt16BE(x, 2);
  b.writeUInt16BE(y, 4);
  return b;
};
const paste = (text: string) => Buffer.concat([Buffer.from([6, 0, 0, 0, 0, 0, 0, text.length]), Buffer.from(text)]);
/** A request for a picture (always allowed), each one different: once it arrives, everything sent before it has. */
let marks = 0;
const marker = () => {
  const b = Buffer.from([3, 1, 0, 0, 0, 0, 0, 1, 0, 1]);
  b.writeUInt16BE(++marks, 2);
  return b;
};

/** A live view through the hub and the device to the computer's VNC server, its handshake sent. */
async function watch(who: WispClient, computerId: string, agent?: string) {
  const view = await who.request<{ url: string }>("POST", `/api/computers/${computerId}/view`, agent ? { agent } : {});
  const n = conns.length;
  const ws = new WebSocket(url.replace("http", "ws") + view.url);
  const closed = new Promise<{ code: number; reason: string }>((r) => ws.once("close", (code, reason) => r({ code, reason: reason.toString() })));
  await new Promise((r) => ws.once("open", r));
  const conn = await waitFor(() => conns[n]);
  return viewer(ws, conn, closed, Buffer.concat([Buffer.from("RFB 003.008\n"), Buffer.from([1, 1])]));
}

/** `skip`: bytes of the handshake the computer is expected to have had, not counted in what arrives after. */
function viewer(ws: WebSocket, conn: Conn, closed: Promise<{ code: number; reason: string }>, handshake: Buffer, skip = handshake.length) {
  ws.send(handshake);
  let read = skip;
  const all = () => Buffer.concat(conn.got);
  return {
    ws,
    conn,
    closed,
    send: (...messages: Buffer[]) => ws.send(Buffer.concat(messages)),
    /** what the computer got since last asked, up to and including `end` */
    async upTo(end: Buffer) {
      await waitFor(() => all().indexOf(end, read) >= 0 || undefined);
      const got = all().subarray(read, all().indexOf(end, read) + end.length);
      read += got.length;
      return got;
    },
    /** send `messages`, then a marker, and say what the computer got before the marker */
    async typed(...messages: Buffer[]) {
      const m = marker();
      ws.send(Buffer.concat([...messages, m]));
      return (await this.upTo(m)).subarray(0, -m.length);
    },
  };
}

const control = (who: WispClient, id: string, take: boolean, agent?: string) => who.request("POST", `/api/computers/${id}/control`, { take, ...(agent ? { agent } : {}) });
const held = (id: string) => (hub.computers as any).control.get(id) as { touched: number; screen?: string } | undefined;

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-gate-"));
  rfb = net.createServer((s) => {
    const conn: Conn = { got: [], closed: false };
    conns.push(conn);
    s.write("RFB 003.008\n");
    s.on("data", (d) => conn.got.push(d));
    s.on("close", () => (conn.closed = true));
    s.on("error", () => {});
  });
  await new Promise<void>((r) => rfb.listen(0, "127.0.0.1", r));
  rfbPort = (rfb.address() as net.AddressInfo).port;

  // a fake cloud computer's screen: signs the hub in by password, then keeps what it's sent
  websockify = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise<void>((r) => websockify.once("listening", r));
  websockify.on("connection", (s) => {
    const challenge = Buffer.from("0123456789abcdef");
    let step = 0;
    let got = Buffer.alloc(0);
    s.send("RFB 003.008\n");
    s.on("close", () => (cloud.closed = true));
    s.on("message", (d) => {
      got = Buffer.concat([got, Buffer.from(d as Buffer)]);
      if (step === 0 && got.length >= 12) (got = got.subarray(12)), (step = 1), s.send(Buffer.from([1, 2]));
      if (step === 1 && got.length >= 1) (got = got.subarray(1)), (step = 2), s.send(challenge);
      if (step === 2 && got.length >= 16) {
        const ok = got.subarray(0, 16).equals(vncAuthResponse(challenge, "pw/1"));
        (got = got.subarray(16)), (step = 3), s.send(Buffer.from([0, 0, 0, ok ? 0 : 1]));
      }
      if (step === 3 && got.length) cloud.got.push(got), (got = Buffer.alloc(0));
    });
  });

  const built = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
  hub = built.hub;
  hub.orgoWs = `ws://127.0.0.1:${(websockify.address() as net.AddressInfo).port}`;
  hub.fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = String(input);
    const json = (v: unknown) => new Response(JSON.stringify(v), { headers: { "content-type": "application/json" } });
    if (u.endsWith("/workspaces")) return json(init?.method === "GET" ? { workspaces: [] } : { id: "ws-orgo" });
    if (u.endsWith("/computers") && init?.method === "POST") return json({ id: "11111111-1111-4111-8111-111111111111", name: "c", status: "running", instance_id: "inst-1" });
    if (u.includes("/vnc-password")) return json({ password: "pw/1" });
    return json({ success: true });
  }) as typeof fetch;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  url = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  close = () => built.app.close();

  const setup = await (await fetch(url + "/api/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "me@example.com", name: "Me", password: "password123", features: "everything" }) })).json();
  owner = new WispClient({ url, token: setup.token });
  await owner.request("POST", "/api/members", { email: "m@example.com", name: "Mem", password: "password123", role: "member" });
  const login = await (await fetch(url + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "m@example.com", password: "password123" }) })).json();
  member = new WispClient({ url, token: login.token });

  const created = await owner.request("POST", "/api/nodes", { name: "box" });
  const nodeId = created.node.id;
  const nodeDir = path.join(dir, "node");
  daemon = new NodeDaemon({ hub: url, token: created.token, name: "box", dir: nodeDir, noPrepare: true }, () => {}, {}, new FakeHost({ dir: nodeDir }));
  daemon.start();
  await waitFor(() => hub.isNodeOnline(nodeId));
  // a member may use VMs on a shared device
  await owner.request("PATCH", `/api/nodes/${nodeId}`, { shared: true });

  vmId = (await owner.request("POST", "/api/computers", { kind: "vm", nodeId, name: "Desk" })).id;
  await waitFor(async () => (await owner.request("GET", `/api/computers/${vmId}`)).status === "ready");
  sharedId = (await owner.request("POST", "/api/computers", { kind: "vm", nodeId, name: "Shared" })).id;
  await waitFor(async () => (await owner.request("GET", `/api/computers/${sharedId}`)).status === "ready");
  hub.store.updateComputer(sharedId, { config: { ...(hub.store.computer(sharedId)!.config as VmConfig), shared: true } });
  const make = async (handle: string) => {
    const a = await owner.request("POST", "/api/agents", { handle, name: handle, harness: "custom", nodeId, computerId: sharedId });
    return { id: a.id as string, api: new WispClient({ url, token: (await owner.request("POST", `/api/agents/${a.id}/token`)).token }) };
  };
  nova = await make("nova");
  pip = await make("pip");
  // the device says each agent has a screen of its own here
  (daemon as unknown as { send: (m: unknown) => void }).send({ type: "agent_screens", computerId: sharedId, supported: true, agents: [] });
  await waitFor(() => hub.computers.view(hub.store.computer(sharedId)!).screens);

  await owner.request("PUT", "/api/settings/computers", { orgoApiKey: "sk_good" });
  cloudId = (await owner.request("POST", "/api/computers", { kind: "orgo", name: "Cloud" })).id;
});

afterAll(async () => {
  daemon?.stop();
  await close();
  rfb?.close();
  websockify?.close();
  await fs.rm(dir, { recursive: true, force: true });
});

describe("a live view and who has control", () => {
  it("lets someone without control look, but not act", async () => {
    const v = await watch(owner, vmId);
    expect(await v.typed(key(CTRL, true), pointer(5, 5, 1), paste("secret"), key(CTRL, false))).toEqual(Buffer.alloc(0));
    v.ws.close();
  });

  it("passes keys once they take control, and on handing back stops them and lets go of what's held", async () => {
    const v = await watch(owner, vmId);
    await control(owner, vmId, true);
    const typed = [key(CTRL, true), key(0x61, true), key(0x61, false), pointer(7, 8, 1)];
    expect(await v.typed(...typed)).toEqual(Buffer.concat(typed));
    await control(owner, vmId, false);
    // at once, without the viewer sending anything: the pointer comes up where it was, then the key
    expect(await v.upTo(key(CTRL, false))).toEqual(Buffer.concat([pointer(7, 8, 0), key(CTRL, false)]));
    expect(await v.typed(key(0x61, true), pointer(9, 9, 1))).toEqual(Buffer.alloc(0));
    v.ws.close();
  });

  it("is only for the person who took control, however many are watching", async () => {
    const mine = await watch(owner, vmId);
    const theirs = await watch(member, vmId);
    await control(owner, vmId, true);
    expect(await theirs.typed(key(0x62, true), pointer(1, 2, 1))).toEqual(Buffer.alloc(0));
    expect(await mine.typed(key(0x61, true), key(0x61, false))).toEqual(Buffer.concat([key(0x61, true), key(0x61, false)]));
    // the other takes over once the first has left it alone long enough: what the first held comes up
    expect(await mine.typed(key(CTRL, true))).toEqual(key(CTRL, true));
    held(vmId)!.touched -= 11 * 60_000;
    await control(member, vmId, true);
    expect(await mine.upTo(key(CTRL, false))).toEqual(key(CTRL, false));
    expect(await theirs.typed(key(0x62, true), key(0x62, false))).toEqual(Buffer.concat([key(0x62, true), key(0x62, false)]));
    await control(member, vmId, false);
    mine.ws.close();
    theirs.ws.close();
  });

  it("counts typing as using it, so an agent can't take the computer back from someone typing", async () => {
    const v = await watch(owner, sharedId, nova.id);
    await control(owner, sharedId, true, nova.id);
    expect(await v.typed(key(CTRL, true))).toEqual(key(CTRL, true));
    held(sharedId)!.touched -= 29_000;
    await v.typed(key(0x61, true));
    await expect(nova.api.request("POST", "/api/computers/mine/act", { action: { action: "click", x: 1, y: 1 } })).rejects.toThrow(/Me is using Shared/);
    // left alone for half a minute, the agent has it back, and what was held comes up
    held(sharedId)!.touched -= 31_000;
    await nova.api.request("POST", "/api/computers/mine/act", { action: { action: "click", x: 1, y: 1 } });
    expect(await v.upTo(key(CTRL, false))).toEqual(Buffer.concat([key(0x61, false), key(CTRL, false)]));
    expect(held(sharedId)).toBeUndefined();
    v.ws.close();
  });

  it("releases what's held when control runs out unused", async () => {
    const v = await watch(owner, vmId);
    await control(owner, vmId, true);
    expect(await v.typed(key(CTRL, true))).toEqual(key(CTRL, true));
    held(vmId)!.touched -= 11 * 60_000;
    (hub.computers as any).sweep();
    expect(await v.upTo(key(CTRL, false))).toEqual(key(CTRL, false));
    v.ws.close();
  });

  it("lets go of what a viewer left held before closing its connection", async () => {
    const v = await watch(owner, vmId);
    await control(owner, vmId, true);
    expect(await v.typed(key(CTRL, true), pointer(3, 4, 1))).toEqual(Buffer.concat([key(CTRL, true), pointer(3, 4, 1)]));
    v.ws.close();
    expect(await v.upTo(key(CTRL, false))).toEqual(Buffer.concat([pointer(3, 4, 0), key(CTRL, false)]));
    await waitFor(() => v.conn.closed || undefined);
    await control(owner, vmId, false);
  });

  it("closes a view that sends what it won't relay, with the reason", async () => {
    const v = await watch(owner, vmId);
    v.send(Buffer.from([7, 0, 0, 0]));
    expect(await v.closed).toEqual({ code: 4400, reason: "The viewer sent a message Bubble AI doesn't relay (type 7)." });
    await waitFor(() => v.conn.closed || undefined);
  });

  it("holds a cloud computer's view to the same", async () => {
    const view = await owner.request<{ url: string }>("POST", `/api/computers/${cloudId}/view`);
    const ws = new WebSocket(url.replace("http", "ws") + view.url);
    const closed = new Promise<{ code: number; reason: string }>((r) => ws.once("close", (code, reason) => r({ code, reason: reason.toString() })));
    const from: Buffer[] = [];
    ws.on("message", (d) => from.push(Buffer.from(d as Buffer)));
    await waitFor(() => from.length || undefined);
    ws.send("RFB 003.008\n");
    await waitFor(() => from.length > 1 || undefined);
    // the hub's handshake: the security choice (the hub lets the viewer in), then ClientInit onwards is the screen's
    ws.send(Buffer.from([1]));
    await waitFor(() => from.length > 2 || undefined);
    const v = viewer(ws, cloud, closed, Buffer.from([1]));
    expect(await v.typed(key(CTRL, true), pointer(1, 1, 1))).toEqual(Buffer.alloc(0));
    await control(owner, cloudId, true);
    expect(await v.typed(key(CTRL, true))).toEqual(key(CTRL, true));
    await control(owner, cloudId, false);
    expect(await v.upTo(key(CTRL, false))).toEqual(key(CTRL, false));
    ws.close();
  });
});

describe("each agent's own screen", () => {
  it("control of one agent's screen doesn't reach another's", async () => {
    const onNova = await watch(owner, sharedId, nova.id);
    const onPip = await watch(owner, sharedId, pip.id);
    await control(owner, sharedId, true, nova.id);
    expect(await onPip.typed(key(0x61, true), pointer(1, 1, 1))).toEqual(Buffer.alloc(0));
    expect(await onNova.typed(key(0x61, true), key(0x61, false))).toEqual(Buffer.concat([key(0x61, true), key(0x61, false)]));
    // the same over the API: naming a screen means control of that one
    const act = (agent?: string) => owner.request("POST", `/api/computers/${sharedId}/act`, { action: { action: "type", text: "hi" }, ...(agent ? { agent } : {}) });
    await expect(act(pip.id)).rejects.toThrow(/take control/);
    acted.length = 0;
    await act(nova.id);
    // an app that names no screen (the iPhone, from a chat card) still reaches the shared one, as before
    await act();
    expect(acted).toEqual([{ action: "type", screen: nova.id }, { action: "type", screen: undefined }]);
    await control(owner, sharedId, false);
    await expect(act()).rejects.toThrow(/take control/);
    onNova.ws.close();
    onPip.ws.close();
  });

  it("moves control to the screen you take next, and lets go on the one you left", async () => {
    const onNova = await watch(owner, sharedId, nova.id);
    const onPip = await watch(owner, sharedId, pip.id);
    await control(owner, sharedId, true, nova.id);
    expect((await owner.request("GET", `/api/computers/${sharedId}`)).controller).toMatchObject({ kind: "user", screen: nova.id });
    expect(await onNova.typed(key(CTRL, true))).toEqual(key(CTRL, true));
    expect(await control(owner, sharedId, true, pip.id)).toMatchObject({ controller: { screen: pip.id } });
    expect(await onNova.upTo(key(CTRL, false))).toEqual(key(CTRL, false));
    expect(await onNova.typed(key(0x61, true))).toEqual(Buffer.alloc(0));
    expect(await onPip.typed(key(0x61, true), key(0x61, false))).toEqual(Buffer.concat([key(0x61, true), key(0x61, false)]));
    expect((await owner.request<{ text: string }[]>("GET", `/api/computers/${sharedId}/log`)).map((l) => l.text)).toContain("Took control of pip's screen");
    // the shared screen, named by no one's agent
    expect((await control(owner, sharedId, true)).controller).not.toHaveProperty("screen");
    expect(await onPip.typed(key(0x62, true))).toEqual(Buffer.alloc(0));
    await control(owner, sharedId, false);
    onNova.ws.close();
    onPip.ws.close();
  });

  it("tells an agent whether its screen is free before its browser acts", async () => {
    const free = (who: WispClient) => who.request("GET", "/api/computers/mine/free");
    await expect(free(nova.api)).resolves.toEqual({ ok: true });
    await nova.api.computerHelp("Sign in to the shop for me.");
    await control(owner, sharedId, true, nova.id);
    await expect(free(nova.api)).rejects.toMatchObject({ status: 409, message: "Me is using Shared right now. Wait until they hand it back (you'll hear from them), or ask them in chat." });
    await expect(free(pip.api)).resolves.toEqual({ ok: true });
    held(sharedId)!.touched -= 31_000;
    await expect(free(nova.api)).resolves.toEqual({ ok: true });
    expect((await owner.request("GET", `/api/computers/${sharedId}`)).controller).toBeNull();
    // it went ahead, so it no longer needs the hand it asked for
    expect((await owner.request("GET", `/api/computers/${sharedId}`)).help).toBeNull();
    await expect(free(owner)).rejects.toThrow(/agents only/);
  });
});
