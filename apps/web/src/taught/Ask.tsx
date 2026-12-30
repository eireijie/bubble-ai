import { useRef, useState, type ReactNode } from "react";
import { Sheet, useFirstFocus } from "./Sheet.tsx";

/** A small question with one thing to do: what it says when it can't. */
function Question({ title, action, danger, onDo, onClose, children }: { title: string; action: string; danger?: boolean; onDo(): Promise<string | null>; onClose(): void; children: ReactNode }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const form = useRef<HTMLFormElement>(null);
  useFirstFocus(form, "textarea, input, button[type=submit]");
  return (
    <Sheet title={title} onClose={onClose}>
      <form
        ref={form}
        className="tt-fields mt-3"
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy) return;
          setBusy(true);
          setError(null);
          const why = await onDo();
          setBusy(false);
          if (why === null) onClose();
          else setError(why);
        }}
      >
        {children}
        {error && (
          <p className="tt-error" role="alert">
            {error}
          </p>
        )}
        <div className="tt-foot">
          <button type="button" className="kit-pill" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="kit-pill is-main" style={danger ? { background: "var(--bad)", color: "#fff" } : undefined} disabled={busy}>
            {action}
          </button>
        </div>
      </form>
    </Sheet>
  );
}

export function DeleteDialog({ name, agentName, scheduled, onDelete, onClose }: { name: string; agentName: string; scheduled: boolean; onDelete(): Promise<string | null>; onClose(): void }) {
  return (
    <Question title={`Delete “${name}”?`} action="Delete" danger onDo={onDelete} onClose={onClose}>
      <p className="tt-quiet">{scheduled ? `Its schedule stops, and ${agentName} forgets how to do it.` : `${agentName} forgets how to do it.`}</p>
    </Question>
  );
}

export function WriteAgainDialog({ agentName, onWrite, onClose }: { agentName: string; onWrite(note: string): Promise<string | null>; onClose(): void }) {
  const [note, setNote] = useState("");
  return (
    <Question title="Write it up again" action="Write it again" onDo={() => onWrite(note.trim())} onClose={onClose}>
      <label className="tt-field-row">
        <span>Anything {agentName} should change? (optional)</span>
        <textarea className="tt-field" value={note} maxLength={4000} rows={3} onChange={(e) => setNote(e.target.value)} />
      </label>
    </Question>
  );
}
