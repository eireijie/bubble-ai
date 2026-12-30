import { unknownInputs, type PlanInput, type PlanStep, type TaskPlan, type TaughtStep } from "@bubble-ai/core";
import { readDateWords } from "./dateWords.ts";
import { stepWords } from "./stepWords.ts";

/**
 * Every change a person makes to a plan, as pure functions: a new plan comes out, the old one is left
 * alone, and the same plan comes back when nothing changed. What would break the plan's limits is
 * refused in words for its person, never cut down quietly.
 */
export class EditRefused extends Error {}

export const LIMITS = { steps: 100, inputs: 20, name: 80, say: 1000, note: 300, label: 60, value: 300 } as const;
export type Otherwise = PlanStep["otherwise"];

const no = (why: string): never => {
  throw new EditRefused(why);
};
const within = (text: string, max: number, what: string): string => (text.length > max ? no(`${what} can be up to ${max.toLocaleString("en-US")} characters.`) : text);
/** One line, as typed: line breaks, tabs and runs of spaces are one space. */
export const tidy = (text: string): string => text.replace(/\s+/g, " ").trim();

/* ---------- sentences and their pills ---------- */

/** A sentence as the page draws it: words, and the things that change each time (pills). `known`: something fills it. */
export type Piece = { words: string } | { key: string; raw: string; known: boolean };
const BLANK = /\{\{\s*([^{}]*?)\s*\}\}/g;

export function pieces(text: string, inputs: readonly Pick<PlanInput, "key">[]): Piece[] {
  const keys = new Set(inputs.map((i) => i.key));
  const out: Piece[] = [];
  let at = 0;
  for (const m of text.matchAll(BLANK)) {
    // "{{}}" names nothing: it's only what they typed
    if (!m[1]) continue;
    if (m.index > at) out.push({ words: text.slice(at, m.index) });
    out.push({ key: m[1], raw: m[0], known: keys.has(m[1]) });
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ words: text.slice(at) });
  return out;
}

/** Back to the words as stored: joining what `pieces` gave is the very same text. */
export const joined = (list: readonly Piece[]): string => list.map((p) => ("words" in p ? p.words : p.raw)).join("");

/** A blank nothing fills, named from what was in it: "month_end" is "Month end". */
export const nameOfKey = (key: string): string => {
  const words = key.replace(/_/g, " ").trim();
  return words ? words[0].toUpperCase() + words.slice(1) : key;
};
/** What a pill says: the usual value, else its name (it's asked each time). */
export const valueWords = (input: PlanInput): string => input.usual?.trim() || input.label;
export const pillWords = (key: string, inputs: readonly PlanInput[]): string => {
  const input = inputs.find((i) => i.key === key);
  return input ? valueWords(input) : `(${nameOfKey(key)})`;
};
/** The sentence as it reads, pills and all: for lists, the clipboard and screen readers. */
export const readable = (text: string, inputs: readonly PlanInput[]): string =>
  pieces(text, inputs)
    .map((p) => ("words" in p ? p.words : pillWords(p.key, inputs)))
    .join("");

/** Names of the blanks nothing fills, for saying which: ["Location"]. */
export const unknownNames = (plan: TaskPlan): string[] => unknownInputs(plan).map((k) => nameOfKey(k) || "something");

/* ---------- steps ---------- */

function withStep(plan: TaskPlan, id: string, change: (step: PlanStep) => PlanStep): TaskPlan {
  let changed = false;
  const steps = plan.steps.map((s) => {
    if (s.id !== id) return s;
    const next = change(s);
    changed ||= next !== s;
    return next;
  });
  return changed ? { ...plan, steps } : plan;
}

export function rename(plan: TaskPlan, name: string): TaskPlan {
  const next = tidy(name);
  // emptied: the old name stays
  return !next || next === plan.name ? plan : { ...plan, name: within(next, LIMITS.name, "A name") };
}

