import { useEffect, useState } from "react";
import type { Actor, TaughtVersion } from "@bubble-ai/core";
import { ChevronRight } from "lucide-react";
import { api } from "../api.ts";
import { whenSaid } from "./dateWords.ts";
import { saidBy } from "./keeper.ts";
import { readable } from "./planEdit.ts";
import { Sheet } from "./Sheet.tsx";

/** Every saved version, newest first: its steps to read, and an older one to bring back (as a new version). */
export function Versions({ taskId, current, changed, who, clock, onBring, onClose }: {
  taskId: string;
  /** the newest saved version */
  current: number;
  /** there are changes not saved: bringing one back replaces them */
  changed: boolean;
  who(by: Actor): string;
  clock: "auto" | "12h" | "24h";
  /** null when it's done; else why not */
  onBring(version: number): Promise<string | null>;
  onClose(): void;
}) {
  const [list, setList] = useState<TaughtVersion[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [sure, setSure] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let gone = false;
    api<TaughtVersion[]>("GET", `/api/taught/${taskId}/versions`).then(
      (v) => !gone && setList(v),
      (e) => !gone && setError(saidBy(e)),
    );
    return () => void (gone = true);
  }, [taskId, current]);

  const bring = async (version: number) => {
    if (changed && sure !== version) return setSure(version);
    setBusy(true);
    setError(null);
    const why = await onBring(version);
    setBusy(false);
    if (why === null) onClose();
    else setError(why);
  };

  return (
    <Sheet title="Versions" width="wide" onClose={onClose}>
      {error && (
        <p className="tt-error mt-3" role="alert">
          {error}
        </p>
      )}
      {!list ? (
        !error && <p className="tt-quiet mt-3">Loading…</p>
      ) : !list.length ? (
        <p className="tt-quiet mt-3">Nothing saved yet.</p>
      ) : (
        <ul className="tt-versions">
          {list.map((v) => (
            <li key={v.version} className="tt-version">
              <div>
                <button type="button" className="tt-bare flex min-w-0 flex-1 items-center gap-2" aria-expanded={open === v.version} onClick={() => setOpen(open === v.version ? null : v.version)}>
                  <ChevronRight size={14} aria-hidden className={open === v.version ? "shrink-0 rotate-90" : "shrink-0"} />
                  <span className="min-w-0">
                    Version {v.version}, {whenSaid(v.createdAt, new Date(), clock)}, {who(v.by)}
                  </span>
                </button>
                {v.version < current &&
                  (sure === v.version ? (
                    <>
                      <span className="tt-quiet">Replaces your unsaved changes</span>
                      <button type="button" className="kit-pill tt-outline" onClick={() => setSure(null)}>
                        Cancel
                      </button>
                      <button type="button" className="kit-pill is-main" disabled={busy} onClick={() => void bring(v.version)}>
                        Bring back
                      </button>
                    </>
                  ) : (
                    <button type="button" className="kit-pill tt-outline" disabled={busy} onClick={() => void bring(v.version)}>
                      Bring back
                    </button>
                  ))}
              </div>
              {open === v.version && (
                <>
                  <ol aria-label={`Steps of version ${v.version}`}>
                    {v.plan.steps.map((s) => (
                      <li key={s.id}>
                        {readable(s.say, v.plan.inputs)}
                        {s.instead && <span className="tt-quiet block">Faster: {readable(s.instead, v.plan.inputs)}</span>}
                      </li>
                    ))}
                  </ol>
                  {v.plan.result && <p className="tt-quiet">At the end: {readable(v.plan.result, v.plan.inputs)}</p>}
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </Sheet>
  );
}
