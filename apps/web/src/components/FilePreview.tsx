import { useEffect, useRef, useState } from "react";
import { Check, Download, Loader2, TriangleAlert } from "lucide-react";
import { fileBlob } from "../api.ts";
import { saveBlob, type Saved } from "../save.ts";
import { Modal } from "./ui.tsx";
import { fileKind } from "./fileKind.ts";
import { renderMarkdown } from "../markdown.ts";

/** a text preview shows this much; the rest is in the download */
export const TEXT_PREVIEW_BYTES = 200_000;

const MIME: Record<"image" | "pdf", (name: string) => string> = {
  image: (n) => `image/${n.toLowerCase().match(/\.(\w+)$/)?.[1]?.replace("jpg", "jpeg") ?? "png"}`,
  pdf: () => "application/pdf",
};

/** Save a chat file on this device (see saveBlob). */
export async function downloadFile(id: string, name: string, blob?: Blob): Promise<Saved> {
  return saveBlob(blob ?? (await fileBlob(id)), name);
}

export type SaveState = "busy" | Saved | "failed" | null;

/** What a Download says after it's clicked: busy, then how it went for a moment. */
export const SAVE_WORDS: Record<Exclude<SaveState, "busy" | null>, string> = { saved: "Saved", started: "Downloaded", failed: "Couldn't save" };

/** A Download's state: `run` saves, and the result shows for a moment before it goes back. */
export function useSave(id: string, name: string) {
  const [state, setState] = useState<SaveState>(null);
  useEffect(() => {
    if (state === null || state === "busy") return;
    const t = setTimeout(() => setState(null), 2500);
    return () => clearTimeout(t);
  }, [state]);
  const run = async (blob?: Blob) => {
    if (state === "busy") return;
    setState("busy");
    try {
      setState(await downloadFile(id, name, blob));
    } catch {
      setState("failed");
    }
  };
  return [state, run] as const;
}

/**
 * Back (the phone's back button or gesture, the browser's) closes the preview and nothing else:
 * opening it adds a history entry at the same address, so Back takes that one off and leaves the
 * chat or thread under it open. Closed some other way, it takes its own entry back off.
 */
export function useBackCloses(onClose: () => void) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    open++;
    // a preview that just closed and opened again (React's dev double run) keeps the entry it had
    if (!history.state?.wispPreview) history.pushState({ ...(history.state ?? {}), wispPreview: true }, "");
    let popped = false;
    const onPop = () => {
      if (history.state?.wispPreview) return;
      popped = true;
      close.current();
    };
    window.addEventListener("popstate", onPop);
    return () => {
      open--;
      window.removeEventListener("popstate", onPop);
      // closed with X, Escape or a tap outside, and still on its own entry: step back off it
      setTimeout(() => {
        if (!open && !popped && history.state?.wispPreview) history.back();
      }, 0);
    };
  }, []);
}
let open = 0;

type Loaded ={ kind: "image" | "pdf"; url: string; blob: Blob } | { kind: "text"; text: string; cut: boolean; blob: Blob };

/** A file from a chat, opened: the picture, the PDF or the text, with Download. */
export function FilePreview({ id, name, onClose }: { id: string; name: string; onClose: () => void }) {
  const [file, setFile] = useState<Loaded | null>(null);
  const [failed, setFailed] = useState(false);
  const [saving, save] = useSave(id, name);
  useBackCloses(onClose);

  useEffect(() => {
    let url: string | null = null;
    let gone = false;
    const kind = fileKind(name);
    fileBlob(id).then(
      async (blob) => {
        if (gone) return;
        if (kind === "image" || kind === "pdf") {
          url = URL.createObjectURL(new Blob([blob], { type: MIME[kind](name) }));
          setFile({ kind, url, blob });
        } else {
          const text = await blob.slice(0, TEXT_PREVIEW_BYTES).text();
          if (!gone) setFile({ kind: "text", text, cut: blob.size > TEXT_PREVIEW_BYTES, blob });
        }
      },
      () => !gone && setFailed(true),
    );
    return () => {
      gone = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [id, name]);

  return (
    <Modal title={<span className="block truncate pr-3">{name}</span>} label={name} onClose={onClose} wide>
      <div className="min-h-40 rounded-2xl bg-card overflow-hidden">
        {failed ? (
          <p className="p-5 text-sm text-muted">Couldn't open this file.</p>
        ) : !file ? (
          <div className="h-40 grid place-items-center text-muted" role="status" aria-label="Opening the file">
            <Loader2 size={20} className="animate-spin" />
          </div>
        ) : file.kind !== "text" ? (
          file.kind === "image" ? <img src={file.url} alt={name} className="block mx-auto max-h-[65vh] max-w-full object-contain" /> : <iframe src={file.url} title={name} className="block w-full h-[65vh] bg-white" />
        ) : /\.(md|markdown)$/i.test(name) ? (
          <div className="max-h-[65vh] overflow-auto p-4">
            {/* its links to files and notes stay in the app too: in a chat the message they came with opens them (useFileLinks.tsx) */}
            <div className="prose-w text-[14.5px]" dangerouslySetInnerHTML={{ __html: renderMarkdown(file.text, { stripFrontmatter: true, files: {} }) }} />
            {file.cut && <p className="pt-3 text-sm text-muted">Showing the start. Download it for the rest.</p>}
          </div>
        ) : (
          <pre className="max-h-[65vh] overflow-auto p-4 text-[13px] leading-relaxed font-mono whitespace-pre-wrap break-words">
            {file.text}
            {file.cut && <span className="block pt-3 text-muted font-sans">Showing the start. Download it for the rest.</span>}
          </pre>
        )}
      </div>
      <div className="mt-4 flex justify-end">
        <button onClick={() => void save(file?.blob)} disabled={saving === "busy" || failed} aria-busy={saving === "busy"} className="h-10 px-4 rounded-[8px] border border-control-line bg-control font-medium hover:bg-hover inline-flex items-center gap-2 disabled:opacity-50">
          {saving === "busy" ? <Loader2 size={16} className="animate-spin" /> : saving === "failed" ? <TriangleAlert size={16} className="text-muted" /> : saving ? <Check size={16} className="text-ok" /> : <Download size={16} />}
          <span role="status">{saving && saving !== "busy" ? SAVE_WORDS[saving] : "Download"}</span>
        </button>
      </div>
    </Modal>
  );
}
