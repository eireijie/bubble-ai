import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { guardLeaving } from "../router.ts";
import { useStore } from "../store.ts";
import { keeperFor } from "./keeper.ts";

/**
 * A task's page onto its keeper: read while it's open, caught up when the connection returns, and
 * their changes sent when the window is put away. Leaving asks only when something would be lost.
 */
export function useTask(taskId: string) {
  const keeper = useMemo(() => keeperFor(taskId), [taskId]);
  useEffect(() => keeper.start(), [keeper]);
  const state = useSyncExternalStore(keeper.subscribe, keeper.snapshot, keeper.snapshot);

  const connected = useStore((s) => s.connected);
  const was = useRef(connected);
  useEffect(() => {
    if (connected && !was.current) keeper.reconnected();
    was.current = connected;
  }, [connected, keeper]);

  useEffect(() => {
    const away = () => document.visibilityState === "hidden" && void keeper.flush();
    const closing = (e: BeforeUnloadEvent) => {
      if (keeper.lost()) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    document.addEventListener("visibilitychange", away);
    window.addEventListener("beforeunload", closing);
    const off = guardLeaving(() => (keeper.lost() ? "Your last change isn't kept yet. Leave anyway?" : null));
    return () => {
      document.removeEventListener("visibilitychange", away);
      window.removeEventListener("beforeunload", closing);
      off();
    };
  }, [keeper]);

  return { keeper, state };
}
