import { useEffect, useState } from "react";
import { Check, Monitor, X } from "lucide-react";
import { api, ApiError } from "../api.ts";
import { Choice, SignInPage } from "./signin/parts.tsx";
import { spacedCode } from "./signin/logic.ts";

/**
 * On the phone that's already signed in, after scanning the code on another screen: who is asking,
 * and Allow or Don't allow. Nothing is signed in until Allow. (apps/hub/src/device-signin.ts)
 */

export interface Asking {
  /** the browser, as the hub named it */
  device: string;
  address: string;
  code: string;
}

export type ApprovalState = { step: "loading" } | { step: "asking"; asking: Asking; busy: boolean; error: string | null } | { step: "allowed" } | { step: "refused" } | { step: "over"; message: string; retry: boolean };

/** Where the other screen is, from the address the hub saw. */
export function placeOf(address: string): string {
  const ip = address.replace(/^::ffff:/, "");
  return ip === "::1" || ip.startsWith("127.") ? "The computer Bubble AI runs on" : ip;
}

export const failure = (err: unknown): Extract<ApprovalState, { step: "over" }> =>
  err instanceof ApiError && err.status < 500 ? { step: "over", message: err.message, retry: false } : { step: "over", message: "Can't reach your Bubble AI.", retry: true };

export function Approval({ state, onAllow, onRefuse, onRetry, onDone }: { state: ApprovalState; onAllow: () => void; onRefuse: () => void; onRetry: () => void; onDone: () => void }) {
  if (state.step === "loading") return <SignInPage title="Sign in this computer?" />;
  if (state.step === "asking") {
    const { asking, busy, error } = state;
    return (
      <SignInPage title="Sign in this computer?">
        <div className="flex items-center gap-3 rounded-[12px] bg-card px-4 py-3.5">
          <Monitor size={20} strokeWidth={1.75} className="shrink-0 text-muted" aria-hidden />
          <span className="min-w-0">
            <span className="block break-words font-medium">{asking.device}</span>
            <span className="block break-words text-[13px] text-muted">{placeOf(asking.address)}</span>
          </span>
        </div>
        <p className="mt-4 text-center text-[28px] font-semibold tabular-nums tracking-[0.08em]" aria-label={`Code ${asking.code.split("").join(" ")}`}>
          {spacedCode(asking.code)}
        </p>
        <p className="mb-2 mt-1 text-center text-[13px] text-muted">Allow only if that screen shows this code.</p>
        <Choice primary disabled={busy} onClick={onAllow}>
          <Check size={18} strokeWidth={1.75} aria-hidden /> Allow
        </Choice>
        <Choice disabled={busy} onClick={onRefuse}>
          <X size={18} strokeWidth={1.75} aria-hidden /> Don't allow
        </Choice>
        {error && (
          <p role="alert" className="mt-3 text-center text-sm text-bad">
            {error}
          </p>
        )}
      </SignInPage>
    );
  }
  const line = state.step === "allowed" ? "That computer is signing in." : state.step === "refused" ? "Nothing was signed in." : state.message;
  return (
    <SignInPage title={state.step === "allowed" ? "Allowed" : state.step === "refused" ? "Not allowed" : "Can't sign it in"}>
      <p role="status" className="mb-2 text-center text-muted">
        {line}
      </p>
      {state.step === "over" && state.retry && (
        <Choice primary onClick={onRetry}>
          Try again
        </Choice>
      )}
      <Choice onClick={onDone}>Open Bubble AI</Choice>
    </SignInPage>
  );
}

export function SignInApprovalView({ id, scan }: { id: string; scan: string }) {
  const [state, setState] = useState<ApprovalState>({ step: "loading" });
  const [attempt, setAttempt] = useState(0);
  // the scan is kept here, and leaves the address once it's answered
  const [code] = useState({ id, scan });
  const path = `/api/auth/device/${encodeURIComponent(code.id)}`;
  useEffect(() => {
    let gone = false;
    setState({ step: "loading" });
    api<Asking>("POST", `${path}/look`, { scan: code.scan }).then(
      (asking) => !gone && setState({ step: "asking", asking, busy: false, error: null }),
      (err) => !gone && setState(failure(err)),
    );
    return () => {
      gone = true;
    };
  }, [path, code.scan, attempt]);

  const answer = async (yes: boolean) => {
    if (state.step !== "asking" || state.busy) return;
    setState({ ...state, busy: true, error: null });
    try {
      await api("POST", `${path}/${yes ? "approve" : "deny"}`, { scan: code.scan });
      history.replaceState(history.state, "", "#/signin");
      setState({ step: yes ? "allowed" : "refused" });
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) return setState(failure(err));
      setState({ ...state, busy: false, error: "That didn't reach your Bubble AI. Try again." });
    }
  };

  return <Approval state={state} onAllow={() => void answer(true)} onRefuse={() => void answer(false)} onRetry={() => setAttempt((n) => n + 1)} onDone={() => (location.hash = "#/")} />;
}
