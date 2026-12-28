import { atLeast, filesLevel, type AccessLevel, type Agent, type AgentSettings } from "@bubble-ai/core";
import { settleHarnessChoices } from "./harness-choices.ts";
import type { Hub } from "./hub.ts";
import { workspaceLead } from "./lead.ts";
import { MAX_MADE_DEPTH, agentPolicy } from "./policy.ts";

/**
 * Agents making agents (Settings → Agents; leads on by default, sub-agents off): a lead may create agents when
 * its team needs someone, and an agent a lead made may make sub-agents for pieces of its own work,
 * down to MAX_MADE_DEPTH. Any agent may make one when a person who could make it themselves asks it to. An agent's own `subAgents` setting overrides the workspace's choice for it. The organization caps how many agent-made agents exist at once.
 */

/** Does this agent lead anything: a channel's team, or the organization (the lead an owner picked, else the one Bubble AI treats as lead)? */
export function isLead(hub: Hub, agent: Pick<Agent, "id" | "workspaceId">): boolean {
  const { store } = hub;
  if (store.channels(agent.workspaceId).some((ch) => ch.settings.team?.nodes.some((n) => n.lead && n.agentId === agent.id))) return true;
  return workspaceLead(store, agent.workspaceId)?.id === agent.id;
}

/** How many agents agents have made in the organization so far. */
export function agentMadeCount(hub: Hub, workspaceId: string): number {
  return hub.store.agents(workspaceId).filter((a) => a.settings.parentAgentId).length;
}

/** Is this the work of someone here who may make agents themselves (an owner or a member, never a guest, a background check or another agent on its own)? */
export function askedByMaker(hub: Hub, workspaceId: string, run: { kind?: string | null; requestedBy?: string | null; hop?: number } | null | undefined): boolean {
  const role = run && !run.kind && !run.hop && run.requestedBy ? hub.store.role(workspaceId, run.requestedBy) : null;
  return role === "owner" || role === "member";
}

/** May this agent make an agent right now, and what kind? Or why not, in plain words. `asked`: askedByMaker, for the work it's on. */
export function spawnRight(hub: Hub, agent: Agent, asked = false): { kind: "agent" | "sub-agent"; depth: number } | { why: string } {
  const policy = agentPolicy(hub, agent.workspaceId);
  const depth = agent.settings.madeDepth ?? 0;
  let kind: "agent" | "sub-agent" | null = null;
  if (policy.leadsCreateAgents && ((asked && agent.settings.subAgents !== false) || isLead(hub, agent))) kind = "agent";
  // its own switch (settings.subAgents) beats the workspace's: on lets any agent make them, off never
  else if (agent.settings.subAgents === true || (agent.settings.subAgents !== false && policy.subAgents && agent.settings.parentAgentId)) kind = "sub-agent";
  if (!kind) {
    if (agent.settings.subAgents === false) return { why: "making sub-agents is switched off for you (your own setting)" };
    if (agent.settings.parentAgentId) return { why: "making sub-agents is switched off for this workspace (Settings → Agents)" };
    return { why: policy.leadsCreateAgents ? "only leads can create agents on their own; a person here can ask you to make one" : "agents creating agents is switched off for this workspace (Settings → Agents)" };
  }
  if (depth + 1 > MAX_MADE_DEPTH) return { why: `agents can only be made ${MAX_MADE_DEPTH} levels down, and you're at the bottom` };
  if (agentMadeCount(hub, agent.workspaceId) >= policy.maxAgentMade) return { why: `the workspace already has ${policy.maxAgentMade} agents made by agents, its limit (Settings → Agents)` };
  return { kind, depth: depth + 1 };
}

/** Least to most. */
const ACCESS: AccessLevel[] = ["read-only", "edit", "full"];
const rank = (s: AgentSettings) => ACCESS.indexOf(s.access ?? "edit");
/** What it may do on a device it doesn't run on; -1: can't use it. */
const onDevice = (s: AgentSettings, nodeId: string) => (s.useDevices?.[nodeId] ? ACCESS.indexOf(filesLevel(s, nodeId)) : -1);

export const lowerAccess = (a: AccessLevel, b: AccessLevel): AccessLevel => (ACCESS.indexOf(a) < ACCESS.indexOf(b) ? a : b);

/** Every agent this one made, and the ones those made. */
export function madeBy(hub: Hub, workspaceId: string, agentId: string): string[] {
  return hub.store.agents(workspaceId).filter((a) => a.settings.parentAgentId === agentId).flatMap((a) => [a.id, ...madeBy(hub, workspaceId, a.id)]);
}

