/** What's put on a page: how each mark looks, and the box around the one being moved or typed. */
import { useLayoutEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";
import { Check, GripVertical, Minus, Plus, Trash2 } from "lucide-react";
import { cx } from "../../../components/ui.tsx";
import { inside, turnOf, type Rect } from "./geometry.ts";
import { placeOf, type Mark, type Sheet } from "./model.ts";

export const TEXT_SIZES = [8, 10, 12, 14, 18, 24, 32];

function Shape({ mark, scale }: { mark: Mark; scale: number }) {
  if (mark.type === "text") return <div className="pdf-text" style={{ fontSize: (mark.size ?? 12) * scale }}>{mark.text}</div>;
  if (mark.type === "check")
    return (
      <svg viewBox="0 0 1 1" width="100%" height="100%" style={{ overflow: "visible" }}>
        <path d="M0.1 0.55 L0.4 0.85 L0.92 0.15" fill="none" stroke="#000" strokeWidth="0.14" />
      </svg>
    );
  if (mark.type === "image") return <img src={mark.data} alt="" draggable={false} style={{ width: "100%", height: "100%" }} />;
  return <div style={{ width: "100%", height: "100%", background: mark.type === "whiteout" ? "#fff" : "rgb(255 235 59 / 0.45)" }} />;
}

const NAMES: Record<Mark["type"], string> = { text: "text", check: "check mark", highlight: "highlight", whiteout: "white out", image: "signature" };

/** Marks already made on this page. Ones not sent yet can be picked up again with Select. */
export function Marks({ marks, sheet, scale, pick }: { marks: { mark: Mark; step: string | null }[]; sheet: Sheet; scale: number; pick: ((step: string) => void) | null }) {
  return (
    <>
      {marks.map(({ mark, step }) => {
        const at = placeOf(mark, sheet);
        const angle = turnOf(sheet.turn - mark.turn);
        const width = mark.width * scale;
        const height = mark.height * scale;
        const style = { left: (at.x + at.width / 2) * scale - width / 2, top: (at.y + at.height / 2) * scale - height / 2, width, height, transform: angle ? `rotate(${angle}deg)` : undefined, mixBlendMode: mark.type === "highlight" ? ("multiply" as const) : undefined };
        return pick && step ? (
          <button key={mark.id} type="button" className="pdf-mark outline-none focus-visible:ring-2 focus-visible:ring-wisp" style={{ ...style, pointerEvents: "auto", cursor: "pointer" }} aria-label={`Change the ${NAMES[mark.type]}${mark.text ? ` “${mark.text.slice(0, 40)}”` : ""}`} onClick={() => pick(step)}>
            <Shape mark={mark} scale={scale} />
          </button>
        ) : (
          <div key={mark.id} className="pdf-mark" style={style}>
            <Shape mark={mark} scale={scale} />
          </div>
        );
      })}
    </>
  );
}

/** The box that surrounds several marks (the lines of one highlight). */
export function around(marks: Rect[]): Rect {
  const x = Math.min(...marks.map((m) => m.x));
  const y = Math.min(...marks.map((m) => m.y));
  return { x, y, width: Math.max(...marks.map((m) => m.x + m.width)) - x, height: Math.max(...marks.map((m) => m.y + m.height)) - y };
}

/** Move marks together by a distance in points, keeping them on the page. */
export function moved(marks: Mark[], sheet: Sheet, dx: number, dy: number): Mark[] {
  const was = around(marks);
  const now = inside({ ...was, x: was.x + dx, y: was.y + dy }, sheet);
  return marks.map((m) => ({ ...m, x: m.x + now.x - was.x, y: m.y + now.y - was.y }));
}

/** A single mark dragged by its corner to this width and height (in points). */
export function resized(mark: Mark, sheet: Sheet, width: number, height: number): Mark {
  const room = { width: sheet.width - mark.x, height: sheet.height - mark.y };
  if (mark.type === "text") return { ...mark, width: Math.max(20, Math.min(width, room.width)) };
  if (mark.type === "check") {
    const size = Math.max(6, Math.min(Math.max(width, height), room.width, room.height, 100));
    return { ...mark, width: size, height: size };
  }
  if (mark.type === "image") {
    const w = Math.max(16, Math.min(width, room.width, (room.height * mark.width) / mark.height));
    return { ...mark, width: w, height: (w * mark.height) / mark.width };
  }
  return { ...mark, width: Math.max(4, Math.min(width, room.width)), height: Math.max(4, Math.min(height, room.height)) };
}

const PAD = 6;

export function Draft({ marks, sheet, scale, onChange, onDone, onDelete }: { marks: Mark[]; sheet: Sheet; scale: number; onChange(marks: Mark[]): void; onDone(): void; onDelete(): void }) {
  const one = marks.length === 1 ? marks[0]! : null;
  const box = around(marks);
  const field = useRef<HTMLTextAreaElement>(null);
  const drag = useRef<{ x: number; y: number; marks: Mark[]; resize: boolean } | null>(null);

  // the text box grows with what's typed
  useLayoutEffect(() => {
    const el = field.current;
    if (!el || !one) return;
    el.style.height = "0px";
    const height = el.scrollHeight / scale;
    el.style.height = "100%";
    if (Math.abs(height - one.height) > 0.5) onChange([{ ...one, height }]);
  }, [one?.text, one?.size, one?.width, scale]);
  useLayoutEffect(() => {
    if (field.current) field.current.focus({ preventScroll: true });
  }, [one?.id]);

  const start = (e: ReactPointerEvent, resize: boolean) => {
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, marks, resize };
  };
  const move = (e: ReactPointerEvent) => {
    const from = drag.current;
    if (!from) return;
    const dx = (e.clientX - from.x) / scale;
    const dy = (e.clientY - from.y) / scale;
    if (from.resize) {
      const m = from.marks[0]!;
      onChange([resized(m, sheet, m.width + dx, m.height + dy)]);
    } else onChange(moved(from.marks, sheet, dx, dy));
  };
  const end = () => (drag.current = null);
  const drags = { onPointerMove: move, onPointerUp: end, onPointerCancel: end };

  const size = one?.size ?? 12;
  const step = (dir: 1 | -1) => {
    const next = dir > 0 ? TEXT_SIZES.find((s) => s > size) : [...TEXT_SIZES].reverse().find((s) => s < size);
    if (one && next) onChange([{ ...one, size: next }]);
  };
  const below = box.y * scale < 52;
  const button = "grid place-items-center h-8 min-w-8 pointer-coarse:size-11 rounded-[8px] px-1 text-muted hover:bg-hover hover:text-ink outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40";

  return (
    <div data-draft>
      <div
        className={cx("pdf-draft", one?.type === "highlight" && "mix-blend-multiply")}
        style={{ left: box.x * scale - PAD, top: box.y * scale - PAD, width: box.width * scale, height: box.height * scale, padding: PAD }}
        tabIndex={one?.type === "text" ? -1 : 0}
        role="group"
        aria-label={`Your ${NAMES[marks[0]!.type]}. Arrow keys move it.`}
        onPointerDown={(e) => !(e.target instanceof HTMLTextAreaElement) && start(e, false)}
        {...drags}
      >
        <div style={{ position: "relative", width: "100%", height: "100%" }}>
          {one?.type === "text" ? (
            <textarea
              ref={field}
              aria-label="Text to add"
              placeholder="Type here"
              className="pdf-text"
              style={{ fontSize: size * scale }}
              value={one.text ?? ""}
              onChange={(e) => onChange([{ ...one, text: e.target.value }])}
            />
          ) : (
            marks.map((m) => (
              <div key={m.id} style={{ position: "absolute", left: (m.x - box.x) * scale, top: (m.y - box.y) * scale, width: m.width * scale, height: m.height * scale }}>
                <Shape mark={m} scale={scale} />
              </div>
            ))
          )}
        </div>
        {one && <span className="pdf-handle" aria-hidden onPointerDown={(e) => start(e, true)} {...drags} />}
      </div>
      <div
        role="toolbar"
        aria-label={`This ${NAMES[marks[0]!.type]}`}
        className="absolute flex items-center gap-0.5 p-1 rounded-[10px] border border-line bg-card text-ink shadow-[var(--shadow-float)] whitespace-nowrap z-10"
        style={{ left: Math.max(0, Math.min(box.x * scale, sheet.width * scale - (one?.type === "text" ? 196 : 112))), top: below ? (box.y + box.height) * scale + 12 : box.y * scale - 48 }}
      >
        <button type="button" className={cx(button, "cursor-move touch-none")} aria-label="Drag to move" title="Drag to move" onPointerDown={(e) => start(e, false)} {...drags}>
          <GripVertical size={15} aria-hidden />
        </button>
        {one?.type === "text" && (
          <>
            <button type="button" className={button} aria-label="Smaller text" title="Smaller text" disabled={size <= TEXT_SIZES[0]!} onClick={() => step(-1)}>
              <Minus size={15} aria-hidden />
            </button>
            <span className="text-xs tabular-nums w-6 text-center" aria-label={`Text size ${size}`}>{size}</span>
            <button type="button" className={button} aria-label="Larger text" title="Larger text" disabled={size >= TEXT_SIZES.at(-1)!} onClick={() => step(1)}>
              <Plus size={15} aria-hidden />
            </button>
          </>
        )}
        <button type="button" className={button} aria-label="Delete" title="Delete" onClick={onDelete}>
          <Trash2 size={15} aria-hidden />
        </button>
        <button type="button" className={button} aria-label="Done" title="Done" onClick={onDone}>
          <Check size={16} aria-hidden />
        </button>
      </div>
    </div>
  );
}
