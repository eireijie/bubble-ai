import { harnessInfo, type Agent, type Computer } from "@bubble-ai/core";
import { saveAgentDefaults } from "./agent-defaults.ts";
import { ComputerError } from "./computers.ts";
import type { Hub } from "./hub.ts";
import type { Store } from "./store.ts";

/**
 * One Linux computer the workspace's agents can share, so a site signed into once is signed in for
 * all of them and a file one saves the others can open. New agents don't get it by default: they
 * work on their device directly (agent-defaults.ts). Its record is made only when an agent is put on
 * it (a person picks it, or the defaults say so) or an agent's task needs a screen (shareOnDemand);
 * the computer itself is only built the first time it's used, and it stops when idle (computers.ts).
 * Agents' AI tools run on the same device, beside it.
 */

/** The workspace's shared computer. */
export const SHARED_KEY = "computers.shared";
/** The device Bubble AI itself runs on (the hub's own computer, or the Cloud server). */
export const HOME_KEY = "devices.home";
/** "true": owners choose where each agent runs (Settings → Devices). Simple otherwise. */
export const ADVANCED_KEY = "computers.advanced";

export const SHARED_NAME = "Shared computer";
export const OFF_TEXT = "Off. It starts when it's needed.";

export function advancedOn(store: Store, workspaceId: string): boolean {
  return store.setting(workspaceId, ADVANCED_KEY) === "true";
}

/**
 * How big the shared computer is: a quarter of the device's memory, at least 1.5 GB and at most
 * 4 GB, so a small machine isn't swamped. Unknown memory: 2 GB.
 */
export function sharedSize(memoryGb: number | undefined): { cpus: number; memoryGb: number } {
  const mem = memoryGb && memoryGb > 0 ? Math.min(4, Math.max(1.5, Math.round((memoryGb / 4) * 2) / 2)) : 2;
  return { cpus: memoryGb && memoryGb <= 4 ? 1 : 2, memoryGb: mem };
}

const canRunVms = (store: Store, nodeId: string) => !!store.nodeCapabilities(nodeId)?.vm.ok;

/** A thin device: light, so agents and computers never go on it. */
export const isThinDevice = (store: Store, nodeId: string | null | undefined): boolean => !!nodeId && store.node(nodeId)?.kind === "thin";

/** The error to give for putting an agent or computer on a thin device, or null when it isn't one. */
export function thinDeviceProblem(store: Store, nodeId: string | null | undefined): string | null {
  const n = nodeId ? store.node(nodeId) : undefined;
  return n?.kind === "thin" ? `${n.name} is a thin device, so agents and computers can't run on it. Pick another device.` : null;
}

/**
 * May `actorId` put a VM on this device? The one rule every VM path uses (a VM of one's own, another
 * shared computer): the device is in this workspace, isn't thin, is the person's own or shared by its
 * owner, and can run VMs (`unknownCaps`: what to say before the device has reported; ordinary VMs
 * allow it, shared computers, made only as records, don't). Null when it may, else the status and why.
 */
export function vmHostProblem(store: Store, workspaceId: string, nodeId: string, actorId: string, opts: { unknownCaps: "allow" | "refuse"; noVmStatus?: number }): { status: number; error: string } | null {
  const why = hostProblem(store, workspaceId, nodeId, actorId, "VMs");
  if (why) return why;
  const node = store.node(nodeId)!;
  const caps = store.nodeCapabilities(nodeId);
  const noVm = opts.noVmStatus ?? 400;
  if (caps && !caps.vm.ok) return { status: noVm, error: `${node.name} can't run VMs yet: ${caps.vm.detail}` };
  if (!caps && opts.unknownCaps === "refuse") return { status: noVm, error: `${node.name} can't run VMs yet.` };
  return null;
}