export function setSay(plan: TaskPlan, id: string, text: string): TaskPlan {
  const say = tidy(text);
  if (!say) no("A step needs words. Leave it out instead.");
  within(say, LIMITS.say, "A step");
  return withStep(plan, id, (s) => {
    if (s.say === say) return s;
    // the faster way was written for the old words, and would go on doing what they no longer say
    const { instead: _, on, ...rest } = s;
    return { ...rest, say, ...(on ? { on: stillNamed(on, say) } : {}) };
  });
}

const plain = (s: string) => ` ${s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
/**
 * What the step was done to, as long as its new words still say it. The agent is told it in a line of its own
 * that no page shows, so one the words don't hold would quietly go against them ("Pick Priya", then the option
 * "Sam Lee" as what was there): only the place is kept. Kept rather than dropped, or the server would fill it in again.
 */
function stillNamed(on: NonNullable<PlanStep["on"]>, now: string): NonNullable<PlanStep["on"]> {
  if (on.name && plain(now).includes(plain(on.name))) return on;
  const { app, window, url } = on;
  return { ...(app ? { app } : {}), ...(window ? { window } : {}), ...(url ? { url } : {}) };
}

const CONDITIONS = { when: "Only if", check: "How to tell it worked", instead: "The faster way" } as const;
/** "Only if…" (when), "How to tell it worked" (check) and the faster way (instead): emptied, it's gone. */
export function setCondition(plan: TaskPlan, id: string, field: keyof typeof CONDITIONS, text: string): TaskPlan {
  const value = within(tidy(text), LIMITS.note, CONDITIONS[field]);
  return withStep(plan, id, (s) => {
    if ((s[field] ?? "") === value) return s;
    const { [field]: _, ...rest } = s;
    return (value ? { ...rest, [field]: value } : rest) as PlanStep;
  });
}

export function setFinal(plan: TaskPlan, id: string, final: boolean): TaskPlan {
  return withStep(plan, id, (s) => {
    if (!!s.final === final) return s;
    const { final: _, ...rest } = s;
    return final ? { ...rest, final: true } : (rest as PlanStep);
  });
}

export const setOtherwise = (plan: TaskPlan, id: string, otherwise: Otherwise): TaskPlan => withStep(plan, id, (s) => (s.otherwise === otherwise ? s : { ...s, otherwise }));

/** What most steps do when one doesn't work; "stop" is only ever a step's own. */
export function commonOtherwise(plan: Pick<TaskPlan, "steps">): "ask" | "again" | "skip" {
  const count = { ask: 0, again: 0, skip: 0 };
  for (const s of plan.steps) if (s.otherwise !== "stop") count[s.otherwise]++;
  return count.again > count.ask && count.again >= count.skip ? "again" : count.skip > count.ask && count.skip > count.again ? "skip" : "ask";
}

/** "If something goes wrong": every step, except one that stops the whole task. */
export function setOtherwiseAll(plan: TaskPlan, otherwise: "ask" | "again" | "skip"): TaskPlan {
  if (plan.steps.every((s) => s.otherwise === otherwise || s.otherwise === "stop")) return plan;
  return { ...plan, steps: plan.steps.map((s) => (s.otherwise === "stop" || s.otherwise === otherwise ? s : { ...s, otherwise })) };
}

export function moveStep(plan: TaskPlan, id: string, to: number): TaskPlan {
  const from = plan.steps.findIndex((s) => s.id === id);
  const at = Math.max(0, Math.min(plan.steps.length - 1, to));
  if (from < 0 || from === at) return plan;
  const steps = [...plan.steps];
  steps.splice(at, 0, ...steps.splice(from, 1));
  return { ...plan, steps };
}

/** "Leave out": the plan without it, and what putting it back needs. */
export function leaveOut(plan: TaskPlan, id: string): { plan: TaskPlan; step: PlanStep; index: number } {
  const index = plan.steps.findIndex((s) => s.id === id);
  if (index < 0) no("There's no step like that.");
  if (plan.steps.length === 1) no("A task needs at least one step.");
  return { plan: { ...plan, steps: plan.steps.filter((s) => s.id !== id) }, step: plan.steps[index], index };
}

const freshStepId = (taken: ReadonlySet<string>): string => {
  let n = 1;
  while (taken.has(`p${n}`)) n++;
  return `p${n}`;
};
const ids = (plan: TaskPlan) => new Set(plan.steps.map((s) => s.id));
const roomFor = (count: number) => (count > LIMITS.steps ? no(`A task can have up to ${LIMITS.steps} steps.`) : undefined);

export function putBack(plan: TaskPlan, step: PlanStep, index: number): TaskPlan {
  roomFor(plan.steps.length + 1);
  const taken = ids(plan);
  const steps = [...plan.steps];
  steps.splice(Math.max(0, Math.min(steps.length, index)), 0, taken.has(step.id) ? { ...step, id: freshStepId(taken) } : step);
  return { ...plan, steps };
}

/** "Add a step below" `afterId` (null: at the top). */
export function addStep(plan: TaskPlan, afterId: string | null, text: string): { plan: TaskPlan; id: string } {
  const say = tidy(text);
  if (!say) no("A step needs words.");
  within(say, LIMITS.say, "A step");
  roomFor(plan.steps.length + 1);
  const id = freshStepId(ids(plan));
  const steps = [...plan.steps];
  steps.splice(afterId === null ? 0 : plan.steps.findIndex((s) => s.id === afterId) + 1, 0, { id, say, otherwise: commonOtherwise(plan), from: [] });
  return { plan: { ...plan, steps }, id };
}

/**
 * "Record again": the step is now what was just shown. Each recorded step still in becomes a step of
 * its own; when, check, what to do if it fails and "ask first" stay with the last of them, which also
 * keeps the old id. The new recording isn't kept with the task, so none of them points into it. What
 * they said or noted meanwhile explains what they did: it's only a step when they did nothing else.
 */
export function replaceStep(plan: TaskPlan, stepId: string, recorded: TaughtStep[], mac = true): TaskPlan {
  const at = plan.steps.findIndex((s) => s.id === stepId);
  const all = recorded.filter((r) => !r.left && !(r.secret && (r.kind === "say" || r.kind === "note")));
  const did = all.filter((r) => r.kind !== "say" && r.kind !== "note");
  const shown = did.length ? did : all;
  if (at < 0 || !shown.length) return plan;
  roomFor(plan.steps.length - 1 + shown.length);
  const old = plan.steps[at];
  const taken = ids(plan);
  const made = shown.map((r, i): PlanStep => {
    const id = i === shown.length - 1 ? old.id : freshStepId(taken);
    taken.add(id);
    return { id, say: tidy(stepWords(r, mac)).slice(0, LIMITS.say) || "Do the next thing", ...(r.on ? { on: r.on } : {}), otherwise: "ask", from: [] };
  });
  const last = made[made.length - 1];
  made[made.length - 1] = { ...last, ...(old.when ? { when: old.when } : {}), ...(old.check ? { check: old.check } : {}), otherwise: old.otherwise, ...(old.final ? { final: true } : {}) };
  const steps = [...plan.steps];
  steps.splice(at, 1, ...made);
  return { ...plan, steps };
}

/* ---------- the rest of what the agent follows ---------- */

/** What it's for, and what it hands over at the end. */
export function setText(plan: TaskPlan, field: "description" | "result", text: string): TaskPlan {
  const next = within(tidy(text), 500, field === "result" ? "What it does at the end" : "What it's for");
  return next === plan[field] ? plan : { ...plan, [field]: next };
}

const LISTS = { says: [12, "ways to ask for it"], needs: [20, "apps and services"], logins: [20, "sign-ins"] } as const;
/** What people may say to have it done, the apps it uses and its sign-ins: one to a line. */
export function setList(plan: TaskPlan, field: keyof typeof LISTS, lines: string[]): TaskPlan {
  const next = lines.map((l) => within(tidy(l), 120, "Each line")).filter(Boolean);
  const [most, what] = LISTS[field];
  if (next.length > most) no(`Up to ${most} ${what}.`);
  return next.join("\n") === plan[field].join("\n") ? plan : { ...plan, [field]: next };
}

/* ---------- changes each time ---------- */

/** A key from a name, the way core wants them, and one nothing else has. People never see it. */
export function keyFor(label: string, taken: Iterable<string>): string {
  let base = label.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  if (!/^[a-z]/.test(base)) base = base ? `value_${base}` : "value";
  base = base.slice(0, 36).replace(/_+$/, "");
  const used = new Set(taken);
  let key = base;
  for (let n = 2; used.has(key); n++) key = `${base}_${n}`;
  return key;
}

export interface InputEdit {
  label?: string;
  kind?: PlanInput["kind"];
  usual?: string;
  example?: string;
  choices?: string[];
}

/** An input as it'll be kept: tidied, within its limits, empty things left off, a choice's usual value one of its choices. */
function shaped(from: PlanInput, edit: InputEdit): PlanInput {
  const next: PlanInput = { ...from };
  if (edit.label !== undefined) next.label = within(tidy(edit.label), LIMITS.label, "A name") || from.label;
  if (edit.kind !== undefined) next.kind = edit.kind;
  if (edit.choices !== undefined) next.choices = edit.choices.map((c) => within(tidy(c), 120, "A choice")).filter(Boolean);
  for (const field of ["usual", "example"] as const) {
    if (edit[field] === undefined) continue;
    const value = within(tidy(edit[field]), LIMITS.value, field === "usual" ? "The usual value" : "What it was");
    if (value) next[field] = value;
    else delete next[field];
  }
  if (next.choices && !next.choices.length) delete next.choices;
  if (next.kind === "choice" && next.usual && next.choices && !next.choices.includes(next.usual)) no(`${next.label} has to be one of ${next.choices.join(", ")}.`);
  return next;
}

export function addInput(plan: TaskPlan, edit: InputEdit & { label: string }): { plan: TaskPlan; key: string } {
  if (plan.inputs.length >= LIMITS.inputs) no(`Up to ${LIMITS.inputs} things can change each time.`);
  const label = tidy(edit.label);
  if (!label) no("Give it a name.");
  const key = keyFor(label, plan.inputs.map((i) => i.key));
  const input = shaped({ key, label: within(label, LIMITS.label, "A name"), kind: "text" }, edit);
  return { plan: { ...plan, inputs: [...plan.inputs, input] }, key };
}

export function updateInput(plan: TaskPlan, key: string, edit: InputEdit): TaskPlan {
  const at = plan.inputs.findIndex((i) => i.key === key);
  if (at < 0) return plan;
  const next = shaped(plan.inputs[at], edit);
  if (JSON.stringify(next) === JSON.stringify(plan.inputs[at])) return plan;
  return { ...plan, inputs: plan.inputs.map((i, n) => (n === at ? next : i)) };
}

/** Is it used anywhere in the plan's words? */
export function usesInput(plan: TaskPlan, key: string): boolean {
  return [plan.description, plan.result, ...plan.steps.flatMap((s) => [s.say, s.when, s.check, s.instead])].some((t) => pieces(t ?? "", plan.inputs).some((p) => "key" in p && p.key === key));
}

/** "Remove": where it was used, its usual value (or what it was when shown) is written there as words. */
export function removeInput(plan: TaskPlan, key: string): TaskPlan {
  const input = plan.inputs.find((i) => i.key === key);
  if (!input) return plan;
  // its own braces would be read as another blank
  const words = (input.usual?.trim() || input.example?.trim() || input.label).replace(/\{(?=\{)/g, "{ ").replace(/\}(?=\})/g, "} ");
  const fill = (text: string, max: number, where: string): string => {
    const next = joined(pieces(text, plan.inputs).map((p): Piece => ("key" in p && p.key === key ? { words } : p)));
    return next === text ? text : next.length > max ? no(`${input.label} doesn't fit in ${where}. Make that shorter first.`) : next;
  };
  const steps = plan.steps.map((s, n): PlanStep => {
    const where = `step ${n + 1}`;
    const next = { ...s, say: fill(s.say, LIMITS.say, where) };
    for (const field of ["when", "check", "instead"] as const) if (s[field] !== undefined) next[field] = fill(s[field]!, LIMITS.note, where);
    return next;
  });
  return { ...plan, description: fill(plan.description, 500, "the description"), result: fill(plan.result, 500, "what it hands over"), inputs: plan.inputs.filter((i) => i.key !== key), steps };
}

