import { useState, type FormEvent, type ReactNode } from "react";
import { ApiError } from "../api.ts";
import { Button, Input, Modal } from "./ui.tsx";

/** Your own password again, before something a stolen sign-in mustn't be able to do. */
export function ConfirmPassword({ action, onClose, onSubmit }: { action: string; onClose: () => void; onSubmit: (password: string) => Promise<void> }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const close = () => {
    setPassword("");
    onClose();
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!password) return setError("Enter your password.");
    setBusy(true);
    setError(null);
    try {
      await onSubmit(password);
    } catch (err) {
      setError(err instanceof ApiError && err.status < 500 ? err.message : "Can't reach your Bubble AI. Try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="Your password" onClose={close} still>
      <form className="space-y-4" onSubmit={(e) => void submit(e)}>
        <Input type="password" aria-label="Password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        {error && (
          <p role="alert" className="text-sm text-bad">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" className="max-md:h-11" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" className="max-md:h-11" disabled={busy}>
            {action}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * For what the hub may want your password for (apps/hub/src/proof.ts: anything about owners). `withPassword`
 * tries without it and asks when the hub does; it says whether the thing happened (false: they closed the
 * question). Show `prompt` where it is, in place of a pop-up that's open.
 */
export function useOwnPassword(action: string): { withPassword: (fn: (own: { ownPassword?: string }) => Promise<unknown>) => Promise<boolean>; prompt: ReactNode } {
  const [ask, setAsk] = useState<{ go: (password: string) => Promise<void>; close: () => void } | null>(null);
  const withPassword = (fn: (own: { ownPassword?: string }) => Promise<unknown>) =>
    fn({}).then(
      () => true,
      (err) => {
        if (!(err instanceof ApiError && err.needsPassword)) throw err;
        return new Promise<boolean>((done) => {
          const end = (happened: boolean) => (setAsk(null), done(happened));
          setAsk({ go: async (ownPassword) => (await fn({ ownPassword }), end(true)), close: () => end(false) });
        });
      },
    );
  return { withPassword, prompt: ask && <ConfirmPassword action={action} onClose={ask.close} onSubmit={ask.go} /> };
}
