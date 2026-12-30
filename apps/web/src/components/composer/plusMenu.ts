/**
 * The + menu's rows: which are in it, what each does here or in a few words why it can't, and the
 * keys that do it in the desktop app. Pure, so every platform and bridge can be checked without one.
 */
import { teamOf, type Agent, type Channel } from "@bubble-ai/core";

export type PlusId = "photos" | "attach" | "point" | "teach" | "share" | "computer" | "live" | "device" | "mention";

/** The seven rows, in this order. `letter` and `shift`: its keys, with ⌘ on a Mac and Ctrl elsewhere. */
export const PLUS_ITEMS: { id: PlusId; label: string; letter?: string; shift?: boolean }[] = [
  { id: "attach", label: "Attach files", letter: "u" },
  { id: "point", label: "Point and Chat" },
  { id: "teach", label: "Teach a task", letter: "t", shift: true },
  { id: "share", label: "Share my screen", letter: "s", shift: true },
  { id: "computer", label: "Open agent computer", letter: "c", shift: true },
  { id: "live", label: "Start live session", letter: "l", shift: true },
  { id: "device", label: "Connect a device" },
];
export const LABELS = Object.fromEntries([...PLUS_ITEMS, { id: "photos", label: "Photos" }, { id: "mention", label: "Mention an agent" }].map((i) => [i.id, i.label])) as Record<PlusId, string>;

/** What the desktop app says it can do here; null in a browser. */
export interface Desktop {
  platform: string;
  mac: boolean;
  point: boolean;
  live: boolean;
  work: boolean;
}

export function desktopOf(bridge: Window["wispDesktop"], userAgent: string): Desktop | null {
  if (!bridge) return null;
  const platform = bridge.platform ?? (/Mac/i.test(userAgent) ? "darwin" : /Win/i.test(userAgent) ? "win32" : "linux");
  return { platform, mac: platform === "darwin", point: !!bridge.point, live: !!bridge.live, work: !!bridge.work };
}

/** Who the menu's actions are for: your chat's agent, else a team's lead, else the only agent there is. */
export function chatAgent(channel: (Pick<Channel, "id" | "workspaceId" | "name" | "kind" | "archivedAt" | "settings"> & { agentIds?: string[] }) | undefined, agents: Agent[], agentId?: string): Agent | undefined {
  const id = agentId ?? (!channel ? undefined : channel.kind === "dm" ? channel.name.split(":").pop() : (teamOf(channel)?.leadId ?? (channel.agentIds?.length === 1 ? channel.agentIds[0] : undefined)));
  return id ? agents.find((a) => a.id === id) : undefined;
}

export interface PlusContext {
  desktop: Desktop | null;
  /** a small chat of the desktop app: teaching, with its dialogs, is the main window's */
  compact?: boolean;
  /** a phone's browser: no Mac to point at */
  phone: boolean;
  /** a team's chat, where an agent can be mentioned */
  team: boolean;
  guest: boolean;
  /** there's one agent these are for */
  agent: boolean;
  /** that agent's computer, and whether you can use it now */
  computer: { kind: string; usable: boolean } | null;
  /** nine things are pointed at already */
  full: boolean;
  /** why the Mac app can't share this screen now, in its words ("" when it gives none); null when it can */
  liveWhy: string | null;
  /** Point and Chat's keys on this computer, as the app has them; none while it's asked */
  pointKeys?: string;
}

/** The rows there are here: a phone's are Photos and what it can do; a team's adds Mention after a line. */
export function rowsFor(c: Pick<PlusContext, "phone" | "team">): (PlusId | "line")[] {
  const rows: (PlusId | "line")[] = c.phone ? ["photos", "attach", "teach", "computer", "device"] : PLUS_ITEMS.map((i) => i.id);
  return c.team ? [...rows, "line", "mention"] : rows;
}

export type PlusStep = "photos" | "attach" | "point" | "teach" | "share" | "watch" | "live" | "work-page" | "device" | "mention";
export type PlusPlan = { step: PlusStep } | { off: string };

/** Why the Mac app's own things aren't here. */
const elsewhere = (d: Desktop | null) => (!d ? "In the Mac app" : d.platform === "linux" ? "Not on Linux yet" : d.platform === "win32" ? "Not on Windows yet" : "Update Bubble AI");
const ONE_AGENT = "One agent at a time";

export function planFor(id: PlusId, c: PlusContext): PlusPlan {
  const off = (why: string) => ({ off: why });
  // anyone may attach, mention and point (guests can write); the rest asks an agent or a device for something
  if (id === "photos" || id === "attach" || id === "mention") return { step: id };
  if (id === "point") return !c.desktop?.point ? off(c.desktop ? "Update Bubble AI" : "In the desktop app") : c.full ? off("Up to 9") : { step: "point" };
  if (c.guest) return off("Members only");
  if (id === "device") return { step: "device" };
  if (id === "computer") return !c.agent ? off(ONE_AGENT) : !c.computer ? off("No computer yet") : { step: "watch" };
  // whatever keeps it from starting is said by startTeaching itself, with what to do instead
  if (id === "teach") return c.compact ? off("In the main window") : c.agent ? { step: "teach" } : off(ONE_AGENT);
  const able = id === "share" ? c.desktop?.live : c.desktop?.live || c.desktop?.work;
  if (!able) return off(elsewhere(c.desktop));
  if (c.desktop!.live && c.liveWhy !== null) return off(c.liveWhy || "Not available here");
  if (!c.agent) return off(ONE_AGENT);
  return { step: id === "share" ? "share" : c.desktop!.live ? "live" : "work-page" };
}

/** Where a task is shown from here: this Mac, in its app; else the agent's own computer, when it has one or there's no Mac to open the app on. */
export function teachWhere(c: Pick<PlusContext, "desktop" | "phone" | "computer">): "mine" | "computer" {
  if (c.desktop?.mac) return "mine";
  return (c.computer && c.computer.kind !== "device") || c.desktop || c.phone ? "computer" : "mine";
}

/** The keys shown on the right of a row; none in a browser, where they don't work. */
export function keysFor(id: PlusId, desktop: Desktop | null, pointKeys = ""): string {
  if (!desktop) return "";
  // Point and Chat's work everywhere on the computer and may be others than the usual (another app can hold those)
  if (id === "point") return pointKeys;
  const item = PLUS_ITEMS.find((i) => i.id === id);
  if (!item?.letter) return "";
  const letter = item.letter.toUpperCase();
  return desktop.mac ? `${item.shift ? "⇧" : ""}⌘${letter}` : `Ctrl+${item.shift ? "Shift+" : ""}${letter}`;
}

/** The row these keys are, or null. */
export function shortcutOf(e: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey" | "repeat">, mac: boolean): PlusId | null {
  if (e.repeat || e.altKey || !(mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey)) return null;
  // the letter on the key, else (a keyboard without Latin letters) the key's place
  const letter = /^[a-z]$/i.test(e.key) ? e.key.toLowerCase() : e.code.replace(/^Key/, "").toLowerCase();
  return PLUS_ITEMS.find((i) => i.letter === letter && !!i.shift === e.shiftKey)?.id ?? null;
}
