import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { ClientEvent, Computer, ComputerMarks } from "@bubble-ai/core";
import { WispClient } from "@bubble-ai/sdk";
import { createWispMcp } from "@bubble-ai/mcp/src/server.ts";
import { MarkBoard, type MarkedScreen } from "../src/computer-marks.ts";
import { buildHub } from "../src/app.ts";
import type { Hub } from "../src/hub.ts";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const PART = { x: 0.1, y: 0.1, width: 0.2, height: 0.1 };
const box = { kind: "box" as const, at: PART };

describe("the board of marks", () => {
  function setup(seen: MarkedScreen[]) {
    vi.useFakeTimers();
    const told: [string, ComputerMarks | null][] = [];
    const name = (at: MarkedScreen) => `${at.computerId}/${at.screen ?? "-"}`;
    const watching = new Set(seen.map(name));
    const board = new MarkBoard({ watched: (at) => watching.has(name(at)), tell: (at, set) => told.push([name(at), set]) });
    return { board, told, watching, last: () => told.at(-1) };
  }
  afterEach(() => vi.useRealTimers());
  const VM = { computerId: "c1", screen: null }, NOVA = { computerId: "c2", screen: "nova" }, PIP = { computerId: "c2", screen: "pip" };

  it("draws only where someone is watching that very screen", () => {
    const f = setup([VM, NOVA]);
    expect(f.board.draw(NOVA, "nova", "r1", [box])).toBe(true);
    expect(f.board.draw(PIP, "pip", "r2", [box])).toBe(false);
    expect(f.told).toHaveLength(1);
    expect(f.last()).toEqual(["c2/nova", expect.objectContaining({ computerId: "c2", screen: "nova", agentId: "nova", marks: [{ ...box, id: "m1" }] })]);
    // one screen's marks are never another's
    expect(f.board.on(PIP)).toBeNull();
    expect(f.board.on({ computerId: "c2", screen: null })).toBeNull();
    expect(f.board.on(VM)).toBeNull();
  });

  it("takes down the ones that changed, all of them when cleared, and never those of a newer set", () => {
    const f = setup([VM]);
    f.board.draw(VM, "a", "r1", [box, box]);
    const first = f.board.on(VM)!;
    f.board.clear(VM, first.id, ["m1"]);
    expect(f.last()![1]!.marks.map((m) => m.id)).toEqual(["m2"]);
    f.board.clear(VM, first.id, ["m1"]);
    expect(f.told).toHaveLength(2);
    f.board.draw(VM, "a", "r1", [box]);
    f.board.clear(VM, first.id);
    expect(f.board.on(VM)).not.toBeNull();
    f.board.clear(VM, f.board.on(VM)!.id);
    expect(f.last()).toEqual(["c1/-", null]);
  });

  it("goes when its request is stopped, when the agent moves on, after two minutes, and with the computer", () => {
    const f = setup([VM, NOVA, PIP]);
    const draw = () => f.board.draw(VM, "a", "r1", [box]);
    draw();
    f.board.stopped("r2");
    expect(f.board.on(VM)).not.toBeNull();
    f.board.stopped("r1");
    expect(f.last()).toEqual(["c1/-", null]);
    draw();
    f.board.movedOn(VM);
    expect(f.board.on(VM)).toBeNull();
    draw();
    vi.advanceTimersByTime(119_000);
    expect(f.board.on(VM)).not.toBeNull();
    vi.advanceTimersByTime(2000);
    expect(f.board.on(VM)).toBeNull();
    f.board.draw(NOVA, "nova", null, [box]);
    f.board.draw(PIP, "pip", null, [box]);
    f.board.gone("c2", (screen) => screen === "pip");
    expect([f.board.on(NOVA), !!f.board.on(PIP)]).toEqual([null, true]);
  });

  it("stays while a view is swapped for another, and goes when nobody is left", () => {
    const f = setup([VM]);
    f.board.draw(VM, "a", "r1", [box]);
    f.watching.clear();
    f.board.viewLeft("c1");
    vi.advanceTimersByTime(3000);
    f.watching.add("c1/-");
    vi.advanceTimersByTime(20_000);
    expect(f.board.on(VM)).not.toBeNull();
    f.watching.clear();
    f.board.viewLeft("c1");
    vi.advanceTimersByTime(9000);
    expect(f.board.on(VM)).toBeNull();
  });
});

