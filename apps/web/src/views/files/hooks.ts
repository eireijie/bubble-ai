/** Loading what the Files screen shows, and loading it again when the server says the drive changed. */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DriveEntry } from "@bubble-ai/core/src/drive.ts";
import { observeEvents } from "../../api.ts";
import { useStore, useTeams } from "../../store.ts";
import { keep, recall } from "../vault/kept.ts";
import { Writing } from "./activity.ts";
import type { Who } from "./paths.ts";

/** Goes up each time the drive changes, and after the connection comes back. */
export function useDriveVersion(): number {
  const [version, setVersion] = useState(0);
  const connected = useStore((s) => s.connected);
  const was = useRef(connected);
  useEffect(() => {
    // a burst (an agent filing eighteen invoices) is looked at once
    let t: ReturnType<typeof setTimeout> | undefined;
    const off = observeEvents((e) => {
      if (e.type !== "drive_changed") return;
      t ??= setTimeout(() => {
        t = undefined;
        setVersion((v) => v + 1);
      }, 150);
    });
    return () => {
      clearTimeout(t);
      off();
    };
  }, []);
  useEffect(() => {
    if (connected && !was.current) setVersion((v) => v + 1);
    was.current = connected;
  }, [connected]);
  return version;
}

export interface Loaded<T> {
  data: T | null;
  error: Error | null;
  reload(): void;
}

/** The lists that are drawn at once when you come back to them, then read again. Never a file's own text. */
const kept = (key: string | null): string | null => (key && /^(roots|places|trash|recent|list:.*|info:.*)$/s.test(key) ? `files:${key}` : null);

/**
 * `load` again whenever `key` or `changes` moves. A change keeps what's on screen until the new one
 * is in; a new key starts empty. An answer for an old request is thrown away.
 */
export function useLoad<T>(key: string | null, load: () => Promise<T>, changes: number | string = 0): Loaded<T> {
  const [state, setState] = useState<{ key: string | null; data: T | null; error: Error | null }>({ key: null, data: null, error: null });
  const [again, setAgain] = useState(0);
  const run = useRef(0);
  const fn = useRef(load);
  fn.current = load;
  useEffect(() => {
    const mine = ++run.current;
    if (key === null) return;
    fn.current().then(
      (data) => {
        if (mine !== run.current) return;
        const name = kept(key);
        if (name) keep(name, data);
        setState({ key, data, error: null });
      },
      (error: Error) => mine === run.current && setState((s) => ({ key, data: s.key === key && (error as { status?: number }).status === undefined ? s.data : null, error })),
    );
  }, [key, changes, again]);
  const reload = useCallback(() => setAgain((n) => n + 1), []);
  const before = state.key !== key ? kept(key) : null;
  return { data: state.key === key ? state.data : before ? (recall<T>(before) ?? null) : null, error: state.key === key ? state.error : null, reload };
}

export function useWho(): Who {
  const meId = useStore((s) => s.me?.user.id);
  const members = useStore((s) => s.members);
  const agents = useStore((s) => s.agents);
  const teams = useTeams();
  return useMemo(() => ({ meId, members, agents, teams }), [meId, members, agents, teams]);
}

/** Which listed files an agent is changing right now (activity.ts). Returns entry id → agent id. */
export function useWriting(entries: DriveEntry[] | null): Map<string, string> {
  const tracker = useRef<Writing>(null);
  tracker.current ??= new Writing();
  const [, tick] = useState(0);
  const now = Date.now();
  const writing = entries ? tracker.current.see(entries, now) : new Map<string, string>();
  const until = tracker.current.next(now);
  useEffect(() => {
    if (until === null) return;
    const t = setTimeout(() => tick((n) => n + 1), Math.max(250, until - Date.now()));
    return () => clearTimeout(t);
  }, [until]);
  return writing;
}
