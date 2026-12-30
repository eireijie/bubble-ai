import { useEffect, useMemo, useState } from "react";
import { useStore } from "./store.ts";
import { useFeature } from "./features.ts";
import { firstRunOpen } from "./onboardingV3.ts";
import { useRoute, type Route } from "./router.ts";
import { useTour } from "./components/tour/tourRun.ts";
// the light modules behind ui.tsx's agentColor: this file loads before any window exists (tests, the buddy)
import { defaultAppearance } from "@bubble-ai/core/src/appearance.ts";
import { familyColor } from "./ghostFamily.ts";
import type { CallPhase } from "./voice/call.ts";
import type { ScreenPick } from "@bubble-ai/core/src/screen.ts";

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
  /** this computer's name ("Mia's MacBook") */
  name: string;
  statuses: Record<MacPermission, "granted" | "denied" | "not-determined" | "restricted" | "unknown">;
  /** its screen is on for agents (the app turns it on once they can use it) */
  screenOn: boolean;
}

/** How the desktop bubble sits, as the app says it. Apps before December 2026 send only the agent. */
export interface BuddySettings {
  agentId: string | null;
  /** how wide the bubble is, px */
  size?: BubbleSize;
  /** 0.4 to 1: how much of it you see while nothing is going on */
  opacity?: number;
  /** slides partly past the screen's edge after a while unused */
  tuck?: boolean;
  /** the side of the screen it rests on */
  side?: "left" | "right";
  /** which way its window grows for a message: up, or down when it sits near the top */
  grow?: "up" | "down";
  /** false: a small chat in use sits where a message would open */
  room?: boolean;
}
export const BUBBLE_SIZES = [40, 56, 72] as const;
export type BubbleSize = (typeof BUBBLE_SIZES)[number];

/** The voice call, as the main window's page tells the bubble and the small chats. */
export interface CompanionCall {
  agentId: string;
  channelId: string;
  phase: CallPhase;
  /** how loud whoever talks is, 0 to 1 */
  level: number;
  /** what it's saying or doing, or what's wrong, in one line */
  line: string;
  muted: boolean;
  /** when it was picked up (ms), or null while it connects */
  startedAt: number | null;
}
/** What's going on that only the app knows (apps/desktop/src/companion.cjs). */
export interface CompanionSignal {
  /** an agent sees this computer's screen */
  watching: boolean;
  /** an agent may act on this computer */
  acting: boolean;
  /** a task is being taught here */
  recording: boolean;
  /** agents are paused on this computer */
  paused: boolean;
  /** a screen is shared with an agent, and on pause (older apps don't say) */
  sessionPaused?: boolean;
  /** this computer's microphone is open, waiting for "Hey Bubble" (older apps don't say) */
  listening?: boolean;
  call: CompanionCall | null;
}

export type ShortcutName = "point" | "chat" | "live" | "stop";
/** One of the keys that work everywhere on this computer. */
export interface DesktopShortcut {
  name: ShortcutName;
  /** as people read them ("⌥Space", "Alt+Space"); null: none set */
  keys: string | null;
  /** why they don't work, in a few words ("Another app uses these keys") */
  problem: string | null;
  /** they work, but aren't the usual ones: who has those ("⌥Space is used by another app") */
  note?: string | null;
  /** Stop always has keys on a Mac */
  clearable: boolean;
}

/** An app Bubble AI never looks at on this computer. */
export interface PrivateApp {
  id: string;
  name: string;
  /** its real icon, as a data: address */
  icon: string | null;
}

