/** The pages, small: to get around, and to put them in another order. */
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Ellipsis } from "lucide-react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { cx } from "../../../components/ui.tsx";
import { under, type MenuAt, type MenuItem } from "../parts.tsx";
import { itemAt, nearRange, stack } from "./geometry.ts";
import type { Sheet } from "./model.ts";
import type { PdfJs } from "./pdfjs.ts";
import { usePicture } from "./PageView.tsx";
import { useSize } from "./Pages.tsx";

const W = 78;

function Picture({ lib, pdf, sheet }: { lib: PdfJs; pdf: PDFDocumentProxy; sheet: Sheet }) {
  const { host } = usePicture(pdf, sheet.src, sheet.turn, W, lib.AnnotationMode.ENABLE);
  return <div ref={host} className="absolute inset-0" />;
}

/** `order` moved so that the page at `from` sits before the one now at `to` (to = length: at the end). */
export function reordered<T>(order: T[], from: number, to: number): T[] {
  const out = [...order];
  const [it] = out.splice(from, 1);
  out.splice(to > from ? to - 1 : to, 0, it!);
  return out;
}

export function Thumbs({ lib, pdf, sheets, current, canEdit, grid, className, onGo, onMove, menu, onMenu, onDelete }: {
  lib: PdfJs;
  pdf: PDFDocumentProxy;
  sheets: Sheet[];
  current: number;
  canEdit: boolean;
  /** side by side (the phone's sheet) rather than a column */
  grid?: boolean;
  className?: string;
  onGo(key: string): void;
  onMove(from: number, to: number): void;
  menu(index: number): MenuItem[];
  onMenu(at: MenuAt): void;
  onDelete(index: number): void;
}) {
  const { ref, width, height } = useSize();
  const [top, setTop] = useState(0);
  const per = grid ? Math.max(1, Math.floor((width || 350) / 112)) : 1;
  const rows: Sheet[][] = [];
  for (let i = 0; i < sheets.length; i += per) rows.push(sheets.slice(i, i + per));
  const tall = (s: Sheet) => Math.min(160, (W * s.height) / s.width);
  const places = stack(rows.map((r) => Math.max(...r.map(tall)) + 24), 16, 20);
  const [first, last] = nearRange(places, top, height || 600, 300);

  // keep the page being looked at in sight
  useEffect(() => {
    const el = ref.current;
    if (!el || grid) return;
    const at = places.tops[current] ?? 0;
    const end = at + tall(sheets[current] ?? sheets[0]!) + 24;
    if (at < el.scrollTop) el.scrollTop = at - 16;
    else if (end > el.scrollTop + el.clientHeight) el.scrollTop = end - el.clientHeight + 16;
  }, [current]);

  // dragging with a mouse or pen; fingers scroll, and use the page's menu to move it
  const drag = useRef<{ from: number; y: number; on: boolean } | null>(null);
  const [drop, setDrop] = useState<number | null>(null);
  const dropAt = useRef<number | null>(null);
  const down = (e: ReactPointerEvent, from: number) => {
    if (!canEdit || grid || e.pointerType === "touch" || e.button !== 0) return;
    drag.current = { from, y: e.clientY, on: false };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const move = (e: ReactPointerEvent) => {
    const d = drag.current;
    const el = ref.current;
    if (!d || !el || (!d.on && Math.abs(e.clientY - d.y) < 6)) return;
    d.on = true;
    const box = el.getBoundingClientRect();
    if (e.clientY < box.top + 40) el.scrollTop -= 14;
    if (e.clientY > box.bottom - 40) el.scrollTop += 14;
    const y = e.clientY - box.top + el.scrollTop;
    const i = itemAt(places, y);
    dropAt.current = y > places.tops[i]! + tall(sheets[i]!) / 2 ? i + 1 : i;
    setDrop(dropAt.current);
  };
  const wasDragged = useRef(false);
  const up = () => {
    const d = drag.current;
    drag.current = null;
    setDrop(null);
    wasDragged.current = !!d?.on;
    const to = dropAt.current;
    if (d?.on && to !== null && to !== d.from && to !== d.from + 1) onMove(d.from, to);
  };

  return (
    <div ref={ref} className={cx("overflow-y-auto overflow-x-hidden", className)} onScroll={(e) => setTop(e.currentTarget.scrollTop)}>
      <ul className="relative" style={{ height: places.total }} aria-label="Pages">
        {rows.slice(first, last + 1).map((row, r) =>
          row.map((sheet, c) => {
            const i = (first + r) * per + c;
            return (
              <li key={sheet.key} className="absolute flex justify-center" style={{ top: places.tops[first + r], left: `${(c / per) * 100}%`, width: `${100 / per}%` }} aria-setsize={sheets.length} aria-posinset={i + 1}>
                <button
                  type="button"
                  data-thumb={sheet.key}
                  aria-label={`Page ${i + 1}`}
                  aria-current={i === current ? "page" : undefined}
                  className={cx("flex flex-col items-center gap-1.5 text-xs outline-none group", i === current ? "text-ink" : "text-faint")}
                  onClick={() => !wasDragged.current && onGo(sheet.key)}
                  onPointerDown={(e) => ((wasDragged.current = false), down(e, i))}
                  onPointerMove={move}
                  onPointerUp={up}
                  onPointerCancel={up}
                  onContextMenu={(e) => canEdit && (e.preventDefault(), onMenu({ x: e.clientX, y: e.clientY, items: menu(i) }))}
                  onKeyDown={(e) => {
                    const step = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
                    if (step && e.altKey && canEdit) {
                      e.preventDefault();
                      if (i + step >= 0 && i + step < sheets.length) onMove(i, step > 0 ? i + 2 : i - 1);
                    } else if (step) {
                      e.preventDefault();
                      const next = sheets[i + step];
                      if (next) (onGo(next.key), requestAnimationFrame(() => ref.current?.querySelector<HTMLElement>(`[data-thumb="${next.key}"]`)?.focus()));
                    } else if ((e.key === "Delete" || e.key === "Backspace") && canEdit) (e.preventDefault(), onDelete(i));
                  }}
                >
                  <span className={cx("relative block overflow-hidden rounded-[4px] bg-white group-focus-visible:ring-2 group-focus-visible:ring-ring", i === current && "outline-2 outline-offset-2 outline-wisp")} style={{ width: W, height: tall(sheet) }}>
                    <Picture lib={lib} pdf={pdf} sheet={sheet} />
                  </span>
                  {i + 1}
                </button>
                {grid && canEdit && (
                  <button type="button" className="ibtn size-11! absolute -right-0 bottom-[-12px]" aria-label={`Change page ${i + 1}`} aria-haspopup="menu" onClick={(e) => onMenu(under(e.currentTarget, menu(i)))}>
                    <Ellipsis size={16} aria-hidden />
                  </button>
                )}
              </li>
            );
          }),
        )}
        {drop !== null && <li aria-hidden className="absolute left-4 right-4 h-0.5 rounded-full bg-wisp" style={{ top: drop < sheets.length ? places.tops[drop]! - 9 : places.total - 12 }} />}
      </ul>
    </div>
  );
}
