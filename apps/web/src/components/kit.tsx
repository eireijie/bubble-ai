import type { ButtonHTMLAttributes, ReactNode, Ref } from "react";
import { ChevronRight } from "lucide-react";
import { useInPopup } from "./SettingsDialog.tsx";
import { cx } from "./ui.tsx";

/**
 * The pieces the December 2026 boards are drawn with, so every place looks like one app: a title
 * line, soft cards whose rows are parted by a short line, pill buttons and round glass ones. Sizes
 * are the boards' on desktops; under a finger everything you press is at least 44px.
 */

/** The top of a pop-up or page: its name, what you can do, and (on phones) Back. The pop-up draws its own close button. */
export function PopTop({ title, back, children }: { title: ReactNode; back?: ReactNode; children?: ReactNode }) {
  const popup = !!useInPopup();
  return (
    <header className={cx("kit-top", popup && "in-pop")}>
      {back}
      <h1 className="min-w-0 flex-1 truncate">{title}</h1>
      {children}
    </header>
  );
}

/** The quiet words over a group. */
export function Label({ children, className, as: Tag = "h2" }: { children: ReactNode; className?: string; as?: "h2" | "h3" | "div" }) {
  return <Tag className={cx("kit-label", className)}>{children}</Tag>;
}

/** Rows in one soft card. */
export function KitCard({ children, className, label, as: Tag = "div" }: { children: ReactNode; className?: string; label?: string; as?: "div" | "ul" }) {
  return (
    <Tag className={cx("kit-card", className)} aria-label={label}>
      {children}
    </Tag>
  );
}

/**
 * One row: an icon or a face, what it is, a second line when it says something, and the control at
 * the end. With `onClick` or `href` the whole row is the button and a chevron says it opens.
 */
export function KitRow({ icon, label, sub, tone, end, value, onClick, href, title, disabled }: { icon?: ReactNode; label: ReactNode; sub?: ReactNode; tone?: "ok" | "needs" | "bad"; end?: ReactNode; /** quiet words before the chevron or control */ value?: ReactNode; onClick?: () => void; href?: string; title?: string; disabled?: boolean }) {
  const inner = (
    <>
      {icon && <span className="kit-row-icon">{icon}</span>}
      <span className="min-w-0 flex-1">
        <span className="block text-[14px] leading-5 max-md:text-[16px] max-md:leading-6">{label}</span>
        {sub && <span className={cx("block text-[12.5px] leading-[17px] max-md:text-[13.5px]", tone === "ok" ? "text-ok" : tone === "needs" ? "text-st-needs" : tone === "bad" ? "text-bad" : "text-faint")}>{sub}</span>}
      </span>
      {value !== undefined && <span className="max-w-[55%] truncate text-[13.5px] text-muted">{value}</span>}
      {end}
      {(onClick || href) && end === undefined && <ChevronRight size={15} strokeWidth={2} className="shrink-0 text-faint" aria-hidden />}
    </>
  );
  if (href)
    return (
      <a href={href} title={title} className="kit-row is-press">
        {inner}
      </a>
    );
  if (onClick)
    return (
      <button type="button" onClick={onClick} title={title} disabled={disabled} className="kit-row is-press">
        {inner}
      </button>
    );
  return (
    <div className="kit-row" title={title}>
      {inner}
    </div>
  );
}

/** On or off. When it can't be changed, the row says why (`sub`); the switch only dims. */
export function Switch({ on, onChange, label, disabled }: { on: boolean; onChange: (on: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)} className="kit-switch">
      <span aria-hidden />
    </button>
  );
}

/** One of a few, side by side. `fill` spreads them over the whole width. Changes at once, with no motion. */
export function Seg<T extends string>({ value, options, onChange, label, fill, disabled }: { value: T | null; options: readonly (readonly [T, ReactNode])[]; onChange: (v: T) => void; label: string; fill?: boolean; disabled?: boolean }) {
  const move = (e: React.KeyboardEvent, i: number) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = (i + step + options.length) % options.length;
    onChange(options[next][0]);
    (e.currentTarget.parentElement?.children[next] as HTMLElement | undefined)?.focus();
  };
  const at = options.findIndex(([v]) => v === value);
  return (
    <div role="radiogroup" aria-label={label} className={cx("kit-seg", fill && "is-fill")}>
      {options.map(([v, text], i) => (
        <button key={v} type="button" role="radio" aria-checked={v === value} tabIndex={i === Math.max(0, at) ? 0 : -1} disabled={disabled} onClick={() => onChange(v)} onKeyDown={(e) => move(e, i)}>
          {text}
        </button>
      ))}
    </div>
  );
}

/** A pill: `main` is the one thing to do here; `bad` for something that can't be taken back. */
export function PillButton({ main, bad, icon, className, children, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { ref?: Ref<HTMLButtonElement>; main?: boolean; bad?: boolean; icon?: ReactNode }) {
  return (
    <button type="button" {...p} className={cx("kit-pill", main && "is-main", bad && "text-bad", className)}>
      {icon}
      {children}
    </button>
  );
}

/** A round glass button with an icon, like the ones beside a chat's name. `label` is what it does. */
export function RoundButton({ icon, label, size = 34, on, className, ...p }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & { icon: ReactNode; label: string; size?: 32 | 34 | 36 | 44 | 52; on?: boolean }) {
  return (
    <button type="button" aria-label={label} title={label} {...p} className={cx("kit-round", on && "is-on", className)} style={{ "--kit-round": `${size}px`, ...p.style } as React.CSSProperties}>
      {icon}
    </button>
  );
}
