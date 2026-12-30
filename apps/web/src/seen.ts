/**
 * Whether anyone can see this window. In the desktop app the app says so (hidden, closed to the menu bar,
 * minimised, the computer locked, covered whole by another app's window, or on another desktop), as the main
 * window's page can't tell any of that by itself. A browser's page knows only whether it's in front of anything
 * at all. Unseen isn't the same as away: another tab in front, or another app's window over this one, is where
 * someone goes to look up the password they're about to type. So only the app's word that it was put away (or
 * that nobody is at the computer) counts as that.
 */
import { useEffect, useState } from "react";
import { UNSEEN } from "./computer/control.ts";

let shown = true;
/** up, but nobody can see it: covered whole, or on another desktop (older apps never say) */
let covered = false;
let listening = false;
const heard = new Set<() => void>();
const tell = () => heard.forEach((fn) => fn());

function listen() {
  if (listening || typeof window === "undefined") return;
  listening = true;
  window.wispDesktop?.onShown?.((now, under) => {
    shown = now;
    covered = under === true;
    tell();
  });
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", tell);
}

/** The desktop app says this window was put away, or nobody is at the computer. Never in a browser, nor when it's only covered. */
export const windowAway = () => (listen(), !shown);
/** It can be seen, as far as anyone can tell. */
export const windowVisible = () => (listen(), shown && !covered && (typeof document === "undefined" || document.visibilityState !== "hidden"));

export function onSeen(fn: () => void): () => void {
  listen();
  heard.add(fn);
  return () => void heard.delete(fn);
}

export function useWindowVisible(): boolean {
  const [now, setNow] = useState(windowVisible);
  useEffect(() => {
    const look = () => setNow(windowVisible());
    look();
    return onSeen(look);
  }, []);
  return now;
}

/** True once it's been out of sight for `ms`, until it's seen again. */
export function useLongUnseen(ms = UNSEEN): boolean {
  const visible = useWindowVisible();
  const [long, setLong] = useState(false);
  useEffect(() => {
    if (visible) return setLong(false);
    const t = setTimeout(() => setLong(true), ms);
    return () => clearTimeout(t);
  }, [visible, ms]);
  return long && !visible;
}

/** True once the app has had this window put away for `ms`, until it's shown again. */
function useLongAway(ms: number): boolean {
  const [long, setLong] = useState(false);
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const look = () => {
      if (windowAway()) return void (t ??= setTimeout(() => setLong(true), ms));
      clearTimeout(t);
      t = undefined;
      setLong(false);
    };
    look();
    const stop = onSeen(look);
    return () => {
      clearTimeout(t);
      stop();
    };
  }, [ms]);
  return long;
}

/**
 * Whether to stop a live picture because nobody can see it: after `ms` out of sight. While you have
 * control it stays (another tab or window is in front), until the app says the window was put away:
 * control is then let go (computer/control.ts), and the hub keeps it for anyone who still has a picture
 * open, so the picture goes first.
 */
export function useUnwatched(control: boolean, ms = UNSEEN): boolean {
  const unseen = useLongUnseen(ms);
  const away = useLongAway(UNSEEN - 1000);
  return control ? away : unseen;
}
