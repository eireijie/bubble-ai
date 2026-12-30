import { useEffect, useState } from "react";
import { Check, Monitor, X } from "lucide-react";
import { api, ApiError } from "../api.ts";
import { Choice, QuietLink, SignInPage } from "./signin/parts.tsx";
import { spacedCode } from "./signin/logic.ts";
import { approveReset } from "./signin/reset.ts";
import { canSignInWithPasskey, passkeyProblem } from "../passkeys.ts";

/**
 * On the phone that's already signed in, after scanning the code on another screen: who is asking,
 * and Allow or Don't allow. Nothing is signed in until Allow. (apps/hub/src/device-signin.ts)
 */

export interface Asking {
  /** the browser, as the hub named it */
  device: string;
  address: string;
  code: string;
  /** it wants to choose a new password: only with this phone's passkey. "signin" when there's none here to use */
  reset?: "passkey" | "signin";
}

export type ApprovalState = { step: "loading" } | { step: "asking"; asking: Asking; busy: boolean; error: string | null } | { step: "allowed"; reset?: boolean } | { step: "refused"; reset?: boolean } | { step: "over"; message: string; retry: boolean };

/** Where the other screen is, from the address the hub saw. */
export function placeOf(address: string): string {
  const ip = address.replace(/^::ffff:/, "");
  return ip === "::1" || ip.startsWith("127.") ? "The computer Bubble AI runs on" : ip;
}

export const failure = (err: unknown): Extract<ApprovalState, { step: "over" }> =>
  err instanceof ApiError && err.status < 500 ? { step: "over", message: err.message, retry: false } : { step: "over", message: "Can't reach your Bubble AI.", retry: true };

export function Approval({ state, onAllow, onSignIn, onRefuse, onRetry, onDone }: { state: ApprovalState; onAllow: () => void; onSignIn: () => void; onRefuse: () => void; onRetry: () => void; onDone: () => void }) {
  if (state.step === "loading") return <SignInPage title="Sign in this computer?" />;
  if (state.step === "asking") {
    const { asking, busy, error } = state;
    const reset = asking.reset === "passkey";
    return (
      <SignInPage title={reset ? "Reset your password?" : "Sign in this computer?"}>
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
        <p className="mb-2 mt-1 text-center text-[13px] text-muted">{reset ? "Only if that screen shows this code." : "Allow only if that screen shows this code."}</p>
        <Choice primary disabled={busy} onClick={onAllow}>
          <Check size={18} strokeWidth={1.75} aria-hidden /> {reset ? "Reset password" : "Allow"}
        </Choice>
        <Choice disabled={busy} onClick={onRefuse}>
          <X size={18} strokeWidth={1.75} aria-hidden /> {asking.reset ? "That's not me" : "Don't allow"}
        </Choice>
        {asking.reset === "signin" && <p className="mt-3.5 text-balance text-center text-[13px] text-muted">There's no passkey on this phone, so this only signs it in. To change the password, use the computer Bubble runs on.</p>}
        {error && (
          <p role="alert" className="mt-3 text-center text-sm text-bad">
            {error}
          </p>
        )}
        {/* the passkey is on another device: its yes can still sign that screen in */}
        {reset && error && <QuietLink onClick={onSignIn}>Only sign it in</QuietLink>}
      </SignInPage>
    );
  }
  const line = state.step === "allowed" ? (state.reset ? "Choose a new password on that computer." : "That computer is signing in.") : state.step === "refused" ? (state.reset ? "Your password is the same." : "Nothing was signed in.") : state.message;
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
    api<Omit<Asking, "reset"> & { reset?: boolean }>("POST", `${path}/look`, { scan: code.scan }).then(
      async ({ reset, ...asking }) => {
        const how = reset ? { reset: (await canSignInWithPasskey()) ? ("passkey" as const) : ("signin" as const) } : {};
        if (!gone) setState({ step: "asking", asking: { ...asking, ...how }, busy: false, error: null });
      },
      (err) => !gone && setState(failure(err)),
    );
    return () => {
      gone = true;
    };
  }, [path, code.scan, attempt]);

  const answer = async (yes: boolean, how = state.step === "asking" ? state.asking.reset : undefined) => {
    if (state.step !== "asking" || state.busy) return;
    setState({ ...state, busy: true, error: null });
    try {
      const reset = yes && how === "passkey";
      if (reset) await approveReset(path, code.scan);
      else await api("POST", `${path}/${yes ? "approve" : "deny"}`, { scan: code.scan, ...(yes && how ? { signIn: true } : {}) });
      history.replaceState(history.state, "", "#/signin");
      setState(yes ? { step: "allowed", reset } : { step: "refused", reset: !!state.asking.reset });
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) return setState(failure(err));
      setState({ ...state, busy: false, error: yes && how === "passkey" ? passkeyProblem(err) : "That didn't reach your Bubble AI. Try again." });
    }
  };

  return <Approval state={state} onAllow={() => void answer(true)} onSignIn={() => void answer(true, "signin")} onRefuse={() => void answer(false)} onRetry={() => setAttempt((n) => n + 1)} onDone={() => (location.hash = "#/")} />;
}
