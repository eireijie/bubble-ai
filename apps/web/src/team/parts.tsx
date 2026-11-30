import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Check, ChevronDown, Clock, GitBranch, LayoutGrid, Link2, MessageSquare, Repeat2, SlidersHorizontal, UserCheck, Bot, Share2, Zap } from "lucide-react";
import { stepAgentId, type Agent, type ChannelTeam, type TeamStep, type TeamStepKind } from "@bubble-ai/core";
import { defaultAppearance } from "@bubble-ai/core/src/appearance.ts";
import { Ghost } from "../components/Ghost.tsx";
import { useStore } from "../store.ts";
import { AgentAvatar, cx } from "../components/ui.tsx";
import { numberOf, titleOf } from "./flow.ts";
import { useCreateAgent } from "./createAgentContext.ts";

/** A step's number: its place in the order things happen in. */
export function StepNum({ n, size = 22 }: { n: number; size?: number }) {
  return (
    <span className="grid shrink-0 place-items-center rounded-full bg-chip font-medium text-ink/85 tabular-nums" style={{ width: size, height: size, fontSize: Math.round(size * 0.55) }} aria-hidden>
      {n}
    </span>
  );
}

export function KindIcon({ kind, size = 16 }: { kind: TeamStepKind | "beside" | "agent"; size?: number }) {
  const p = { size, strokeWidth: 1.8, "aria-hidden": true } as const;
  switch (kind) {
    case "schedule":
      return <Clock {...p} />;
    case "watch":
      return <Zap {...p} />;
    case "hook":
      return <Link2 {...p} />;
    case "review":
      return <Repeat2 {...p} />;
    case "ask":
      return <UserCheck {...p} />;
    case "handoff":
      return <Share2 {...p} />;
    case "branch":
      return <GitBranch {...p} />;
    case "hand_out":
      return <LayoutGrid {...p} />;
    case "custom":
      return <SlidersHorizontal {...p} />;
    case "beside":
      return <GitBranch {...p} className="rotate-90" />;
    default:
      return <Bot {...p} />;
  }
}

/** What always starts a team: "A message comes in". */
export function MessageChip({ className, note }: { className?: string; note?: string }) {
  return (
    <span className={cx("inline-flex h-10 items-center gap-1.5 whitespace-nowrap rounded-[8px] border border-line bg-card px-3.5 text-[13px] text-muted", className)}>
      <MessageSquare size={14} aria-hidden /> A message comes in{note ? ` · ${note}` : ""}
    </span>
  );
}

/** A small picture of a step shape: dots are steps, lines are hand-offs. */
export function ShapeGlyph({ kind, className, big = false }: { kind: "beside" | "review" | "handOut" | "branch" | "handoff" | "custom"; className?: string; /** drawn larger: lines keep their weight */ big?: boolean }) {
  const line = { stroke: "currentColor", strokeWidth: big ? 1.6 : 1.3, fill: "none", vectorEffect: big ? "non-scaling-stroke" : undefined } as const;
  const dot = (cx: number, cy: number, r = 2.3) => <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r={big ? r * 0.75 : r} fill="currentColor" />;
  const body = {
    beside: (
      <>
        {dot(3, 8, 2.4)}
        <path d="M5 7 L13 3.5 M5 9 L13 12.5 M25 3.5 L34 7 M25 12.5 L34 9" {...line} />
        <rect x="13" y="1" width="12" height="5" rx="1.5" {...line} />
        <rect x="13" y="10" width="12" height="5" rx="1.5" {...line} />
        {dot(36.5, 8, 2.4)}
      </>
    ),
    review: (
      <>
        {dot(5, 11, 2.4)}
        <path d="M8 11 L28 11" {...line} />
        {dot(31, 11, 2.4)}
        <path d="M31 7.5 C31 1, 5 1, 5 6.5" {...line} strokeDasharray="2.2 1.8" />
        <path d="M2.6 4.8 L5 7.6 L7.4 4.8" {...line} />
      </>
    ),
    handOut: (
      <>
        {dot(4, 8, 2.4)}
        <path d="M6.5 8 L27 2.5 M6.5 8 L27 8 M6.5 8 L27 13.5" {...line} />
        {dot(30, 2.5)}
        {dot(30, 8)}
        {dot(30, 13.5)}
      </>
    ),
    branch: (
      <>
        {dot(3, 8, 2.4)}
        <path d="M5.5 8 L12 8 M21.5 8 L28 3 M21.5 8 L28 13" {...line} />
        <path d="M17 3.5 L21.5 8 L17 12.5 L12.5 8 Z" {...line} />
        {dot(31, 3)}
        {dot(31, 13)}
      </>
    ),
    handoff: (
      <>
        {dot(4, 8, 2.4)}
        <path d="M6.5 8 L19 8" {...line} />
        <circle cx="25" cy="8" r="5" {...line} />
        <circle cx="31" cy="8" r="5" {...line} />
      </>
    ),
    custom: (
      <>
        <path d="M6 4 L34 4 M6 8 L34 8 M6 12 L34 12" {...line} />
        {dot(12, 4)}
        {dot(27, 8)}
        {dot(18, 12)}
      </>
    ),
  }[kind];
  return (
    <svg viewBox="0 0 40 16" aria-hidden className={cx("h-4 w-10 shrink-0", className)}>
      {body}
    </svg>
  );
}

/** A labelled box, like a field in the mockups. */
export function FieldBox({ label, note, children, className }: { label?: string; note?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className="space-y-1.5">
      <div className={cx("rounded-xl border border-line bg-card px-4 py-2.5", className)}>
        {label && <span className="block text-xs text-muted">{label}</span>}
        {children}
      </div>
      {note && <p className="px-2 text-xs text-faint">{note}</p>}
    </div>
  );
}

