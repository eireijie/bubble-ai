/** Small things the Files screens share. */
import { useEffect, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type ReactNode } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, File, FileAudio, FileText, FileType2, FileVideo, Folder, Grid3x3, Image, Sheet } from "lucide-react";
import type { DriveEntry } from "@bubble-ai/core/src/drive.ts";
import { cx } from "../../components/ui.tsx";
import { LAYER } from "../../components/layers.ts";
import { isTopOverlay, toBody, useOverlay } from "../../overlays.ts";
import { hashBeside, href } from "../../router.ts";
import { kindOf, type Crumb } from "./paths.ts";
import "./files.css";

export const fileHref = (path: string) => href({ view: "files", path: path || null });

const ICONS = { folder: Folder, doc: FileText, pdf: FileType2, image: Image, audio: FileAudio, video: FileVideo, csv: Grid3x3, sheet: Sheet, text: FileText, other: File };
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

/** A folder, drawn as one. */
export const FolderGlyph = ({ size = 32 }: { size?: number }) => (
  <svg aria-hidden width={size} height={size * 0.82} viewBox="0 0 50 41" className="files-folder">
    <path d="M3 8a5 5 0 0 1 5-5h10.5a5 5 0 0 1 3.6 1.5L25 7.5h17a5 5 0 0 1 5 5V34a5 5 0 0 1-5 5H8a5 5 0 0 1-5-5z" fill="var(--folder-back)" />
    <path d="M3 15a4 4 0 0 1 4-4h36a4 4 0 0 1 4 4v19a5 5 0 0 1-5 5H8a5 5 0 0 1-5-5z" fill="var(--folder)" />
  </svg>
);

/** Back and ahead through where you've been in Files, or in Notes (never out of it). */
export function Steps({ inside = "#/files" }: { inside?: string }) {
  const may = (step: -1 | 1) => !!hashBeside(step)?.startsWith(inside);
  return (
    <span className="flex shrink-0 gap-0.5 max-md:hidden">
      <button type="button" className="files-step" aria-label="Back" title="Back" disabled={!may(-1)} onClick={() => history.back()}>
        <ChevronLeft size={19} strokeWidth={2} aria-hidden />
      </button>
      <button type="button" className="files-step" aria-label="Forward" title="Forward" disabled={!may(1)} onClick={() => history.forward()}>
        <ChevronRight size={19} strokeWidth={2} aria-hidden />
      </button>
    </span>
  );
}

/**
 * The bar over a folder or file: Back on phones, back and ahead on desktops, its name, then the
 * actions. Pressing the arrow by the name lists the folders it's in, and `about`: what can be done
 * to the folder itself.
 */
export function Bar({ crumbs, onBack, about, children }: { crumbs: (Crumb | { name: string; path: null })[]; onBack?: () => void; about?: () => MenuItem[]; children?: ReactNode }) {
  const [menu, setMenu] = useState<MenuAt | null>(null);
  const above = crumbs.slice(0, -1).reverse();
  const items = (): MenuItem[] => {
    const up: MenuItem[] = above.filter((c): c is Crumb => c.path !== null).map((c) => ({ label: c.name, icon: <Folder size={15} />, onSelect: () => location.assign(fileHref(c.path)) }));
    const own = about?.() ?? [];
    return up.length && own.length ? [...up, "divider", ...own] : [...up, ...own];
  };
  const name = crumbs.at(-1)?.name ?? "";
  return (
    <header className="files-bar">
      {onBack && (
        <ToolButton label="Back" onClick={onBack} className="md:hidden! shrink-0">
          <ChevronLeft size={22} />
        </ToolButton>
      )}
      <Steps />
      <span className="flex min-w-0 items-center gap-0.5">
        <h1 className="truncate text-[16px] font-[650] leading-6">{name}</h1>
        {items().length > 0 && (
          <button type="button" className="files-step w-6! shrink-0 text-muted max-md:hidden" aria-label={`About ${name}`} title="Folders above, and more" aria-haspopup="menu" onClick={(e) => setMenu({ ...under(e.currentTarget, items()), right: false, x: e.currentTarget.getBoundingClientRect().left })}>
            <ChevronDown size={15} strokeWidth={2} aria-hidden />
          </button>
        )}
      </span>
      <span className="ml-auto flex shrink-0 items-center gap-1">{children}</span>
      {menu && <PointMenu at={menu} onClose={() => setMenu(null)} />}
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
