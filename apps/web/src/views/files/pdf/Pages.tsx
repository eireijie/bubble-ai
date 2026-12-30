/** The pages, one under another. Only the ones on or near the screen are in the document at all. */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { clampZoom, fitScale, itemAt, nearRange, stack } from "./geometry.ts";
import type { Sheet } from "./model.ts";
import { PageView, type Board } from "./PageView.tsx";

const GAP = 16;

/** The size of an element, kept up to date. */
export function useSize() {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setSize((s) => (s.width === el.clientWidth && s.height === el.clientHeight ? s : { width: el.clientWidth, height: el.clientHeight }));
    read();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(read);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  return { ref, ...size };
}

export function Pages({ board, sheets, zoom, onZoom, phone, goto, onCurrent }: {
  board: Board;
  sheets: Sheet[];
  zoom: number;
  onZoom(change: (zoom: number) => number): void;
  phone: boolean;
  /** scroll to this page; `n` changes each time it's asked */
  goto: { key: string; n: number } | null;
  onCurrent(index: number): void;
}) {
  const { ref, width, height } = useSize();
  const [top, setTop] = useState(0);
  const pad = phone ? 8 : 22;
  const widest = Math.max(1, ...sheets.map((s) => s.width));
  const scale = fitScale(width, widest, phone) * zoom;
  const places = stack(sheets.map((s) => s.height * scale), phone ? 8 : GAP, pad);
  // room under the last page for the box that asks an agent
  const total = places.total + 80;
  const across = Math.max(width, widest * scale + pad * 2);
  const [first, last] = nearRange(places, top, height, Math.max(200, height * 0.75));
  const current = itemAt(places, top + height / 3);

  useEffect(() => onCurrent(current), [current, sheets.length]);

  useEffect(() => {
    const i = sheets.findIndex((s) => s.key === goto?.key);
    if (i >= 0 && ref.current) ref.current.scrollTop = places.tops[i]! - pad;
  }, [goto]);

  // zooming keeps what's in the middle in the middle
  const was = useRef(scale);
  useLayoutEffect(() => {
    const el = ref.current;
    const ratio = scale / was.current;
    was.current = scale;
    if (!el || !Number.isFinite(ratio) || Math.abs(ratio - 1) < 0.001 || !el.scrollTop && !el.scrollLeft) return;
    el.scrollTop = (el.scrollTop + el.clientHeight / 2) * ratio - el.clientHeight / 2;
    el.scrollLeft = (el.scrollLeft + el.clientWidth / 2) * ratio - el.clientWidth / 2;
  }, [scale]);

  // pinch (a trackpad sends it as Ctrl-wheel), Cmd-wheel, and two fingers on a screen
  const change = useRef(onZoom);
  change.current = onZoom;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const by = Math.exp(-Math.max(-25, Math.min(25, e.deltaY)) * 0.01);
      change.current((z) => clampZoom(z * by));
    };
    let apart = 0;
    const span = (t: TouchList) => Math.hypot(t[0]!.clientX - t[1]!.clientX, t[0]!.clientY - t[1]!.clientY);
    const start = (e: TouchEvent) => (apart = e.touches.length === 2 ? span(e.touches) : 0);
    const pinch = (e: TouchEvent) => {
      if (e.touches.length !== 2 || !apart) return;
      e.preventDefault();
      const now = span(e.touches);
      const by = now / apart;
      apart = now;
      change.current((z) => clampZoom(z * by));
    };
    el.addEventListener("wheel", wheel, { passive: false });
    el.addEventListener("touchstart", start, { passive: true });
    el.addEventListener("touchmove", pinch, { passive: false });
    return () => {
      el.removeEventListener("wheel", wheel);
      el.removeEventListener("touchstart", start);
      el.removeEventListener("touchmove", pinch);
    };
  }, []);

  return (
    <div ref={ref} data-scroller className="pdf-desk flex-1 min-w-0 min-h-0 overflow-auto" style={{ touchAction: "pan-x pan-y" }} onScroll={(e) => setTop(e.currentTarget.scrollTop)}>
      <div className="relative" style={{ width: across, height: total }}>
        {width > 0 &&
          sheets.slice(first, last + 1).map((s, i) => (
            <PageView key={s.key} board={board} sheet={s} index={first + i} total={sheets.length} scale={scale} style={{ top: places.tops[first + i], left: (across - s.width * scale) / 2 }} />
          ))}
      </div>
    </div>
  );
}