/** An app an agent may always use here, because its person said so on the app's own question. */
export interface AlwaysAllowed {
  id: string;
  agent: string;
  app: string;
  icon: string | null;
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
    paused: boolean;
  };
  updates: { auto: boolean };
  bubble: {
    /** there's an agent to show (someone is signed in) */
    available: boolean;
    shown: boolean;
    /** whose bubble; null is the lead (or first) agent */
    agentId: string | null;
    agents: { id: string; name: string }[];
    /** null where it can't (only a Mac floats it over full-screen apps) */
    overFullscreen: boolean | null;
    /** the rest is missing in apps before December 2026 */
    size?: BubbleSize;
    opacity?: number;
    tuck?: boolean;
  };
  /** starting a call by saying "Hey Bubble" (apps/desktop/src/wake.cjs); older apps don't have it */
  heyBubble?: {
    on: boolean;
    /** false where this computer can't at all; `problem` says why */
    can: boolean;
    /** the microphone is open for it now */
    listening: boolean;
    /** also while other apps play sound */
    overSound: boolean;
    /** why it doesn't work, in a few words */
    problem: string | null;
    /** why it isn't listening just now */
    note: string | null;
    /** a click leads to the System Settings pane that puts `problem` right */
    fix: boolean;
  };
  shortcuts?: {
    list: DesktopShortcut[];
    /** the one whose new keys the app waits for */
    recording: ShortcutName | null;
  };
  privacy?: {
    /** apps never seen, by name; null where Bubble AI can't look into apps (only a Mac) */
    apps: PrivateApp[] | null;
    pictures: "send" | "words";
    /** apps an agent always may use: taken back here, given only on the app's own question */
    allowed: AlwaysAllowed[];
  };
}

export type DesktopSettingsAction =
  | ["copyAddress", string]
  | ["connectDevice"]
  | ["disconnectDevice"]
  | ["paused", boolean]
  | ["pendingCloud"]
  | ["anotherServer"]
  | ["autoUpdate", boolean]
  | ["showLogs"]
  | ["bubbleShown", boolean]
  | ["bubbleAgent", string | null]
  | ["bubbleOverFullscreen", boolean]
  | ["bubbleSize", BubbleSize]
  | ["bubbleOpacity", number]
  | ["bubbleTuck", boolean]
  /** on is asked by the app itself, in its own window */
  | ["heyBubble", boolean]
  /** on is asked by the app itself too */
  | ["heyBubbleOverSound", boolean]
  | ["fixHeyBubble"]
  /** the app waits for the next keys pressed in its window and sets them; null stops waiting */
  | ["recordShortcut", ShortcutName | null]
  /** look again whether other apps still hold keys that didn't work */
  | ["checkShortcuts"]
  /** the computer's own app chooser */
  | ["addPrivateApp"]
  /** this one and "send" are asked again by the app itself, in its own window */
  | ["removePrivateApp", string]
  | ["pictures", "send" | "words"]
  | ["removeAllowed", string]
  /** the list of what Bubble AI saw and did, in the app's own window: this page never gets it */
  | ["openSeen"];

