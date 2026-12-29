import {
  DEFAULT_ROUNDS,
  STEP_GAP,
  STEP_ROW,
  STEP_W,
  chartFromSteps,
  migrateTeam,
  graphFromTemplate,
  layoutSteps,
  normalizeSteps,
  stepAgentId,
  stepGraph,
  stepLevels,
  stepNeedsAgent,
  stepOrder,
  stepsAfter,
  stepsProblem,
  DEFAULT_SCHEDULE_PROMPT,
  scheduleProblem,
  watchStartProblem,
  START_WORDS,
  startSteps,
  isStartKind,
  teamStarts,
  titleAsVerb,
  workSteps,
  type Agent,
  type ChannelTeam,
  type FlowLane,
  type FlowLine,
  type TeamFlow,
  type TeamRole,
  type TeamStep,
  type TeamStepKind,
  type TeamTemplate,
} from "@bubble-ai/core";

// Editing a team's flow chart. Every change goes through `normalizeSteps`, so the arrows (`nexts`,
// `inputs`, `next`) always agree with each other and any client can read any step. These mirror
// the iPhone's helpers (TeamFlow.swift) so both apps edit a team the same way.

export const emptyTeam = (): ChannelTeam => ({ nodes: [], edges: [], roles: [], steps: [] });

/** A stepped team with its plain chart kept in step, so the rest of the app (and older apps) see who's on it. */
export function withChart(team: ChannelTeam): ChannelTeam {
  return { ...team, ...chartFromSteps(team, team.nodes) };
}

const stepsOf = (team: Pick<ChannelTeam, "steps">) => team.steps ?? [];
export const stepById = (team: Pick<ChannelTeam, "steps">, id: string | null | undefined) => stepsOf(team).find((s) => s.id === id);
export const roleById = (team: Pick<ChannelTeam, "roles">, id: string | null | undefined) => (team.roles ?? []).find((r) => r.id === id);
export const titleOf = (s: Pick<TeamStep, "action">) => s.action.trim() || "Untitled step";

/** The number a step shows ("step 3"): its place in the order things happen in. */
export function numberOf(team: Pick<ChannelTeam, "steps">, id: string | null | undefined): number {
  return workSteps(stepsOf(team)).findIndex((s) => s.id === id) + 1;
}

/** The steps as rows, in order; steps in a row run at the same time. */
export function stepRows<T extends { id: string }>(steps: T[]): T[][] {
  const full = steps as unknown as TeamStep[];
  const level = stepLevels(full);
  const rows = new Map<number, T[]>();
  for (const s of stepOrder(full)) {
    const lv = level.get(s.id) ?? 0;
    rows.set(lv, [...(rows.get(lv) ?? []), steps.find((x) => x.id === s.id)!]);
  }
  return [...rows.keys()].sort((a, b) => a - b).map((k) => rows.get(k)!);
}

/** The steps the ones in a row really wait for (not just whatever sits in the row above). Nothing = they start with the request. */
export function rowInputs(row: Pick<TeamStep, "inputs">[]): string[] {
  return [...new Set(row.flatMap((s) => s.inputs ?? []))];
}

/** A step id that isn't taken. */
export function freeStepId(team: Pick<ChannelTeam, "steps">, prefix = "step"): string {
  const taken = new Set(stepsOf(team).map((s) => s.id));
  let n = stepsOf(team).length + 1;
  while (taken.has(`${prefix}-${n}`)) n++;
  return `${prefix}-${n}`;
}

function edit(team: ChannelTeam, change: (all: TeamStep[]) => TeamStep[]): ChannelTeam {
  return { ...team, steps: normalizeSteps(change(stepsOf(team).map((s) => ({ ...s })))) };
}

const blank = (s: TeamStep): TeamStep => ({ ...s, inputs: [], nexts: [], next: null });

/** Draw an arrow a -> b (both ends, and `next`). */
export function connecting(team: ChannelTeam, a: string, b: string): ChannelTeam {
  if (a === b || isStartKind(stepById(team, b)?.kind)) return team;
  const src = stepById(team, a);
  // an if/else leads only where its Yes and No point: fill an empty one, or do nothing when both are taken
  if (src?.kind === "branch") {
    if (src.ifTrue === b || src.ifFalse === b) return team;
    return updating(team, a, !src.ifTrue ? { ifTrue: b } : !src.ifFalse ? { ifFalse: b } : {});
  }
  return edit(team, (all) =>
    all.map((s) => {
      if (s.id === a && !(s.nexts ?? []).includes(b)) return { ...s, nexts: [...(s.nexts ?? []), b] };
      if (s.id === b && !(s.inputs ?? []).includes(a)) return { ...s, inputs: [...(s.inputs ?? []), a] };
      return s;
    }),
  );
}

