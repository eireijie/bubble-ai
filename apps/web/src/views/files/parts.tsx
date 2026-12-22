/** Small things the Files screens share. */
import { useEffect, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type ReactNode } from "react";
import { ChevronLeft, File, FileAudio, FileText, FileType2, FileVideo, Folder, Grid3x3, Image } from "lucide-react";
import type { DriveEntry } from "@bubble-ai/core/src/drive.ts";
import { cx } from "../../components/ui.tsx";
import { LAYER } from "../../components/layers.ts";
import { isTopOverlay, toBody, useOverlay } from "../../overlays.ts";
import { href } from "../../router.ts";
import { kindOf, type Crumb } from "./paths.ts";
import "./files.css";

export const fileHref = (path: string) => href({ view: "files", path: path || null });

const ICONS = { folder: Folder, doc: FileText, pdf: FileType2, image: Image, audio: FileAudio, video: FileVideo, csv: Grid3x3, text: FileText, other: File };
export function FileIcon({ entry, size = 18, className }: { entry: { kind: DriveEntry["kind"]; name: string }; size?: number; className?: string }) {
  const Icon = ICONS[kindOf(entry)];
  return <Icon size={size} strokeWidth={1.75} className={cx("shrink-0 text-muted", className)} aria-hidden />;
}

/** An icon button of the board: 32px, 44 on touch. */
export function ToolButton({ label, children, className, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button type="button" title={label} aria-label={label} {...p} className={cx("ibtn max-md:size-11! pointer-coarse:size-11! aria-pressed:bg-(--selected) aria-pressed:text-ink disabled:opacity-40", className)}>
      {children}
    </button>
  );
}

/** The 44px bar over a folder or file: Back on phones, where you are, then the actions. */
export function Bar({ crumbs, onBack, children }: { crumbs: (Crumb | { name: string; path: null })[]; onBack?: () => void; children?: ReactNode }) {
  const last = crumbs.length - 1;
  return (
    <header className="shrink-0 flex items-center gap-2 h-11 max-md:h-14 pl-6 max-md:pl-1 pr-3 max-md:pr-1 border-b border-line pt-[env(safe-area-inset-top)] box-content">
      {onBack && (
        <ToolButton label="Back" onClick={onBack} className="md:hidden! shrink-0">
          <ChevronLeft size={22} />
        </ToolButton>
      )}
      <nav aria-label="Where this is" className="min-w-0 flex items-center gap-2 text-sm">
        {crumbs.map((c, i) => (
          <span key={i} className={cx("flex items-center gap-2 min-w-0", i < last && "max-md:hidden", i < last - 2 && "hidden")}>
            {i === last ? (
              <h1 className="truncate font-semibold text-sm max-md:text-base">{c.name}</h1>
            ) : (
              <>
                {c.path === null ? (
                  <span className="truncate text-muted max-w-[12rem]">{c.name}</span>
                ) : (
                  <a href={fileHref(c.path)} className="truncate text-muted hover:text-ink max-w-[12rem] rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    {c.name}
                  </a>
                )}
                <span className="text-faint" aria-hidden>
                  /
                </span>
              </>
            )}
          </span>
        ))}
      </nav>
      <span className="ml-auto flex items-center gap-1 shrink-0">{children}</span>
    </header>
  );
}

export type MenuItem = { label: string; icon?: ReactNode; onSelect(): void; danger?: boolean } | "divider";
export interface MenuAt {
  x: number;
  y: number;
  items: MenuItem[];
  /** open leftwards from x, for a button at the right edge */
  right?: boolean;
}

/** Where a menu goes when it opens from a button. */
export const under = (el: Element, items: MenuItem[]): MenuAt => {
  const r = el.getBoundingClientRect();
  return { x: r.right, y: r.bottom + 4, items, right: true };
};

/** A menu at a point (right-click, or under a button): arrows move, Escape closes, focus goes back. */
export function PointMenu({ at, onClose }: { at: MenuAt; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [style, setStyle] = useState<CSSProperties>({ position: "fixed", visibility: "hidden", top: 0, left: 0 });
  const id = useRef(Symbol("menu")).current;
  useOverlay(id, "modal");
  const close = useRef(onClose);
  close.current = onClose;
  useLayoutEffect(() => {
    const box = ref.current!;
    const left = Math.max(8, Math.min(at.right ? at.x - box.offsetWidth : at.x, window.innerWidth - box.offsetWidth - 8));
    const top = at.y + box.offsetHeight > window.innerHeight - 8 ? Math.max(8, at.y - box.offsetHeight - 4) : at.y;
    setStyle({ position: "fixed", left, top });
  }, [at]);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const items = () => [...(ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    const first = setTimeout(() => items()[0]?.focus(), 0);
    const key = (e: KeyboardEvent) => {
      if (!isTopOverlay(id)) return;
      const list = items();
      const i = list.indexOf(document.activeElement as HTMLElement);
      if (e.key === "Escape" || e.key === "Tab") {
        e.preventDefault();
        e.stopPropagation();
        close.current();
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        list[(i + (e.key === "ArrowDown" ? 1 : -1) + list.length) % list.length]?.focus();
      } else if (e.key === "Home" || e.key === "End") {
        e.preventDefault();
        list.at(e.key === "Home" ? 0 : -1)?.focus();
      }
    };
    const away = (e: Event) => !ref.current?.contains(e.target as Node) && close.current();
    window.addEventListener("keydown", key, true);
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("resize", away);
    return () => {
      clearTimeout(first);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("pointerdown", away, true);
      window.removeEventListener("resize", away);
      // back to what opened it, unless the choice moved focus somewhere itself
      if (document.activeElement === document.body || ref.current?.contains(document.activeElement)) previous?.focus();
    };
  }, []);
  return toBody(
    <div ref={ref} role="menu" style={style} className={cx("m-menu w-max min-w-[176px] p-1.5", LAYER.menu)}>
      {at.items.map((it, i) =>
        it === "divider" ? (
          <div key={i} className="-mx-1.5 my-1 h-px bg-line" />
        ) : (
          <button
            key={it.label}
            type="button"
            role="menuitem"
            onClick={() => {
              close.current();
              it.onSelect();
            }}
            className={cx("flex w-full items-center gap-2.5 h-8 pointer-coarse:h-11 px-2.5 rounded-[8px] text-sm text-left outline-none hover:bg-hover focus-visible:bg-hover", it.danger ? "text-bad" : "text-ink")}
          >
            {it.icon && (
              <span aria-hidden className="grid place-items-center text-muted">
                {it.icon}
              </span>
            )}
            {it.label}
          </button>
        ),
      )}
    </div>,
  ) as ReactNode;
}

/** "Loading…", but only when it takes long enough to wonder. */
export function Quiet({ label = "Loading…", after = 500 }: { label?: string; after?: number }) {
  const [show, setShow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setShow(true), after);
    return () => clearTimeout(t);
  }, [after]);
  return (
    <p role="status" className="px-6 py-8 text-sm text-muted">
      {show ? label : <span className="sr-only">{label}</span>}
    </p>
  );
}

/** One line saying what's so, and the one useful button. */
export function Blank({ text, action, children }: { text: string; action?: { label: string; onClick(): void }; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-3 px-6 py-8">
      <p className="text-sm text-muted">{text}</p>
      {action && (
        <button type="button" className="btn btn-secondary max-md:h-11" onClick={action.onClick}>
          {action.label}
        </button>
      )}
      {children}
    </div>
  );
}
