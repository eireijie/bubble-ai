import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { HarnessAdapter, RunInput } from "@bubble-ai/adapters";
import type { AgentEvent } from "@bubble-ai/core";
import { WispClient } from "@bubble-ai/sdk";
import { NodeDaemon } from "../../node/src/daemon.ts";
import { buildHub } from "../src/app.ts";
import { makeRoomFor } from "./room.ts";
import { afterQuietHours, BACKOFF_CEILING_MINUTES, inQuietHours, NOTHING_TO_WATCH, parseWhen, QUIET_LATELY, startOfDay } from "../src/background.ts";
import type { Hub } from "../src/hub.ts";
import { openDb } from "../src/db.ts";
import { Store } from "../src/store.ts";

let dir: string;
let close: () => Promise<void>;
let daemon: NodeDaemon;
let owner: WispClient;
let hub: Hub;
let agentId: string;
let me: string;
const calls: RunInput[] = [];
const pushed: { endpoint: string; payload: any }[] = [];
/** what the fake harness does on a background check */
let reportUsage: Extract<AgentEvent, { type: "usage" }> | null = null;
let onCheck: (agent: WispClient, input: RunInput) => Promise<string> = async () => "nothing new";

const fake: HarnessAdapter = {
  id: "custom",
  label: "Fake",
  binary: "true",
  async run(input, onEvent) {
    calls.push(input);
    onEvent({ type: "session", id: `sess-${calls.length}` });
    const agent = new WispClient({ url: input.mcp!.env.BUBBLE_URL, token: input.mcp!.env.BUBBLE_TOKEN });
    const finalText = input.prompt.includes("## Working in the background") ? await onCheck(agent, input) : "hi";
    if (reportUsage && input.prompt.includes("## Working in the background")) onEvent(reportUsage);
    return { finalText, sessionId: `sess-${calls.length}` };
  },
};

const waitFor = async <T>(fn: () => Promise<T | undefined> | T | undefined, ms = 4000): Promise<T> => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("timed out");
};

const idle = () => waitFor(() => !hub.store.db.prepare("SELECT 1 FROM runs WHERE status IN ('queued','running')").get() || undefined);
const dm = () => hub.store.dmChannel(hub.store.agent(agentId)!.workspaceId, me, agentId);

/** A plain chat room: the API only makes teams of two or more agents. */
const room = async (body: Parameters<typeof makeRoomFor>[2]) => (await makeRoomFor(hub, owner, body)).data;

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "wisp-background-"));
  const built = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
  hub = built.hub;
  hub.push.send = async (sub, payload) => void pushed.push({ endpoint: sub.endpoint, payload: JSON.parse(payload as string) });
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  const url = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  close = () => built.app.close();
  const setup = await (await fetch(url + "/api/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "me@example.com", name: "Me", password: "password123", features: "everything" }) })).json();
  owner = new WispClient({ url, token: setup.token });
  await room({ name: "general" });
  const { node, token } = await owner.request("POST", "/api/nodes", { name: "box" });
  me = (hub.store.db.prepare("SELECT id FROM users").get() as { id: string }).id;
  agentId = (await owner.request("POST", "/api/agents", { handle: "dot", name: "Dot", harness: "custom", nodeId: node.id })).id;
  daemon = new NodeDaemon({ hub: url, token, name: "box", dir: path.join(dir, "node") }, () => {}, { custom: fake });
  daemon.start();
  await waitFor(async () => (await owner.agents()).find((a) => a.status === "online"));
});

afterAll(async () => {
  daemon?.stop();
  await close();
  await fs.rm(dir, { recursive: true, force: true });
});

