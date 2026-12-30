import type { Agent, Computer } from "@bubble-ai/core";
import { ComputerError } from "./computers.ts";
import { filesOpen } from "./device-use.ts";
import type { Hub } from "./hub.ts";
import { noteRaised } from "./spawn.ts";
import { homeDevice, mayShareOnDemand, sharedComputer, sharedComputers, sharedHost, sharedPrincipal } from "./shared-computer.ts";

/**
 * An agent's computer: where its desktop, terminal and file actions run. Its AI (the harness) runs on
 * the Bubble server (the home device) and never moves when the computer changes, so its chat,
 * settings and sign-ins stay put. The choices: the workspace's shared computer (the default), one of
 * a person's own devices (only with that agent's grant for the device, "Use my computers"), or none.
 * GET/PUT /api/agents/:id/computer serve this, so every app reads one answer.
 */

/** `computerId`: that one of several shared computers. A device is a person's own computer: the agent may use its files, asking first, never its screen. */
export type ComputerPick = { kind: "shared"; computerId?: string } | { kind: "device"; nodeId?: string } | { kind: "none" };

/** What the agent's computer is now and whether it can be used, in plain words. */
export interface AgentComputerNow {
  /** "own": a computer of its own (its VM, or a cloud computer); "none": it works without a screen */
  kind: "shared" | "device" | "own" | "none";
  computerId: string | null;
  name: string | null;
  nodeId: string | null;
  /**
   * ready: up and usable; off: usable, starts when a task needs it; starting: coming up;
   * pending: the shared computer can't be used yet (why says why); offline: its device isn't
   * connected; error: it failed to start; blocked: there, but closed to agents (paused, screen off)
   */
  status: "ready" | "off" | "starting" | "pending" | "offline" | "error" | "blocked" | "none";
  online: boolean;
  accessible: boolean;
  why: string | null;
  /** PUT the same pick again (or POST …/computer/retry) to try again */
  retry: boolean;
}

export interface AgentComputerChoice {
  kind: "shared" | "device" | "none";
  nodeId: string | null;
  name: string;
  online: boolean;
  /** can be picked now by the person asking */
  available: boolean;
  why: string | null;
  /** a device: whether this agent may use it, and how ("ask" asks the owner first) */
  allowed?: "ask" | "tell" | null;
  mine?: boolean;
  ownerName?: string | null;
  current: boolean;
}

export interface AgentComputerState {
  agentId: string;
  /** where its AI runs; picking a computer never changes this */
  runsOn: { nodeId: string | null; name: string | null; online: boolean; home: boolean };
  current: AgentComputerNow;
  choices: AgentComputerChoice[];
  /** may the person asking change it */
  canChange: boolean;
}

const nodeName = (hub: Hub, nodeId: string | null | undefined) => (nodeId ? (hub.store.node(nodeId)?.name ?? "a device") : null);

/** Why an agent can't use the shared computer right now, or null when it can. Plain words, for people. */
export function sharedProblem(hub: Hub, agent: Agent): string | null {
  const { store } = hub;
  const ws = agent.workspaceId;
  const maker = agent.settings.createdBy;
  if (maker && store.role(ws, maker) !== "owner") return "Only an owner's agents can use the shared computer.";
  if (agent.settings.runIn === "computer") return `@${agent.handle} runs inside a computer of its own.`;
  if (!agent.nodeId && !sharedComputers(store, ws).length) return "Waiting for the Bubble server to connect.";
  // with several, one beside its AI does
  const known = sharedComputers(store, ws).find((c) => c.nodeId === agent.nodeId) ?? sharedComputer(hub, ws, false);
  if (known) {
    if (agent.nodeId && known.nodeId !== agent.nodeId) return `The shared computer is on ${nodeName(hub, known.nodeId)}, but @${agent.handle} runs on ${nodeName(hub, agent.nodeId)}.`;
    return null;
  }
  const host = sharedHost(store, ws, sharedPrincipal(store, ws, maker));
  if (host === agent.nodeId) return null;
  const home = homeDevice(store, ws);
  if (!home || home !== agent.nodeId) return `@${agent.handle} doesn't run on the Bubble server, where the shared computer goes.`;
  const name = nodeName(hub, home);
  if (!hub.isNodeOnline(home)) return `${name} isn't connected right now.`;
  const caps = store.nodeCapabilities(home);
  if (!caps) return `Checking whether ${name} can run a computer.`;
  return caps.vm.detail ? `${name}: ${caps.vm.detail}` : `${name} can't run a computer yet.`;
}

