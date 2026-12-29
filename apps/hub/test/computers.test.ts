import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import WebSocket, { WebSocketServer } from "ws";
import type { ComputerSpec, DeviceCapabilities, KeyCombo, LoginFillResult, Message } from "@bubble-ai/core";
import { LoginError } from "../src/logins.ts";
import { vncAuthResponse } from "../src/vnc-relay.ts";
import type { HarnessAdapter, RunInput } from "@bubble-ai/adapters";
import { WispClient } from "@bubble-ai/sdk";
import { ComputerHost } from "../../node/src/computers/index.ts";
import type { Driver, Shot } from "../../node/src/computers/driver.ts";
import { localFiles } from "../../node/src/computers/transfer.ts";
import { mkdirSync } from "node:fs";
import { NodeDaemon } from "../../node/src/daemon.ts";
import { hashCode } from "../../node/src/screen-lock.ts";
import { buildHub } from "../src/app.ts";
import { makeRoomFor } from "./room.ts";
import type { Hub } from "../src/hub.ts";

// a 1x1 JPEG
const JPEG = Buffer.from("/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=", "base64");

/** what the fake VM's browser says when asked to fill a login */
let fillAnswer: () => LoginFillResult = () => ({ filled: ["username", "password"], submitted: true });

/** Everything the fake computers were asked to do. */
const did: { computer: string; op: string; args: unknown[] }[] = [];
let rfbPort = 0;

function fakeDriver(spec: ComputerSpec): Driver {
  const log = (op: string, ...args: unknown[]) => void did.push({ computer: spec.id, op, args });
  const vmHome = path.join(dir, "vm-homes", spec.id);
  mkdirSync(vmHome, { recursive: true });
  let clip = "";
  return {
    clipboard: { get: async () => clip, set: async (t) => void (clip = t) },
    files: localFiles(vmHome),
    label: "fake",
    screenSize: async () => ({ width: 2560, height: 1600 }),
    screenshot: async (): Promise<Shot> => (log("screenshot"), { jpeg: JPEG, width: 1280, height: 800 }),
    move: async (x, y) => log("move", x, y),
    click: async (x, y, b, n) => log("click", x, y, b, n),
    mouse: async (x, y, b, down) => log("mouse", x, y, b, down),
    drag: async (x, y, tx, ty) => log("drag", x, y, tx, ty),
    scroll: async (x, y, d, n) => log("scroll", x, y, d, n),
    type: async (t) => log("type", t),
    key: async (c: KeyCombo) => log("key", c),
    open: async (t) => log("open", t),
    run: spec.kind === "vm" ? async (cmd, _t, env) => (env ? log("run", cmd, env) : log("run", cmd), { exitCode: 0, output: `ran ${cmd}${env ? ` with ${Object.values(env).join(" ")}` : ""}` }) : undefined,
    start: spec.kind === "vm" ? async () => log("start") : undefined,
    stop: async () => log("stop"),
    destroy: async () => log("destroy"),
    vnc: spec.kind === "vm" ? async () => net.connect(rfbPort, "127.0.0.1") : undefined,
    fillLogin: spec.kind === "vm" ? async (l) => (log("fill_login", l), fillAnswer()) : undefined,
  };
}

class FakeHost extends ComputerHost {
  private fakes = new Map<string, Driver>();
  async capabilities(): Promise<DeviceCapabilities> {
    return { platform: "linux", arch: "x64", screen: { ok: true, detail: "fake screen" }, vm: { ok: true, detail: "fake docker" } };
  }
  async driver(spec: ComputerSpec): Promise<Driver> {
    let d = this.fakes.get(spec.id);
    if (!d) this.fakes.set(spec.id, (d = fakeDriver(spec)));
    return d;
  }
}

const calls: RunInput[] = [];
/** what the fake harness does during a run, besides answering */
let duringRun: ((input: RunInput) => Promise<string | void>) | null = null;
const fake: HarnessAdapter = {
  id: "custom",
  label: "Fake",
  binary: "true",
  async run(input) {
    calls.push(input);
    const said = duringRun ? await duringRun(input) : undefined;
    return { finalText: said || `ok ${calls.length}`, sessionId: "s" };
  },
};

let dir: string;
let home: string;
let url: string;
let hub: Hub;
let close: () => Promise<void>;
let daemon: NodeDaemon;
let owner: WispClient;
let agentApi: WispClient;
let nodeId: string;
let agentId: string;
let rfb: net.Server;
/** a fake Orgo websockify: wants the password as ?token=, then again as VNC authentication, then echoes */
let websockify: WebSocketServer;
let nodeDir: string;
let member: WispClient;
const orgoCalls: { method: string; url: string; body: any }[] = [];

const waitFor = async <T>(fn: () => Promise<T | undefined> | T | undefined, ms = 5000): Promise<T> => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("timed out");
};

const allMessages = async (): Promise<Message[]> => {
  const out: Message[] = [];
  for (const ch of await owner.channels()) out.push(...(await owner.messages(ch.id, { limit: 100 })).messages);
  return out;
};

/** A plain chat room: the API only makes teams of two or more agents. */
const room = async (body: Parameters<typeof makeRoomFor>[2]) => (await makeRoomFor(hub, owner, body)).data;

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "wisp-computers-"));
  // a fake VNC server: says hello like RFB, then echoes
  rfb = net.createServer((s) => {
    s.write("RFB 003.008\n");
    s.on("data", (d) => s.write(d));
  });
  await new Promise<void>((r) => rfb.listen(0, "127.0.0.1", r));
  rfbPort = (rfb.address() as net.AddressInfo).port;

  websockify = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise<void>((r) => websockify.once("listening", r));
  websockify.on("connection", (s, req) => {
    if (new URL(req.url ?? "/", "http://x").searchParams.get("token") !== "pw/1") return s.close(4401, "bad token");
    const challenge = Buffer.from("0123456789abcdef");
    let step = 0;
    let got = Buffer.alloc(0);
    s.send("RFB 003.008\n");
    s.on("message", (d) => {
      got = Buffer.concat([got, Buffer.from(d as Buffer)]);
      if (step === 0 && got.length >= 12) {
        got = got.subarray(12);
        step = 1;
        s.send(Buffer.from([1, 2])); // one security type: VNC authentication
      }
      if (step === 1 && got.length >= 1) {
        if (got[0] !== 2) return s.close(4400, "not vnc auth");
        got = got.subarray(1);
        step = 2;
        s.send(challenge);
      }
      if (step === 2 && got.length >= 16) {
        const ok = got.subarray(0, 16).equals(vncAuthResponse(challenge, "pw/1"));
        got = got.subarray(16);
        step = 3;
        s.send(Buffer.from([0, 0, 0, ok ? 0 : 1]));
        if (!ok) return s.close(4403, "wrong password");
      }
      if (step === 3 && got.length) {
        s.send(got);
        got = Buffer.alloc(0);
      }
    });
  });

  // existing agents on the "device"
  home = path.join(dir, "home");
  await fs.mkdir(path.join(home, ".hermes", "memories"), { recursive: true });
  await fs.writeFile(path.join(home, ".hermes", "SOUL.md"), "# Mac Helper\n\nWarm and brief.");
  await fs.writeFile(path.join(home, ".hermes", "memories", "MEMORY.md"), "- The user likes short answers.");
  await fs.mkdir(path.join(home, ".claude", "agents"), { recursive: true });
  await fs.writeFile(path.join(home, ".claude", "agents", "reviewer.md"), "---\nname: reviewer\ndescription: Reviews code\nmodel: opus\n---\nYou review pull requests carefully.");

  const built = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
  hub = built.hub;
  hub.orgoWs = `ws://127.0.0.1:${(websockify.address() as net.AddressInfo).port}`;
  hub.fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    orgoCalls.push({ method: init?.method ?? "GET", url: u, body });
    const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
    const auth = (init?.headers as Record<string, string>)?.authorization;
    if (auth !== "Bearer sk_good") return json({ error: "Invalid API key" }, 401);
    if (u.endsWith("/workspaces") && init?.method === "GET") return json({ workspaces: [] });
    if (u.endsWith("/workspaces")) return json({ id: "ws-orgo" });
    if (u.endsWith("/computers") && init?.method === "POST") return json({ id: "11111111-1111-4111-8111-111111111111", name: body.name, status: "running", instance_id: "inst-1" });
    if (u.includes("/vnc-password")) return json({ password: "pw/1" });
    if (u.includes("/screenshot")) return json({ success: true, image: JPEG.toString("base64"), width: 1280, height: 800 });
    return json({ success: true });
  }) as typeof fetch;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  url = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  close = () => built.app.close();

  const setup = await (await fetch(url + "/api/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "me@example.com", name: "Me", password: "password123", features: "everything" }) })).json();
  owner = new WispClient({ url, token: setup.token });
  await room({ name: "general" });
  const created = await owner.request("POST", "/api/nodes", { name: "box" });
  nodeId = created.node.id;
  const agent = await owner.request("POST", "/api/agents", { handle: "nova", name: "Nova", harness: "custom", nodeId, settings: { respondTo: "anyone" } });
  agentId = agent.id;
  agentApi = new WispClient({ url, token: (await owner.request("POST", `/api/agents/${agentId}/token`)).token });
  nodeDir = path.join(dir, "node");
  daemon = new NodeDaemon({ hub: url, token: created.token, name: "box", dir: nodeDir, discoverHome: home }, () => {}, { custom: fake }, new FakeHost({ dir: nodeDir }));
  daemon.start();
  await waitFor(async () => (await owner.agents()).find((a) => a.status === "online"));
});