describe("background work", () => {
  it("checks right away when turned on, quietly, in its own session, and keeps its note", async () => {
    await owner.send(dm().id, "hello");
    await waitFor(() => hub.store.messages(dm().id).find((m) => m.body === "hi"));
    await idle();
    const before = hub.store.messages(dm().id).length;
    onCheck = async (agent) => {
      await agent.nextCheck(45, "waiting on Sam");
      return "Inbox quiet; essay due Friday.";
    };
    await owner.request("PUT", `/api/agents/${agentId}/background`, { enabled: true });
    const b = await waitFor(() => {
      const x = hub.store.background(agentId, me);
      return x?.lastNote ? x : undefined;
    });
    const check = calls.at(-1)!;
    expect(check.prompt).toContain("## Working in the background");
    expect(check.prompt).not.toContain("New message from");
    // a fresh session, not the DM's
    expect(check.sessionId).toBeNull();
    expect(b.lastNote).toBe("Inbox quiet; essay due Friday.");
    expect(b.nextReason).toBe("waiting on Sam");
    const inMinutes = (new Date(b.nextAt!).getTime() - Date.now()) / 60_000;
    expect(inMinutes).toBeGreaterThan(43);
    expect(inMinutes).toBeLessThan(46);
    // nothing was posted
    expect(hub.store.messages(dm().id).length).toBe(before);
    await idle();
  });

  it("names everything it can look at, what the person cares about, and its watch notes", async () => {
    const ws = hub.store.agent(agentId)!.workspaceId;
    const notion = hub.connectors.create(ws, me, { kind: "mcp-http", name: "Notion", catalogId: "notion", url: "https://mcp.notion.com/mcp", headers: {}, env: {} });
    hub.connectors.attach(notion.id, agentId, true);
    await hub.vaults.primary.write("Projects/launch.md", "# Launch", { name: "t", email: "t@example.com" }, "add");
    await hub.vaults.primary.write(`agents/${agentId}/background/${me}.md`, "Notion: last saw page 'Q4 plan' edited 9am", { name: "t", email: "t@example.com" }, "add");
    await owner.request("PUT", `/api/agents/${agentId}/background`, { focus: "the launch project and anything from my landlord" });
    const sources = (await owner.request("GET", `/api/agents/${agentId}/background`)).sources;
    expect(sources.map((x: { kind: string; name: string }) => `${x.kind}:${x.name}`)).toEqual(expect.arrayContaining(["app:Notion", "memory:shared/"]));
    let prompt = "";
    onCheck = async (_agent, input) => {
      prompt = input.prompt;
      return "checked Notion";
    };
    await owner.request("POST", `/api/agents/${agentId}/background/check`);
    await waitFor(() => prompt || undefined);
    expect(prompt).toContain("- Notion (connected app:");
    expect(prompt).toContain("asked you to keep an eye on: the launch project and anything from my landlord");
    expect(prompt).toContain(`me/background/${me}.md`);
    expect(prompt).toContain("Notion: last saw page 'Q4 plan' edited 9am");
    expect(prompt).not.toContain("You aren't connected to any apps yet");
    await idle();
  });

  it("writes first with message_person, and that reaches the person's devices by push", async () => {
    await owner.request("POST", "/api/push/subscribe", { endpoint: "https://push.example.com/abc", keys: { p256dh: "BNcR", auth: "tBHI" } });
    onCheck = async (agent, input) => {
      expect(input.prompt).toContain("Your note to yourself from last time: checked Notion");
      // on its own, it says what it's about, so it's raised once
      await expect(agent.messagePerson("Your essay is due tomorrow at noon.")).rejects.toThrow(/Say what this is about/);
      await agent.messagePerson("Your essay is due tomorrow at noon.", [], [], "essay-due");
      return "told them about the essay";
    };
    await owner.request("POST", `/api/agents/${agentId}/background/check`);
    const msg = await waitFor(() => hub.store.messages(dm().id).find((m) => m.body === "Your essay is due tomorrow at noon."));
    expect(msg.author).toEqual({ kind: "agent", id: agentId });
    await waitFor(() => pushed.length || undefined);
    expect(pushed[0].endpoint).toBe("https://push.example.com/abc");
    expect(pushed[0].payload).toMatchObject({ title: "Dot", body: "Your essay is due tomorrow at noon.", url: `/#/c/${dm().id}` });
    await idle();
  });

  it("wakes for a follow-up the agent set, with its note, once", async () => {
    onCheck = async () => "ok";
    const agent = new WispClient({ url: calls[0].mcp!.env.BUBBLE_URL, token: calls[0].mcp!.env.BUBBLE_TOKEN });
    const f = await agent.setFollowup({ inMinutes: 90, note: "remind them about the essay" });
    expect(hub.store.pendingFollowups(agentId).map((x) => x.id)).toContain(f.id);
    const n = calls.length;
    hub.background.tick(new Date(Date.now() + 91 * 60_000));
    await waitFor(() => calls.length > n || undefined);
    expect(calls.at(-1)!.prompt).toContain("remind them about the essay");
    expect(hub.store.followup(f.id)!.status).toBe("done");
    await idle();
  });

  it("doesn't post into a team or chat it isn't in during a check", async () => {
    const other = await room({ name: "someone-elses-team" });
    let refused = "";
    onCheck = async (agent) => {
      await agent.send(other.id, "here's your haiku").catch((e: Error) => (refused = e.message));
      return "looked around";
    };
    await owner.request("POST", `/api/agents/${agentId}/background/check`);
    await waitFor(() => refused || undefined);
    expect(refused).toMatch(/message_person/);
    expect(hub.store.messages(other.id).some((m) => m.author.kind === "agent")).toBe(false);
    expect(hub.store.isMember(other.id, { kind: "agent", id: agentId })).toBe(false);
    expect(calls.at(-1)!.prompt).toContain("Requests in teams and chats are for the agents in them");
    await idle();
  });

  it("doesn't count, list or date a check until its device starts it, and drops one that's turned off while waiting", async () => {
    // a started check shows in Runs under a readable name
    const runs = await owner.request("GET", `/api/agents/${agentId}/runs?limit=50`);
    expect(runs.some((r: { trigger: string | null; status: string }) => r.trigger === "Background check · Dot" && r.status === "done")).toBe(true);
    expect(runs.some((r: { trigger: string | null }) => r.trigger === null)).toBe(false);

    // an agent whose device isn't connected
    const { node } = await owner.request("POST", "/api/nodes", { name: "laptop" });
    const sleepyId = (await owner.request("POST", "/api/agents", { handle: "ivy", name: "Ivy", harness: "custom", nodeId: node.id })).id;
    await owner.request("PUT", `/api/agents/${sleepyId}/background`, { enabled: true });
    const state = await owner.request("GET", `/api/agents/${sleepyId}/background`);
    // the check is waiting, but it hasn't happened yet
    expect(state.background.checking).toBe(true);
    expect(state.background.lastAt).toBeNull();
    expect(state.usage.checksToday).toBe(0);
    expect(await owner.request("GET", `/api/agents/${sleepyId}/runs`)).toEqual([]);
    expect(hub.store.db.prepare("SELECT COUNT(*) AS n FROM runs WHERE agent_id = ? AND status = 'queued'").get(sleepyId)).toEqual({ n: 1 });

    // turned off before the device ever took it: as if it never was
    await owner.request("PUT", `/api/agents/${sleepyId}/background`, { enabled: false });
    const off = await owner.request("GET", `/api/agents/${sleepyId}/background`);
    expect(off.background.checking).toBe(false);
    expect(off.background.lastAt).toBeNull();
    expect(off.usage.checksToday).toBe(0);
    expect(hub.store.db.prepare("SELECT COUNT(*) AS n FROM runs WHERE agent_id = ?").get(sleepyId)).toEqual({ n: 0 });
  });

  it("waits out quiet hours instead of checking", () => {
    const b = hub.store.setBackground(agentId, me, { quietStart: "00:00", quietEnd: "23:59", nextAt: null });
    const n = calls.length;
    hub.background.tick(new Date("2026-10-14T12:00:00Z"));
    expect(calls.length).toBe(n);
    expect(hub.store.background(agentId, me)!.nextReason).toBe("after quiet hours");
    expect(b.quietStart).toBe("00:00");
    hub.store.setBackground(agentId, me, { enabled: false, quietStart: "22:00", quietEnd: "07:00" });
  });

  it("doesn't wake an agent with nothing to watch, and does once it has something", async () => {
    const node = hub.store.agent(agentId)!.nodeId;
    const idleId = (await owner.request("POST", "/api/agents", { handle: "idle", name: "Idle", harness: "custom", nodeId: node })).id;
    hub.store.setBackground(idleId, me, { enabled: true, quietStart: "00:00", quietEnd: "00:00", nextAt: null });
    const n = calls.length;
    hub.background.tick();
    expect(calls.length).toBe(n);
    const b = hub.store.background(idleId, me)!;
    expect(b.nextReason).toBe(NOTHING_TO_WATCH);
    expect((new Date(b.nextAt!).getTime() - Date.now()) / 60_000).toBeGreaterThan(55);
    // a note someone changed since its last check is, and so is a task waiting on it
    const since = new Date().toISOString();
    await new Promise((r) => setTimeout(r, 20));
    expect(hub.background.hasSomethingToWatch(idleId, since)).toBe(false);
    await owner.request("PUT", "/api/vault/note", { path: "shared/plans.md", content: "# Plans\n\nMove on Friday." });
    expect(hub.background.hasSomethingToWatch(idleId, since)).toBe(true);
    hub.store.db.prepare("INSERT INTO tasks (id, workspace_id, from_kind, from_id, to_agent_id, title, brief, status, created_at, updated_at) VALUES ('t_idle', ?, 'user', ?, ?, 'Look into it', '', 'open', ?, ?)").run(hub.store.agent(idleId)!.workspaceId, me, idleId, new Date().toISOString(), new Date().toISOString());
    expect(hub.background.hasSomethingToWatch(idleId)).toBe(true);
    hub.store.setBackground(idleId, me, { enabled: false });
  });

  it("waits longer after quiet checks in a row, and goes back to the usual pace when the person writes", async () => {
    await idle();
    onCheck = async () => "nothing new";
    hub.store.setBackground(agentId, me, { enabled: true, everyMinutes: 60, quietStreak: 0, quietStart: "00:00", quietEnd: "00:00" });
    const check = async () => {
      expect(hub.background.wake(agentId, me)).toBeTruthy();
      await idle();
      return hub.store.background(agentId, me)!;
    };
    const hours = (b: { nextAt: string | null; lastAt: string | null }) => Math.round((new Date(b.nextAt!).getTime() - new Date(b.lastAt!).getTime()) / 3_600_000);
    let b = await check();
    b = await check();
    expect(b.quietStreak).toBeGreaterThanOrEqual(1);
    const streak = b.quietStreak;
    b = await check();
    expect(b.quietStreak).toBe(streak + 1);
    expect(b.nextReason).toBe(QUIET_LATELY);
    expect(hours(b)).toBe(Math.min(12, 2 ** (b.quietStreak - 1)));
    // the person writes: back to every hour
    await owner.send(dm().id, "any news?");
    await waitFor(() => hub.store.background(agentId, me)!.quietStreak === 0 || undefined);
    await idle();
    b = hub.store.background(agentId, me)!;
    expect((new Date(b.nextAt!).getTime() - Date.now()) / 60_000).toBeLessThanOrEqual(61);
    // and a check that writes to someone isn't quiet
    onCheck = async (agent) => {
      await agent.messagePerson("Your package shipped.", [], [], "package-shipped");
      return "told them";
    };
    hub.store.setBackground(agentId, me, { quietStreak: 3 });
    const spoke = await check();
    onCheck = async () => "nothing new";
    expect(hub.store.messages(dm().id).some((m) => m.body === "Your package shipped.")).toBe(true);
    expect(spoke.quietStreak).toBe(0);
    hub.store.setBackground(agentId, me, { enabled: false, quietStreak: 0, quietStart: "22:00", quietEnd: "07:00" });
  });

  describe("backing off never delays what can't wait", () => {
    const mins = (b: { nextAt: string | null; lastAt: string | null }) => Math.round((new Date(b.nextAt!).getTime() - new Date(b.lastAt!).getTime()) / 60_000);
    const off = () => hub.store.setBackground(agentId, me, { enabled: false, everyMinutes: 60, quietStreak: 0, quietStart: "22:00", quietEnd: "07:00", dailyCap: 24 });
    const quietFor = (streak: number) => hub.store.setBackground(agentId, me, { enabled: true, everyMinutes: 60, quietStreak: streak, quietStart: "00:00", quietEnd: "00:00", dailyCap: null });
    const check = async () => {
      expect(hub.background.wake(agentId, me)).toBeTruthy();
      await idle();
      return hub.store.background(agentId, me)!;
    };
    /** waiting out a stretched wait of four hours, as if the checks before found nothing */
    const backedOff = () => hub.store.setBackground(agentId, me, { enabled: true, everyMinutes: 60, quietStreak: 4, quietStart: "00:00", quietEnd: "00:00", dailyCap: null, lastAt: new Date().toISOString(), nextAt: new Date(Date.now() + 4 * 3_600_000).toISOString(), nextReason: QUIET_LATELY });

    it("keeps the time the agent asked for, soon or late, however quiet it's been", async () => {
      await idle();
      quietFor(5);
      onCheck = async (agent) => {
        await agent.nextCheck(30, "waiting on Sam's reply");
        return "nothing yet";
      };
      let b = await check();
      expect(b.quietStreak).toBe(6);
      expect(b.nextReason).toBe("waiting on Sam's reply");
      expect(mins(b)).toBeLessThanOrEqual(31);
      // with no reason given it's still the agent's own
      onCheck = async (agent) => {
        await agent.nextCheck(45);
        return "nothing yet";
      };
      b = await check();
      expect(b.nextReason).toBe("");
      expect(mins(b)).toBeLessThanOrEqual(46);
      onCheck = async () => "nothing new";
      off();
    });

    it("doesn't let the person writing undo the time the agent asked for", async () => {
      await idle();
      quietFor(2);
      onCheck = async (agent) => {
        await agent.nextCheck(12 * 60, "report lands tonight");
        return "calm";
      };
      const before = await check();
      onCheck = async () => "ok";
      hub.background.heardFrom(agentId, me);
      const after = hub.store.background(agentId, me)!;
      expect(after.nextAt).toBe(before.nextAt);
      expect(after.nextReason).toBe("report lands tonight");
      expect(after.quietStreak).toBe(0);
      onCheck = async () => "nothing new";
      off();
    });

    it("stretches the usual wait to twelve hours at most, not a day", async () => {
      await idle();
      quietFor(5);
      onCheck = async () => "nothing new";
      const b = await check();
      expect(b.nextReason).toBe(QUIET_LATELY);
      expect(mins(b)).toBe(BACKOFF_CEILING_MINUTES);
      // a usual wait longer than that is left as it is
      hub.store.setBackground(agentId, me, { everyMinutes: 18 * 60, quietStreak: 5 });
      expect(mins(await check())).toBe(18 * 60);
      off();
    });

    it("doesn't back off while a task is waiting on the agent, and a new task ends a stretched wait", async () => {
      await idle();
      onCheck = async () => "nothing new";
      const ws = hub.store.agent(agentId)!.workspaceId;
      const task = hub.store.createTask({ workspaceId: ws, from: { kind: "user", id: me }, toAgentId: agentId, title: "Book the venue", brief: "", channelId: null, threadId: null });
      quietFor(5);
      const b = await check();
      expect(b.quietStreak).toBe(0);
      expect(mins(b)).toBe(60);
      hub.store.updateTask(task.id, "done");

      backedOff();
      hub.background.tick();
      expect(hub.store.background(agentId, me)!.nextReason).toBe(QUIET_LATELY);
      const next = hub.store.createTask({ workspaceId: ws, from: { kind: "user", id: me }, toAgentId: agentId, title: "Call the client", brief: "", channelId: null, threadId: null });
      hub.background.tick();
      const pulled = hub.store.background(agentId, me)!;
      expect(pulled.quietStreak).toBe(0);
      expect(pulled.nextReason).toBe("");
      expect(mins(pulled)).toBe(60);
      hub.store.updateTask(next.id, "done");
      off();
    });

    it("ends a stretched wait when the person answers its approval", async () => {
      await idle();
      const ws = hub.store.agent(agentId)!.workspaceId;
      const a = hub.store.createApproval({ workspaceId: ws, agentId, channelId: dm().id, threadId: null, summary: "Send it?", details: "" });
      backedOff();
      await new Promise((r) => setTimeout(r, 5));
      hub.background.tick();
      expect(hub.store.background(agentId, me)!.nextReason).toBe(QUIET_LATELY);
      hub.store.decideApproval(a.id, "approved", me, "");
      hub.background.tick();
      expect(mins(hub.store.background(agentId, me)!)).toBe(60);
      off();
    });

    it("leaves a stretched wait alone when nothing's come up, and never holds up a follow-up", async () => {
      await idle();
      onCheck = async () => "ok";
      const b = backedOff();
      const n = calls.length;
      hub.background.tick();
      expect(calls.length).toBe(n);
      expect(hub.store.background(agentId, me)!.nextAt).toBe(b.nextAt);
      const f = hub.store.createFollowup({ agentId, userId: me, dueAt: new Date(Date.now() + 60_000).toISOString(), note: "the deadline's in an hour" });
      hub.background.tick(new Date(Date.now() + 2 * 60_000));
      await waitFor(() => calls.length > n || undefined);
      expect(calls.at(-1)!.prompt).toContain("the deadline's in an hour");
      expect(hub.store.followup(f.id)!.status).toBe("done");
      await idle();
      onCheck = async () => "nothing new";
      off();
    });

    it("looks at an agent with nothing to watch at its usual pace when that's under an hour, and stops skipping it once it has a task", async () => {
      const node = hub.store.agent(agentId)!.nodeId;
      const quietId = (await owner.request("POST", "/api/agents", { handle: "stillone", name: "Still", harness: "custom", nodeId: node })).id;
      hub.store.setBackground(quietId, me, { enabled: true, everyMinutes: 15, quietStart: "00:00", quietEnd: "00:00", nextAt: null, lastAt: new Date().toISOString() });
      hub.background.tick();
      const b = hub.store.background(quietId, me)!;
      expect(b.nextReason).toBe(NOTHING_TO_WATCH);
      expect((new Date(b.nextAt!).getTime() - Date.now()) / 60_000).toBeLessThanOrEqual(15);
      const ws = hub.store.agent(quietId)!.workspaceId;
      hub.store.createTask({ workspaceId: ws, from: { kind: "user", id: me }, toAgentId: quietId, title: "Look at this", brief: "", channelId: null, threadId: null });
      hub.background.tick();
      expect(hub.store.background(quietId, me)!.nextReason).not.toBe(NOTHING_TO_WATCH);
      hub.store.setBackground(quietId, me, { enabled: false });
    });

    it("tells agents to ask for a time only when they need one, so a calm agent's checks can slow down", async () => {
      await idle();
      onCheck = async () => "ok";
      quietFor(0);
      await check();
      expect(calls.at(-1)!.prompt).toContain("If it's calm, don't call it");
      expect(calls.at(-1)!.prompt).not.toContain("Before you finish, call next_check");
      onCheck = async () => "nothing new";
      off();
    });
  });

  it("shows agents the draft behind an approval card, and the answer", async () => {
    const approval = hub.store.createApproval({ workspaceId: hub.store.agent(agentId)!.workspaceId, agentId, channelId: dm().id, threadId: null, summary: "Reply to Sam", details: "Hi Sam, Friday works." });
    const m = hub.postMessage({ channelId: dm().id, author: { kind: "agent", id: agentId }, body: "Can I go ahead? Reply to Sam", parts: [{ type: "approval", approvalId: approval.id }], route: false });
    expect(hub.historyLine(m, hub.store.agent(agentId)!, {})).toBe("Can I go ahead? Reply to Sam\nHi Sam, Friday works.\n(not answered yet)");
  });
});

