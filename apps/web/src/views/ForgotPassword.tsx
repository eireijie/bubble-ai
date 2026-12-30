import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";
import { api, ApiError } from "../api.ts";
import { AuthError, AuthInput } from "../components/auth.tsx";
import { MotionMark } from "../components/MotionMark.tsx";
import { cx } from "../components/ui.tsx";
import { copyText } from "../clipboard.ts";
import { Choice, QuietLink, SignInPage } from "./signin/parts.tsx";
import { PhoneStep } from "./signin/PhoneStep.tsx";
import { rememberEmail } from "./signin/reset.ts";
import { Meter, passwordStrength } from "./signin/strength.tsx";

/**
 * Forgot password (canvas "Forgot password", 2026-12-29). #/forgot is every screen that isn't the
 * desktop app on the server's own computer: a phone says yes, or a code comes from that computer.
 * #/reset/<code> chooses the new password, with a code from any of them or from an owner's link.
 */

const toSignIn = () => (location.hash = "#/");

export function ForgotPassword({ signedIn, onSignedIn }: { signedIn: boolean; onSignedIn: (token: string) => void }) {
  const [step, setStep] = useState<"phone" | "computer">("phone");
  return step === "phone" ? (
    <PhoneStep onSignedIn={onSignedIn} onReset={(code) => (location.hash = `#/reset/${encodeURIComponent(code)}`)} onOther={() => setStep("computer")} backTo={signedIn ? "Back" : "Back to sign in"} onBack={signedIn ? () => (location.hash = "#/settings/security/password") : toSignIn} />
  ) : (
    <AtTheComputer onBack={() => setStep("phone")} />
  );
}

export function AtTheComputer({ onBack }: { onBack: () => void }) {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  // Bubble Beta's command has a name of its own; the server says so
  const [name, setName] = useState("bubble-ai");
  useEffect(() => {
    let gone = false;
    void api<{ command?: string }>("GET", "/api/setup").then((r) => !gone && r.command && setName(r.command), () => {});
    return () => {
      gone = true;
    };
  }, []);
  const command = `${name} reset-password`;
  const go = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("POST", "/api/auth/reset/look", { code: code.trim() });
      location.hash = `#/reset/${encodeURIComponent(code.trim())}`;
    } catch (err) {
      setError(wrong(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <SignInPage
      picture={<Laptop />}
      title="Use the computer Bubble runs on"
      line={
        <>
          Open Bubble AI there and press <strong className="font-semibold text-ink">Forgot password?</strong>
        </>
      }
    >
      <form onSubmit={go} className="mt-2 flex flex-col gap-3 border-t border-line pt-5">
        <p className="text-center text-muted">No screen there? Run this and type the code.</p>
        <div className="flex h-12 items-center justify-between rounded-xl border border-line bg-card pl-[18px] pr-1">
          <code className="font-mono text-[13px]">{command}</code>
          <button
            type="button"
            aria-label={copied ? "Copied" : "Copy the command"}
            onClick={() => void copyText(command).then(() => setCopied(true), () => {})}
            className="grid size-11 place-items-center rounded-[8px] text-muted outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-ring/60"
          >
            {copied ? <Check size={18} strokeWidth={1.75} aria-hidden /> : <Copy size={18} strokeWidth={1.75} aria-hidden />}
          </button>
        </div>
        <AuthInput value={code} onChange={(e) => setCode(e.target.value)} placeholder="Code" aria-label="Code" autoComplete="off" autoCapitalize="none" spellCheck={false} required />
        <AuthError>{error}</AuthError>
        <Choice primary type="submit" disabled={busy || code.trim().length < 8}>
          Continue
        </Choice>
      </form>
      <QuietLink onClick={onBack}>Back</QuietLink>
    </SignInPage>
  );
}

/** The other computer, with what to press on it. */
function Laptop() {
  return (
    <div className="flex flex-col items-center" aria-hidden>
      <div className="flex h-[164px] w-[260px] flex-col items-center justify-center gap-[7px] rounded-t-[14px] rounded-b-[4px] border-[6px] border-ink bg-panel">
        <MotionMark size={34} />
        <span className="h-3.5 w-[116px] rounded-[5px] border border-line bg-card" />
        <span className="h-3.5 w-[116px] rounded-[5px] border border-line bg-card" />
        <span className="rounded-full px-[9px] py-[5px] text-[12px] font-semibold leading-none ring-2 ring-ring">Forgot password?</span>
      </div>
      <div className="h-[9px] w-[312px] max-w-full rounded-b-[9px] rounded-t-[2px] bg-ink" />
    </div>
  );
}

const wrong = (err: unknown) => (err instanceof ApiError && err.status < 500 ? err.message : "Can't reach your Bubble AI.");

interface Person {
  id: string;
  name: string;
  email: string;
}

export function NewPassword({ code, onSignedIn }: { code: string; onSignedIn: (token: string) => void }) {
  const [people, setPeople] = useState<Person[] | null>(null);
  const [over, setOver] = useState<{ message: string; retry: boolean } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [picked, setPicked] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let gone = false;
    setOver(null);
    setPeople(null);
    api<{ people: Person[] }>("POST", "/api/auth/reset/look", { code }).then(
      (r) => {
        if (gone) return;
        setPeople(r.people);
        setPicked(r.people.length === 1 ? r.people[0].id : null);
      },
      (err) => !gone && setOver({ message: wrong(err), retry: !(err instanceof ApiError && err.status < 500) }),
    );
    return () => {
      gone = true;
    };
  }, [code, attempt]);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { token } = await api<{ token: string }>("POST", "/api/auth/reset", { code, password, userId: picked });
      const who = people?.find((p) => p.id === picked);
      if (who) rememberEmail(who.email);
      onSignedIn(token);
    } catch (err) {
      setError(wrong(err));
      setBusy(false);
    }
  };

  if (over)
    return (
      <SignInPage title={over.retry ? "Can't reach your Bubble AI" : "This code doesn't work"} line={over.retry ? "Check it's running." : over.message}>
        {over.retry ? (
          <Choice primary onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </Choice>
        ) : (
          <Choice primary onClick={toSignIn}>
            Go to sign in
          </Choice>
        )}
      </SignInPage>
    );
  if (!people) return <div className="h-full w-full bg-panel" />;
  return <NewPasswordForm people={people} picked={picked} onPick={setPicked} password={password} onPassword={setPassword} busy={busy} error={error} onSave={save} />;
}