afterAll(async () => {
  daemon?.stop();
  await close();
  rfb?.close();
  websockify?.close();
  await fs.rm(dir, { recursive: true, force: true });
});

describe("computers", () => {
  it("knows what each device offers and which agents already live there", async () => {
    const node = await waitFor(async () => (await owner.request<any[]>("GET", "/api/nodes")).find((n) => n.capabilities && n.discovered.length));
    // a device's own screen is off until someone at the device turns it on
    expect(node.capabilities).toMatchObject({ screen: { ok: false, off: true }, vm: { ok: true } });
    expect(node.discovered.map((d: any) => d.key).sort()).toEqual(["claude-code:reviewer", "hermes:default"]);
    // contents stay on the device until someone imports one
    expect(node.discovered[0].soul).toBeUndefined();
  });

  it("gives an agent a VM it can see and use, with coordinates from its screenshots", async () => {
    const vm = await owner.request("POST", "/api/computers", { kind: "vm", nodeId, name: "Nova's desk" });
    await owner.request("POST", "/api/members", { email: "m@example.com", name: "Mem", password: "password123", role: "member" });
    const memberToken = (await (await fetch(url + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "m@example.com", password: "password123" }) })).json()).token;
    member = new WispClient({ url, token: memberToken });
    // someone else's device takes VMs only once its owner shares it, and never a custom image from a member
    await expect(member.request("POST", "/api/computers", { kind: "vm", nodeId, name: "x" })).rejects.toThrow(/Me's device/);
    await owner.request("PATCH", `/api/nodes/${nodeId}`, { shared: true });
    await expect(member.request("POST", "/api/computers", { kind: "vm", nodeId, name: "x", image: "evil/miner" })).rejects.toThrow(/only owners/);
    await owner.request("PATCH", `/api/nodes/${nodeId}`, { shared: false });
    expect(vm).toMatchObject({ kind: "vm", transport: "vnc", online: true });
    await waitFor(async () => (await owner.request("GET", `/api/computers/${vm.id}`)).status === "ready");
    expect(did.some((d) => d.computer === vm.id && d.op === "start")).toBe(true);

    await owner.request("PATCH", `/api/agents/${agentId}`, { computerId: vm.id });
    const shot = await agentApi.computer({ action: "screenshot" });
    expect(shot).toMatchObject({ mime: "image/jpeg", width: 1280, height: 800 });
    await agentApi.computer({ action: "click", x: 100, y: 50, space: { width: 1280, height: 800 } });
    expect(did.at(-1)).toEqual({ computer: vm.id, op: "click", args: [200, 100, "left", 1] });
    await agentApi.computer({ action: "key", keys: "ctrl+L" });
    expect(did.at(-1)?.args[0]).toEqual({ mods: ["ctrl"], key: "l" });
    expect(await agentApi.computer({ action: "run", command: "ls" })).toEqual({ exitCode: 0, output: "ran ls" });
    // agents can't throw their computer away
    await expect(agentApi.computer({ action: "destroy" })).rejects.toThrow(/only people/);

    // the next run knows about the computer and works in the folder it shares with the VM
    const general = (await owner.channels()).find((c) => c.name === "general")!;
    const before = calls.length;
    await owner.send(general.id, "@nova what do you see?");
    await waitFor(() => calls.length > before);
    expect(calls.at(-1)!.prompt).toContain("## Your computer");
    expect(calls.at(-1)!.prompt).toContain("Nova's desk");
    expect(calls.at(-1)!.cwd).toContain(path.join("computers"));
    expect(calls.at(-1)!.cwd).toMatch(/files$/);
  });

  it("holds agents back while a person has control, and wakes the agent that asked for help", async () => {
    const vm = (await owner.request<any[]>("GET", "/api/computers")).find((c) => c.kind === "vm");
    await agentApi.computerHelp("Sign in to Zendesk so I can work the support queue.");
    const card = await waitFor(async () => (await allMessages()).find((m) => m.parts.some((p) => p.type === "computer" && p.request?.includes("Zendesk"))));
    expect(card.author).toEqual({ kind: "agent", id: agentId });
    expect((await owner.request("GET", `/api/computers/${vm.id}`)).help).toMatchObject({ agentId, request: expect.stringContaining("Zendesk") });

    // people need control before they can type
    await expect(owner.request("POST", `/api/computers/${vm.id}/act`, { action: { action: "type", text: "hi" } })).rejects.toThrow(/take control/);
    await owner.request("POST", `/api/computers/${vm.id}/control`, { take: true });
    await expect(agentApi.computer({ action: "click", x: 1, y: 1 })).rejects.toThrow(/Me is using/);
    await owner.request("POST", `/api/computers/${vm.id}/act`, { action: { action: "type", text: "secret" } });
    expect(did.at(-1)).toMatchObject({ op: "type", args: ["secret"] });
    // screenshots still work, so the agent can see what's happening
    await agentApi.computer({ action: "screenshot" });

    const before = calls.length;
    await owner.request("POST", `/api/computers/${vm.id}/control`, { take: false, note: "Signed in." });
    await waitFor(() => calls.length > before);
    expect(calls.at(-1)!.prompt).toContain("@nova Signed in.");
    expect((await owner.request("GET", `/api/computers/${vm.id}`)).help).toBeNull();
    await agentApi.computer({ action: "click", x: 1, y: 1 });
  });

  it("drops a help request once the agent is working again without it", async () => {
    const vm = (await owner.request<any[]>("GET", "/api/computers")).find((c) => c.kind === "vm");
    // someone skips the request and messages the agent instead
    await agentApi.computerHelp("Enter the 2FA code for me.");
    await waitFor(async () => (await owner.request("GET", `/api/computers/${vm.id}`)).help);
    const general = (await owner.channels()).find((c) => c.name === "general")!;
    await owner.send(general.id, "@nova never mind, skip that site");
    await waitFor(async () => (await owner.request("GET", `/api/computers/${vm.id}`)).help === null);

    // or the agent goes ahead on the computer by itself
    await agentApi.computerHelp("Accept the cookie banner?");
    await waitFor(async () => (await owner.request("GET", `/api/computers/${vm.id}`)).help);
    await agentApi.computer({ action: "click", x: 1, y: 1 });
    expect((await owner.request("GET", `/api/computers/${vm.id}`)).help).toBeNull();
  });

  it("lets an agent take its computer back from a person who stopped using it", async () => {
    const vm = (await owner.request<any[]>("GET", "/api/computers")).find((c) => c.kind === "vm");
    await owner.request("POST", `/api/computers/${vm.id}/control`, { take: true });
    await expect(agentApi.computer({ action: "click", x: 1, y: 1 })).rejects.toThrow(/is using/);
    // taking it again while you have it only says you're still there
    await owner.request("POST", `/api/computers/${vm.id}/control`, { take: true });
    expect((await owner.request("GET", `/api/computers/${vm.id}`)).controller).toMatchObject({ kind: "user" });

    // half a minute without touching it, and the agent that needs it gets it back
    (hub.computers as any).control.get(vm.id).touched -= 31_000;
    await agentApi.computer({ action: "click", x: 1, y: 1 });
    expect((await owner.request("GET", `/api/computers/${vm.id}`)).controller).toBeNull();
  });

  it("serves the screen as an image", async () => {
    const vm = (await owner.request<any[]>("GET", "/api/computers")).find((c) => c.kind === "vm");
    const res = await fetch(`${url}/api/computers/${vm.id}/screen`, { headers: { authorization: `Bearer ${(owner as any).opts.token}` } });
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(Buffer.from(await res.arrayBuffer()).subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
  });

  it("moves clipboard text and files between a person's device and a VM, without taking control", async () => {
    const vm = (await owner.request<any[]>("GET", "/api/computers")).find((c) => c.kind === "vm");
    await owner.request("PUT", `/api/computers/${vm.id}/clipboard`, { text: "héllo from my laptop" });
    expect(await owner.request("GET", `/api/computers/${vm.id}/clipboard`)).toEqual({ text: "héllo from my laptop" });

    const send = (name: string, body: Buffer, folder = "~/Desktop") =>
      fetch(`${url}/api/computers/${vm.id}/files?folder=${encodeURIComponent(folder)}`, { method: "POST", headers: { authorization: `Bearer ${(owner as any).opts.token}`, "content-type": "application/octet-stream", "x-filename": encodeURIComponent(name) }, body: new Uint8Array(body) });
    const upRes = await send("report.pdf", Buffer.from([0, 1, 2, 255]));
    const up = await upRes.json();
    expect(up).toEqual({ path: expect.any(String) });
    expect(up.path).toMatch(/Desktop[/\\]report\.pdf$/);
    // a name that's taken gets a number, never overwrites
    expect((await (await send("report.pdf", Buffer.from("again"))).json()).path).toMatch(/report \(1\)\.pdf$/);
    expect((await send("../escape.txt", Buffer.from("x"))).status).toBe(400);
    await owner.request("POST", `/api/computers/${vm.id}/files/folder`, { folder: "~", name: "Projects" });

    const home = await owner.request<any>("GET", `/api/computers/${vm.id}/files`);
    expect(home.entries.map((e: any) => [e.name, e.dir])).toEqual([["Desktop", true], ["Projects", true]]);
    expect(home.parent).toBeNull();
    const desktop = await owner.request<any>("GET", `/api/computers/${vm.id}/files?path=${encodeURIComponent("~/Desktop")}`);
    expect(desktop.entries.map((e: any) => e.name)).toEqual(["report (1).pdf", "report.pdf"]);

    const down = await fetch(`${url}/api/computers/${vm.id}/files/download?path=${encodeURIComponent(up.path)}`, { headers: { authorization: `Bearer ${(owner as any).opts.token}` } });
    expect(down.headers.get("content-disposition")).toContain("report.pdf");
    expect(Buffer.from(await down.arrayBuffer())).toEqual(Buffer.from([0, 1, 2, 255]));
    // nothing outside the computer's home folder
    await expect(owner.request("GET", `/api/computers/${vm.id}/files?path=${encodeURIComponent(os.tmpdir())}`)).rejects.toThrow(/home folder/);
    // and it shows in the computer's activity
    expect((await owner.request<any[]>("GET", `/api/computers/${vm.id}/log`)).map((l) => l.text)).toEqual(expect.arrayContaining(["Uploaded report.pdf", "Downloaded report.pdf", "Made the folder Projects"]));
  });

  it("relays a VM's VNC to the browser through the device", async () => {
    const vm = (await owner.request<any[]>("GET", "/api/computers")).find((c) => c.kind === "vm");
    const view = await owner.request("POST", `/api/computers/${vm.id}/view`);
    expect(view).toMatchObject({ transport: "vnc", direct: false });
    const ws = new WebSocket(url.replace("http", "ws") + view.url);
    const got: Buffer[] = [];
    ws.on("message", (d) => got.push(Buffer.from(d as Buffer)));
    await new Promise((r) => ws.once("open", r));
    ws.send(Buffer.from("ping"));
    await waitFor(() => Buffer.concat(got).toString().includes("ping"));
    expect(Buffer.concat(got).toString()).toBe("RFB 003.008\nping");
    ws.close();
    // the ticket was single-use
    const again = new WebSocket(url.replace("http", "ws") + view.url);
    const code = await new Promise((r) => again.once("close", (c) => r(c)));
    expect(code).toBe(4401);
  });

  it("keeps a device's own screen to its owner and agents that run on it, only for the owner's work", async () => {
    await expect(owner.request("POST", "/api/computers", { kind: "device", nodeId })).rejects.toThrow(/Let Me Use This Screen from Bubble AI/);
    // `bubble-ai node screen on`, at the device
    await fs.writeFile(path.join(nodeDir, "node.json"), JSON.stringify({ shareScreen: true }));
    await waitFor(async () => (await owner.request<any[]>("GET", "/api/nodes"))[0].capabilities?.screen.ok);
    await expect(member.request("POST", "/api/computers", { kind: "device", nodeId })).rejects.toThrow(/only Me can use its screen/);
    const screen = await owner.request("POST", "/api/computers", { kind: "device", nodeId });
    expect(screen).toMatchObject({ ownerId: expect.any(String), kind: "device" });

    // to anyone else it isn't there
    expect((await member.request<any[]>("GET", "/api/computers")).map((c) => c.id)).not.toContain(screen.id);
    await expect(member.request("GET", `/api/computers/${screen.id}`)).rejects.toThrow(/not found/);
    await expect(member.request("POST", `/api/computers/${screen.id}/view`)).rejects.toThrow(/not found/);
    await expect(member.request("POST", `/api/computers/${screen.id}/control`, { take: true })).rejects.toThrow(/not found/);
    // and they can't hand it to an agent, or change an agent that runs on someone's device
    await expect(member.request("PATCH", `/api/agents/${agentId}`, { computerId: screen.id })).rejects.toThrow(/only Me can change it/);

    const vm = (await owner.request<any[]>("GET", "/api/computers")).find((c) => c.kind === "vm");
    // nova runs on this device, so it can have the screen; an agent made by the owner works for the owner
    await owner.request("PATCH", `/api/agents/${agentId}`, { computerId: screen.id });
    await agentApi.computer({ action: "screenshot" });

    // a member can't ask an agent that runs on someone else's device…
    const general = (await owner.channels()).find((c) => c.name === "general")!;
    await member.send(general.id, "@nova take a look at my screen");
    await waitFor(async () => (await allMessages()).find((m) => m.parts.some((p) => p.type === "status" && p.text.includes("only Me can ask it"))));
    // …and once the owner opens it up, it still can't use the owner's screen for them
    await owner.request("PATCH", `/api/agents/${agentId}`, { settings: { anyoneCanAsk: true } });
    let refused = "";
    duringRun = async (input) => {
      const harness = new WispClient({ url, token: input.mcp!.env.BUBBLE_TOKEN });
      refused = await harness.computer({ action: "screenshot" }).then(() => "", (e: Error) => e.message);
    };
    const before = calls.length;
    await member.send(general.id, "@nova take a look at the screen");
    await waitFor(() => calls.length > before && refused);
    expect(refused).toMatch(/only use it for things Me asked for/);
    // for the owner it works
    refused = "";
    await owner.send(general.id, "@nova take a look at the screen");
    await waitFor(() => calls.length > before + 1);
    await waitFor(async () => !(await owner.agents()).find((a) => a.id === agentId && a.status === "busy"));
    expect(refused).toBe("");
    duringRun = null;

    const log = await owner.request<any[]>("GET", `/api/computers/${screen.id}/log`);
    expect(log.map((l) => l.text)).toEqual(expect.arrayContaining(["Looking at the screen"]));
    await owner.request("PATCH", `/api/agents/${agentId}`, { computerId: vm.id, settings: { anyoneCanAsk: false } });
  });

  it("stops everything when someone pauses the device there", async () => {
    const vm = (await owner.request<any[]>("GET", "/api/computers")).find((c) => c.kind === "vm");
    await fs.writeFile(path.join(nodeDir, "node.json"), JSON.stringify({ shareScreen: true, paused: true }));
    await waitFor(async () => (await owner.request<any[]>("GET", "/api/nodes"))[0].paused);
    await expect(agentApi.computer({ action: "screenshot" })).rejects.toThrow(/paused/);
    const general = (await owner.channels()).find((c) => c.name === "general")!;
    const before = calls.length;
    await owner.send(general.id, "@nova are you there?");
    await waitFor(async () => (await allMessages()).find((m) => m.parts.some((p) => p.type === "status" && p.text.includes("is paused"))));
    expect(calls.length).toBe(before);
    // resuming picks the waiting request up
    await fs.writeFile(path.join(nodeDir, "node.json"), JSON.stringify({ shareScreen: true }));
    await waitFor(() => calls.length > before);
    expect((await owner.request("GET", `/api/computers/${vm.id}`)).paused).toBe(false);
  });

  it("streams a device's own screen as frames and takes input from whoever has control", async () => {
    const screen = await owner.request("POST", "/api/computers", { kind: "device", nodeId });
    expect(screen).toMatchObject({ kind: "device", transport: "frames", name: "box" });
    expect((await owner.request("POST", "/api/computers", { kind: "device", nodeId })).id).toBe(screen.id);
    const view = await owner.request("POST", `/api/computers/${screen.id}/view`);
    const ws = new WebSocket(url.replace("http", "ws") + view.url);
    const msgs: any[] = [];
    ws.on("message", (d) => msgs.push(JSON.parse(String(d))));
    await waitFor(() => msgs.find((m) => m.type === "frame"));
    expect(msgs.find((m) => m.type === "frame")).toMatchObject({ width: 1280, height: 800 });

    ws.send(JSON.stringify({ type: "input", action: { action: "click", x: 0.5, y: 0.5, space: { width: 1, height: 1 } } }));
    await waitFor(() => msgs.find((m) => m.type === "error"));
    await owner.request("POST", `/api/computers/${screen.id}/control`, { take: true });
    ws.send(JSON.stringify({ type: "input", action: { action: "click", x: 0.5, y: 0.5, space: { width: 1, height: 1 } } }));
    await waitFor(() => did.find((d) => d.computer === screen.id && d.op === "click"));
    expect(did.find((d) => d.computer === screen.id && d.op === "click")!.args).toEqual([1280, 800, "left", 1]);
    ws.close();
    await owner.request("POST", `/api/computers/${screen.id}/control`, { take: false });
  });
});