declare global {
  interface Window {
    wispDesktop?: {
      setBadge(n: number): void;
      /** how the window's title bar is drawn: Mac lights over the page's top-left, Windows buttons over its top-right, or the OS frame */
      titleBar?: "inset" | "overlay" | "native";
      setTitleBarColors?(bg: string, fg: string): void;
      /** bring the window back from the menu bar (a clicked notification) */
      focus(): void;
      /** whether this window can be seen, now and each time that changes: not while it's closed to the menu bar, hidden, minimised, or the computer is locked (older apps don't say). `covered`: it's none of those, but another app's window covers it whole, or it's on another desktop (older apps never say) */
      onShown?(fn: (shown: boolean, covered?: boolean) => void): () => void;
      info(): Promise<DesktopInfo>;
      /** with a claim, this computer becomes that waiting device; without one, a new device */
      connectDevice(claim?: { token: string; name: string }): Promise<void>;
      /** this computer as a device of the open Bubble AI: pausing it and full access, asked in the app's own window (older apps don't have it) */
      thisDevice?: import("./thisComputer.ts").ThisComputer;
      /** have the app ask, in its own window, to allow commands from Bubble AI on this computer; true once they are (older apps don't have it) */
      allowCommands?(): Promise<boolean>;
      /** forgot password: the app checks it's them, where the server runs. A code to choose a new one with, their no, or null when the server is somewhere else */
      resetPassword?(): Promise<{ code: string } | { declined: true } | null>;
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
      /** sharing this screen with an agent, with or without a call (voice/macWork.ts); older apps don't have it */
      live?: import("./voice/macWork.ts").LiveBridge;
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
        /** something in it changed (older apps don't say) */
        onChange?(fn: () => void): () => void;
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
      /** Point and Chat: point at this computer's screen. Answers once pointing is over: true when something was picked (it arrives as a launch with `picks`), false when it was cancelled or couldn't start (older apps don't have it) */
      point?: {
        start(options: { channelId?: string; agentId?: string; /** which of the chat's message boxes asked: a thread's, or a new session's */ threadId?: string | "new"; /** the number the first new pick gets, when the message has some already */ next?: number }): Promise<boolean>;
        /** the picks in the message box beside them now, so the numbers still on the screen match it */
        marks?(picks: { id: string; n: number }[]): void;
        /** the message went out with these: what's left on the screen goes, and only these can be marked for the person later */
        sent?(picks: { id: string; n: number }[], agentId?: string): void;
        /** a pick as it is now, once the person says so in the app's own menu: false when they didn't, null when it isn't there any more */
        refresh?(id: string): Promise<{ pick: Partial<ScreenPick>; image?: Uint8Array; around?: Uint8Array } | false | null>;
        /** the message box in use here that holds something pointed at already, which the Point and Chat keys then add to; null: none */
        holding?(box: { channelId: string; agentId?: string; threadId?: string | "new"; next: number } | null): void;
      };
      /** "Ask Bubble" in another app's menu: the files it was chosen for. Only named to this page (LaunchRequest.asked) and read by the app when they're sent, right after a real click or key here: false without one, null for a file that can't be read any more */
      asked?: { files(ids: string[]): Promise<({ name: string; type: string; data: Uint8Array } | null)[] | false> };
      /** teaching a task on this computer's own screen; older apps don't have it, and one that can't here says why */
      teach?: import("./taught/bridge.ts").TeachBridge;
      /** a chat the launcher (menu bar icon, desktop bubble, Point and Chat) asked the window to open (older apps don't have it) */
      launcher?: {
        take(): Promise<LaunchRequest | null>;
        onPending(fn: () => void): () => void;
      };
      /** small single-chat windows (older apps don't have them) */
      chatWindow?: {
        /** this page is a compact single-chat window */
        compact: boolean;
        /** it opened as only the message box, beside what was pointed at (a Mac) */
        box?: boolean;
        /** the message box is ready, or changed size: how tall it is. The window shows with the first of these */
        fit?(height: number): void;
        /** the message went out: this window becomes the small chat, where the answer comes */
        unbox?(): void;
        /** a message or a file is on its way from this window, so closing it waits; `failed`: it didn't go, and the window comes back */
        busy?(on: boolean, failed?: boolean): void;
        /** Pop out: this chat in a window of its own, at this place in it (a thread, a new session) */
        open(channelId: string, route?: string, /** what was pointed at in it and not sent, which goes along (older apps ignore it) */ handoff?: { picks: HandedPicks[] }): Promise<boolean>;
        /** from a small chat: a call with this chat, in the main window's page, which holds the microphone */
        call?(channelId: string): void;
        /** what this window was opened for (an agent, files, a call), once; and whether it stays on top */
        take(): Promise<{ request: LaunchRequest | null; pinned: boolean } | null>;
        onPending(fn: () => void): () => void;
        /** the chat (and agent) this window shows, so opening it again finds this window */
        identify(ids: { channelId: string; agentId: string | null }): void;
        /** keep it above other apps; answers with what it is now */
        pin(on: boolean): Promise<boolean | null>;
        /** this chat in the main window, with the replies its composers had picked and what was pointed at and not sent (older apps ignore them); this one closes */
        expand(route: string, handoff?: { replies: HandedReply[]; picks?: HandedPicks[] }): void;
        /** any other address of Bubble AI, in the main window; this one stays open */
        openRoute?(route: string): void;
        close(): void;
      };
      /** an agent's computer in a small window of its own, over other apps (older apps don't have it) */
      computerWindow?: {
        /** this page is that window */
        floating: boolean;
        /** open it, or bring it back, for this computer: only right after a click or key here. Whether it did */
        open(who: { computerId: string; agentId: string | null }): Promise<boolean>;
        /** the rest is asked by the window itself */
        close(): void;
        /** one of Bubble AI's own addresses, in the main window; this one stays */
        openRoute(route: string): void;
        /** what was pointed at in it, for the small chat with that agent */
        ask(request: { agentId: string | null; picks: PickedThing[]; text?: string }): Promise<boolean>;
        /** its bar shows, or not: what's under it is see-through then */
        bar(shown: boolean): void;
        /** pressing on its bar's words and moving: the app follows the pointer itself */
        drag(phase: "start" | "move" | "end"): void;
        /** whether the pointer is over the window, now and each time that changes: a Mac doesn't tell a page without the keyboard */
        onPointer(fn: (over: boolean) => void): () => void;
      };
      /** the bubble everywhere: what's going on, and the call (older apps don't have it) */
      companion?: {
        state(): Promise<CompanionSignal | null>;
        onSignal(fn: (signal: CompanionSignal) => void): () => void;
        /** the main window's page: how the call stands now, or null */
        call(call: CompanionCall | null): void;
        /** start a call in the main window's page, which holds the microphone; the window stays where it is */
        talk(who: { agentId?: string | null; channelId?: string | null }): void;
        /** mute or hang up the call from another window */
        command(type: "mute" | "end"): void;
        /** the main window's page: do it */
        onCommand(fn: (type: "mute" | "end") => void): () => void;
      };
      buddy: {
        /** every agent, for the launcher's list; `on`: the Desk buddy item is added, which shows the bubble unless it was hidden; `computerId`: its computer, when that has a screen to watch */
        agents(agents: { id: string; name: string; color?: string; computerId?: string }[], leadId: string | null, on?: boolean): void;
        /** the launcher menu, at the cursor (older apps don't have it) */
        menu?(): void;
        /** a click: the app starts Point and Chat, or opens its agent's small chat or puts it away; `asks`: that agent needs an answer, so always the chat (older apps don't have it) */
        chat?(asks?: boolean): void;
        /** this page knows sizes and sides; older pages get the room they were drawn for */
        ready?(): void;
        /** which way the cursor is from the bubble, −1 to 1 each way (right and up), while it watches or records */
        onToward?(fn: (toward: [number, number]) => void): () => void;
        /** files dropped on the bubble (older apps don't have it) */
        drop?(files: { name: string; type: string; bytes: ArrayBuffer }[]): void;
        settings(): Promise<BuddySettings>;
        onSettings(fn: (settings: BuddySettings) => void): () => void;
        onPointer(fn: (point: { x: number; y: number } | null) => void): () => void;
        ignoreMouse(ignore: boolean): void;
        expand(expanded: boolean): void;
        /** `still`: reduced motion, so it doesn't glide to the edge */
        drag(phase: "start" | "move" | "end", still?: boolean): void;
        open(route: string): void;
      };
    };
  }
}