describe("web push preferences", () => {
  it("stores optional boolean preferences and filters each subscription by the message category", async () => {
    const workspaceId = hub.store.agent(agentId)!.workspaceId;
    const endpoint = "https://push.example.com/quiet";
    const keys = { p256dh: "BNcR", auth: "tBHI" };
    const prefs = { dms: false, replies: false, approvals: false, help: false, tasks: false };
    expect(hub.store.pushSubscriptions(me)[0].prefs).toEqual({});
    await expect(owner.request("POST", "/api/push/subscribe", { endpoint, keys, prefs: { dms: "no" } })).rejects.toThrow();
    await owner.request("POST", "/api/push/subscribe", { endpoint, keys, prefs });
    expect(hub.store.pushSubscriptions(me).find((s) => s.endpoint === endpoint)?.prefs).toEqual(prefs);
    const note = { title: "Bubble AI", body: "Hello" };
    const sentTo = () => pushed.splice(0).map((p) => p.endpoint).sort();
    pushed.length = 0;
    try {
      for (const category of ["dm", "reply", "approval"] as const) {
        expect(await hub.push.notify(workspaceId, [me], note, category)).toBe(1);
        expect(sentTo()).toEqual(["https://push.example.com/abc"]);
      }
      expect(await hub.push.notify(workspaceId, [me], note, "channel")).toBe(2);
      expect(sentTo()).toEqual(["https://push.example.com/abc", endpoint].sort());
      expect(await owner.request("POST", "/api/push/test")).toEqual({ sent: 2 });
      expect(sentTo()).toEqual(["https://push.example.com/abc", endpoint].sort());

      // Re-subscribing updates this device's preferences, including partial and omitted prefs.
      await owner.request("POST", "/api/push/subscribe", { endpoint, keys, prefs: { dms: true } });
      expect(await hub.push.notify(workspaceId, [me], note, "reply")).toBe(2);
      sentTo();
      await owner.request("POST", "/api/push/subscribe", { endpoint, keys });
      expect(hub.store.pushSubscriptions(me).find((s) => s.endpoint === endpoint)?.prefs).toEqual({});
    } finally {
      hub.store.deletePushSubscription(endpoint);
    }
  });

  it("classifies approvals before DMs and replies, and notify-all recipients as channel messages", () => {
    const workspaceId = hub.store.agent(agentId)!.workspaceId;
    const general = hub.store.channelByName(workspaceId, "general")!;
    const watcher = hub.store.createUser("watcher@example.com", "Watcher", "");
    hub.store.addMember(workspaceId, watcher.id, "member");
    hub.store.addChannelMember(general.id, { kind: "user", id: watcher.id });
    hub.store.setChannelPrefs(watcher.id, general.id, { notify: "all" });
    const keys = { p256dh: "BNcR", auth: "tBHI" };
    const quiet = "https://push.example.com/quiet";
    const watching = "https://push.example.com/watching";
    hub.store.savePushSubscription(me, quiet, keys, { dms: false, replies: false, approvals: true });
    hub.store.savePushSubscription(watcher.id, watching, keys, { replies: false, approvals: false });
    const send = (channel: ReturnType<typeof dm>, approval = false) => {
      const msg = hub.store.insertMessage({ channelId: channel.id, author: { kind: "agent", id: agentId }, body: "An update", parts: approval ? [{ type: "approval", approvalId: "apv_test" }] : [] });
      pushed.length = 0;
      hub.push.onMessage(msg, channel, me);
      return pushed.map((p) => p.endpoint).sort();
    };
    try {
      expect(send(dm())).toEqual(["https://push.example.com/abc"]);
      expect(send(dm(), true)).toEqual(["https://push.example.com/abc", quiet].sort());
      expect(send(general)).toEqual(["https://push.example.com/abc", watching].sort());
      expect(send(general, true)).toEqual(["https://push.example.com/abc", quiet].sort());
    } finally {
      hub.store.deletePushSubscription(quiet);
      hub.store.deletePushSubscription(watching);
      hub.store.setChannelPrefs(watcher.id, general.id, { notify: "default" });
    }
  });

  it("migrates existing subscriptions with allowed preferences by default", () => {
    const file = path.join(dir, "old-push.sqlite");
    let db = openDb(file);
    try {
      const store = new Store(db);
      const user = store.createUser("old@example.com", "Old", "");
      store.savePushSubscription(user.id, "https://push.example.com/old", { p256dh: "key", auth: "auth" });
      db.exec("ALTER TABLE push_subscriptions DROP COLUMN prefs_json");
      db.close();
      db = openDb(file);
      expect(new Store(db).pushSubscriptions(user.id)).toEqual([{ endpoint: "https://push.example.com/old", keys: { p256dh: "key", auth: "auth" }, prefs: {} }]);
      db.close();
      db = openDb(file);
      expect(new Store(db).pushSubscriptions(user.id)[0].prefs).toEqual({});
    } finally {
      db.close();
    }
  });
});

