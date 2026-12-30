import type { ClientEvent, GhostAppearance, MacAnswer, MacMode, MacRequest, MacSurface } from "@bubble-ai/core";
import { api, carryWork, observeEvents, onSignIn, tellHub } from "../api.ts";
import type { GhostMood } from "../components/Ghost.tsx";
import { endLeftOver, HubWork, tab, type HubDeps } from "./hubWork.ts";
import { useLive } from "./live.ts";

/** What the desktop app offers for working in this Mac's apps (apps/desktop/src/work.cjs). Absent anywhere else. */
export interface MacBridge {
  status(): Promise<{ accessibility: boolean; screen: boolean } | null>;
  requestAccess(): Promise<boolean | null>;
  /** `declined`: they said not now to the Mac app's own question (it asks when they had just pressed Stop) */
  start(o: { agentName: string }): Promise<{ id: number } | { declined: true } | null>;
  act(id: number, request: unknown, requestId?: string): Promise<MacAnswer | null>;
  /** the marks it can draw; older apps don't say, and draw the first five */
  marks?: string[];
  /** the agent was stopped: that one step isn't wanted any more (older apps can't) */
  withdraw?(id: number, requestId: string): void;
  stop(id: number): Promise<{ apps: string[] }>;
  show(state: BarState): void;
  onCommand(fn: (c: BarCommand) => void): () => void;
  onOver(fn: (o: { id: number; apps: string[]; why?: string }) => void): () => void;
}

/** How the session on this Mac stands, as the Mac app says it (work.cjs). "own": it sees and does nothing here, and works on its own computer. */
export interface LiveNow {
  id: number;
  agentId: string;
  agentName: string;
  channelId: string;
  /** a team's chat, where the agent is addressed by its handle */
  mention: boolean;
  /** begun as a live session: the call is part of it */
  voice: boolean;
  mode: MacMode | "own";
  surface: MacSurface;
  paused: boolean;
  /** "<id>.<key>": proves to the hub that a message comes from this very app (x-bubble-work); once the hub has said it */
  work?: string;
}
/** Sharing this screen with an agent (work.cjs). The Mac app decides all of it; a page asks, and shows how it stands. */
export interface LiveBridge {
  status(): Promise<{ ok: boolean; why?: string }>;
  start(o: { agentId: string; agentName: string; channelId: string; mention?: boolean; voice: boolean }): Promise<{ id: number } | { cancelled: true } | { needs: true } | { why: string } | null>;
  state(): Promise<LiveNow | null>;
  onState(fn: (s: LiveNow | null) => void): () => void;
  attach(id: number, work: string): void;
  /** both only make things less; `why` is said on the bar */
  pause(why?: string): void;
  stop(why?: string): Promise<void>;
  speaking(on: boolean): void;
  glance(channelId: string): Promise<{ text: string } | null>;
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
  /** there's a call, so there's a voice to turn off */
  voice: boolean;
  /** its voice is off: what it says shows as captions only */
  quiet: boolean;
}
/** What the strip over your Mac is sent. */
export interface BarState {
  bar: BarLook;
  ask: { id: string; summary: string; plain: boolean; spoken: boolean } | null;
}
/** What the bar asks of the page, or the Mac app's keys and menu ("live": start a live session). */
export type BarCommand =
  | { type: "mute" }
  | { type: "speaker" }
  | { type: "say"; text: string }
  | { type: "answer"; id: string; yes: boolean }
  | { type: "stop" }
  | { type: "own" }
  | { type: "open" }
  | { type: "live"; agentId?: string };

export const macBridge = (): MacBridge | undefined => (typeof window === "undefined" ? undefined : window.wispDesktop?.work);
export const liveBridge = (): LiveBridge | undefined => (typeof window === "undefined" ? undefined : window.wispDesktop?.live);

/** "Still here", well inside the minute after which the hub calls it over. */
export const STILL_MS = 20_000;
export const CANT_DO: MacAnswer = { ok: false, code: "failed", error: "This Mac couldn't do that step." };

const FIRST_MARKS = ["point", "box", "circle", "arrow", "underline"];
/**
 * A step for the Mac app, without marks it can't draw yet: an older one refuses them all for one kind it
 * doesn't know. The agent hears how many were left out, and says those in words.
 */
