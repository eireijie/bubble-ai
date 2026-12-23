import { useEffect, useState } from "react";
import { useStore } from "./store.ts";
import { useFeature } from "./features.ts";
// the light modules behind ui.tsx's agentColor: this file loads before any window exists (tests, the buddy)
import { defaultAppearance } from "@bubble-ai/core/src/appearance.ts";
import { familyColor } from "./ghostFamily.ts";

export interface DesktopUpdate {
  state: "idle" | "checking" | "current" | "downloading" | "ready" | "unsupported" | "error" | "timed-out";
  detail: string;
  version: string | null;
  current: string;
}

/** The first run's macOS permissions (Windows and Linux report every one as granted). */
export type MacPermission = "screen" | "accessibility" | "microphone" | "notifications";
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

/** This computer, as the desktop app sees it: everything its menu bar icon used to hold. */
export interface DesktopSettingsState {
  platform: string;
  server: {
    /** "Server running on this computer", "Joined home:4747"… */
    status: string;
    mode: "local" | "remote" | null;
    /** where other computers join a server running here */
    addresses: string[];
    /** a cloud server that was made but didn't finish setting up */
    pendingCloud: boolean;
  };
  device: {
    status: string;
    on: boolean;
    waiting: boolean;
    /** run by `bubble-ai service install node`: only the service turns it off */
    service: boolean;
    canConnect: boolean;
    isDevice: boolean;
    shareScreen: boolean;
    screenCode: boolean;
    paused: boolean;
  };
  updates: { auto: boolean };
  bubble: {
    /** the Desk buddy item is added (the page sends the app its agents) */
    available: boolean;
    shown: boolean;
    /** whose bubble; null is the lead (or first) agent */
    agentId: string | null;
    agents: { id: string; name: string }[];
    /** null where it can't (only a Mac floats it over full-screen apps) */
    overFullscreen: boolean | null;
  };
}

export type DesktopSettingsAction =
  | ["copyAddress", string]
  | ["connectDevice"]
  | ["disconnectDevice"]
  | ["shareScreen", boolean]
  | ["screenCode"]
  | ["paused", boolean]
  | ["pendingCloud"]
  | ["anotherServer"]
  | ["autoUpdate", boolean]
  | ["showLogs"]
  | ["bubbleShown", boolean]
  | ["bubbleAgent", string | null]
  | ["bubbleOverFullscreen", boolean];

declare global {
  interface Window {
    wispDesktop?: {
      setBadge(n: number): void;
      /** how the window's title bar is drawn: Mac lights over the page's top-left, Windows buttons over its top-right, or the OS frame */
      titleBar?: "inset" | "overlay" | "native";
      setTitleBarColors?(bg: string, fg: string): void;
      /** bring the window back from the menu bar (a clicked notification) */
      focus(): void;
      info(): Promise<{ version: string; platform: string; device: boolean }>;
      /** with a claim, this computer becomes that waiting device; without one, a new device */
      connectDevice(claim?: { token: string; name: string }): Promise<void>;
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
      /** this computer's switches that once lived only in the menu bar icon (older apps don't have it) */
      settings?: {
        state(): Promise<DesktopSettingsState | null>;
        act(...action: DesktopSettingsAction): Promise<DesktopSettingsState | null>;
        /** whether someone is signed in here (older apps don't have it) */
        signedIn?(on: boolean): void;
        /** how the workspace's load is going (older apps don't have it) */
        workspace?(state: "loading" | "ready" | "failed"): void;
        /** open the app's own This computer window (older apps don't have it) */
        openThisComputer?(): void;
      };
      updates: {
        status(): Promise<DesktopUpdate | null>;
        /** look for a newer Bubble AI now; downloads it when there is one */
        check(): Promise<DesktopUpdate | null>;
        /** install the downloaded update and open Bubble AI again */
        restart(): Promise<void>;
      };
      /** a chat the launcher (menu bar icon, desktop bubble, Point and Chat) asked the window to open (older apps don't have it) */
      launcher?: {
        take(): Promise<LaunchRequest | null>;
        onPending(fn: () => void): () => void;
      };
      /** small single-chat windows (older apps don't have them) */
      chatWindow?: {
        /** this page is a compact single-chat window */
        compact: boolean;
        /** Pop out: this chat in a window of its own */
        open(channelId: string): Promise<boolean>;
        /** what this window was opened for (an agent, files, a call), once; and whether it stays on top */
        take(): Promise<{ request: LaunchRequest | null; pinned: boolean } | null>;
        onPending(fn: () => void): () => void;
        /** the chat (and agent) this window shows, so opening it again finds this window */
        identify(ids: { channelId: string; agentId: string | null }): void;
        /** keep it above other apps; answers with what it is now */
        pin(on: boolean): Promise<boolean | null>;
        /** this chat in the main window, with the replies its composers had picked (older apps ignore them); this one closes */
        expand(route: string, handoff?: { replies: HandedReply[] }): void;
        close(): void;
      };
      buddy: {
        /** every agent, for the launcher's list; `on`: the Desk buddy item is added, so the bubble may show */
        agents(agents: { id: string; name: string; color?: string }[], leadId: string | null, on?: boolean): void;
        /** the launcher menu, at the cursor (older apps don't have it) */
        menu?(): void;
        /** files dropped on the bubble (older apps don't have it) */
        drop?(files: { name: string; type: string; bytes: ArrayBuffer }[]): void;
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

/** This page is a compact single-chat window of the desktop app (no sidebar, its own slim header). */
export function isCompactWindow(): boolean {
  return typeof window !== "undefined" && !!window.wispDesktop?.chatWindow?.compact;
}

/** A chat the desktop app's launcher asked for: an agent's, or one chat; maybe a call; maybe with files attached. */
export interface LaunchRequest {
  agentId: string | null;
  channelId: string | null;
  call: boolean;
  files: { name: string; type: string; data: Uint8Array }[];
  /** Expand from a compact window: the exact place in the chat (a thread, a message) to open */
  route?: string | null;
  /** Expand from a compact window: the reply each of that chat's composers had picked */
  replies?: HandedReply[];
}

/** A reply picked in one window's composer (top of the chat, or a thread), handed to another. */
export interface HandedReply {
  threadId: string | null;
  replyTo: { id: string; name: string; snippet: string };
}

/**
 * Keep the launcher's agent list current (the menu bar icon and the desktop bubble list every agent,
 * each in its colour). The bubble itself only shows while the Desk buddy item is added.
 */
export function useDesktopAgents(on = true) {
  const agents = useStore((s) => s.agents);
  const leadId = useStore((s) => s.lead?.lead ?? null);
  const buddy = useFeature("buddy");
  useEffect(() => {
    if (!on) return;
    window.wispDesktop?.buddy.agents(
      agents.map((a) => ({ id: a.id, name: a.name, color: familyColor(a.settings?.appearance ?? defaultAppearance(a.handle ?? a.name), a.handle ?? a.name) })),
      leadId,
      buddy,
    );
  }, [agents, leadId, buddy, on]);
  useEffect(() => (on ? () => window.wispDesktop?.buddy.agents([], null, false) : undefined), [on]);
}

export type DesktopInfo = { version: string; platform: string; device: boolean };

/** undefined: not in the desktop app (or not asked yet); otherwise what the Bubble AI app says about this computer. */
export function useDesktopInfo(): { inDesktop: boolean; info: DesktopInfo | null; connect: (claim?: { token: string; name: string }) => Promise<void> } {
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
    await desktop?.connectDevice(claim);
    await desktop?.info().then(setInfo).catch(() => {});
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
