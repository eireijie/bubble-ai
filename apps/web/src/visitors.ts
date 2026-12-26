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

/** What a grant lets the agent do there. Edit also posts and writes shared notes, so it says write. */
export const ACCESS_LABEL: Record<Visitor["access"], string> = { read: "Can read", edit: "Can read and write" };
/** What any grant reaches there: one short line beside the choice. */
export const ACCESS_SCOPE = "Public chats and shared notes";

/**
 * One list per workspace, fetched when first needed and again whenever a grant changes (the hub's
 * grants_changed bumps grantsVersion) or the person asks (loadVisitors).
 */
class CachedList<T> {
  private cache: { key: string; list: T[] } | null = null;
  private loading: string | null = null;
  wanted: string | null = null;
  private readonly listeners = new Set<() => void>();
  private readonly empty: T[] = [];
  constructor(readonly path: string) {}
  readonly subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => {
      this.listeners.delete(l);
    };
  };
  readonly snapshot = () => (this.cache && this.wanted && this.cache.key.startsWith(`${this.wanted}:`) ? this.cache.list : this.empty);
  /** Whether `key` (workspace and grants version) still needs fetching. */
  stale = (key: string) => this.cache?.key !== key && this.loading !== key;
  async load(key: string) {
    this.loading = key;
    let list: T[] = [];
    try {
      list = await api<T[]>("GET", this.path);
    } catch {}
    if (this.loading === key) {
      this.cache = { key, list };
      this.listeners.forEach((l) => l());
    }
  }
}

function useList<T>(source: CachedList<T>): T[] {
  const ws = useStore((s) => s.me?.workspace.id ?? null);
  const version = useStore((s) => s.grantsVersion);
  source.wanted = ws;
  const list = useSyncExternalStore(source.subscribe, source.snapshot);
  const key = `${ws}:${version}`;
  useEffect(() => {
    if (ws && source.stale(key)) void source.load(key);
  }, [ws, key, source]);
  return list;
}

const active = new CachedList<Visitor>("/api/workspace/agent-grants");
const names = new CachedList<VisitorName>("/api/workspace/visitor-names");
const keyNow = (ws: string) => `${ws}:${useStore.getState().grantsVersion}`;

/** Look the visitors up again (after this person changed a grant). */
export async function loadVisitors(ws: string): Promise<void> {
  await Promise.all([active.load(keyNow(ws)), names.load(keyNow(ws))]);
}

/** Agents let into the current workspace now, and how far (Settings → Workspace). */
export const useVisitors = (): Visitor[] => useList(active);

/**
 * Every agent that ever visited the current workspace, as last seen: so a message one wrote keeps its
 * name and home workspace after its grant is taken back.
 */
export const useVisitorNames = (): VisitorName[] => useList(names);

/** How a visiting agent's name reads in a chat: "Scout · Personal". */
export const visitorName = (v: VisitorName) => `${v.name} · ${v.fromWorkspace.name}`;