describe("what a check costs", () => {
  const settle = async (run: () => string | null) => {
    const n = calls.length;
    expect(run()).toBeTruthy();
    await waitFor(() => calls.length > n || undefined);
    await idle();
    return calls.at(-1)!;
  };
  const wake = () => hub.background.wake(agentId, me);

  it("starts every check in a new session and leaves the conversation's alone", async () => {
    onCheck = async () => "ok";
    await owner.send(dm().id, "what's up?");
    await waitFor(() => calls.filter((c) => !c.prompt.includes("## Working in the background")).length > 1 || undefined);
    await idle();
    const dmRun = [...calls].reverse().find((c) => !c.prompt.includes("## Working in the background"))!;
    const dmSession = `sess-${calls.indexOf(dmRun) + 1}`;
    const first = await settle(wake);
    const second = await settle(wake);
    expect(first.sessionId).toBeNull();
    expect(second.sessionId).toBeNull();
    // the next message in the DM carries on from where the DM was, not from a check
    await owner.send(dm().id, "thanks");
    const n = calls.length;
    await waitFor(() => calls.length > n || undefined);
    expect(calls.at(-1)!.prompt).not.toContain("## Working in the background");
    expect(calls.at(-1)!.sessionId).toBe(dmSession);
    await idle();
  });

  it("runs checks on the model picked for them, and everything else on the agent's own", async () => {
    onCheck = async () => "ok";
    await owner.request("PUT", `/api/agents/${agentId}/background`, { model: "haiku", effort: "low" });
    expect((await owner.request("GET", `/api/agents/${agentId}/background`)).background).toMatchObject({ model: "haiku", effort: "low" });
    const check = await settle(wake);
    expect(check.model).toBe("haiku");
    expect(check.effort).toBe("low");
    expect(check.fast).toBe(false);
    await owner.send(dm().id, "and now?");
    const n = calls.length;
    await waitFor(() => calls.length > n || undefined);
    expect(calls.at(-1)!.model ?? null).toBeNull();
    await idle();
    // "agent" = the agent's own, on purpose (blank = the harness's cheap model when it has one; this test node offers no catalog, so also the agent's own)
    await owner.request("PUT", `/api/agents/${agentId}/background`, { model: "agent", effort: null });
    expect((await owner.request("GET", `/api/agents/${agentId}/background`)).background).toMatchObject({ model: "agent" });
    expect((await settle(wake)).model ?? null).toBeNull();
  });

  it("records the tokens a check used and totals them for the day and week", async () => {
    onCheck = async () => "ok";
    reportUsage = { type: "usage", model: "haiku", contextUsed: 9000, contextWindow: 200000, inputTokens: 30_000, outputTokens: 8_000, cachedInputTokens: 25_000 };
    await settle(wake);
    const { usage } = await owner.request("GET", `/api/agents/${agentId}/background`);
    // 5,000 fresh + a tenth of the 25,000 read from the cache + 8,000 out
    expect(usage.lastTokens).toBe(15_500);
    expect(usage.todayTokens).toBeGreaterThanOrEqual(15_500);
    expect(usage.weekTokens).toBeGreaterThanOrEqual(usage.todayTokens);
    // the context-window numbers still land beside the token counts
    const run = hub.store.db.prepare("SELECT usage_json FROM runs WHERE kind = 'background' ORDER BY created_at DESC LIMIT 1").get() as { usage_json: string };
    expect(JSON.parse(run.usage_json)).toMatchObject({ contextUsed: 9000, contextWindow: 200000, inputTokens: 30_000 });
    // a harness that reports no tokens leaves the last check unknown, not zero
    reportUsage = { type: "usage", model: "haiku", contextUsed: 500 };
    await settle(wake);
    expect((await owner.request("GET", `/api/agents/${agentId}/background`)).usage.lastTokens).toBeNull();
    reportUsage = null;
  });

  it("holds regular checks once the day's are used up, but still does follow-ups", async () => {
    onCheck = async () => "ok";
    const today = hub.store.backgroundRuns(agentId, me, startOfDay(new Date(), "UTC").toISOString()).length;
    // this is about the number of checks: its tokens for the day (guessed at 25k a check in this suite) are out of the way
    hub.store.setBackground(agentId, me, { enabled: true, quietStart: "00:00", quietEnd: "00:00", nextAt: null, nextReason: "", dailyCap: today, dailyTokens: 1_000_000_000 });
    const n = calls.length;
    hub.background.tick(new Date());
    expect(calls.length).toBe(n);
    const held = hub.store.background(agentId, me)!;
    expect(held.nextReason).toBe("daily limit reached");
    expect(held.nextAt).toBe(startOfDay(new Date(), "UTC", 1).toISOString());
    expect((await owner.request("GET", `/api/agents/${agentId}/background`)).usage).toMatchObject({ capReached: true, checksToday: today });

    // raising the limit lets the waiting check go
    await owner.request("PUT", `/api/agents/${agentId}/background`, { dailyCap: today + 10 });
    expect(hub.store.background(agentId, me)!.nextAt).toBeNull();
    hub.background.tick(new Date());
    await waitFor(() => calls.length > n || undefined);
    await idle();

    // a follow-up the agent set is not a regular check, so it runs with the limit reached
    hub.store.setBackground(agentId, me, { dailyCap: hub.store.backgroundRuns(agentId, me, startOfDay(new Date(), "UTC").toISOString()).length });
    const agent = new WispClient({ url: calls[0].mcp!.env.BUBBLE_URL, token: calls[0].mcp!.env.BUBBLE_TOKEN });
    await agent.setFollowup({ inMinutes: 20, note: "tell Sam the essay is due" });
    const m = calls.length;
    hub.background.tick(new Date(Date.now() + 21 * 60_000));
    await waitFor(() => calls.length > m || undefined);
    expect(calls.at(-1)!.prompt).toContain("tell Sam the essay is due");
    await idle();

    // no limit at all
    await owner.request("PUT", `/api/agents/${agentId}/background`, { dailyCap: null });
    expect(hub.store.background(agentId, me)!.dailyCap).toBeNull();
    expect((await owner.request("GET", `/api/agents/${agentId}/background`)).usage.capReached).toBe(false);
    hub.store.setBackground(agentId, me, { enabled: false, quietStart: "22:00", quietEnd: "07:00" });
  });
});

