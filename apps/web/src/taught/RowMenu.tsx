import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronLeft, ChevronRight, Ellipsis } from "lucide-react";
import { LAYER } from "../components/layers.ts";
import { cx } from "../components/ui.tsx";

export interface MenuItem {
  key: string;
  label: string;
  icon?: ReactNode;
  /** a thing that's on or off, or one of a set */
  checked?: boolean;
  disabled?: boolean;
  danger?: boolean;
  /** a line above it */
  line?: boolean;
  onSelect?: () => void;
  /** a second page of choices under its name */
  sub?: MenuItem[];
}

const ITEMS = '[role^="menuitem"]:not(:disabled)';

/** The quiet "…": a menu that the keyboard can use all of, where one item may open a page of its own. */
export function RowMenu({ label, items, className, size = 16 }: { label: string; items: MenuItem[]; className?: string; size?: number }) {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState<string | null>(null);
  const [place, setPlace] = useState<CSSProperties>({ top: 0, left: 0, opacity: 0 });
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const from = useRef<string | null>(null);
  const sub = page ? items.find((i) => i.key === page) : undefined;
  const list = sub?.sub ?? items;

  const close = (back = true) => {
    setOpen(false);
    setPage(null);
    if (back) button.current?.focus();
  };

  useLayoutEffect(() => {
    if (!open || !button.current || !menu.current) return;
    const r = button.current.getBoundingClientRect();
    const h = menu.current.offsetHeight;
    const w = menu.current.offsetWidth;
    const up = r.bottom + 4 + h > window.innerHeight - 8 && r.top - 4 - h > 8;
    setPlace({ top: up ? r.top - 4 - h : Math.max(8, Math.min(r.bottom + 4, window.innerHeight - h - 8)), left: Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8)) });
  }, [open, page, list.length]);

  // opening, and going into or back from a page, puts the keyboard where it was headed
  useEffect(() => {
    if (!open) return;
    const at = from.current ? menu.current?.querySelector<HTMLElement>(`[data-key="${from.current}"]`) : null;
    from.current = null;
    (at ?? menu.current?.querySelector<HTMLElement>(page ? '[data-back]' : ITEMS))?.focus();
  }, [open, page]);

  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => !menu.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node) && close(false);
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("scroll", outside, true);
    window.addEventListener("resize", outside);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("scroll", outside, true);
      window.removeEventListener("resize", outside);
    };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const onKey = (e: KeyboardEvent) => {
    const all = [...(menu.current?.querySelectorAll<HTMLElement>(ITEMS) ?? [])];
    const at = all.indexOf(document.activeElement as HTMLElement);
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (step || e.key === "Home" || e.key === "End") {
      e.preventDefault();
      const next = step ? all[(at + step + all.length) % all.length] : all[e.key === "Home" ? 0 : all.length - 1];
      next?.focus();
    } else if (e.key === "Escape" || (e.key === "ArrowLeft" && page)) {
      e.preventDefault();
      e.stopPropagation();
      if (page) {
        from.current = page;
        setPage(null);
      } else close();
    } else if (e.key === "ArrowRight") {
      const key = (document.activeElement as HTMLElement | null)?.dataset.sub;
      if (key) {
        e.preventDefault();
        setPage(key);
      }
    } else if (e.key === "Tab") close();
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        className={cx("tt-more", className)}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        data-focus="more"
        onClick={() => {
          setPlace({ top: 0, left: 0, opacity: 0 });
          setPage(null);
          setOpen((o) => !o);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && !open) {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        <Ellipsis size={size} strokeWidth={2} aria-hidden />
      </button>
      {open &&
        createPortal(
          <div ref={menu} role="menu" aria-label={sub?.label ?? label} className={cx("m-menu tt-menu", LAYER.menu)} style={place} onKeyDown={onKey}>
            {sub && (
              <button
                type="button"
                role="menuitem"
                data-back
                tabIndex={-1}
                onClick={() => {
                  from.current = page;
                  setPage(null);
                }}
              >
                <ChevronLeft size={16} aria-hidden />
                <span className="tt-grow">{sub.label}</span>
              </button>
            )}
            {list.map((item) => (
              <div key={item.key} role="none">
                {item.line && <div className="tt-menu-line" role="separator" />}
                <button
                  type="button"
                  role={item.checked === undefined ? "menuitem" : sub ? "menuitemradio" : "menuitemcheckbox"}
                  aria-checked={item.checked}
                  aria-haspopup={item.sub ? "menu" : undefined}
                  data-key={item.key}
                  data-sub={item.sub ? item.key : undefined}
                  disabled={item.disabled}
                  tabIndex={-1}
                  className={item.danger ? "tt-danger" : undefined}
                  onClick={() => {
                    if (item.sub) return setPage(item.key);
                    close();
                    item.onSelect?.();
                  }}
                >
                  {item.icon}
                  <span className="tt-grow">{item.label}</span>
                  {item.checked && <Check size={16} aria-hidden />}
                  {item.sub && <ChevronRight size={15} aria-hidden />}
                </button>
              </div>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}
