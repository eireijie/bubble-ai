import { useLayoutEffect, useRef, useState } from "react";
import type { PlanInput, TaskPlan } from "@bubble-ai/core";
import { ChevronDown, Plus, Trash2 } from "lucide-react";
import { cx } from "../components/ui.tsx";
import { Pop } from "./Pop.tsx";
import { EditRefused, LIMITS, addInput, guessKind, removeInput, tidy, updateInput } from "./planEdit.ts";
import type { Problem } from "./problems.ts";
import { ValueField } from "./ValueField.tsx";

/** What's being changed in the popover, before it's kept. `key` null: a new one. */
interface Open {
  key: string | null;
  anchor: HTMLElement;
  label: string;
  usual: string;
}

/** "Changes each time": a pill for each thing, its value, and a way to add one. */
export function Changes({ plan, problem, onChange }: { plan: TaskPlan; problem: Problem | null; onChange(plan: TaskPlan): void }) {
  const [open, setOpen] = useState<Open | null>(null);
  const [error, setError] = useState<string | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const after = useRef<string | null>(null);

  // after one is removed its pill is gone: the keyboard goes to the one beside it
  useLayoutEffect(() => {
    if (after.current === null) return;
    const target = list.current?.querySelector<HTMLElement>(`[data-input="${after.current}"]`) ?? list.current?.querySelector<HTMLElement>("[data-add]");
    target?.focus();
    after.current = null;
  });

  const show = (key: string | null, anchor: HTMLElement) => {
    const input = plan.inputs.find((i) => i.key === key);
    setError(null);
    setOpen({ key, anchor, label: input?.label ?? "", usual: input?.usual ?? "" });
  };
  const input: PlanInput | undefined = open?.key ? plan.inputs.find((i) => i.key === open.key) : undefined;

  const apply = (): boolean => {
    if (!open) return true;
    try {
      // a new one with nothing in it was only opened; with a value it needs a name, and says so
      if (open.key) onChange(updateInput(plan, open.key, { label: open.label, usual: open.usual }));
      else if (tidy(open.label) || tidy(open.usual)) onChange(addInput(plan, { label: open.label, usual: open.usual, kind: open.usual.trim() ? guessKind(open.usual) : "text" }).plan);
      return true;
    } catch (e) {
      if (!(e instanceof EditRefused)) throw e;
      setError(e.message);
      return false;
    }
  };
  const close = (how: "keep" | "drop") => {
    if (how === "keep" && !apply()) return false;
    setOpen(null);
    return true;
  };
  const done = () => {
    const anchor = open?.anchor;
    if (close("keep")) anchor?.focus();
  };
  const remove = () => {
    if (!open?.key) return;
    try {
      const at = plan.inputs.findIndex((i) => i.key === open.key);
      onChange(removeInput(plan, open.key));
      after.current = plan.inputs[at + 1]?.key ?? plan.inputs[at - 1]?.key ?? "";
      setOpen(null);
    } catch (e) {
      if (!(e instanceof EditRefused)) throw e;
      setError(e.message);
    }
  };

  const full = plan.inputs.length >= LIMITS.inputs;
  return (
    <>
      <h2 className="tt-label">Changes each time</h2>
      <ul ref={list} className="tt-values" aria-label="Changes each time">
        {plan.inputs.map((i) => (
          <li key={i.key}>
            <button type="button" className={cx("tt-vp", problem?.inputKey === i.key && "is-wrong")} data-input={i.key} aria-haspopup="dialog" aria-expanded={open?.key === i.key} onClick={(e) => show(i.key, e.currentTarget)}>
              {i.label}:{i.usual?.trim() ? <b>{i.usual}</b> : <em>asked each time</em>}
              <ChevronDown size={12} strokeWidth={2.2} aria-hidden />
            </button>
          </li>
        ))}
        {!full && (
          <li>
            <button type="button" data-add className={cx("tt-add", !plan.inputs.length && "is-worded")} aria-label="Add something that changes each time" title="Add" aria-haspopup="dialog" onClick={(e) => show(null, e.currentTarget)}>
              <Plus size={14} strokeWidth={2} aria-hidden />
              {!plan.inputs.length && "Add"}
            </button>
          </li>
        )}
      </ul>
      {problem?.inputKey && (
        <p className="tt-error" role="alert">
          {problem.text}
        </p>
      )}
      {open && (
        <Pop anchor={open.anchor} label={input ? input.label : "Changes each time"} onClose={close}>
          <div className="tt-fields">
            <label className="tt-field-row">
              <span>Name</span>
              <input
                className="tt-field"
                value={open.label}
                maxLength={LIMITS.label}
                placeholder="Month"
                autoComplete="off"
                onChange={(e) => setOpen({ ...open, label: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                  // or the same press goes on to press the pill it returns to
                  e.preventDefault();
                  done();
                }}
              />
            </label>
            <ValueField input={input ?? { kind: "text" }} label="Usual value" value={open.usual} onChange={(usual) => setOpen({ ...open, usual })} onEnter={done} />
            {input?.example && <p className="tt-quiet">When you showed it: {input.example}</p>}
            {error && (
              <p className="tt-error" role="alert">
                {error}
              </p>
            )}
            <div className="tt-foot">
              {input && (
                <button type="button" className="kit-pill tt-outline tt-start" onClick={remove}>
                  <Trash2 size={14} aria-hidden /> Remove
                </button>
              )}
              <button type="button" className="kit-pill is-main" onClick={done}>
                Done
              </button>
            </div>
          </div>
        </Pop>
      )}
    </>
  );
}
