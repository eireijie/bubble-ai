import { useRef } from "react";
import type { PlanInput } from "@bubble-ai/core";
import { CalendarDays, Check } from "lucide-react";
import { dayWords, fromIsoDay, isoDay, readDateWords, sayRange } from "./dateWords.ts";

/**
 * A value for something that changes each time, by its kind: words, a number, one of the choices, a
 * file's name, or a date, which takes words ("last month", "the 1st") as well as a picked day.
 */
export function ValueField({ input, value, onChange, label, placeholder, onEnter }: {
  input: Pick<PlanInput, "kind" | "choices">;
  value: string;
  onChange(value: string): void;
  label: string;
  placeholder?: string;
  onEnter?(): void;
}) {
  const calendar = useRef<HTMLInputElement>(null);
  const enter = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && onEnter && !e.nativeEvent.isComposing) {
      e.preventDefault();
      onEnter();
    }
  };
  if (input.kind === "choice" && input.choices?.length)
    return (
      <div className="tt-field-row">
        <span id={`tt-${label}`}>{label}</span>
        <div role="radiogroup" aria-label={label} className="flex flex-col">
          {input.choices.map((c) => (
            <button key={c} type="button" role="radio" aria-checked={c === value} className="tt-choice" onClick={() => onChange(c)}>
              <Check size={15} aria-hidden style={{ visibility: c === value ? "visible" : "hidden" }} />
              {c}
            </button>
          ))}
        </div>
      </div>
    );

  const date = input.kind === "date";
  const field = (
    <input
      className="tt-field"
      aria-label={label}
      value={value}
      maxLength={300}
      inputMode={input.kind === "number" ? "decimal" : undefined}
      autoComplete="off"
      placeholder={placeholder ?? (date ? "yesterday, the 1st, next Monday" : input.kind === "file" ? "sales.csv" : undefined)}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={enter}
    />
  );
  const range = date ? readDateWords(value) : null;
  const meant = range && sayRange(range);
  return (
    <div className="tt-field-row">
      <span aria-hidden>{label}</span>
      {date ? (
        <div className="tt-with-button">
          {field}
          <button
            type="button"
            className="kit-round"
            aria-label={`Pick a day for ${label}`}
            onClick={() => {
              const picker = calendar.current!;
              if (picker.showPicker) picker.showPicker();
              else picker.click();
            }}
          >
            <CalendarDays size={16} aria-hidden />
          </button>
          <input ref={calendar} type="date" tabIndex={-1} aria-hidden className="tt-sr" value={range && range.unit === "day" ? isoDay(range.from) : ""} onChange={(e) => {
            const picked = fromIsoDay(e.target.value);
            if (picked) onChange(dayWords(picked));
          }} />
        </div>
      ) : (
        field
      )}
      {meant && meant.toLowerCase() !== value.trim().toLowerCase() && <span className="tt-quiet">Today that's {meant}</span>}
    </div>
  );
}
