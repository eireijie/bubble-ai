/**
 * Teams from the agents' side: what an agent is told about its team and the others, setting a
 * team up with every kind of step, making a new team when a person asks, and making an agent on a
 * stepped team without losing the team.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildHub } from "../src/app.ts";
import type { Hub } from "../src/hub.ts";

let dir: string;
let base: string;
let hub: Hub;
let close: () => Promise<void>;
let owner: string;
let ownerId: string;
const agents: Record<string, any> = {};
const tokens: Record<string, string> = {};

async function api<T = any>(method: string, url: string, body?: unknown, token = owner): Promise<{ status: number; data: T }> {
  const res = await fetch(base + url, {
    method,
    headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, data: (text ? JSON.parse(text) : null) as T };
}

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-team-agents-"));
  const built = await buildHub({ dataDir: dir, setupCode: false });
  hub = built.hub;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  close = () => built.app.close();
  const setup = (await api("POST", "/api/setup", { email: "me@example.com", name: "Alex", password: "password123", features: "everything", workspaceName: "Lab" }, "")).data;
  owner = setup.token;
  ownerId = setup.user.id;
  for (const h of ["atlas", "sol", "forge", "pixel", "quill"]) {
    agents[h] = (await api("POST", "/api/agents", { handle: h, name: h[0].toUpperCase() + h.slice(1), harness: "custom" })).data;
    tokens[h] = (await api("POST", `/api/agents/${agents[h].id}/token`)).data.token;
  }
});

afterAll(async () => {
  await close();
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** The agent is busy with something: for a person (a message they sent), or not (requestedBy null, or a background check). */
function working(handle: string, channelId: string, opts: { for?: string | null; kind?: "background"; threadId?: string | null } = {}) {
  const runId = hub.store.createRun({ agentId: agents[handle].id, channelId, threadId: opts.threadId ?? null, triggerMessageId: opts.threadId ?? "x", hop: 0, requestedBy: opts.for === undefined ? ownerId : opts.for, kind: opts.kind });
  hub.store.setRunStatus(runId, "running");
  return () => hub.store.setRunStatus(runId, "done");
}

/** Atlas plans, Sol checks it, Forge builds: a stepped team named by handles. */
const steppedBody = {
  roles: [{ name: "Lead", description: "Plans the work.", agent: "atlas" }],
  steps: [
    { role: "Lead", action: "Plan it" },
    { agent: "sol", kind: "review", action: "Check the plan", send_back_to: 1 },
    { agent: "forge", action: "Build it" },
  ],
};

