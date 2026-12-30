/**
 * What was pointed at, opened over the chat (from a chip in the message box, or a sent message):
 * dimmed behind, its number and name under it, the arrow keys between them. Esc, Back or a click
 * outside closes. It closes with Back and saves the way a file preview does (FilePreview.tsx).
 */
import { useEffect, useRef, useState, type SyntheticEvent } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronLeft, ChevronRight, Download, Loader2, TriangleAlert, X } from "lucide-react";
import { SAVE_WORDS, useBackCloses, useSave } from "./FilePreview.tsx";
import { LAYER } from "./layers.ts";
import { cx } from "./ui.tsx";
import { isTopOverlay, useOverlay } from "../overlays.ts";
import { heldImage, usePicture } from "./composer/pickStore.ts";
import { pictureName, type DraftPick } from "./composer/pickText.ts";
import "./composer/picks.css";

function Picture({ pick }: { pick: DraftPick }) {
  const { url, failed } = usePicture(pick);
  if (url && !failed) return <img src={url} alt={pick.name} draggable={false} />;
  if (failed) return <div className="pv-card">Couldn't open this picture.</div>;
  if (pick.fileId)
    return (
      <div className="pv-loading" role="status" aria-label="Opening the picture">
        <Loader2 size={22} className="animate-spin" aria-hidden />
      </div>
    );
  // without a picture: the words it holds
  return (
    <div className="pv-card">
      {pick.app?.name && <small>{pick.app.name}</small>}
      {pick.text || pick.element?.value || pick.element?.name || pick.name}
    </div>
  );
}

function SavePicture({ pick }: { pick: DraftPick }) {
  const [saving, save] = useSave(pick.fileId ?? pick.id, pictureName(pick.name));
  const label = saving && saving !== "busy" ? SAVE_WORDS[saving] : "Download";
  return (
    <button type="button" className="pv-btn" onClick={() => void save(heldImage(pick))} disabled={saving === "busy"} aria-label={label} title={label}>
      {saving === "busy" ? <Loader2 size={17} className="animate-spin" /> : saving === "failed" ? <TriangleAlert size={17} /> : saving ? <Check size={17} /> : <Download size={17} strokeWidth={1.8} />}
    </button>
  );
}

const stop = (e: SyntheticEvent) => e.stopPropagation();

export function PickViewer({ picks, start, onClose }: { picks: readonly DraftPick[]; start: number; onClose: () => void }) {
  const [at, setAt] = useState(start);
  const i = Math.min(at, picks.length - 1);
  const pick = picks[i];
  const id = useRef(Symbol("pick")).current;
  const box = useRef<HTMLDivElement>(null);
  const count = useRef(picks.length);
  count.current = picks.length;
  const close = useRef(onClose);
  close.current = onClose;
  const touch = useRef<number | null>(null);
  useOverlay(id, "modal");
  useBackCloses(onClose);
  const go = (by: number) => setAt((n) => Math.max(0, Math.min(count.current - 1, Math.min(n, count.current - 1) + by)));
  // the last one was taken out while open
  useEffect(() => {
    if (!pick) close.current();
  }, [pick]);

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    box.current?.focus({ preventScroll: true });
    const key = (e: KeyboardEvent) => {
      if (!isTopOverlay(id)) return;
      if (e.key === "Escape" || e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        e.stopPropagation();
        return e.key === "Escape" ? close.current() : go(e.key === "ArrowLeft" ? -1 : 1);
      }
      if (e.key === "Tab") {
        const all = [...(box.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
        if (!all.length) return;
        e.preventDefault();
        const next = all.indexOf(document.activeElement as HTMLButtonElement) + (e.shiftKey ? -1 : 1);
        all[(next + all.length) % all.length].focus();
      }
    };
    // first in line, so Escape closes this and nothing under it
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("keydown", key, true);
      before?.focus({ preventScroll: true });
    };
  }, []);

  if (!pick || typeof document === "undefined") return null;
  const many = picks.length > 1;
  return createPortal(
    <div
      ref={box}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={`${pick.n}, ${pick.name}`}
      className={cx("pick-viewer win:top-(--wc-h)", LAYER.modal, many && "has-more")}
      // events in here aren't the message's (a swipe on the picture must not open its thread)
      onClick={(e) => (e.target === e.currentTarget && onClose(), e.stopPropagation())}
      onContextMenu={stop}
      onMouseDown={stop}
      onWheel={stop}
      onKeyDown={stop}
      onTouchStart={(e) => (stop(e), (touch.current = e.touches[0]?.clientX ?? null))}
      onTouchMove={stop}
      onTouchEnd={(e) => {
        stop(e);
        const from = touch.current;
        touch.current = null;
        const dx = (e.changedTouches[0]?.clientX ?? 0) - (from ?? 0);
        if (from !== null && Math.abs(dx) > 60) go(dx > 0 ? -1 : 1);
      }}
    >
      {/* the controls sit around the picture: close above it, the arrows beside it */}
      <div className="pv-stage" onClick={(e) => e.target === e.currentTarget && onClose()}>
        <div className="pv-tools">
          {(pick.fileId || pick.image) && <SavePicture key={pick.id} pick={pick} />}
          <button type="button" className="pv-btn" onClick={onClose} aria-label="Close" title="Close (Esc)">
            <X size={18} strokeWidth={1.8} />
          </button>
        </div>
        {many && (
          <button type="button" className="pv-btn pv-prev" onClick={() => go(-1)} disabled={i === 0} aria-label="Previous">
            <ChevronLeft size={20} />
          </button>
        )}
        <figure>
          <Picture key={pick.id} pick={pick} />
          <figcaption>
            <span className="pick-num" aria-hidden>{pick.n}</span>
            <span className="pv-name">{pick.name}</span>
          </figcaption>
        </figure>
        {many && (
          <button type="button" className="pv-btn pv-next" onClick={() => go(1)} disabled={i === picks.length - 1} aria-label="Next">
            <ChevronRight size={20} />
          </button>
        )}
      </div>
    </div>,
    document.body,
  );
}