describe("one allowance for all background work", () => {
  it("adds up every agent's checks today, guessing for ones that didn't report", async () => {
    const ws = hub.store.agent(agentId)!.workspaceId;
    const a = await owner.request("GET", "/api/background/allowance");
    expect(a.dailyTokens).toBe(1_000_000);
    expect(a.todayTokens).toBeGreaterThan(0);
    expect(a.estimated).toBe(true);
    expect(a.agents[0]).toMatchObject({ agentId });
    expect(a.todayTokens).toBe(hub.background.allowance(ws, me).todayTokens);
  });

  it("holds regular checks once it's used up, and lets them go when it's raised", async () => {
    onCheck = async () => "ok";
    const used = (await owner.request("GET", "/api/background/allowance")).todayTokens;
    await owner.request("PUT", "/api/background/allowance", { dailyTokens: Math.max(10_000, used) });
    hub.store.setBackground(agentId, me, { enabled: true, quietStart: "00:00", quietEnd: "00:00", nextAt: null, nextReason: "", dailyCap: null });
    const n = calls.length;
    hub.background.tick(new Date());
    expect(calls.length).toBe(n);
    expect(hub.store.background(agentId, me)!.nextReason).toBe("allowance used up");

    await owner.request("PUT", "/api/background/allowance", { dailyTokens: null });
    expect((await owner.request("GET", "/api/background/allowance")).dailyTokens).toBeNull();
    expect(hub.store.background(agentId, me)!.nextAt).toBeNull();
    hub.store.setBackground(agentId, me, { enabled: false, quietStart: "22:00", quietEnd: "07:00" });
  });

  it("checks half as often once most of it is used", async () => {
    const used = (await owner.request("GET", "/api/background/allowance")).todayTokens;
    // used is 90% of this amount
    await owner.request("PUT", "/api/background/allowance", { dailyTokens: Math.max(10_000, Math.round(used / 0.9)) });
    const agent = new WispClient({ url: calls[0].mcp!.env.BUBBLE_URL, token: calls[0].mcp!.env.BUBBLE_TOKEN });
    hub.store.setBackground(agentId, me, { enabled: true });
    const r = await agent.nextCheck(30, "calm");
    expect(r.minutes).toBe(60);
    await owner.request("PUT", "/api/background/allowance", { dailyTokens: null });
    hub.store.setBackground(agentId, me, { enabled: false });
  });
});

