/**
 * The one bar under (or over) an agent's computer, wherever it's shown: what's going on and whose computer
 * it is, Point, Draw on it, Clear marks (while the agent has any up), Teach a task, float, full screen, "…",
 * and Take control or Hand back. useViewer.tsx decides what each does; this only draws it.
 */
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Ellipsis, Eraser, Loader2, Maximize2, Minimize2, MousePointerClick, Pencil, PictureInPicture2, Video, X } from "lucide-react";
import { AgentAvatar, Menu, cx } from "../components/ui.tsx";
import { screenKey, takeDown, useMarksOn } from "./marks.ts";
import type { MenuRow, Viewer } from "./useViewer.tsx";
import "./computer.css";

/** Narrower than this, only Point, "…" and the pill have room; the rest goes in "…". */
const TIGHT = { normal: 460, small: 372 };
/** What one more button takes: Draw on it, and Clear marks, have their own only with this much room over that. */
const BUTTON = { normal: 38, small: 32 };

interface Toggle {
  label: string;
  /** it's what you're in now, so this leaves it */
  on?: boolean;
  onSelect: () => void;
}

export interface BarProps {
  viewer: Viewer;
  size?: "normal" | "small";
  /** before the words: Back, on a page */
  lead?: ReactNode;
  /** the agent's bubble, this big */
  face?: number;
  /** absent: there's no floating window here */
  float?: Toggle | null;
  full?: Toggle | null;
  /** "…" is drawn somewhere else (the floating window has it in the picture's corner) */
  noMore?: boolean;
  /** only Point and the pill have buttons of their own, whatever the room; the rest is in "…" */
  few?: boolean;
  /** closes the window this is in, from the bar */
  onClose?: () => void;
  /** the title is this page's heading */
  heading?: boolean;
  /** the screen isn't drawn over this bar, so "Turn it on" is here */
  alone?: boolean;
  /** Point, where the picture isn't live yet (a still in a chat): asks for it, and pointing starts once it is */
  onPoint?: () => void;
  /** teaching, where no agent's view this is, so the viewer offers none (a computer's page) */
  teach?: () => void;
  /** pressing and dragging the words moves the window they're in */
  onWords?: (e: React.PointerEvent) => void;
  className?: string;
}

export function ViewerMenu({ viewer: v, extra = [], className }: { viewer: Viewer; extra?: MenuRow[]; className?: string }) {
  const rows = [...extra, ...(extra.length && v.rows.length ? ["divider" as const] : []), ...v.rows];
  if (!rows.length) return null;
  return (
    <Menu
      align="right"
      items={rows}
      trigger={(open, toggle) => (
        <button type="button" data-overlay-ignore onClick={toggle} aria-expanded={open} aria-haspopup="menu" aria-label="More" title="More" className={cx(className ?? "cv-round", open && "is-open")}>
          <Ellipsis aria-hidden />
        </button>
      )}
    />
  );
}

