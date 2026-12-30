import { useCallback, useEffect, useState } from "react";
import type { Agent, AgentWatching } from "@bubble-ai/core";
import { api } from "../api.ts";
import { useStore } from "../store.ts";
import { KitCard, PillButton } from "../components/kit.tsx";
import { Group, Line, Problem } from "./AgentSections.tsx";

/** "Every 15 min", "Every hour", "Every 3 hours". */
export function everyLine(minutes: number): string {
  if (minutes < 60) return `Every ${minutes} min`;
  const h = Math.round(minutes / 60);
  return h === 1 ? "Every hour" : `Every ${h} hours`;
}

/** What one agent watches for the person signed in (GET /api/agents/:id/watching), and a way to load it again. */
export function useWatching(agentId: string) {
  const version = useStore((s) => s.backgroundVersion + s.skillsVersion);
  const [watching, setWatching] = useState<AgentWatching | null>(null);
  const load = useCallback(() => api<AgentWatching>("GET", `/api/agents/${agentId}/watching`).then(setWatching, () => setWatching(null)), [agentId]);
  useEffect(() => {
    void load();
  }, [load, version]);
  return [watching, load, setWatching] as const;
}

/**
 * Watching (on Routines): what it tells you about, each with Stop, and the connected apps it doesn't
 * watch, with why in a word or two. Whether it checks in on its own is under Background checks.
 */
export function WatchingPage({ agent, canEdit = true }: { agent: Pick<Agent, "id" | "name">; canEdit?: boolean }) {
  const [w, load, setW] = useWatching(agent.id);
  const [error, setError] = useState<string | null>(null);

  const stop = async (watchId: string) => {
    setError(null);
    setW((cur) => (cur ? { ...cur, watching: cur.watching.filter((x) => x.watchId !== watchId) } : cur));
    try {
      const all = await api<{ watches: { id: string; agentIds: string[] }[] }>("GET", "/api/watches");
      const rest = all.watches.find((x) => x.id === watchId)?.agentIds.filter((id) => id !== agent.id) ?? [];
      if (rest.length) await api("PATCH", `/api/watches/${watchId}`, { agentIds: rest });
      else await api("DELETE", `/api/watches/${watchId}`);
    } catch (e) {
      setError((e as Error).message);
    }
    await load();
  };

  if (!w || (!w.watching.length && !w.notWatching.length)) return <Problem text={error} />;
  return (
    <>
      {w.watching.length > 0 && (
        <Group label="Tells you when">
          <KitCard>
            {w.watching.map((x) => (
              <Line key={x.watchId} label={x.app} sub={x.lastError ? <span className="text-st-needs">{x.lastError}</span> : x.paused ? "Paused" : x.what}>
                {canEdit && (
                  <PillButton onClick={() => void stop(x.watchId)} aria-label={`Stop watching ${x.app}`}>
                    Stop
                  </PillButton>
                )}
              </Line>
            ))}
          </KitCard>
        </Group>
      )}
      {w.notWatching.length > 0 && (
        <Group label="Not watched">
          <KitCard>
            {w.notWatching.map((x) => (
              <Line key={x.connectorId} label={x.name} value={x.word} />
            ))}
          </KitCard>
        </Group>
      )}
      <Problem text={error} />
    </>
  );
}