/** May `actorId` give an agent a window of its own on this device? The rule for VMs, except it needs a browser there instead. */
export function windowHostProblem(store: Store, workspaceId: string, nodeId: string, actorId: string): { status: number; error: string } | null {
  const why = hostProblem(store, workspaceId, nodeId, actorId, "computers");
  if (why) return why;
  const node = store.node(nodeId)!;
  const can = store.nodeCapabilities(nodeId)?.window;
  if (!can) return { status: 409, error: `Update Bubble AI on ${node.name} first: this version can't give agents a window of their own.` };
  return can.ok ? null : { status: 409, error: `${node.name} can't do this yet: ${can.detail}` };
}

/** What VMs and windows share: the device is in this workspace, isn't thin, and is the person's own or shared by its owner. */
function hostProblem(store: Store, workspaceId: string, nodeId: string, actorId: string, what: string): { status: number; error: string } | null {
  const node = store.node(nodeId);
  if (!node || node.workspaceId !== workspaceId) return { status: 400, error: "unknown device" };
  const thin = thinDeviceProblem(store, nodeId);
  if (thin) return { status: 409, error: thin };
  if (node.ownerId === actorId || node.shared) return null;
  const owner = node.ownerId ? (store.user(node.ownerId)?.name ?? "its owner") : "its owner";
  return { status: 403, error: `${node.name} is ${owner}'s device; ask ${owner} to let others add ${what} there (Devices)` };
}

/** "a", "a and b", "a, b and c". */
const nameList = (names: string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);

/** What still lives on a device, as a sentence for making it thin: null when nothing does. */
export function thinBlockers(store: Store, nodeId: string): string | null {
  const names = [...store.agentsOnNode(nodeId).map((a) => a.name), ...store.computersOnNode(nodeId).map((c) => c.name)];
  return names.length ? `Move ${nameList(names)} off this device first.` : null;
}

/**
 * The device Bubble AI lives on: the one its owner marked as the server, else the one it registered
 * for itself (`bubble-ai service install node --local`, and the Cloud server's device), else the
 * oldest device of the workspace's first owner.
 */
export function homeDevice(store: Store, workspaceId: string): string | null {
  const nodes = store.nodes(workspaceId);
  const marked = nodes.find((n) => n.kind === "server");
  if (marked) return marked.id;
  const saved = store.setting(workspaceId, HOME_KEY);
  if (saved && nodes.some((n) => n.id === saved)) return saved;
  const owners = new Set(store.members(workspaceId).filter((m) => m.role === "owner").map((m) => m.id));
  const oldest = [...nodes].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return (oldest.find((n) => n.ownerId && owners.has(n.ownerId)) ?? oldest[0])?.id ?? null;
}

/**
 * Whose say-so an automatic shared computer is made with: the person asking (or the agent's maker),
 * else, with nobody named (an agent from before makers were recorded), the workspace's only owner.
 * Null: nobody in particular, so only a device its owner shared qualifies.
 */
export function sharedPrincipal(store: Store, workspaceId: string, personId: string | null | undefined): string | null {
  if (personId) return personId;
  const owners = store.members(workspaceId).filter((m) => m.role === "owner");
  return owners.length === 1 ? owners[0].id : null;
}

/** vmHostProblem for someone, or for nobody in particular (null: only a device its owner shared). */
function hostProblemFor(store: Store, workspaceId: string, nodeId: string, principal: string | null) {
  return vmHostProblem(store, workspaceId, nodeId, principal ?? "", { unknownCaps: "refuse", noVmStatus: 409 });
}

/**
 * Where a new shared computer would go for `principal` (sharedPrincipal): never a thin device, never
 * a device its owner hasn't let others use (vmHostProblem, the rule every VM follows; marking a
 * device Server doesn't share it). Among the devices that pass: a compute device first, then the
 * home (server) device, then the oldest. With none, the reason: the refusal for the device it would
 * otherwise have used (403 when that's someone's unshared device), else 409 when nothing can run one.
 */
