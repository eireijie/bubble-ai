/** Earlier versions of a doc: look, and put one back. */
import { useState } from "react";
import { ChevronLeft } from "lucide-react";
import type { DriveEntry, DriveVersion } from "@bubble-ai/core/src/drive.ts";
import { Button, Modal } from "../../../components/ui.tsx";
import { renderMarkdown } from "../../../markdown.ts";
import { usePrefs, useStore } from "../../../store.ts";
import { drive, driveBlob } from "../driveApi.ts";
import { useLoad } from "../hooks.ts";
import { whenLabel } from "../paths.ts";
import { Quiet } from "../parts.tsx";

export function VersionsDialog({ entry, onClose, onRestore }: { entry: DriveEntry; onClose: () => void; onRestore: (version: number) => Promise<unknown> }) {
  const ref = entry.id ?? entry.path;
  const list = useLoad(`versions:${ref}:${entry.version}`, () => drive.versions(ref));
  const [look, setLook] = useState<DriveVersion | null>(null);
  const text = useLoad(look ? `version:${ref}:${look.version}` : null, () => driveBlob(ref, look!.version).then((b) => b.text()));
  const agents = useStore((s) => s.agents);
  const members = useStore((s) => s.members);
  const me = useStore((s) => s.me?.user.id);
  const { clock } = usePrefs();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const by = (v: DriveVersion) => (v.by.kind === "agent" ? (agents.find((a) => a.id === v.by.id)?.name ?? "An agent") : v.by.id === me ? "You" : (members.find((m) => m.id === v.by.id)?.name ?? "Someone"));
  const when = (v: DriveVersion) => whenLabel(v.at, new Date(), clock);
  const restore = async () => {
    setBusy(true);
    setError(null);
    try {
      await onRestore(look!.version);
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <Modal title="Earlier versions" onClose={onClose} wide>
      {look ? (
        <div className="flex flex-col gap-3">
          <button type="button" className="btn btn-ghost self-start -ml-2 max-md:h-11" onClick={() => setLook(null)} autoFocus>
            <ChevronLeft size={15} aria-hidden /> All versions
          </button>
          <p className="text-sm text-muted">
            {by(look)} · {when(look)}
          </p>
          <div className="max-h-[50vh] overflow-auto rounded-xl border border-line px-4 py-3">
            {text.error ? <p className="text-sm text-bad">{text.error.message}</p> : text.data === null ? <Quiet /> : <div className="prose-w text-sm" dangerouslySetInnerHTML={{ __html: renderMarkdown(text.data, { stripFrontmatter: true }) }} />}
          </div>
          {error && (
            <p role="alert" className="text-sm text-bad">
              {error}
            </p>
          )}
          {entry.access === "edit" && (
            <div className="flex justify-end">
              <Button variant="primary" onClick={() => void restore()} disabled={busy || text.data === null || look.version === entry.version} className="max-md:h-11">
                Restore this version
              </Button>
            </div>
          )}
        </div>
      ) : list.error ? (
        <p className="text-sm text-bad">{list.error.message}</p>
      ) : !list.data ? (
        <Quiet />
      ) : (
        <ul className="max-h-[55vh] overflow-y-auto -mx-2">
          {[...list.data]
            .sort((a, b) => b.version - a.version)
            .map((v) => (
              <li key={v.version}>
                <button type="button" onClick={() => setLook(v)} className="flex w-full items-center gap-3 min-h-11 px-2 rounded-[8px] text-sm text-left hover:bg-hover outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <span className="min-w-0 flex-1 truncate">{when(v)}</span>
                  <span className="truncate text-muted">{by(v)}</span>
                  {v.version === entry.version && <span className="shrink-0 text-xs text-faint">Now</span>}
                </button>
              </li>
            ))}
        </ul>
      )}
    </Modal>
  );
}