export function ComputerBar({ viewer: v, size = "normal", lead, face, float, full, noMore, few, onClose, heading, alone, onPoint, teach: ownTeach, onWords, className }: BarProps) {
  const box = useRef<HTMLDivElement>(null);
  /** how many of Draw on it and Clear marks fit beside the rest; -1: not even the rest does */
  const [room, setRoom] = useState(2);
  const tight = few || room < 0;
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const look = () => {
      const over = el.clientWidth - TIGHT[size];
      setRoom(over < 0 ? -1 : over < BUTTON[size] ? 0 : over < 2 * BUTTON[size] ? 1 : 2);
    };
    look();
    const watch = new ResizeObserver(look);
    watch.observe(el);
    return () => watch.disconnect();
  }, [size]);

  const { control: c, words } = v;
  const Title = heading ? "h1" : "p";
  const take = c.can && v.state.shows;
  const teach = v.teach ?? ownTeach;
  // a still in a chat asks for the live picture first, and pointing starts that way once it's there
  const canPoint = !!onPoint || v.picture === "live";
  const point = (drawing: boolean) => {
    if (!onPoint) return v.point(!(v.pointing && v.drawing === drawing), drawing);
    v.prefer(drawing);
    onPoint();
  };
  const draw = () => point(true);
  const marks = useMarksOn(screenKey(v.computer.id, v.screenOf));
  const clear = v.picture === "live" && marks ? () => takeDown(v.computer.id, v.screenOf ?? null, marks.id) : null;
  // never in the floating window's bar, which is too small: they're in its "…" (useViewer.tsx has them as rows while
  // that "…" is over the picture, where this bar's own isn't)
  const own = v.where !== "float" && !tight;
  const drawHere = own && room >= 1;
  const clearHere = own && room >= (v.state.shows ? 2 : 1);
  const spare: MenuRow[] = [
    ...(!drawHere && v.state.shows && canPoint ? [{ label: "Draw on it", icon: <Pencil size={15} />, onSelect: draw }] : []),
    ...(!clearHere && clear ? [{ label: "Clear marks", icon: <Eraser size={15} />, onSelect: clear }] : []),
    ...(tight && teach ? [{ label: "Teach a task", icon: <Video size={15} />, onSelect: teach }] : []),
    ...(tight && float ? [{ label: float.label, icon: <PictureInPicture2 size={15} />, onSelect: float.onSelect }] : []),
    ...(tight && full ? [{ label: full.label, icon: full.on ? <Minimize2 size={15} /> : <Maximize2 size={15} />, onSelect: full.onSelect }] : []),
  ];
  return (
    <div ref={box} className={cx("cv-bar", size === "small" && "is-small", className)} data-testid="computer-bar">
      {lead}
      {face && v.agent && <AgentAvatar agent={v.agent} size={face} live />}
      <div className="cv-words" onPointerDown={onWords}>
        <Title className={cx("cv-title", words.needs && !c.mine && "is-needs")} title={words.title}>
          {words.title}
        </Title>
        <p className="cv-sub" title={words.sub}>
          {words.sub}
        </p>
      </div>
      {/* said out loud only when it's about who has control, not at each thing the agent does */}
      <span className="sr-only" role="status">
        {c.cutOff ? "Not connected" : c.mine ? `You have control of ${v.whose}` : c.went ? "You no longer have control" : c.by ? `${c.by} has control of ${v.whose}` : ""}
      </span>
      <span className="cv-acts">
        {v.state.shows && (
          <button type="button" className="cv-round" aria-pressed={v.pointing && !v.drawing} aria-label="Point at something" title="Point at something" disabled={!canPoint} onClick={() => point(false)}>
            <MousePointerClick aria-hidden />
          </button>
        )}
        {drawHere && v.state.shows && (
          <button type="button" className="cv-round" aria-pressed={v.drawing} aria-label="Draw on it" title="Draw on it" disabled={!canPoint} onClick={draw}>
            <Pencil aria-hidden />
          </button>
        )}
        {clearHere && clear && (
          <button type="button" className="cv-round" aria-label="Clear marks" title="Clear marks" onClick={clear}>
            <Eraser aria-hidden />
          </button>
        )}
        {!tight && teach && (
          <button type="button" className="cv-round" aria-label="Teach a task" title="Teach a task" onClick={teach}>
            <Video aria-hidden />
          </button>
        )}
        {!tight && (float || full) && (
          <span className="cv-pair">
            {float && (
              <button type="button" className="cv-round" aria-label={float.label} title={float.label} onClick={float.onSelect}>
                <PictureInPicture2 aria-hidden />
              </button>
            )}
            {full && (
              <button type="button" className="cv-round" aria-label={full.label} title={full.label} onClick={full.onSelect}>
                {full.on ? <Minimize2 aria-hidden /> : <Maximize2 aria-hidden />}
              </button>
            )}
          </span>
        )}
        {!noMore && <ViewerMenu viewer={v} extra={spare} />}
        {onClose && (
          <button type="button" className="cv-round" aria-label="Close" title="Close" onClick={onClose}>
            <X aria-hidden />
          </button>
        )}
        {v.moved && !c.mine && (
          <button type="button" className="cv-pill" onClick={v.moved.show}>
            Show it
          </button>
        )}
        {alone && v.wake && (
          <button type="button" className="cv-pill" disabled={v.wake.busy} onClick={v.wake.run}>
            {v.wake.busy && <Loader2 size={14} className="animate-spin" aria-hidden />}
            {v.wake.label}
          </button>
        )}
        {c.mine ? (
          <button type="button" className="cv-pill is-control is-main" disabled={c.busy} title="Hand back (Ctrl+Alt+Backspace)" onClick={() => void c.handBack()}>
            Hand back
          </button>
        ) : (
          (take || (c.by && v.state.shows)) && (
            <button type="button" className={cx("cv-pill is-control", words.needs && "is-main")} disabled={c.busy || !take} title={take ? undefined : words.title} onClick={() => void c.take()}>
              Take control
            </button>
          )
        )}
      </span>
    </div>
  );
}

/** What went wrong, and what was just done (a file sent), one line under the bar. */
export function BarNote({ viewer: v }: { viewer: Viewer }) {
  if (v.error) return <p className="cv-note is-bad" role="alert">{v.error}</p>;
  return v.note ? <p className="cv-note" role="status">{v.note}</p> : null;
}
