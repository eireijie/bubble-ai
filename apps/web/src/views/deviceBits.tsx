import { Cpu, Laptop, Server, TabletSmartphone, type LucideIcon } from "lucide-react";
import { DEVICE_KINDS, type DeviceCapabilities, type DeviceKind, type DeviceRole, type OwnRemoteDesktop } from "@bubble-ai/core";

export interface NodeInfo {
  id: string;
  name: string;
  ownerName: string | null;
  mine: boolean;
  shared: boolean;
  /** what it does for agents; null until its owner chooses */
  role: DeviceRole | null;
  /** what it's for, as its owner set it; null until set */
  kind?: DeviceKind | null;
  /** the kind it acts as (set, else server for the home device, else personal) */
  effectiveKind?: DeviceKind;
  paused: boolean;
  capabilities: DeviceCapabilities | null;
  online: boolean;
  lastSeen: string | null;
  agents: string[];
  /** the Bubble AI version it runs; null for devices from before updates */
  version: { commit: string | null; date: string | null } | null;
  update: { state: "idle" | "updating" | "restarting" | "failed"; message: string } | null;
  /** the hub's answer to "would the Update button help": it's behind the hub and pulls from GitHub itself */
  updateAvailable?: boolean;
  /** the remote desktop app its owner uses to reach it; only they get it */
  remoteDesktop?: OwnRemoteDesktop | null;
  /** the AI tools installed on it, and whether each account on it is signed in (null: nobody can tell) */
  harnesses?: { id: string; version: string | null; accounts?: Record<string, boolean | null> }[];
}

/** "Connected" while online; otherwise when it was last seen. Never both, so it can't contradict the pill. */
export function connectionLine(n: { online: boolean; lastSeen: string | null }, ago: (iso: string) => string): string {
  if (n.online) return "Connected";
  return n.lastSeen ? `Last seen ${ago(n.lastSeen)}` : "Never connected";
}

/** What we can say about the device's own screen. Offline means unknown, whatever we saw last time. */
export function screenLine(n: { online: boolean; capabilities: DeviceCapabilities | null }): string {
  const last = n.capabilities?.screen;
  if (n.online && last) return "";
  if (n.online) return "Its screen: not checked yet.";
  const base = "Its screen: unknown until it connects.";
  if (!last) return base;
  return `${base} (Last time: ${last.ok ? "on" : "off"}.)`;
}

export { isLocalOnlyHost } from "../loopback.ts";

/** What to tell someone about a device that is not connected; null while it is connected. */
export function notConnectedLine(n: { online: boolean; lastSeen: string | null }): string | null {
  if (n.online) return null;
  return n.lastSeen ? "This device was connected before but is offline now." : "This device hasn't connected yet.";
}

/** The plain line icon for each device role. */
export const KIND_ICON: Record<DeviceKind, LucideIcon> = { server: Server, compute: Cpu, personal: Laptop, thin: TabletSmartphone };

/** The role a device has: the one its owner set, else the hub's guess. */
export function roleOf(n: { kind?: DeviceKind | null; effectiveKind?: DeviceKind }): DeviceKind {
  return n.effectiveKind ?? n.kind ?? "personal";
}

/** A device's role icon, muted, 16px. */
export function RoleIcon({ kind, size = 16, className }: { kind: DeviceKind; size?: number; className?: string }) {
  const Icon = KIND_ICON[kind];
  return <Icon size={size} strokeWidth={1.7} className={className ?? "shrink-0 text-muted"} aria-hidden />;
}

/** "· Compute": the muted label after a device's name. */
export function roleLabel(n: { kind?: DeviceKind | null; effectiveKind?: DeviceKind }): string {
  return DEVICE_KINDS[roleOf(n)].label;
}

export interface RoleOption {
  kind: DeviceKind;
  label: string;
  disabled: boolean;
  /** why it can't be picked (a tooltip) */
  reason?: string;
}

/**
 * The four roles a viewer may pick for a device. The device's owner sets Personal, Compute and Thin;
 * Server needs a workspace owner (who may also set any role on any device).
 */
export function roleOptions(n: { mine: boolean }, workspaceOwner: boolean): RoleOption[] {
  const any = n.mine || workspaceOwner;
  return (Object.keys(DEVICE_KINDS) as DeviceKind[]).map((kind) => {
    const ok = kind === "server" ? workspaceOwner : any;
    return { kind, label: DEVICE_KINDS[kind].label, disabled: !ok, reason: ok ? undefined : kind === "server" ? "Only a workspace owner can pick Server." : "Only its owner can change this." };
  });
}