describe("what an agent is told about its team", () => {
  it("lists everyone on a stepped team with what they do, agents in the chat with no step, and the other teams", async () => {
    const other = (await api("POST", "/api/channels", { name: "design", topic: "Logos and layouts", settings: { team: { nodes: [{ agentId: agents.pixel.id, lead: true, x: 0, y: 0 }, { agentId: agents.quill.id, lead: false, x: 0, y: 0 }], edges: [{ from: agents.pixel.id, to: agents.quill.id }] } } })).data;
    expect(other.id).toBeTruthy();
    const ch = (await api("POST", "/api/channels", { name: "builders", settings: { team: { nodes: [{ agentId: agents.atlas.id, lead: true, x: 0, y: 0 }, { agentId: agents.sol.id, lead: false, x: 0, y: 0 }], edges: [{ from: agents.atlas.id, to: agents.sol.id }] } } })).data;
    const set = await api("PUT", `/api/channels/${ch.id}/team-steps`, steppedBody);
    expect(set.status).toBe(200);
    await api("PUT", `/api/channels/${ch.id}/members/agent/${agents.quill.id}`);
    const team = hub.store.channel(ch.id)!;

    const lead = hub.teamSection(team, agents.atlas.id);
    expect(lead).toMatch(/You are the Lead/);
    expect(lead).toMatch(/- Sol: @sol, Check the plan/);
    expect(lead).toMatch(/- Forge: @forge, Build it/);
    expect(lead).toMatch(/- Quill: @quill, in the chat, not on a step/);
    expect(lead).toMatch(/Other teams you can hand work to with task_delegate \(to: "team:<name>"\):\n- #design: Logos and layouts \(lead @pixel\)/);

    // in the chat but on no step: told so, and who is
    const bystander = hub.teamSection(team, agents.quill.id);
    expect(bystander).toMatch(/You're in #builders but not on its team yet/);
    expect(bystander).toMatch(/@atlas \(Atlas\)/);
    // not in the chat at all: nothing
    expect(hub.teamSection(team, agents.pixel.id)).toBe("");
  });

  it("doesn't list a private team the agent isn't in", async () => {
    await api("POST", "/api/channels", { name: "secret-ops", private: true, settings: { team: { nodes: [{ agentId: agents.pixel.id, lead: true, x: 0, y: 0 }, { agentId: agents.quill.id, lead: false, x: 0, y: 0 }], edges: [{ from: agents.pixel.id, to: agents.quill.id }] } } });
    const team = hub.store.channelByName(agents.atlas.workspaceId, "builders")!;
    expect(hub.teamSection(team, agents.atlas.id)).not.toMatch(/secret-ops/);
    const design = hub.store.channelByName(agents.atlas.workspaceId, "design")!;
    expect(hub.teamSection(design, agents.pixel.id)).toMatch(/#secret-ops/);
  });
});

describe("an agent setting up a team with every kind of step", () => {
  it("takes agents per step, hand-offs to another team, if/else and custom steps", async () => {
    const ch = hub.store.channelByName(agents.atlas.workspaceId, "builders")!;
    const r = await api(
      "PUT",
      `/api/channels/${ch.id}/team-steps`,
      {
        steps: [
          { agent: "atlas", action: "Plan it" },
          { agent: "forge", kind: "custom", action: "Build it", prompt: "Write the code and run the tests." },
          { agent: "sol", kind: "branch", action: "Tests pass?", condition: "every test passed", if_false: 2, max_rounds: 2 },
          { kind: "handoff", action: "Get a logo", team: "#design" },
          { agent: "atlas", action: "Report back" },
        ],
      },
      tokens.atlas,
    );
    expect(r.status).toBe(200);
    const steps = r.data.settings.team.steps;
    expect(steps.map((s: any) => s.kind)).toEqual(["do", "custom", "branch", "handoff", "do"]);
    expect(steps[1].agentId).toBe(agents.forge.id);
    expect(steps[2]).toMatchObject({ condition: "every test passed", ifTrue: "step-4", ifFalse: "step-2", maxRounds: 2 });
    expect(steps[3]).toMatchObject({ handoffTo: hub.store.channelByName(agents.atlas.workspaceId, "design")!.id, waitForReply: true });
    // the step's own agent: no roles needed
    expect(r.data.settings.team.roles).toEqual([]);
  });

  it("says what's wrong in words", async () => {
    const ch = hub.store.channelByName(agents.atlas.workspaceId, "builders")!;
    const put = (steps: unknown[]) => api("PUT", `/api/channels/${ch.id}/team-steps`, { steps }, tokens.atlas);
    expect((await put([{ action: "Plan it" }])).data.error).toMatch(/say who does “Plan it”/);
    expect((await put([{ agent: "atlas", action: "Plan" }, { kind: "handoff", action: "Pass it on", team: "#nowhere" }])).data.error).toMatch(/no team called #nowhere/);
    expect((await put([{ agent: "atlas", action: "Plan" }, { kind: "handoff", action: "Loop", team: "#builders" }])).data.error).toMatch(/can't hand work to itself/);
    expect((await put([{ agent: "atlas", action: "Plan" }, { agent: "sol", kind: "branch", action: "Check", if_false: 1 }])).data.error).toMatch(/Say what “Check” checks for/);
  });
});

describe("an agent making a new team", () => {
  it("only when a person asked it to", async () => {
    const dm = (await api("POST", `/api/dm/${agents.atlas.id}`)).data;
    const body = { name: "Support desk", purpose: "Answers support emails", agents: ["atlas", "sol"] };
    expect((await api("POST", "/api/teams", body, tokens.atlas)).status).toBe(403);
    let done = working("atlas", dm.id, { kind: "background" });
    expect((await api("POST", "/api/teams", body, tokens.atlas)).status).toBe(403);
    done();
    done = working("atlas", dm.id, { for: null });
    expect((await api("POST", "/api/teams", body, tokens.atlas)).data.error).toMatch(/only when a person asks/);
    done();
    // people make teams the usual way
    expect((await api("POST", "/api/teams", body)).status).toBe(403);
  });

  it("makes a plain team led by the first agent, puts the person in it, and says so where they asked", async () => {
    const dm = (await api("POST", `/api/dm/${agents.atlas.id}`)).data;
    const done = working("atlas", dm.id);
    const r = await api("POST", "/api/teams", { name: "Support desk", purpose: "Answers support emails", agents: ["@sol", "forge"], lead: "sol" }, tokens.atlas);
    done();
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ name: "Support desk", topic: "Answers support emails", kind: "channel" });
    const team = r.data.settings.team;
    expect(team.nodes.find((n: any) => n.lead).agentId).toBe(agents.sol.id);
    expect(team.edges).toEqual([{ from: agents.sol.id, to: agents.forge.id }]);
    expect(hub.store.isMember(r.data.id, { kind: "user", id: ownerId })).toBe(true);
    expect(hub.store.isMember(r.data.id, { kind: "agent", id: agents.forge.id })).toBe(true);
    expect(hub.store.messages(dm.id, {}).some((m) => m.parts.some((p) => p.type === "notice" && p.text === "@atlas made a team: #Support desk"))).toBe(true);
    // the same name again is refused, with what to do instead
    const again = working("atlas", dm.id);
    const twice = await api("POST", "/api/teams", { name: "support desk", agents: ["sol", "forge"] }, tokens.atlas);
    again();
    expect(twice.status).toBe(409);
    expect(twice.data.error).toMatch(/team_setup/);
  });

  it("makes a stepped team from steps, and needs two agents", async () => {
    const dm = (await api("POST", `/api/dm/${agents.atlas.id}`)).data;
    const done = working("atlas", dm.id);
    const one = await api("POST", "/api/teams", { name: "Solo", agents: ["atlas"] }, tokens.atlas);
    expect(one.status).toBe(400);
    expect(one.data.error).toMatch(/at least 2 agents/);
    const r = await api("POST", "/api/teams", { name: "Release crew", ...steppedBody, agents: ["pixel"], schedules: [{ cron: "0 9 * * 1", ask: "Ship this week's changes" }] }, tokens.atlas);
    done();
    expect(r.status).toBe(200);
    const team = r.data.settings.team;
    expect(team.steps.filter((s: any) => s.kind !== "schedule").map((s: any) => s.action)).toEqual(["Plan it", "Check the plan", "Build it"]);
    expect(team.steps.find((s: any) => s.kind === "schedule")).toMatchObject({ schedule: "0 9 * * 1", scheduledBy: null });
    expect(team.nodes.find((n: any) => n.lead).agentId).toBe(agents.atlas.id);
    // listed but on no step: in the chat all the same
    expect(hub.store.isMember(r.data.id, { kind: "agent", id: agents.pixel.id })).toBe(true);
  });
});

describe("an agent making an agent on a stepped team", () => {
  it("keeps the team's roles, steps and memory folder", async () => {
    expect((await api("PUT", "/api/settings/agents", { leadsCreateAgents: true })).status).toBe(200);
    const ch = (await api("POST", "/api/channels", { name: "kept", settings: { team: { nodes: [{ agentId: agents.atlas.id, lead: true, x: 0, y: 0 }, { agentId: agents.sol.id, lead: false, x: 0, y: 0 }], edges: [{ from: agents.atlas.id, to: agents.sol.id }], folder: "teams/kept" } } })).data;
    expect((await api("PUT", `/api/channels/${ch.id}/team-steps`, steppedBody)).status).toBe(200);
    const before = hub.store.channel(ch.id)!.settings.team!;
    const done = working("atlas", ch.id);
    const made = await api("POST", "/api/agents/spawn", { name: "Scout", role: "Researcher" }, tokens.atlas);
    done();
    expect(made.status).toBe(200);
    const after = hub.store.channel(ch.id)!.settings.team!;
    expect(after.steps).toEqual(before.steps);
    expect(after.roles).toEqual(before.roles);
    expect(after.folder).toBe("teams/kept");
    // it's in the chat, waiting for a step
    expect(hub.store.isMember(ch.id, { kind: "agent", id: made.data.id })).toBe(true);
    expect(hub.teamSection(hub.store.channel(ch.id)!, made.data.id)).toMatch(/not on its team yet/);
  });
});
