import { filesLevel, type Agent } from "@bubble-ai/core";
import { filesOpen } from "./device-use.ts";
import type { Hub } from "./hub.ts";

/**
 * "Use my computers" on by default for the owner's own devices: once an owner's computer shares its
 * files (on unless turned off at the device), the agents that owner made may use it
 * and ask first ("ask": asked once, Allow / Not now), and so does every agent they make later. Only the owner's own
 * agents, only the owner's own devices, and only once per device: turning it off for an agent on
 * its Computer page (Use my computers) stays off.
 */

const doneKey = (nodeId: string) => `devices.defaultUse.${nodeId}`;

/** The workspace owner's devices whose files agents can use now, or that already had their default. */
function ownerDevices(hub: Hub, workspaceId: string, personId: string): string[] {
  const { store } = hub;
  if (store.role(workspaceId, personId) !== "owner") return [];
  return store
    .nodes(workspaceId)
    .filter((n) => n.ownerId === personId && (filesOn(hub, n.id) || store.setting(workspaceId, doneKey(n.id)) === "true"))
    .map((n) => n.id);
}

/** Agents could use it now: its files are on at the device. */
function filesOn(hub: Hub, nodeId: string): boolean {
  const caps = hub.store.nodeCapabilities(nodeId);
  return filesOpen(caps);
}

/**
 * Whose agent this is for the default: the person who made it. One made before that was kept (or by
 * another agent) counts as the owner's only where the owner is the only person, so nobody else's
 * agent gets the owner's device by default.
 */
function madeBy(hub: Hub, agent: Agent, ownerId: string): boolean {
  const maker = agent.settings.createdBy;
  if (maker) return maker === ownerId;
  const people = hub.store.members(agent.workspaceId);
  return people.length === 1 && people[0].id === ownerId;
}

/** For an agent being made by `personId`: the devices it may use from the start. */
export function newAgentDeviceUse(hub: Hub, workspaceId: string, personId: string): Record<string, "ask"> {
  return Object.fromEntries(ownerDevices(hub, workspaceId, personId).map((id) => [id, "ask" as const]));
}

/**
 * A device reported its files on: the first time, the owner's agents get it ("ask"). Returns the
 * agents it changed. Safe to call on every capabilities report.
 */
export function defaultDeviceUse(hub: Hub, nodeId: string): string[] {
  const { store } = hub;
  const node = store.node(nodeId);
  if (!node?.ownerId || !filesOn(hub, nodeId)) return [];
  const ws = node.workspaceId;
  if (store.setting(ws, doneKey(nodeId)) === "true") return [];
  if (store.role(ws, node.ownerId) !== "owner") return [];
  store.setSetting(ws, doneKey(nodeId), "true");
  const changed: string[] = [];
  // makers first: one an agent made gets it only when its maker has it
  for (const { id } of store.agents(ws).sort((x, y) => (x.settings.madeDepth ?? 0) - (y.settings.madeDepth ?? 0))) {
    const a = store.agent(id)!;
    const parent = a.settings.parentAgentId;
    const maker = parent ? store.agent(parent) : null;
    if (!madeBy(hub, a, node.ownerId) || a.settings.useDevices?.[nodeId] || (parent && !maker?.settings.useDevices?.[nodeId])) continue;
    // A default grant must not give a child more file access than its maker has here.
    const capped = maker && filesLevel(maker.settings, nodeId) === "read-only" && filesLevel(a.settings, nodeId) !== "read-only";
    store.updateAgent(a.id, {
      settings: {
        ...a.settings,
        useDevices: { ...(a.settings.useDevices ?? {}), [nodeId]: "ask" },
        ...(capped ? { deviceLevels: { ...a.settings.deviceLevels, [nodeId]: "read-only" as const } } : {}),
      },
    });
    changed.push(a.id);
  }
  if (changed.length) hub.broadcast(ws, { type: "agents_changed" });
  return changed;
}
