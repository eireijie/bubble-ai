import { type ReactNode } from "react";
import { ArrowRight, Fingerprint, KeyRound, QrCode } from "lucide-react";
import { AuthButton, AuthError } from "../../components/auth.tsx";
import { MotionMark } from "../../components/MotionMark.tsx";
import { spacedCode, type PhoneState } from "./logic.ts";

/** The sign-in pages: the bubble (or a picture), one title, one column of buttons, no card. */
export function SignInPage({ title, children, line, picture }: { title: string; line?: ReactNode; children?: ReactNode; picture?: ReactNode }) {
  return (
    <main className="safe-top flex min-h-full w-full items-center justify-center bg-panel px-[22px] py-10">
      <div className="flex w-full max-w-[360px] flex-col items-stretch">
        <div className="flex justify-center">
          {picture ?? <MotionMark size={96} mood="drift" />}
        </div>
        <h1 className={`mt-6 text-balance text-center text-[24px] font-semibold leading-tight ${line ? "mb-1.5" : "mb-[18px]"}`}>{title}</h1>
        {line && <p className="mb-3.5 text-center text-muted">{line}</p>}
        {children}
      </div>
    </main>
  );
}

const icon = { size: 18, strokeWidth: 1.75, "aria-hidden": true } as const;

export function Choice({ primary, children, onClick, disabled, type = "button" }: { primary?: boolean; children: ReactNode; onClick?: () => void; disabled?: boolean; type?: "button" | "submit" }) {
  return (
    <AuthButton type={type} variant={primary ? "primary" : "secondary"} className="mt-2.5 font-semibold" disabled={disabled} onClick={onClick}>
      {children}
    </AuthButton>
  );
}

export function QuietLink({ children, onClick }: { children: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="mt-3 min-h-11 self-center rounded-[8px] px-3 text-center text-muted outline-none hover:text-ink hover:underline focus-visible:ring-2 focus-visible:ring-ring/60">
      {children}
    </button>
  );
}

/** The ways in. A passkey is first where it can work; where it can't, the password is. */
export function Choices({ passkey, busy, error, onPasskey, onPhone, onPassword, onInvite }: { passkey: boolean; busy: boolean; error: string | null; onPasskey: () => void; onPhone: () => void; onPassword: () => void; onInvite: () => void }) {
  const password = (
    <Choice primary={!passkey} onClick={onPassword}>
      <KeyRound {...icon} /> Use my password
    </Choice>
  );
  const phone = (
    <Choice onClick={onPhone}>
      <QrCode {...icon} /> Use my phone
    </Choice>
  );
  return (
    <SignInPage title="Welcome back">
      {passkey ? (
        <>
          <Choice primary disabled={busy} onClick={onPasskey}>
            <Fingerprint {...icon} /> Sign in with a passkey
          </Choice>
          {phone}
          {password}
        </>
      ) : (
        <>
          {password}
          {phone}
        </>
      )}
      <div className="mt-3 text-center">
        <AuthError>{error}</AuthError>
      </div>
      <QuietLink onClick={onInvite}>Join with an invite</QuietLink>
    </SignInPage>
  );
}

/** Once, after a password sign-in on a device that can. */
export function PasskeyOffer({ line, busy, error, onAdd, onLater }: { line: string; busy: boolean; error: string | null; onAdd: () => void; onLater: () => void }) {
  return (
    <SignInPage title="Skip the password next time" line={line}>
      <Choice primary disabled={busy} onClick={onAdd}>
        <Fingerprint {...icon} /> Add a passkey
      </Choice>
      <Choice onClick={onLater}>
        <ArrowRight {...icon} /> Not now
      </Choice>
      <div className="mt-3 text-center">
        <AuthError>{error}</AuthError>
      </div>
    </SignInPage>
  );
}

/** "Use my phone": the code to scan, and what became of it. With onOther it's "Reset with your phone", and there's another way. */
export function PhoneSignIn({ state, qr, left, onAgain, onBack, backTo = "Other ways to sign in", onOther }: { state: PhoneState; qr: string | null; left: string; onAgain: () => void; onBack: () => void; backTo?: string; onOther?: () => void }) {
  const over =
    state.step === "denied" ? "Your phone said no." : state.step === "expired" ? "That code ran out." : state.step === "failed" ? state.message : state.step === "unreachable" ? "A phone can't reach this computer." : null;
  return (
    <SignInPage title={onOther ? "Reset with your phone" : "Use your phone"} line={over ? undefined : onOther ? "Scan this with a phone that's signed in." : "Scan this with its camera."}>
      {over ? (
        <>
          <p role="alert" className="mb-1 text-center text-muted">
            {over}
          </p>
          {state.step !== "unreachable" && (
            <Choice primary onClick={onAgain}>
              {state.step === "expired" ? "Show a new code" : "Try again"}
            </Choice>
          )}
        </>
      ) : (
        <div className="flex flex-col items-center">
          {/* white in both themes: a camera reads dark on light */}
          <div className="grid size-[208px] place-items-center rounded-[12px] bg-white p-2">{qr ? <img src={qr} alt="QR code to sign in with your phone" className="size-full" /> : <span role="status" className="sr-only">Making a code</span>}</div>
          {state.step === "code" && (
            <>
              <p className="mt-4 text-[28px] font-semibold tabular-nums tracking-[0.08em]" aria-label={`Code ${state.code.split("").join(" ")}`}>
                {spacedCode(state.code)}
              </p>
              <p className="mt-1 text-center text-[13px] text-muted">Your phone shows the same code.</p>
              <p role="status" className="mt-0.5 text-center text-[13px] text-faint">
                {state.offline ? "Can't reach your Bubble AI. Trying again…" : <span aria-live="off">New code in {left}</span>}
              </p>
            </>
          )}
        </div>
      )}
      {onOther && <QuietLink onClick={onOther}>No signed-in phone?</QuietLink>}
      <QuietLink onClick={onBack}>{backTo}</QuietLink>
    </SignInPage>
  );
}
