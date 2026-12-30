import { namesSecret, type PlanInput, type PlanStep, type Recording, type TaskPlan, type TaughtTarget } from "@bubble-ai/core";

/**
 * What went into a private box is never something that changes each time. As one, it would be asked for
 * in an ordinary field or in the chat, and kept with the task. The step uses a sign-in from the Vault, or
 * its person types it into the box themselves. taught-plan.ts refuses such a plan; plans from before that
 * are put right once, as the server starts (taught-repair.ts).
 */
export const PRIVATE_BOX_WORDS = "Take it out from under what changes each time. Give that part a step of its own that uses a sign-in from the Vault, or asks the person to type it into the box themselves. Never have it written in the chat.";
/** The same, short, where the blank stood in a plan from before. */
const INSTEAD = "a sign-in from the Vault, or ask them to type it into the box themselves, never in the chat";

/** Words as they're compared: case, punctuation and underscores aside, one space round each. */
export const plainWords = (s: string) => ` ${s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;

type Named = Pick<PlanInput, "key" | "label">;
const nameOf = (t?: TaughtTarget) => (t?.name && plainWords(t.name).trim() ? plainWords(t.name) : null);

/** The very same box: by its name, else by where it is in its page, else by all that's known of it. In another app it's another box. */
function sameBox(a: TaughtTarget, b: TaughtTarget): boolean {
  if (a.app && b.app && a.app !== b.app) return false;
  const [x, y] = [nameOf(a), nameOf(b)];
  if (x && x === y) return true;
  if (a.selector && b.selector) return a.selector === b.selector && (!a.url || !b.url || a.url === b.url);
  return !x && !y && !!a.role && a.role === b.role && a.window === b.window && a.url === b.url;
}

/**
 * Is it called after a box that was private? The longest recorded name in its words is the one meant, as
 * with a step's words (fillTargets), so "Product code" is an ordinary box of that name and not the "Code"
 * box beside it. A shorter way to say it counts when it's a private thing by itself: "PIN" for "Till PIN".
 */
function calledAfterPrivate(input: Named, recording: Pick<Recording, "steps">): boolean {
  const secret = recording.steps.flatMap((s) => (s.secret ? (nameOf(s.on) ?? []) : []));
  if (!secret.length) return false;
  const others = recording.steps.flatMap((s) => nameOf(s.on) ?? []).filter((n) => !secret.includes(n));
  return [input.label, input.key].some((words) => {
    const said = plainWords(words);
    const longest = (names: string[]) => Math.max(0, ...names.filter((n) => said === n || (n.trim().length > 2 && said.includes(n))).map((n) => n.length));
    const named = longest(secret);
    if (named) return named >= longest(others);
    return namesSecret(words) && secret.some((n) => n.includes(said));
  });
}

const uses = (s: PlanStep, key: string) => [s.say, s.when, s.check, s.instead].some((t) => !!t && [...t.matchAll(/\{\{\s*([^{}]*?)\s*\}\}/g)].some((m) => m[1] === key));

/** Something that changes each time and mustn't: which, and the step it's used in when that's what shows it. */
export interface PrivateInput {
  input: PlanInput;
  /** the step's place in the plan; left out when the input's own name says it */
  step?: number;
}

export function privateInput(plan: Pick<TaskPlan, "inputs" | "steps">, recording: Pick<Recording, "steps">): PrivateInput | null {
  const secret = recording.steps.filter((s) => s.secret);
  if (!secret.length || !plan.inputs.length) return null;
  const named = plan.inputs.find((i) => calledAfterPrivate(i, recording));
  if (named) return { input: named };
  const ids = new Set(secret.map((s) => s.id));
  for (const [step, s] of plan.steps.entries()) {
    const input = plan.inputs.find((i) => uses(s, i.key));
    if (input && (s.from.some((f) => ids.has(f)) || secret.some((x) => s.on && x.on && sameBox(s.on, x.on)))) return { input, step };
  }
  return null;
}

/** Text with these blanks gone: the first place says what to do instead, the rest just name it. */
export function withoutBlanks(text: string, gone: Named[], o: { say?: boolean; max?: number } = {}): string {
  return gone.reduce((t, i) => {
    const blank = new RegExp(`\\{\\{\\s*${i.key}\\s*\\}\\}`, "g");
    let first = !!o.say;
    const full = t.replace(blank, () => (first ? ((first = false), `${i.label} (${INSTEAD})`) : i.label));
    return full.length <= (o.max ?? Infinity) ? full : t.replace(blank, () => i.label);
  }, text);
}

/** Did it come from an ordinary box of this step's, or say what was typed or clicked there? */
const isOrdinary = (input: PlanInput, s: PlanStep, recording: Pick<Recording, "steps">) =>
  recording.steps.some((r) => !r.secret && s.from.includes(r.id) && [nameOf(r.on), r.text ? plainWords(r.text) : null].some((w) => !!w?.trim() && [input.label, input.key, input.example ?? ""].some((own) => plainWords(own) === w)));

/** A plan from before the rule, put right: what was private no longer changes each time, and its steps say what to do instead. The same plan when there's nothing to put right. */
export function withoutPrivateInputs(plan: TaskPlan, recording: Pick<Recording, "steps">): { plan: TaskPlan; gone: PlanInput[] } {
  const gone: PlanInput[] = [];
  let now = plan;
  for (let found = privateInput(now, recording); found; found = privateInput(now, recording)) {
    const one = found.input;
    const at = found.step === undefined ? undefined : now.steps[found.step];
    // an email typed beside the password is still theirs to change: only the private box is let go of
    if (at && isOrdinary(one, at, recording)) {
      const secret = recording.steps.filter((r) => r.secret);
      const { on, ...rest } = at;
      const kept = on && !secret.some((r) => r.on && sameBox(on, r.on)) ? { ...rest, on } : rest;
      now = { ...now, steps: now.steps.map((s) => (s === at ? { ...kept, from: at.from.filter((f) => !secret.some((r) => r.id === f)) } : s)) };
      continue;
    }
    gone.push(one);
    const short = (t: string) => withoutBlanks(t, [one]);
    now = {
      ...now,
      description: short(now.description),
      result: short(now.result),
      inputs: now.inputs.filter((i) => i.key !== one.key),
      steps: now.steps.map((s) => ({ ...s, say: withoutBlanks(s.say, [one], { say: true, max: 1000 }), ...(s.when ? { when: short(s.when) } : {}), ...(s.check ? { check: short(s.check) } : {}), ...(s.instead ? { instead: short(s.instead) } : {}) })),
    };
  }
  return { plan: now, gone };
}