/** Remove the arrow a -> b from both ends and from `next`. */
export function disconnecting(team: ChannelTeam, a: string, b: string): ChannelTeam {
  return edit(team, (all) =>
    all.map((s) => {
      let out = s;
      if (s.id === a) {
        out = { ...out, nexts: (s.nexts ?? []).filter((x) => x !== b), next: s.next === b ? null : s.next };
        if (s.kind === "branch") out = { ...out, ifTrue: s.ifTrue === b ? null : s.ifTrue, ifFalse: s.ifFalse === b ? null : s.ifFalse };
      }
      if (s.id === b) out = { ...out, inputs: (s.inputs ?? []).filter((x) => x !== a) };
      return out;
    }),
  );
}

/** An if/else's Yes and No arrows live on the step, so cutting its arrow clears them: put back the ones that led to `from`, now leading to `to`. */
function redirecting(next: ChannelTeam, before: ChannelTeam, a: string, from: string, to: string): ChannelTeam {
  const src = stepById(before, a);
  if (!src || src.kind !== "branch" || (src.ifTrue !== from && src.ifFalse !== from)) return next;
  return updating(next, a, { ...(src.ifTrue === from ? { ifTrue: to } : {}), ...(src.ifFalse === from ? { ifFalse: to } : {}) });
}

/** Only a team with steps starts its own request that a hand-off can wait on; a plain chart takes the work and that's all. Not picked yet = no reason to say no. */
export const handoffCanWait = (target: { settings: { team: Pick<ChannelTeam, "steps"> | null } } | undefined): boolean => !target || !!target.settings.team?.steps?.length;

/** The steps a step can take its input from: every step that doesn't come after it. */
export function possibleInputs(team: ChannelTeam, id: string): TeamStep[] {
  const after = stepsAfter(stepsOf(team), id);
  return stepOrder(stepsOf(team)).filter((s) => s.id !== id && !isStartKind(s.kind) && !after.has(s.id));
}

/** The steps whose results a step receives. */
export const inputIds = (s: TeamStep): string[] => s.inputs ?? [];

/** Make `ids` exactly the steps `id` receives results from. */
export function settingInputs(team: ChannelTeam, id: string, ids: string[]): ChannelTeam {
  let next = team;
  const current = inputIds(stepById(team, id) ?? ({} as TeamStep));
  // the arrow from a start (a schedule, an app, a web link) isn't a result, so it stays
  for (const a of current) if (!ids.includes(a) && !isStartKind(stepById(team, a)?.kind)) next = disconnecting(next, a, id);
  for (const a of ids) if (!current.includes(a)) next = connecting(next, a, id);
  return next;
}

/** Change one step; its arrows are kept as they are (edit those with the arrow helpers). */
export function updating(team: ChannelTeam, id: string, patch: Partial<TeamStep> | ((s: TeamStep) => TeamStep)): ChannelTeam {
  return edit(team, (all) => all.map((s) => (s.id === id ? (typeof patch === "function" ? patch(s) : { ...s, ...patch }) : s)));
}

/** Add a step with no arrows yet. */
export const appending = (team: ChannelTeam, step: TeamStep): ChannelTeam => edit(team, (all) => [...all, step]);

/**
 * Put a new step on the chart. `after` = in the middle of that step's arrows (it leads to what the
 * step led to); `beside` = at the same time as that step (same inputs, same followers); neither =
 * a new start, or after the last steps when there are steps already and `atEnd`.
 */
export function inserting(team: ChannelTeam, step: TeamStep, where: { after?: string | null; beside?: string | null; atEnd?: boolean } = {}): ChannelTeam {
  const fresh = blank(step);
  let next = appending(team, fresh);
  const after = stepById(team, where.after);
  const beside = stepById(team, where.beside);
  if (after) {
    const followers = (after.nexts ?? []).filter((id) => stepById(team, id));
    for (const f of followers) next = disconnecting(next, after.id, f);
    next = connecting(next, after.id, fresh.id);
    for (const f of followers) if (f !== fresh.id) next = connecting(next, fresh.id, f);
    for (const f of followers) next = redirecting(next, team, after.id, f, fresh.id);
  } else if (beside) {
    for (const i of inputIds(beside)) next = connecting(next, i, fresh.id);
    for (const n of beside.nexts ?? []) next = connecting(next, fresh.id, n);
  } else if (where.atEnd) {
    const g = stepGraph(stepsOf(team));
    const ends = stepOrder(stepsOf(team)).filter((s) => !(g.outs.get(s.id) ?? []).length && s.kind !== "branch");
    for (const e of ends) next = connecting(next, e.id, fresh.id);
  }
  return next;
}

/** Put a new step just before `id`: it gets what `id` was waiting for, and `id` waits for it. */
export function insertingBefore(team: ChannelTeam, step: TeamStep, id: string): ChannelTeam {
  const anchor = stepById(team, id);
  if (!anchor) return team;
  const fresh = blank(step);
  let next = appending(team, fresh);
  for (const i of inputIds(anchor)) next = redirecting(connecting(disconnecting(next, i, id), i, fresh.id), team, i, id, fresh.id);
  return connecting(next, fresh.id, id);
}