/** On a shared computer, or one it would get when a task needs a screen? Every agent may, unless a person picked something else for it. */
function onShared(hub: Hub, a: Agent): boolean {
  if (!a.computerId) return !a.settings.headless && !a.settings.noShared;
  const c = hub.store.computer(a.computerId);
  return c?.kind === "vm" && c.config.shared === true;
}

/** The agents this one made itself. */
const kids = (hub: Hub, agent: Agent) => hub.store.agents(agent.workspaceId).filter((a) => a.settings.parentAgentId === agent.id);

/**
 * A new agent never does more than the one that made it. The store calls this after every change to
 * an agent, with the agent as it was: whatever was lowered is lowered in the agents it made too (and
 * theirs, as each of those is saved), and raising it raises none of them. What a person raised on one
 * of them is their choice and stays. Its app's own settings can't be ranked, so those simply follow for
 * as long as they are what it got from its maker.
 */
export function madeAgentsFollow(hub: Hub, before: Agent) {
  const after = hub.store.agent(before.id);
  if (after) for (const kid of kids(hub, after)) follow(hub, kid, before, after);
}

/** One agent's part of that: its maker went from `before` to `after` (or is another one now). */
function follow(hub: Hub, kid: Agent, before: Agent, after: Agent) {
  const { store } = hub;
  const was = before.settings;
  const now = after.settings;
  const devices = [...new Set([...Object.keys(was.useDevices ?? {}), ...Object.keys(now.useDevices ?? {})])];
  const kept = new Set(kid.settings.raisedByPerson);
  let settings = followApp(hub, kid, before, after, kept);
  let computerId = kid.computerId;
  if (rank(now) < rank(was) && rank(settings) > rank(now) && !kept.has("access")) {
    const access = now.access ?? "edit";
    const settled = settleHarnessChoices(settings, { access }, hub.catalogFor(kid));
    settings = { ...settings, ...("error" in settled ? { mode: null, harnessSettings: null } : settled.settings), access };
  }
  if (now.subAgents === false && was.subAgents !== false && !kept.has("subAgents")) settings = { ...settings, subAgents: false };
  if (now.soulLocked && !was.soulLocked && !kept.has("soulLocked")) settings = { ...settings, soulLocked: true };
  for (const id of devices) {
    const level = onDevice(now, id);
    if (level >= onDevice(was, id) || onDevice(settings, id) <= level || kept.has(id)) continue;
    const { [id]: how, ...others } = settings.useDevices ?? {};
    const { [id]: _was, ...levels } = settings.deviceLevels ?? {};
    settings = { ...settings, useDevices: level < 0 ? others : { ...others, [id]: how }, deviceLevels: level < 0 ? levels : { ...levels, [id]: ACCESS[level] as "read-only" | "edit" } };
    if (level < 0 && computerId && store.computer(computerId)?.kind === "device" && store.computer(computerId)?.nodeId === id) computerId = null;
  }
  const nothing = !!now.headless && !was.headless && !kept.has("shared");
  if (nothing) {
    // one whose AI runs inside the computer stays in it: without it, it would run loose on the device
    if (onShared(hub, kid) && !(kid.settings.runIn === "computer" && kid.computerId)) {
      computerId = null;
      settings = { ...settings, noShared: true, waitsForShared: undefined };
    }
    // a computer of its own stays, and so does one a person picked for it
    if (!computerId && !Object.keys(settings.useDevices ?? {}).length) settings = { ...settings, headless: true };
  }
  if (settings !== kid.settings || computerId !== kid.computerId) hub.fullAccess.settle(kid, store.updateAgent(kid.id, { computerId, settings })!);
  // one that keeps its computer has no such change of its own for the agents it made to follow
  if (nothing && !settings.headless) for (const next of kids(hub, kid)) follow(hub, next, { ...after, settings: { ...now, headless: undefined } }, after);
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** Which app settings aren't the same in these two. */
const differ = (a: Record<string, unknown>, b: Record<string, unknown>) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => !same(a[k], b[k]));

