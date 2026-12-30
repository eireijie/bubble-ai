import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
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

/** what the fake browser says typing goes to */
const BOX = { secret: true, role: "textbox", name: "Password", url: "https://shop.example/", title: "Shop" };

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
    openSignIn: async () => {},
    start: async () => {},
    stop: async () => {},
    status: async () => ({ status: "ready" as const, detail: "" }),
    focused: async () => BOX,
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
let nodeId: string;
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

const control = (who: WispClient, id: string, take: boolean, agent?: string, still?: boolean) => who.request("POST", `/api/computers/${id}/control`, { take, ...(agent ? { agent } : {}), ...(still ? { still } : {}) });
const held = (id: string) => (hub.computers as any).control.get(id) as { id: string; touched: number; seen?: number; left?: number; screen?: string } | undefined;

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
  nodeId = created.node.id;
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
    held(sharedId)!.touched -= 9 * 60_000;
    await v.typed(key(0x61, true));
    await expect(nova.api.request("POST", "/api/computers/mine/act", { action: { action: "click", x: 1, y: 1 } })).rejects.toThrow(/Me is using Shared/);
    // left alone for as long as "Give control back after" says, the agent has it back, and what was held comes up
    held(sharedId)!.touched -= 11 * 60_000;
    await nova.api.request("POST", "/api/computers/mine/act", { action: { action: "click", x: 1, y: 1 } });
    expect(await v.upTo(key(CTRL, false))).toEqual(Buffer.concat([key(0x61, false), key(CTRL, false)]));
    expect(held(sharedId)).toBeUndefined();
    v.ws.close();
  });

  it("keeps agents waiting as long as Give control back after says", async () => {
    await owner.request("PUT", "/api/settings/computers", { controlIdleMinutes: 30 });
    const v = await watch(owner, sharedId, nova.id);
    await control(owner, sharedId, true, nova.id);
    const free = () => nova.api.request("GET", "/api/computers/mine/free");
    held(sharedId)!.touched -= 29 * 60_000;
    await expect(free()).rejects.toMatchObject({ status: 409 });
    held(sharedId)!.touched -= 2 * 60_000;
    await expect(free()).resolves.toEqual({ ok: true, marks: false });
    await owner.request("PUT", "/api/settings/computers", { controlIdleMinutes: 10 });
    v.ws.close();
  });

  it("doesn't keep agents waiting long for someone whose view closed without handing back", async () => {
    const free = () => nova.api.request("GET", "/api/computers/mine/free");
    const v = await watch(owner, sharedId, nova.id);
    await control(owner, sharedId, true, nova.id);
    held(sharedId)!.touched -= 3 * 60_000;
    // still watching: only the idle time counts
    await expect(free()).rejects.toMatchObject({ status: 409 });
    v.ws.close();
    await waitFor(() => held(sharedId)?.seen);
    // a moment's grace to come back (a phone fetching a sign-in code, a reload)
    await expect(free()).rejects.toMatchObject({ status: 409 });
    held(sharedId)!.seen! -= 3 * 60_000;
    held(sharedId)!.touched -= 3 * 60_000;
    // back again: a new view means they're here
    const again = await watch(owner, sharedId, nova.id);
    await expect(free()).rejects.toMatchObject({ status: 409 });
    again.ws.close();
    await waitFor(() => (held(sharedId)!.seen! > Date.now() - 60_000 ? true : undefined));
    held(sharedId)!.seen! -= 3 * 60_000;
    // the sweep gives it back too, so the page doesn't go on saying they have it
    (hub.computers as any).sweep();
    expect(held(sharedId)).toBeUndefined();
    await expect(free()).resolves.toEqual({ ok: true, marks: false });
  });

  it("holds an agent whose action was already waiting its turn when you took over", async () => {
    const spy = vi.spyOn(hub.computers, "takeScreen").mockImplementationOnce(async () => void (await control(owner, sharedId, true, nova.id)));
    acted.length = 0;
    await expect(nova.api.request("POST", "/api/computers/mine/act", { action: { action: "click", x: 1, y: 1 } })).rejects.toThrow(/Me is using Shared/);
    expect(acted).toEqual([]);
    spy.mockRestore();
    await control(owner, sharedId, false);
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
  it("holds every agent, and has every screen, when control is of the computer as a whole", async () => {
    const onPip = await watch(owner, sharedId, pip.id);
    // the Computers page and the iPhone app name no agent's screen
    await control(owner, sharedId, true);
    for (const who of [nova, pip]) {
      await expect(who.api.request("GET", "/api/computers/mine/free")).rejects.toMatchObject({ status: 409 });
      await expect(who.api.request("POST", "/api/computers/mine/act", { action: { action: "click", x: 1, y: 1 } })).rejects.toThrow(/Me is using Shared/);
    }
    expect(await onPip.typed(key(0x61, true), key(0x61, false))).toEqual(Buffer.concat([key(0x61, true), key(0x61, false)]));
    // using one agent's screen doesn't let go of the others
    await control(owner, sharedId, true, pip.id);
    await expect(nova.api.request("GET", "/api/computers/mine/free")).rejects.toMatchObject({ status: 409 });
    await control(owner, sharedId, false);
    // the live view saying you're still using it, arriving late, doesn't take it again
    await control(owner, sharedId, true, undefined, true);
    expect(held(sharedId)).toBeUndefined();
    onPip.ws.close();
  });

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
    // the whole computer, which names no agent's screen, and has them all
    expect((await control(owner, sharedId, true)).controller).not.toHaveProperty("screen");
    expect(await onNova.typed(key(0x62, true), key(0x62, false))).toEqual(Buffer.concat([key(0x62, true), key(0x62, false)]));
    await control(owner, sharedId, false);
    onNova.ws.close();
    onPip.ws.close();
  });

  it("tells an agent whether its screen is free before its browser acts", async () => {
    const free = (who: WispClient) => who.request("GET", "/api/computers/mine/free");
    await expect(free(nova.api)).resolves.toEqual({ ok: true, marks: false });
    await nova.api.computerHelp("Sign in to the shop for me.");
    await control(owner, sharedId, true, nova.id);
    await expect(free(nova.api)).rejects.toMatchObject({ status: 409, message: "Me is using Shared right now, so nothing was done. Tell them you're waiting, or try again later." });
    await expect(free(pip.api)).resolves.toEqual({ ok: true, marks: false });
    held(sharedId)!.touched -= 11 * 60_000;
    await expect(free(nova.api)).resolves.toEqual({ ok: true, marks: false });
    expect((await owner.request("GET", `/api/computers/${sharedId}`)).controller).toBeNull();
    // it went ahead, so it no longer needs the hand it asked for
    expect((await owner.request("GET", `/api/computers/${sharedId}`)).help).toBeNull();
    await expect(free(owner)).rejects.toThrow(/agents only/);
  });
});