export function sharedHostFor(store: Store, workspaceId: string, principal: string | null): { nodeId: string } | { status: number; error: string } {
  const nodes = [...store.nodes(workspaceId)].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const home = homeDevice(store, workspaceId);
  const order = [...nodes.filter((n) => n.kind === "compute"), ...nodes.filter((n) => n.id === home && n.kind !== "compute"), ...nodes.filter((n) => n.kind !== "compute" && n.id !== home)];
  for (const n of order) if (!hostProblemFor(store, workspaceId, n.id, principal)) return { nodeId: n.id };
  // nothing it may use: say why for the first device that could run one, if any
  const capable = order.find((n) => canRunVms(store, n.id) && !isThinDevice(store, n.id));
  if (capable) return hostProblemFor(store, workspaceId, capable.id, principal)!;
  return { status: 409, error: "None of your devices can run a shared computer yet (it needs Docker, or Apple's container on a Mac)." };
}

/** sharedHostFor's device, or null. */
function sharedHost(store: Store, workspaceId: string, principal: string | null): string | null {
  const host = sharedHostFor(store, workspaceId, principal);
  return "nodeId" in host ? host.nodeId : null;
}

/**
 * Every shared computer of the workspace: VMs marked `shared`, the default (the one in SHARED_KEY)
 * first, the rest oldest first.
 */
export function sharedComputers(store: Store, workspaceId: string): Computer[] {
  const all = store.computers(workspaceId).filter((c) => c.kind === "vm" && c.config.shared === true);
  const def = store.setting(workspaceId, SHARED_KEY);
  return [...all.filter((c) => c.id === def), ...all.filter((c) => c.id !== def)];
}

/** A shared computer's record, made on `nodeId` (stopped, off until it's needed). */
function makeShared(hub: Hub, workspaceId: string, nodeId: string, name: string): Computer {
  const { store } = hub;
  const size = sharedSize(store.nodeCapabilities(nodeId)?.memoryGb);
  const c = store.createComputer({ workspaceId, name, kind: "vm", nodeId, config: { ...size, shared: true }, status: "stopped" });
  store.updateComputer(c.id, { statusText: OFF_TEXT });
  hub.computers.changed(c.id);
  return store.computer(c.id)!;
}

/**
 * The default shared computer. `create`: made (as a record only, off) when there isn't one, on a
 * device `create.by` may use (sharedHostFor; pass the person asking, or the agent's maker). If the
 * saved default is gone but another shared computer exists, that one becomes the default.
 */
export function sharedComputer(hub: Hub, workspaceId: string, create: false | { by: string | null }): Computer | null {
  const { store } = hub;
  const id = store.setting(workspaceId, SHARED_KEY);
  const known = id ? store.computer(id) : undefined;
  if (known && known.kind === "vm" && known.workspaceId === workspaceId) return known;
  const other = sharedComputers(store, workspaceId)[0];
  if (other) {
    if (create) store.setSetting(workspaceId, SHARED_KEY, other.id);
    return other;
  }
  if (!create) return null;
  const nodeId = sharedHost(store, workspaceId, sharedPrincipal(store, workspaceId, create.by));
  if (!nodeId) return null;
  const made = makeShared(hub, workspaceId, nodeId, SHARED_NAME);
  store.setSetting(workspaceId, SHARED_KEY, made.id);
  return made;
}

/**
 * sharedComputer for a person's request: the default, made on a device they may use, else why not
 * (403 for a device whose owner hasn't shared it, 409 when nothing can run one).
 */
export function sharedComputerFor(hub: Hub, workspaceId: string, actorId: string): Computer {
  const made = sharedComputer(hub, workspaceId, { by: actorId });
  if (made) return made;
  const why = sharedHostFor(hub.store, workspaceId, actorId);
  throw "nodeId" in why ? new ComputerError("None of your devices can run a computer yet.", 409) : new ComputerError(why.error, why.status);
}

