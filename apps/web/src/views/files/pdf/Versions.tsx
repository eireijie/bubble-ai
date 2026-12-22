/** Earlier versions of a PDF: look at one, and put it back. */
import { useState } from "react";
import { ChevronLeft } from "lucide-react";
import type { DriveEntry, DriveVersion } from "@bubble-ai/core/src/drive.ts";
import { Button, Modal } from "../../../components/ui.tsx";
import { usePrefs, useStore } from "../../../store.ts";
import { drive, driveBlob } from "../driveApi.ts";
import { useLoad } from "../hooks.ts";
import { Quiet } from "../parts.tsx";
import { whenLabel } from "../paths.ts";
import { openPdf, pdfjs } from "./pdfjs.ts";

/** The first pages of an old version, as pictures. */
function Look({ reference, version }: { reference: string; version: number }) {
  const shot = useLoad(`look:${reference}:${version}`, async () => {
    const lib = await pdfjs();
    const pdf = await openPdf(await (await driveBlob(reference, version)).arrayBuffer());
    const pictures: string[] = [];
    for (let n = 1; n <= Math.min(3, pdf.numPages); n++) {
      const page = await pdf.getPage(n);
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: Math.min(2, window.devicePixelRatio || 1) * (420 / base.width) });
      const canvas = document.createElement("canvas");
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      await page.render({ canvas, viewport, annotationMode: lib.AnnotationMode.ENABLE }).promise;
      pictures.push(canvas.toDataURL());
    }
    const total = pdf.numPages;
    void pdf.loadingTask.destroy();
    return { pictures, total };
  });
  if (shot.error) return <p className="text-sm text-bad">This version can’t be shown. {shot.error.message}</p>;
  if (!shot.data) return <Quiet />;
  return (
    <div className="flex flex-col items-center gap-3">
      {shot.data.pictures.map((src, i) => (
        <img key={i} src={src} alt={`Page ${i + 1}`} className="w-full max-w-[420px] bg-white" />
      ))}
      {shot.data.total > shot.data.pictures.length && <p className="text-xs text-muted">{shot.data.total} pages</p>}
    </div>
  );
}

export function VersionsDialog({ entry, canRestore, onClose, onRestore }: { entry: DriveEntry; canRestore: boolean; onClose: () => void; onRestore: (version: number) => Promise<unknown> }) {
  const ref = entry.id ?? entry.path;
  const list = useLoad(`versions:${ref}:${entry.version}`, () => drive.versions(ref));
  const [look, setLook] = useState<DriveVersion | null>(null);
  const agents = useStore((s) => s.agents);
  const members = useStore((s) => s.members);
  const me = useStore((s) => s.me?.user.id);
  const { clock } = usePrefs();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const by = (v: DriveVersion) => (v.by.kind === "agent" ? (agents.find((a) => a.id === v.by.id)?.name ?? "An agent") : v.by.id === me ? "You" : (members.find((m) => m.id === v.by.id)?.name ?? "Someone"));
  const when = (v: DriveVersion) => whenLabel(v.at, new Date(), clock);
  const versions = [...(list.data ?? [])].sort((a, b) => b.version - a.version);
  const original = [...versions].reverse().find((v) => v.kept || v.version === 1);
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
          <div className="pdf-desk max-h-[50vh] overflow-auto rounded-xl border border-line p-3">
            <Look reference={ref} version={look.version} />
          </div>
          {error && (
            <p role="alert" className="text-sm text-bad">
              {error}
            </p>
          )}
          {canRestore && (
            <div className="flex justify-end">
              <Button variant="primary" onClick={() => void restore()} disabled={busy || look.version === entry.version} className="max-md:h-11">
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
          {versions.map((v) => (
            <li key={v.version}>
              <button type="button" onClick={() => setLook(v)} className="flex w-full items-center gap-3 min-h-11 px-2 rounded-[8px] text-sm text-left hover:bg-hover outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <span className="min-w-0 flex-1 truncate">{when(v)}</span>
                <span className="truncate text-muted">{by(v)}</span>
                {(v === original || v.version === entry.version) && <span className="shrink-0 text-xs text-faint">{v === original ? "Original" : "Current"}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