describe("approvals", () => {
  it("posts an Approve / Deny card and wakes the agent with the answer", async () => {
    const a = await agentApi.requestApproval("Send 3 intros to the Acme team", "Drafts:\n1. …");
    expect(a.status).toBe("pending");
    const card = await waitFor(async () => (await allMessages()).find((m) => m.parts.some((p) => p.type === "approval" && p.approvalId === a.id)));
    expect(card.body).toContain("Send 3 intros");
    await expect(agentApi.request("POST", `/api/approvals/${a.id}/decide`, { approve: true })).rejects.toThrow();
    const before = calls.length;
    const decided = await owner.request("POST", `/api/approvals/${a.id}/decide`, { approve: true, note: "Use the short version." });
    expect(decided).toMatchObject({ status: "approved", note: "Use the short version." });
    await waitFor(() => calls.length > before);
    expect(calls.at(-1)!.prompt).toContain('New message from Me:\nApproved: go ahead with "Send 3 intros to the Acme team". Use the short version.');
    // the card shows the answer; it isn't also said in chat as if the person wrote it
    expect((await allMessages()).some((m) => m.author.kind === "user" && m.body.includes("Approved: go ahead"))).toBe(false);
    await expect(owner.request("POST", `/api/approvals/${a.id}/decide`, { approve: false })).rejects.toThrow(/already approved/);
  });

  it("shows only the card: no line about having asked, and the card stays in what the agent sees", async () => {
    const general = (await owner.channels()).find((c) => c.name === "general")!;
    let askedId = "";
    duringRun = async (input) => {
      const harness = new WispClient({ url, token: input.mcp!.env.BUBBLE_TOKEN });
      askedId = (await harness.requestApproval("Book the venue for Friday", "")).id;
      return "Sent you a quick approval request; once you confirm I'll book it.";
    };
    const before = calls.length;
    await owner.send(general.id, "@nova book the venue for Friday");
    await waitFor(() => calls.length > before && askedId);
    await waitFor(async () => !(await owner.agents()).find((a) => a.id === agentId && a.status === "busy"));
    duringRun = null;
    const said = await allMessages();
    expect(said.some((m) => m.parts.some((p) => p.type === "approval" && p.approvalId === askedId))).toBe(true);
    expect(said.some((m) => m.body.includes("Sent you a quick approval request"))).toBe(false);
    const n = calls.length;
    await owner.request("POST", `/api/approvals/${askedId}/decide`, { approve: false, note: "Saturday instead." });
    await waitFor(() => calls.length > n);
    const prompt = calls.at(-1)!.prompt;
    expect(prompt).toContain('New message from Me:\nDon\'t do "Book the venue for Friday". Saturday instead.');
    expect(prompt).toContain("Book the venue for Friday");
    expect(prompt.indexOf("Book the venue for Friday")).toBeLessThan(prompt.indexOf("New message from Me"));
    await waitFor(async () => !(await owner.agents()).find((a) => a.id === agentId && a.status === "busy"));
  });

  it("keeps an approval between the people in the conversation it was asked in", async () => {
    const a = await agentApi.requestApproval("Delete the old drafts", "");
    await owner.request("POST", "/api/members", { email: "pat@example.com", name: "Pat", password: "password123", role: "member" });
    const login = await (await fetch(url + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "pat@example.com", password: "password123" }) })).json();
    const pat = new WispClient({ url, token: login.token });
    // asked in the agent's DM with the owner: Pat isn't in it
    expect((await owner.request("GET", "/api/approvals?status=pending")).map((x: any) => x.id)).toContain(a.id);
    expect((await pat.request("GET", "/api/approvals?status=pending")).map((x: any) => x.id)).not.toContain(a.id);
    await expect(pat.request("GET", `/api/approvals/${a.id}`)).rejects.toThrow();
    await expect(pat.request("POST", `/api/approvals/${a.id}/decide`, { approve: true })).rejects.toThrow();
    expect((await owner.request("POST", `/api/approvals/${a.id}/decide`, { approve: false })).status).toBe("denied");
  });
});