/**
 * One more shared computer, on `nodeId` (a device of this workspace that can run VMs, isn't thin, and
 * the person may use: theirs or shared, as vmHostProblem says) or where a new one would go. It becomes
 * the default when there is none. Made off, as a record.
 */
export function createSharedComputer(hub: Hub, workspaceId: string, actorId: string, opts: { name: string; nodeId?: string | null }): Computer {
  const { store } = hub;
  let nodeId = opts.nodeId ?? null;
  if (nodeId) {
    const why = hostProblemFor(store, workspaceId, nodeId, actorId);
    if (why) throw new ComputerError(why.error, why.status);
  } else {
    // where a new one would go, among the devices this person may use
    const host = sharedHostFor(store, workspaceId, actorId);
    if (!("nodeId" in host)) throw new ComputerError(host.error, host.status);
    nodeId = host.nodeId;
  }
  const hadDefault = !!sharedComputer(hub, workspaceId, false);
  const made = makeShared(hub, workspaceId, nodeId, opts.name);
  if (!hadDefault) store.setSetting(workspaceId, SHARED_KEY, made.id);
  return made;
}

/** Make one of the workspace's shared computers the default (the one new shared agents go to first). */
export function setDefaultShared(store: Store, workspaceId: string, computerId: string): void {
  if (!sharedComputers(store, workspaceId).some((c) => c.id === computerId)) throw new ComputerError("shared computer not found", 404);
  store.setSetting(workspaceId, SHARED_KEY, computerId);
}

/**
 * Where a new agent put on the shared computer works: on it, with its AI tool on the same device
 * (beside the computer, so chat never waits for it). Before any device can run a computer: on the
 * home device, with none yet (adoptShared gives it one later). Only for agents explicitly put on
 * the shared computer; it makes the computer's record (off), never starts it, and only on a device
 * `by` (the person the agent is made for) may use.
 */
export function simplePlacement(hub: Hub, workspaceId: string, by: string | null): { nodeId: string | null; computerId: string | null; waits: boolean } {
  const shared = sharedComputer(hub, workspaceId, { by });
  return shared ? { nodeId: shared.nodeId, computerId: shared.id, waits: false } : { nodeId: homeDevice(hub.store, workspaceId), computerId: null, waits: true };
}

/**
 * A device connected: agents made before there was any device to run them (first-run setup makes
 * one before the person's computer joins) get it, when it's their maker's or open to them. Only
 * agents still waiting (waitsForShared, no device), not headless ones or ones that connect from
 * outside (MCP). Returns the agents it placed; their queued work can go now.
 */
export function placeWaitingAgents(hub: Hub, workspaceId: string, nodeId: string): string[] {
  const { store } = hub;
  const node = store.node(nodeId);
  if (!node || node.workspaceId !== workspaceId || node.kind === "thin") return [];
  const placed: string[] = [];
  for (const a of store.agents(workspaceId)) {
    if (a.nodeId || !(a.settings.waitsForDevice || (a.settings.waitsForShared && !a.settings.headless))) continue;
    if (harnessInfo(a.harness)?.protocol === "mcp") continue;
    const maker = a.settings.createdBy ?? null;
    if (node.ownerId && !node.shared && node.ownerId !== maker) continue;
    store.updateAgent(a.id, { nodeId, ...(a.settings.waitsForDevice ? { settings: { ...a.settings, waitsForDevice: undefined } } : {}) });
    placed.push(a.id);
  }
  if (placed.length) hub.broadcast(workspaceId, { type: "agents_changed" });
  return placed;
}

/** Set once an organization's agents from before the shared computer were moved onto it. */
const ADOPTED_KEY = "computers.sharedAdopted";

/**
 * Agents waiting for the shared computer get it, beside it: ones made in Simple before any device
 * could run a computer, and once, on upgrading, an owner's agents from before that have none (and
 * weren't set to work without one). Nothing else moves: agents with their own computer keep it,
 * and agents on a person's own screen keep that. Safe to run again (on start, when a device can
 * newly run VMs, and on going back to Simple). Returns the agents it moved.
 */
