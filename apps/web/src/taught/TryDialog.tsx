import { useRef, useState } from "react";
import type { PlanInput, TaskPlan } from "@bubble-ai/core";
import { ChevronRight } from "lucide-react";
import { Sheet, useFirstFocus } from "./Sheet.tsx";
import { ValueField } from "./ValueField.tsx";

/** What a try is given: only what was typed or changed (the rest is each thing's usual value). */
export function tryValues(inputs: PlanInput[], values: Record<string, string>): Record<string, string> {
  return Object.fromEntries(inputs.map((i) => [i.key, (values[i.key] ?? "").trim()] as const).filter(([key, v]) => v && v !== inputs.find((i) => i.key === key)?.usual?.trim()));
}
/** Something with no usual value and nothing shown to fall back on has to be given. */
export const tryReady = (inputs: PlanInput[], values: Record<string, string>) => inputs.every((i) => i.usual?.trim() || i.example?.trim() || values[i.key]?.trim());

/** Before a try: the things with no usual value, and the others folded away. */
export function TryDialog({ plan, step, busy, error, waiting, onTry, onClose }: {
  plan: TaskPlan;
  /** the step's number when only one is tried */
  step: number | null;
  busy: boolean;
  error: string | null;
  /** what it waits for them to do, if anything */
  waiting: string | null;
  onTry(inputs: Record<string, string>): void;
  onClose(): void;
}) {
  const asked = plan.inputs.filter((i) => !i.usual?.trim());
  const usual = plan.inputs.filter((i) => i.usual?.trim());
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(usual.map((i) => [i.key, i.usual!])));
  const form = useRef<HTMLFormElement>(null);
  useFirstFocus(form, "input, textarea, select, button[type=submit]");
  const go = () => tryReady(plan.inputs, values) && !busy && onTry(tryValues(plan.inputs, values));
  const field = (i: PlanInput) => (
    <ValueField key={i.key} input={i} label={i.label} value={values[i.key] ?? ""} placeholder={!i.usual && i.example ? `${i.example}, as you showed` : undefined} onChange={(v) => setValues((now) => ({ ...now, [i.key]: v }))} onEnter={go} />
  );
  return (
    <Sheet title={step ? `Try step ${step}` : "Try it"} onClose={onClose}>
      <form
        ref={form}
        className="tt-fields mt-3"
        onSubmit={(e) => {
          e.preventDefault();
          go();
        }}
      >
        {asked.map(field)}
        {usual.length > 0 && (
          <details className="group">
            <summary className="tt-quiet flex cursor-pointer items-center gap-1 select-none">
              <ChevronRight size={14} aria-hidden className="shrink-0 group-open:rotate-90" />
              <span className="min-w-0 truncate">{usual.map((i) => `${i.label}: ${values[i.key] || i.usual}`).join(", ")}</span>
            </summary>
            <div className="tt-fields mt-3">{usual.map(field)}</div>
          </details>
        )}
        {error && (
          <p className="tt-error" role="alert">
            {error}
          </p>
        )}
        {waiting && (
          <p className="tt-quiet" role="status">
            {waiting}
          </p>
        )}
        <div className="tt-foot">
          <button type="button" className="kit-pill" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="kit-pill is-main" disabled={!tryReady(plan.inputs, values) || busy}>
            {busy ? "Starting…" : "Try it"}
          </button>
        </div>
      </form>
    </Sheet>
  );
}
