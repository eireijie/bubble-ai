import { useCallback, useEffect, useRef, useState } from "react";
import type { VaultAuditLine } from "@bubble-ai/core";
import { api, observeEvents } from "../../api.ts";
import { keep, recall } from "../vault/kept.ts";
import { problem, type VaultData } from "./logic.ts";

/** The connected password manager, when there is one: its name, who connected it, and why it stopped answering. */
export interface SourceState {
  source: { label: string; vaultName: string; connectedBy: string } | null;
  problem: string | null;
}

/** Everything the list shows (never a secret), read again whenever something may have changed it. */
export function useVault() {
  // coming back from Notes or Files draws the list that was here, and reads it again
  const [data, setData] = useState<VaultData | null>(() => recall<VaultData>("passwords") ?? null);
  const [source, setSource] = useState<SourceState | null>(() => recall<SourceState>("passwords:source") ?? null);
  const [error, setError] = useState<string | null>(null);
  /** goes up on every reload, so an item's history is read again too */
  const [version, setVersion] = useState(0);
  const asked = useRef(0);
  const reload = useCallback(async () => {
    const mine = ++asked.current;
    // 1Password's side first fails soft: the screen still shows what's saved here
    const manager = api<SourceState>("GET", "/api/logins").then((s) => ({ source: s.source, problem: s.problem }), () => null);
    try {
      const items = await api<VaultData>("GET", "/api/vault/items");
      const state = await manager;
      if (mine !== asked.current) return;
      setData(keep("passwords", { items: items.items, logins: items.logins }));
      setSource(keep("passwords:source", state));
      setError(null);
      setVersion((v) => v + 1);
    } catch (err) {
      if (mine === asked.current) setError(problem(err, "load"));
    }
  }, []);
  useEffect(() => {
    void reload();
    // a card answered in a chat gives an agent an item (or not)
    const stop = observeEvents((e) => {
      if (e.type === "approval") void reload();
    });
    const back = () => void reload();
    window.addEventListener("online", back);
    window.addEventListener("focus", back);
    return () => {
      stop();
      window.removeEventListener("online", back);
      window.removeEventListener("focus", back);
    };
  }, [reload]);
  return { data, source, error, version, reload };
}

/** One item's history, newest first. Owners only; null while it loads or when it can't be read. */
export function useHistory(ref: string | null, version: number) {
  const [state, setState] = useState<{ ref: string; lines: VaultAuditLine[] } | null>(null);
  useEffect(() => {
    if (!ref) return;
    let gone = false;
    api<VaultAuditLine[]>("GET", `/api/vault/audit?item=${encodeURIComponent(ref)}&limit=100`).then(
      (lines) => !gone && setState({ ref, lines }),
      () => !gone && setState(null),
    );
    return () => {
      gone = true;
    };
  }, [ref, version]);
  return state && state.ref === ref ? state.lines : null;
}
