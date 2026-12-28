import { useRef, useState } from "react";
import { cx } from "./ui.tsx";

const LABELS: Record<string, string> = { none: "None", minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "Extra High", max: "Max", ultra: "Ultra" };
export const effortName = (e: string) => LABELS[e] ?? e.charAt(0).toUpperCase() + e.slice(1);
/** "GPT-6-Luna" → "GPT-6 Luna" */
export const prettyModel = (label: string) => label.replace(/(\d)-(?=[A-Z])/g, "$1 ");

/** The track's and the thumb's height, in rem. In the model card the thumb stands a little proud of the track, as in ChatGPT. */
const SIZES = { lg: [2.75, 2.25], md: [2, 1.5], sm: [1.5, 1], card: [1.5, 1.75], tab: [1.75, 2.125], touch: [2, 2.375] } as const;

/**
 * Codex-style effort slider: a pill track with a dot per level and a thumb that glides between
 * them. It's magnetic: while you drag, the thumb jumps from level to level and never rests in
 * between. Drag, click anywhere on the track, or use the arrow keys. `onChange` fires as soon as
 * the thumb lands on a new level, so callers that save should debounce. `value` null: the level isn't
 * known (the app picks it and doesn't say which), so there are dots and no thumb until one is picked.
 */
export function EffortSlider({ levels, value, onChange, disabled, label = "Reasoning effort", size = "lg", tone = "accent" }: { levels: string[]; value: string | null; onChange: (level: string) => void; disabled?: boolean; label?: string; size?: keyof typeof SIZES; tone?: "accent" | "wisp" | "card" }) {
  const track = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const last = useRef(value); // the level we last reported, so a drag doesn't repeat it
  const known = value !== null && levels.includes(value);
  const index = Math.max(0, value === null ? -1 : levels.indexOf(value));
  const steps = Math.max(1, levels.length - 1);
  const f = index / steps;
  const [bar, thumb] = SIZES[size];
  const box = Math.max(bar, thumb); // the thumb's middle runs from half of this to half of this from the end
  const middle = (at: number) => `calc(${at} * (100% - ${box}rem) + ${box / 2}rem)`;

  const pick = (clientX: number) => {
    const r = track.current!.getBoundingClientRect();
    const radius = r.height / 2;
    const frac = Math.min(1, Math.max(0, (clientX - r.left - radius) / (r.width - 2 * radius)));
    const level = levels[Math.round(frac * steps)];
    if (level === undefined || level === last.current) return;
    last.current = level;
    navigator.vibrate?.(8); // a small tick on phones that support it
    onChange(level);
  };

  return (
    <div
      ref={track}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={steps}
      aria-valuenow={index}
      aria-valuetext={known ? effortName(value) : "Automatic"}
      aria-disabled={disabled}
      style={{ height: `${box}rem` }}
      onPointerDown={(e) => {
        if (disabled) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        last.current = known ? value : null;
        setDragging(true);
        pick(e.clientX);
      }}
      onPointerMove={(e) => {
        if (dragging) pick(e.clientX);
      }}
      onPointerUp={() => setDragging(false)}
      onPointerCancel={() => setDragging(false)}
      onKeyDown={(e) => {
        if (disabled) return;
        const d = e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 0;
        const end = e.key === "Home" ? 0 : e.key === "End" ? levels.length - 1 : null;
        if (!d && end === null) return;
        e.preventDefault();
        // from "not known", a first press starts in the middle
        const next = levels[end ?? (known ? Math.min(levels.length - 1, Math.max(0, index + d)) : Math.floor(steps / 2))];
        if (next !== undefined && next !== value) onChange(next);
      }}
      className={cx("relative w-full rounded-full select-none touch-none outline-none focus-visible:ring-2 focus-visible:ring-accent", disabled ? "opacity-50" : "cursor-pointer")}
    >
      <div className={cx("absolute inset-x-0 rounded-full", tone === "card" ? "bg-(--mp-track)" : "bg-chip")} style={{ top: `${(box - bar) / 2}rem`, height: `${bar}rem` }} />
      {/* fill up to the thumb's center */}
      {known && <div className={cx("absolute left-0 rounded-full transition-[width] duration-200 ease-out motion-reduce:transition-none", tone === "card" ? "bg-(--mp-fill)" : tone === "wisp" ? "bg-wisp" : "bg-accent")} style={{ top: `${(box - bar) / 2}rem`, height: `${bar}rem`, width: `calc(${f} * (100% - ${box}rem) + ${box / 2 + bar / 2}rem)` }} />}
      {levels.map((l, i) => (
        <span
          key={l}
          className={cx("absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full", size === "lg" || size === "md" ? "size-1.5" : "size-1", known && i <= index ? (tone === "accent" ? "bg-accent-ink/60" : "bg-white/60") : tone === "card" ? "bg-(--mp-dot)" : "bg-faint")}
          style={{ left: middle(i / steps) }}
          aria-hidden
        />
      ))}
      {known && (
        <span
          className={cx("absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-md ring-1 ring-black/5 transition-[left,scale] duration-200 ease-[cubic-bezier(.34,1.5,.64,1)] motion-reduce:transition-none", dragging && tone !== "card" && "scale-110")}
          style={{ left: middle(f), width: `${thumb}rem`, height: `${thumb}rem` }}
          aria-hidden
        />
      )}
    </div>
  );
}