/** The person's computer as a record (for its files; nothing there is watched or controlled), made when it has none yet. */
function deviceScreen(hub: Hub, workspaceId: string, nodeId: string): Computer {
  const { store } = hub;
  const found = store.computersOnNode(nodeId).find((c) => c.kind === "device");
  if (found) return found;
  const node = store.node(nodeId)!;
  const c = store.createComputer({ workspaceId, name: node.name, kind: "device", nodeId, config: {}, status: "ready" });
  hub.computers.changed(c.id);
  return c;
}

/** A computer a person sits at (not a headless server): what "My computer" can mean. */
function personal(hub: Hub, nodeId: string): boolean {
  const platform = hub.store.nodeCapabilities(nodeId)?.platform;
  return hub.store.node(nodeId)?.kind === "personal" || platform === "darwin" || platform === "win32";
}

/** Why the device's files can't be used by agents right now, or by this one, or null. */
function deviceProblem(hub: Hub, nodeId: string, agent?: Agent): { status: AgentComputerNow["status"]; why: string } | null {
  const name = nodeName(hub, nodeId);
  if (!hub.isNodeOnline(nodeId)) return { status: "offline", why: `${name} is asleep or offline.` };
  if (hub.isNodePaused(nodeId)) return { status: "blocked", why: `${name} is paused at the device.` };
  const caps = hub.store.nodeCapabilities(nodeId);
  if (caps && !filesOpen(caps)) return { status: "blocked", why: `${name} doesn't share its files with agents (that's turned off at the device).` };
  // set to that person's own screen before 0.1.24, and never allowed the files (device-use.ts): nothing there is open to it
  if (agent && !agent.settings.useDevices?.[nodeId]) return { status: "blocked", why: `Agents don't use a person's own screen any more. Pick another computer for @${agent.handle}, or let it use the files on ${name}.` };
  return null;
}

/** The agent's computer now. An agent without one that would get the shared computer on demand counts as on it, off. */
export function currentComputer(hub: Hub, agent: Agent): AgentComputerNow {
  const { store } = hub;
  const comp = agent.computerId ? store.computer(agent.computerId) : undefined;
  if (comp && comp.kind === "vm" && comp.config.shared === true) {
    const online = hub.computers.online(comp);
    if (!online) return { kind: "shared", computerId: comp.id, name: comp.name, nodeId: comp.nodeId, status: "offline", online, accessible: false, why: `${nodeName(hub, comp.nodeId)} isn't connected right now.`, retry: true };
    if (comp.status === "error") return { kind: "shared", computerId: comp.id, name: comp.name, nodeId: comp.nodeId, status: "error", online, accessible: false, why: comp.statusText || "It didn't start.", retry: true };
    const status = comp.status === "ready" ? "ready" : comp.status === "starting" ? "starting" : "off";
    return { kind: "shared", computerId: comp.id, name: comp.name, nodeId: comp.nodeId, status, online, accessible: true, why: null, retry: false };
  }
  if (comp && comp.kind === "device") {
    const problem = comp.nodeId ? deviceProblem(hub, comp.nodeId, agent) : null;
    const online = hub.computers.online(comp);
    return { kind: "device", computerId: comp.id, name: comp.name, nodeId: comp.nodeId, status: problem?.status ?? "ready", online, accessible: !problem, why: problem?.why ?? null, retry: !!problem };
  }
  if (comp) {
    const online = hub.computers.online(comp);
    const status = !online ? "offline" : comp.status === "error" ? "error" : comp.status === "ready" ? "ready" : comp.status === "starting" ? "starting" : "off";
    return { kind: "own", computerId: comp.id, name: comp.name, nodeId: comp.nodeId, status, online, accessible: online && comp.status !== "error", why: status === "error" ? comp.statusText || "It didn't start." : status === "offline" ? `${nodeName(hub, comp.nodeId)} isn't connected right now.` : null, retry: status === "error" };
  }
  if (agent.settings.headless) return { kind: "none", computerId: null, name: null, nodeId: null, status: "none", online: false, accessible: false, why: null, retry: false };
  // an agent set to use its own device's screen before computers were records ("My computer")
  if (agent.settings.noShared && agent.nodeId && agent.settings.useDevices?.[agent.nodeId]) {
    const problem = deviceProblem(hub, agent.nodeId);
    return { kind: "device", computerId: null, name: nodeName(hub, agent.nodeId), nodeId: agent.nodeId, status: problem?.status ?? "ready", online: hub.isNodeOnline(agent.nodeId), accessible: !problem, why: problem?.why ?? null, retry: !!problem };
  }
  if (agent.settings.waitsForShared || (!agent.settings.noShared && mayShareOnDemand(hub, agent.id))) {
    const why = sharedProblem(hub, agent);
    if (!why) return { kind: "shared", computerId: null, name: "Shared computer", nodeId: agent.nodeId, status: "off", online: true, accessible: true, why: null, retry: false };
    return { kind: "shared", computerId: null, name: "Shared computer", nodeId: null, status: "pending", online: false, accessible: false, why, retry: true };
  }
  return { kind: "none", computerId: null, name: null, nodeId: null, status: "none", online: false, accessible: false, why: null, retry: false };
}

