/** Whose a workspace is: one person's own ("personal") or a team's ("business"). */
export type WorkspaceKind = "personal" | "business";

/**
 * What a device is for, set by its owner. The server runs Bubble and keeps the memory vault, a
 * compute device is always-on power for agents, a personal one is someone's own laptop or desktop,
 * and a thin one is light and never hosts agents or computers. Separate from `DeviceRole`, which is
 * only about whether the device hosts agent VMs.
 */
export type DeviceKind = "server" | "compute" | "personal" | "thin";

export interface DeviceKindInfo {
  label: string;
  /** at most six words */
  description: string;
  /** agents may run on it */
  hostsAgents: boolean;
  /** shared computers (VMs) may live on it */
  hostsComputers: boolean;
}

export const DEVICE_KINDS: Record<DeviceKind, DeviceKindInfo> = {
  server: { label: "Server", description: "Runs Bubble and the memory vault", hostsAgents: true, hostsComputers: true },
  compute: { label: "Compute", description: "Always-on power for agents", hostsAgents: true, hostsComputers: true },
  personal: { label: "Personal", description: "Your own laptop or desktop", hostsAgents: true, hostsComputers: true },
  thin: { label: "Thin", description: "Light device, no heavy agents", hostsAgents: false, hostsComputers: false },
};

/** Which kinds a shared computer prefers to live on, best first. */
export const SHARED_HOST_ORDER: DeviceKind[] = ["compute", "server", "personal"];

/** A device's kind: the one its owner picked, else "server" for the home device, else "personal". */
export function effectiveDeviceKind(node: { id: string; kind?: DeviceKind | null }, homeNodeId: string | null): DeviceKind {
  if (node.kind && node.kind in DEVICE_KINDS) return node.kind;
  return homeNodeId && node.id === homeNodeId ? "server" : "personal";
}

/**
 * Who may change a device's role (PATCH /api/nodes/:id with only `kind`), the hub's rule and the
 * role picker's. Any change involving Server (making one, or taking it away) is for a workspace
 * owner; every other change is for the person who connected the device. Setting the role it
 * already has is a no-op the device's owner may repeat.
 */
export function roleChangeDenial(change: { from: DeviceKind | null; to: DeviceKind | null; deviceOwner: boolean; workspaceOwner: boolean }): "server" | "device" | null {
  const touchesServer = (change.to === "server" || change.from === "server") && change.to !== change.from;
  if (touchesServer) return change.workspaceOwner ? null : "server";
  return change.deviceOwner ? null : "device";
}

/**
 * An agent's permission to reach into another workspace. Records and checks only for now: it does
 * not change message routing, runs or vault access.
 */
export interface AgentWorkspaceGrant {
  agentId: string;
  workspaceId: string;
  access: "read" | "edit";
  grantedBy: string;
  createdAt: string;
}
