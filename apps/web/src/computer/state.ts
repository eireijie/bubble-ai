/** What a view of an agent's computer says: whether its screen can show and why not, whose it is, what's going on, and where its agent went. Pure. */
import { computerProblem, plainStep, type Agent } from "@bubble-ai/core";
import { isSharedComputer } from "../devices.ts";
import type { ComputerInfo, LiveRun } from "../store.ts";
import { screenOffText } from "../views/computerState.ts";

type Named = Pick<Agent, "id" | "name">;

/** Whether the screen can show now. When not: why, and what one press would do about it. */
export type ScreenState = { shows: true } | { shows: false; text: string; waiting?: boolean; start?: "Turn it on" | "Try again" };

/** `agent`: whose view it is; on the shared computer, the one whose own screen that is. */
export function screenState(c: ComputerInfo, agent?: Named | null): ScreenState {
  const no = (text: string, more: { waiting?: boolean; start?: "Turn it on" | "Try again" } = {}): ScreenState => ({ shows: false, text, ...more });
  if (!c.online) return c.arriving ? no("Connecting…", { waiting: true }) : no(`${c.name} is offline`);
  // a person's own screen isn't shown to anyone, themselves included (docs/computers.md)
  if (c.kind === "device") return no(screenOffText(c.name));
  if (c.paused) return no(`${c.name} is off for agents`);
  if (c.status === "starting") return no(c.statusText && !/^starting/i.test(c.statusText) ? c.statusText : "Starting…", { waiting: true });
  if (c.status === "error") return no(computerProblem(c.statusText), { start: "Try again" });
  if (c.status === "stopped") return no(`${c.name} is off`, { start: "Turn it on" });
  if (c.screens && agent && !c.screens.includes(agent.id)) return no(`${agent.name} isn't using its screen now`);
  return { shows: true };
}

/** Whose computer it is, in a few words: "Scout's window", "Scout's screen", "Shared computer", or its name. */
export function whoseComputer(c: Pick<ComputerInfo, "name" | "kind" | "screens" | "config">, agent?: Pick<Agent, "name"> | null): string {
  if (c.kind === "window" && agent) return `${agent.name}'s window`;
  if (c.screens && agent) return `${agent.name}'s screen`;
  return isSharedComputer(c) ? "Shared computer" : c.name;
}

const FRESH = 60_000;
const fresh = (at: string | undefined, now: number) => !!at && now - Date.parse(at) < FRESH;

/** What the agent is doing on it: its latest move there while that's fresh, else the tool its request is on. Null: nothing now. */
export function doingNow(c: Pick<ComputerInfo, "activity">, agentId: string | undefined, run: Pick<LiveRun, "last" | "usedComputer"> | undefined, now = Date.now()): string | null {
  const act = c.activity;
  if (act && fresh(act.at, now) && (!agentId || act.agentId === agentId)) return act.text;
  return run?.usedComputer && run.last ? plainStep(run.last.name, run.last.input) : null;
}

/**
 * The computer an agent went on to while you watch another: the one it's set to, or the one it's
 * working on now when that isn't this one. Null while it's still here.
 */
export function movedTo(shown: Pick<ComputerInfo, "id" | "activity">, agent: Pick<Agent, "id" | "computerId"> | undefined, computers: ComputerInfo[], now = Date.now()): ComputerInfo | null {
  if (!agent) return null;
  const at = (c: Pick<ComputerInfo, "activity">) => (c.activity?.agentId === agent.id && fresh(c.activity.at, now) ? Date.parse(c.activity.at) : 0);
  const busy = computers.filter((c) => c.id !== shown.id && at(c) > at(shown)).sort((a, b) => at(b) - at(a))[0];
  if (busy) return busy;
  // set to another one, and doing nothing here any more
  return agent.computerId && agent.computerId !== shown.id && !at(shown) ? (computers.find((c) => c.id === agent.computerId) ?? null) : null;
}

export interface BarFacts {
  whose: string;
  agent?: Pick<Agent, "name"> | null;
  screen: ScreenState;
  /** the live picture dropped */
  dropped: boolean;
  mine: boolean;
  by: string | null;
  cutOff: boolean;
  went: boolean;
  /** what the agent asked for a hand with, while it waits */
  ask: string | null;
  /** what it asked for a hand with before, and has had */
  helped: string | null;
  doing: string | null;
  moved: Pick<ComputerInfo, "name"> | null;
}

/** The bar's two lines: what's going on, then whose computer it is or why. `needs`: it waits on you. */
export function barWords(f: BarFacts): { title: string; sub: string; needs?: boolean } {
  const name = f.agent?.name ?? "The agent";
  if (f.cutOff) return { title: "Not connected", sub: f.mine ? "Nothing you do reaches it now" : f.whose };
  if (!f.screen.shows) return { title: f.screen.text, sub: f.whose };
  if (f.mine) {
    if (f.dropped) return { title: "The picture stopped", sub: "You still have control" };
    return { title: "You have control", sub: f.ask ? `${name} needs you: ${f.ask}` : `${f.whose} · ${name} waits`, needs: !!f.ask };
  }
  if (f.moved) return { title: `${name} moved to ${f.moved.name}`, sub: `You still see ${f.whose}` };
  if (f.by) return { title: `${f.by} has control`, sub: f.whose };
  if (f.ask) return { title: f.ask, sub: `${name} needs you · ${f.whose}`, needs: true };
  if (f.went) return { title: "You no longer have control", sub: f.whose };
  if (f.helped) return { title: f.helped, sub: `Helped · ${f.whose}` };
  return { title: f.doing ?? `${name} isn't using it now`, sub: f.whose };
}
