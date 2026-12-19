import { useEffect, useSyncExternalStore } from "react";
import type { GhostAppearance } from "@bubble-ai/core/src/appearance.ts";
import { api } from "./api.ts";
import { useStore } from "./store.ts";

/** Who a visiting agent is: an agent from another workspace that was let into this one. */
export interface VisitorName {
  agentId: string;
  name: string;
  handle: string;
  appearance: GhostAppearance | null;
  fromWorkspace: { id: string; name: string };
}

/** A visitor let in now (GET /api/workspace/agent-grants), and how far. */
export interface Visitor extends VisitorName {
  access: "read" | "edit";
}

/** "Can read" / "Can read and post": what a grant lets the agent do there. */
export const ACCESS_LABEL: Record<Visitor["access"], string> = { read: "Can read", edit: "Can read and post" };

/**
 * One list per workspace, fetched when first needed and again whenever a grant changes (the hub's
 * grants_changed bumps grantsVersion) or the person asks (loadVisitors).
 */
function cachedList<T>(path: string) {
  let cache: { key: string; list: T[] } | null = null;
  let loading: string | null = null;
  let wanted: string | null = null;
  const listeners = new Set<() => void>();
  const EMPTY: T[] = [];
  const subscribe = (l: () => void) => {
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  };
  const snapshot = () => (cache && wanted && cache.key.startsWith(`${wanted}:`) ? cache.list : EMPTY);
  async function load(key: string) {
    loading = key;
    let list: T[] = [];
    try {
      list = await api<T[]>("GET", path);
    } catch {}
    if (loading === key) {
      cache = { key, list };
      listeners.forEach((l) => l());
    }
  }
  function use(): T[] {
    const ws = useStore((s) => s.me?.workspace.id ?? null);
    const version = useStore((s) => s.grantsVersion);
    wanted = ws;
    const list = useSyncExternalStore(subscribe, snapshot);
    const key = `${ws}:${version}`;
    useEffect(() => {
      if (ws && cache?.key !== key && loading !== key) void load(key);
    }, [ws, key]);
    return list;
  }
  return { load: (ws: string) => load(`${ws}:${useStore.getState().grantsVersion}`), use };
}

const active = cachedList<Visitor>("/api/workspace/agent-grants");
const names = cachedList<VisitorName>("/api/workspace/visitor-names");

/** Look the visitors up again (after this person changed a grant). */
export async function loadVisitors(ws: string): Promise<void> {
  await Promise.all([active.load(ws), names.load(ws)]);
}

/** Agents let into the current workspace now, and how far (Settings → Workspace). */
export const useVisitors = (): Visitor[] => active.use();

/**
 * Every agent that ever visited the current workspace, as last seen: so a message one wrote keeps its
 * name and home workspace after its grant is taken back.
 */
export const useVisitorNames = (): VisitorName[] => names.use();

/** How a visiting agent's name reads in a chat: "Scout · Personal". */
export const visitorName = (v: VisitorName) => `${v.name} · ${v.fromWorkspace.name}`;
