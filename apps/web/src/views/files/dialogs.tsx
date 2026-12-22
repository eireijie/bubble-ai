/** The small questions: a name, and where to move something. */
import { useState, type FormEvent } from "react";
import { ChevronLeft, ChevronRight, Folder } from "lucide-react";
import type { DriveEntry } from "@bubble-ai/core/src/drive.ts";
import { Button, Input, Modal } from "../../components/ui.tsx";
import { drive } from "./driveApi.ts";
import { useLoad } from "./hooks.ts";
import { cleanName, crumbs, parentOf, rootName, type Who } from "./paths.ts";
import { Quiet } from "./parts.tsx";

export function NameDialog({ title, label, initial = "", action, onClose, onSubmit }: { title: string; label: string; initial?: string; action: string; onClose: () => void; onSubmit: (name: string) => Promise<unknown> }) {
  const [name, setName] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const clean = cleanName(name);
    if (!clean || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit(clean);
      onClose();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  return (
    <Modal title={title} onClose={onClose}>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <Input value={name} onChange={(e) => setName(e.target.value)} aria-label={label} placeholder={label} autoFocus onFocus={(e) => e.currentTarget.select()} enterKeyHint="done" maxLength={200} />
        {error && (
          <p role="alert" className="text-sm text-bad">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose} className="max-md:h-11">
            Cancel
          </Button>
          <Button variant="primary" type="submit" disabled={busy || !cleanName(name)} className="max-md:h-11">
            {action}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** Pick a folder: the top folders, then down into any you can change. */
export function MoveDialog({ entry, who, onClose, onMove }: { entry: DriveEntry; who: Who; onClose: () => void; onMove: (folder: string) => Promise<unknown> }) {
  const [at, setAt] = useState(() => parentOf(entry.path));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const list = useLoad(`move:${at}`, () => drive.list(at).then((r) => r.entries));
  const inside = (path: string) => path === entry.path || path.startsWith(`${entry.path}/`);
  const folders = (list.data ?? []).filter((e) => e.kind === "folder" && !inside(e.path) && (at ? true : e.access === "edit"));
  const here = at ? (crumbs(at, who).at(-1)?.name ?? "") : "";
  const move = async () => {
    setBusy(true);
    setError(null);
    try {
      await onMove(at);
      onClose();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  const row = "flex w-full items-center gap-2.5 h-9 pointer-coarse:h-11 px-2 rounded-[8px] text-sm text-left hover:bg-hover outline-none focus-visible:ring-2 focus-visible:ring-ring";
  return (
    <Modal title={`Move ${entry.name}`} onClose={onClose}>
      <div className="flex flex-col gap-2">
        {at && (
          <button type="button" className={row} onClick={() => setAt(parentOf(at))} aria-label={`Up from ${here}`}>
            <ChevronLeft size={16} className="text-muted" aria-hidden />
            <span className="truncate font-medium">{here}</span>
          </button>
        )}
        <div className="max-h-[40vh] overflow-y-auto">
          {!list.data && !list.error && <Quiet />}
          {list.error && <p className="text-sm text-bad px-2 py-2">{list.error.message}</p>}
          {list.data && !folders.length && <p className="text-sm text-muted px-2 py-2">No folders here.</p>}
          {folders.map((f) => (
            <button type="button" key={f.path} className={row} onClick={() => setAt(f.path)}>
              <Folder size={16} className="shrink-0 text-muted" aria-hidden />
              <span className="min-w-0 flex-1 truncate">{at ? f.name : rootName(f.path, who)}</span>
              <ChevronRight size={15} className="shrink-0 text-faint" aria-hidden />
            </button>
          ))}
        </div>
        {error && (
          <p role="alert" className="text-sm text-bad">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose} className="max-md:h-11">
            Cancel
          </Button>
          <Button variant="primary" onClick={move} disabled={busy || !at || at === parentOf(entry.path)} className="max-md:h-11">
            Move here
          </Button>
        </div>
      </div>
    </Modal>
  );
}