/** Its settings with the changes to its maker's app settings and mode in them, where it still had its maker's. */
function followApp(hub: Hub, kid: Agent, before: Agent, after: Agent, kept: Set<string>): AgentSettings {
  if (kid.harness !== after.harness) return kid.settings;
  let settings = kid.settings;
  const [was, now, its] = [before, after, kid].map((a) => a.settings.harnessSettings ?? {});
  const changed = differ(was, now).filter((k) => same(its[k], was[k]) && !kept.has(`app:${k}`));
  if (changed.length) {
    const next = { ...its };
    for (const k of changed)
      if (k in now) next[k] = now[k];
      else delete next[k];
    settings = { ...settings, harnessSettings: Object.keys(next).length ? next : null };
  }
  const mode = after.settings.mode ?? null;
  if (mode === (before.settings.mode ?? null) || (settings.mode ?? null) !== (before.settings.mode ?? null) || kept.has("access") || kept.has("app:mode")) return settings;
  // a mode sets the access too: one that allows more than it has isn't for it
  const settled = settleHarnessChoices(settings, { mode }, hub.catalogFor(kid));
  if ("error" in settled || ACCESS.indexOf(settled.settings.access ?? "read-only") > rank(settings)) return settings;
  return { ...settings, ...settled.settings };
}

/**
 * Call before an agent is removed. What it made goes on under the one that made it, which may be
 * allowed less, and stays out of the notes a person kept it out of through the one that's going.
 */
export function passOnMade(hub: Hub, agent: Agent) {
  const { store } = hub;
  const ws = agent.workspaceId;
  const maker = agent.settings.parentAgentId ? store.agent(agent.settings.parentAgentId) : undefined;
  const named = store.accessRules(ws).filter((r) => r.subject.kind === "agent" && r.subject.id === agent.id);
  for (const kid of kids(hub, agent)) {
    const viewer = hub.access.agentViewer(kid);
    const until = hub.access.checker(ws, viewer);
    const then = hub.access.checker(ws, { ...viewer, maker: viewer.maker?.maker });
    for (const r of named) {
      const level = until(r.path).level;
      if (!atLeast(level, then(r.path).level)) store.setAccessRule(ws, { path: r.path, subject: { kind: "agent", id: kid.id }, level, createdBy: r.createdBy ?? { kind: "user", id: "system" } });
    }
    if (!maker) continue;
    follow(hub, store.updateAgent(kid.id, { settings: { parentAgentId: maker.id } })!, agent, maker);
    hub.vaultItems.inheritBlocks(ws, maker.id, kid.id);
  }
}

/** Call after a person's change to an agent: what they raised on one an agent made stays when its maker is lowered. */
export function noteRaised(hub: Hub, before: Agent) {
  const after = hub.store.agent(before.id);
  if (!after?.settings.parentAgentId) return;
  const was = before.settings;
  const now = after.settings;
  const raised = new Set(now.raisedByPerson);
  if (rank(now) > rank(was)) raised.add("access");
  if (now.subAgents === true && was.subAgents !== true) raised.add("subAgents");
  if (was.soulLocked && !now.soulLocked) raised.add("soulLocked");
  if (!onShared(hub, before) && onShared(hub, after)) raised.add("shared");
  for (const id of Object.keys(now.useDevices ?? {})) if (onDevice(now, id) > onDevice(was, id)) raised.add(id);
  // which of its app's settings allow more nobody can say, so one chosen for it by hand is its own from then on
  for (const k of differ(was.harnessSettings ?? {}, now.harnessSettings ?? {})) raised.add(`app:${k}`);
  if (!same(was.mode ?? null, now.mode ?? null)) raised.add("app:mode");
  if (raised.size > (now.raisedByPerson?.length ?? 0)) hub.store.updateAgent(after.id, { settings: { raisedByPerson: [...raised] } });
}

/** The line in an agent's prompt about making agents, or "" when it can't. */
export function spawnSection(hub: Hub, agent: Agent, asked = false): string {
  const right = spawnRight(hub, agent);
  if (!("kind" in right)) return asked && "kind" in spawnRight(hub, agent, true) ? "## Making agents\nWhen the person you're working for asks you to make an agent, make it with agent_create (a name, a role and instructions) and say it's ready; they talk to it from their chats. Never make one they didn't ask for." : "";
  return right.kind === "agent"
    ? "## Making agents\nAs a lead you may create an agent with agent_create when the work needs someone nobody on your team covers (give it a name, a role and instructions). It joins your channel's chart under you, so you can hand it work. Prefer the agents you already have; don't create one for a single small task."
    : "## Making sub-agents\nYou may make a sub-agent with agent_create for a piece of your work that's big enough to hand off (give it a name, a role and instructions). It works under you; hand it the piece with task_delegate and check what comes back.";
}
