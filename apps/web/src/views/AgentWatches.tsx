import { useCallback, useEffect, useState } from "react";
import type { Agent, AgentWatching } from "@bubble-ai/core";
import { api } from "../api.ts";
import { useStore } from "../store.ts";
import { Eye } from "lucide-react";
import { KitCard, PillButton, Switch } from "../components/kit.tsx";
import { Group, ICON, Line, Problem } from "./AgentSections.tsx";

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
 * Watching: whether it checks in on its own (the switch), what it tells you about, each with Stop,
 * and the connected apps it doesn't watch, with why in a word or two.
 */
export function WatchingPage({ agent, backgroundOn, canEdit = true }: { agent: Pick<Agent, "id" | "name">; /** the Background agents item is added */ backgroundOn: boolean; canEdit?: boolean }) {
  const [w, load, setW] = useWatching(agent.id);
  const [error, setError] = useState<string | null>(null);

  const checkIns = async (enabled: boolean) => {
    setError(null);
    setW((cur) => (cur ? { ...cur, checksIn: enabled } : cur));
    try {
      await api("PUT", `/api/agents/${agent.id}/background`, { enabled });
    } catch (e) {
      setError((e as Error).message);
    }
    await load();
  };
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

  if (!w) return null;
  return (
    <div data-watching>
      <Group>
        <KitCard>
          <Line icon={<Eye {...ICON} />} label="Checks in by itself" sub={w.checksIn ? everyLine(w.everyMinutes) : !backgroundOn ? "Background agents isn't added" : undefined} value={canEdit && backgroundOn ? undefined : w.checksIn ? "On" : "Off"}>
            {canEdit && backgroundOn && <Switch label={`${agent.name} checks in by itself`} on={w.checksIn} onChange={(v) => void checkIns(v)} />}
          </Line>
        </KitCard>
      </Group>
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
    </div>
  );
}
