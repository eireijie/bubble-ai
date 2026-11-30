import { useRef, useState } from "react";
import { ArrowDown, ArrowUp, ChevronRight, Flag, Plus, Share2, UserCheck } from "lucide-react";
import { isStartKind, stepOrder, type Agent, type ChannelTeam, type TeamStep } from "@bubble-ai/core";
import { useStore } from "../store.ts";
import { AgentAvatar, Button, Modal, agentColor, cx } from "../components/ui.tsx";
import { addChoices, cardSentence, movingAfter, numberOf, rowInputs, stepRows, titleOf, type AddAt, type AddKind, KIND_MARK } from "./flow.ts";
import { AddMenu } from "./AddMenu.tsx";
import { KindIcon, StepNum, agentOfStep, useHandoffName } from "./parts.tsx";
import { StartIcon, StartMenu, startText, useIncomingTeams, type StartPick } from "./starts.tsx";

/** The lines between two rows of steps, with a + to put a step there (and "At the same time" where they split). */
function Connector({ from, to, plus, onAdd }: { from: number; to: number; plus: boolean; onAdd: () => void }) {
  const tall = from > 1 || to > 1;
  const h = tall ? 64 : 44;
  const xs = (n: number) => Array.from({ length: n }, (_, i) => ((i + 0.5) / n) * 100);
  const a = xs(Math.max(from, 1));
  const b = xs(Math.max(to, 1));
  return (
    <div className="relative mx-auto w-full" style={{ height: h }}>
      <svg className="absolute inset-0 h-full w-full overflow-visible text-faint" viewBox={`0 0 100 ${h}`} preserveAspectRatio="none" aria-hidden>
        {a.flatMap((x1) => b.map((x2) => <path key={`${x1}-${x2}`} d={x1 === x2 ? `M ${x1} 0 L ${x2} ${h}` : `M ${x1} 0 C ${x1} ${h / 2}, ${x2} ${h / 2}, ${x2} ${h}`} fill="none" stroke="currentColor" strokeWidth={2} vectorEffect="non-scaling-stroke" />))}
      </svg>
      {to > 1 && <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded-[8px] border border-line bg-panel px-2.5 py-0.5 text-[12px] text-muted">At the same time</span>}
      {plus && (
        <button type="button" onClick={onAdd} aria-label="Add a step here" className="absolute left-1/2 top-1/2 grid size-8 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border border-control-line bg-control shadow-panel">
          <Plus size={15} />
        </button>
      )}
    </div>
  );
}

/** One step as a row: whose it is (the agent's ghost and name) and what it does in a few words. */
function StepCard({ team, step, wide, problem, working, onOpen, onHold }: { team: ChannelTeam; step: TeamStep; wide: boolean; problem?: string; working: boolean; onOpen: () => void; onHold: () => void }) {
  // a long press offers Delete; the tap that ends it must not also open the step
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const held = useRef(false);
  const stop = () => clearTimeout(timer.current);
  const agents = useStore((s) => s.agents);
  const agent = agentOfStep(team, agents, step);
  const mark = KIND_MARK[step.kind];
  const handoff = useHandoffName(step.handoffTo);
  const plain = step.kind === "ask" || step.kind === "handoff";
  const who = step.kind === "ask" ? "You" : step.kind === "handoff" ? handoff : agent?.name;
  const words = cardSentence(step);
  return (
    <button
      type="button"
      onClick={() => (held.current ? (held.current = false) : onOpen())}
      onPointerDown={() => {
        held.current = false;
        stop();
        timer.current = setTimeout(() => {
          held.current = true;
          onHold();
        }, 550);
      }}
      onPointerUp={stop}
      onPointerLeave={stop}
      onPointerCancel={stop}
      onContextMenu={(e) => {
        e.preventDefault();
        stop();
        held.current = true;
        onHold();
      }}
      aria-label={`Step ${numberOf(team, step.id)}, ${titleOf(step)}${working ? ", working now" : ""}${problem ? `. ${problem}` : ""}`}
      className={cx("flex min-w-0 select-none items-center gap-3 rounded-[12px] border bg-card p-3 text-left [-webkit-touch-callout:none]", wide ? "w-full" : "flex-1", problem ? "border-bad/50" : working ? "border-[1.5px]" : "border-transparent")}
      style={working ? { borderColor: agent ? agentColor(agent) : "var(--st-working)" } : undefined}
    >
      {plain ? (
        <span className="grid size-8 shrink-0 place-items-center rounded-[8px] bg-chip text-muted" aria-hidden>
          {step.kind === "ask" ? <UserCheck size={16} strokeWidth={1.8} /> : <Share2 size={16} strokeWidth={1.8} />}
        </span>
      ) : agent ? (
        <AgentAvatar agent={agent} size={32} live={working} interactive={false} />
      ) : (
        <span className="size-8 shrink-0 rounded-full border border-dashed border-bad/60" aria-hidden />
      )}
      <span className="min-w-0 flex-1">
        <span className={cx("block truncate text-[14px] font-semibold", !who && "text-bad")}>{who ?? "Pick an agent"}</span>
        <span className={cx("line-clamp-2 text-[13px] leading-[18px]", working ? "animate-pulse text-ink motion-reduce:animate-none" : "text-muted")}>{words}</span>
      </span>
      {mark && !plain && wide && (
        <span className="shrink-0 text-faint" aria-hidden>
          <KindIcon kind={step.kind} size={15} />
        </span>
      )}
    </button>
  );
}

/** The flow at phone width: what starts it on top, then the steps top to bottom, steps that run together side by side. */
export function PhoneFlow({ team, problems, working, banner, onOpen, onHold, onAdd, onStarts }: { team: ChannelTeam; problems: Map<string, string>; /** the steps a request is on right now */ working?: ReadonlySet<string>; banner: React.ReactNode; onOpen: (id: string) => void; onHold: (id: string) => void; onAdd: (at: AddAt) => void; /** open "Starts when" */ onStarts: () => void }) {
  const steps = team.steps ?? [];
  const rows = stepRows(steps)
    .map((r) => r.filter((s) => !isStartKind(s.kind)))
    .filter((r) => r.length);
  const last = rows.at(-1) ?? [];
  const more = steps.filter((s) => isStartKind(s.kind)).length;
  const firstIn = (row: TeamStep[]) => rowInputs(row).filter((id) => !isStartKind(steps.find((s) => s.id === id)?.kind));
  return (
    <div className="mx-auto flex w-full max-w-md flex-col items-center px-4 pb-6 pt-2">
      {banner}
      <button type="button" onClick={onStarts} aria-label="Starts when" className="inline-flex h-10 items-center gap-1.5 whitespace-nowrap rounded-[8px] border border-line bg-card px-3.5 text-[13px] text-muted hover:bg-hover hover:text-ink">
        <StartIcon kind="message" /> A message comes in{more ? ` · +${more}` : ""}
      </button>
      {rows.map((row, i) => {
        const before = i === 0 ? 1 : rows[i - 1].length;
        return (
          <div key={i} className="flex w-full flex-col items-center">
            <Connector from={before} to={row.length} plus={row.length === 1} onAdd={() => onAdd({ between: { from: firstIn(row), to: row.map((s) => s.id) } })} />
            <div className="flex w-full items-start gap-2.5">
              {row.map((s) => (
                <StepCard key={s.id} team={team} step={s} wide={row.length === 1} problem={problems.get(s.id)} working={!!working?.has(s.id)} onOpen={() => onOpen(s.id)} onHold={() => onHold(s.id)} />
              ))}
            </div>
          </div>
        );
      })}
      <Connector from={Math.max(1, last.length)} to={0} plus onAdd={() => onAdd(last.length ? { between: { from: last.map((s) => s.id), to: [] } } : {})} />
      <span className="inline-flex h-8 items-center gap-1.5 rounded-[8px] border border-line px-3 text-[13px] text-muted">
        <Flag size={13} aria-hidden /> Done
      </span>
    </div>
  );
}

/** "Starts when", at phone width: the team's starts (tap one to change it), then the ways to add one. */
export function StartsSheet({ team, channelId, onOpen, onAdd, onClose }: { team: ChannelTeam; channelId?: string; onOpen: (id: string) => void; onAdd: (p: StartPick) => void; onClose: () => void }) {
  const starts = (team.steps ?? []).filter((s) => isStartKind(s.kind));
  const incoming = useIncomingTeams(channelId);
  const row = "flex min-h-[52px] w-full items-center gap-3.5 px-3.5 text-left text-body";
  return (
    <Modal title="Starts when" onClose={onClose}>
      <div className="space-y-3">
        <div className="overflow-hidden rounded-xl bg-card divide-y divide-line">
          <div className={row}>
            <span className="text-muted">
              <StartIcon kind="message" size={18} />
            </span>
            <span className="min-w-0 flex-1 truncate">A message comes in</span>
            <span className="text-[13px] text-muted">On</span>
          </div>
          {starts.map((s) => (
            <button key={s.id} type="button" onClick={() => onOpen(s.id)} className={cx(row, "hover:bg-hover")}>
              <span className="text-muted">
                <StartIcon kind={s.kind as "schedule" | "watch" | "hook"} size={18} />
              </span>
              <span className="min-w-0 flex-1 truncate">{startText(s)}</span>
              <ChevronRight size={16} className="text-faint" aria-hidden />
            </button>
          ))}
          {incoming.map((t) => (
            <div key={t.id} className={row}>
              <Share2 size={18} strokeWidth={1.9} className="text-muted" aria-hidden />
              <span className="min-w-0 flex-1 truncate">{t.name} hands off</span>
            </div>
          ))}
        </div>
        <div className="px-1.5 pt-1 text-xs text-faint">Add a start</div>
        <div className="overflow-hidden rounded-xl bg-card">
          <StartMenu stacked onPick={onAdd} />
        </div>
      </div>
    </Modal>
  );
}

/** Add a step at phone width: the team's agents first, then the shapes; "After" says where when it isn't between two steps. */
export function AddStepSheet({ team, at, people, onPick, onClose }: { team: ChannelTeam; at: AddAt; people: Agent[]; onPick: (kind: AddKind, anchor: string | null, agentId?: string) => void; onClose: () => void }) {
  const order = stepOrder(team.steps ?? []).filter((s) => !isStartKind(s.kind));
  const [anchor, setAnchor] = useState<string | null>(at.after ?? order.at(-1)?.id ?? null);
  const choices = addChoices(order.length === 0, at);
  return (
    <Modal title="Add a step" onClose={onClose}>
      <div className="space-y-3">
        {!at.between && order.length > 0 && (
          <label className="flex items-center gap-3 text-body text-muted">
            After
            <select aria-label="After" value={anchor ?? ""} onChange={(e) => setAnchor(e.target.value)} className="h-10 min-w-0 flex-1 rounded-[8px] border border-control-line bg-control px-3 text-ink">
              {order.map((s) => (
                <option key={s.id} value={s.id}>
                  {numberOf(team, s.id)}. {titleOf(s)}
                </option>
              ))}
            </select>
          </label>
        )}
        <AddMenu phone people={people} you={choices.you} shapes={choices.shapes} onPick={(kind, agentId) => onPick(kind, at.between ? null : anchor, agentId)} />
      </div>
    </Modal>
  );
}

/** Change the order steps happen in: a step moves up or down one place. */
export function ReorderSheet({ team, onChange, onClose }: { team: ChannelTeam; onChange: (t: ChannelTeam) => void; onClose: () => void }) {
  const order = stepOrder(team.steps ?? []).filter((s) => !isStartKind(s.kind));
  return (
    <Modal title="Reorder steps" onClose={onClose}>
      <ol className="overflow-hidden rounded-3xl border border-line bg-card divide-y divide-line">
        {order.map((s, i) => (
          <li key={s.id} className="flex items-center gap-3 px-4 py-2.5">
            <StepNum n={i + 1} />
            <span className="min-w-0 flex-1 truncate text-body">{titleOf(s)}</span>
            <button type="button" disabled={i === 0} aria-label={`Move ${titleOf(s)} up`} onClick={() => onChange(movingAfter(team, s.id, i >= 2 ? order[i - 2].id : null))} className="circle circle-sm disabled:opacity-30">
              <ArrowUp size={16} />
            </button>
            <button type="button" disabled={i === order.length - 1} aria-label={`Move ${titleOf(s)} down`} onClick={() => onChange(movingAfter(team, s.id, order[i + 1].id))} className="circle circle-sm disabled:opacity-30">
              <ArrowDown size={16} />
            </button>
          </li>
        ))}
      </ol>
      <div className="mt-4 flex justify-end">
        <Button type="button" variant="primary" onClick={onClose}>
          Done
        </Button>
      </div>
    </Modal>
  );
}