export function TextBox({ label, value, onChange, placeholder, rows, maxLength, id }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string; rows?: number; maxLength?: number; id?: string }) {
  return (
    <FieldBox label={label}>
      {rows ? (
        <textarea id={id} aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} rows={rows} maxLength={maxLength} className="mt-0.5 block w-full resize-none bg-transparent text-body leading-snug outline-none placeholder:text-faint" />
      ) : (
        <input id={id} aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} maxLength={maxLength} className="mt-0.5 block w-full bg-transparent text-body outline-none placeholder:text-faint" />
      )}
    </FieldBox>
  );
}

/** A value you pick from a list: the box shows it, a native select (so keyboards and screen readers work) sits over it. */
export function PickBox({
  label,
  shown,
  options,
  onPick,
  lead,
  invalid,
  disabledNote,
}: {
  label: string;
  shown: ReactNode;
  options: { value: string; label: string; disabled?: boolean; group?: string }[];
  onPick: (value: string) => void;
  lead?: ReactNode;
  invalid?: boolean;
  disabledNote?: string;
}) {
  const groups = useMemo(() => [...new Set(options.map((o) => o.group ?? ""))], [options]);
  return (
    <div className={cx("relative flex items-center gap-3 rounded-xl border bg-card px-4 py-2.5", invalid ? "border-bad/50" : "border-line")}>
      {lead}
      <span className="min-w-0 flex-1">
        <span className="block text-xs text-muted">{label}</span>
        <span className={cx("block truncate text-body", invalid && "text-bad")}>{shown}</span>
      </span>
      <ChevronDown size={15} className="shrink-0 text-faint" aria-hidden />
      <select aria-label={label} value="" onChange={(e) => e.target.value && onPick(e.target.value)} className="absolute inset-0 h-full w-full cursor-pointer opacity-0">
        <option value="" disabled>
          {disabledNote ?? label}
        </option>
        {groups.map((g) =>
          g ? (
            <optgroup key={g} label={g}>
              {options.filter((o) => o.group === g).map((o) => (
                <option key={o.value} value={o.value} disabled={o.disabled}>
                  {o.label}
                </option>
              ))}
            </optgroup>
          ) : (
            options.filter((o) => !o.group).map((o) => (
              <option key={o.value} value={o.value} disabled={o.disabled}>
                {o.label}
              </option>
            ))
          ),
        )}
      </select>
    </div>
  );
}

/** Who does a step: the agent, or a prompt to pick one. The list ends with "New agent". */
export function AgentField({ value, onChange, label = "Who does it" }: { value: string | null; onChange: (id: string) => void; label?: string }) {
  const agents = useStore((s) => s.agents);
  const agent = agents.find((a) => a.id === value);
  const create = useCreateAgent();
  return (
    <div className="space-y-2">
      <PickBox
        label={label}
        invalid={!agent}
        lead={agent ? <AgentAvatar agent={agent} size={32} interactive={false} /> : <span className="grid size-8 shrink-0 place-items-center rounded-full border border-dashed border-bad/60 text-bad">?</span>}
        shown={agent ? agent.name : "Pick an agent"}
        options={[...agents.map((a) => ({ value: a.id, label: a.name })), ...(create ? [{ value: "__new", label: "New agent" }] : agents.length ? [] : [{ value: "none", label: "Add an agent first", disabled: true }])]}
        onPick={(v) => (v === "__new" ? create?.(onChange) : onChange(v))}
      />
    </div>
  );
}

/** Which steps' results a step uses (and waits for). */
export function InputsField({ team, stepId, options, title, onSet }: { team: ChannelTeam; stepId: string; options: TeamStep[]; title: string; onSet: (ids: string[]) => void }) {
  const step = team.steps?.find((s) => s.id === stepId);
  const current = step?.inputs ?? [];
  if (!options.length) return null;
  return (
    <div className="space-y-1.5">
      <span className="block px-2 text-xs text-muted">{title}</span>
      <div className="overflow-hidden rounded-xl border border-line bg-card divide-y divide-line">
        {options.map((s) => {
          const on = current.includes(s.id);
          return (
            <button
              key={s.id}
              type="button"
              role="checkbox"
              aria-checked={on}
              aria-label={`Step ${numberOf(team, s.id)}, ${titleOf(s)}`}
              onClick={() => onSet(on ? current.filter((x) => x !== s.id) : [...current, s.id])}
              className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left hover:bg-hover"
            >
              <span className={cx("grid size-[22px] shrink-0 place-items-center rounded-full", on ? "bg-info text-white" : "border border-input")}>{on && <Check size={13} strokeWidth={3} />}</span>
              <StepNum n={numberOf(team, s.id)} size={20} />
              <span className="min-w-0 flex-1 truncate text-[14px]">{titleOf(s)}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function agentOfStep(team: ChannelTeam, agents: Agent[], s: TeamStep): Agent | undefined {
  const id = stepAgentId(team, s);
  return id ? agents.find((a) => a.id === id) : undefined;
}

/** True below the width where the app turns into phone pages (the builder becomes a vertical flow). */
export function useIsPhone(): boolean {
  const query = "(max-width: 767px)";
  const [phone, setPhone] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setPhone(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return phone;
}

/** A ghost nobody has picked a look for: the same seed always gives the same one. */
export function SeedGhost({ seed, size }: { seed: string; size: number }) {
  const look = useMemo(() => defaultAppearance(seed), [seed]);
  return <Ghost look={look} size={size} animate={false} label={seed} />;
}

/** The name of the team a hand-off step gives work to: "demo-crew", or "Another team" until one is picked. */
export function useHandoffName(id: string | null | undefined): string {
  const name = useStore((s) => (id ? s.channels.find((c) => c.id === id)?.name : undefined));
  return name ?? "Another team";
}
