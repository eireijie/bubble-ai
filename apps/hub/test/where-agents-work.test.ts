import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { WispClient } from "@bubble-ai/sdk";
import { buildHub } from "../src/app.ts";
import { HOME_KEY, SHARED_KEY, adoptShared, mayShareOnDemand } from "../src/shared-computer.ts";
import { agentDefaults } from "../src/agent-defaults.ts";
import type { Hub } from "../src/hub.ts";
import { makeRoomFor } from "./room.ts";

vi.setConfig({ testTimeout: 30_000 });

/**
 * First run, "Where should it work?": the shared desktop (one computer, a screen per agent), the
 * person's own computer (asking first), or no screen; and the default for every agent after it.
 */

let dir: string;
let hub: Hub;
let url: string;
let close: () => Promise<void>;
let owner: WispClient;
let member: WispClient;
let ws: string;
let server: string;
let mac: string;
let laptop: string;

const caps = (platform: string, vm: boolean, screen: boolean) => ({ platform, arch: "x64", memoryGb: 8, screen: screen ? { ok: true, detail: "" } : { ok: false, detail: "" }, vm: { ok: vm, detail: "" } });

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-where-"));
  const built = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
  hub = built.hub;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  url = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  close = () => built.app.close();
  const setup = await (await fetch(url + "/api/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "me@example.com", name: "Me", password: "password123", features: "everything" }) })).json();
  owner = new WispClient({ url, token: setup.token });
  ws = setup.workspace?.id ?? hub.store.firstWorkspace()!.id;
  await makeRoomFor(hub, owner, { name: "general" });
  server = (await owner.request("POST", "/api/nodes", { name: "Linux server" })).node.id;
  hub.store.setSetting(ws, HOME_KEY, server);
  mac = (await owner.request("POST", "/api/nodes", { name: "Mac mini" })).node.id;
  laptop = (await owner.request("POST", "/api/nodes", { name: "Windows laptop" })).node.id;
  hub.store.setNodeCapabilities(mac, caps("darwin", false, true));
  hub.store.setNodeCapabilities(laptop, caps("win32", false, true));
  await owner.request("POST", "/api/members", { email: "m@example.com", name: "Mem", password: "password123", role: "member" });
  member = new WispClient({ url, token: (await (await fetch(url + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "m@example.com", password: "password123" }) })).json()).token });
});

afterAll(async () => {
  await close();
  await fs.rm(dir, { recursive: true, force: true });
});

const agent = (handle: string, nodeId = server) => owner.request("POST", "/api/agents", { handle, name: handle, harness: "custom", nodeId, useDefaults: true });

describe("where the first agent works", () => {
  it("can't put it on the shared desktop while no device can run one", async () => {
    hub.store.setNodeCapabilities(server, caps("linux", false, false));
    const a = await agent("early");
    await expect(owner.request("POST", `/api/agents/${a.id}/where`, { where: "shared" })).rejects.toThrow(/409|shared desktop/);
    expect(hub.store.setting(ws, SHARED_KEY)).toBeNull();
  });

  it("is only the owner's choice", async () => {
    const a = await agent("someone");
    await expect(member.request("POST", `/api/agents/${a.id}/where`, { where: "none" })).rejects.toThrow(/403|owner/i);
  });

  it("shared desktop: on the one shared computer, which starts building now, and the default after", async () => {
    hub.store.setNodeCapabilities(server, caps("linux", true, false));
    const started = vi.spyOn(hub.computers, "startInBackground").mockImplementation(() => {});
    const a = await agent("juno");
    const res = await owner.request("POST", `/api/agents/${a.id}/where`, { where: "shared" });
    const shared = hub.store.setting(ws, SHARED_KEY)!;
    expect(res.agent.computerId).toBe(shared);
    expect(res.computer.id).toBe(shared);
    expect(started).toHaveBeenCalledTimes(1);
    expect(agentDefaults(hub.store, ws).computer).toBe("shared");
    // the next agents get a screen there too, never a computer each
    const b = await agent("pip");
    const c = await agent("moss");
    expect(b.computerId).toBe(shared);
    expect(c.computerId).toBe(shared);
    expect(hub.store.computers(ws).filter((x) => x.kind === "vm")).toHaveLength(1);
    started.mockRestore();
  });

  it("my computer: works on its device, asking before each use", async () => {
    const a = await agent("local", mac);
    const res = await owner.request("POST", `/api/agents/${a.id}/where`, { where: "device" });
    expect(res.agent.computerId).toBeNull();
    expect(res.agent.settings.useDevices[mac]).toBe("ask");
    expect(res.agent.settings.headless).toBeUndefined();
    expect(agentDefaults(hub.store, ws).computer).toBe("device");
  });

  it("no screen: chat, shell and files only", async () => {
    const a = await agent("quiet");
    await owner.request("PATCH", `/api/agents/${a.id}`, { settings: { useDevices: { [mac]: "tell" } } });
    const res = await owner.request("POST", `/api/agents/${a.id}/where`, { where: "none" });
    expect(res.agent.computerId).toBeNull();
    expect(res.agent.settings.headless).toBe(true);
    expect(res.agent.settings.useDevices).toBeUndefined();
    expect(hub.computerSection(a.id)).toBe("");
    expect(agentDefaults(hub.store, ws).computer).toBe("none");
  });
});

