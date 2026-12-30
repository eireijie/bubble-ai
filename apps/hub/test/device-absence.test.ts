/** A device that goes away for real: what it was working on stays its own, is never done twice and can be stopped, and its owner hears once. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { DEVICE_QUIT } from "@bubble-ai/core";
import { buildHub } from "../src/app.ts";
import { sha } from "../src/auth.ts";
import type { Hub } from "../src/hub.ts";
import { startOwnWork } from "../src/own-work.ts";
import { runClockFrom } from "./clock.ts";

let dir: string;
let built: Awaited<ReturnType<typeof buildHub>>;
let hub: Hub;
let base: string;
let owner = "";
let nodeId = "";
let token = "";
let agentId = "";
let dm = "";
let ownerId = "";
/** every notification that went to a person's phone or browser */
let alerts: { to: string; title: string; body: string }[] = [];
const open: Device[] = [];

/** what counts as away, and as back, in these tests */
const AWAY = 500;
const BACK = 250;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async <T>(fn: () => T | undefined | false | null, ms = 8000): Promise<T> => {
  for (const end = Date.now() + ms; Date.now() < end; await wait(10)) {
    const v = fn();
    if (v) return v;
  }
  throw new Error("timed out");
};
const call = (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) =>
  built.app.inject({ method: method as never, url, headers: { ...(owner ? { authorization: `Bearer ${owner}` } : {}), ...headers }, ...(body === undefined ? {} : { payload: body as never }) });
const api = async (method: string, url: string, body?: unknown) => {
  const r = await call(method, url, body);
  expect(r.statusCode, r.body).toBeLessThan(300);
  return r.json() as any;
};

interface Device {
  ws: WebSocket;
  got: any[];
  say: (m: unknown) => void;
  runs: () => string[];
  cancelled: () => string[];
}
const caps = (more: object = {}) => ({ type: "capabilities", capabilities: { platform: "darwin", arch: "arm64", memoryGb: 8, screen: { ok: false, detail: "" }, vm: { ok: false, detail: "" }, files: true, ...more } });

/** The device calls in, saying which runs it still has (undefined: one from before it said). */
async function device(runs?: string[], o: { cut?: string[]; as?: string; more?: object } = {}): Promise<Device> {
  const ws = new WebSocket(`${base.replace("http", "ws")}/ws/node`, { headers: { authorization: `Bearer ${o.as ?? token}` } });
  const d: Device = { ws, got: [], say: (m) => ws.send(JSON.stringify(m)), runs: () => d.got.filter((m) => m.type === "run").map((m) => m.run.runId), cancelled: () => d.got.filter((m) => m.type === "cancel").map((m) => m.runId) };
  open.push(d);
  ws.on("message", (raw) => d.got.push(JSON.parse(raw.toString())));
  await until(() => d.got.some((m) => m.type === "welcome"));
  d.say({ type: "hello", nodeName: "laptop", agents: [], ...(runs ? { runs } : {}), ...(o.cut ? { cut: o.cut } : {}) });
  d.say(caps(o.more));
  // the hub has read both once it answers this
  await new Promise<void>((r) => (ws.once("pong", () => r()), ws.ping()));
  return d;
}
/** The connection breaks, as when a laptop goes to sleep. */
const gone = async (d: Device) => {
  d.ws.terminate();
  await until(() => !hub.isNodeOnline(nodeId));
};
const ask = async (body = "Tidy the notes") => (await api("POST", `/api/channels/${dm}/messages`, { body })).id as string;
const given = (d: Device) => until(() => d.runs()[0]);
const run = (id: string) => hub.store.run(id)!;
const said = (body: string) => hub.store.messages(dm, { limit: 50 }).filter((m) => m.body === body);
const failures = () => hub.store.messages(dm, { limit: 50 }).flatMap((m) => m.parts).filter((p) => p.type === "run_failed") as { runId: string; retry?: boolean; why?: string }[];

