import type { CSSProperties } from "react";
import { cx } from "../components/ui.tsx";
import { clampSpeed, MAX_SPEED, MIN_SPEED, SPEED_PRESETS, SPEED_STEP, speedLabel } from "./voices.ts";
import "./voice.css";

/**
 * How fast agents talk: a fine slider (0.75x–2x) and the usual picks one tap away. Used in Voice
 * settings and in a call's options; the value is the person's own (prefs.ts).
 */
export function SpeedControl({ value, onChange, className }: { value: number; onChange(speed: number): void; className?: string }) {
  const speed = clampSpeed(value);
  const pct = ((speed - MIN_SPEED) / (MAX_SPEED - MIN_SPEED)) * 100;
  return (
    <div className={cx("flex min-w-0 flex-col gap-2", className)} role="group" aria-label="Speaking speed">
      <div className="flex items-center gap-3">
        <input
          type="range" min={MIN_SPEED} max={MAX_SPEED} step={SPEED_STEP} value={speed}
          onChange={(e) => onChange(clampSpeed(Number(e.target.value)))}
          aria-label="Speed" aria-valuetext={speedLabel(speed)}
          className="call-range min-w-0 flex-1" style={{ "--pct": `${pct}%` } as CSSProperties}
        />
        <span className="w-11 shrink-0 text-right text-[13px] tabular-nums text-muted">{speedLabel(speed)}</span>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {SPEED_PRESETS.map((preset) => (
          <button
            key={preset} type="button" aria-pressed={speed === preset} onClick={() => onChange(preset)}
            className={cx("h-7 rounded-[8px] border px-2.5 text-xs tabular-nums", speed === preset ? "border-ink bg-ink text-panel" : "border-line2 text-ink hover:bg-hover")}
          >
            {speedLabel(preset)}
          </button>
        ))}
      </div>
    </div>
  );
}
