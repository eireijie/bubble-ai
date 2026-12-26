import { useEffect, useMemo, useState } from "react";
import { useStore } from "./store.ts";
import { useFeature } from "./features.ts";
import { firstRunOpen } from "./onboardingV3.ts";
import { useRoute, type Route } from "./router.ts";
import { useTour } from "./components/tour/tourRun.ts";

export interface DesktopUpdate {
  state: "idle" | "checking" | "current" | "downloading" | "ready" | "unsupported" | "error" | "timed-out";
  detail: string;
  version: string | null;
  current: string;
}

/** The first run's macOS permissions (Windows and Linux report every one as granted). */
export type MacPermission = "accessibility" | "microphone" | "notifications";
export interface MacPermissions {
  platform: string;
  /** this computer's name ("Yug's MacBook") */
  name: string;
  statuses: Record<MacPermission, "granted" | "denied" | "not-determined" | "restricted" | "unknown">;
  /** its screen is on for agents (the app turns it on once they can use it) */
  screenOn: boolean;
}

export interface BuddySettings {
  agentId: string | null;
}

declare global {
  interface Window {
    wispDesktop?: {
      setBadge(n: number): void;
      /** how the window's title bar is drawn: Mac lights over the page's top-left, Windows buttons over its top-right, or the OS frame */
      titleBar?: "inset" | "overlay" | "native";
      setTitleBarColors?(bg: string, fg: string): void;
      /** bring the window back from the menu bar (a clicked notification) */
      focus(): void;
      info(): Promise<DesktopInfo>;
      /** with a claim, this computer becomes that waiting device; without one, a new device */
      connectDevice(claim?: { token: string; name: string }): Promise<void>;
      /** have the app ask, in its own window, to allow commands from Bubble AI on this computer; true once they are (older apps don't have it) */
      allowCommands?(): Promise<boolean>;
      /** save a file into this computer's Downloads; the name it got there, or null (older apps don't have it) */
      saveFile?(name: string, bytes: ArrayBuffer): Promise<string | null>;
      /** open the system's own notifications switch for Bubble AI (System Settings › Notifications › Bubble AI) */
      notifications?: { openSettings(): Promise<void> };
      /** process.platform of the computer the app runs on */
      platform?: string;
      /** the first run's "Let your agents use this Mac": live statuses, and Allow (macOS's prompt, else its System Settings pane) */
      permissions?: {
        status(): Promise<MacPermissions | null>;
        request(id: MacPermission): Promise<"asked" | "opened" | null>;
      };
      /** listening for calls on this Mac itself (voice/native.ts); absent where the app can't */
      listen?: import("./voice/native.ts").ListenBridge;
      /** working in this Mac's apps with an agent (voice/macWork.ts); absent where the app can't */
      work?: import("./voice/macWork.ts").MacBridge;
      /** the computer's own microphone permission for calls (macOS asks once; only System Settings changes it after) */
      microphone?: {
        status(): Promise<string>;
        request(): Promise<boolean>;
        openSettings(): Promise<void>;
      };
      /** the app decides who may; removing happens in its own window, never from a page */
      removal?: {
        available(): Promise<boolean>;
        open(): Promise<void>;
      };
      updates: {
        status(): Promise<DesktopUpdate | null>;
        /** look for a newer Bubble AI now; downloads it when there is one */
        check(): Promise<DesktopUpdate | null>;
        /** install the downloaded update and open Bubble AI again */
        restart(): Promise<void>;
      };
      buddy: {
        agents(agents: { id: string; name: string }[], leadId: string | null): void;
        settings(): Promise<BuddySettings>;
        onSettings(fn: (settings: BuddySettings) => void): () => void;
        onPointer(fn: (point: { x: number; y: number } | null) => void): () => void;
        ignoreMouse(ignore: boolean): void;
        expand(expanded: boolean): void;
        drag(phase: "start" | "move" | "end"): void;
        open(route: string): void;
      };
    };
  }
}

/** Is the person still being set up: on a first-run page, partway through one, or on the tour that follows it? */
export const settingUp = (view: Route["view"], workspaceId: string | undefined, touring: boolean) => touring || view === "welcome" || (!!workspaceId && firstRunOpen(workspaceId));

/**
 * Keep the tray current even when the buddy is turned off. With the Desk buddy feature off, the app hears no
 * agents, so no buddy appears. Nor while someone is being set up: Advanced turns the feature on on its second
 * page, and the bubble would pop up over the rest.
 */