export function adoptShared(hub: Hub, workspaceId: string): string[] {
  const { store } = hub;
  if (advancedOn(store, workspaceId)) return [];
  const upgrading = store.setting(workspaceId, ADOPTED_KEY) !== "true";
  const owners = new Set(store.members(workspaceId).filter((m) => m.role === "owner").map((m) => m.id));
  const waiting = store.agents(workspaceId).filter((a) => !a.computerId && !a.settings.headless && !a.settings.noShared && (a.settings.waitsForShared || (upgrading && (!a.settings.createdBy || owners.has(a.settings.createdBy)))));
  if (!waiting.length) {
    if (upgrading) store.setSetting(workspaceId, ADOPTED_KEY, "true");
    return [];
  }
  // made, if it has to be, on a device one of these agents' makers may use (sharedHostFor)
  let shared: Computer | null = null;
  for (const by of new Set(waiting.map((a) => a.settings.createdBy ?? null))) if ((shared = sharedComputer(hub, workspaceId, { by }))) break;
  if (!shared) return [];
  store.setSetting(workspaceId, ADOPTED_KEY, "true");
  const moved: string[] = [];
  for (const a of waiting) {
    // an agent's AI tool stays where it was signed in; it only gets the computer when that's the same
    // device (one connected from outside, with no device, keeps working as it does)
    if (a.nodeId !== shared.nodeId) continue;
    store.updateAgent(a.id, { nodeId: shared.nodeId, computerId: shared.id, settings: { ...a.settings, waitsForShared: undefined } });
    moved.push(a.id);
  }
  if (moved.length) hub.broadcast(workspaceId, { type: "agents_changed" });
  return moved;
}

/**
 * Legacy upgrade hook. An old screen assignment must never create a new device-file grant.
 */
export function keepDeviceScreens(hub: Hub, workspaceId: string): string[] {
  return [];
}

/**
 * An agent with no computer whose task needs a screen (it called a computer tool): in Simple, an
 * owner's agent gets the shared computer, made now if there isn't one, when it's on the same device
 * as its AI tool. Null when it can't (Advanced, a member's agent, set to work without a computer,
 * or no device here can run one): the caller says it has no computer.
 */
export function shareOnDemand(hub: Hub, agentId: string): Computer | null {
  const { store } = hub;
  const a = store.agent(agentId);
  if (!a || !mayShareOnDemand(hub, a.id)) return null;
  // the default, or another shared computer on the agent's own device
  const shared = sharedComputers(store, a.workspaceId).find((c) => c.nodeId === a.nodeId) ?? sharedComputer(hub, a.workspaceId, { by: a.settings.createdBy ?? null });
  if (!shared || !a.nodeId || shared.nodeId !== a.nodeId) return null;
  store.updateAgent(a.id, { computerId: shared.id, settings: { ...a.settings, waitsForShared: undefined } });
  hub.broadcast(a.workspaceId, { type: "agents_changed" });
  return store.computer(shared.id) ?? null;
}

/** Could shareOnDemand give this agent the shared computer? Makes nothing. */
export function mayShareOnDemand(hub: Hub, agentId: string): boolean {
  const { store } = hub;
  const a = store.agent(agentId);
  if (!a || a.computerId || a.settings.headless || a.settings.noShared || !a.nodeId || advancedOn(store, a.workspaceId)) return false;
  if (harnessInfo(a.harness)?.protocol === "mcp") return false;
  const maker = a.settings.createdBy;
  if (maker && store.role(a.workspaceId, maker) !== "owner") return false;
  if (sharedComputers(store, a.workspaceId).some((c) => c.nodeId === a.nodeId)) return true;
  const known = sharedComputer(hub, a.workspaceId, false);
  return (known ? known.nodeId : sharedHost(store, a.workspaceId, sharedPrincipal(store, a.workspaceId, maker))) === a.nodeId;
}

