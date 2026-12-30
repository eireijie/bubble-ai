import type { KeyboardEvent, PointerEvent, ReactNode } from "react";
import type { Agent, PlanInput, PlanStep, TaughtStep } from "@bubble-ai/core";
import { Check, GripVertical, Star, X } from "lucide-react";
import { AgentAvatar } from "../components/ui.tsx";
import { RowMenu, type MenuItem } from "./RowMenu.tsx";
import { StepPicture } from "./StepPicture.tsx";
import { SayEditor, SayText, type Done } from "./StepText.tsx";
import { readable } from "./planEdit.ts";

export type Field = "say" | "when" | "check" | "instead";
/** How a try stands on this row. */
export type Mark = "ok" | "failed" | "working" | null;

const IF_IT_FAILS: Record<PlanStep["otherwise"], string> = { ask: "ask me", again: "try once more", skip: "skip it", stop: "stop the task" };

export interface RowProps {
  step: PlanStep;
  n: number;
  inputs: PlanInput[];
  /** its check, when it shows here (the last step's has a row of its own) */
  check?: string;
  /** what it does on failing, when that differs from the rest */
  differs: boolean;
  picture?: TaughtStep;
  /** other rows have pictures: keep the room */
  room: boolean;
  mark: Mark;
  why?: string;
  agent?: Agent;
  problem?: string;
  editing: Field | null;
  editAt?: { x: number; y: number };
  lifted: boolean;
  dragged: boolean;
  dim: boolean;
  menu: MenuItem[];
  onEdit(field: Field, at?: { x: number; y: number }): void;
  onDone(field: Field, text: string, how: Done): boolean;
  onMake(sentence: string, start: number, end: number): { say: string; inputs: PlanInput[] } | null;
  onAsks(): void;
  onTry?(): void;
  onFix(): void;
  grip: {
    onPointerDown(e: PointerEvent): void;
    onPointerMove(e: PointerEvent): void;
    onPointerUp(e: PointerEvent): void;
    onPointerCancel(e: PointerEvent): void;
    onKeyDown(e: KeyboardEvent): void;
    onBlur(): void;
  };
}

const at = (e: { detail: number; clientX: number; clientY: number }) => (e.detail ? { x: e.clientX, y: e.clientY } : undefined);

/** A quiet line under a step's words, pressed to change it. */
function Quiet({ lead, field, text, inputs, onEdit }: { lead: string; field: Field; text: string; inputs: PlanInput[]; onEdit(at?: { x: number; y: number }): void }) {
  return (
    <p className="tt-sub">
      <span>{lead}</span>
      <button type="button" className="tt-bare" data-focus={field} aria-label={`${lead} ${readable(text, inputs)}. Change it`} onClick={(e) => onEdit(at(e))}>
        <SayText text={text} inputs={inputs} />
      </button>
    </p>
  );
}

export function StepRow(p: RowProps) {
  const { step, n, inputs } = p;
  const words = readable(step.say, inputs);
  const mark: ReactNode =
    p.mark === "ok" ? <Check size={15} strokeWidth={2.6} aria-hidden /> : p.mark === "failed" ? <X size={15} strokeWidth={2.6} aria-hidden /> : p.mark === "working" && p.agent ? <AgentAvatar agent={p.agent} size={18} live /> : n;
  const editor = (field: Field, value: string, label: string, placeholder?: string) => (
    <SayEditor value={value} inputs={inputs} label={label} placeholder={placeholder} at={p.editAt} onDone={(text, how) => p.onDone(field, text, how)} onMake={field === "say" ? p.onMake : undefined} />
  );
  const asks = step.final && (
    <button type="button" className="tt-asks" aria-pressed="true" aria-label="Asks first. Press to stop asking" title="Asks you first" onClick={p.onAsks}>
      <Star size={15} strokeWidth={1.8} aria-hidden />
      <span>Asks first</span>
    </button>
  );
  return (
    <li className="tt-st" data-step={step.id} data-lifted={p.lifted || undefined} data-drag={p.dragged || undefined} data-dim={p.dim || undefined}>
      <button type="button" className="tt-grip" data-focus="grip" aria-label={`Move step ${n}`} aria-pressed={p.lifted} aria-describedby="tt-move-help" {...p.grip}>
        <GripVertical size={14} aria-hidden />
      </button>
      <span className={p.mark === "ok" ? "tt-n is-ok" : p.mark === "failed" ? "tt-n is-bad" : "tt-n"}>
        <span className="tt-sr">
          Step {n}
          {p.mark === "ok" ? ", worked" : p.mark === "failed" ? ", didn't work" : p.mark === "working" ? ", being tried" : ""}
        </span>
        <span aria-hidden>{mark}</span>
      </span>
      <div className="tt-tx">
        {p.editing === "say" ? (
          editor("say", step.say, `Words of step ${n}`)
        ) : (
          <button type="button" className="tt-bare tt-say" data-focus="say" title="Change the words" onClick={(e) => p.onEdit("say", at(e))}>
            <SayText text={step.say} inputs={inputs} />
          </button>
        )}
        {p.editing === "when" ? (
          <div className="tt-sub">
            <span>Only if</span>
            {editor("when", step.when ?? "", `Only do step ${n} if`, "there are more pages")}
          </div>
        ) : (
          step.when && <Quiet lead="Only if" field="when" text={step.when} inputs={inputs} onEdit={(x) => p.onEdit("when", x)} />
        )}
        {p.editing === "check" && p.check !== undefined ? (
          <div className="tt-sub">
            <span>Worked when</span>
            {editor("check", p.check, `How to tell step ${n} worked`, "the total matches the page")}
          </div>
        ) : (
          p.check && <Quiet lead="Worked when" field="check" text={p.check} inputs={inputs} onEdit={(x) => p.onEdit("check", x)} />
        )}
        {p.editing === "instead" ? (
          <div className="tt-sub">
            <span>Faster:</span>
            {editor("instead", step.instead ?? "", `A faster way to do step ${n}`, "use the till's own report")}
          </div>
        ) : (
          step.instead && <Quiet lead="Faster:" field="instead" text={step.instead} inputs={inputs} onEdit={(x) => p.onEdit("instead", x)} />
        )}
        {p.differs && <p className="tt-sub">If it doesn't work: {IF_IT_FAILS[step.otherwise]}</p>}
        {/* where there's no room beside the words */}
        {step.final && <div className="tt-sub tt-asks-under">{asks}</div>}
        {p.mark === "failed" && (
          <p className="tt-sub is-bad">
            <span>{p.why || "It didn't work"}</span>
            <button type="button" className="tt-link" onClick={p.onFix}>
              Fix
            </button>
          </p>
        )}
        {p.problem && (
          <p className="tt-sub is-bad" role="alert">
            {p.problem}
          </p>
        )}
      </div>
      {p.onTry && (
        <button type="button" className="kit-pill tt-outline tt-try" onClick={p.onTry}>
          Try this step
        </button>
      )}
      <RowMenu label={`More for step ${n}`} items={p.menu} />
      {asks && <span className="tt-asks-beside">{asks}</span>}
      {p.picture ? <StepPicture step={p.picture} label={words} /> : p.room ? <span className="tt-th-none" /> : null}
    </li>
  );
}
