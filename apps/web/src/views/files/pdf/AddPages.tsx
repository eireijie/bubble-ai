/** Put the pages of another PDF into this one: a file from this computer, or one in Files. */
import { useState } from "react";
import { FileType2 } from "lucide-react";
import type { DriveEntry, PdfPageInfo } from "@bubble-ai/core/src/drive.ts";
import { api } from "../../../api.ts";
import { Modal } from "../../../components/ui.tsx";
import { drive } from "../driveApi.ts";
import { useLoad } from "../hooks.ts";
import { Quiet } from "../parts.tsx";
import { openPdf } from "./pdfjs.ts";

/** The other PDF: where its bytes are, and the size of each of its pages. */
export interface Added {
  from?: string;
  data?: string;
  pages: { width: number; height: number }[];
}

/** The most that can be sent along with the change itself. */
export const MAX_SENT_BYTES = 20 * 1024 * 1024;

export function base64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
}

export function AddPagesDialog({ entry, onAdd, onClose }: { entry: DriveEntry; onAdd(added: Added): void; onClose(): void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const files = useLoad("pdfs", () => drive.search(".pdf").then((all) => all.filter((f) => f.kind === "file" && /\.pdf$/i.test(f.name) && f.id !== entry.id).slice(0, 50)));

  const run = async (load: () => Promise<Added>) => {
    setBusy(true);
    setError(null);
    try {
      onAdd(await load());
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  const fromComputer = (file: File) =>
    run(async () => {
      if (file.size > MAX_SENT_BYTES) throw new Error("That PDF is over 20 MB. Put it in Files first, then choose it here.");
      const buffer = await file.arrayBuffer();
      const data = base64(new Uint8Array(buffer));
      const pdf = await openPdf(buffer).catch(() => {
        throw new Error("That PDF can't be added: it's damaged or has a password.");
      });
      const pages = [];
      for (let n = 1; n <= pdf.numPages; n++) {
        const v = (await pdf.getPage(n)).getViewport({ scale: 1 });
        pages.push({ width: v.width, height: v.height });
      }
      void pdf.loadingTask.destroy();
      return { data, pages };
    });
  const fromFiles = (f: DriveEntry) =>
    run(async () => {
      const info = await api<{ pages: PdfPageInfo[] }>("GET", `/api/drive/pdf?path=${encodeURIComponent(f.id ?? f.path)}`);
      return { from: f.id ?? f.path, pages: info.pages.map((p) => ({ width: p.width, height: p.height })) };
    });

  return (
    <Modal title="Add pages from a PDF" onClose={onClose}>
      <div className="flex flex-col gap-3">
        <label className="btn btn-secondary self-start max-md:h-11 cursor-pointer focus-within:ring-2 focus-within:ring-ring">
          Choose from this computer
          <input
            type="file"
            accept="application/pdf,.pdf"
            className="sr-only"
            disabled={busy}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void fromComputer(file);
            }}
          />
        </label>
        {error && (
          <p role="alert" className="text-sm text-bad">
            {error}
          </p>
        )}
        {files.error ? (
          <p className="text-sm text-bad">{files.error.message}</p>
        ) : !files.data ? (
          <Quiet />
        ) : files.data.length ? (
          <ul className="max-h-[40vh] overflow-y-auto -mx-2" aria-label="PDFs in Files">
            {files.data.map((f) => (
              <li key={f.id ?? f.path}>
                <button type="button" disabled={busy} onClick={() => void fromFiles(f)} className="flex w-full items-center gap-3 min-h-11 px-2 rounded-[8px] text-sm text-left hover:bg-hover disabled:opacity-50 outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <FileType2 size={17} strokeWidth={1.75} className="shrink-0 text-muted" aria-hidden />
                  <span className="min-w-0 truncate">{f.name}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">No other PDFs in Files.</p>
        )}
      </div>
    </Modal>
  );
}
