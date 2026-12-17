import type { GhostAppearance } from "@bubble-ai/core/src/appearance.ts";

/*
 * What a bubble wears (2026-11-26, back from the ghosts): a mouth, drawn in the bubble's own
 * 100×100 box, in the face, so it wobbles, hops and spins with the bubble. One flat shape or two:
 * no outlines that fight the glass, no extra shading. (Hats and things to wear are gone, 2026-12-17.)
 */

const MOUTH_Y = 62;

const svgProps = { viewBox: "0 0 100 100", "aria-hidden": true, focusable: false } as const;

/** A small mouth under the eyes, in the eyes' own ink. */
export function BubbleMouth({ kind }: { kind: GhostAppearance["mouth"] }) {
  const x = 50;
  const y = MOUTH_Y;
  let d: React.ReactNode = null;
  switch (kind) {
    case "smile":
      d = <path d={`M${x - 5.5} ${y} Q${x} ${y + 5} ${x + 5.5} ${y}`} className="bub-ink-line" />;
      break;
    case "open":
      d = (
        <>
          <ellipse cx={x} cy={y + 1.5} rx="4" ry="4.6" className="bub-ink-fill" />
          <ellipse cx={x} cy={y + 4} rx="2.6" ry="1.5" fill="#ff7a93" />
        </>
      );
      break;
    case "cat":
      d = <path d={`M${x - 6.5} ${y} Q${x - 3.25} ${y + 4.2} ${x} ${y} Q${x + 3.25} ${y + 4.2} ${x + 6.5} ${y}`} className="bub-ink-line" />;
      break;
    case "fangs":
      d = (
        <>
          <path d={`M${x - 6.5} ${y} Q${x} ${y + 5} ${x + 6.5} ${y}`} className="bub-ink-line" />
          <path d={`M${x - 4.2} ${y + 2} l1.5 3.6 l1.5 -3.1 Z M${x + 1.2} ${y + 2.3} l1.5 3.1 l1.5 -3.6 Z`} fill="#fff" />
        </>
      );
      break;
    case "tongue":
      d = (
        <>
          <path d={`M${x - 5.5} ${y} Q${x} ${y + 4.6} ${x + 5.5} ${y}`} className="bub-ink-line" />
          <path d={`M${x + 0.4} ${y + 2} q0 5 3.4 5 q3.4 0 2.8 -6 Z`} fill="#ff7a93" />
        </>
      );
      break;
  }
  return d && <svg {...svgProps} className="bub-wear">{d}</svg>;
}
