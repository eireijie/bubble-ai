/** Things you might ask about what you pointed at (pickIdeas.ts), while nothing is typed. They fill the box; nothing is sent. */
import type { ScreenPick } from "@bubble-ai/core";
import { pickIdeas } from "./pickIdeas.ts";
import "./picks.css";

export function PickSuggestions({ picks, onChoose, disabled }: { picks: readonly ScreenPick[]; onChoose: (words: string) => void; /** a message is on its way */ disabled?: boolean }) {
  return (
    <div className="pick-ideas" role="group" aria-label="Suggestions">
      {pickIdeas(picks).map((idea) => (
        <button key={idea} type="button" className="pick-idea" disabled={disabled} onClick={() => onChoose(idea)}>
          {idea}
        </button>
      ))}
    </div>
  );
}