describe("logins from a password manager", () => {
  const secrets: Record<string, { username: string; password: string }> = { "it-1": { username: "support@shop.test", password: "hunter2" } };
  const fills = () => did.filter((d) => d.op === "fill_login");
  const noSecrets = async () => {
    const all = JSON.stringify(await allMessages()) + JSON.stringify(await owner.request("GET", "/api/logins")) + JSON.stringify(await owner.request("GET", "/api/approvals"));
    expect(all).not.toContain("hunter2");
    expect(all).not.toContain("ops_good");
  };

  beforeAll(async () => {
    hub.logins.open = async (_kind, token) => {
      if (token !== "ops_good") throw new LoginError("1Password didn't accept that token");
      return {
        vaultName: "Agents",
        list: async () => [
          { id: "it-1", title: "Zendesk", site: "zendesk.com", username: "support@shop.test" },
          { id: "it-2", title: "GitHub", site: "github.com", username: "bot" },
        ],
        secret: async (id) => secrets[id],
      };
    };
    const vm = (await owner.request<any[]>("GET", "/api/computers")).find((c) => c.kind === "vm");
    await owner.request("PATCH", `/api/agents/${agentId}`, { computerId: vm.id });
  });
  afterAll(async () => {
    await owner.request("DELETE", "/api/logins/source");
    // these wake-ups count toward the channel's runs-per-minute limit; later tests start fresh
    (hub.guard as unknown as { runs: Map<string, number[]> }).runs.clear();
  });

  it("connects with a working token, and only an owner can", async () => {
    await expect(member.request("PUT", "/api/logins/source", { kind: "1password", token: "ops_good" })).rejects.toThrow(/owner only/);
    await expect(owner.request("PUT", "/api/logins/source", { kind: "1password", token: "ops_bad" })).rejects.toThrow(/didn't accept/);
    // nothing is connected yet: agents are told to ask a person instead
    await expect(agentApi.fillLogin("zendesk.com")).rejects.toThrow(/computer_ask_human/);
    expect(await owner.request("PUT", "/api/logins/source", { kind: "1password", token: "ops_good" })).toMatchObject({ label: "1Password", vaultName: "Agents", count: 2 });
    const listed = await owner.request("GET", "/api/logins");
    expect(listed.source).toMatchObject({ kind: "1password", vaultName: "Agents" });
    expect(listed.logins.map((l: any) => l.site)).toEqual(["zendesk.com", "github.com"]);
    await noSecrets();
  });

  it("asks first, fills after a yes, and the agent never sees the password", async () => {
    const asked = await agentApi.fillLogin("https://www.zendesk.com/login");
    expect(asked.status).toBe("asked");
    const card = await waitFor(async () => (await allMessages()).find((m) => m.parts.some((p) => p.type === "approval" && p.approvalId === asked.approvalId)));
    expect(card.body).toBe("Can I use your Zendesk login?");
    expect((await owner.request("GET", `/api/approvals/${asked.approvalId}`)).login).toMatchObject({ site: "zendesk.com", username: "support@shop.test", source: "1password" });
    expect(fills()).toHaveLength(0);
    // only whoever connected the password manager decides
    await expect(member.request("POST", `/api/approvals/${asked.approvalId}/decide`, { approve: true })).rejects.toThrow();
    const before = calls.length;
    await owner.request("POST", `/api/approvals/${asked.approvalId}/decide`, { approve: true, always: true });
    await waitFor(() => fills().length === 1);
    expect(fills()[0].args[0]).toEqual({ site: "zendesk.com", username: "support@shop.test", password: "hunter2" });
    // other runs can wake the agent too: find the one that says it was filled
    await waitFor(() => calls.slice(before).some((c) => c.prompt.includes("Bubble AI filled the Zendesk login (username, password) and pressed sign in")));
    expect(calls.slice(before).some((c) => c.prompt.includes("hunter2"))).toBe(false);
    expect((await owner.request("GET", "/api/logins")).logins[0].always).toEqual([agentId]);
    await noSecrets();
  });

  it("fills right away once it's allowed always, and asks again after that's taken back", async () => {
    expect(await agentApi.fillLogin("zendesk.com")).toMatchObject({ status: "filled", message: expect.stringContaining("Take a screenshot") });
    expect(fills()).toHaveLength(2);
    fillAnswer = () => ({ filled: [], submitted: false, wrongSite: "zendesk-login.evil.test" });
    expect(await agentApi.fillLogin("zendesk.com")).toMatchObject({ status: "not_filled", message: expect.stringContaining("the page open is on zendesk-login.evil.test") });
    fillAnswer = () => ({ filled: ["username", "password"], submitted: true, cleared: true });
    expect((await agentApi.fillLogin("zendesk.com")).message).toMatch(/the page didn't move on, so Bubble AI took the password back out/);
    fillAnswer = () => ({ filled: ["username", "password"], submitted: true });
    // a subdomain anyone can sign up for isn't the saved site
    await expect(agentApi.fillLogin("acme-help.zendesk.com")).rejects.toThrow(/no saved login for acme-help.zendesk.com/);
    await owner.request("DELETE", `/api/logins/it-1/always/${agentId}`);
    expect((await agentApi.fillLogin("zendesk.com")).status).toBe("asked");
  });

  it("says no when there's no login, and agents can't fill one themselves", async () => {
    await expect(agentApi.fillLogin("example.com")).rejects.toThrow(/no saved login for example.com/);
    await expect(agentApi.computer({ action: "fill_login", site: "zendesk.com", username: "x", password: "y" })).rejects.toThrow(/login_fill/);
    const denied = await agentApi.fillLogin("github.com");
    const before = calls.length;
    await owner.request("POST", `/api/approvals/${denied.approvalId}/decide`, { approve: false });
    await waitFor(() => calls.slice(before).some((c) => c.prompt.includes("Not allowed: don't use the GitHub login")));
  });
});

describe("the Vault", () => {
  const PASSWORD = "Vault-Pa55word-xyz";
  const KEY = "sk_test_VAULTKEY_123456";
  const TOTP = "JBSWY3DPEHPK3PXP";
  const fills = () => did.filter((d) => d.op === "fill_login");
  const sent: { url: string; headers: Record<string, string> }[] = [];
  let loginId = "";
  let keyId = "";
  let other: WispClient;
  let otherId = "";
  /** everything people or agents could read back: chat, approvals, items, audit, the computer log, memory */
  const everything = async () =>
    JSON.stringify(await allMessages()) +
    JSON.stringify(await owner.request("GET", "/api/approvals")) +
    JSON.stringify(await owner.request("GET", "/api/vault/items")) +
    JSON.stringify(await owner.request("GET", "/api/vault/audit")) +
    JSON.stringify(hub.store.db.prepare("SELECT text FROM computer_log").all()) +
    JSON.stringify(await agentApi.vaultMine());

  beforeAll(async () => {
    const vm = (await owner.request<any[]>("GET", "/api/computers")).find((c) => c.kind === "vm");
    await owner.request("PATCH", `/api/agents/${agentId}`, { computerId: vm.id });
    const inner = hub.fetchImpl;
    hub.fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = String(input);
      if (!u.startsWith("https://api.shop.test/")) return inner(input, init);
      const headers = init?.headers as Record<string, string>;
      sent.push({ url: u, headers });
      // a careless API that echoes the key back
      return new Response(JSON.stringify({ ok: true, youSent: headers.Authorization }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const o = await owner.request("POST", "/api/agents", { handle: "orbit", name: "Orbit", harness: "custom", nodeId });
    otherId = o.id;
    other = new WispClient({ url, token: (await owner.request("POST", `/api/agents/${otherId}/token`)).token });
  });
  afterAll(() => {
    (hub.guard as unknown as { runs: Map<string, number[]> }).runs.clear();
  });

  it("keeps items sealed, and only owners add them", async () => {
    await expect(member.request("POST", "/api/vault/items", { type: "login", name: "Shop", site: "shop.test", password: "x" })).rejects.toThrow(/owner/);
    const login = await owner.request("POST", "/api/vault/items", { type: "login", name: "Shop admin", site: "https://www.shop.test/login", username: "admin@shop.test", password: PASSWORD, totp: `otpauth://totp/Shop?secret=${TOTP}` });
    expect(login).toMatchObject({ type: "login", site: "shop.test", username: "admin@shop.test", hasTotp: true, grants: [] });
    loginId = login.id;
    const key = await owner.request("POST", "/api/vault/items", { type: "credential", name: "Shop API", values: { API_KEY: KEY }, hosts: ["api.shop.test"] });
    expect(key).toMatchObject({ keys: ["API_KEY"], hosts: ["api.shop.test"] });
    keyId = key.id;
    await owner.request("POST", "/api/vault/items", { type: "note", name: "Return policy", body: "Refunds within 30 days." });
    const raw = JSON.stringify(hub.store.db.prepare("SELECT * FROM vault_items").all());
    expect(raw).not.toContain(PASSWORD);
    expect(raw).not.toContain(KEY);
    expect(raw).not.toContain(TOTP);
    // a member sees what there is, never a value
    const seen = JSON.stringify(await member.request("GET", "/api/vault/items"));
    expect(seen).toContain("Shop admin");
    expect(seen).not.toContain(PASSWORD);
  });

  it("lists items for an agent without values, and says which need asking", async () => {
    const mine = await agentApi.vaultMine();
    expect(mine.map((i) => [i.name, i.type, i.access])).toEqual(expect.arrayContaining([["Shop admin", "login", "ask"], ["Shop API", "credential", "ask"], ["Return policy", "note", "ask"]]));
    expect(mine.find((i) => i.name === "Shop admin")).toMatchObject({ ref: `vault:${loginId}`, site: "shop.test", source: "vault" });
    expect(JSON.stringify(mine)).not.toContain(PASSWORD);
  });

  it("asks before a login is used, fills it with a one-time code after a yes, and keeps the yes for a while", async () => {
    const asked = await agentApi.fillLogin("shop.test");
    expect(asked).toMatchObject({ status: "asked", message: expect.stringContaining("needs the Shop admin login from Me") });
    // asking again while the card waits doesn't put up another
    expect((await agentApi.fillLogin("shop.test")).approvalId).toBe(asked.approvalId);
    expect((await owner.request("GET", `/api/approvals/${asked.approvalId}`)).login).toMatchObject({ itemId: `vault:${loginId}`, source: "bubble", site: "shop.test" });
    expect(fills()).toHaveLength(4);
    const before = calls.length;
    await owner.request("POST", `/api/approvals/${asked.approvalId}/decide`, { approve: true });
    await waitFor(() => fills().length === 5);
    const filled = fills()[4].args[0] as { site: string; username: string; password: string; otp?: string };
    expect(filled).toMatchObject({ site: "shop.test", username: "admin@shop.test", password: PASSWORD });
    expect(filled.otp).toMatch(/^\d{6}$/);
    await waitFor(() => calls.slice(before).some((c) => c.prompt.includes("Bubble AI filled the Shop admin login")));
    expect(calls.slice(before).some((c) => c.prompt.includes(PASSWORD))).toBe(false);
    // the yes is kept in the database (a restart doesn't lose it) and runs out
    const g = hub.store.db.prepare("SELECT until FROM vault_grants WHERE item_ref = ? AND agent_id = ?").get(`vault:${loginId}`, agentId) as { until: string };
    expect(new Date(g.until).getTime()).toBeGreaterThan(Date.now());
    expect((await agentApi.fillLogin("shop.test")).status).toBe("filled");
  });

  it("uses a key it was given ahead of time in one request to its own host, hiding the key in the answer", async () => {
    await expect(member.request("PUT", `/api/vault/grants/vault:${keyId}/${agentId}`)).rejects.toThrow(/owner/);
    const granted = await owner.request("PUT", `/api/vault/grants/vault:${keyId}/${agentId}`);
    expect(granted.grants).toMatchObject([{ agentId, until: null }]);
    expect((await agentApi.vaultMine()).find((i) => i.name === "Shop API")?.access).toBe("granted");
    const r = await agentApi.vaultFetch({ item: "Shop API", url: "https://api.shop.test/orders", headers: { Authorization: "Bearer {{API_KEY}}" } });
    expect(sent.at(-1)!.headers.Authorization).toBe(`Bearer ${KEY}`);
    expect(r.response!.status).toBe(200);
    expect(r.response!.body).not.toContain(KEY);
    expect(r.response!.body).toContain("[hidden]");
    // never anywhere else, nor over plain http, nor in the address
    await expect(agentApi.vaultFetch({ item: "Shop API", url: "https://evil.test/steal", headers: { Authorization: "Bearer {{API_KEY}}" } })).rejects.toThrow(/only be sent to api.shop.test/);
    await expect(agentApi.vaultFetch({ item: "Shop API", url: "http://api.shop.test/x", headers: { Authorization: "Bearer {{API_KEY}}" } })).rejects.toThrow(/https/);
    await expect(agentApi.vaultFetch({ item: "Shop API", url: "https://api.shop.test/x?k={{API_KEY}}" })).rejects.toThrow(/not the address/);
    await expect(agentApi.vaultFetch({ item: "Shop API", url: "https://api.shop.test/x", headers: { Authorization: "Bearer {{NOPE}}" } })).rejects.toThrow(/has no NOPE/);
    expect(sent).toHaveLength(1);
  });

  it("runs one command with a key in its environment, sent apart from the command, and hides it in the output", async () => {
    const r = await agentApi.vaultRun(`vault:${keyId}`, "curl -H \"Authorization: Bearer $API_KEY\" https://api.shop.test");
    const run = did.filter((d) => d.op === "run").at(-1)!;
    expect(run.args[0]).not.toContain(KEY);
    expect(run.args[1]).toEqual({ API_KEY: KEY });
    expect(r.output).not.toContain(KEY);
    expect(r.output).toContain("[hidden]");
    // an agent can't put Vault values into a command itself
    await agentApi.computer({ action: "run", command: "env", secretEnv: { API_KEY: "mine" } } as never);
    expect(did.filter((d) => d.op === "run").at(-1)!.args).toEqual(["env"]);
  });

  it("hides known secrets in chat and memory, whoever writes them", async () => {
    const general = (await owner.channels()).find((c) => c.name === "general")!;
    await agentApi.send(general.id, `the key is ${KEY} and the password ${PASSWORD}`);
    const latest = (await owner.messages(general.id, { limit: 5 })).messages.map((m) => m.body).join("\n");
    expect(latest).toContain("the key is [hidden] and the password [hidden]");
    await owner.request("PUT", "/api/vault/note", { path: "shared/oops.md", content: `api key: ${KEY}` });
    expect((await owner.request("GET", "/api/vault/note?path=shared/oops.md")).content).not.toContain(KEY);
  });

  it("refuses once access is taken back, and another agent is asked for, not given", async () => {
    await owner.request("DELETE", `/api/vault/grants/vault:${keyId}/${agentId}`);
    await owner.request("DELETE", `/api/vault/grants/vault:${loginId}/${agentId}`);
    const refused = await agentApi.vaultFetch({ item: "Shop API", url: "https://api.shop.test/orders", headers: { Authorization: "Bearer {{API_KEY}}" } });
    expect(refused).toMatchObject({ status: "asked", message: expect.stringContaining("needs the Shop API key from Me") });
    expect((await agentApi.fillLogin("shop.test")).status).toBe("asked");
    expect(sent).toHaveLength(1);
    // the other agent never had it
    expect((await other.vaultMine()).every((i) => i.source !== "vault" || i.access === "ask")).toBe(true);
  });

  it("keeps connected keys out of the environment of agents that can use them through the Vault, and flags the rest", async () => {
    const DEPLOY = "dep_SECRET_connector_987654";
    const API = "api_SECRET_connector_123456";
    const plain = await owner.request("POST", "/api/agents", { handle: "plain", name: "Plain", harness: "custom", nodeId });
    // an agent set to work without any computer: nothing but its environment can carry a key for a command
    const pa = hub.store.agent(plain.id)!;
    hub.store.updateAgent(pa.id, { settings: { ...pa.settings, noShared: true } });
    const plainApi = new WispClient({ url, token: (await owner.request("POST", `/api/agents/${plain.id}/token`)).token });
    const deploy = await owner.request("POST", "/api/connectors", { kind: "secret", name: "Deploy key", env: { DEPLOY_TOKEN: DEPLOY }, agentIds: [agentId, plain.id] });
    const api = await owner.request("POST", "/api/connectors", { kind: "secret", name: "Shop key", env: { SHOP_TOKEN: API }, hosts: ["https://api.shop.test/v1"], agentIds: [agentId, plain.id] });
    // the API says who sees a key as plain text, for "This key is visible to the agent"
    expect(deploy).toMatchObject({ hosts: [], visibleTo: [plain.id] });
    expect(api).toMatchObject({ hosts: ["api.shop.test"], visibleTo: [] });
    const listed = await owner.request<any[]>("GET", "/api/connectors");
    expect(listed.find((c) => c.id === deploy.id).visibleTo).toEqual([plain.id]);
    expect(JSON.stringify(listed)).not.toContain(DEPLOY);
    // what goes to the device for a run: only the no-computer agent gets the key with no host
    const envOf = (id: string) => hub.connectors.specsFor(id).filter((c) => c.kind === "secret").map((c) => c.env);
    expect(envOf(agentId)).toEqual([]);
    expect(envOf(plain.id)).toEqual([{ DEPLOY_TOKEN: DEPLOY }]);
    expect(hub.connectors.promptSection(agentId)).toContain(`A key kept in the Vault, not in your environment: use it with vault_run (item "app:${deploy.id}"`);
    expect(hub.connectors.promptSection(plain.id)).toContain("A key in your environment: DEPLOY_TOKEN");
    expect(hub.connectors.promptSection(plain.id)).toContain(`vault_fetch (item "app:${api.id}"`);
    // vault_list says which is which
    expect((await agentApi.vaultMine()).find((i) => i.ref === `app:${deploy.id}`)).toMatchObject({ visible: false, keys: ["DEPLOY_TOKEN"] });
    expect((await plainApi.vaultMine()).find((i) => i.ref === `app:${deploy.id}`)).toMatchObject({ visible: true });
    // used without seeing it: a command on the VM, a request to its own host
    const ran = await agentApi.vaultRun(`app:${deploy.id}`, "deploy --token-from-env");
    expect(did.filter((d) => d.op === "run").at(-1)!.args[1]).toEqual({ DEPLOY_TOKEN: DEPLOY });
    expect(ran.output).not.toContain(DEPLOY);
    const fetched = await plainApi.vaultFetch({ item: "Shop key", url: "https://api.shop.test/v1/me", headers: { Authorization: "Bearer {{SHOP_TOKEN}}" } });
    expect(sent.at(-1)!.headers.Authorization).toBe(`Bearer ${API}`);
    expect(fetched.response!.body).not.toContain(API);
    await expect(plainApi.vaultFetch({ item: `app:${api.id}`, url: "https://evil.test/", headers: { Authorization: "Bearer {{SHOP_TOKEN}}" } })).rejects.toThrow(/only be sent to api.shop.test/);
    // a key it wasn't given isn't usable
    await expect(other.vaultRun(`app:${deploy.id}`, "env")).rejects.toThrow(/don't have the key/);
    // adding a host later takes it out of the plain agent's environment too
    expect(await owner.request("PATCH", `/api/connectors/${deploy.id}`, { hosts: ["deploy.shop.test"] })).toMatchObject({ visibleTo: [] });
    expect(envOf(plain.id)).toEqual([]);
    await owner.request("DELETE", `/api/connectors/${deploy.id}`);
    await owner.request("DELETE", `/api/connectors/${api.id}`);
  });

  it("keeps an audit line for every grant, use, refusal and take-back, with who and when", async () => {
    const lines = await owner.request<any[]>("GET", `/api/vault/audit?item=vault:${keyId}`);
    expect(lines.map((l) => l.action)).toEqual(expect.arrayContaining(["create", "grant", "use", "revoke", "asked"]));
    expect(lines.find((l) => l.action === "grant")).toMatchObject({ agentId, actorKind: "user", at: expect.any(String) });
    expect(lines.filter((l) => l.action === "use").map((l) => l.detail)).toEqual(expect.arrayContaining([expect.stringContaining("GET api.shop.test/orders → 200"), "ran curl → exit 0"]));
    await expect(member.request("GET", "/api/vault/audit")).rejects.toThrow(/owner/);
    const all = await everything();
    expect(all).not.toContain(PASSWORD);
    expect(all).not.toContain(KEY);
    expect(all).not.toContain(TOTP);
  });
});

describe("a device's own screen, for agents", () => {
  const screenOf = async () => owner.request("POST", "/api/computers", { kind: "device", nodeId });

  it("only goes to agents that run on that device", async () => {
    await fs.writeFile(path.join(nodeDir, "node.json"), JSON.stringify({ shareScreen: true }));
    await waitFor(async () => (await owner.request<any[]>("GET", "/api/nodes"))[0].capabilities?.screen.ok);
    const screen = await screenOf();
    // an agent that runs nowhere (or anywhere else) can't be given it
    await expect(owner.request("POST", "/api/agents", { handle: "far", name: "Far", harness: "custom", computerId: screen.id })).rejects.toThrow(/Only agents that run on it can use its screen/);
    // an agent elsewhere only with its owner's OK for it (Use my computers): new agents get "ask" on
    // the owner's own computers, so take that away first
    const far = await owner.request("POST", "/api/agents", { handle: "far", name: "Far", harness: "custom", settings: { useDevices: {} } });
    await owner.request("PATCH", `/api/agents/${far.id}`, { settings: { useDevices: {} } });
    await expect(owner.request("PATCH", `/api/agents/${far.id}`, { computerId: screen.id })).rejects.toThrow(/run the agent on box/);
    // with it, it may: its AI stays where it is
    await owner.request("PATCH", `/api/agents/${far.id}`, { settings: { useDevices: { [nodeId]: "ask" } } });
    expect((await owner.request("PATCH", `/api/agents/${far.id}`, { computerId: screen.id })).computerId).toBe(screen.id);
    // nor can one that has it move away and keep it, without that OK
    await owner.request("PATCH", `/api/agents/${agentId}`, { computerId: screen.id, settings: { useDevices: {} } });
    await expect(owner.request("PATCH", `/api/agents/${agentId}`, { nodeId: null })).rejects.toThrow(/Only agents that run on it/);
    // the old ways in are gone
    await expect(owner.request("POST", `/api/computers/${screen.id}/lend`, { minutes: 60 })).rejects.toThrow();
    await expect(agentApi.request("POST", "/api/computers/loans", { device: "box", reason: "x" })).rejects.toThrow();
    const vm = (await owner.request<any[]>("GET", "/api/computers")).find((c) => c.kind === "vm");
    await owner.request("PATCH", `/api/agents/${agentId}`, { computerId: vm.id });
  });
});

describe("RustDesk", () => {
  it("shows a device's RustDesk ID to its owner only", async () => {
    await fs.writeFile(path.join(nodeDir, "node.json"), JSON.stringify({ shareScreen: true, rustdesk: { id: "482117903" } }));
    await waitFor(async () => (await owner.request<any[]>("GET", "/api/nodes"))[0].capabilities?.rustdesk?.id === "482117903");
    const theirs = (await member.request<any[]>("GET", "/api/nodes"))[0];
    expect(theirs.capabilities.screen).toBeTruthy();
    expect(theirs.capabilities.rustdesk).toBeUndefined();
    // `bubble-ai node rustdesk off`
    await fs.writeFile(path.join(nodeDir, "node.json"), JSON.stringify({ shareScreen: true }));
    await waitFor(async () => !(await owner.request<any[]>("GET", "/api/nodes"))[0].capabilities?.rustdesk);
  });

  it("keeps the app its owner already uses to themselves, and checks what they enter", async () => {
    await expect(owner.request("PATCH", `/api/nodes/${nodeId}`, { remoteDesktop: { app: "rdp", value: "javascript:alert(1)" } })).rejects.toThrow(/computer name or address/);
    await expect(member.request("PATCH", `/api/nodes/${nodeId}`, { remoteDesktop: { app: "anydesk", value: "123456789" } })).rejects.toThrow(/only the person who connected/);
    await owner.request("PATCH", `/api/nodes/${nodeId}`, { remoteDesktop: { app: "anydesk", value: "123456789" } });
    expect((await owner.request<any[]>("GET", "/api/nodes"))[0].remoteDesktop).toEqual({ app: "anydesk", value: "123456789" });
    expect((await member.request<any[]>("GET", "/api/nodes"))[0].remoteDesktop).toBeNull();
    await owner.request("PATCH", `/api/nodes/${nodeId}`, { remoteDesktop: null });
    expect((await owner.request<any[]>("GET", "/api/nodes"))[0].remoteDesktop).toBeNull();
  });
});

describe("a screen's code", () => {
  const nodeJson = async (cfg: object) => fs.writeFile(path.join(nodeDir, "node.json"), JSON.stringify(cfg));
  // the device's own screen (made once, then the same one comes back)
  const screenOf = async () => owner.request("POST", "/api/computers", { kind: "device", nodeId });

  it("opens the screen only with the code picked at the device, which the device checks", async () => {
    await nodeJson({ shareScreen: true, screenCode: hashCode("pin", "246810") });
    await waitFor(async () => (await owner.request<any[]>("GET", "/api/nodes"))[0].capabilities?.screen.code === "pin");
    const screen = await screenOf();

    // signed in as its owner isn't enough
    await expect(owner.request("POST", `/api/computers/${screen.id}/view`)).rejects.toThrow(/Enter box's PIN/);
    await expect(owner.request("POST", `/api/computers/${screen.id}/view`, { code: "111111" })).rejects.toThrow(/Wrong PIN. 4 tries left/);
    await expect(owner.request("GET", `/api/computers/${screen.id}/screen?maxAge=1000`)).rejects.toThrow(/locked with its code/);
    const view = await owner.request("POST", `/api/computers/${screen.id}/view`, { code: "246810" });
    const ws = new WebSocket(url.replace("http", "ws") + view.url);
    const msgs: any[] = [];
    ws.on("message", (d) => msgs.push(JSON.parse(String(d))));
    await waitFor(() => msgs.find((m) => m.type === "frame"));
    // while it's open, its thumbnail works too; once the viewer leaves, the device closes it again
    await owner.request("GET", `/api/computers/${screen.id}/screen?maxAge=1000`);
    ws.close();
    await waitFor(() => owner.request("GET", `/api/computers/${screen.id}/screen?maxAge=1000`).then(() => false, (e: Error) => /locked/.test(e.message)));
  });

  it("lets an agent that runs on the device use it while it works, without the code", async () => {
    const screen = await screenOf();
    await owner.request("PATCH", `/api/agents/${agentId}`, { computerId: screen.id });
    // outside a run on the device, the code still guards it
    await expect(agentApi.computer({ action: "screenshot" })).rejects.toThrow(/locked with its code/);
    let seen = "";
    duringRun = async (input) => {
      const harness = new WispClient({ url, token: input.mcp!.env.BUBBLE_TOKEN });
      seen = await harness.computer<{ width: number }>({ action: "screenshot" }).then((s) => `${s.width}`, (e: Error) => e.message);
    };
    const before = calls.length;
    const general = (await owner.channels()).find((c) => c.name === "general")!;
    await owner.send(general.id, "@nova look at the screen");
    await waitFor(() => calls.length > before && seen);
    expect(seen).toMatch(/^\d+$/);
    duringRun = null;
    await waitFor(async () => !(await owner.agents()).find((a) => a.id === agentId && a.status === "busy"));
    await expect(agentApi.computer({ action: "screenshot" })).rejects.toThrow(/locked with its code/);
    const vm = (await owner.request<any[]>("GET", "/api/computers")).find((c) => c.kind === "vm");
    await owner.request("PATCH", `/api/agents/${agentId}`, { computerId: vm.id });
  });

  it("stops taking codes after too many wrong ones, and tells its owner", async () => {
    const screen = await screenOf();
    for (let i = 0; i < 4; i++) await expect(owner.request("POST", `/api/computers/${screen.id}/view`, { code: "000000" })).rejects.toThrow(/Wrong PIN/);
    await expect(owner.request("POST", `/api/computers/${screen.id}/view`, { code: "000000" })).rejects.toThrow(/Too many wrong codes/);
    await expect(owner.request("POST", `/api/computers/${screen.id}/view`, { code: "246810" })).rejects.toThrow(/Too many wrong codes/);
    await waitFor(async () => (await owner.request<any[]>("GET", `/api/computers/${screen.id}/log`)).find((l) => /stopped taking codes/.test(l.text)));
    // done: no code again, and the count cleared
    await fs.rm(path.join(nodeDir, "screen-lock.json"), { force: true });
    await nodeJson({ shareScreen: true });
    await waitFor(async () => !(await owner.request<any[]>("GET", "/api/nodes"))[0].capabilities?.screen.code);
  });
});

describe("routines", () => {
  it("runs a routine on its schedule, once per minute, with its steps in the prompt", async () => {
    const r = await owner.request("POST", "/api/routines", { agentId, name: "Weekly reporting", steps: "1. Open the dashboard\n2. Export the CSV", schedule: "30 9 * * 1", timezone: "America/New_York" });
    expect(r).toMatchObject({ status: "ready", schedule: "30 9 * * 1" });
    await expect(owner.request("POST", "/api/routines", { agentId, name: "Bad", steps: "x", schedule: "every day" })).rejects.toThrow(/valid schedule/);

    const before = calls.length;
    // Monday 2026-10-12 09:30 in New York is 13:30 UTC
    await hub.routines.tick(new Date("2026-10-12T13:30:20Z"));
    await hub.routines.tick(new Date("2026-10-12T13:30:50Z"));
    await hub.routines.tick(new Date("2026-10-12T13:31:10Z"));
    await waitFor(() => calls.length > before);
    await new Promise((res) => setTimeout(res, 200));
    expect(calls.length - before).toBe(1);
    expect(calls.at(-1)!.prompt).toContain("## Routine to run now: Weekly reporting");
    expect(calls.at(-1)!.prompt).toContain("Export the CSV");
  });

  it("turns what a person showed into a skill, not a routine", async () => {
    const vm = (await owner.request<any[]>("GET", "/api/computers")).find((c) => c.kind === "vm");
    const routinesBefore = (await owner.request<any[]>("GET", "/api/routines")).length;
    const before = calls.length;
    const r = await owner.request("POST", "/api/routines/teach", {
      agentId,
      name: "File expenses",
      computerId: vm.id,
      durationMs: 52_000,
      narration: "Receipts are in the shared inbox.",
      steps: [
        { at: 1200, kind: "click", x: 40, y: 80, element: { url: "https://expenses.example.com/", role: "button", name: "New expense", selector: "#new" } },
        { at: 4000, kind: "type", text: "receipts" },
        { at: 5000, kind: "key", keys: "Enter" },
      ],
    });
    expect(r).toMatchObject({ name: "File expenses", recordingPath: `agents/${agentId}/lessons/file-expenses.md`, channelId: expect.any(String), messageId: expect.any(String) });
    // no routine: a skill has no schedule
    expect((await owner.request<any[]>("GET", "/api/routines")).length).toBe(routinesBefore);
    const rec = await owner.readNote(r.recordingPath);
    expect(rec.content).toContain('2. [0:04] typed "receipts"');
    // what was clicked on a web page, not only where
    expect(rec.content).toContain('1. [0:01] clicked at (40, 80) on the button "New expense" (#new) at https://expenses.example.com/');
    expect(rec.content).toContain("Receipts are in the shared inbox.");
    await waitFor(() => calls.length > before);
    const prompt = calls.at(-1)!.prompt;
    expect(prompt).toContain("## Learning a skill: File expenses");
    expect(prompt).toContain('skill_save (name "File expenses")');
    expect(prompt).toContain("Receipts are in the shared inbox.");

    const { skill } = await agentApi.saveSkill({ name: "File expenses", content: "1. Open the shared inbox\n2. Search for receipts" });
    expect(skill).toMatchObject({ source: "learned", learnedBy: agentId, slug: "file-expenses" });
    expect((await owner.request<any[]>("GET", "/api/skills")).some((s) => s.id === skill.id)).toBe(true);
  });

  it("won't start teaching while saving skills is off", async () => {
    await owner.request("PUT", "/api/settings/agents", { learnSkills: false });
    try {
      await expect(owner.request("POST", "/api/routines/teach", { agentId, name: "Water plants", steps: [{ at: 0, kind: "click", x: 1, y: 1 }], durationMs: 1 })).rejects.toThrow(/Saving skills is off/);
    } finally {
      await owner.request("PUT", "/api/settings/agents", { learnSkills: true });
    }
  });

  it("turns routines older hubs left learning into skills", async () => {
    const ws = hub.store.agent(agentId)!.workspaceId;
    const userId = hub.store.members(ws).find((m) => m.role === "owner")!.id;
    const vault = hub.vault(ws);
    const author = { name: "test", email: "t@x" };
    const make = async (name: string, schedule: string | null) => {
      const slug = name.toLowerCase().replace(/\W+/g, "-");
      const notePath = `agents/${agentId}/routines/${slug}.md`;
      await vault.write(notePath.replace(/\.md$/, ".recording.md"), `# Recording: ${name}\n\n## Steps\n1. [0:01] clicked at (4, 8)\n`, author, "rec");
      await vault.write(notePath, `# ${name}\n\nlearning\n`, author, "note");
      return hub.store.createRoutine({ workspaceId: ws, agentId, name, notePath, schedule, timezone: "UTC", channelId: null, status: "learning", createdBy: { kind: "user", id: userId } });
    };
    const plain = await make("Old lesson", null);
    const timed = await make("Old timed lesson", "0 9 * * 1");
    await hub.routines.migrateLearning();

    expect(hub.store.routine(plain.id)).toBeUndefined();
    expect(hub.store.learningRoutines()).toEqual([]);
    const learned = hub.skills.learnedBy(ws, agentId);
    const old = learned.find((s) => s.name === "Old lesson")!;
    expect(old.content).toContain("clicked at (4, 8)");
    expect(old.agentIds).toContain(agentId);
    expect((await vault.read(`agents/${agentId}/skills/${old.slug}/SKILL.md`)).content).toContain("clicked at (4, 8)");
    // the one with a schedule keeps it, as a routine that follows the skill
    const kept = hub.store.routine(timed.id)!;
    const timedSkill = learned.find((s) => s.name === "Old timed lesson")!;
    expect(kept).toMatchObject({ status: "ready", schedule: "0 9 * * 1" });
    expect((await vault.read(kept.notePath)).content).toContain(`Follow the skill /${timedSkill.slug}.`);
  });

  it("keeps learning routines as they are while skills are off, and converts them when skills go on", async () => {
    const ws = hub.store.agent(agentId)!.workspaceId;
    const userId = hub.store.members(ws).find((m) => m.role === "owner")!.id;
    const vault = hub.vault(ws);
    const notePath = `agents/${agentId}/routines/off-lesson.md`;
    await vault.write(notePath.replace(/\.md$/, ".recording.md"), `# Recording: Off lesson\n\n## Steps\n1. [0:01] typed "hi"\n`, { name: "test", email: "t@x" }, "rec");
    await vault.write(notePath, `# Off lesson\n\nlearning\n`, { name: "test", email: "t@x" }, "note");
    const r = hub.store.createRoutine({ workspaceId: ws, agentId, name: "Off lesson", notePath, schedule: null, timezone: "UTC", channelId: null, status: "learning", createdBy: { kind: "user", id: userId } });

    await owner.request("PUT", "/api/settings/agents", { learnSkills: false });
    await hub.routines.migrateLearning(); // what a restart does
    expect(hub.store.routine(r.id)).toMatchObject({ status: "learning" });
    expect(hub.skills.learnedBy(ws, agentId).find((s) => s.name === "Off lesson")).toBeUndefined();
    // saving another setting while skills stay off doesn't convert it either
    await owner.request("PUT", "/api/settings/agents", { maxHops: 8 });
    expect(hub.store.routine(r.id)).toMatchObject({ status: "learning" });

    await owner.request("PUT", "/api/settings/agents", { learnSkills: true });
    expect(hub.store.routine(r.id)).toBeUndefined();
    expect(hub.skills.learnedBy(ws, agentId).find((s) => s.name === "Off lesson")!.content).toContain('typed "hi"');
    await owner.request("PUT", "/api/settings/agents", { maxHops: 6 });
  });
});

describe("importing existing agents", () => {
  it("brings a Hermes agent in with its soul and notes", async () => {
    const a = await owner.request("POST", "/api/agents/import", { nodeId, key: "hermes:default", handle: "machelper" });
    expect(a).toMatchObject({ handle: "machelper", name: "Mac Helper", harness: "hermes", nodeId });
    expect((await owner.readNote(`agents/${a.id}/SOUL.md`)).content).toContain("Warm and brief.");
    expect((await owner.readNote(`agents/${a.id}/imported/MEMORY.md`)).content).toContain("likes short answers");
    const sub = await owner.request("POST", "/api/agents/import", { nodeId, key: "claude-code:reviewer", handle: "reviewer" });
    expect(sub).toMatchObject({ harness: "claude-code", model: "opus", instructions: "You review pull requests carefully." });
    await expect(owner.request("POST", "/api/agents/import", { nodeId, key: "hermes:nope", handle: "nope" })).rejects.toThrow(/isn't on this device/);
  });
});

describe("Orgo", () => {
  it("checks the key, makes a cloud computer, and drives it with the hub's key", async () => {
    await expect(owner.request("POST", "/api/computers", { kind: "orgo", name: "Cloud" })).rejects.toThrow(/Orgo API key/);
    await expect(owner.request("PUT", "/api/settings/computers", { orgoApiKey: "sk_bad" })).rejects.toThrow(/didn't accept/);
    expect(await owner.request("PUT", "/api/settings/computers", { orgoApiKey: "sk_good" })).toMatchObject({ orgo: { configured: true, hint: "…good" }, defaults: { vmSize: "medium", controlIdleMinutes: 10 } });

    const cloud = await owner.request("POST", "/api/computers", { kind: "orgo", name: "Cloud" });
    expect(cloud).toMatchObject({ kind: "orgo", online: true, transport: "vnc", config: { computerId: "11111111-1111-4111-8111-111111111111", instanceId: "inst-1" } });
    const scout = await owner.request("POST", "/api/agents", { handle: "scout", name: "Scout", harness: "custom", nodeId, computerId: cloud.id });
    const scoutApi = new WispClient({ url, token: (await owner.request("POST", `/api/agents/${scout.id}/token`)).token });
    await scoutApi.computer({ action: "click", x: 640, y: 400, space: { width: 1280, height: 800 }, double: true });
    expect(orgoCalls.at(-1)).toMatchObject({ method: "POST", url: expect.stringContaining("/computers/11111111-1111-4111-8111-111111111111/click"), body: { x: 640, y: 400, button: "left", double: true } });
    await scoutApi.computer({ action: "key", keys: "Enter" });
    expect(orgoCalls.at(-1)!.body).toEqual({ key: "Return" });

    // the live view goes through the hub, which signs in to the screen itself: neither the API key nor the VNC password reaches browsers
    const view = await owner.request("POST", `/api/computers/${cloud.id}/view`);
    expect(view).toMatchObject({ transport: "vnc", direct: false, url: expect.stringMatching(new RegExp(`^/ws/computers/${cloud.id}/vnc\\?ticket=`)) });
    expect(JSON.stringify(view)).not.toContain("pw");
    expect(JSON.stringify(await owner.request("GET", "/api/computers"))).not.toContain("sk_good");
    const ws = new WebSocket(url.replace("http", "ws") + view.url);
    const frames: Buffer[] = [];
    ws.on("message", (d) => frames.push(Buffer.from(d as Buffer)));
    const next = (n: number) => waitFor(() => (frames.length >= n ? frames[n - 1] : undefined));
    expect((await next(1)).toString()).toBe("RFB 003.008\n");
    ws.send("RFB 003.008\n");
    expect([...(await next(2))]).toEqual([1, 1]); // no password asked of the browser
    ws.send(Buffer.from([1]));
    expect([...(await next(3))]).toEqual([0, 0, 0, 0]);
    ws.send(Buffer.from("ping"));
    expect((await next(4)).toString()).toBe("ping"); // through to the screen and back
    ws.close();

    await owner.request("DELETE", `/api/computers/${cloud.id}`);
    expect(orgoCalls.at(-1)).toMatchObject({ method: "DELETE" });
    expect((await owner.agents()).find((a) => a.id === scout.id)!.computerId).toBeNull();
  });
});

describe("an offline device", () => {
  it("tells the agent which device and since when, and its owner once per outage", async () => {
    const vm = (await owner.request<any[]>("GET", "/api/computers")).find((c) => c.kind === "vm")!;
    await owner.request("PATCH", `/api/agents/${agentId}`, { computerId: vm.id });
    const alerts: string[] = [];
    const sendTo = hub.apns.sendTo.bind(hub.apns);
    hub.apns.sendTo = async (ws, user, payload) => (alerts.push(payload.aps.alert.title), sendTo(ws, user, payload));

    daemon.stop();
    await waitFor(() => !hub.isNodeOnline(nodeId));
    // a blip: the agent hears it's offline, nobody's woken for it
    await expect(agentApi.computer({ action: "screenshot" })).rejects.toThrow(/offline: its device went away a moment ago/);
    expect(alerts).toEqual([]);

    // gone a while: the owner hears once, however many times agents try
    hub.store.db.prepare("UPDATE nodes SET last_seen = ? WHERE id = ?").run(new Date(Date.now() - 35 * 60_000).toISOString(), nodeId);
    (hub.computers as any).hubStarted = 0;
    await expect(agentApi.computer({ action: "screenshot" })).rejects.toThrow(/went away 35 minutes ago.*Me has been told/);
    await expect(agentApi.computer({ action: "click", x: 1, y: 1 })).rejects.toThrow(/35 minutes ago/);
    expect(alerts).toEqual(["Nova's desk is offline"]);
    expect((await owner.request<any[]>("GET", `/api/computers/${vm.id}/log`)).some((l) => /Nova couldn't use it\. It went offline 35 minutes ago/.test(l.text))).toBe(true);

    // back: one "back online", and the next outage alerts again
    daemon.start();
    await waitFor(() => hub.isNodeOnline(nodeId));
    await waitFor(() => alerts.length === 2);
    expect(alerts[1]).toBe("Nova's desk is back online");
    hub.apns.sendTo = sendTo;
  });
});
