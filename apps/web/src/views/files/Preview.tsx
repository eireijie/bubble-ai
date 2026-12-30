/** A file's picture on its card. It's asked for once the card is on screen, and a plain icon stands in until then. */
import { useEffect, useRef, useState } from "react";
import type { DriveEntry } from "@bubble-ai/core/src/drive.ts";
import { FileIcon } from "./parts.tsx";
import { askPreview, hasPreview, madeAlready, previewKey, type Preview } from "./previews.ts";

export function Drawn({ preview: p }: { preview: Preview }) {
  if (p.kind === "picture") return <img src={p.url} alt="" draggable={false} className="size-full object-cover" />;
  if (p.kind === "page") return <img src={p.url} alt="" draggable={false} className="fp-page object-cover object-top" />;
  if (p.kind === "words")
    return (
      <span className="fp-page fp-words" data-code={p.code || undefined}>
        <span>
          {p.lines.map((l, i) => (
            <span key={i} data-head={l.head || undefined}>
              {l.text || " "}
            </span>
          ))}
        </span>
      </span>
    );
  const cols = Math.min(4, Math.max(1, ...p.rows.map((r) => r.length)));
  return (
    <span className="fp-table" style={{ gridTemplateColumns: `1.5fr ${"1fr ".repeat(cols - 1)}` }}>
      {p.rows.slice(0, 7).flatMap((r, y) =>
        Array.from({ length: cols }, (_, x) => (
          <span key={`${y}:${x}`} data-head={y === 0 || undefined}>
            {r[x]?.slice(0, 40)}
          </span>
        )),
      )}
    </span>
  );
}

export function FilePreview({ entry }: { entry: DriveEntry }) {
  const box = useRef<HTMLSpanElement>(null);
  const key = previewKey(entry);
  const [state, setState] = useState<{ key: string; preview: Preview | null } | null>(null);
  useEffect(() => {
    if (!hasPreview(entry) || madeAlready(entry) !== undefined) return;
    let stop = () => {};
    const seen = new IntersectionObserver(
      ([at]) => {
        stop();
        stop = at?.isIntersecting ? askPreview(entry, (preview) => setState({ key, preview })) : () => {};
      },
      { rootMargin: "160px" },
    );
    seen.observe(box.current!);
    return () => {
      seen.disconnect();
      stop();
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const preview = state?.key === key ? state.preview : (madeAlready(entry) ?? null);
  return (
    <span ref={box} className="fp" aria-hidden>
      {preview ? <Drawn preview={preview} /> : <FileIcon entry={entry} size={34} className="self-center" />}
    </span>
  );
}