describe("which box typing goes to, for recording", () => {
  const focused = (who: WispClient, computerId: string, agent?: string) => who.request("POST", `/api/computers/${computerId}/act`, { action: { action: "focused" }, ...(agent ? { agent } : {}) });

  it("answers without control, for the screen named, and null where nothing can tell", async () => {
    acted.length = 0;
    expect(await focused(owner, vmId)).toEqual({ focused: BOX });
    expect(await focused(member, sharedId, pip.id)).toEqual({ focused: BOX });
    expect(acted).toEqual([{ action: "focused", screen: undefined }, { action: "focused", screen: pip.id }]);
    // a cloud computer can't say
    expect(await focused(owner, cloudId)).toEqual({ focused: null });
  });

  it("is for people who may use the computer, and never for agents", async () => {
    await owner.request("PATCH", `/api/nodes/${nodeId}`, { shared: false });
    await expect(focused(member, vmId)).rejects.toThrow(/Only Me can use it/);
    await owner.request("PATCH", `/api/nodes/${nodeId}`, { shared: true });
    await expect(nova.api.request("POST", "/api/computers/mine/act", { action: { action: "focused" } })).rejects.toThrow(/recording/);
  });
});

describe("signing an agent's app in", () => {
  it("opens on the shared screen and holds nobody who has a screen of their own", async () => {
    await owner.request("POST", `/api/agents/${nova.id}/signin`);
    expect((await owner.request("GET", `/api/computers/${sharedId}`)).controller).toMatchObject({ kind: "user" });
    for (const who of [nova, pip]) await expect(who.api.request("GET", "/api/computers/mine/free")).resolves.toEqual({ ok: true, marks: false });
    // the person can type there, and saying they're still there doesn't turn it into a hold on everyone
    acted.length = 0;
    await control(owner, sharedId, true, undefined, true);
    const type = (agent?: string) => owner.request("POST", `/api/computers/${sharedId}/act`, { action: { action: "type", text: "hi" }, ...(agent ? { agent } : {}) });
    await type();
    await expect(type(nova.id)).rejects.toThrow(/take control/);
    expect(acted).toEqual([{ action: "type", screen: undefined }]);
    await expect(nova.api.request("GET", "/api/computers/mine/free")).resolves.toEqual({ ok: true, marks: false });
    // pressing Take over does
    await control(owner, sharedId, true);
    await expect(nova.api.request("GET", "/api/computers/mine/free")).rejects.toMatchObject({ status: 409 });
    await control(owner, sharedId, false);
  });

  it("doesn't let go of a hold on the whole computer", async () => {
    await control(owner, sharedId, true);
    await owner.request("POST", `/api/agents/${nova.id}/signin`);
    await expect(pip.api.request("GET", "/api/computers/mine/free")).rejects.toMatchObject({ status: 409 });
    await control(owner, sharedId, false);
  });

  it("holds the agent where agents have no screens of their own", async () => {
    const screens = (supported: boolean) => (daemon as unknown as { send: (m: unknown) => void }).send({ type: "agent_screens", computerId: sharedId, supported, agents: [] });
    screens(false);
    await waitFor(() => !hub.computers.view(hub.store.computer(sharedId)!).screens);
    await owner.request("POST", `/api/agents/${nova.id}/signin`);
    await expect(nova.api.request("GET", "/api/computers/mine/free")).rejects.toMatchObject({ status: 409 });
    await control(owner, sharedId, false);
    screens(true);
    await waitFor(() => hub.computers.view(hub.store.computer(sharedId)!).screens);
  });
});

