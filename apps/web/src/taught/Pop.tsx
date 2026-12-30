import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Modal } from "../components/ui.tsx";

const FOCUSABLE = 'button:not(:disabled), input:not([tabindex="-1"]):not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href]';
const phone = () => typeof window !== "undefined" && !!window.matchMedia?.("(max-width: 767px)").matches;

/**
 * A small panel by what was pressed (a sheet on a phone). Clicking elsewhere or Done keeps what's in
 * it, Escape drops it; the keyboard stays inside and goes back where it came from.
 */
export function Pop({ anchor, label, onClose, children }: { anchor: HTMLElement; label: string; /** false: don't close, something in it needs putting right */ onClose(how: "keep" | "drop"): boolean; children: ReactNode }) {
  const sheet = useRef(phone()).current;
  const ref = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<CSSProperties>({ top: 0, left: 0, opacity: 0 });
  const latest = useRef(onClose);
  latest.current = onClose;

  useLayoutEffect(() => {
    if (sheet) return;
    const put = () => {
      const a = anchor.getBoundingClientRect();
      const h = ref.current?.offsetHeight ?? 0;
      const w = ref.current?.offsetWidth ?? 280;
      const up = a.bottom + 6 + h > window.innerHeight - 8 && a.top - 6 - h > 8;
      setPlace({ top: up ? a.top - 6 - h : a.bottom + 6, left: Math.max(8, Math.min(a.left, window.innerWidth - w - 8)) });
    };
    put();
    const size = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(put);
    if (ref.current) size?.observe(ref.current);
    window.addEventListener("resize", put);
    window.addEventListener("scroll", put, true);
    return () => {
      size?.disconnect();
      window.removeEventListener("resize", put);
      window.removeEventListener("scroll", put, true);
    };
  }, [anchor, sheet]);

  useEffect(() => {
    if (sheet) return;
    ref.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus();
    const outside = (e: Event) => {
      if (ref.current?.contains(e.target as Node) || anchor.contains(e.target as Node)) return;
      latest.current("keep");
    };
    window.addEventListener("pointerdown", outside, true);
    return () => window.removeEventListener("pointerdown", outside, true);
  }, [anchor, sheet]);

  if (sheet)
    return (
      <Modal title={label} label={label} headerless still onClose={() => void latest.current("keep")} className="tt-sheet">
        {children}
      </Modal>
    );

  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (latest.current("drop")) anchor.focus();
      return;
    }
    if (e.key !== "Tab" || !ref.current) return;
    const all = [...ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.getClientRects().length > 0);
    const at = all.indexOf(document.activeElement as HTMLElement);
    if ((e.shiftKey && at <= 0) || (!e.shiftKey && at === all.length - 1)) {
      e.preventDefault();
      all[e.shiftKey ? all.length - 1 : 0]?.focus();
    }
  };
  return createPortal(
    <div ref={ref} className="tt-pop" role="dialog" aria-label={label} style={place} onKeyDown={onKey}>
      {children}
    </div>,
    document.body,
  );
}