async function start() {
  built = await buildHub({ dataDir: dir, setupCode: false });
  hub = built.hub;
  Object.assign(hub.absences, { awayMs: AWAY, backMs: BACK });
  hub.apns.sendTo = async (_ws, to, p) => (alerts.push({ to, ...p.aps.alert }), { sent: 1, failed: [] });
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(built.app.server.address() as AddressInfo).port}`;
}

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-absence-"));
  await start();
  const made = await api("POST", "/api/setup", { email: "o@example.test", name: "Olive", password: "Synthetic-1234!", features: "everything" });
  owner = made.token;
  ownerId = hub.store.firstWorkspace()!.id && hub.store.members(hub.store.firstWorkspace()!.id)[0].id;
}, 60_000);
beforeEach(async () => {
  alerts = [];
  const made = await api("POST", "/api/nodes", { name: "laptop" });
  nodeId = made.node.id;
  token = made.token;
  agentId = (await api("POST", "/api/agents", { name: "Ada", handle: `ada${Date.now()}`, harness: "custom", nodeId, greet: "later" })).id;
  dm = (await api("POST", `/api/dm/${agentId}`)).id;
});
afterEach(async () => {
  for (const d of open.splice(0)) d.ws.terminate();
  if (hub.store.node(nodeId)) await api("DELETE", `/api/nodes/${nodeId}`);
});
afterAll(async () => {
  await built.app.close();
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe("work on a device that went away", () => {
  /** Away for longer than counts. */
  const away = async (d: Device) => {
    await gone(d);
    await wait(AWAY * 1.5);
  };

  it.each([["says what it has", true], ["is from before devices said what they have", false]])("stays its own however long that is, and is answered once by a device that %s", async (_, says) => {
    const d = await device(says ? [] : undefined);
    await ask();
    const id = await given(d);
    await away(d);
    expect(run(id).status).toBe("running");
    expect(failures()).toEqual([]);
    await ask("And the calendar?");
    const back = await device(says ? [id] : undefined);
    for (let i = 0; i < 2; i++) back.say({ type: "run_done", runId: id, finalText: "Tidied at last." });
    await until(() => run(id).status === "done");
    // what was asked meanwhile goes out, and the first isn't given to it again
    await until(() => back.runs().length);
    await wait(100);
    expect(back.runs()).toHaveLength(1);
    expect(back.runs()).not.toContain(id);
    expect(said("Tidied at last.")).toHaveLength(1);
    expect(failures()).toEqual([]);
  });

  it("can't be asked for again while it may still be going there, also when it was several messages answered at once", async () => {
    const d = await device([]);
    await ask("Hello");
    const first = await given(d);
    await ask("Email the invoice to Bob");
    await ask("And to Carol");
    d.say({ type: "run_done", runId: first, finalText: "Hi." });
    const id = await until(() => d.runs()[1]);
    expect(run(id).extra.folded).toHaveLength(1);
    await away(d);
    expect((await call("POST", `/api/runs/${id}/retry`)).statusCode).toBe(409);
    const back = await device([id]);
    back.say({ type: "run_done", runId: id, finalText: "Emailed both." });
    await until(() => run(id).status === "done");
    await wait(100);
    expect(back.runs()).toEqual([]);
    expect(said("Emailed both.")).toHaveLength(1);
  });

  it("ends with the reason once the device is back without it, and can be asked for again then", async () => {
    const d = await device([]);
    await ask();
    const id = await given(d);
    d.say({ type: "run_event", runId: id, event: { type: "tool_call", name: "notes_read", input: {} } });
    await until(() => hub.store.runningRunsForNode(nodeId).some((r) => r.begun));
    await away(d);
    const back = await device([]);
    await until(() => run(id).status === "failed");
    expect(failures()).toEqual([expect.objectContaining({ runId: id, retry: true, why: "laptop stopped or restarted while Ada was working on this." })]);
    await wait(100);
    expect(back.runs()).toEqual([]);
    await api("POST", `/api/runs/${id}/retry`);
    await until(() => back.runs().length === 1);
  });

  it("goes on after the hub itself restarts", async () => {
    const d = await device([]);
    await ask();
    const id = await given(d);
    await gone(d);
    await built.app.close();
    await start();
    (hub as unknown as { stopExpecting(): void }).stopExpecting();
    await wait(AWAY * 1.5);
    expect(run(id).status).toBe("running");
    const back = await device([id]);
    back.say({ type: "run_done", runId: id, finalText: "Restarted, tidied." });
    await until(() => run(id).status === "done");
    expect(said("Restarted, tidied.")).toHaveLength(1);
    expect(failures()).toEqual([]);
  }, 60_000);

  it("ends when a person removes the device", async () => {
    const d = await device([]);
    await ask();
    const id = await given(d);
    await gone(d);
    await api("DELETE", `/api/nodes/${nodeId}`);
    expect(failures()).toMatchObject([{ why: "laptop was removed while Ada was working on this." }]);
    await wait(AWAY * 1.5);
    expect(failures()).toHaveLength(1);
    expect(run(id).status).toBe("failed");
    expect(alerts).toEqual([]);
  });

  /** Every way a person says stop. */
  const stops: [string, () => Promise<unknown>][] = [
    ["stop, written", () => ask("stop")],
    ["/stop", async () => {
      await ask("/stop");
      expect(said("").flatMap((m) => m.parts).map((p) => (p as { text?: string }).text)).toContainEqual(expect.stringMatching(/^Stopped @ada/));
    }],
    ["Stop everything", async () => expect(await api("POST", "/api/sessions/stop-all", { confirm: true })).toMatchObject({ stopped: 1, offline: ["laptop"], message: expect.stringContaining("Stopped here. laptop is offline") })],
    ["Stop on its session", async () => expect(await api("POST", `/api/sessions/${(await api("GET", `/api/sessions?agent=${agentId}`)).sessions[0].id}/stop`)).toMatchObject({ stopped: 1 })],
    ["Stop on a call", async () => expect(await api("POST", "/api/voice/stop", { agentId, channelId: dm })).toMatchObject({ stopped: 1 })],
    ["Pause", async () => expect(await api("POST", `/api/sessions/${(await api("GET", `/api/sessions?agent=${agentId}`)).sessions[0].id}/pause`)).toMatchObject({ offline: ["laptop"] })],
  ];
  it.each(stops.flatMap(([name, stop]) => [[name, "says what it has", stop], [name, "is from before devices said so", stop]] as const))("is stopped there by %s, on a device that %s", async (_, says, stop) => {
    const old = says !== "says what it has";
    const d = await device(old ? undefined : []);
    await ask("Delete the old photos");
    const id = await given(d);
    await away(d);
    await stop();
    expect(run(id).status).toBe("cancelled");
    const back = await device(old ? undefined : [id]);
    await until(() => back.cancelled().includes(id));
    back.say({ type: "run_done", runId: id, finalText: "Deleted them all." });
    await wait(150);
    expect(said("Deleted them all.")).toEqual([]);
    expect(run(id).status).toBe("cancelled");
  });

  it("is stopped there too when its chat was archived, or its task cancelled", async () => {
    let d = await device([]);
    const bea = await api("POST", "/api/agents", { name: "Bea", handle: `bea${Date.now()}`, harness: "custom", nodeId, greet: "later" });
    const team = await api("POST", "/api/channels", { name: `crew${Date.now()}`, settings: { team: { nodes: [{ agentId, lead: true, x: 0, y: 0 }, { agentId: bea.id, lead: false, x: 240, y: 0 }], edges: [{ from: agentId, to: bea.id }] } } });
    await api("POST", `/api/channels/${team.id}/messages`, { body: `@${hub.store.agent(agentId)!.handle} count the chairs` });
    const inTeam = await given(d);
    const task = await api("POST", "/api/tasks", { to: hub.store.agent(agentId)!.handle, title: "Paint the fence", brief: "Green" });
    const forTask = await until(() => d.runs()[1]);
    await away(d);
    await api("POST", `/api/channels/${team.id}/archive`, { archived: true });
    expect(await api("POST", `/api/tasks/${task.id}/cancel`)).toMatchObject({ status: "failed", result: "Cancelled by Olive." });
    d = await device([inTeam, forTask]);
    await until(() => [inTeam, forTask].every((id) => d.cancelled().includes(id)));
  });
});

/** Work that the hub or an agent would start again by itself, if it were said to have failed. */
describe("work nobody asked for in a chat, on a device that went away", () => {
  let other: { node: { id: string }; token: string };
  let lead: { id: string };
  let server: Device;
  let leadToken = "";
  beforeEach(async () => {
    other = await api("POST", "/api/nodes", { name: "server" });
    lead = await api("POST", "/api/agents", { name: "Lead", handle: `lead${Date.now()}`, harness: "custom", nodeId: other.node.id, greet: "later" });
    server = await device([], { as: other.token });
    leadToken = (await built.app.inject({ method: "POST", url: `/api/node/agents/${lead.id}/token`, headers: { authorization: `Bearer ${other.token}` } })).json().token;
  });
  afterEach(async () => void (await api("DELETE", `/api/nodes/${other.node.id}`)));
  const asLead = async (method: string, url: string, body: unknown, runId?: string) => {
    const r = await call(method, url, body, { authorization: `Bearer ${leadToken}`, ...(runId ? { "x-wisp-run": runId } : {}) });
    expect(r.statusCode, r.body).toBeLessThan(300);
    return r.json() as any;
  };

  it("a task an agent handed out goes on, and that agent isn't woken to hand it out again", async () => {
    const d = await device([]);
    const chat = (await api("POST", `/api/dm/${lead.id}`)).id;
    await api("POST", `/api/channels/${chat}/messages`, { body: "Have Ada send the invoice to Sam" });
    const asked = await given(server);
    const task = await asLead("POST", "/api/tasks", { to: hub.store.agent(agentId)!.handle, title: "Send the invoice to Sam", brief: "By email", fileIds: [] }, asked);
    server.say({ type: "run_done", runId: asked, finalText: "Ada is on it." });
    const id = await given(d);
    await gone(d);
    // its owner still hears that the computer is away
    await until(() => alerts.some((a) => a.title === "laptop is offline"));
    expect(alerts.find((a) => a.title === "laptop is offline")!.body).toContain("Ada was working there.");
    await wait(AWAY);
    expect(run(id).status).toBe("running");
    expect(hub.store.task(task.id)!.status).not.toBe("failed");
    expect(server.runs()).toEqual([asked]);
    const back = await device([id]);
    back.say({ type: "run_done", runId: id, finalText: "Sent to Sam." });
    await until(() => hub.store.task(task.id)!.status === "done");
    expect(back.runs()).toEqual([]);
    expect(back.cancelled()).toEqual([]);
  });

  it("a team's step goes on, and the team's Stop reaches it", async () => {
    const team = async () => {
      const crew = await api("POST", "/api/channels", { name: `crew${Date.now()}`, settings: { team: { nodes: [{ agentId: lead.id, lead: true, x: 0, y: 0 }, { agentId, lead: false, x: 240, y: 0 }], edges: [{ from: lead.id, to: agentId }] } } });
      await asLead("PUT", `/api/channels/${crew.id}/team-steps`, { roles: [], steps: [{ agent: hub.store.agent(lead.id)!.handle, action: "Write the newsletter" }, { agent: hub.store.agent(agentId)!.handle, action: "Send the newsletter" }] });
      return crew.id as string;
    };
    const flowIn = (channelId: string) => (hub.flows as unknown as { active(ws: string): { id: string; channelId: string; status: string }[] }).active(hub.store.firstWorkspace()!.id).find((f) => f.channelId === channelId);
    for (const stop of [false, true]) {
      const d = await device([]);
      const crew = await team();
      const before = server.runs().length;
      await api("POST", `/api/channels/${crew}/messages`, { body: "The December newsletter please" });
      const wrote = await until(() => server.runs()[before]);
      server.say({ type: "run_done", runId: wrote, finalText: "Written." });
      const id = await given(d);
      await gone(d);
      await wait(AWAY * 1.5);
      expect(run(id).status).toBe("running");
      const flow = flowIn(crew)!;
      expect(flow.status).toBe("running");
      if (stop) await api("POST", `/api/flows/${flow.id}/decide`, { action: "stop" });
      const back = await device([id]);
      if (stop) await until(() => back.cancelled().includes(id));
      back.say({ type: "run_done", runId: id, finalText: "Sent." });
      if (!stop) await until(() => run(id).status === "done");
      await until(() => !flowIn(crew));
      expect(back.runs()).toEqual([]);
      if (stop) expect(run(id).status).toBe("cancelled");
      await gone(back);
    }
  }, 30_000);

  it("what an agent does by itself goes on, and isn't due again meanwhile", async () => {
    const d = await device([]);
    const due = hub.store.createFollowup({ agentId, userId: ownerId, dueAt: new Date(Date.now() - 1000).toISOString(), note: "Email Bob the invoice" } as never);
    hub.background.tick(new Date());
    const id = await given(d);
    expect(run(id).kind).toBe("background");
    d.say({ type: "run_event", runId: id, event: { type: "tool_call", name: "gmail_send", input: {} } });
    await gone(d);
    await wait(AWAY * 1.5);
    expect(run(id).status).toBe("running");
    const back = await device([id]);
    back.say({ type: "run_done", runId: id, finalText: "Emailed Bob." });
    await until(() => run(id).status === "done");
    expect(hub.store.followup(due.id)!.status).toBe("done");
    hub.background.tick(new Date(Date.now() + 16 * 60_000));
    await wait(200);
    expect(back.runs()).toEqual([]);
  });
});

/** Its device ends a run whose AI app got stuck (silence.ts). It had time to do all of it. */
describe("work an agent did by itself, whose AI app got stuck", () => {
  const stuck = "Ada stopped responding, so this was ended. It may have done part of it already.";
  const status = () => hub.store.messages(dm, { limit: 50 }).flatMap((m) => m.parts).flatMap((p) => (p.type === "status" ? [p.text] : []));
  it.each([["isn't done again once it had begun, and the person hears", true], ["is tried again when nothing had happened yet", false]])("%s", async (_, begun) => {
    const d = await device([]);
    const due = hub.store.createFollowup({ agentId, userId: ownerId, dueAt: new Date(Date.now() - 1000).toISOString(), note: "Email Bob the invoice" } as never);
    hub.store.createFollowup({ agentId, userId: ownerId, dueAt: new Date(Date.now() - 1000).toISOString(), note: "See if Sam wrote back", kind: "checkback" } as never);
    hub.background.tick(new Date());
    const id = await given(d);
    if (begun) {
      d.say({ type: "run_event", runId: id, event: { type: "tool_call", name: "gmail_send", input: {} } });
      d.say({ type: "run_event", runId: id, event: { type: "tool_result", name: "gmail_send", output: "sent" } });
    }
    d.say({ type: "run_failed", runId: id, error: stuck, reason: "error" });
    await until(() => run(id).status === "failed");
    expect(hub.store.followup(due.id)!.status).toBe(begun ? "done" : "pending");
    hub.background.tick(new Date(Date.now() + 60 * 60_000));
    await wait(200);
    expect(d.runs()).toHaveLength(begun ? 1 : 2);
    if (begun) expect(status()).toContainEqual(`Ada's AI app got stuck during a background check, so the check was ended. This may be done already, so Ada won't do it again by itself: "Email Bob the invoice", "See if Sam wrote back". Ask Ada to look if you're not sure.`);
  });
});

