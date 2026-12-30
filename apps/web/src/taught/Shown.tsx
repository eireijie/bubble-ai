import type { Recording } from "@bubble-ai/core";
import { Eye, EyeOff, Star } from "lucide-react";
import { stepPlace, stepWords } from "./stepWords.ts";
import { StepPicture } from "./StepPicture.tsx";

/** What was recorded, in plain words: while it's sent, and while the agent writes it up (then a step can be left out or marked). */
export function Shown({ recording, onMark }: { recording: Recording; onMark?(id: string, patch: { left?: boolean; important?: boolean }): void }) {
  const mac = recording.on.kind === "mine";
  const room = recording.steps.some((s) => s.imageFileId);
  if (!recording.steps.length) return <p className="tt-label">Nothing was recorded.</p>;
  let n = 0;
  return (
    <ol className="tt-card tt-steps" aria-label="What you showed">
      {recording.steps.map((s) => {
        const number = s.left ? null : ++n;
        const words = stepWords(s, mac);
        const place = stepPlace(s);
        return (
          <li key={s.id} className="tt-st" data-dim={s.left || undefined}>
            <span className="tt-n">{number ?? "–"}</span>
            <div className="tt-tx">
              <span className={s.left ? "line-through" : undefined}>{words}</span>
              {(s.left || place) && <p className="tt-sub">{s.left ? "Left out" : `in ${place}`}</p>}
            </div>
            {onMark && (
              <>
                <button type="button" className="tt-more" aria-label={`${s.left ? "Put back" : "Leave out"}: ${words}`} title={s.left ? "Put back" : "Leave out"} onClick={() => onMark(s.id, { left: !s.left })}>
                  {s.left ? <Eye size={16} strokeWidth={1.8} aria-hidden /> : <EyeOff size={16} strokeWidth={1.8} aria-hidden />}
                </button>
                <button type="button" className="tt-more tt-important" aria-pressed={!!s.important} aria-label={`Important: ${words}`} title="Important" onClick={() => onMark(s.id, { important: !s.important })}>
                  <Star size={16} strokeWidth={1.8} fill={s.important ? "currentColor" : "none"} aria-hidden />
                </button>
              </>
            )}
            {s.imageFileId ? <StepPicture step={s} label={words} /> : room ? <span className="tt-th-none" /> : null}
          </li>
        );
      })}
    </ol>
  );
}
