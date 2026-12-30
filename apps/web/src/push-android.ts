import { useCallback, useEffect, useState } from "react";
import { api } from "./api.ts";

/**
 * Push in Bubble AI's Android app. Its web view can't do Web Push, so the app does push itself
 * (Firebase Cloud Messaging) and tells the page through the `WispAndroid` bridge it exposes.
 * Everything here is false/empty in a normal browser.
 */
interface Bridge {
  pushState?: () => string;
  enablePush?: () => void;
}

const bridge = (): Bridge | null => {
  const b = (typeof window !== "undefined" ? (window as unknown as { WispAndroid?: Bridge }).WispAndroid : undefined) ?? null;
  return b && typeof b.pushState === "function" ? b : null;
};

/** Whether this page is running inside the Android app (with push handled natively). */
export const androidPush = () => bridge() !== null;

export interface AndroidPushState {
  /** the hub has a Firebase service account, so it can push to Android */
  hubReady: boolean | null;
  /** the person allowed notifications for the app (always true before Android 13) */
  allowed: boolean;
  /** this phone has given the hub its push token */
  registered: boolean;
  /** why the server's last push to this person's Android phone didn't arrive, in its words; older servers don't say */
  problem: string | null;
}

/** The Notifications row in Settings: "On" only when the server can send and nothing says it is failing. */
export function androidNotifyStatus(s: AndroidPushState): "On" | "Off" | "Not set up" | "Not arriving" {
  if (s.hubReady === false) return "Not set up";
  if (!s.hubReady || !s.allowed || !s.registered) return "Off";
  return s.problem ? "Not arriving" : "On";
}

export function parseState(raw: string | null | undefined): { allowed: boolean; registered: boolean } {
  try {
    const j = JSON.parse(raw ?? "{}") as { permission?: boolean; registered?: boolean };
    return { allowed: !!j.permission, registered: !!j.registered };
  } catch {
    return { allowed: false, registered: false };
  }
}

/** Push status for this phone, refreshed when the app says the permission answer came back. */
export function useAndroidPush() {
  const [state, setState] = useState<AndroidPushState>({ hubReady: null, allowed: false, registered: false, problem: null });
  const refresh = useCallback(async () => {
    const hub = await api<{ android?: { available?: boolean; problem?: string | null } }>("GET", "/api/me/push").catch(() => null);
    const hubReady = hub ? !!hub.android?.available : false;
    const problem = hubReady ? (hub?.android?.problem ?? null) : null;
    setState({ hubReady, problem, ...parseState(bridge()?.pushState?.()) });
    return problem;
  }, []);
  useEffect(() => {
    void refresh();
    // the app fires this after the permission prompt; registering with the hub takes a moment more
    const again = () => {
      void refresh();
      setTimeout(() => void refresh(), 3000);
    };
    window.addEventListener("wisp-push-state", again);
    return () => window.removeEventListener("wisp-push-state", again);
  }, [refresh]);
  const turnOn = () => bridge()?.enablePush?.();
  /** "refused": it was sent off and didn't get to this phone. "nothing": there was nothing to send it to. */
  const test = async (): Promise<"sent" | "refused" | "nothing"> => {
    const r = await api<{ sent: number; failed?: unknown[] }>("POST", "/api/me/push/test").catch(() => null);
    // an iPhone of yours may have taken it while this phone didn't
    if (await refresh()) return "refused";
    return r?.sent ? "sent" : r?.failed?.length ? "refused" : "nothing";
  };
  return { ...state, turnOn, test, refresh };
}
