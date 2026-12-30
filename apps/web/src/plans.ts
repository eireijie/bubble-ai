import { useEffect, useState } from "react";
import type { PlanUse } from "@bubble-ai/core";
import { api } from "./api.ts";
import { resetTime } from "./models.ts";
import { useStore } from "./store.ts";

/** What the Usage page and Explore say about each AI your agents run on (GET /api/usage/plans). */

export type PlanRange = "today" | "7d" | "30d";

/**
 * Every plan, or null while loading. Asked again when a plan reports something new (an agent finished,
 * or ChatGPT answered), and when `again` changes. A server from before it had them gives none.
 */
export function usePlans(on: boolean, range: PlanRange, again?: unknown): PlanUse[] | null {
  const version = useStore((s) => s.modelsVersion);
  const [got, setGot] = useState<{ range: PlanRange; plans: PlanUse[] } | null>(null);
  useEffect(() => {
    if (!on) return;
    let live = true;
    api<{ plans: PlanUse[] }>("GET", `/api/usage/plans?range=${range}`).then(
      (r) => live && setGot({ range, plans: r.plans }),
      () => live && setGot((was) => was ?? { range, plans: [] }),
    );
    return () => {
      live = false;
    };
  }, [on, range, version, again]);
  return got?.range === range ? got.plans : null;
}

/** What's left of a window, 0 to 100. */
export const leftOf = (w: { usedFraction: number }): number => Math.max(0, Math.min(100, Math.round((1 - w.usedFraction) * 100)));

/** Under this much left, it's said in amber. */
export const LOW = 30;

/** "Resets at 1:40 AM" today, "Resets Mon 9:00 AM" after that. */
export function resetsText(iso: string, now = new Date()): string {
  const at = resetTime(iso, now);
  return `Resets ${new Date(iso).toDateString() === now.toDateString() ? "at " : ""}${at}`;
}

/** What stands where the windows would be, when there are none. */
export function planNote(p: Pick<PlanUse, "kind" | "reports" | "name">): string {
  if (p.kind === "local") return "Free, no limit";
  if (p.kind === "key") return "Paid by use";
  return p.reports ? "Shows after its next message" : `${p.name} doesn't say how much is left`;
}

/** Explore's words beside Usage: the plan closest to running out ("Claude 26% left"); nothing when none say. */
export function tightestPlan(plans: PlanUse[] | null): string | undefined {
  let low: { name: string; left: number } | null = null;
  for (const p of plans ?? []) for (const w of p.windows) if (!low || leftOf(w) < low.left) low = { name: p.name, left: leftOf(w) };
  return low ? `${low.name} ${low.left}% left` : undefined;
}