describe("drawing on an agent's computer", () => {
  let dir: string, base: string, hub: Hub, close: () => Promise<void>;
  let owner: string, member: string, ownerId: string, agentId: string, agentToken: string, vm: Computer;
  const sockets: WebSocket[] = [];

  async function api<T = any>(method: string, url: string, body?: unknown, token = owner): Promise<{ status: number; data: T }> {
    const res = await fetch(base + url, { method, headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
    const text = await res.text();
    return { status: res.status, data: (text ? JSON.parse(text) : null) as T };
  }
  /** Someone's page: what it hears about marks. */
  async function page(token: string) {
    const heard: Extract<ClientEvent, { type: "computer_marks" }>[] = [];
    const ws = new WebSocket(`${base.replace("http", "ws")}/ws`);
    ws.on("open", () => ws.send(JSON.stringify({ type: "auth", token })));
    sockets.push(ws);
    ws.on("message", (raw) => {
      const e = JSON.parse(raw.toString());
      if (e.type === "computer_marks") heard.push(e);
    });
    await new Promise((ok, no) => (ws.once("message", ok), ws.once("error", no)));
    return heard;
  }
  const SPACE = { width: 1280, height: 800 };
  const marks = [{ kind: "box", at: { x: 128, y: 80, width: 256, height: 80 }, label: "Click Export" }];
  const draw = (list: unknown[] = marks) => api("POST", "/api/computers/mine/marks", { marks: list, space: SPACE }, agentToken);
  /** As if this person had its screen open live. */
  const views = () => (hub.computers as unknown as { views: Set<unknown> }).views;
  const watch = (userId: string, screen?: string) => {
    const view = { computerId: vm.id, userId, screen };
    views().add(view);
    return () => void views().delete(view);
  };

  beforeAll(async () => {
    dir = await fsp.mkdtemp(path.join(os.tmpdir(), "bubble-marks-"));
    const built = await buildHub({ dataDir: dir, setupCode: false, logger: false });
    hub = built.hub;
    await built.app.listen({ port: 0, host: "127.0.0.1" });
    base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
    close = () => built.app.close();
    owner = (await api("POST", "/api/setup", { email: "o@example.com", name: "Owner", password: "password123", features: "everything", workspaceName: "Lab" }, "")).data.token;
    const { code } = (await api("POST", "/api/invites", { role: "member" })).data;
    member = (await api("POST", "/api/invites/accept", { code, email: "m@example.com", name: "Mem", password: "password123" }, "")).data.token;
    ownerId = hub.store.userByEmail("o@example.com")!.id;
    const node = (await api("POST", "/api/nodes", { name: "Owner's Mac" })).data.node;
    vm = hub.store.createComputer({ workspaceId: node.workspaceId, name: "Scout's computer", kind: "vm", nodeId: node.id, config: {}, status: "ready" });
    agentId = (await api("POST", "/api/agents", { handle: "scout", name: "Scout", harness: "claude-code", greet: "later", computerId: vm.id })).data.id;
    agentToken = (await api("POST", `/api/agents/${agentId}/token`)).data.token;
  });
  afterEach(() => {
    views().clear();
    hub.computers.marks.gone(vm.id);
  });
  afterAll(async () => {
    for (const ws of sockets) ws.terminate();
    await close();
    await fsp.rm(dir, { recursive: true, force: true });
  });

  it("says so when nobody is watching, and draws nothing", async () => {
    const r = await draw();
    expect(r.status).toBe(409);
    expect(r.data.error).toMatch(/Nobody is watching/);
    // a member who may not use this computer doesn't count as watching it
    watch(hub.store.userByEmail("m@example.com")!.id);
    expect((await draw()).status).toBe(409);
  });

  it("reaches the people who may use that computer, and nobody else", async () => {
    const mine = await page(owner), theirs = await page(member);
    watch(ownerId);
    expect((await draw()).status).toBe(200);
    await vi.waitFor(() => expect(mine).toHaveLength(1));
    expect(mine[0]).toEqual({ type: "computer_marks", computerId: vm.id, screen: null, marks: expect.objectContaining({ agentId, marks: [{ id: "m1", kind: "box", at: { x: 0.1, y: 0.1, width: 0.2, height: 0.1 }, label: "Click Export" }] }) });
    expect((await api("GET", `/api/computers/${vm.id}/marks`)).data.marks).toEqual(mine[0].marks);
    expect((await api("GET", `/api/computers/${vm.id}/marks`, undefined, member)).status).toBe(403);
    expect((await api("POST", `/api/computers/${vm.id}/marks/clear`, { set: mine[0].marks!.id }, member)).status).toBe(403);
    expect((await api("GET", `/api/computers/${vm.id}/marks`)).data.marks).not.toBeNull();
    // a page that saw what's under it change
    expect((await api("POST", `/api/computers/${vm.id}/marks/clear`, { set: mine[0].marks!.id, marks: ["m1"] })).status).toBe(200);
    await vi.waitFor(() => expect(mine.at(-1)).toMatchObject({ marks: null }));
    expect(theirs).toEqual([]);
  });

  it("goes when the agent does its next thing there or is stopped, not when it only looks", async () => {
    const on = () => hub.computers.marks.on({ computerId: vm.id, screen: null });
    const device = vi.spyOn(hub, "isNodeOnline").mockReturnValue(true);
    const ask = vi.spyOn(hub.computers, "nodeRequest").mockResolvedValue({ ok: true, image: "aGk=", ...SPACE });
    try {
      watch(ownerId);
      await draw();
      const does = (action: object) => api("POST", "/api/computers/mine/act", { action }, agentToken);
      expect((await does({ action: "screenshot" })).status).toBe(200);
      expect(on()).not.toBeNull();
      expect((await does({ action: "click", x: 1, y: 1, space: SPACE })).status).toBe(200);
      expect(on()).toBeNull();
    } finally {
      ask.mockRestore();
      device.mockRestore();
    }
    const channelId = hub.store.dmChannel(vm.workspaceId, ownerId, agentId).id;
    const m = hub.postMessage({ channelId, threadId: null, author: { kind: "user", id: ownerId }, body: "Show me", route: false });
    const runId = hub.store.createRun({ agentId, channelId, threadId: null, triggerMessageId: m.id, hop: 0, requestedBy: ownerId });
    hub.store.setRunStatus(runId, "running");
    await new WispClient({ url: base, token: agentToken, runId }).computerMarks([{ kind: "box", at: { x: 1, y: 1, width: 9, height: 9 } }], SPACE);
    expect(on()).not.toBeNull();
    hub.cancelRun(runId);
    expect(on()).toBeNull();
  });

  it("goes when its browser tools change the page, not when they only look, and says whether any are up", async () => {
    const on = () => hub.computers.marks.on({ computerId: vm.id, screen: null });
    const free = (query = "") => api("GET", `/api/computers/mine/free${query}`, undefined, agentToken);
    watch(ownerId);
    expect((await free()).data).toEqual({ ok: true, marks: false });
    await draw();
    expect((await free()).data).toEqual({ ok: true, marks: true });
    expect(on()).not.toBeNull();
    expect((await free("?acting=1")).data).toEqual({ ok: true, marks: false });
    expect(on()).toBeNull();
  });

  it("on one screen for everybody, no agent clears or draws over what another is showing there", async () => {
    const other = (await api("POST", "/api/agents", { handle: "pip", name: "Pip", harness: "claude-code", greet: "later", computerId: vm.id })).data.id;
    const token = (await api("POST", `/api/agents/${other}/token`)).data.token;
    const pip = (list: unknown[]) => api("POST", "/api/computers/mine/marks", { marks: list, space: SPACE }, token);
    const by = () => hub.computers.marks.on({ computerId: vm.id, screen: null })?.agentId;
    const running = vi.spyOn(hub, "currentRun").mockImplementation((id) => (id === agentId ? ({ id: "r1" } as never) : undefined) as never);
    try {
      watch(ownerId);
      await draw();
      expect((await pip([])).status).toBe(200);
      await api("GET", "/api/computers/mine/free?acting=1", undefined, token);
      expect(by()).toBe(agentId);
      const refused = await pip(marks);
      expect(refused.status).toBe(409);
      expect(refused.data.error).toMatch(/@scout is using/);
      expect(by()).toBe(agentId);
      // done with its work: the screen is anyone's
      running.mockReturnValue(undefined as never);
      expect((await pip(marks)).status).toBe(200);
      expect(by()).toBe(other);
    } finally {
      running.mockRestore();
    }
  });

  it("on one screen for everybody, another agent's click leaves what this one is showing", async () => {
    const other = (await api("POST", "/api/agents", { handle: "dot", name: "Dot", harness: "claude-code", greet: "later", computerId: vm.id })).data.id;
    const token = (await api("POST", `/api/agents/${other}/token`)).data.token;
    const by = () => hub.computers.marks.on({ computerId: vm.id, screen: null })?.agentId;
    const device = vi.spyOn(hub, "isNodeOnline").mockReturnValue(true);
    const ask = vi.spyOn(hub.computers, "nodeRequest").mockResolvedValue({ ok: true });
    try {
      watch(ownerId);
      await draw();
      const click = { action: { action: "click", x: 900, y: 700, space: SPACE } };
      expect((await api("POST", "/api/computers/mine/act", click, token)).status).toBe(200);
      expect(by()).toBe(agentId);
      expect((await api("POST", "/api/computers/mine/act", click, agentToken)).status).toBe(200);
      expect(by()).toBeUndefined();
    } finally {
      ask.mockRestore();
      device.mockRestore();
    }
  });

  it("its browser tools stopping isn't it working there again: a hand it asked for stands, and nobody is woken for it", async () => {
    const ending = () => api("GET", "/api/computers/mine/free?ending=1", undefined, agentToken);
    const help = () => hub.store.computer(vm.id)!.help;
    const channelId = hub.store.dmChannel(vm.workspaceId, ownerId, agentId).id;
    const m = hub.postMessage({ channelId, threadId: null, author: { kind: "user", id: ownerId }, body: "Order it", route: false });
    const runId = hub.store.createRun({ agentId, channelId, threadId: null, triggerMessageId: m.id, hop: 0, requestedBy: ownerId });
    hub.store.setRunStatus(runId, "running");
    try {
      expect((await ending()).data).toEqual({ ok: true, marks: false, asked: false });
      watch(ownerId);
      await draw();
      expect((await ending()).data).toEqual({ ok: true, marks: true, asked: false });
      hub.computers.requestHelp(hub.store.computer(vm.id)!, agentId, "Sign in to the shop", { channelId, threadId: null });
      expect((await ending()).data).toMatchObject({ asked: true });
      expect(help()).toMatchObject({ agentId, request: "Sign in to the shop" });
      // while its person has it: left as it is, and handing back has no refused work of this to wake
      views().clear();
      hub.computers.take(hub.store.computer(vm.id)!, ownerId);
      const refused = await ending();
      expect([refused.status, refused.data.error]).toEqual([409, "Owner is using Scout's computer right now."]);
      expect(hub.computers.waits(runId)).toBe(false);
      expect(help()).not.toBeNull();
      // doing something there is another matter
      expect((await api("GET", "/api/computers/mine/free?acting=1", undefined, agentToken)).status).toBe(409);
      expect(hub.computers.waits(runId)).toBe(true);
    } finally {
      hub.store.updateComputer(vm.id, { help: null });
      hub.cancelRun(runId);
      if (hub.computers.controller(vm.id)) hub.computers.release(hub.store.computer(vm.id)!, ownerId);
    }
  });

  it("answers a person with nothing there, not with no answer, for a computer that can't look", async () => {
    const device = vi.spyOn(hub, "isNodeOnline").mockReturnValue(true);
    const ask = vi.spyOn(hub.computers, "nodeRequest").mockResolvedValue(undefined);
    try {
      expect((await api("POST", `/api/computers/${vm.id}/act`, { action: { action: "inspect", x: 5, y: 5, any: true } })).data).toEqual({ element: null });
    } finally {
      ask.mockRestore();
      device.mockRestore();
    }
  });

  it("is a person's to ask what's in, not an agent's", async () => {
    expect((await api("POST", "/api/computers/mine/act", { action: { action: "inspect", x: 5, y: 5, any: true } }, agentToken)).status).toBe(403);
  });

  it("what's in its windows is for the same people as its live view", async () => {
    expect((await api("POST", `/api/computers/${vm.id}/act`, { action: { action: "inspect", x: 5, y: 5, any: true } }, member)).status).toBe(403);
  });

  it("only agents draw, on their own computer, with places that are on it", async () => {
    watch(ownerId);
    expect((await api("POST", "/api/computers/mine/marks", { marks, space: SPACE })).status).toBe(403);
    expect((await draw([{ kind: "circle", at: { x: 4, y: 4 } }])).data.error).toMatch(/width and height/);
    expect((await draw([{ kind: "point", at: { x: 5000, y: 4 } }])).data.error).toMatch(/off the screen/);
  });

  it("an agent draws through its tool, from its last screenshot, and hears what's wrong", async () => {
    const [a, b] = InMemoryTransport.createLinkedPair();
    const act = vi.spyOn(hub.computers, "act").mockResolvedValue({ image: "aGk=", mime: "image/jpeg", ...SPACE });
    try {
      await (await createWispMcp(new WispClient({ url: base, token: agentToken }), {})).connect(a);
      const mcp = new Client({ name: "test", version: "0" });
      await mcp.connect(b);
      const show = async (list: unknown[]) => {
        const r: any = await mcp.callTool({ name: "computer_show", arguments: { marks: list } });
        return { bad: !!r.isError, text: r.content[0].text as string };
      };
      expect(await show(marks)).toEqual({ bad: true, text: expect.stringContaining("computer_screenshot first") });
      await mcp.callTool({ name: "computer_screenshot", arguments: {} });
      expect(await show(marks)).toEqual({ bad: true, text: expect.stringContaining("Nobody is watching") });
      watch(ownerId);
      expect(await show([{ kind: "differ", at: { x: 0, y: 0, width: 128, height: 80 }, and: { x: 640, y: 0, width: 128, height: 80 }, label: "Not the same" }])).toEqual({ bad: false, text: "They see it now." });
      expect(hub.computers.marks.on({ computerId: vm.id, screen: null })!.marks[0]).toMatchObject({ kind: "differ", and: { x: 0.5, width: 0.1 } });
      expect(await show([])).toEqual({ bad: false, text: "Cleared." });
      expect(hub.computers.marks.on({ computerId: vm.id, screen: null })).toBeNull();
    } finally {
      act.mockRestore();
    }
  });
});
