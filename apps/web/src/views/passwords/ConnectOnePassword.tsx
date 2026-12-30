import { useState, type FormEvent } from "react";
import { ExternalLink } from "lucide-react";
import { api } from "../../api.ts";
import { Button, Input, Modal } from "../../components/ui.tsx";
import { SECRET_ATTRS, problem } from "./logic.ts";

const SERVICE_ACCOUNT_HELP = "https://developer.1password.com/docs/service-accounts/get-started/";

/** Connecting 1Password (a service-account token that reads one vault): what Settings used to hold. */
export function ConnectOnePassword({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [found, setFound] = useState<{ vaultName: string; count: number } | null>(null);
  const close = () => {
    setToken("");
    // connected already: closing still shows the new sign-ins
    (found ? onDone : onClose)();
  };
  const connect = async (e: FormEvent) => {
    e.preventDefault();
    if (!token.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      setFound(await api<{ vaultName: string; count: number }>("PUT", "/api/logins/source", { kind: "1password", token: token.trim() }));
      setToken("");
    } catch (err) {
      setError(problem(err, "save"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="Connect 1Password" onClose={close} still>
      {found ? (
        <div className="space-y-4">
          <p role="status" className="text-sm">
            Found the {found.vaultName} vault · {found.count} {found.count === 1 ? "sign-in" : "sign-ins"}
          </p>
          <div className="flex justify-end">
            <Button variant="primary" className="max-md:h-11" onClick={onDone}>
              Done
            </Button>
          </div>
        </div>
      ) : (
        <form className="space-y-4" autoComplete="off" onSubmit={(e) => void connect(e)}>
          <div className="space-y-1.5">
            <label htmlFor="op-token" className="block text-sm font-medium">
              Service account token
            </label>
            <Input id="op-token" type="password" {...SECRET_ATTRS} className="font-mono max-md:h-11" placeholder="ops_…" value={token} onChange={(e) => setToken(e.target.value)} />
            <p className="text-[13px] text-muted">From a 1Password service account that can read only one vault.</p>
            <a className="inline-flex items-center gap-1 text-[13px] text-accent-text hover:underline" href={SERVICE_ACCOUNT_HELP} target="_blank" rel="noreferrer">
              Where do I find this? <ExternalLink size={12} aria-hidden />
            </a>
          </div>
          {error && (
            <p role="alert" className="text-sm text-bad">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" className="max-md:h-11" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" className="max-md:h-11" disabled={busy || !token.trim()}>
              {busy ? "Checking…" : "Connect"}
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}
