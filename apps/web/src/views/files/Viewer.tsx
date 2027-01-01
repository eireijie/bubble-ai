/** Pictures, text, sound, video and tables, shown where the list was. Anything else is downloaded. */
import { useEffect, useState } from "react";
import { Download, MoreHorizontal } from "lucide-react";
import type { DriveEntry } from "@bubble-ai/core/src/drive.ts";
import { useDownload, useFileActions } from "./actions.tsx";
import { driveBlob } from "./driveApi.ts";
import { crumbs, kindOf, parseCsv, sizeLabel, type EntryKind, type Who } from "./paths.ts";
import { Bar, Blank, FileIcon, PointMenu, Quiet, ToolButton, under, type MenuAt } from "./parts.tsx";

/** past this much text a browser tab labours: download it instead */
export const PREVIEW_TEXT = 2_000_000;

const TYPES: Record<string, string> = { svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", bmp: "image/bmp", mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav", ogg: "audio/ogg", oga: "audio/ogg", flac: "audio/flac", aac: "audio/aac", mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime", webm: "video/webm", ogv: "video/ogg" };

function Content({ entry, kind }: { entry: DriveEntry; kind: EntryKind }) {
  const dl = useDownload(entry);
  const [state, setState] = useState<{ url?: string; text?: string; error?: string }>({});
  const [broken, setBroken] = useState(false);
  const words = kind === "text" || kind === "csv";
  const media = kind === "image" || kind === "audio" || kind === "video";
  const tooLong = words && (entry.size ?? 0) > PREVIEW_TEXT;
  const show = (words || media) && !tooLong;
  useEffect(() => {
    setState({});
    setBroken(false);
    if (!show) return;
    let url: string | undefined;
    let gone = false;
    driveBlob(entry.id ?? entry.path)
      .then(async (blob) => {
        if (words) return { text: await blob.text() };
        // the server may send plain bytes: the name says what they are
        const type = TYPES[entry.name.split(".").pop()!.toLowerCase()] ?? blob.type;
        return { url: (url = URL.createObjectURL(new Blob([blob], { type }))) };
      })
      .then(
        (s) => (gone ? url && URL.revokeObjectURL(url) : setState(s)),
        (e: Error) => !gone && setState({ error: e.message }),
      );
    return () => {
      gone = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [entry.id, entry.path, entry.version]);

  if (!show || broken)
    return (
      <div className="grid place-items-center gap-3 px-6 py-16 text-center">
        <FileIcon entry={entry} size={40} />
        <p className="text-sm text-muted">
          {tooLong ? "This file is too long to show here." : broken ? "This file can’t be shown here." : "No preview for this kind of file."} {sizeLabel(entry.size)}
        </p>
        <button type="button" className="btn btn-primary max-md:h-11" disabled={dl.busy} onClick={dl.start}>
          Download
        </button>
      </div>
    );
  if (state.error) return <Blank text={state.error} />;
  if (state.url === undefined && state.text === undefined) return <Quiet />;
  if (kind === "image")
    return (
      <div className="p-4 md:p-6 grid place-items-center">
        <img src={state.url} alt={entry.name} onError={() => setBroken(true)} className="max-w-full max-h-[75vh] object-contain rounded-lg" />
      </div>
    );
  if (kind === "audio") return <audio src={state.url} controls onError={() => setBroken(true)} aria-label={entry.name} className="block mx-auto mt-10 w-[min(520px,calc(100%-32px))]" />;
  if (kind === "video") return <video src={state.url} controls playsInline onError={() => setBroken(true)} aria-label={entry.name} className="block mx-auto max-w-full max-h-[75vh] mt-4" />;
  if (kind === "csv") {
    const { rows, cut } = parseCsv(state.text!, /\.tsv$/i.test(entry.name) ? "\t" : ",");
    const width = Math.max(0, ...rows.map((r) => r.length));
    if (!rows.length) return <Blank text="This file is empty." />;
    return (
      <div className="p-4 md:p-6">
        <div className="overflow-x-auto">
          <table className="border-collapse text-sm">
            <thead>
              <tr>
                {Array.from({ length: width }, (_, i) => (
                  <th key={i} className="border border-line px-3 py-2 text-left font-semibold whitespace-nowrap">
                    {rows[0][i]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.slice(1).map((r, y) => (
                <tr key={y}>
                  {Array.from({ length: width }, (_, i) => (
                    <td key={i} className="border border-line px-3 py-2 align-top max-w-[360px] break-words">
                      {r[i]}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {cut && <p className="mt-3 text-sm text-muted">Showing the first {rows.length} rows. Download for the rest.</p>}
      </div>
    );
  }
  return state.text ? <pre className="p-4 md:p-6 font-mono text-[13px] leading-relaxed whitespace-pre-wrap break-words">{state.text}</pre> : <Blank text="This file is empty." />;
}

export function Viewer({ entry, who, onBack, changed }: { entry: DriveEntry; who: Who; onBack?: () => void; changed(): void }) {
  const [menu, setMenu] = useState<MenuAt | null>(null);
  const actions = useFileActions(who, entry.path, changed);
  const dl = useDownload(entry);
  return (
    <section aria-label={entry.name} className="flex flex-1 flex-col min-w-0 min-h-0">
      <Bar crumbs={crumbs(entry.path, who)} onBack={onBack}>
        <ToolButton label="Download" disabled={dl.busy} onClick={dl.start}>
          <Download size={16} strokeWidth={1.75} />
        </ToolButton>
        <ToolButton label="More" aria-haspopup="menu" onClick={(e) => setMenu(under(e.currentTarget, actions.items(entry)))}>
          <MoreHorizontal size={16} strokeWidth={1.75} />
        </ToolButton>
      </Bar>
      <div className="min-h-0 flex-1 overflow-auto safe-bottom">
        <Content entry={entry} kind={kindOf(entry)} />
      </div>
      {menu && <PointMenu at={menu} onClose={() => setMenu(null)} />}
      {actions.dialogs}
    </section>
  );
}
