/*
 * The signs round the floating bubble, drawn as on the approved boards: a ring while it hears, speaks, sees, acts or
 * records, and a dot for needs you, recording, work elsewhere and paused. A microphone waiting for "Hey Bubble" is beside any of them. Shape
 * tells them apart, not only colour: four arcs see (red ones record), one closed thick ring acts.
 */
import type { CSSProperties } from "react";
import "./bubble-signs.css";

export type Ring = "hear" | "speak" | "see" | "act" | "rec";
export type Dot = "need" | "rec" | "else" | "pause";
/** Where the microphone sits, clear of the other dot: "left" and "right" are at the bottom. */
export type MicCorner = "left" | "right" | "top";
/** Towards the middle of the screen, so tucked away at its edge the bubble still shows it. (Tucked on the right, the pause sign has moved to the left: buddy.css.) */
export const micCorner = (side: "left" | "right", dot: Dot | null, tucked = false): MicCorner => (dot === "pause" && (side === "left" || tucked) ? "top" : side === "right" ? "left" : "right");

/** how much further the voice rings reach at the loudest */
export const SWELL = 0.08;

export function BubbleSigns({ size, color, ring, dot, mic, level = 0 }: { size: number; /** the agent's colour, for its voice */ color: string; ring?: Ring | null; dot?: Dot | null; mic?: MicCorner | null; /** how loud whoever talks is, 0 to 1 */ level?: number }) {
  return (
    <>
      {ring && <RingSign size={size} color={color} kind={ring} level={level} />}
      {dot && <DotSign size={size} kind={dot} />}
      {mic && <MicSign size={size} at={mic} />}
    </>
  );
}

const STROKE: Record<Exclude<Ring, "hear" | "speak">, string> = { see: "var(--sees)", act: "var(--st-working)", rec: "var(--st-problem)" };

function RingSign({ size, color, kind, level }: { size: number; color: string; kind: Ring; level: number }) {
  // 9% of the size outside the bubble; a thin line is 3.6% of it, the closed one 5.4%
  const gap = Math.max(3, size * 0.09);
  const radius = size / 2 + gap;
  const box = size + 2 * (gap + 8);
  const thin = Math.max(1.5, Math.round(size * 0.036 * 2) / 2);
  const thick = Math.max(2, Math.round(size * 0.054 * 2) / 2);
  const around = 2 * Math.PI * radius;
  const arcs = kind === "see" || kind === "rec" ? { strokeLinecap: "round" as const, strokeDasharray: `${around * 0.135} ${around * 0.115}`, strokeDashoffset: -around * 0.0575 } : null;
  const voice = kind === "hear" || kind === "speak";
  const stroke = voice ? color : STROKE[kind];
  const circle = (r: number, width: number, opacity?: number) => <circle cx={box / 2} cy={box / 2} r={r} stroke={stroke} strokeWidth={width} strokeOpacity={opacity} {...arcs} />;
  return (
    <svg className={`bub-sign-ring is-${kind}`} aria-hidden width={box} height={box} viewBox={`0 0 ${box} ${box}`} style={{ left: -(gap + 8), top: -(gap + 8), ...(voice ? ({ "--swell": 1 + SWELL * Math.max(0, Math.min(1, level)) } as CSSProperties) : null) }}>
      {circle(radius, kind === "act" ? thick : thin, voice ? 0.95 : undefined)}
      {kind === "speak" && circle(radius + thin * 2.2, thin * 0.75, 0.5)}
    </svg>
  );
}

const dotStyle = (size: number, d: number, off = Math.round(size * 0.03)) => ({ width: d, height: d, "--off": `${off}px`, "--edge": size >= 36 ? "2px" : "1.5px" }) as CSSProperties;
/** A dot with a mark in it is big enough to read it. */
const marked = (size: number) => Math.max(12, Math.round(size * 0.34));

function DotSign({ size, kind }: { size: number; kind: Dot }) {
  const pause = kind === "pause";
  return (
    <span className={`bub-sign-dot is-${kind}`} aria-hidden style={dotStyle(size, pause ? marked(size) : Math.max(8, Math.round(size * 0.26)))}>
      {pause && (
        <svg viewBox="0 0 20 20">
          <path d="M7.6 6v8M12.4 6v8" />
        </svg>
      )}
    </span>
  );
}

/** The microphone is open, waiting for "Hey Bubble". It's there while the bubble follows the pointer, eyes right up to the rim, so it sits further out than the dots and never covers one. */
function MicSign({ size, at }: { size: number; at: MicCorner }) {
  return (
    <span className={`bub-sign-dot is-mic at-${at}`} aria-hidden style={dotStyle(size, marked(size), Math.round(size * 0.05) + 4)}>
      <svg viewBox="0 0 20 20">
        <rect x="7.6" y="4" width="4.8" height="7.6" rx="2.4" />
        <path d="M5.4 9.6a4.6 4.6 0 0 0 9.2 0M10 14.2V16" />
      </svg>
    </span>
  );
}
