import { z } from "zod";
import { TaskPlan, holdsSecret, unknownInputs, type PlanStep, type Recording, type TaughtTarget } from "@bubble-ai/core";
import { PRIVATE_BOX_WORDS, plainWords, privateInput } from "./taught-private.ts";

/** Why something about a taught task can't be done, in words for whoever asked. */
export class TaughtError extends Error {
  constructor(message: string, readonly status = 409) {
    super(message);
  }
}

export const MINE_CANT_SCHEDULE = "This one works on your own computer with you, so it can't run by itself.";
export const TEACH_OFF = "Saving skills is off in Settings → Skills. Turn it on to teach a task.";
export const SECRET_WORDS = "holds something that looks like a password, key or card number. Take it out and try again.";

const bad = (message: string): never => {
  throw new TaughtError(message, 400);
};

/** A password, key or card number, or anything the Vault knows. */
export const secretIn = (text: string | undefined, redact: (s: string) => string): boolean => !!text && (holdsSecret(text) || redact(text) !== text);

const targetWords = (t?: TaughtTarget) => (t ? [t.app, t.window, t.url, t.role, t.name, t.selector, ...(t.path ?? [])] : []);

/** Where a plan holds something private, so the answer can name it; null when it holds nothing. */
function privatePlace(plan: TaskPlan, redact: (s: string) => string): string | null {
  const places: [string, (string | undefined)[]][] = [
    ["The name", [plan.name]],
    ["The description", [plan.description]],
    ["What you'd say", plan.says],
    ...plan.inputs.map((i): [string, (string | undefined)[]] => [`${i.label} under what changes each time`, [i.label, i.example, i.usual, ...(i.choices ?? [])]]),
    ...plan.steps.map((s, n): [string, (string | undefined)[]] => [`Step ${n + 1}`, [s.id, s.say, s.when, s.check, s.instead, ...s.from, ...targetWords(s.on)]]),
    ["What it hands over", [plan.result]],
    ["What it needs", [...plan.needs, ...plan.logins]],
  ];
  return places.find(([, words]) => words.some((w) => secretIn(w, redact)))?.[0] ?? null;
}

const twice = (list: string[]) => list.find((x, i) => list.indexOf(x) !== i);

/** What makes a plan unusable, said so a person (or the agent) can put it right. Throws; returns nothing. */
export function checkPlan(plan: TaskPlan, recording: Recording, redact: (s: string) => string) {
  const step = twice(plan.steps.map((s) => s.id));
  if (step) bad(`Two steps have the id "${step}". Give each its own.`);
  const key = twice(plan.inputs.map((i) => i.key));
  if (key) bad(`{{${key}}} is listed twice under what changes each time.`);
  for (const i of plan.inputs) {
    if (i.kind !== "choice") continue;
    if (!i.choices?.length) bad(`${i.label} is a choice: list what it can be.`);
    if (i.usual && !i.choices!.includes(i.usual)) bad(`${i.label}'s usual value has to be one of ${i.choices!.join(", ")}.`);
  }
  const blanks = unknownInputs(plan).map((k) => `{{${k}}}`);
  if (blanks.length) bad(`Nothing fills in ${blanks.join(" or ")}. Add ${blanks.length > 1 ? "them" : "it"} under what changes each time, or take ${blanks.length > 1 ? "them" : "it"} out.`);
  const recorded = new Set(recording.steps.map((s) => s.id));
  plan.steps.forEach((s, n) => {
    const gone = s.from.find((f) => !recorded.has(f));
    if (gone) bad(`Step ${n + 1} points at a recorded step (${gone}) that isn't there.`);
  });
  const private_ = privatePlace(plan, redact);
  if (private_) bad(`${private_} ${SECRET_WORDS}`);
  const box = privateInput(plan, recording);
  if (box) bad(`${box.step === undefined ? `${box.input.label} under what changes each time is something that went into a private box` : `Step ${box.step + 1} uses {{${box.input.key}}} where something went into a private box`}, and nobody should be asked for that here. ${PRIVATE_BOX_WORDS}`);
}

/** An optional part left empty (a cleared box, or an agent filling in every field) is one that isn't there. */
export function tidyPlan(plan: TaskPlan): TaskPlan {
  const without = <T extends object>(o: T, keys: (keyof T)[]): T => {
    const out = { ...o };
    for (const k of keys) if (out[k] === "" || (Array.isArray(out[k]) && !(out[k] as unknown[]).length)) delete out[k];
    return out;
  };
  const full = (list: string[]) => list.filter((x) => x.trim());
  return {
    ...plan,
    says: full(plan.says),
    needs: full(plan.needs),
    logins: full(plan.logins),
    inputs: plan.inputs.map((i) => without(i, ["example", "usual", "choices"])),
    steps: plan.steps.map((s) => without(s, ["when", "check", "instead"])),
  };
}