describe("leaving a screen's page", () => {
  it("gives the computer back once no other window of theirs has it open", async () => {
    const other = await watch(owner, sharedId, nova.id);
    const leave = () => owner.request("POST", `/api/computers/${sharedId}/control`, { take: false, left: true });
    await control(owner, sharedId, true);
    expect((await leave()).controller).toMatchObject({ kind: "user" });
    other.ws.close();
    await other.closed;
    await waitFor(() => !hub.computers.isViewing(sharedId, held(sharedId)!.id));
    expect((await leave()).controller).toBeNull();
  });

  const leaves = () => owner.request("POST", `/api/computers/${sharedId}/control`, { take: false, left: true });
  const free = () => nova.api.request("GET", "/api/computers/mine/free");
  /** as if they had been gone this long */
  const later = (ms: number) => {
    const h = held(sharedId);
    if (h) (h.touched -= ms), (h.seen = (h.seen ?? 0) - ms), h.left && (h.left -= ms);
  };

  it("doesn't count another agent's screen, which shows them nothing they have", async () => {
    const onPip = await watch(owner, sharedId, pip.id);
    await control(owner, sharedId, true, nova.id);
    expect((await leaves()).controller).toBeNull();
    await expect(free()).resolves.toEqual({ ok: true, marks: false });
    onPip.ws.close();
    await onPip.closed;
  });

  it("gives it back in a moment when the page goes first and its live view closes after", async () => {
    const v = await watch(owner, sharedId, nova.id);
    await control(owner, sharedId, true, nova.id);
    expect((await leaves()).controller).toMatchObject({ kind: "user" });
    later(10_000);
    // the view is still there, so they have it
    await expect(free()).rejects.toMatchObject({ status: 409 });
    v.ws.close();
    await v.closed;
    await waitFor(() => !hub.computers.isViewing(sharedId, held(sharedId)!.id));
    await expect(free()).rejects.toMatchObject({ status: 409 });
    later(6000);
    await expect(free()).resolves.toEqual({ ok: true, marks: false });
    expect(held(sharedId)).toBeUndefined();
  });

  it("keeps it for someone who only loaded the page again", async () => {
    const v = await watch(owner, sharedId, nova.id);
    await control(owner, sharedId, true, nova.id);
    await leaves();
    v.ws.close();
    await v.closed;
    const again = await watch(owner, sharedId, nova.id);
    again.ws.close();
    await again.closed;
    await waitFor(() => !hub.computers.isViewing(sharedId, held(sharedId)!.id));
    // the couple of minutes anyone gets, not the moment of someone who left
    later(60_000);
    await expect(free()).rejects.toMatchObject({ status: 409 });
    await control(owner, sharedId, false);
  });
});

describe("control with no live view open", () => {
  const free = () => nova.api.request("GET", "/api/computers/mine/free");

  it("ends a couple of minutes after it was taken or last used", async () => {
    await control(owner, sharedId, true, nova.id);
    held(sharedId)!.touched -= 60_000;
    await expect(free()).rejects.toMatchObject({ status: 409 });
    held(sharedId)!.touched -= 2 * 60_000;
    await expect(free()).resolves.toEqual({ ok: true, marks: false });
  });

  it("goes on while its picture is being asked for (the iPhone app watches that way)", async () => {
    await control(owner, sharedId, true, nova.id);
    held(sharedId)!.touched -= 5 * 60_000;
    const login = (owner as unknown as { opts: { token: string } }).opts.token;
    expect((await fetch(`${url}/api/computers/${sharedId}/screen`, { headers: { authorization: `Bearer ${login}` } })).status).toBe(200);
    await expect(free()).rejects.toMatchObject({ status: 409 });
    await control(owner, sharedId, false);
  });
});