export async function actOn(bridge: Pick<MacBridge, "act" | "marks">, id: number, request: MacRequest, requestId: string): Promise<MacAnswer> {
  let skipped = 0;
  if (request.op === "mark") {
    const marks = request.marks.filter((m) => (bridge.marks ?? FIRST_MARKS).includes(m.kind));
    skipped = request.marks.length - marks.length;
    if (!marks.length) return { ok: false, code: "bad", error: "Their Bubble AI app is too old to draw that. Say it in words." };
    if (skipped) request = { ...request, marks };
  }
  const answer = (await bridge.act(id, request, requestId).catch(() => null)) ?? CANT_DO;
  return answer.ok && skipped ? { ...answer, skipped: skipped + (answer.skipped ?? 0) } : answer;
}

export interface MacDeps extends HubDeps {
  observe(fn: (e: ClientEvent) => void): () => void;
  /** the live connection came back */
  connected?(fn: () => void): () => void;
  /** the key every request of ours carries (older Mac apps can't give it to our pages themselves) */
  carry?(work: string | null): void;
}

const thisPage = (): MacDeps => ({ api, observe: observeEvents, say: tellHub, connected: onSignIn, storage: tab(), carry: carryWork });

/** The hub says their screen may no longer be sent to the agent (paused), or another member changed or moved it (ended). */
export function hubNews(e: ClientEvent): { workId: string; paused: boolean; why: string } | null {
  const m = e as unknown as { type: string; workId?: unknown; state?: unknown; why?: unknown };
  if (m.type !== "mac_work" || typeof m.workId !== "string" || (m.state !== "paused" && m.state !== "ended")) return null;
  return { workId: m.workId, paused: m.state === "paused", why: typeof m.why === "string" ? m.why : "" };
}

/** Every chat window of ours says which work its requests belong to, for as long as the Mac app gives it a key. */
export function followWorkKey(live = liveBridge(), carry = carryWork): () => void {
  if (!live) return () => {};
  let heard = false;
  let stopped = false;
  // on its own computer the work on this one is over, and so is its key
  const take = (now: LiveNow | null) => { if (!stopped) carry(now && now.mode !== "own" ? (now.work ?? null) : null); };
  const off = live.onState((now) => { heard = true; take(now); });
  void live.state().then((now) => { if (!heard) take(now); }, () => {});
  return () => { stopped = true; off(); carry(null); };
}

/**
 * One piece of work on this Mac, with a Mac app that can't share its screen yet: tells the hub it's
 * ready, hands each step the agent asks for to the Mac app, and sends back what came of it. The Mac
 * app decides what is allowed; this only carries.
 */
export async function startMacWork(o: { agentId: string; agentName: string; channelId: string; onOver(why?: string): void }, bridge = macBridge(), deps = thisPage()): Promise<{ stop(): void } | { problem: string } | { declined: true }> {
  if (!bridge) return { problem: "Open Bubble AI's Mac app to work on this Mac." };
  // the hub first: nothing on this Mac opens for an agent that can't use it
  let problem = "";
  const work: HubWork = new HubWork({ ...deps, ready: endLeftOver(deps) }, {
    took: () => deps.carry?.(work.name),
    failed: (e) => { problem ||= e.message; },
  });
  const body = { agentId: o.agentId, channelId: o.channelId };
  await work.post(body);
  if (!work.id) return { problem };
  const end = (apps: string[]) => { work.end(apps); deps.carry?.(null); };
  const mac = await bridge.start({ agentName: o.agentName }).catch(() => null);
  if (!mac) { end([]); return { problem: "Click Bubble AI's window, then try again." }; }
  if ("declined" in mac) { end([]); return mac; }

  let over = false;
  const finish = (apps: string[], why?: string) => {
    if (over) return;
    over = true;
    clearInterval(still);
    offEvents(); offOver(); offBack?.();
    end(apps);
    o.onOver(why);
  };
  const offEvents = deps.observe((e) => {
    if (over) return;
    if (e.type === "mac_request") {
      if (e.workId === work.id) void actOn(bridge, mac.id, e.request, e.requestId).then((answer) => work.answer(e.requestId, answer));
      return;
    }
    const told = hubNews(e);
    // this Mac app can't pause, so either way it ends here
    if (told && told.workId === work.id) void bridge.stop(mac.id).then(({ apps }) => finish(apps, told.why), () => finish([], told.why));
  });
  // stopped at the strip, the Mac locked, or the strip closed
  const offOver = bridge.onOver((x) => { if (x.id === mac.id) finish(x.apps, x.why); });
  const still = setInterval(() => void work.post(body), STILL_MS);
  // a new connection hears nothing about it until it's named there; a hub that restarted starts it again
  const offBack = deps.connected?.(() => { work.announce(); void work.post(body); });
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
