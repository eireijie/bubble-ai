import { useCallback, useEffect, useState } from "react";
import type { Agent, AgentWatching } from "@bubble-ai/core";
import { api } from "../api.ts";
import { useStore } from "../store.ts";
import { Toggle } from "./AgentSections.tsx";
import "../round11-agent.css";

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

/** The profile's Watching row value: the apps it watches, or "Nothing". */
export function watchingWord(w: AgentWatching | null): string | undefined {
  if (!w) return undefined;
  const apps = [...new Set(w.watching.filter((x) => !x.paused).map((x) => x.app))];
  if (!apps.length) return "Nothing";
  return apps.length <= 2 ? apps.join(", ") : `${apps.slice(0, 2).join(", ")} +${apps.length - 2}`;
}

/**
 * Watching: whether it checks in on its own (the switch), what it tells you about, each with Stop,
 * and the connected apps it doesn't watch, with why in a word or two.
 */
export function WatchingPage({ agent, backgroundOn }: { agent: Pick<Agent, "id" | "name">; /** the Background agents item is added */ backgroundOn: boolean }) {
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
    <div className="space-y-4.5" data-watching>
      <div className="r11-grp mx-0!">
        <div className="r11-li">
          <span className="min-w-0 truncate">Checks in on its own</span>
          <span className="r11-r">
            {w.checksIn && <span className="truncate">{everyLine(w.everyMinutes)}</span>}
            <Toggle label={`${agent.name} checks in on its own`} on={w.checksIn} disabled={!backgroundOn} onChange={(v) => void checkIns(v)} />
          </span>
        </div>
      </div>
      {w.watching.length > 0 && (
        <section aria-label="Tells you when">
          <div className="r11-sec px-1!">Tells you when</div>
          <div className="r11-grp mx-0!">
            {w.watching.map((x) => (
              <div key={x.watchId} className="r11-li min-h-14! py-2">
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="truncate">{x.app}</span>
                  <span className={x.lastError ? "truncate text-[13px] text-st-needs" : "truncate text-[13px] text-muted"}>{x.lastError ?? (x.paused ? "Paused" : x.what)}</span>
                </div>
                <button type="button" onClick={() => void stop(x.watchId)} className="r11-pill" aria-label={`Stop watching ${x.app}`}>
                  Stop
                </button>
              </div>
            ))}
          </div>
        </section>
      )}
      {w.notWatching.length > 0 && (
        <section aria-label="Not watched">
          <div className="r11-sec px-1!">Not watched</div>
          <div className="r11-grp mx-0!">
            {w.notWatching.map((x) => (
              <div key={x.connectorId} className="r11-li">
                <span className="min-w-0 truncate">{x.name}</span>
                <span className="r11-r">
                  <span className="truncate">{x.word}</span>
                </span>
              </div>
            ))}
          </div>
        </section>
      )}
      {error && <p className="px-1 text-[13px] text-bad">{error}</p>}
    </div>
  );
}