/** A sentence with one of the things put in at `at` (an offset in the stored text), spaced like a word. */
export function putValue(sentence: string, at: number, key: string): string {
  const before = sentence.slice(0, at);
  const after = sentence.slice(at);
  return `${before}${before && !/\s$/.test(before) ? " " : ""}{{${key}}}${after && !/^[\s.,;:!?)\]}]/.test(after) ? " " : ""}${after}`;
}

/** What kind of thing the words look like, for a new one. */
export function guessKind(value: string): PlanInput["kind"] {
  const t = value.trim();
  if (/^[-+]?[$€£¥]?\d[\d,]*(\.\d+)?%?$/.test(t)) return "number";
  if (readDateWords(t)) return "date";
  return /\.(csv|xlsx?|pdf|docx?|txt|numbers|pages|png|jpe?g|zip|json)$/i.test(t) ? "file" : "text";
}

const FIELDLIKE = /combo|popup|pop up|menu|select|list|text ?(box|field|area)|radio|field/i;
/** A name for a new one: what its words are, else what was recorded there. */
function guessLabel(value: string, kind: PlanInput["kind"], step: PlanStep | undefined): string {
  if (kind === "number") return "Number";
  if (kind === "file") return "File";
  if (kind === "date") return /week/i.test(value) ? "Week" : /year/i.test(value) ? "Year" : /month|january|february|march|april|may|june|july|august|september|october|november|december/i.test(value) ? "Month" : "Date";
  const on = step?.on?.name && FIELDLIKE.test(step.on.role ?? "") ? tidy(step.on.name) : "";
  return on && on.length <= 30 && on.toLowerCase() !== value.toLowerCase() ? on : "Item";
}

