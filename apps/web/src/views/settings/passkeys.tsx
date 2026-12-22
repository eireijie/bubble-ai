import { useEffect, useState, type FormEvent } from "react";
import { Fingerprint, Pencil, Trash2 } from "lucide-react";
import { api, ApiError } from "../../api.ts";
import { toBody } from "../../overlays.ts";
import { Button, Input, Modal, timeAgo } from "../../components/ui.tsx";
import { ConfirmDialog } from "../../components/InboxParts.tsx";
import { addPasskey, passkeyProblem, passkeysWorkHere, type Passkey, type PasskeyList } from "../../passkeys.ts";

/** Settings › Privacy › Passkeys: each one with when it was added and last used; rename, remove, add. */

export const usedLine = (p: Passkey, now = Date.now()) => {
  const added = new Date(p.createdAt).toLocaleDateString([], { month: "short", day: "numeric", year: new Date(p.createdAt).getFullYear() === new Date(now).getFullYear() ? undefined : "numeric" });
  return `Added ${added} · ${p.lastUsed ? `Last used ${timeAgo(p.lastUsed)}` : "Never used"}`;
};

export interface PasskeysProps {
  /** null while loading */
  list: PasskeyList | null;
  /** whether this window can make one */
  here: boolean;
  host: string;
  error: string | null;
  busy: boolean;
  onAdd: () => void;
  onRename: (p: Passkey) => void;
  onRemove: (p: Passkey) => void;
  onRetry: () => void;
}

export function Passkeys({ list, here, host, error, busy, onAdd, onRename, onRemove, onRetry }: PasskeysProps) {
  const why = list && !list.available ? (list.reason ?? "Passkeys don't work at this address.") : list && !here ? "This window can't make passkeys. Add one in your browser." : null;
  return (
    <div className="space-y-4">
      {error && (
        <p role="alert" className="px-1 text-sm text-bad">
          {error}
        </p>
      )}
      {!list ? (
        error ? (
          <Button className="max-md:h-11" onClick={onRetry}>
            Try again
          </Button>
        ) : (
          <p role="status" className="px-1 text-sm text-faint">
            Loading…
          </p>
        )
      ) : (
        <>
          {list.passkeys.length === 0 ? (
            <p className="px-1 text-sm text-muted">No passkeys yet</p>
          ) : (
            <ul className="divide-y divide-line overflow-hidden rounded-[12px] bg-card">
              {list.passkeys.map((p) => (
                <li key={p.id} className="flex min-h-[52px] items-center gap-3 py-1.5 pl-4 pr-2">
                  <Fingerprint size={17} strokeWidth={1.75} className="shrink-0 text-muted" aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body">{p.name}</span>
                    <span className="block truncate text-[12px] text-faint">
                      {usedLine(p)}
                      {p.address !== host.replace(/:\d+$/, "") && ` · ${p.address}`}
                    </span>
                  </span>
                  <button type="button" className="circle circle-sm" aria-label={`Rename ${p.name}`} title="Rename" onClick={() => onRename(p)}>
                    <Pencil size={15} strokeWidth={1.75} aria-hidden />
                  </button>
                  <button type="button" className="circle circle-sm" aria-label={`Remove ${p.name}`} title="Remove" onClick={() => onRemove(p)}>
                    <Trash2 size={15} strokeWidth={1.75} aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          )}
          {why ? (
            <p className="px-1 text-sm text-muted">{why}</p>
          ) : (
            <Button variant="primary" className="max-md:h-11" disabled={busy} onClick={onAdd}>
              Add a passkey
            </Button>
          )}
        </>
      )}
    </div>
  );
}

export function PasskeysPage() {
  const [list, setList] = useState<PasskeyList | null>(null);
  const [here, setHere] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [naming, setNaming] = useState<Passkey | null>(null);
  const [removing, setRemoving] = useState<Passkey | null>(null);
  /** the hub wants the password again (the sign-in isn't fresh) */
  const [asking, setAsking] = useState(false);
  const load = () =>
    api<PasskeyList>("GET", `/api/me/passkeys?origin=${encodeURIComponent(location.origin)}`).then(
      (l) => {
        setList(l);
        setError(null);
      },
      (e) => setError(e instanceof ApiError && e.status < 500 ? e.message : "Can't reach your Bubble AI."),
    );
  useEffect(() => {
    void passkeysWorkHere().then(setHere);
    void load();
  }, []);

  const add = async (password?: string) => {
    setBusy(true);
    setError(null);
    try {
      await addPasskey(password);
      setAsking(false);
      await load();
    } catch (err) {
      if (err instanceof ApiError && err.status === 403 && !password) setAsking(true);
      else if (password) throw err;
      else setError(passkeyProblem(err));
    } finally {
      setBusy(false);
    }
  };
  const remove = async (p: Passkey) => {
    setRemoving(null);
    try {
      await api("DELETE", `/api/me/passkeys/${encodeURIComponent(p.id)}`);
    } catch (err) {
      setError(passkeyProblem(err));
    }
    await load();
  };

  return (
    <>
      <Passkeys list={list} here={here} host={location.host} error={error} busy={busy} onAdd={() => void add()} onRename={setNaming} onRemove={setRemoving} onRetry={() => void load()} />
      {removing &&
        toBody(<ConfirmDialog title={`Remove ${removing.name}?`} body="It won't sign you in anymore. Your password still works." confirm="Remove" keep="Keep it" danger onConfirm={() => void remove(removing)} onClose={() => setRemoving(null)} />)}
      {naming && (
        <RenamePasskey
          passkey={naming}
          onClose={() => setNaming(null)}
          onSave={async (name) => {
            await api("PATCH", `/api/me/passkeys/${encodeURIComponent(naming.id)}`, { name });
            await load();
          }}
        />
      )}
      {asking && <ConfirmPassword onClose={() => setAsking(false)} onSubmit={add} />}
    </>
  );
}

function RenamePasskey({ passkey, onClose, onSave }: { passkey: Passkey; onClose: () => void; onSave: (name: string) => Promise<void> }) {
  const [name, setName] = useState(passkey.name);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return setError("Give it a name.");
    setBusy(true);
    try {
      await onSave(name.trim());
      onClose();
    } catch (err) {
      setError(passkeyProblem(err));
      setBusy(false);
    }
  };
  return (
    <Modal title="Rename passkey" onClose={onClose} still>
      <form className="space-y-4" onSubmit={(e) => void submit(e)}>
        <Input aria-label="Name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
        {error && (
          <p role="alert" className="text-sm text-bad">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" className="max-md:h-11" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" className="max-md:h-11" disabled={busy}>
            Save
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function ConfirmPassword({ onClose, onSubmit }: { onClose: () => void; onSubmit: (password: string) => Promise<void> }) {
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
      setError(passkeyProblem(err));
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
            Add a passkey
          </Button>
        </div>
      </form>
    </Modal>
  );
}
