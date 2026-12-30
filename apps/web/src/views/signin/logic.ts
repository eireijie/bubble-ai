import { ApiError } from "../../api.ts";

/**
 * "Use my phone", with no React in it: ask for a code, wait for the answer, make a new code when one
 * runs out. The rules (two secrets, five minutes) are in apps/hub/src/device-signin.ts.
 */

export interface DeviceStart {
  id: string;
  /** stays on this screen; never drawn */
  secret: string;
  code: string;
  link: string;
  expiresAt: string;
}

/** What the screen shows. The secret is not part of it. */
export type PhoneState =
  | { step: "starting" }
  | { step: "code"; url: string; code: string; expiresAt: number; offline: boolean }
  /** nowhere a phone could reach */
  | { step: "unreachable" }
  | { step: "denied" }
  | { step: "expired" }
  | { step: "failed"; message: string };

/**
 * The page the phone opens: this Bubble AI at an address a phone can use. The hub's link names them
 * in order, best first.
 */
export function phoneUrl(link: string, id: string): string | null {
  let q: URLSearchParams;
  try {
    q = new URL(link).searchParams;
  } catch {
    return null;
  }
  const scan = q.get("s");
  const address = q.getAll("u").find((u) => /^https?:\/\//.test(u));
  return scan && address ? `${address.replace(/\/+$/, "")}/#/signin/${id}/${scan}` : null;
}

export const spacedCode = (code: string) => code.replace(/^(\d{3})(\d{3})$/, "$1 $2");

export function timeLeft(expiresAt: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((expiresAt - now) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Codes made on their own before the screen stops and waits for a person (a page left open overnight). */
export const RENEWALS = 6;
export const POLL_MS = 2000;

export interface PhoneDeps {
  api: <T>(method: string, path: string, body?: unknown) => Promise<T>;
  show: (state: PhoneState) => void;
  signedIn: (token: string) => void;
  /** forgot password: ask the phone to allow a new one. It answers with a code to choose it, or just signs in */
  onReset?: (code: string) => void;
  wait?: (fn: () => void, ms: number) => () => void;
  now?: () => number;
}

const timeout = (fn: () => void, ms: number) => {
  const t = setTimeout(fn, ms);
  return () => clearTimeout(t);
};

/** Start waiting for a phone. Returns how to stop (leaving the screen). */
export function startPhoneSignIn({ api, show, signedIn, onReset, wait = timeout, now = Date.now }: PhoneDeps): () => void {
  let stopped = false;
  let cancel = () => {};
  let renewed = 0;
  const later = (fn: () => Promise<void>, ms: number) => {
    cancel = wait(() => void fn(), ms);
  };

  const start = async (): Promise<void> => {
    let made: DeviceStart;
    try {
      made = await api<DeviceStart>("POST", "/api/auth/device", onReset ? { for: "reset" } : {});
    } catch (err) {
      if (!stopped) show({ step: "failed", message: err instanceof ApiError && err.status < 500 ? err.message : "Can't reach your Bubble AI." });
      return;
    }
    if (stopped) return;
    const url = phoneUrl(made.link, made.id);
    if (!url) return show({ step: "unreachable" });
    const shown = { step: "code" as const, url, code: made.code, expiresAt: Date.parse(made.expiresAt), offline: false };
    show(shown);

    const renew = () => {
      if (renewed++ >= RENEWALS) return show({ step: "expired" });
      void start();
    };
    const ask = async () => {
      let answer: { state: string; token?: string; reset?: string };
      try {
        answer = await api("POST", `/api/auth/device/${made.id}/status`, { secret: made.secret });
      } catch (err) {
        if (stopped) return;
        // the hub no longer knows this code (it ran out, or the hub restarted)
        if (err instanceof ApiError && err.status === 404) return renew();
        show({ ...shown, offline: true });
        return later(ask, POLL_MS);
      }
      if (stopped) return;
      if (answer.state === "approved" && answer.token) return signedIn(answer.token);
      if (answer.state === "approved" && answer.reset && onReset) return onReset(answer.reset);
      if (answer.state === "denied") return show({ step: "denied" });
      if (answer.state === "expired" || now() > shown.expiresAt) return renew();
      show(shown);
      later(ask, POLL_MS);
    };
    later(ask, POLL_MS);
  };

  show({ step: "starting" });
  void start();
  return () => {
    stopped = true;
    cancel();
  };
}