describe("agents changing Bubble AI for their person", () => {
  it("changes its own background work, shows what changed in the DM, and the person can undo it", async () => {
    hub.store.setBackground(agentId, me, { enabled: false, everyMinutes: 30, quietStart: "23:00", quietEnd: "07:00" });
    const agent = new WispClient({ url: calls[0].mcp!.env.BUBBLE_URL, token: calls[0].mcp!.env.BUBBLE_TOKEN });
    expect((await agent.mySettings()).background).toMatchObject({ enabled: false, everyMinutes: 30 });
    const r = await agent.changeSettings({ background: { everyMinutes: 120, quietStart: "22:00" } });
    expect(r.changed).toEqual(["Checks: every 30 min → every 2 hours", "Quiet hours: 10pm – 7am"]);
    expect(hub.store.background(agentId, me)).toMatchObject({ everyMinutes: 120, quietStart: "22:00" });
    const card = hub.store.messages(dm().id).find((m) => m.parts.some((p) => p.type === "change" && p.changeId === r.changeId));
    expect(card?.body).toBe("Checks: every 30 min → every 2 hours\nQuiet hours: 10pm – 7am");

    const list = await owner.request("GET", "/api/changes");
    expect(list[0]).toMatchObject({ id: r.changeId, agentId, lines: r.changed, undoneAt: null });
    expect(list[0].undo).toBeUndefined();
    await owner.request("POST", `/api/changes/${r.changeId}/undo`);
    expect(hub.store.background(agentId, me)).toMatchObject({ everyMinutes: 30, quietStart: "23:00" });
    expect((await owner.request("GET", "/api/changes"))[0].undoneAt).not.toBeNull();
    await expect(owner.request("POST", `/api/changes/${r.changeId}/undo`)).rejects.toThrow();
    // undo leaves alone what was changed again since
    const again = await agent.changeSettings({ background: { everyMinutes: 240 } });
    hub.store.setBackground(agentId, me, { everyMinutes: 60 });
    await owner.request("POST", `/api/changes/${again.changeId}/undo`);
    expect(hub.store.background(agentId, me)!.everyMinutes).toBe(60);
    hub.store.setBackground(agentId, me, { everyMinutes: 30 });
    // asking for what's already set changes nothing
    expect((await agent.changeSettings({ background: { everyMinutes: 30 } })).changed).toEqual([]);
  });

  it("keeps background work off when changing it for someone who never turned it on", async () => {
    const saved = hub.store.background(agentId, me)!;
    hub.store.db.prepare("DELETE FROM background WHERE agent_id = ? AND user_id = ?").run(agentId, me);
    const agent = new WispClient({ url: calls[0].mcp!.env.BUBBLE_URL, token: calls[0].mcp!.env.BUBBLE_TOKEN });
    const r = await agent.changeSettings({ background: { everyMinutes: 120 } });
    expect(hub.store.background(agentId, me)).toMatchObject({ enabled: false, everyMinutes: 120 });
    expect(r.changed).toEqual(["Checks: every 2 hours"]);
    hub.store.setBackground(agentId, me, { enabled: saved.enabled, everyMinutes: saved.everyMinutes });
  });

  it("adds and removes Marketplace items for an owner, and back", async () => {
    const agent = new WispClient({ url: calls[0].mcp!.env.BUBBLE_URL, token: calls[0].mcp!.env.BUBBLE_TOKEN });
    const s = await agent.mySettings();
    expect(s.canChangeMods).toBe(true);
    expect(s.mods.find((m) => m.key === "tasks")?.on).toBe(true);
    expect(s.mods.find((m) => m.key === "voice")).toBeUndefined();
    const r = await agent.changeSettings({ mods: { tasks: false } });
    expect(r.changed).toEqual(["Tasks board: removed"]);
    expect((await owner.request("GET", "/api/features")).features.tasks).toBe(false);
    await owner.request("POST", `/api/changes/${r.changeId}/undo`);
    expect((await owner.request("GET", "/api/features")).features.tasks).toBe(true);
  });

  it("asks before adding an item that widens its reach, and only a yes adds it", async () => {
    const agent = new WispClient({ url: calls[0].mcp!.env.BUBBLE_URL, token: calls[0].mcp!.env.BUBBLE_TOKEN });
    expect((await owner.request("GET", "/api/features")).features.apple).toBe(false);
    const r = await agent.changeSettings({ mods: { apple: true } });
    expect(r.changed).toEqual([]);
    expect(r.asked).toMatch(/Asked to add Apple/);
    expect((await owner.request("GET", "/api/features")).features.apple).toBe(false);
    const pending = (await owner.request("GET", "/api/approvals?status=pending")).filter((a: any) => a.mods);
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ agentId, summary: "Add Apple", mods: { mods: { apple: true }, requestedBy: me } });
    expect(hub.store.messages(dm().id).some((m) => m.parts.some((p) => p.type === "approval" && p.approvalId === pending[0].id))).toBe(true);
    // asking again while the card is open doesn't stack cards
    await agent.changeSettings({ mods: { apple: true } });
    expect((await owner.request("GET", "/api/approvals?status=pending")).filter((a: any) => a.mods)).toHaveLength(1);
    // a no leaves it off
    await owner.request("POST", `/api/approvals/${pending[0].id}/decide`, { approve: false });
    expect((await owner.request("GET", "/api/features")).features.apple).toBe(false);
    // a yes turns it on
    await agent.changeSettings({ mods: { apple: true } });
    const card = (await owner.request("GET", "/api/approvals?status=pending")).find((a: any) => a.mods);
    await owner.request("POST", `/api/approvals/${card.id}/decide`, { approve: true });
    expect((await owner.request("GET", "/api/features")).features.apple).toBe(true);
    // turning it off needs no OK
    const off = await agent.changeSettings({ mods: { apple: false } });
    expect(off.changed).toEqual(["Apple: removed"]);
    expect((await owner.request("GET", "/api/features")).features.apple).toBe(false);
  });
});