/** Words selected in a step (offsets into the stored sentence) become something that changes each time. */
export function makeValue(plan: TaskPlan, stepId: string, sentence: string, start: number, end: number): { plan: TaskPlan; key: string } {
  const [a, b] = [Math.min(start, end), Math.max(start, end)];
  const chosen = sentence.slice(a, b);
  const value = tidy(chosen);
  if (!value || chosen.includes("{{") || chosen.includes("}}")) no("Select some words first.");
  within(value, LIMITS.value, "What changes");
  const from = a + (chosen.length - chosen.trimStart().length);
  const to = b - (chosen.length - chosen.trimEnd().length);
  const step = plan.steps.find((s) => s.id === stepId);
  // words that are already one of the things are that thing, not a second one
  const same = plan.inputs.find((i) => [i.usual, i.example].some((v) => v?.trim().toLowerCase() === value.toLowerCase()));
  let next = plan;
  let key = same?.key;
  if (!key) {
    const kind = guessKind(value);
    const made = addInput(plan, { label: guessLabel(value, kind, step), kind, usual: value, example: value });
    next = made.plan;
    key = made.key;
    // two called "Month" would be told apart by nothing
    const label = next.inputs[next.inputs.length - 1].label;
    const n = next.inputs.filter((i) => i.label === label).length;
    if (n > 1) next = updateInput(next, key, { label: `${label} ${n}` });
  }
  return { plan: setSay(next, stepId, `${sentence.slice(0, from)}{{${key}}}${sentence.slice(to)}`), key };
}
