/** Pausing an agent's work, and carrying on, from its computer: what the "…" menu can offer. Pure. */
import type { Session } from "@bubble-ai/core";
import type { LiveRun } from "../store.ts";
import { sessionTitle } from "../sessions.ts";

export interface PauseRow {
  label: string;
  session: Session;
  does: "pause" | "resume";
}

/**
 * The agent's work that can be paused or resumed now. While some of it uses the computer, only that;
 * an agent on several things at once gets a row for each, by name. Its own background checks can't be paused.
 */
export function pauseRows(agent: { id: string; name: string }, sessions: Session[], live: Record<string, Pick<LiveRun, "usedComputer">>): PauseRow[] {
  const mine = sessions.filter((s) => s.agentId === agent.id && !s.background);
  const going = mine.filter((s) => s.finishedAt === null && (s.state === "working" || s.state === "waiting" || s.state === "queued"));
  const here = going.filter((s) => live[s.runId]?.usedComputer);
  const rows = [...(here.length ? here : going).map((session) => ({ session, does: "pause" as const })), ...mine.filter((s) => s.state === "paused").map((session) => ({ session, does: "resume" as const }))].slice(0, 4);
  return rows.map((r) => {
    const verb = r.does === "pause" ? "Pause" : "Resume";
    const title = sessionTitle(r.session);
    return { ...r, label: rows.length === 1 ? `${verb} ${agent.name}` : `${verb} “${title.length > 32 ? `${title.slice(0, 31).trimEnd()}…` : title}”` };
  });
}
