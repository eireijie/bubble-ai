import type { GhostAppearance, MacAnswer } from "@bubble-ai/core";
import { api, observeEvents } from "../api.ts";
import type { GhostMood } from "../components/Ghost.tsx";
import { useLive } from "./live.ts";

/** What the desktop app offers for working in this Mac's apps (apps/desktop/src/work.cjs). Absent anywhere else. */
export interface MacBridge {
  status(): Promise<{ accessibility: boolean; screen: boolean } | null>;
  requestAccess(): Promise<boolean | null>;
  /** `declined`: they said not now to the Mac app's own question (it asks when they had just pressed Stop) */
  start(o: { agentName: string }): Promise<{ id: number } | { declined: true } | null>;
  act(id: number, request: unknown): Promise<MacAnswer | null>;
  stop(id: number): Promise<{ apps: string[] }>;
  show(state: BarState): void;
  onCommand(fn: (c: BarCommand) => void): () => void;
  onOver(fn: (o: { id: number; apps: string[]; why?: string }) => void): () => void;
}
/** The call as the strip at the top shows it (on your Mac, work-bar.html: who and where are the Mac app's own words). */
export interface BarLook {
  name: string;
  handle: string;
  look: GhostAppearance;
  mood: GhostMood;
  talking: boolean;
  /** what you said, and what it says or is doing */
  said: string;
  line: string;
  muted: boolean;
  ready: boolean;
  /** you can type into it (even when it can't hear you) */
  types: boolean;
  offline: boolean;
  level: number;
}
/** What the strip over your Mac is sent. */
export interface BarState {
  bar: BarLook;
  ask: { id: string; summary: string; plain: boolean; spoken: boolean } | null;
}
export type BarCommand = { type: "mute" } | { type: "say"; text: string } | { type: "answer"; id: string; yes: boolean } | { type: "stop" } | { type: "own" } | { type: "open" };

export const macBridge = (): MacBridge | undefined => (typeof window === "undefined" ? undefined : window.wispDesktop?.work);

/** "Still here", well inside the minute after which the hub calls it over. */
const STILL_MS = 20_000;

/**
 * One piece of work on this Mac: tells the hub it's ready, hands each step the agent asks for to the
 * Mac app, and sends back what came of it. The Mac app decides what is allowed; this only carries.
 */
export async function startMacWork(o: { agentId: string; agentName: string; channelId: string; onOver(why?: string): void }, bridge = macBridge(), deps = { api, observe: observeEvents }): Promise<{ stop(): void } | { problem: string } | { declined: true }> {
  if (!bridge) return { problem: "Open Bubble AI's Mac app to work on this Mac." };
  // the hub first: nothing on this Mac opens for an agent that can't use it
  let workId: string;
  try {
    workId = (await deps.api<{ id: string }>("POST", "/api/work/mac", { agentId: o.agentId, channelId: o.channelId })).id;
  } catch (e) {
    return { problem: (e as Error).message };
  }
  const end = (apps: string[]) => void deps.api("POST", `/api/work/mac/${workId}/end`, { apps }).catch(() => {});
  const mac = await bridge.start({ agentName: o.agentName }).catch(() => null);
  if (!mac) { end([]); return { problem: "Click Bubble AI's window, then try again." }; }
  if ("declined" in mac) { end([]); return mac; }

  let over = false;
  const finish = (apps: string[], why?: string) => {
    if (over) return;
    over = true;
    clearInterval(still);
    offEvents(); offOver();
    end(apps);
    o.onOver(why);
  };
  const offEvents = deps.observe((e) => {
    if (e.type !== "mac_request" || e.workId !== workId || over) return;
    void bridge.act(mac.id, e.request).catch(() => null).then((answer) =>
      deps.api("POST", `/api/work/mac/${workId}/answers/${e.requestId}`, answer ?? { ok: false, code: "failed", error: "This Mac couldn't do that step." }).catch(() => {}),
    );
  });
  // stopped at the strip, the Mac locked, or the strip closed
  const offOver = bridge.onOver((x) => { if (x.id === mac.id) finish(x.apps, x.why); });
  const still = setInterval(() => {
    void deps.api<{ id: string }>("POST", "/api/work/mac", { agentId: o.agentId, channelId: o.channelId }).then((w) => {
      // the hub restarted or gave up on it: steps would go nowhere, so it carries on under the new one
      if (!over) workId = w.id;
    }, () => {});
  }, STILL_MS);
  return { stop: () => void bridge.stop(mac.id).then(({ apps }) => finish(apps), () => finish([])) };
}

/** Where the work on this Mac stands, for the page and the strip. */
export type MacPlace = { state: "off" } | { state: "access" } | { state: "ready" } | { state: "starting" } | { state: "on" } | { state: "problem"; text: string };

let running: { stop(): void } | null = null;
let turn = 0;
const set = (mac: MacPlace) => useLive.setState({ mac });

/** Go to work on this Mac, or say what's needed first. Safe to call again while it waits for System Settings. */
export async function goToMac(o: { agentId: string; agentName: string; channelId: string }): Promise<void> {
  const bridge = macBridge();
  if (!bridge || running) return;
  const mine = ++turn;
  const access = await bridge.status().catch(() => null);
  if (mine !== turn) return;
  if (!access?.accessibility) return set({ state: "access" });
  set({ state: "starting" });
  const w = await startMacWork({ ...o, onOver: (why) => { running = null; set(why ? { state: "problem", text: why } : { state: useLive.getState().place === "mac" ? "ready" : "off" }); } });
  if ("problem" in w) return set({ state: "problem", text: w.problem });
  if ("declined" in w) return set({ state: "ready" });
  // left while it was starting
  if (mine !== turn) return w.stop();
  running = w;
  set({ state: "on" });
}

/** Let go of this Mac. */
export function leaveMac() {
  turn++;
  const w = running;
  running = null;
  set({ state: "off" });
  w?.stop();
}
