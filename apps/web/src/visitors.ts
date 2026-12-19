import { useEffect, useSyncExternalStore } from "react";
import type { GhostAppearance } from "@bubble-ai/core/src/appearance.ts";
import { api } from "./api.ts";
import { useStore } from "./store.ts";

/** An agent from another workspace that an owner of both let into this one (GET /api/workspace/agent-grants). */
export interface Visitor {
  agentId: string;
  name: string;
  handle: string;
  appearance: GhostAppearance | null;
  fromWorkspace: { id: string; name: string };
  access: "read" | "edit";
}

/** "Can read" / "Can read and post": what a grant lets the agent do there. */
export const ACCESS_LABEL: Record<Visitor["access"], string> = { read: "Can read", edit: "Can read and post" };

let cache: { ws: string; list: Visitor[] } | null = null;
let loading: string | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/** Look the visitors up again (after a grant changes, or on opening a workspace). */
export async function loadVisitors(ws: string): Promise<void> {
  loading = ws;
  try {
    const list = await api<Visitor[]>("GET", "/api/workspace/agent-grants");
    if (loading === ws) cache = { ws, list };
  } catch {
    if (loading === ws) cache = { ws, list: [] };
  }
  emit();
}

const EMPTY: Visitor[] = [];
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};
let wanted: string | null = null;
const snapshot = () => (cache && cache.ws === wanted ? cache.list : EMPTY);

/** Visiting agents of the current workspace: so their messages say who they are and where they're from. */
export function useVisitors(): Visitor[] {
  const ws = useStore((s) => s.me?.workspace.id ?? null);
  wanted = ws;
  const list = useSyncExternalStore(subscribe, snapshot);
  useEffect(() => {
    if (ws && (!cache || cache.ws !== ws) && loading !== ws) void loadVisitors(ws);
  }, [ws]);
  return list;
}

/** How a visiting agent's name reads in a chat: "Scout · Personal". */
export const visitorName = (v: Visitor) => `${v.name} · ${v.fromWorkspace.name}`;