/** Put a step in between: what `from` led to in `to` now goes through it. Empty `from` = a new start; empty `to` = the end. */
export function insertingBetween(team: ChannelTeam, step: TeamStep, from: string[], to: string[]): ChannelTeam {
  const fresh = blank(step);
  let next = appending(team, fresh);
  const live = to.filter((id) => stepById(team, id));
  for (const a of from.filter((id) => stepById(team, id))) {
    for (const b of live) next = disconnecting(next, a, b);
    next = connecting(next, a, fresh.id);
  }
  for (const b of live) next = connecting(next, fresh.id, b);
  for (const a of from) for (const b of live) next = redirecting(next, team, a, b, fresh.id);
  return next;
}

/** Take a step off. Whatever led to it now leads to whatever followed it, and arrows that pointed at it are cleared. */
export function removingStep(team: ChannelTeam, id: string): ChannelTeam {
  const gone = stepById(team, id);
  if (!gone) return team;
  const before = inputIds(gone);
  const after = stepGraph(stepsOf(team)).outs.get(id) ?? [];
  let next = team;
  for (const a of before) next = disconnecting(next, a, id);
  for (const b of after) next = disconnecting(next, id, b);
  next = edit(next, (all) =>
    all
      .filter((s) => s.id !== id)
      .map((s) => {
        // cutting the arrows above already cleared an if/else's Yes/No, so read them from before
        const was = stepById(team, s.id) ?? s;
        const onward = after.find((x) => x !== s.id) ?? null;
        return {
          ...s,
          sendBackTo: s.sendBackTo === id ? null : s.sendBackTo,
          // an if/else's arrow to the step now goes to whatever followed it
          ifTrue: was.ifTrue === id ? onward : s.ifTrue,
          ifFalse: was.ifFalse === id ? onward : s.ifFalse,
        };
      }),
  );
  for (const a of before) for (const b of after) if (a !== b) next = connecting(next, a, b);
  return next;
}

/** Whether taking a step off loses something worth a second look: its prompt, or arrows to or from it. */
export function stepNeedsConfirm(team: ChannelTeam, id: string): boolean {
  const s = stepById(team, id);
  if (!s) return false;
  const g = stepGraph(stepsOf(team));
  // anything the person filled in counts, not just the prompt
  const typed = [s.prompt, s.show, s.condition, s.handoffTo, s.reviewBy, s.sendBackTo, s.ifTrue, s.ifFalse].some((v) => !!(v ?? "").trim()) || !!s.rule || !!s.handTo?.length;
  return typed || (g.ins.get(id) ?? []).length > 0 || (g.outs.get(id) ?? []).length > 0 || (g.back.get(id) ?? []).length > 0;
}