export function useDesktopAgents() {
  const agents = useStore((s) => s.agents);
  const leadId = useStore((s) => s.lead?.lead ?? null);
  const workspaceId = useStore((s) => s.me?.workspace.id);
  const route = useRoute();
  const touring = useTour((s) => !!s.run || s.soon);
  // the first run's end is saved just before it leaves its page, so a new route is when to look again
  const waiting = useMemo(() => settingUp(route.view, workspaceId, touring), [route, workspaceId, touring]);
  const buddy = useFeature("buddy") && !waiting;
  useEffect(() => {
    window.wispDesktop?.buddy.agents(buddy ? agents.map(({ id, name }) => ({ id, name })) : [], buddy ? leadId : null);
  }, [agents, leadId, buddy]);
  useEffect(() => () => window.wispDesktop?.buddy.agents([], null), []);
}

export interface DesktopInfo {
  version: string;
  platform: string;
  /** this computer is connected as a device right now */
  device: boolean;
  /** which device this computer is, or null when it isn't one (older apps leave it out) */
  nodeId?: string | null;
}

/** This computer isn't a device of this Bubble AI: it never was, or someone forgot it. Unknown (not in the app, still loading) is never "missing". */
export function thisComputerMissing(info: DesktopInfo | null, devices: { id: string }[] | null): boolean {
  if (!info || !devices) return false;
  return info.nodeId ? !devices.some((d) => d.id === info.nodeId) : !info.device;
}

/** Add this computer and wait until it's really connected (10 seconds at most), so its page doesn't open on "Offline". What the app says about it then. */
export async function connectThisComputer(desktop: Pick<NonNullable<Window["wispDesktop"]>, "connectDevice" | "info">, claim?: { token: string; name: string }, everyMs = 300): Promise<DesktopInfo | null> {
  await desktop.connectDevice(claim);
  const until = Date.now() + 10_000;
  for (;;) {
    const now = await desktop.info().catch(() => null);
    // no id: it didn't join, or an older app that can't say which device it is
    if (!now?.nodeId || now.device || Date.now() > until) return now;
    await new Promise((r) => setTimeout(r, everyMs));
  }
}

/** undefined: not in the desktop app (or not asked yet); otherwise what the Bubble AI app says about this computer. */
export function useDesktopInfo(): { inDesktop: boolean; info: DesktopInfo | null; connect: (claim?: { token: string; name: string }) => Promise<DesktopInfo | null> } {
  const desktop = typeof window !== "undefined" ? window.wispDesktop : undefined;
  const [info, setInfo] = useState<DesktopInfo | null>(null);
  useEffect(() => {
    if (!desktop) return;
    let live = true;
    const read = () => desktop.info().then((i) => live && setInfo(i)).catch(() => {});
    read();
    const t = setInterval(read, 3000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [desktop]);
  /** with a claim, this computer becomes that waiting device instead of adding another */
  const connect = async (claim?: { token: string; name: string }) => {
    const now = desktop ? await connectThisComputer(desktop, claim) : null;
    if (now) setInfo(now);
    return now;
  };
  return { inDesktop: !!desktop, info, connect };
}

/** "rgb(r, g, b)" → "#rrggbb" (null for anything else, like a transparent colour). */
export function hexColor(css: string): string | null {
  const m = /^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/.exec(css.trim());
  if (!m || (m[4] !== undefined && Number(m[4]) < 1)) return null;
  return "#" + [m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, "0")).join("");
}

/**
 * In the desktop app there's no grey title bar: the page says how the window draws its buttons
 * (`data-titlebar` on <html>, which the CSS makes room for), and on Windows keeps the buttons the
 * colour of the page as the theme changes.
 */
export function applyTitleBar() {
  const desktop = typeof window !== "undefined" ? window.wispDesktop : undefined;
  const kind = desktop?.titleBar;
  if (!kind || kind === "native") return;
  const root = document.documentElement;
  root.dataset.titlebar = kind;
  if (kind !== "overlay" || !desktop.setTitleBarColors) return;
  const send = () => {
    const page = getComputedStyle(document.body);
    const bg = hexColor(page.backgroundColor);
    const fg = hexColor(page.color);
    if (bg && fg) desktop.setTitleBarColors?.(bg, fg);
  };
  new MutationObserver(send).observe(root, { attributes: true, attributeFilter: ["data-mode", "data-theme"] });
  send();
}
