import type { TaskPlan, TaughtTaskView } from "@bubble-ai/core";
import { whenSaid } from "./dateWords.ts";

/** What the page's words and buttons come from: how the task stands, never worked out twice in different ways. */

type Clock = "auto" | "12h" | "24h";

/** JSON with its keys in order, so equal plans read the same. */
const stable = (v: unknown): string =>
  Array.isArray(v) ? `[${v.map(stable).join(",")}]` : v && typeof v === "object" ? `{${Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => `${k}:${stable(x)}`).join(",")}}` : JSON.stringify(v);
/** What runs: renaming it or what you'd say doesn't change that (the hub's own rule for what a try counts for). */
const behaviour = ({ inputs, steps, runs, result, needs, logins }: TaskPlan) => stable({ inputs, steps: steps.map(({ from: _from, ...s }) => s), runs, result, needs, logins });

/** Do the changes not on the hub yet leave a try's results standing? */
export const sameRuns = (view: TaughtTaskView, draft: TaskPlan | null): boolean => !draft || !view.plan || behaviour(draft) === behaviour(view.plan);

export interface Status {
  text: string;
  tone?: "ok" | "bad";
}

/** Beside the name: "Not tried yet", "Worked today 2:14 PM", "Didn't work". */
export function headStatus(view: TaughtTaskView, draft: TaskPlan | null, now = new Date(), clock: Clock = "auto"): Status | null {
  if (view.trying) return null;
  const tried = sameRuns(view, draft) ? view.tried : undefined;
  if (tried) {
    if (!tried.ok) return { text: "Didn't work", tone: "bad" };
    const steps = (draft ?? view.plan)?.steps ?? [];
    const passed = steps.filter((s) => tried.steps.some((r) => r.id === s.id && r.ok));
    const when = whenSaid(tried.at, now, clock);
    // a step or two tried isn't the whole task working
    if (view.lastTry?.step && passed.length < steps.length) return { text: passed.length === 1 ? `Step ${steps.indexOf(passed[0]) + 1} worked ${when}` : `${passed.length} of ${steps.length} steps worked`, tone: "ok" };
    return { text: `Worked ${when}`, tone: "ok" };
  }
  return { text: view.tried || view.lastTry ? "Changed since it was tried" : "Not tried yet" };
}

/** A tick or a reason for each step, from the last try of the plan as it is. */
export function stepResults(view: TaughtTaskView, draft: TaskPlan | null): Map<string, { ok: boolean; why?: string }> {
  const out = new Map<string, { ok: boolean; why?: string }>();
  if (view.tried && sameRuns(view, draft) && !view.trying) for (const s of view.tried.steps) out.set(s.id, s);
  return out;
}

/**
 * What the last try said went wrong with the whole. The hub keeps each step's newest result across
 * tries, so a failed step from before doesn't mean this one blamed it: only its own reason repeats it.
 */
export function wholeNote(view: TaughtTaskView, draft: TaskPlan | null): string | null {
  if (view.trying || !view.tried || view.tried.ok || !sameRuns(view, draft) || view.lastTry?.status !== "failed") return null;
  const blamed = view.tried.steps.filter((s) => !s.ok);
  const { note } = view.lastTry;
  if (note) return blamed.some((s) => s.why === note) ? null : note;
  return blamed.length ? null : "It didn't work.";
}

/** Didn't the last try pass? Then it can't run by itself until one does. */
export const lastTryFailed = (view: TaughtTaskView): boolean => (view.tried ? !view.tried.ok : view.lastTry?.status === "failed");

/** Why a schedule can't be turned on, in a few words. */
export function scheduleBlock(view: TaughtTaskView, plan: TaskPlan): string | null {
  if (plan.runs === "mine") return "Runs on this Mac with you, so it can't run by itself";
  return lastTryFailed(view) ? "Last try didn't work" : null;
}

const capital = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
/** The schedule's "Last try" row: "Today 2:14 PM, worked". */
export function lastTryWords(view: TaughtTaskView, draft: TaskPlan | null, now = new Date(), clock: Clock = "auto"): Status {
  const stands = sameRuns(view, draft);
  if (view.tried && stands) return { text: `${capital(whenSaid(view.tried.at, now, clock))}, ${view.tried.ok ? "worked" : "didn't work"}`, tone: view.tried.ok ? "ok" : "bad" };
  if (view.lastTry?.status === "failed") return { text: `${capital(whenSaid(view.lastTry.at, now, clock))}, didn't work`, tone: "bad" };
  return view.tried || view.lastTry ? { text: "Changed since it was tried" } : { text: "Not tried yet" };
}

/** Save says "Saved" when there's nothing new to make a version of. */
export const nothingToSave = (view: TaughtTaskView, draft: TaskPlan | null) => view.version > 0 && !view.changed && !draft;

/** The schedule runs a version older than what's on the page now. */
export function olderRuns(view: TaughtTaskView, draft: TaskPlan | null): boolean {
  const s = view.schedule;
  return !!s?.enabled && s.version !== null && (s.version < view.version || view.changed || !!draft);
}
