/**
 * A taught task as the app's pages get it (GET /api/taught), its saved versions, what a try is, and
 * what a person looks over before it may run on its own. The record itself is in taught.ts.
 */
import { oneLine } from "./plain.ts";
import { describeCron } from "./schedule.ts";
import type { TaughtTask, TaskPlan } from "./taught.ts";
import type { Actor } from "./types.ts";

export interface TaughtTaskView extends TaughtTask {
  /** how many steps were recorded. A list of tasks has only this: `recording.steps` is empty there, unless asked for in full. Always sent */
  recorded?: number;
  /** the agent is writing (or rewriting) the plan now, or waiting for an answer before it hands one in */
  writing: boolean;
  /** why there's no plan yet (or no new one): the last request ended without one */
  stopped?: string;
  /** where the agent was asked: a session of its own in its teacher's chat with it */
  chat: { channelId: string; threadId: string } | null;
  /** the plan differs from the last save (or has never been saved) */
  changed: boolean;
  schedule: TaughtSchedule | null;
  /** a try that's going now */
  trying: TaughtTrying | null;
  /** the last try that ended, and what went wrong if it did */
  lastTry: TaughtLastTry | null;
}

export interface TaughtSchedule {
  routineId: string;
  /** false: off, or still waiting for someone to look it over */
  enabled: boolean;
  schedule: string;
  timezone: string;
  /** the version it runs; null: nobody has looked it over yet */
  version: number | null;
  inputs: Record<string, string>;
}

export interface TaughtTrying {
  id: string;
  /** one step being tried; null: all of it */
  step: string | null;
  /** waiting: a task on your own computer starts when you send its sentence */
  status: "waiting" | "running";
  since: string;
}

export interface TaughtLastTry {
  id: string;
  step: string | null;
  status: "worked" | "failed";
  note?: string;
  at: string;
}

/** A saved version: POST /api/taught/:id/versions/:version/restore brings one back. */
export interface TaughtVersion {
  version: number;
  plan: TaskPlan;
  by: Actor;
  createdAt: string;
}

/** What POST /api/taught/:id/try answers. */
export interface TaughtTryStarted {
  tryId: string;
  status: "waiting" | "running";
  channelId: string;
  threadId?: string;
  messageId?: string;
  /** a task that runs on your own computer: send this sentence in that chat, as yourself, to start it */
  say?: string;
}

/** What an agent's request is about (GET /api/taught/work): which tools it gets. */
export type TaughtWork =
  | { taskId: null }
  | { taskId: string; name: string; what: "plan" | "try"; tryId?: string; stepId?: string | null; person: string; /** a plan that passes its checks is saved as the skill at once */ saves?: boolean };

/** What an agent hears about a plan it handed in (taught_plan). */
export interface TaughtHandedIn {
  ok: boolean;
  name: string;
  /** saved as this /skill, for a task shown from an app with no page to read plans on */
  saved?: string;
  /** why that couldn't be done: it's left for its person to save */
  notSaved?: string;
}

/** What an agent says after trying one (taught_done). */
export interface TaughtTryReport {
  ok: boolean;
  note?: string;
  steps: { id: string; ok: boolean; why?: string }[];
}

export interface ScheduleReview {
  /** the apps, sites and connected services it opens, and the sign-ins it uses */
  opens: string[];
  /** what it sends, buys, deletes or changes for good */
  changes: string[];
  /** "Every Monday at 9am (London time)" */
  when: string;
  /** when it stops to ask */
  asks: string[];
  /** ways round the screen it takes when a connected app has them, each with its step's number */
  faster: string[];
  /** what it hands over at the end, or "" */
  atEnd: string;
}

const BLANK = /\{\{\s*([^{}]*?)\s*\}\}/g;

/** A step's words with what changes each time filled in by its usual value, or named: "(Month)". */
function filled(text: string, plan: TaskPlan): string {
  return oneLine(text).replace(BLANK, (all, key: string) => {
    const input = plan.inputs.find((i) => i.key === key);
    return input ? (input.usual?.trim() ? oneLine(input.usual) : `(${oneLine(input.label)})`) : all;
  });
}

function siteOf(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return "";
  }
}

const once = (list: string[]) => [...new Map(list.filter(Boolean).map((x) => [x.toLowerCase(), x])).values()];

/** What someone reads before a task runs on its own, on the card that asks and on its page. */
export function scheduleReview(plan: TaskPlan, cron: string, timezone: string): ScheduleReview {
  const opens = once([
    ...plan.needs.map(oneLine),
    ...plan.steps.flatMap((s) => [oneLine(s.on?.app ?? ""), s.on?.url ? siteOf(s.on.url) : ""]),
    ...plan.logins.map((l) => `The ${oneLine(l)} sign-in`),
  ]);
  const finals = plan.steps.filter((s) => s.final).map((s) => filled(s.say, plan));
  const stops = plan.steps.filter((s) => !s.final && s.otherwise === "ask");
  const whenStuck = !stops.length ? [] : stops.length === plan.steps.length - finals.length ? ["When a step doesn't work"] : stops.map((s) => `If this doesn't work: ${filled(s.say, plan)}`);
  const place = timezone === "UTC" ? "UTC" : `${(timezone.split("/").pop() ?? timezone).replace(/_/g, " ")} time`;
  return {
    opens,
    changes: finals,
    when: `${describeCron(cron)} (${place})`,
    asks: [...finals.map((f) => `Before: ${f}`), ...whenStuck],
    faster: plan.steps.flatMap((s, n) => (s.instead?.trim() ? [`Step ${n + 1}: ${filled(s.instead, plan)}`] : [])),
    atEnd: filled(plan.result, plan).trim(),
  };
}