describe("telling its owner", () => {
  /** an agent tries to read a file on it, for something Olive asked */
  const reach = async () => {
    const mine = hub.currentRun;
    hub.currentRun = (() => ({ requestedBy: ownerId, kind: null })) as never;
    try {
      const { action, ...rest } = { action: "fs_read", path: "notes/a.txt" };
      const screen = hub.deviceUse.use(hub.store.agent(agentId)!, "laptop", ownerId, "To read it.", { action, ...rest } as never);
      return screen.id;
    } catch (e) {
      return (e as Error).message;
    } finally {
      hub.currentRun = mine;
    }
  };
  beforeEach(async () => {
    await api("PATCH", `/api/agents/${agentId}`, { settings: { useDevices: { [nodeId]: "tell" } } });
  });

  it("happens once per absence, when an agent needed it, and once more when it's back to stay", async () => {
    let d = await device([]);
    await gone(d);
    // the agent hears at once which computer and since when; nobody is woken for what may be a moment
    expect(await reach()).toBe("laptop is asleep or offline (last seen just now). Try again later, or use another device (devices_list).");
    expect(alerts).toEqual([]);
    await until(() => alerts.length);
    expect(alerts).toEqual([{ to: ownerId, title: "laptop is offline", body: "Ada needs it. It went offline just now." }]);
    expect(await reach()).toBe("laptop is asleep or offline (last seen just now). Olive has been told. Try again later, or use another device (devices_list).");
    await wait(AWAY * 1.5);
    expect(alerts).toHaveLength(1);
    // a sleeping Mac wakes for a moment, twice: still the same absence
    for (let i = 0; i < 2; i++) {
      d = await device([]);
      await gone(d);
      await wait(AWAY * 1.2);
    }
    expect(alerts).toHaveLength(1);
    d = await device([]);
    await until(() => alerts.length === 2);
    expect(alerts[1]).toEqual({ to: ownerId, title: "laptop is back online", body: "It's connected again." });
    // and the next absence is a new one
    await gone(d);
    await reach();
    await until(() => alerts.length === 3);
    expect(alerts[2].title).toBe("laptop is offline");
  }, 30_000);

  it("doesn't happen for a dropout, nor when nobody needed it", async () => {
    let d = await device([]);
    for (let i = 0; i < 3; i++) {
      await gone(d);
      await reach();
      await wait(AWAY / 2);
      d = await device([]);
    }
    await wait(AWAY * 1.5);
    await gone(d);
    await wait(AWAY * 1.5);
    expect(alerts).toEqual([]);
    // an agent that needs it later says so then
    await reach();
    expect(alerts).toHaveLength(1);
  });

  it("is one message when it was also working on something", async () => {
    const d = await device([]);
    await ask();
    const id = await given(d);
    await gone(d);
    await reach();
    await until(() => alerts.length);
    await wait(AWAY);
    await reach();
    expect(alerts).toEqual([{ to: ownerId, title: "laptop is offline", body: "Ada was working there. It went offline just now." }]);
    // it comes back with the answer: that, and that it's back
    const back = await device([id]);
    back.say({ type: "run_done", runId: id, finalText: "Here it is." });
    await until(() => alerts.some((a) => a.title === "laptop is back online"));
    expect(alerts.filter((a) => a.title.startsWith("laptop"))).toHaveLength(2);
    expect(said("Here it is.")).toHaveLength(1);
  });

  it("is about what an agent had taken on by itself too, which goes on once it's back", async () => {
    // a phone that hears about messages too
    hub.apns.register(sha(owner), ownerId, hub.store.firstWorkspace()!.id, { token: "ab".repeat(32) });
    const d = await device([]);
    await ask("Make a poster");
    const first = await given(d);
    startOwnWork(hub, { workspaceId: hub.store.firstWorkspace()!.id, agentId, runId: first, task: "Make the poster for Saturday" });
    const id = await until(() => d.runs()[1]);
    d.say({ type: "run_done", runId: first, finalText: "On it." });
    await until(() => run(first).status === "done");
    await wait(50);
    alerts = [];
    await gone(d);
    await until(() => alerts.length);
    await wait(100);
    expect(alerts).toEqual([{ to: ownerId, title: "laptop is offline", body: "Ada was working there. It went offline just now." }]);
    const back = await device([id]);
    back.say({ type: "run_done", runId: id, finalText: "The poster is ready." });
    await until(() => alerts.length === 3);
    expect(alerts.slice(1).map((a) => a.title).sort()).toEqual(["Ada", "laptop is back online"]);
    expect(alerts.slice(1).some((a) => a.body.includes("The poster is ready."))).toBe(true);
    hub.apns.unregister(sha(owner));
  });

  it("doesn't happen for a computer that was quit, paused or removed", async () => {
    // quit: it says goodbye, as this version does, or closes without a word on why, as those before it
    for (const quit of [(d: Device) => d.ws.close(1000, DEVICE_QUIT), (d: Device) => d.ws.close()]) {
      quit(await device([]));
      await until(() => !hub.isNodeOnline(nodeId));
      expect(await reach()).toMatch(/^laptop is asleep or offline \(last seen just now\)\. Try again later/);
      await wait(AWAY * 1.5);
      expect(alerts).toEqual([]);
    }
    const paused = await device([], { more: { paused: true } });
    await until(() => hub.isNodePaused(nodeId));
    await gone(paused);
    await reach();
    await wait(AWAY * 1.5);
    expect(alerts).toEqual([]);
    await gone(await device([]));
    await reach();
    await api("DELETE", `/api/nodes/${nodeId}`);
    await wait(AWAY * 1.5);
    expect(alerts).toEqual([]);
  });

  it("isn't done over when the hub restarts, and it still says when it's back", async () => {
    await gone(await device([]));
    await reach();
    await until(() => alerts.length);
    await built.app.close();
    await start();
    (hub as unknown as { stopExpecting(): void }).stopExpecting();
    await reach();
    await wait(AWAY * 1.5);
    await reach();
    expect(alerts).toHaveLength(1);
    await device([]);
    await until(() => alerts.length === 2);
    expect(alerts[1].title).toBe("laptop is back online");
  }, 60_000);

  it("isn't for what an agent only looked at by itself", async () => {
    await gone(await device([]));
    const mine = hub.currentRun;
    hub.currentRun = (() => ({ requestedBy: ownerId, kind: "background" })) as never;
    expect(() => hub.deviceUse.use(hub.store.agent(agentId)!, "laptop", ownerId, "", { action: "fs_read", path: "a" } as never)).toThrow(/offline/);
    hub.currentRun = mine;
    await wait(AWAY * 1.5);
    expect(alerts).toEqual([]);
  });
});
