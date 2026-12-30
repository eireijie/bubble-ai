import { create } from "zustand";
import type { Agent } from "@bubble-ai/core";
import { api } from "../api.ts";
import { go } from "../router.ts";
import { useStore, type Me } from "../store.ts";
import { watchBlock } from "../views/computerState.ts";

/** Where a task is shown: this person's own Mac, or the agent's computer. */
export type TeachWhere = "mine" | "computer";
/** Who records on this Mac, and in which workspace: a recording is handed to nobody else, should another sign in before Done. */
export const recorder = (me: Me | null) => (me?.workspace ? `${me.workspace.id}/${me.user.id}` : undefined);
/** One step of a plan shown once more (Record again), instead of a new task. */
export interface Again {
  taskId: string;
  stepId: string;
}

/** Why it couldn't start, said in a small dialog (TeachingHost.tsx) with what to do instead. */
export interface NotNow {
  agentId: string;
  agentName: string;
  why: string;
  /** what the dialog offers: the agent's computer, or giving it one */
  offer: "computer" | "set-up" | null;
  again?: Again;
}
export const useNotNow = create<{ now: NotNow | null }>(() => ({ now: null }));

let again: Again | null = null;
/** What the recording that just ended is for, once: a step to show again, or null for a new task. */
export function takeAgain(): Again | null {
  const was = again;
  again = null;
  return was;
}

/** Whether a task can be shown on that agent's own computer now; never on a device's own screen, which is somebody's. */
function computerOf(agent: Agent) {
  const c = agent.computerId ? useStore.getState().computers.find((x) => x.id === agent.computerId) : undefined;
  if (!c || c.kind === "device") return { computer: null, ready: false };
  return { computer: c, ready: c.online && !c.paused && c.status !== "error" && !watchBlock(c) };
}

/** The Mac app only starts within a few seconds of the click, so a slow answer isn't waited for: the server checks again. */
const WAIT_MS = 2000;
/** `screen`: only what they keep on their own computers stands in the way, so the agent's computer would do. */
type May = { ok: true } | { ok: false; why: string; screen?: boolean };
const YES: May = { ok: true };
/**
 * Would the server take a task shown to this agent? Asked before anything is recorded, so nobody shows a
 * whole task that's then refused, and no picture goes up for nothing. No answer counts as a yes: it's
 * asked again when the task arrives.
 */
function mayShow(agentId: string, on: TeachWhere, again: boolean): Promise<May> {
  const asked = api<May>("GET", `/api/taught/may?agent=${encodeURIComponent(agentId)}&on=${on}${again ? "&again=1" : ""}`).catch(() => YES);
  return Promise.race([asked, new Promise<May>((r) => setTimeout(() => r(YES), WAIT_MS))]);
}
/** What the server or the Mac app says, ended as a sentence. */
export const sentence = (why: string) => (/[.!?]$/.test(why) ? why : `${why}.`);

/**
 * Show an agent a task: the one way in, for the + menu, the profile and a plan's Record again. Call it
 * right from the click (the Mac app only starts for a real one). Every reason it can't is said in a
 * dialog of its own, so whoever calls it has nothing to check.
 */
export async function startTeaching(o: { agentId: string; where: TeachWhere; again?: Again }): Promise<void> {
  const agent = useStore.getState().agents.find((a) => a.id === o.agentId);
  if (!agent) return;
  const { computer, ready } = computerOf(agent);
  const no = (why: string, offer: NotNow["offer"]) => useNotNow.setState({ now: { agentId: agent.id, agentName: agent.name, why, offer, ...(o.again ? { again: o.again } : {}) } });

  if (o.where === "computer") {
    if (!computer) return no(`${agent.name} has no computer yet.`, "set-up");
    if (!ready) return no(`${agent.name}'s computer isn't on.`, null);
    const may = await mayShow(agent.id, "computer", !!o.again);
    if (!may.ok) return no(sentence(may.why), null);
    again = o.again ?? null;
    return go({ view: "computers", computerId: computer.id, teach: agent.id });
  }

  const instead = ready ? "computer" : null;
  const desktop = window.wispDesktop;
  if (!desktop?.teach) return no(desktop ? "Update Bubble AI to show a task on this computer." : "Open the Bubble AI app on your Mac to show a task there.", instead);
  const [can, may] = await Promise.all([desktop.teach.status().catch(() => null), mayShow(agent.id, "mine", !!o.again)]);
  if (!can?.ok) return no(can?.why ? `${can.why}.` : "This computer can't do that right now.", instead);
  if (!may.ok) return no(sentence(may.why), may.screen ? instead : null);
  const whose = recorder(useStore.getState().me);
  const started = await desktop.teach.start({ agentId: agent.id, agentName: agent.name, ...(whose ? { whose } : {}) }).catch(() => ({ why: "It couldn't start. Try again" }));
  if (!started) return no("Click Bubble AI's window, then try again.", null);
  if ("why" in started) return no(`${started.why}.`, instead);
  // a new recording is for what was asked now, whatever the last one was for
  if ("id" in started) again = o.again ?? null;
}