describe("stopped requests in background checks", () => {
  it.each(["queued", "running"] as const)("does not reconsider a request or task whose %s run was stopped", async (status) => {
    const agent = await owner.request("POST", "/api/agents", { handle: `stopped-${status}`, name: "Stopped", harness: "custom" });
    const channel = hub.store.dmChannel(agent.workspaceId, me, agent.id);
    const message = await owner.send(channel.id, "Write the cancelled announcement");
    const task = await owner.request("POST", "/api/tasks", { to: agent.handle, title: "Cancelled task title", brief: "Cancelled task brief" });
    const runs = hub.store.db.prepare("SELECT id FROM runs WHERE agent_id = ? AND status = 'queued'").all(agent.id) as { id: string }[];
    expect(runs).toHaveLength(2);
    for (const r of runs) {
      if (status === "running") hub.store.setRunStatus(r.id, "running");
      await owner.request("POST", `/api/runs/${r.id}/cancel`);
      expect(hub.store.run(r.id)?.status).toBe("cancelled");
    }
    expect(hub.store.message(message.id)?.body).toBe("Write the cancelled announcement");
    expect(hub.store.task(task.id)?.status).toBe("open");
    const prompt = await hub.background.promptSection({ id: "check", agentId: agent.id, channelId: channel.id, requestedBy: me });
    expect(prompt).not.toContain("Write the cancelled announcement");
    expect(prompt).not.toContain("Cancelled task title");
    expect(prompt).not.toContain("Cancelled task brief");
    expect(prompt).toContain("Don't retry it, hand it to another agent, or do it yourself");
    await owner.send(channel.id, "A new request I still want answered");
    const next = await hub.background.promptSection({ id: "check", agentId: agent.id, channelId: channel.id, requestedBy: me });
    expect(next).toContain("A new request I still want answered");
    expect(next).not.toContain("Write the cancelled announcement");
  });
});

