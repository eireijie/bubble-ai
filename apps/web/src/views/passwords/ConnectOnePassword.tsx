import { useState } from "react";
import { ExternalLink } from "lucide-react";
import { api } from "../../api.ts";
import { Dlg, Prim, Sec, TextBox } from "../../components/MarketParts.tsx";
import { SECRET_ATTRS, problem } from "./logic.ts";

const SERVICE_ACCOUNT_HELP = "https://developer.1password.com/docs/service-accounts/get-started/";

/** Connecting 1Password (a service-account token that reads one vault): what Settings → Logins used to hold. */
export function ConnectOnePassword({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [found, setFound] = useState<{ vaultName: string; count: number } | null>(null);
  const connect = async () => {
    setBusy(true);
    setError(null);
    try {
      setFound(await api<{ vaultName: string; count: number }>("PUT", "/api/logins/source", { kind: "1password", token: token.trim() }));
      setToken("");
    } catch (e) {
      setError(problem(e, "save"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dlg
      title="Connect 1Password"
      onClose={() => {
        setToken("");
        onClose();
      }}
    >
      {found ? (
        <>
          <p className="rounded-2xl bg-accent-soft px-4 py-3 text-sm">
            Found the {found.vaultName} vault · {found.count} {found.count === 1 ? "login" : "logins"}
          </p>
          <div className="flex justify-end">
            <Prim onClick={onDone}>Done</Prim>
          </div>
        </>
      ) : (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (token.trim()) void connect();
          }}
        >
          <div className="space-y-1.5">
            <label htmlFor="op-token" className="block px-1 text-[13px] tracking-wide text-faint">
              Service account token
            </label>
            <TextBox id="op-token" className="font-mono" type="password" {...SECRET_ATTRS} placeholder="ops_…" value={token} onChange={(e) => setToken(e.target.value)} aria-label="Service account token" />
            <a className="inline-flex items-center gap-1 px-1 text-sm text-accent-text hover:underline" href={SERVICE_ACCOUNT_HELP} target="_blank" rel="noreferrer">
              Where do I find this? <ExternalLink size={12} />
            </a>
          </div>
          <p className="px-1 text-[13px] text-faint">Make a vault called “Agents” and a service account that can read only that vault, then copy its token.</p>
          {error && <p className="text-sm text-bad">{error}</p>}
          <div className="flex justify-end gap-2">
            <Sec onClick={onClose}>Cancel</Sec>
            <Prim type="submit" disabled={busy || !token.trim()}>
              {busy ? "Checking…" : "Connect"}
            </Prim>
          </div>
        </form>
      )}
    </Dlg>
  );
}