/**
 * What a step was done to, from the recorded steps it came from: the thing its own words name, or the
 * only thing there was. One that came from several and names none keeps just the place they were in:
 * pointing at the wrong one (a wrong turn on the way, say) is worse than pointing at none.
 */
function targetOf(say: string, found: TaughtTarget[]): TaughtTarget | undefined {
  if (found.length < 2) return found[0];
  const words = plainWords(say);
  // "To" is a box in Mail and a word in most sentences: too short to go by
  const named = found.filter((t) => t.name && plainWords(t.name).trim().length > 2 && words.includes(plainWords(t.name)));
  if (named.length) return named.reduce((best, t) => (t.name!.length > best.name!.length ? t : best));
  const { app, window, url } = found.at(-1)!;
  return app || window || url ? { ...(app ? { app } : {}), ...(window ? { window } : {}), ...(url ? { url } : {}) } : undefined;
}

/** A step with no `on` gets what was used when it was shown, so it's found again when it moves. */
export function fillTargets(plan: TaskPlan, recording: Recording): TaskPlan {
  const on = new Map(recording.steps.map((s) => [s.id, s.on]));
  return {
    ...plan,
    steps: plan.steps.map((s): PlanStep => {
      const found = s.on ? undefined : targetOf(s.say, s.from.flatMap((f) => on.get(f) ?? []).filter((t) => Object.keys(t).length > 0));
      return found ? { ...s, on: found } : s;
    }),
  };
}

/**
 * What each blank is filled with this time: what's given, else its usual value, and (for a try,
 * where someone is watching) what it was when they showed it. A task that runs on its own needs a
 * usual value or a given one. Returns what was given for a schedule, everything for a try.
 */
export function inputValues(plan: TaskPlan, given: Record<string, string>, why: "try" | "schedule", redact: (s: string) => string): Record<string, string> {
  const known = new Set(plan.inputs.map((i) => i.key));
  const unknown = Object.keys(given).find((k) => !known.has(k));
  if (unknown) bad(`Nothing called {{${unknown}}} changes each time in this one.`);
  const out: Record<string, string> = {};
  const missing: string[] = [];
  for (const i of plan.inputs) {
    const said = given[i.key]?.trim();
    const value = said || i.usual?.trim() || (why === "try" ? i.example?.trim() : undefined);
    if (!value) {
      missing.push(i.label);
      continue;
    }
    if (said && secretIn(said, redact)) bad(`${i.label} ${SECRET_WORDS}`);
    if (i.kind === "choice" && i.choices?.length && !i.choices.includes(value)) bad(`${i.label} has to be one of ${i.choices.join(", ")}.`);
    if (why === "try" || said) out[i.key] = value;
  }
  if (missing.length) bad(`Say what to use for ${missing.join(" and ")}${why === "schedule" ? " each time" : ""}.`);
  return out;
}

/** A plan as an agent sends it: steps may leave out their ids, and what's wrong comes back in plain sentences. */
export function planFromAgent(raw: unknown): TaskPlan {
  const body = (raw && typeof raw === "object" ? raw : {}) as { steps?: unknown };
  const steps = Array.isArray(body.steps) ? body.steps : undefined;
  const taken = new Set(steps?.map((s) => (s as { id?: unknown })?.id).filter(Boolean));
  let n = 0;
  const withIds = steps?.map((s) => {
    if (!s || typeof s !== "object" || (s as { id?: unknown }).id) return s;
    do n++;
    while (taken.has(String(n)));
    return { id: String(n), ...(s as object) };
  });
  const parsed = TaskPlan.safeParse(withIds ? { ...body, steps: withIds } : body);
  if (!parsed.success) bad(planProblems(parsed.error));
  return parsed.data!;
}

const ITEM: Record<string, string> = { steps: "Step", inputs: "Input" };

/** Zod's complaints about a plan, as sentences someone can act on. */
export function planProblems(error: z.ZodError): string {
  return error.issues
    .slice(0, 5)
    .map((issue) => {
      const [top, n, field] = issue.path;
      const item = typeof n === "number" ? ITEM[String(top)] : undefined;
      const where = item ? `${item} ${(n as number) + 1}${field !== undefined ? `, ${String(field)}` : ""}` : issue.path.join(".") || "The plan";
      const what =
        issue.code === "invalid_type" && issue.received === "undefined" ? "is missing"
        : issue.code === "too_small" ? (top === "steps" && n === undefined ? "needs at least one step" : "is empty")
        : issue.code === "too_big" ? "is too long"
        : issue.code === "invalid_enum_value" ? `has to be one of ${issue.options.join(", ")}`
        : issue.code === "invalid_string" && field === "key" ? "has to be lowercase letters, numbers and _ (like month_end)"
        : issue.message;
      return `${where}: ${what}.`;
    })
    .join(" ");
}