describe("an agent that was refused", () => {
  let me: string;
  let ws: string;
  const dm = (agent: string) => hub.store.dmChannel(ws, me, agent).id;
  const lines = async (chat: string) => (await owner.messages(chat, { limit: 50 })).messages.filter((m) => m.author.id === "system").map((m) => (m.parts[0] as { text: string }).text);
  /** How often it was woken, and for whom. */
  const woken = (agent: string) => (hub.store.db.prepare("SELECT r.requested_by AS who FROM runs r JOIN messages m ON m.id = r.trigger_message_id WHERE r.agent_id = ? AND m.author_id = 'system'").all(agent) as { who: string }[]).map((r) => r.who);
  const say = (channelId: string, body: string, author = me, threadId: string | null = null) => hub.store.insertMessage({ channelId, threadId, author: { kind: "user", id: author }, body });
  /** A run of its own, asked for in this chat, that tries the computer while someone has it. */
  const asked = (agent: typeof nova, o: { chat?: string; kind?: "background" } = {}) => {
    const channelId = o.chat ?? dm(agent.id);
    const id = hub.store.createRun({ agentId: agent.id, channelId, threadId: null, triggerMessageId: say(channelId, `${o.chat ? `@${hub.store.agent(agent.id)!.handle} ` : ""}click the button`).id, hop: 0, requestedBy: me, ...(o.kind ? { kind: o.kind } : {}) });
    hub.store.setRunStatus(id, "running");
    return { id, end: (how: "done" | "cancelled" = "done") => (hub.store.setRunStatus(id, how), hub.computers.runEnded(id)) };
  };
  const tries = (who: typeof nova) => who.api.request("GET", "/api/computers/mine/free").then(() => "", (e) => (e as Error).message);
  /** Refused while the owner has the whole computer, and its run is over. */
  const refused = async (agent: typeof nova, o: Parameters<typeof asked>[1] = {}) => {
    const run = asked(agent, o);
    expect(await tries(agent)).toMatch(/is using Shared/);
    run.end();
    return run;
  };
  const takeOver = () => control(owner, sharedId, true);
  const handBack = () => control(owner, sharedId, false);

  beforeEach(async () => {
    ws = hub.store.agent(nova.id)!.workspaceId;
    me = hub.store.members(ws).find((m) => m.role === "owner")!.id;
    await handBack();
    for (const t of ["runs", "messages"]) hub.store.db.prepare(`DELETE FROM ${t}`).run();
  });

  it("hears that it will, and is woken once when the computer is handed back", async () => {
    const run = asked(nova);
    await takeOver();
    expect(await tries(nova)).toMatch(/Tell them you're waiting\. You'll hear when it's free/);
    await tries(nova);
    run.end();
    await handBack();
    expect(await lines(dm(nova.id))).toEqual(["Me handed Shared back."]);
    expect(woken(nova.id)).toEqual([me]);
    await takeOver();
    await handBack();
    expect(woken(nova.id)).toHaveLength(1);
  });

  it("is woken when control runs out, or moves to another agent's screen", async () => {
    await control(owner, sharedId, true, nova.id);
    await refused(nova);
    held(sharedId)!.touched -= 11 * 60_000;
    (hub.computers as any).sweep();
    expect(await lines(dm(nova.id))).toEqual(["Shared is free again."]);
    await control(owner, sharedId, true, nova.id);
    await refused(nova);
    await control(owner, sharedId, true, pip.id);
    expect(woken(nova.id)).toHaveLength(2);
    await handBack();
    expect(woken(nova.id)).toHaveLength(2);
  });

  it("is woken in every chat it was refused in, and two agents in one chat read one line", async () => {
    const team = (await owner.request("POST", "/api/channels", { name: "ops", members: [{ kind: "agent", id: nova.id }, { kind: "agent", id: pip.id }] })).id;
    await takeOver();
    await refused(nova);
    await refused(nova, { chat: team });
    await refused(pip, { chat: team });
    await handBack();
    expect(await lines(dm(nova.id))).toEqual(["Me handed Shared back."]);
    expect(await lines(team)).toEqual(["Me handed Shared back."]);
    expect([woken(nova.id).length, woken(pip.id).length]).toEqual([2, 1]);
  });

  it("does the work once when the computer comes back while it's still working", async () => {
    await takeOver();
    const again = asked(nova);
    await tries(nova);
    await handBack();
    expect(await tries(nova)).toBe("");
    again.end();
    expect(woken(nova.id)).toEqual([]);

    // it didn't try again by itself: woken once it's done, unless the computer was taken again
    await takeOver();
    const waits = asked(pip);
    await tries(pip);
    await handBack();
    expect(woken(pip.id)).toEqual([]);
    await takeOver();
    waits.end();
    expect(woken(pip.id)).toEqual([]);
    await handBack();
    expect(woken(pip.id)).toEqual([me]);

    await takeOver();
    const last = asked(nova);
    await tries(nova);
    await handBack();
    last.end();
    expect(woken(nova.id)).toEqual([me]);
  });

  it("isn't woken once the person called it off, asked it for something else there or took their message back", async () => {
    const quiet = async (then: (run: { id: string }) => void) => {
      await takeOver();
      then(await refused(nova));
      await handBack();
      expect(woken(nova.id)).toEqual([]);
    };
    for (const off of ["never mind, don't do it", "/stop", "/new tell me a joke"]) await quiet(() => say(dm(nova.id), off));
    await quiet(() => asked(nova).end());
    await quiet((run) => hub.store.setRunStatus(run.id, "cancelled"));
    await quiet((run) => hub.store.deleteMessage(hub.store.run(run.id)!.triggerMessageId));
  });

  it("goes on after other talk in a team's chat, but not once it's called off there", async () => {
    const team = (await owner.request("POST", "/api/channels", { name: "sales", members: [{ kind: "agent", id: nova.id }, { kind: "agent", id: pip.id }] })).id;
    const sam = hub.store.members(ws).find((m) => m.email === "m@example.com")!.id;
    const after = async (...said: [string, string?][]) => {
      const before = woken(nova.id).length;
      await takeOver();
      await refused(nova, { chat: team });
      for (const [body, author] of said) say(team, body, author);
      await handBack();
      return woken(nova.id).length > before;
    };
    expect(await after(["lunch?"], ["@pip never mind"], ["@pip /stop"], ["never mind", sam])).toBe(true);
    for (const off of ["never mind", "@nova stop", "@nova /stop"]) expect(await after([off]), off).toBe(false);
  });

  it("isn't woken where it no longer is, or when it moved to another computer", async () => {
    const team = (await owner.request("POST", "/api/channels", { name: "old", members: [{ kind: "agent", id: nova.id }, { kind: "agent", id: pip.id }] })).id;
    await takeOver();
    await refused(nova, { chat: team });
    await owner.request("DELETE", `/api/channels/${team}/members/agent/${nova.id}`);
    await refused(pip);
    hub.store.updateAgent(pip.id, { computerId: vmId });
    await handBack();
    hub.store.updateAgent(pip.id, { computerId: sharedId });
    expect([...woken(nova.id), ...woken(pip.id)]).toEqual([]);

    // only mentioned there, it never was in it
    await takeOver();
    await refused(nova, { chat: team });
    await handBack();
    expect(woken(nova.id)).toEqual([me]);
  });

  it("isn't woken if it asked for that hand, or was checking on its own", async () => {
    const run = asked(nova);
    await nova.api.computerHelp("Sign in for me.");
    await takeOver();
    await tries(nova);
    run.end();
    await handBack();
    expect(woken(nova.id)).toEqual([]);

    const check = asked(nova, { kind: "background" });
    await takeOver();
    expect(await tries(nova)).not.toMatch(/You'll hear/);
    check.end();
    await handBack();
    expect(woken(nova.id)).toEqual([]);
  });

  it("is woken at once when the person who had control is removed", async () => {
    await owner.request("POST", "/api/members", { email: "gone@example.com", name: "Gone", password: "password123", role: "member" });
    const login = await (await fetch(url + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "gone@example.com", password: "password123" }) })).json();
    const gone = new WispClient({ url, token: login.token });
    const goneId = (await owner.request<{ id: string; email: string }[]>("GET", "/api/members")).find((m) => m.email === "gone@example.com")!.id;
    await control(gone, sharedId, true, nova.id);
    await refused(nova);
    await owner.request("DELETE", `/api/members/${goneId}`);
    expect(held(sharedId)).toBeUndefined();
    expect(await lines(dm(nova.id))).toEqual(["Shared is free again."]);
  });
});