/** Is the person still being set up: on a first-run page, partway through one, or on the tour that follows it? */
export const settingUp = (view: Route["view"], workspaceId: string | undefined, touring: boolean) => touring || view === "welcome" || (!!workspaceId && firstRunOpen(workspaceId));

/** settingUp for the person here, now. */
export function useSettingUp(): boolean {
  const workspaceId = useStore((s) => s.me?.workspace.id);
  const route = useRoute();
  const touring = useTour((s) => !!s.run || s.soon);
  // the first run's end is saved just before it leaves its page, so a new route is when to look again
  return useMemo(() => settingUp(route.view, workspaceId, touring), [route, workspaceId, touring]);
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
  /** what was pointed at on this computer's screen, for the chat's message box */
  picks?: PickedThing[];
  /** which of the chat's message boxes the picks (and `text`) are for: a thread's, a new session's, or its own */
  threadId?: string | "new" | null;
  /** files "Ask Bubble" was chosen for in another app: still on this computer, for that same message box */
  asked?: AskedFile[];
  /** what they began to type when they were done pointing */
  text?: string;
  /** `text` goes on from the last words handed over, maybe inside a word: no space between them */
  follows?: boolean;
  /** pointed at from a live session's bar while a call is on in that chat: it goes with what's said next there */
  said?: boolean;
  /** Expand from a compact window: the exact place in the chat (a thread, a message) to open */
  route?: string | null;
  /** Expand from a compact window: the reply each of that chat's composers had picked */
  replies?: HandedReply[];
  /** Expand from a compact window: what was pointed at, for each of that chat's message boxes */
  handed?: HandedPicks[];
}