/** Whether a key press should delete the picked step: Delete or Backspace, not while typing, not with a dialog open. */
export function isStepDeleteKey(e: { key: string; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; defaultPrevented?: boolean; target: EventTarget | null }, picked: string | null, dialogOpen = false): boolean {
  if (!picked || dialogOpen || e.defaultPrevented) return false;
  if (e.key !== "Delete" && e.key !== "Backspace") return false;
  if (e.metaKey || e.ctrlKey || e.altKey) return false;
  const t = e.target as { tagName?: string; isContentEditable?: boolean } | null;
  const tag = (t?.tagName ?? "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || t?.isContentEditable) return false;
  // a menu, list or switch has the focus: Delete belongs to it, not to the picked step
  const c = (e.target as { closest?: (s: string) => unknown } | null)?.closest;
  if (typeof c === "function" && (e.target as Element).closest('[role="menu"],[role="listbox"],[role="combobox"],[role="switch"],summary')) return false;
  return true;
}

/** Move a step to sit right after `target` (null = first). It leaves its place and takes `target`'s followers. */
export function movingAfter(team: ChannelTeam, id: string, target: string | null): ChannelTeam {
  const moved = stepById(team, id);
  if (!moved || target === id) return team;
  let next = removingStep(team, id);
  const fresh = blank(moved);
  if (target && stepById(next, target)) next = inserting(next, fresh, { after: target });
  else {
    // first: the steps that started before now wait for it
    const starts = startSteps(stepsOf(next)).map((s) => s.id);
    next = appending(next, fresh);
    for (const s of starts) next = connecting(next, fresh.id, s);
  }
  // it is the same step in a new place: whatever pointed at it (send-backs, if/else arrows) still does
  const was = new Map(stepsOf(team).map((s) => [s.id, s]));
  return edit(next, (all) =>
    all.map((s) => {
      const old = was.get(s.id);
      if (!old || s.id === id) return s;
      return { ...s, ...(old.sendBackTo === id ? { sendBackTo: id } : {}), ...(old.ifTrue === id ? { ifTrue: id } : {}), ...(old.ifFalse === id ? { ifFalse: id } : {}) };
    }),
  );
}

// --- new steps ----------------------------------------------------------------------------

export type AddKind = "schedule" | "agent" | "beside" | "review" | "ask" | "handoff" | "branch" | "custom" | "handOut";

export const ADD_KINDS: { kind: AddKind; title: string; blurb: string }[] = [
  { kind: "schedule", title: "Schedule", blurb: "Starts the team at set times." },
  { kind: "agent", title: "Agent step", blurb: "An agent does one thing." },
  { kind: "beside", title: "Side by side", blurb: "Runs at the same time as the step before." },
  { kind: "review", title: "Repeat until approved", blurb: "A checker sends it back until it's right." },
  { kind: "ask", title: "Ask me", blurb: "Waits for your yes." },
  { kind: "handOut", title: "Split the work", blurb: "One agent hands pieces to the others." },
  { kind: "branch", title: "If / else", blurb: "Goes one way or the other." },
  { kind: "handoff", title: "Hand off to another team", blurb: "Another team takes it from here." },
  { kind: "custom", title: "Fully custom", blurb: "Write its rules yourself." },
];

/** The shapes the + menu lists under the agents, in its order. */
export const SHAPES: AddKind[] = ["beside", "review", "handOut", "branch", "handoff", "custom"];

/**
 * What the + menu offers: the team's agents (and You, for an Ask me step) first, then the shapes.
 * On an empty chart only agents, Split the work and Fully custom; in front of the first steps, nothing
 * that needs a step before it.
 */
export function addChoices(empty: boolean, at: AddAt): { you: boolean; shapes: AddKind[] } {
  if (empty) return { you: false, shapes: ["handOut", "custom"] };
  if (at.between && !at.between.from.length) return { you: true, shapes: ["handOut", "branch", "handoff", "custom"] };
  return { you: true, shapes: SHAPES };
}

/** The agents the + menu leads with: the ones already on the team, then the picked lead and the rest picked for it; everyone when there are none. */
export function menuAgents<A extends { id: string }>(team: ChannelTeam, agents: A[], leadId?: string | null, pool?: string[]): A[] {
  const ids = [...new Set([...teamAgentIds(team), ...(leadId ? [leadId] : []), ...(pool ?? [])])];
  const on = ids.map((id) => agents.find((a) => a.id === id)).filter((a): a is A => !!a);
  return on.length ? on : agents;
}

/** A new step of this kind with sensible words in it. An agent step picked from the menu's bubbles names its agent and waits to be told what it does. */
export function newStep(team: ChannelTeam, kind: AddKind, anchor: string | null, agents: Pick<Agent, "id">[], agentId?: string | null): TeamStep {
  const id = freeStepId(team);
  const anchorStep = stepById(team, anchor);
  const fallback = (anchorStep && stepAgentId(team, anchorStep)) || stepsOf(team).map((s) => stepAgentId(team, s)).filter((a): a is string => !!a).at(-1) || agents[0]?.id || null;
  const base = { id, roleId: "", next: null, x: 0, y: 0 };
  switch (kind) {
    case "schedule":
      return { ...base, kind: "schedule", action: "", schedule: "0 9 * * 1", timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC", prompt: DEFAULT_SCHEDULE_PROMPT, enabled: true };
    case "agent":
      return { ...base, kind: "do", action: agentId ? "" : "New step", agentId: agentId ?? fallback };
    case "beside":
      return { ...base, kind: "do", action: "New step", agentId: fallback };
    case "review":
      return { ...base, kind: "review", action: "Check the work", sendBackTo: anchor, maxRounds: DEFAULT_ROUNDS, agentId: fallback };
    case "ask":
      return { ...base, kind: "ask", action: "Approve before it goes on", notifyPhone: true };
    case "handoff":
      return { ...base, kind: "handoff", action: "Hand off the work", waitForReply: true };
    case "branch":
      return { ...base, kind: "branch", action: "Decide where to go", maxRounds: DEFAULT_ROUNDS, agentId: fallback };
    case "custom":
      return { ...base, kind: "custom", action: "Custom step", agentId: fallback };
    case "handOut":
      return { ...base, kind: "hand_out", action: "Split the work", maxRounds: DEFAULT_ROUNDS, handTo: [], agentId: fallback };
  }
}

/** Where an Add puts the new step. */
export interface AddAt {
  /** between these steps (empty `from` = at the start, empty `to` = at the end) */
  between?: { from: string[]; to: string[] };
  /** or right after this step */
  after?: string | null;
}

/** Add a step of `kind` and return the team and the new step's id. `agentId`: the agent picked for it in the + menu. */
export function addStep(team: ChannelTeam, kind: AddKind, at: AddAt, agents: Pick<Agent, "id">[], agentId?: string | null): { team: ChannelTeam; id: string } {
  // a step put in front of the first steps comes after the team's starts too, not beside them
  if (at.between && !at.between.from.length) {
    const to = at.between.to;
    at = { between: { from: teamStarts(stepsOf(team)).filter((s) => (s.nexts ?? []).some((n) => to.includes(n))).map((s) => s.id), to } };
  }
  const anchor = at.after ?? (at.between?.from.filter((id) => !isStartKind(stepById(team, id)?.kind)).at(-1) || null);
  const fresh = newStep(team, kind, anchor, agents, agentId);
  let next: ChannelTeam;
  if (kind === "schedule") return addStart(team, "schedule");
  else if (kind === "beside") next = inserting(team, fresh, { beside: anchor });
  else if (at.between) next = insertingBetween(team, fresh, at.between.from, at.between.to);
  else if (anchor) next = inserting(team, fresh, { after: anchor });
  else next = inserting(team, fresh, { atEnd: stepsOf(team).length > 0 });
  return { team: next, id: fresh.id };
}

/**
 * Add a start beside "A message comes in": a schedule, an app start or a web link. It leads to the
 * steps a message starts. A web link's secret comes from the hub when the team is saved ("" asks for
 * one, also when an earlier link with this id was just removed).
 */
export function addStart(team: ChannelTeam, kind: "schedule" | "watch" | "hook", patch: Partial<TeamStep> = {}): { team: ChannelTeam; id: string } {
  const id = freeStepId(team, kind === "schedule" ? "schedule" : kind === "watch" ? "app" : "link");
  const base = { id, roleId: "", action: "", next: null, x: 0, y: 0, enabled: true };
  const fresh: TeamStep =
    kind === "schedule"
      ? { ...base, kind, schedule: "0 9 * * 1", timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC", prompt: DEFAULT_SCHEDULE_PROMPT }
      : kind === "watch"
        ? { ...base, kind, watchService: "github", watchKinds: [] }
        : { ...base, kind, hookToken: "" };
  let next = appending(team, { ...fresh, ...patch });
  for (const s of startSteps(stepsOf(team))) next = connecting(next, id, s.id);
  return { team: next, id };
}

/** Change what kind a step is, keeping its words and arrows, with the fields the new kind needs. */
export function retype(team: ChannelTeam, id: string, kind: TeamStepKind, agents: Pick<Agent, "id">[]): ChannelTeam {
  const s = stepById(team, id);
  if (!s || s.kind === kind) return team;
  const earlier = stepOrder(stepsOf(team)).filter((x) => x.id !== id && stepsAfter(stepsOf(team), x.id).has(id));
  const agentId = stepAgentId(team, s) ?? agents[0]?.id ?? null;
  return updating(team, id, (cur) => {
    const out: TeamStep = { ...cur, kind };
    if (stepNeedsAgent({ kind, rule: kind === "branch" ? cur.rule : undefined }) && !out.agentId) out.agentId = agentId;
    if (kind === "review") {
      out.sendBackTo = cur.sendBackTo ?? earlier.at(-1)?.id ?? null;
      out.maxRounds = cur.maxRounds ?? DEFAULT_ROUNDS;
    }
    if (kind === "hand_out") {
      out.handTo = cur.handTo ?? [];
      out.maxRounds = cur.maxRounds ?? DEFAULT_ROUNDS;
    }
    if (kind === "branch") out.maxRounds = cur.maxRounds ?? DEFAULT_ROUNDS;
    if (kind === "ask") out.notifyPhone = cur.notifyPhone ?? true;
    if (kind === "handoff") out.waitForReply = cur.waitForReply ?? true;
    return out;
  });
}

// --- the canvas ---------------------------------------------------------------------------

/**
 * The chart is stored top to bottom (`layoutSteps`: a row for each level, steps that run together
 * side by side). The desktop canvas reads it left to right, so a stored (x, y) is drawn at
 * (y, x) with a different spacing. These two keep that in one place.
 */
export const BOX_W = 188;
export const BOX_H = 104;
const COL = 264;
const LANE = 172;
export function toCanvas(s: { x: number; y: number }): { x: number; y: number } {
  return { x: (s.y / STEP_ROW) * COL, y: (s.x / (STEP_W + STEP_GAP)) * LANE };
}
export function fromCanvas(p: { x: number; y: number }): { x: number; y: number } {
  return { x: Math.round((p.y / LANE) * (STEP_W + STEP_GAP)), y: Math.round((p.x / COL) * STEP_ROW) };
}

/** Lay every step out again, except the ones someone dragged to where they are (`keep`). */
export function relayout(team: ChannelTeam, keep: ReadonlySet<string> = new Set()): ChannelTeam {
  const laid = layoutSteps(stepsOf(team));
  return { ...team, steps: laid.map((s, i) => (keep.has(s.id) ? { ...s, x: stepsOf(team)[i].x, y: stepsOf(team)[i].y } : s)) };
}

// --- checking -----------------------------------------------------------------------------

/** The first thing wrong with one step on its own, or null. */
export function stepProblem(team: ChannelTeam, s: TeamStep): string | null {
  const roles = team.roles ?? [];
  const steps = stepsOf(team);
  const ids = new Set(steps.map((x) => x.id));
  const roleIds = new Set(roles.map((r) => r.id));
  const label = s.action.trim() || roles.find((r) => r.id === s.roleId)?.name || "a step";
  const role = s.roleId ? roles.find((r) => r.id === s.roleId) : undefined;
  if (s.roleId && !role) return "A step belongs to a role that isn't on the team.";
  if (stepNeedsAgent(s) && !stepAgentId(team, s)) return role ? `Pick an agent for ${role.name}.` : `Pick an agent for “${label}”.`;
  const refs = [...(s.nexts ?? []), ...(s.next ? [s.next] : []), ...(s.inputs ?? [])];
  if (refs.some((r) => !ids.has(r))) return "A step leads to a step that isn't there.";
  if (refs.includes(s.id)) return "A step can't lead to itself.";
  if (s.kind === "review") {
    if (!s.sendBackTo || !ids.has(s.sendBackTo)) return `Say where “${label}” sends work back to.`;
    if (s.sendBackTo === s.id) return "A review can't send work back to itself.";
  }
  if (s.kind === "ask" && s.sendBackTo) {
    if (!ids.has(s.sendBackTo)) return `Say where “${label}” sends work back to.`;
    if (s.sendBackTo === s.id) return "A step can't send work back to itself.";
  }
  if (s.kind === "hand_out") {
    if (!s.handTo?.length) return `Pick who “${label}” hands pieces to.`;
    if (s.handTo.some((r) => !roleIds.has(r)) || (s.reviewBy && !roleIds.has(s.reviewBy))) return "A hand-out names a role that isn't on the team.";
    for (const r of [...s.handTo, ...(s.reviewBy ? [s.reviewBy] : [])]) {
      const rl = roles.find((x) => x.id === r);
      if (rl && !rl.agentId) return `Pick an agent for ${rl.name}.`;
    }
  }
  if (s.kind === "handoff" && !s.handoffTo) return `Pick the team “${label}” hands the work to.`;
  if (s.kind === "schedule") {
    const problem = scheduleProblem(s);
    if (problem) return problem;
  }
  if (s.kind === "watch") {
    const problem = watchStartProblem(s);
    if (problem) return problem;
  }
  if (isStartKind(s.kind) && !(s.nexts ?? []).length) return `Point ${START_WORDS[s.kind].the} at the steps it starts.`;
  if (s.kind === "branch") {
    if (!s.rule && !(s.condition ?? "").trim()) return `Say what “${label}” checks for.`;
    if (s.rule && !s.rule.value.trim()) return `Say what “${label}” looks for in the result.`;
    for (const t of [s.ifTrue, s.ifFalse]) {
      if (t && !ids.has(t)) return "A step leads to a step that isn't there.";
      if (t === s.id) return "A step can't lead to itself.";
    }
    if (!s.ifTrue && !s.ifFalse) return `Say where “${label}” goes next.`;
  }
  return null;
}

/** What's wrong with the team, one plain line each, and which steps they belong to. Empty when it works. */
export function stepProblems(team: ChannelTeam): { lines: string[]; byStep: Map<string, string> } {
  const byStep = new Map<string, string>();
  const steps = stepsOf(team);
  for (const s of steps) {
    const p = stepProblem(team, s);
    if (p) byStep.set(s.id, p);
  }
  const lines = [...new Set(byStep.values())];
  if (!lines.length) {
    const p = stepsProblem(team);
    if (p) lines.push(p);
  }
  return { lines, byStep };
}

// --- templates ----------------------------------------------------------------------------

/** A template as a team to edit: every step names its own agent (a different one each where it can); roles stay only where a split-the-work step needs them. */
/** Who a template casts: the agents picked for the team when there are any, otherwise everyone. */
export function castFrom<A extends { id: string }>(agents: A[], pool?: string[]): A[] {
  const picked = pool?.length ? agents.filter((a) => pool.includes(a.id)) : [];
  return picked.length ? picked : agents;
}

export function fillTemplate(t: Pick<TeamTemplate, "roles" | "steps">, agents: Pick<Agent, "id" | "harness">[], base: ChannelTeam | null = null): ChannelTeam {
  const used = new Set<string>();
  const { roles, steps } = graphFromTemplate(t, ({ harness, index }) => {
    const pick = agents.find((a) => a.harness === harness && !used.has(a.id)) ?? agents.find((a) => a.harness === harness) ?? agents.find((a) => !used.has(a.id)) ?? (agents.length ? agents[index % agents.length] : undefined);
    if (pick) used.add(pick.id);
    return pick?.id ?? null;
  });
  return withChart({ ...(base ?? emptyTeam()), nodes: [], edges: [], roles: sepRoles(roles, steps, agents), steps: keepReviewersApart(steps, agents) });
}

/** A review or challenge step never goes to the agent whose work it reviews, when another agent exists. */
export function keepReviewersApart<T extends { id: string; kind: string; next?: string | null; sendBackTo?: string | null; agentId?: string | null }>(steps: T[], agents: Pick<Agent, "id">[]): T[] {
  if (agents.length < 2) return steps;
  const out = steps.map((s) => ({ ...s }));
  for (const s of out) {
    if (s.kind !== "review") continue;
    const reviewed = out.find((x) => x.next === s.id) ?? out.find((x) => x.id === s.sendBackTo);
    if (!reviewed?.agentId || s.agentId !== reviewed.agentId) continue;
    // someone who isn't the author, preferring the one doing the least so far
    const load = (id: string) => out.filter((x) => x.agentId === id).length;
    const other = agents.filter((a) => a.id !== reviewed.agentId).sort((a, b) => load(a.id) - load(b.id))[0];
    if (other) s.agentId = other.id;
  }
  return out;
}

/** Pieces are checked by someone who didn't build them: the reviewer role keeps its agent and the builders take the others (the same one twice when only one is left). */
function sepRoles<R extends { id: string; agentId?: string | null }>(roles: R[], _steps: unknown, agents: Pick<Agent, "id">[]): R[] {
  if (agents.length < 2) return roles;
  const reviewer = roles.find((r) => r.id === "reviewer");
  if (!reviewer?.agentId) return roles;
  const others = agents.filter((a) => a.id !== reviewer.agentId);
  if (!others.length) return roles;
  let i = 0;
  return roles.map((r) => (r.id === "reviewer" || (r.agentId && r.agentId !== reviewer.agentId) ? r : { ...r, agentId: others[i++ % others.length].id }));
}

/** Steps an agent drew, as a team: normalized and laid out. */
export function teamFromSteps(steps: TeamStep[], base: ChannelTeam | null = null): ChannelTeam {
  return withChart({ ...(base ?? emptyTeam()), nodes: [], edges: [], roles: [], steps: layoutSteps(normalizeSteps(steps)) });
}

/** The agents that do things on a team, once each, in the order they work. */
export function teamAgentIds(team: ChannelTeam): string[] {
  return [...new Set(stepOrder(stepsOf(team)).map((s) => stepAgentId(team, s)).filter((a): a is string => !!a))];
}

export const KIND_MARK: Record<TeamStepKind, string | null> = {
  do: null,
  review: "Repeats until approved",
  ask: "Asks you",
  handoff: "Hands off",
  branch: "If / else",
  hand_out: "Splits the work",
  custom: "Custom",
  schedule: "Schedule",
  watch: "App",
  hook: "Web link",
};

export type { TeamRole };

/** A saved team ready to edit: an older linear team becomes a flow chart (prompts on the steps, every arrow spelled out), and each step names its agent. */
export function prepareTeam(team: ChannelTeam | null | undefined, liveAgents?: Set<string>): ChannelTeam {
  const base = team ?? emptyTeam();
  const migrated = migrateTeam({ ...base, roles: base.roles ?? [], steps: base.steps ?? [] });
  const steps = (migrated.steps ?? []).map((s) => {
    const agentId = s.agentId ?? stepAgentId(migrated, s);
    // an agent that is gone needs someone new
    return { ...s, agentId: agentId && liveAgents?.size && !liveAgents.has(agentId) ? null : agentId };
  });
  const out = { ...base, roles: migrated.roles ?? [], steps };
  // steps that were never laid out (an agent drew them) get a place on the chart
  return steps.length > 1 && steps.every((s) => s.x === steps[0].x && s.y === steps[0].y) ? relayout(out) : out;
}


// --- a request's lanes ----------------------------------------------------------------------

/** Every step that has started in a request, by step id. An older request without lanes gets some made from where it is. */
export function lanesOf(flow: TeamFlow): Record<string, FlowLane> {
  if (flow.lanes && Object.keys(flow.lanes).length) return flow.lanes;
  const out: Record<string, FlowLane> = {};
  const lane = (stepId: string, status: FlowLane["status"], waitingFor: FlowLane["waitingFor"] = null): FlowLane => ({ stepId, status, taskId: null, carry: null, pieces: {}, waitingFor });
  for (const h of flow.history) if (h.verdict === "done" || h.verdict === "approved") out[h.stepId] = lane(h.stepId, "done");
  if (flow.status === "running" || flow.status === "waiting") out[flow.stepId] = lane(flow.stepId, flow.status, flow.waitingFor);
  return out;
}

/** The lanes waiting on a person. */
export const waitingLanes = (flow: TeamFlow): FlowLane[] => Object.values(lanesOf(flow)).filter((l) => l.status === "waiting" && !!l.waitingFor);

/** The steps a request is working on right now (not the ones waiting on a person). */
export function runningStepIds(flow: TeamFlow | null | undefined): string[] {
  if (!flow || (flow.status !== "running" && flow.status !== "waiting")) return [];
  return Object.values(lanesOf(flow)).filter((l) => l.status === "running").map((l) => l.stepId);
}

/** How one step of a request shows in the run strip. */
export type ChipState = "done" | "now" | "needs" | "failed" | "skipped" | "todo";
export function chipState(flow: Pick<TeamFlow, "status">, lane: Pick<FlowLane, "status" | "waitingFor"> | undefined): ChipState {
  if (lane?.status === "skipped") return "skipped";
  if (lane?.status === "waiting") return lane.waitingFor?.failed ? "failed" : "needs";
  if (lane?.status === "running") return "now";
  if (lane?.status === "done" || flow.status === "done") return "done";
  return "todo";
}

/** What a chip's menu offers for its step: nothing unless the step waits on a person (the strip's own Stop ends a request that is running). */
export function chipActions(state: ChipState, waiting?: FlowLane["waitingFor"]): { action: "retry" | "approve" | "stop"; label: string }[] {
  if (state === "failed") return [{ action: "retry", label: "Try again" }, { action: "approve", label: "Skip" }, { action: "stop", label: "Stop" }];
  if (state === "needs") return [...(waiting?.options === "retry" ? [{ action: "retry" as const, label: "Try again" }] : []), { action: "stop", label: "Stop" }];
  return [];
}

// --- words on the canvas ----------------------------------------------------------------------

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** What a step does, as the few words on its card: "Drafts the plan", "Checks the work". */
export function cardSentence(step: Pick<TeamStep, "kind" | "action">): string {
  const title = (step.action || "").trim();
  if (step.kind === "ask") return title || "Asks you";
  if (step.kind === "handoff") return title || "Gets the work";
  const verb = titleAsVerb(title);
  if (verb) return capital(verb.third);
  if (title) return title;
  return step.kind === "review" ? "Checks the work" : step.kind === "hand_out" ? "Splits the work" : step.kind === "branch" ? "Decides where it goes" : "Does one thing";
}

/** The words on an arrow that goes back to an earlier step: who gets it back, not a step number. */
export function backLabel(step: Pick<TeamStep, "kind" | "maxRounds" | "ifTrue">, to: string, who: string): string {
  const times = `up to ${step.maxRounds ?? DEFAULT_ROUNDS} times`;
  if (step.kind === "review") return `Goes back to ${who} until it's good, ${times}`;
  if (step.kind === "ask") return `If you ask for changes, back to ${who}`;
  return `${step.ifTrue === to ? "Yes" : "No"}: back to ${who}, ${times}`;
}

/**
 * What the lead is asked when a person says how the team should work: their words first, then how
 * it works today, so the agent changes those steps instead of starting over. Kept within the
 * length the hub takes.
 */
export function changeRequest(text: string, lines: Pick<FlowLine, "n" | "text">[], max = 2000): string {
  const ask = text.trim();
  if (!lines.length) return ask.slice(0, max);
  const now = lines.map((l) => (l.n ? `${l.n}. ${l.text}` : l.text)).join("\n");
  return `${ask}\n\nThe team works like this today. Change only what I asked for:\n${now}`.slice(0, max);
}

/** Who a new team's "tell the lead" field talks to: the first agent that works on it, else the workspace's lead, else anyone. */
export function leadOf(team: ChannelTeam, agents: Pick<Agent, "id">[], fallback?: string | null): string | null {
  const onTeam = team.nodes.find((n) => n.lead)?.agentId ?? teamAgentIds(team)[0];
  const has = (id: string | null | undefined) => !!id && agents.some((a) => a.id === id);
  return has(onTeam) ? onTeam! : has(fallback) ? fallback! : (agents[0]?.id ?? null);
}

/**
 * The agents a new step goes to first: the picked lead, then the rest picked for the team, then
 * everyone else. So "+" on a new team's empty canvas gives the step to the agent the person picked,
 * not to whoever happens to be first in the workspace.
 */
export function castFor<A extends { id: string }>(agents: A[], leadId: string | null | undefined, pool?: string[]): A[] {
  const order = [...(leadId ? [leadId] : []), ...(pool ?? [])];
  const first = order.map((id) => agents.find((a) => a.id === id)).filter((a): a is A => !!a);
  return [...new Set([...first, ...agents])];
}

/**
 * Who "Tell … how the team should work" asks: the lead marked on the chart, else the agent the
 * person picked to lead (it stays, whatever agent a new step went to), else the first agent on
 * the chart, else the workspace's lead.
 */
export function builderLead(team: ChannelTeam, agents: Pick<Agent, "id">[], leadId: string | null | undefined, workspaceLead: string | null | undefined): string | null {
  const has = (id: string | null | undefined) => !!id && agents.some((a) => a.id === id);
  const marked = team.nodes.find((n) => n.lead)?.agentId;
  if (has(marked)) return marked!;
  if (has(leadId)) return leadId!;
  return leadOf(team, agents, workspaceLead);
}

/** A new team's first chart: one step for each agent picked for it, in the order picked, the first leading. */
export function seedTeam(team: ChannelTeam, picked: string[]): ChannelTeam {
  if (stepsOf(team).length || !picked.length) return team;
  let next = team;
  let prev: string | null = null;
  for (const agentId of picked) {
    const made = addStep(next, "agent", prev ? { after: prev } : {}, [{ id: agentId }]);
    next = { ...made.team, steps: (made.team.steps ?? []).map((s) => (s.id === made.id ? { ...s, agentId } : s)) as typeof made.team.steps };
    prev = made.id;
  }
  return withChart(relayout(next));
}

/** A name no team here has yet: the name itself, else "Name 2", "Name 3"… */
export function freeName(name: string, taken: string[]): string {
  const have = new Set(taken.map((n) => n.toLowerCase()));
  const base = name.trim();
  if (!have.has(base.toLowerCase())) return base;
  for (let n = 2; ; n++) if (!have.has(`${base} ${n}`.toLowerCase())) return `${base} ${n}`;
}
