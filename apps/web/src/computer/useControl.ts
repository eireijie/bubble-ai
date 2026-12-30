/** Control of an agent's computer in a view: what the bar says about it, and Take control and Hand back. The rules are in control.ts. */
import { useEffect, useMemo, useRef, useState } from "react";
import { api, getToken } from "../api.ts";
import { useStore, type ComputerInfo } from "../store.ts";
import { inControl, watchBlock } from "../views/computerState.ts";
import { onSeen, windowAway, windowVisible } from "../seen.ts";
import { createControl, type Control, type ControlView, type ScreenId, type WindowWord } from "./control.ts";

const CHANNEL = "bubble-computers";
/** How long the bar says that control went back by itself. */
export const WENT_FOR = 8000;

const computerOf = (id: string) => useStore.getState().computers.find((c) => c.id === id);

/** Take, hand back, or say you're still using it. The answer is the computer as it is now, so no view waits for the news to see it. */
async function request({ computerId, agentId }: ScreenId, take: boolean, how?: "still" | "closed" | "leaving") {
  const path = `/api/computers/${computerId}/control`;
  // `still` never takes back what was handed back or ran out. A view that closed says you `left`, so the hub keeps
  // control while you have the computer open elsewhere; an agent that asked for a hand hears about it in the chat,
  // and only pressing Hand back says it's done
  const body = { take, ...(agentId ? { agent: agentId } : {}), ...(how === "still" ? { still: true } : how ? { left: true, note: "The computer is yours again." } : {}) };
  // a page that's going can't wait: the browser sends this one after it's gone
  if (how === "leaving") return fetch(path, { method: "POST", keepalive: true, headers: { authorization: `Bearer ${getToken()}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  const now = await api<ComputerInfo | null>("POST", path, body);
  if (now?.id !== computerId) return;
  useStore.setState((s) => ({ computers: s.computers.map((c) => (c.id === computerId ? now : c)) }));
  return inControl(now, useStore.getState().me?.user.id, agentId);
}

let made: Control | null = null;
const listeners = new Set<() => void>();
const handed = new Set<(computerId: string) => void>();

/** This window's one keeper of control, made when a view first asks. */
export function control(): Control {
  if (made) return made;
  const channel = typeof BroadcastChannel === "undefined" || typeof window === "undefined" ? null : new BroadcastChannel(CHANNEL);
  const keeper = (made = createControl({
    self: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
    request,
    mine: ({ computerId, agentId }) => {
      const c = computerOf(computerId);
      return !!c && inControl(c, useStore.getState().me?.user.id, agentId);
    },
    tell: (word) => {
      try {
        channel?.postMessage(word);
      } catch {}
    },
    now: () => Date.now(),
    later(fn, ms) {
      const t = setTimeout(fn, ms);
      return () => clearTimeout(t);
    },
    changed: () => listeners.forEach((fn) => fn()),
    visible: windowVisible,
    away: windowAway,
  }));
  onSeen(keeper.look);
  channel?.addEventListener("message", (e: MessageEvent<WindowWord>) => {
    const back = keeper.heard(e.data);
    if (back) handed.forEach((fn) => fn(back));
  });
  useStore.subscribe((s, before) => {
    if (s.computers !== before.computers || s.me !== before.me) keeper.refresh();
  });
  if (typeof window !== "undefined") {
    window.addEventListener("pagehide", () => keeper.gone());
    // brought back as it was (Back and Forward)
    window.addEventListener("pageshow", (e) => (e as PageTransitionEvent).persisted && keeper.hello());
  }
  keeper.hello();
  return keeper;
}

/** Take control from a button that isn't a view's own (a computer's page, the recording bar): the view that shows it then gives it back. */
export const takeControl = (computerId: string, agentId: string | null = null) => control().take({ computerId, agentId });

/** The hub gave you control of its shared screen to sign an agent's app in there: the page you do it on gives it back. */
export const signingIn = (computerId: string) => control().signingIn({ computerId, agentId: null });

/** Whether another window of the app has a bigger view of this computer now (the floating one), and says so when that changes. */
export function useElsewhere(computerId: string | undefined): boolean {
  const [there, setThere] = useState(false);
  useEffect(() => {
    if (!computerId) return setThere(false);
    const look = () => setThere(control().elsewhere(computerId));
    look();
    listeners.add(look);
    // a window that vanished without a word is forgotten in time
    const t = setInterval(look, 30_000);
    return () => {
      listeners.delete(look);
      clearInterval(t);
    };
  }, [computerId]);
  return there;
}

/** Once another window shows this computer, with you in control of it when you had it here; or after `wait`, shown or not. */
export function shownElsewhere(computerId: string, held: boolean, wait = 5000): Promise<boolean> {
  return new Promise((resolve) => {
    const look = () => control().elsewhere(computerId, held) && end(true);
    const t = setTimeout(() => end(false), wait);
    const end = (shown: boolean) => {
      clearTimeout(t);
      listeners.delete(look);
      resolve(shown);
    };
    listeners.add(look);
    look();
  });
}

/** True once the app's live connection has been down for a moment, so a quick blip or the first load says nothing. */
function useCutOff(): boolean {
  const connected = useStore((s) => s.connected);
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (connected) return setLate(false);
    const t = setTimeout(() => setLate(true), 1500);
    return () => clearTimeout(t);
  }, [connected]);
  return late && !connected;
}

export interface ComputerControl {
  /** your mouse and keyboard go to the screen shown */
  mine: boolean;
  /** you have another of this computer's screens (the shared computer) */
  otherScreen: boolean;
  /** whoever else has it, by name */
  by: string | null;
  /** you may take it now */
  can: boolean;
  /** the app isn't connected: nothing you do reaches the computer */
  cutOff: boolean;
  /** control went back without you pressing Hand back; for a few seconds */
  went: boolean;
  busy: boolean;
  error: string | null;
  take(): Promise<void>;
  handBack(): Promise<void>;
  /** you did something on the screen */
  used(): void;
}

/** Control of `c`; on the shared computer, of `agentId`'s own screen (none: the shared one). `card`: the view is a card in a chat, scrolled into view or not. */
export function useControl(c: ComputerInfo, agentId?: string | null, card?: { inView: boolean }): ComputerControl {
  const me = useStore((s) => s.me);
  const members = useStore((s) => s.members);
  const cutOff = useCutOff();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [went, setWent] = useState(false);
  const view = useRef<ControlView | null>(null);
  /** you pressed Hand back, here or in another window: control going isn't news */
  const back = useRef(false);
  const own = c.screens ? (agentId ?? null) : null;
  const mine = inControl(c, me?.user.id, own);
  const held = !!me && c.controller?.id === me.user.id;
  const by = c.controller && !held ? (members.find((m) => m.id === c.controller!.id)?.name ?? "Someone") : null;

  useEffect(() => {
    const v = (view.current = control().join({ computerId: c.id, agentId: own }, !!card));
    setError(null);
    setWent(false);
    return () => {
      v.leave();
      if (view.current === v) view.current = null;
    };
  }, [c.id, own]);

  const inView = card?.inView ?? true;
  useEffect(() => view.current?.inView(inView), [c.id, own, inView]);

  useEffect(() => {
    const heard = (id: string) => id === c.id && (back.current = true);
    handed.add(heard);
    return () => void handed.delete(heard);
  }, [c.id]);

  const had = useRef(mine);
  useEffect(() => {
    const lost = had.current && !mine;
    had.current = mine;
    if (mine) back.current = false;
    if (!lost || back.current) return setWent(false);
    setWent(true);
    const t = setTimeout(() => setWent(false), WENT_FOR);
    return () => clearTimeout(t);
  }, [mine]);

  const act = async (what: (v: ControlView) => Promise<void>) => {
    if (!view.current) return;
    setBusy(true);
    setError(null);
    try {
      await what(view.current);
    } catch (e) {
      back.current = false;
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const doing = useMemo(
    () => ({
      take: () => act((v) => v.take()),
      handBack: () => {
        back.current = true;
        return act((v) => v.handBack());
      },
      used: () => view.current?.used(),
    }),
    [],
  );

  return {
    mine,
    otherScreen: held && !mine,
    by,
    // nothing to take until its screen is there, and never a device's own or for a guest
    can: !!me && me.role !== "guest" && !cutOff && c.kind !== "device" && c.online && !c.paused && !watchBlock(c) && c.status !== "error" && !by,
    cutOff,
    went,
    busy,
    error,
    ...doing,
  };
}