/** Where should it work? (first run): the shared desktop, the person's own computer, or no screen. */
export type AgentWhere = "shared" | "device" | "none";

/**
 * The first run's "Where should it work?": puts the agent there and makes that the default for every
 * agent made after it (Settings can change it). Shared desktop: its own screen on the one shared
 * computer, which starts building now so its first task doesn't wait. My computer: the device it runs
 * on, asking first each time. No screen: chat, shell and files only. An agent whose AI runs inside a
 * computer of its own keeps it. Throws (409) for the shared desktop when no device can run it, when it
 * would be on a different device from the agent's AI tool, or for an agent a member made (the shared
 * desktop holds the owner's sign-ins); the apps then fall back to My computer. `actorId` is the person
 * choosing: My computer only allows a device that is theirs. With several shared computers, `computerId`
 * names one; without it the default is used if it's on the agent's device, else any shared computer there.
 */
export function placeAgent(hub: Hub, agentId: string, where: AgentWhere, actorId: string, computerId?: string | null): Agent {
  const { store } = hub;
  const a = store.agent(agentId);
  if (!a) throw new ComputerError("agent not found", 404);
  const ws = a.workspaceId;
  // settings are merged when saved: a key set to undefined is what removes it
  const settings = { ...a.settings, headless: undefined, waitsForShared: undefined, noShared: undefined };
  if (a.settings.runIn !== "computer") {
    if (where === "shared") {
      const maker = a.settings.createdBy;
      if (maker && store.role(ws, maker) !== "owner") throw new ComputerError("Only an owner's agents can use the shared desktop.", 409);
      const mine = sharedComputers(store, ws);
      let shared: Computer | null | undefined;
      if (computerId) {
        shared = mine.find((c) => c.id === computerId);
        if (!shared) throw new ComputerError("That shared computer isn't in this workspace.", 404);
        // its AI tool stays where it was signed in, so the computer has to be on that same device
        if (a.nodeId && a.nodeId !== shared.nodeId) throw new ComputerError("The shared desktop is on a different device from this agent.", 409);
      } else {
        // the default first, then any other on the agent's own device
        shared = a.nodeId ? mine.find((c) => c.nodeId === a.nodeId) : undefined;
      }
      if (!shared) {
        const host = sharedComputer(hub, ws, false)?.nodeId ?? sharedHost(store, ws, actorId);
        if (!host) throw new ComputerError("None of your devices can run a shared desktop yet (it needs Docker, or Apple's container on a Mac).", 409);
        // its AI tool stays where it was signed in, so the computer has to be on that same device
        if (a.nodeId && a.nodeId !== host) throw new ComputerError("The shared desktop is on a different device from this agent.", 409);
        shared = sharedComputer(hub, ws, { by: actorId });
        if (!shared) throw new ComputerError("None of your devices can run a shared desktop yet (it needs Docker, or Apple's container on a Mac).", 409);
      }
      store.updateAgent(a.id, { nodeId: a.nodeId ?? shared.nodeId, computerId: shared.id, settings });
      if (shared.status === "stopped" || shared.status === "error") hub.computers.startInBackground(shared);
    } else if (where === "device") {
      const node = a.nodeId ? store.node(a.nodeId) : undefined;
      // its own device's screen, asking each time; only when the device is the chooser's own
      const mine = !!node && node.ownerId === actorId;
      const useDevices = { ...(settings.useDevices ?? {}), ...(mine ? { [node!.id]: "ask" as const } : {}) };
      store.updateAgent(a.id, { computerId: null, settings: { ...settings, useDevices, noShared: true } });
    } else {
      store.updateAgent(a.id, { computerId: null, settings: { ...settings, useDevices: undefined, headless: true } });
    }
  }
  saveAgentDefaults(store, ws, { computer: where });
  hub.broadcast(ws, { type: "agents_changed" });
  return store.agent(a.id)!;
}