describe("times", () => {
  it("finds the start of the day on the person's clock", () => {
    expect(startOfDay(new Date("2026-10-15T03:00:00Z"), "America/New_York").toISOString()).toBe("2026-10-14T04:00:00.000Z");
    expect(startOfDay(new Date("2026-10-15T03:00:00Z"), "America/New_York", 1).toISOString()).toBe("2026-10-15T04:00:00.000Z");
    expect(startOfDay(new Date("2026-10-15T12:00:00Z"), "UTC", 1).toISOString()).toBe("2026-10-16T00:00:00.000Z");
  });


  it("reads a follow-up time on the person's clock", () => {
    expect(parseWhen("2026-10-15 08:00", "America/New_York")!.toISOString()).toBe("2026-10-15T12:00:00.000Z");
    expect(parseWhen("2026-01-15T08:30", "America/New_York")!.toISOString()).toBe("2026-01-15T13:30:00.000Z");
    expect(parseWhen("2026-10-15T08:00:00-07:00", "America/New_York")!.toISOString()).toBe("2026-10-15T15:00:00.000Z");
    expect(parseWhen("tomorrow", "UTC")).toBeNull();
  });

  it("knows quiet hours that wrap past midnight", () => {
    expect(inQuietHours(new Date("2026-10-15T03:00:00Z"), "UTC", "22:00", "07:00")).toBe(true);
    expect(inQuietHours(new Date("2026-10-15T12:00:00Z"), "UTC", "22:00", "07:00")).toBe(false);
    expect(afterQuietHours(new Date("2026-10-15T03:00:00Z"), "UTC", "22:00", "07:00").toISOString()).toBe("2026-10-15T07:00:00.000Z");
  });
});