describe("an agent on the shared desktop and the person's other computers", () => {
  it("is told it can use them without moving there", async () => {
    const started = vi.spyOn(hub.computers, "startInBackground").mockImplementation(() => {});
    const a = await agent("helper");
    await owner.request("POST", `/api/agents/${a.id}/where`, { where: "shared" });
    await owner.request("PATCH", `/api/agents/${a.id}`, { settings: { useDevices: { [mac]: "tell", [laptop]: "ask" } } });
    const section = hub.computerSection(a.id);
    expect(section).toContain("## Your computer");
    expect(section).toContain("## Other computers you can use");
    expect(section).toContain('"Mac mini"');
    expect(section).toContain('"Windows laptop" (asks once)');
    // Device file permission does not imply screen, input or shell control
    expect(section).toMatch(/Files \(find, read, copy, change, delete\) go through the device tools.*device_search/);
    expect(section).toMatch(/Personal screen, input and shell control are unavailable/);
    expect(section).toMatch(/You keep running where you are/);
    started.mockRestore();
  });

  it("isn't told about any when it may use none", async () => {
    const started = vi.spyOn(hub.computers, "startInBackground").mockImplementation(() => {});
    const a = await agent("solo");
    await owner.request("POST", `/api/agents/${a.id}/where`, { where: "shared" });
    await owner.request("PATCH", `/api/agents/${a.id}`, { settings: { useDevices: {} } });
    expect(hub.computerSection(a.id)).not.toContain("Other computers");
    started.mockRestore();
  });
});

describe("review fixes", () => {
  it("my computer on a device that could run the shared desktop: never moved onto it, nor are the agents after it", async () => {
    hub.store.setNodeCapabilities(server, caps("linux", true, false));
    const a = await agent("stays");
    const res = await owner.request("POST", `/api/agents/${a.id}/where`, { where: "device" });
    expect(res.agent.settings.noShared).toBe(true);
    expect(mayShareOnDemand(hub, a.id)).toBe(false);
    expect(adoptShared(hub, ws)).not.toContain(a.id);
    const next = await agent("next");
    expect(next.settings.noShared).toBe(true);
    expect(mayShareOnDemand(hub, next.id)).toBe(false);
    // choosing the shared desktop again clears it
    const started = vi.spyOn(hub.computers, "startInBackground").mockImplementation(() => {});
    const back = await owner.request("POST", `/api/agents/${a.id}/where`, { where: "shared" });
    expect(back.agent.settings.noShared).toBeUndefined();
    started.mockRestore();
  });

  it("my computer only asks to use a device that is the chooser's own", async () => {
    const theirs = (await member.request("POST", "/api/nodes", { name: "Mem's laptop" })).node.id;
    const a = await member.request("POST", "/api/agents", { handle: "visitor", name: "visitor", harness: "custom", nodeId: theirs });
    const res = await owner.request("POST", `/api/agents/${a.id}/where`, { where: "device" });
    expect(res.agent.settings.useDevices?.[theirs]).toBeUndefined();
  });

  it("won't put the shared desktop on a different device from the agent's AI tool", async () => {
    const a = await agent("elsewhere", mac);
    await expect(owner.request("POST", `/api/agents/${a.id}/where`, { where: "shared" })).rejects.toThrow(/409|different device/);
    expect(hub.store.agent(a.id)!.computerId).toBeNull();
  });

  it("won't put a member's agent on the owner's shared desktop", async () => {
    const a = await member.request("POST", "/api/agents", { handle: "memsbot", name: "memsbot", harness: "custom" });
    await expect(owner.request("POST", `/api/agents/${a.id}/where`, { where: "shared" })).rejects.toThrow(/409|owner/);
    expect(hub.store.agent(a.id)!.computerId).toBeNull();
  });
});