export function NewPasswordForm(p: { people: Person[]; picked: string | null; onPick: (id: string) => void; password: string; onPassword: (v: string) => void; busy: boolean; error: string | null; onSave: (e: FormEvent) => void }) {
  const face = (x: Person): ReactNode => (
    <>
      <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-full bg-accent font-semibold text-accent-ink">
        {x.name.trim().charAt(0).toUpperCase()}
      </span>
      <span className="min-w-0 text-left">
        <span className="block truncate font-semibold">{x.name}</span>
        <span className="block truncate text-[13px] text-muted">{x.email}</span>
      </span>
    </>
  );
  const row = "flex w-full items-center gap-3 rounded-[12px] bg-card px-4 py-3";
  return (
    <SignInPage title="Choose a new password">
      <form onSubmit={p.onSave} className="flex flex-col gap-3">
        {p.people.length === 1 ? (
          <div className={row}>{face(p.people[0])}</div>
        ) : (
          <div role="radiogroup" aria-label="Whose password" className="flex flex-col gap-2">
            {p.people.map((x) => (
              <button key={x.id} type="button" role="radio" aria-checked={p.picked === x.id} onClick={() => p.onPick(x.id)} className={cx(row, "outline-none focus-visible:ring-2 focus-visible:ring-ring/60", p.picked === x.id && "ring-2 ring-ring")}>
                {face(x)}
              </button>
            ))}
          </div>
        )}
        {/* so a password manager saves the new one under the right name */}
        <input type="email" name="email" autoComplete="username" value={p.people.find((x) => x.id === p.picked)?.email ?? ""} readOnly hidden />
        <AuthInput type="password" name="new-password" value={p.password} onChange={(e) => p.onPassword(e.target.value)} autoComplete="new-password" minLength={8} maxLength={200} placeholder="New password" aria-label="New password" autoFocus required />
        {p.password && <Meter strength={passwordStrength(p.password)} short={p.password.length < 8} />}
        <AuthError>{p.error}</AuthError>
        <Choice primary type="submit" disabled={p.busy || !p.picked || p.password.length < 8}>
          Save and sign in
        </Choice>
      </form>
      <p className="mt-3.5 text-center text-[13px] text-faint">Signs you out everywhere else.</p>
    </SignInPage>
  );
}