/** Who may change an agent's computer: an owner, or whoever made it. */
export function mayChangeComputer(hub: Hub, agent: Agent, actorId: string): boolean {
  const role = hub.store.role(agent.workspaceId, actorId);
  return role === "owner" || (!!role && role !== "guest" && agent.settings.createdBy === actorId);
}

/** The agent's computer, where its AI runs, and what it could switch to, for the person asking. */
export function computerState(hub: Hub, agentId: string, viewerId: string): AgentComputerState {
  const { store } = hub;
  const agent = store.agent(agentId);
  if (!agent) throw new ComputerError("agent not found", 404);
  const ws = agent.workspaceId;
  const current = currentComputer(hub, agent);
  const home = homeDevice(store, ws);
  const runsOn = { nodeId: agent.nodeId, name: nodeName(hub, agent.nodeId), online: !!agent.nodeId && hub.isNodeOnline(agent.nodeId), home: !!agent.nodeId && agent.nodeId === home };
  const choices: AgentComputerChoice[] = [];
  {
    const why = sharedProblem(hub, agent);
    const shared = sharedComputer(hub, ws, false);
    // a reason that waiting fixes (the server still connecting, its engine installing) still lets it be picked: it waits
    const hard = !!why && (why.startsWith("Only an owner") || why.includes("runs inside"));
    choices.push({ kind: "shared", nodeId: shared?.nodeId ?? sharedHost(store, ws, sharedPrincipal(store, ws, viewerId)), name: "Shared computer", online: shared ? hub.computers.online(shared) : !why, available: !hard, why, current: current.kind === "shared" });
    for (const n of store.nodes(ws)) {
      const caps = store.nodeCapabilities(n.id);
      // the server itself, when nobody sits at it, isn't a computer anyone works on; nor is one that shares nothing
      if (n.id === home && !personal(hub, n.id)) continue;
      if (caps && !filesOpen(caps)) continue;
      const allowed = agent.settings.useDevices?.[n.id] ?? null;
      const mine = n.ownerId === viewerId;
      const owner = n.ownerId ? (store.user(n.ownerId)?.name ?? null) : null;
      const problem = deviceProblem(hub, n.id);
      const available = mine || !!allowed;
      choices.push({
        kind: "device",
        nodeId: n.id,
        name: n.name,
        online: hub.isNodeOnline(n.id),
        available,
        why: !available ? `Only ${owner ?? "its owner"} can let @${agent.handle} use ${n.name}.` : (problem?.why ?? null),
        allowed,
        mine,
        ownerName: owner,
        current: current.kind === "device" && current.nodeId === n.id,
      });
    }
  }
  choices.push({ kind: "none", nodeId: null, name: "No computer", online: true, available: true, why: null, current: current.kind === "none" });
  return { agentId, runsOn, current, choices, canChange: mayChangeComputer(hub, agent, viewerId) };
}

/**
 * The device a "My computer" pick means when none was named: the chooser's own device that's
 * connected, seen most recently, other than the Bubble server; else the server when it's theirs and they sit at it.
 */
export function chooserDevice(hub: Hub, workspaceId: string, actorId: string): string | null {
  const { store } = hub;
  const home = homeDevice(store, workspaceId);
  const mine = store.nodes(workspaceId).filter((n) => n.ownerId === actorId);
  const others = mine.filter((n) => n.id !== home && hub.isNodeOnline(n.id)).sort((a, b) => (b.lastSeen ?? "").localeCompare(a.lastSeen ?? ""));
  if (others[0]) return others[0].id;
  const h = mine.find((n) => n.id === home);
  if (h && personal(hub, h.id)) return h.id;
  return mine.filter((n) => n.id !== home).sort((a, b) => (b.lastSeen ?? "").localeCompare(a.lastSeen ?? ""))[0]?.id ?? null;
}

