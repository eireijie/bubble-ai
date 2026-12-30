import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from "react";
import type { Agent, PlanStep, Recording, TaskPlan } from "@bubble-ai/core";
import { ArrowDown, ArrowUp, Check, CircleCheck, EyeOff, LifeBuoy, Play, Plus, Split, Star, Video } from "lucide-react";
import { pictureStep } from "./pictureCrop.ts";
import { EditRefused, LIMITS, addStep, commonOtherwise, leaveOut, makeValue, moveStep, putBack, readable, setCondition, setFinal, setOtherwise, setSay, tidy, type Otherwise } from "./planEdit.ts";
import type { Problem } from "./problems.ts";
import type { MenuItem } from "./RowMenu.tsx";
import { StepRow, type Field } from "./StepRow.tsx";
import { SayEditor, SayText, type Done } from "./StepText.tsx";

const FAILS: [Otherwise, string][] = [["ask", "Ask me"], ["again", "Try once more"], ["skip", "Skip it"], ["stop", "Stop the task"]];

/** Little room to press in: a phone, a finger, or a narrow column. */
function useNarrow(ref: RefObject<HTMLElement | null>): boolean {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const touch = window.matchMedia?.("(hover: none), (pointer: coarse), (max-width: 767px)");
    const look = () => setNarrow(!!touch?.matches || el.clientWidth <= 568);
    look();
    const size = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(look);
    size?.observe(el);
    touch?.addEventListener("change", look);
    return () => {
      size?.disconnect();
      touch?.removeEventListener("change", look);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return narrow;
}

const ids = (plan: TaskPlan) => plan.steps.map((s) => s.id).join("\n");

export function StepList({ plan, recording, results, busyStep, agent, problem, onChange, onTry, onRecordAgain }: {
  plan: TaskPlan;
  recording: Recording;
  results: Map<string, { ok: boolean; why?: string }>;
  /** one step being tried */
  busyStep: string | null;
  agent?: Agent;
  /** the hub's refusal, when it's about a step */
  problem: Problem | null;
  onChange(plan: TaskPlan): void;
  /** absent while a try is going */
  onTry?(stepId: string): void;
  onRecordAgain(stepId: string): void;
}) {
  const [editing, setEditing] = useState<{ id: string; field: Field; at?: { x: number; y: number } } | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  // offered while the steps are as they were just after leaving it out (the hub's answer is a new object)
  const [left, setLeft] = useState<{ step: PlanStep; index: number; rest: string } | null>(null);
  const [local, setLocal] = useState<Problem | null>(null);
  const [said, setSaid] = useState("");
  const [drag, setDrag] = useState<{ id: string; to: number; top: number } | null>(null);
  const [lift, setLift] = useState<{ id: string; to: number } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const narrow = useNarrow(box);
  const latest = useRef(plan);
  latest.current = plan;
  // the plan as it was when the words were opened: what they change goes on top of that, so theirs stays
  const base = useRef(plan);
  const next = useRef<{ id: string; what: "more" | "grip" | "undo" | Field } | null>(null);
  const moving = useRef(false);
  const dragging = useRef<{ id: string; y: number; pointer: number; moved: boolean } | null>(null);

  const rows = () => [...(box.current?.querySelectorAll<HTMLElement>("[data-step]") ?? [])];
  // the keyboard goes where the change left it: nothing is lost after moving, leaving out or adding
  useLayoutEffect(() => {
    const want = next.current;
    if (!want) return;
    const row = want.what === "undo" ? box.current : rows().find((r) => r.dataset.step === want.id);
    const find = (scope: Element | null | undefined, what: string) => scope?.querySelector<HTMLElement>(`[data-focus="${what}"]`);
    // the last step's check has a row of its own; a line that was emptied leaves the step's words
    const target = find(row, want.what) ?? (want.what === "check" ? find(box.current?.querySelector("[data-check]"), "check") : null) ?? (["when", "check", "instead"].includes(want.what) ? find(row, "say") : null);
    if (target) {
      target.focus();
      next.current = null;
    }
    moving.current = false;
  });

  const refuse = (id: string, e: unknown) => {
    if (!(e instanceof EditRefused)) throw e;
    setLocal({ stepId: id, text: e.message });
  };
  const attempt = (id: string, change: () => TaskPlan): boolean => {
    try {
      onChange(change());
      setLocal(null);
      setLeft(null);
      return true;
    } catch (e) {
      refuse(id, e);
      return false;
    }
  };

  const edit = (id: string, field: Field, at?: { x: number; y: number }) => {
    setLocal(null);
    setLeft(null);
    base.current = latest.current;
    setEditing({ id, field, at });
  };
  const done = (id: string, field: Field, text: string, how: Done): boolean => {
    const was = base.current.steps.find((s) => s.id === id)?.[field] ?? "";
    const close = () => {
      if (how === "enter" || how === "escape") next.current = { id, what: field };
      // only its own: another may have been opened since (one left open after a refusal)
      setEditing((now) => (now?.id === id && now.field === field ? null : now));
      return true;
    };
    // nothing typed, or it was emptied by clicking away: what was there stays
    if (how === "escape" || tidy(text) === was || (field === "say" && !tidy(text) && how !== "enter")) return close();
    try {
      onChange(field === "say" ? setSay(base.current, id, text) : setCondition(base.current, id, field, text));
      setLocal(null);
      return close();
    } catch (e) {
      // kept open, so what they typed isn't thrown away
      refuse(id, e);
      return false;
    }
  };
  const make = (id: string, sentence: string, start: number, end: number) => {
    try {
      const made = makeValue(base.current, id, sentence, start, end);
      base.current = made.plan;
      onChange(made.plan);
      setLocal(null);
      return { say: made.plan.steps.find((s) => s.id === id)!.say, inputs: made.plan.inputs };
    } catch (e) {
      refuse(id, e);
      return null;
    }
  };

  const added = (after: string, text: string, how: Done): boolean => {
    if (how === "escape" || !tidy(text)) {
      setAdding(null);
      if (how !== "blur" && how !== "unmount") next.current = { id: after, what: "more" };
      return true;
    }
    try {
      const made = addStep(base.current, after, text);
      onChange(made.plan);
      setAdding(null);
      setLocal(null);
      if (how === "enter") next.current = { id: made.id, what: "say" };
      return true;
    } catch (e) {
      refuse(after, e);
      return false;
    }
  };

  const move = (id: string, by: number) => {
    const from = plan.steps.findIndex((s) => s.id === id);
    if (!attempt(id, () => moveStep(plan, id, from + by))) return;
    next.current = { id, what: "more" };
    setSaid(`Moved to ${from + by + 1} of ${plan.steps.length}.`);
  };
  const leave = (id: string) => {
    try {
      const out = leaveOut(plan, id);
      onChange(out.plan);
      setLeft({ step: out.step, index: out.index, rest: ids(out.plan) });
      setEditing(null);
      setLocal(null);
      next.current = { id: "", what: "undo" };
      setSaid(`Step ${out.index + 1} left out.`);
    } catch (e) {
      refuse(id, e);
    }
  };
  const undo = () => {
    if (!left) return;
    const { step, index } = left;
    if (attempt(step.id, () => putBack(plan, step, index))) next.current = { id: step.id, what: "more" };
  };

  const drop = (refocus: boolean) => {
    if (!lift) return;
    const { id, to } = lift;
    setLift(null);
    if (refocus) {
      moving.current = true;
      next.current = { id, what: "grip" };
    }
    attempt(id, () => moveStep(plan, id, to));
    setSaid(`Dropped at ${to + 1} of ${plan.steps.length}.`);
  };
  const cancelDrag = () => {
    dragging.current = null;
    setDrag(null);
  };
  const grip = (step: PlanStep, index: number) => ({
    onPointerDown(e: PointerEvent) {
      if (e.button !== 0 || lift) return;
      e.preventDefault();
      (e.currentTarget as HTMLElement).focus();
      (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
      dragging.current = { id: step.id, y: e.clientY, pointer: e.pointerId, moved: false };
    },
    onPointerMove(e: PointerEvent) {
      const d = dragging.current;
      if (!d || d.pointer !== e.pointerId || (!d.moved && Math.abs(e.clientY - d.y) < 4)) return;
      d.moved = true;
      const others = rows().filter((r) => r.dataset.step !== d.id);
      const to = others.filter((r) => {
        const b = r.getBoundingClientRect();
        return b.top + b.height / 2 < e.clientY;
      }).length;
      const last = others.at(-1);
      setDrag({ id: d.id, to, top: to < others.length ? others[to].offsetTop : last ? last.offsetTop + last.offsetHeight : 0 });
      // near an edge, the page comes along
      const page = box.current?.closest(".tt");
      const view = page?.getBoundingClientRect();
      if (page && view) page.scrollTop += e.clientY < view.top + 56 ? -12 : e.clientY > view.bottom - 56 ? 12 : 0;
    },
    onPointerUp() {
      const d = dragging.current;
      const to = drag?.to;
      cancelDrag();
      if (!d?.moved || to === undefined) return;
      next.current = { id: d.id, what: "grip" };
      if (attempt(d.id, () => moveStep(plan, d.id, to))) setSaid(`Moved to ${to + 1} of ${plan.steps.length}.`);
    },
    onPointerCancel: cancelDrag,
    onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && dragging.current) {
        e.preventDefault();
        e.stopPropagation();
        return cancelDrag();
      }
      if (!lift) {
        if (e.key !== " " && e.key !== "Enter") return;
        e.preventDefault();
        setLift({ id: step.id, to: index });
        return setSaid(`Step ${index + 1} picked up. Use the arrows to move it, Space to drop it, Escape to put it back.`);
      }
      const count = plan.steps.length;
      if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        e.preventDefault();
        const to = Math.max(0, Math.min(count - 1, lift.to + (e.key === "ArrowUp" ? -1 : 1)));
        if (to === lift.to) return;
        moving.current = true;
        next.current = { id: lift.id, what: "grip" };
        setLift({ ...lift, to });
        setSaid(`${to + 1} of ${count}.`);
      } else if (e.key === " " || e.key === "Enter") {
        e.preventDefault();
        drop(true);
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        moving.current = true;
        next.current = { id: lift.id, what: "grip" };
        setLift(null);
        setSaid("Put back where it was.");
      }
    },
    onBlur() {
      if (!moving.current) drop(false);
    },
  });

  const menu = (step: PlanStep, i: number): MenuItem[] => [
    ...(narrow && onTry ? [{ key: "try", label: "Try this step", icon: <Play size={16} />, onSelect: () => onTry(step.id) }] : []),
    { key: "asks", label: "Ask first", icon: <Star size={16} />, checked: !!step.final, onSelect: () => void attempt(step.id, () => setFinal(plan, step.id, !step.final)) },
    { key: "when", label: "Only if…", icon: <Split size={16} />, onSelect: () => edit(step.id, "when") },
    { key: "check", label: "How to tell it worked", icon: <CircleCheck size={16} />, onSelect: () => edit(step.id, "check") },
    { key: "fails", label: "If it doesn't work", icon: <LifeBuoy size={16} />, sub: FAILS.map(([v, label]) => ({ key: v, label, checked: step.otherwise === v, onSelect: () => void attempt(step.id, () => setOtherwise(plan, step.id, v)) })) },
    { key: "again", label: "Record again", icon: <Video size={16} />, line: true, onSelect: () => onRecordAgain(step.id) },
    {
      key: "add",
      label: "Add a step below",
      icon: <Plus size={16} />,
      disabled: plan.steps.length >= LIMITS.steps,
      onSelect: () => {
        base.current = plan;
        setLeft(null);
        setAdding(step.id);
      },
    },
    { key: "up", label: "Move up", icon: <ArrowUp size={16} />, disabled: i === 0, onSelect: () => move(step.id, -1) },
    { key: "down", label: "Move down", icon: <ArrowDown size={16} />, disabled: i === plan.steps.length - 1, onSelect: () => move(step.id, 1) },
    { key: "out", label: "Leave out", icon: <EyeOff size={16} />, line: true, disabled: plan.steps.length === 1, onSelect: () => leave(step.id) },
  ];

  const shown = lift ? moveStep(plan, lift.id, lift.to) : plan;
  const common = commonOtherwise(shown);
  const pictured = shown.steps.map((s) => pictureStep(s, recording));
  const room = pictured.some(Boolean);
  const last = shown.steps[shown.steps.length - 1];
  const checkOpen = editing?.id === last.id && editing.field === "check";

  const out: ReactNode[] = shown.steps.map((step, i) => (
    <StepRow
      key={step.id}
      step={step}
      n={i + 1}
      inputs={plan.inputs}
      check={i === shown.steps.length - 1 ? undefined : (step.check ?? (editing?.id === step.id && editing.field === "check" ? "" : undefined))}
      differs={step.otherwise !== common}
      picture={pictured[i]}
      room={room}
      mark={busyStep === step.id ? "working" : results.has(step.id) ? (results.get(step.id)!.ok ? "ok" : "failed") : null}
      why={results.get(step.id)?.why}
      agent={agent}
      problem={local?.stepId === step.id ? local.text : problem?.stepId === step.id ? problem.text : undefined}
      editing={editing?.id === step.id ? editing.field : null}
      editAt={editing?.at}
      lifted={lift?.id === step.id}
      dragged={drag?.id === step.id}
      dim={!!busyStep && busyStep !== step.id}
      menu={menu(step, i)}
      onEdit={(field, at) => edit(step.id, field, at)}
      onDone={(field, text, how) => done(step.id, field, text, how)}
      onMake={(sentence, start, end) => make(step.id, sentence, start, end)}
      onAsks={() => void attempt(step.id, () => setFinal(plan, step.id, false))}
      onTry={onTry ? () => onTry(step.id) : undefined}
      onFix={() => edit(step.id, "say")}
      grip={grip(step, i)}
    />
  ));

  if (adding) {
    const at = shown.steps.findIndex((s) => s.id === adding);
    out.splice(
      at + 1,
      0,
      <li key="adding" className="tt-st">
        <span className="tt-n" aria-hidden>
          <Plus size={14} />
        </span>
        <div className="tt-tx">
          <SayEditor value="" inputs={plan.inputs} label="The new step" placeholder="What to do" onDone={(text, how) => added(adding, text, how)} />
          {local?.stepId === adding && <p className="tt-sub is-bad">{local.text}</p>}
        </div>
      </li>,
    );
  }
  if (left && left.rest === ids(plan)) {
    out.splice(
      Math.min(left.index, out.length),
      0,
      <li key="left" className="tt-left">
        <span className="tt-n" aria-hidden />
        <span>Left out</span>
        <button type="button" className="tt-link" data-focus="undo" onClick={undo}>
          Undo
        </button>
      </li>,
    );
  }

  return (
    <div ref={box} className="relative">
      <ol className="tt-card tt-steps" aria-label="Steps">
        {out}
        {(last.check || checkOpen) && (
          <li key="check" className="tt-chk" data-check>
            {/* a green tick beside a last step that failed would read as a pass */}
            <span className={results.get(last.id)?.ok === false ? "tt-n is-unsure" : "tt-n"}>
              <span className="tt-sr">Worked when</span>
              <Check size={17} strokeWidth={2.6} aria-hidden />
            </span>
            <div className="tt-tx">
              {checkOpen ? (
                <SayEditor value={last.check ?? ""} inputs={plan.inputs} label="How to tell the task worked" placeholder="the total matches the page" at={editing?.at} onDone={(text, how) => done(last.id, "check", text, how)} />
              ) : (
                <button type="button" className="tt-bare tt-say" data-focus="check" aria-label={`Worked when ${readable(last.check!, plan.inputs)}. Change it`} onClick={(e) => edit(last.id, "check", e.detail ? { x: e.clientX, y: e.clientY } : undefined)}>
                  <SayText text={last.check!} inputs={plan.inputs} />
                </button>
              )}
              {checkOpen && local?.stepId === last.id && <p className="tt-sub is-bad">{local.text}</p>}
            </div>
          </li>
        )}
      </ol>
      {drag && <div className="tt-drop" style={{ top: drag.top }} />}
      <p id="tt-move-help" className="tt-sr">
        Press Space to pick the step up, then the arrows to move it.
      </p>
      <p className="tt-sr" aria-live="assertive">
        {said}
      </p>
    </div>
  );
}