/** A file "Ask Bubble" was chosen for: only what it's called and how big it is, until the message is sent. */
export interface AskedFile {
  id: string;
  name: string;
  size: number;
}

/** One thing pointed at, before it's uploaded: what it is, and JPEG pictures of it and of what's around it (none when its person keeps pictures on their computer). */
export interface PickedThing {
  pick: ScreenPick;
  image?: Uint8Array;
  around?: Uint8Array;
}

/** What one message box held of a screen, handed to another window's: it's in no storage and on no server until it's sent. */
export interface HandedPicks {
  threadId: string | "new" | null;
  picks: PickedThing[];
  /** the words and files that were with them there */
  text?: string;
  files?: { id: string; name: string; size?: number }[];
  /** files that wait on this computer until it's sent */
  asked?: AskedFile[];
}

/** A reply picked in one window's composer (top of the chat, or a thread), handed to another. */
export interface HandedReply {
  threadId: string | null;
  replyTo: { id: string; name: string; snippet: string };
}

/**
 * Keep the launcher's agent list current (the menu bar icon and the desktop bubble list every agent,
 * each in its colour). The Desk buddy item shows the bubble; without it, a switch in Settings or the launcher does.
 * While someone is being set up (`waiting`) the app hears no agents, so no bubble appears: Advanced turns the
 * Desk buddy on on its second page, and it would pop up over the rest.
 */
export function useDesktopAgents(on = true, waiting = false) {
  const agents = useStore((s) => s.agents);
  const leadId = useStore((s) => s.lead?.lead ?? null);
  const buddy = useFeature("buddy");
  // computers with a screen, for the bubble's "Watch <name>’s Computer"; as words, so a computer's every move doesn't send everyone again
  const screens = useStore((s) => s.computers?.filter((c) => c.kind !== "device").map((c) => c.id).join(" ") ?? "");
  useEffect(() => {
    if (!on) return;
    // older apps (no menu) float a bubble whenever anyone is sent to them: send nobody until the item is added
    const known = !waiting && (buddy || !!window.wispDesktop?.buddy.menu);
    const watchable = new Set(screens.split(" "));
    window.wispDesktop?.buddy.agents(
      known ? agents.map((a) => ({ id: a.id, name: a.name, color: familyColor(a.settings?.appearance ?? defaultAppearance(a.handle ?? a.name), a.handle ?? a.name), ...(a.computerId && watchable.has(a.computerId) ? { computerId: a.computerId } : {}) })) : [],
      known ? leadId : null,
      !waiting && buddy,
    );
  }, [agents, leadId, buddy, screens, on, waiting]);
  useEffect(() => (on ? () => window.wispDesktop?.buddy.agents([], null, false) : undefined), [on]);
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