/**
 * Change where an agent's desktop, terminal and file actions run. Its AI stays where it is.
 * Shared: the shared computer when it can run beside the agent's AI, starting it now; else the agent
 * waits for it (status says why; picking it again retries). Device: that person's files, only
 * with the agent's grant for it; the device's owner picking it gives that grant ("ask": it asks them
 * first). None: no screen. Throws ComputerError (403/404/409) for picks that can't be made.
 */
export function setAgentComputer(hub: Hub, agentId: string, pick: ComputerPick, actorId: string): Agent {
  const { store } = hub;
  const a = store.agent(agentId);
  if (!a) throw new ComputerError("agent not found", 404);
  const ws = a.workspaceId;
  if (a.settings.runIn === "computer" && pick.kind !== "none") {
    // its AI runs inside a computer of its own: that stays its computer
    throw new ComputerError(`@${a.handle}'s AI runs inside its own computer, so that stays its computer.`, 409);
  }
  // settings are merged when saved: a key set to undefined is what removes it
  const base = { ...a.settings, headless: undefined, waitsForShared: undefined, noShared: undefined, waitsForDevice: undefined };
  if (pick.kind === "shared") {
    const maker = a.settings.createdBy;
    if (maker && store.role(ws, maker) !== "owner") throw new ComputerError("Only an owner's agents can use the shared computer.", 403);
    const named = pick.computerId ? sharedComputers(store, ws).find((c) => c.id === pick.computerId) : undefined;
    if (pick.computerId && !named) throw new ComputerError("That shared computer isn't in this workspace.", 404);
    // its AI stays where it was signed in, so a shared computer picked by name has to be on that same device
    if (named && a.nodeId && named.nodeId !== a.nodeId) throw new ComputerError("That shared computer is on a different device from this agent.", 409);
    const why = named ? null : sharedProblem(hub, a);
    const shared = named ?? (why ? null : (sharedComputers(store, ws).find((c) => c.nodeId === a.nodeId) ?? sharedComputer(hub, ws, { by: actorId })));
    // one whose AI has no device yet runs beside it
    if (shared && (a.nodeId ?? shared.nodeId) === shared.nodeId) {
      store.updateAgent(a.id, { nodeId: shared.nodeId, computerId: shared.id, settings: base });
      if (shared.status === "stopped" || shared.status === "error") hub.computers.startInBackground(shared);
    } else {
      // it keeps working on the server, and gets the shared computer once it can run there
      store.updateAgent(a.id, { computerId: null, settings: { ...base, waitsForShared: true } });
      // the server reports again what it can run (an engine that finished installing counts from now)
      if (a.nodeId && hub.isNodeOnline(a.nodeId)) hub.sendToNode(a.nodeId, { type: "refresh" });
    }
  } else if (pick.kind === "device") {
    const nodeId = pick.nodeId ?? chooserDevice(hub, ws, actorId);
    if (!nodeId) throw new ComputerError("None of your computers is connected to Bubble AI yet.", 409);
    const node = store.node(nodeId);
    if (!node || node.workspaceId !== ws) throw new ComputerError("unknown device", 404);
    let how = a.settings.useDevices?.[nodeId];
    if (!how) {
      if (node.ownerId !== actorId) {
        const owner = node.ownerId ? (store.user(node.ownerId)?.name ?? "its owner") : "its owner";
        throw new ComputerError(`Only ${owner} can let @${a.handle} use ${node.name}.`, 403);
      }
      how = "ask";
    }
    const screen = deviceScreen(hub, ws, nodeId);
    store.updateAgent(a.id, { computerId: screen.id, settings: { ...base, noShared: true, useDevices: { ...(a.settings.useDevices ?? {}), [nodeId]: how } } });
  } else {
    // no screen at all: not its own, and none of a person's computers either
    store.updateAgent(a.id, { computerId: null, settings: { ...base, useDevices: undefined, headless: true } });
  }
  noteRaised(hub, a);
  hub.broadcast(ws, { type: "agents_changed" });
  return store.agent(a.id)!;
}

