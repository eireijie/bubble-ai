import { useEffect, useRef, useState } from "react";
import type { Agent, AgentSettings } from "@bubble-ai/core";
import { api } from "../api.ts";
import { useStore } from "../store.ts";
import type { AgentModels } from "../models.ts";
import type { DeviceInfo } from "../devices.ts";

/** What each agent's app offered last time, so its pages open with their values already there. */
const known = new Map<string, AgentModels>();
const keyOf = (a: Agent) => `${a.id}|${a.harness}|${a.nodeId}|${a.computerId}|${a.settings.runIn ?? ""}|${a.settings.connectionId ?? ""}`;

/** The app's models and efforts as the devices list already has them, until the full answer is in. */
function glimpse(agent: Agent, device: DeviceInfo | undefined): AgentModels | null {
  const h = agent.settings.connectionId || agent.settings.runIn === "computer" ? undefined : device?.harnesses?.find((x) => x.id === agent.harness);
  if (!device || !h?.models?.length) return null;
  return { device: { id: device.id, name: device.name, online: device.online }, computer: null, connection: null, models: null, catalog: { harness: h.id, version: h.version, models: h.models, efforts: h.efforts ?? [], defaultModel: h.defaultModel, defaultEffort: h.defaultEffort } };
}

/** The models, effort levels, permission modes and settings the agent's app really has where it runs. `loaded`: the hub answered. */
export function useAgentModels(agent: Agent, device?: DeviceInfo): { info: AgentModels | null; loaded: boolean } {
  const key = keyOf(agent);
  const [got, setGot] = useState<{ key: string; info: AgentModels | null } | null>(null);
  const version = useStore((s) => s.modelsVersion);
  const online = device?.online;
  useEffect(() => {
    let live = true;
    api<AgentModels>("GET", `/api/agents/${agent.id}/models`).then(
      (info) => {
        known.set(key, info);
        if (live) setGot({ key, info });
      },
      () => live && setGot({ key, info: null }),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the key says everything that changes the answer
  }, [key, version, online]);
  const loaded = got?.key === key;
  return { info: loaded ? got.info : (known.get(key) ?? glimpse(agent, device)), loaded: loaded || known.has(key) };
}

/** The hub's word on an agent's computer when it has none of its own set: the shared one it gets when a task needs it, a person's own, or none ("unknown": it couldn't be asked). */
export const UNKNOWN_COMPUTER: ComputerNow = { kind: "unknown", name: null, nodeId: null, status: "none", why: null };

export interface ComputerNow {
  kind: "shared" | "device" | "own" | "none" | "unknown";
  name: string | null;
  nodeId: string | null;
  status: "ready" | "off" | "starting" | "pending" | "offline" | "error" | "blocked" | "none";
  why: string | null;
}
/** After an ask that failed: what was known for the same agent and settings (`key`) stays, and only without that is it "unknown". */
export const afterFailedAsk = (had: { key: string; now: ComputerNow } | null, key: string) => (had?.key === key ? had : { key, now: UNKNOWN_COMPUTER });
export function useComputerNow(agent: Agent): ComputerNow | null {
  const guest = useStore((s) => s.me?.role === "guest");
  const ask = !agent.computerId && !guest;
  // goes up when the connection comes back: then it's asked again, so "Unavailable" doesn't stay
  const version = useStore((s) => s.modelsVersion);
  const [got, setGot] = useState<{ key: string; now: ComputerNow } | null>(null);
  const { headless, waitsForShared, noShared } = agent.settings;
  useEffect(() => {
    if (!ask) return setGot(null);
    let live = true;
    const key = JSON.stringify([agent.id, agent.nodeId, headless, waitsForShared, noShared]);
    api<{ current: ComputerNow }>("GET", `/api/agents/${agent.id}/computer`).then((r) => live && setGot({ key, now: r.current }), () => live && setGot((had) => afterFailedAsk(had, key)));
    return () => {
      live = false;
    };
  }, [agent.id, agent.nodeId, ask, headless, waitsForShared, noShared, version]);
  return got?.now ?? null;
}

export interface AgentPatch {
  name?: string;
  handle?: string;
  harness?: string;
  model?: string | null;
  instructions?: string;
  settings?: { [K in keyof AgentSettings]?: AgentSettings[K] | null };
}

/**
 * Changes save at once: `now` is the agent with the change already in it, so the control moves right
 * away; if it didn't save it goes back, and `error` is the line that says why.
 */
export function useAgentSave(agent: Agent) {
  const [ahead, setAhead] = useState<AgentPatch | null>(null);
  const [error, setError] = useState<string | null>(null);
  const last = useRef(0);
  const save = async (patch: AgentPatch): Promise<boolean> => {
    const n = ++last.current;
    setError(null);
    setAhead((a) => ({ ...a, ...patch, settings: { ...a?.settings, ...patch.settings, ...(patch.settings?.harnessSettings ? { harnessSettings: { ...agent.settings.harnessSettings, ...a?.settings?.harnessSettings, ...patch.settings.harnessSettings } } : {}) } }));
    try {
      await api("PATCH", `/api/agents/${agent.id}`, patch);
      await useStore.getState().refreshAgents();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      // a later change is still on its way: what's shown is that one's
      if (last.current === n) setAhead(null);
    }
  };
  const now = (ahead ? { ...agent, ...ahead, settings: { ...agent.settings, ...ahead.settings } } : agent) as Agent;
  return { now, save, error };
}
