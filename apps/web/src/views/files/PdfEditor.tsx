/** Editing a PDF. Everything it needs is fetched only when a PDF is opened. */
import { lazy, Suspense } from "react";
import type { DriveEntry } from "@bubble-ai/core/src/drive.ts";
import { Quiet } from "./parts.tsx";

const Editor = lazy(() => import("./pdf/Editor.tsx"));

export function PdfEditor({ entry, onBack }: { entry: DriveEntry; onBack: () => void }) {
  return (
    <Suspense fallback={<div className="flex-1 min-w-0"><Quiet /></div>}>
      <Editor key={entry.id ?? entry.path} entry={entry} onBack={onBack} />
    </Suspense>
  );
}
