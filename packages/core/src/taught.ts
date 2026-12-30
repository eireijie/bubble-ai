/**
 * Teach a task: what a person did once, step by step (a recording), and the plan made from it, which
 * they read, change, try and save as a skill. The recording keeps what each step was on ("Export CSV
 * in Monthly sales"), never only where; what goes in a password, code or card box is never recorded, by
 * anyone: a recorder leaves it out, blanks that box in every picture it takes, and the shape below drops
 * it again whoever sends it.
 */
import { z } from "zod";
import { MeasuredPart, cutTo, oneLine, quoted } from "./plain.ts";
import { screenUrl } from "./screen.ts";

const words = (max: number) => z.string().trim().max(max);
const id = z.string().min(1).max(60);
/** What a computer read while it recorded: cut when it's long, never a reason to refuse the recording. */
const seen = (max: number) => z.string().transform((s) => cutTo(s.trim(), max));

/** What a step was done to: the thing itself, so it's found again when it moves. */
export const TaughtTarget = z.object({
  app: seen(120).optional(),
  window: seen(300).optional(),
  /** without its query or fragment, where keys travel */
  url: z.string().transform(screenUrl).optional(),
  role: seen(60).optional(),
  name: seen(300).optional(),
  path: z.array(seen(120)).transform((l) => l.slice(0, 12)).optional(),
  selector: seen(300).optional(),
  /** where it was, as fractions of what was recorded: for the step's small picture, and for the agent only when nothing else could be read */
  part: MeasuredPart.optional(),
});
export type TaughtTarget = z.infer<typeof TaughtTarget>;

/** One step as it's sent. Build on this one (its own fields, no id yet); keep and show only TaughtStep. */
export const TaughtStepShape = z.object({
  id,
  /** ms since it began, pauses left out */
  at: z.number().min(0),
  kind: z.enum(["click", "double_click", "right_click", "drag", "scroll", "fill", "key", "open", "switch", "file", "say", "note"]),
  on: TaughtTarget.optional(),
  /** fill: what the box said at the end; say and note: their words; file: its name; open: the address or app */
  text: seen(4000).optional(),
  /** a password, a code, a card: that it was filled in is kept, what it was never is */
  secret: z.boolean().optional(),
  keys: words(60).optional(),
  direction: z.enum(["up", "down", "left", "right"]).optional(),
  to: TaughtTarget.optional(),
  /** they marked it as the part that matters */
  important: z.boolean().optional(),
  /** they left it out: kept so it can be put back, never used */
  left: z.boolean().optional(),
  /** what the screen showed just before, and what changed after */
  before: seen(300).optional(),
  after: seen(300).optional(),
  imageFileId: z.string().max(100).optional(),
});
/** What a private step may say: that something was filled in, where, and when. */
export function cleanStep(s: z.infer<typeof TaughtStepShape>): z.infer<typeof TaughtStepShape> {
  if (s.secret) {
    const { text: _t, keys: _k, before: _b, after: _a, imageFileId: _i, ...rest } = s;
    return rest;
  }
  return s.kind === "open" && s.text && /^https?:/i.test(s.text) ? { ...s, text: screenUrl(s.text) } : s;
}
export const TaughtStep = TaughtStepShape.transform(cleanStep);
export type TaughtStep = z.infer<typeof TaughtStep>;
/** A recorder stops by itself here, and says so: steps are never dropped quietly. */
export const MAX_TAUGHT_STEPS = 500;

export const Recording = z.object({
  name: words(80).default(""),
  /** where it was done: the person's own computer, or an agent's */
  on: z.discriminatedUnion("kind", [z.object({ kind: z.literal("mine"), device: words(120).optional() }), z.object({ kind: z.literal("computer"), computerId: z.string().max(100) })]),
  steps: z.array(TaughtStep).max(MAX_TAUGHT_STEPS),
  durationMs: z.number().min(0).max(24 * 3_600_000),
});
export type Recording = z.infer<typeof Recording>;

/** Something that changes from one time to the next: {{date}} in a step's words. */
export const PlanInput = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
  label: words(60).min(1),
  kind: z.enum(["text", "date", "number", "choice", "file"]).default("text"),
  /** what it was when they showed it */
  example: words(300).optional(),
  /** used when nobody says otherwise; dates may be words: "yesterday" */
  usual: words(300).optional(),
  choices: z.array(words(120)).max(50).optional(),
});
export type PlanInput = z.infer<typeof PlanInput>;

export const PlanStep = z.object({
  id,
  /** one plain sentence, with {{inputs}} in it: "Pick {{date}} in the date box" */
  say: words(1000).min(1),
  on: TaughtTarget.optional(),
  /** done only when this is so: "there are more pages" */
  when: words(300).optional(),
  /** how it knows the step worked: "the file sales.csv is in Downloads" */
  check: words(300).optional(),
  /** what to do when it doesn't work */
  otherwise: z.enum(["ask", "again", "skip", "stop"]).default("ask"),
  /** sends, buys, deletes or changes something for good: always asked about first */
  final: z.boolean().optional(),
  /** a faster way than the screen, when the agent knows one: "Use the Square app's report instead" */
  instead: words(300).optional(),
  /** the recorded steps it came from */
  from: z.array(id).max(100).default([]),
});
export type PlanStep = z.infer<typeof PlanStep>;

export const TaskPlan = z.object({
  name: words(80).min(1),
  description: words(500).default(""),
  /** what a person may say to have it done */
  says: z.array(words(120)).max(12).default([]),
  inputs: z.array(PlanInput).max(20).default([]),
  steps: z.array(PlanStep).min(1).max(100),
  /** what it hands over at the end: "a short summary in this chat" */
  result: words(500).default(""),
  /** apps and connected services it needs, by name */
  needs: z.array(words(120)).max(20).default([]),
  /** sign-ins it uses, by the name they have in the Vault: never what's in them */
  logins: z.array(words(120)).max(20).default([]),
  /**
   * where it runs: the agent's own computer, or together on this person's. "mine" needs them there with a
   * live session on, so it can't be scheduled; trying or running it starts that session with their own
   * click, then asks in that same chat.
   */
  runs: z.enum(["own", "mine"]).default("own"),
});
export type TaskPlan = z.infer<typeof TaskPlan>;

/** A taught task as the app shows it. draft: the agent is still writing the plan. review: theirs to read and save. saved: a skill. */
export interface TaughtTask {
  id: string;
  agentId: string;
  createdBy: string;
  status: "draft" | "review" | "saved";
  plan: TaskPlan | null;
  recording: Recording;
  skillId: string | null;
  /** the last time all of it, or one step, was tried. It counts only for the version it was tried on */
  tried?: { version: number; at: string; ok: boolean; /** ids of the plan's steps; `why` in one line when it didn't work */ steps: { id: string; ok: boolean; why?: string }[] };
  /** the version its person looked over before letting it run on its own */
  reviewed?: { version: number; at: string };
  /** counts up with every save; older ones can be brought back */
  version: number;
  createdAt: string;
  updatedAt: string;
}

const USED = /\{\{\s*([^{}]*?)\s*\}\}/g;
/** The names of the blanks these words use. */
const blanksIn = (texts: (string | undefined)[]) => texts.flatMap((t) => [...(t ?? "").matchAll(USED)].map((m) => m[1]));
/** Blanks a plan uses that nothing would fill ("{{Date}}" when the input is "date" too), so a save can say which. */
export function unknownInputs(plan: Pick<TaskPlan, "inputs" | "steps"> & Partial<Pick<TaskPlan, "result" | "description">>): string[] {
  const known = new Set(plan.inputs.map((i) => i.key));
  const used = blanksIn([plan.description, plan.result, ...plan.steps.flatMap((s) => [s.say, s.when, s.check, s.instead])]);
  return [...new Set(used)].filter((k) => !known.has(k));
}

/** The steps still in it, the way the agent reads them. A secret step says only that something private went in. */
export function taughtLines(steps: TaughtStep[]): string[] {
  const q = quoted;
  const clock = (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.floor((ms % 60_000) / 1000)).padStart(2, "0")}`;
  const target = (t?: TaughtTarget) =>
    !t ? "" : ` ${t.name || t.role ? `the ${oneLine(t.role ?? "thing")}${t.name ? ` ${q(t.name)}` : ""}` : t.part ? `a place ${Math.round(t.part.x * 100)}% across and ${Math.round(t.part.y * 100)}% down` : "something"}${t.path?.length ? ` (in ${t.path.map(oneLine).join(" › ")})` : ""}${t.url || t.window || t.app ? ` in ${[t.app ? oneLine(t.app) : "", t.window ? q(t.window) : "", t.url ? oneLine(t.url) : ""].filter(Boolean).join(", ")}` : ""}${t.selector ? ` [${oneLine(t.selector)}]` : ""}`;
  return steps
    .filter((s) => !s.left)
    .map((s, i) => {
      // whatever kind it was, a private step says only that something private went in
      if (s.secret) return `${i + 1}. [${clock(s.at)}] (${s.id}) filled in${target(s.on)} (private: not recorded; use the Vault or ask)${s.important ? " (they marked this as important)" : ""}`;
      const did = {
        click: `clicked${target(s.on)}`, double_click: `double-clicked${target(s.on)}`, right_click: `right-clicked${target(s.on)}`,
        drag: `dragged${target(s.on)} to${target(s.to)}`, scroll: `scrolled ${s.direction ?? "down"}${s.on ? ` in${target(s.on)}` : ""}`,
        fill: `made${target(s.on)} say ${q(s.text ?? "")}`,
        key: `pressed ${oneLine(s.keys ?? "")}`, open: `opened ${s.text ? oneLine(s.text) : target(s.on).trim()}`, switch: `went to${target(s.on)}`, file: `used the file ${q(s.text ?? "")}${target(s.on)}`,
        say: `said: ${q(s.text ?? "")}`, note: `noted: ${q(s.text ?? "")}`,
      }[s.kind];
      return `${i + 1}. [${clock(s.at)}] (${s.id}) ${did}${s.after ? `; then ${q(s.after)}` : ""}${s.important ? " (they marked this as important)" : ""}${s.imageFileId ? ` (screen before: file ${s.imageFileId})` : ""}`;
    });
}

/** The saved plan as the skill an agent follows (the body of its SKILL.md). Its words are the person's; what came off a screen stays inside quotes. */
export function planBody(plan: TaskPlan): string {
  const fail = { ask: "ask the person", again: "try once more, then ask", skip: "skip it and say so at the end", stop: "stop and say what happened" };
  const one = oneLine;
  // no page shows this line, so it's said as how things were then: the words may have been changed since
  const shown = (s: PlanStep) => {
    const { role, name, window, app, url } = s.on ?? {};
    if (!name) return "";
    const place = window || app || url;
    // one of the things that change each time: by name it would be last time's
    const blanks = blanksIn([s.say, s.when, s.check, s.instead]);
    const same = (v?: string) => !!v && one(v).toLowerCase() === one(name).toLowerCase();
    const changes = plan.inputs.some((i) => blanks.includes(i.key) && (same(i.example) || same(i.usual)));
    if (changes && !place) return "";
    return `   - When it was shown: the ${one(role ?? "thing")}${changes ? "" : ` ${quoted(name)}`}${place ? ` in ${quoted(place)}` : ""}`;
  };
  const step = (s: PlanStep, i: number) =>
    [
      `${i + 1}. ${s.when ? `If ${one(s.when)}: ` : ""}${one(s.say)}`,
      shown(s),
      s.instead ? `   - Faster, when it's there: ${one(s.instead)}` : "",
      s.final ? "   - This can't be undone: say what it will do and get a yes first." : "",
      s.check ? `   - It worked when ${one(s.check)}. If not, ${fail[s.otherwise]}.` : s.otherwise !== "ask" ? `   - If it doesn't work, ${fail[s.otherwise]}.` : "",
    ].filter(Boolean).join("\n");
  const input = (i: PlanInput) =>
    `- **${i.key}** (${one(i.label)}${i.kind !== "text" ? `, a ${i.kind}` : ""})${i.choices?.length ? `: one of ${i.choices.map(one).join(", ")}` : ""}${i.usual ? `. Unless they say otherwise: ${one(i.usual)}` : ". Ask if they didn't say"}${i.example ? `. When it was shown: ${one(i.example)}` : ""}`;
  return [
    one(plan.description),
    plan.says.length ? `\n## When\nThey say something like: ${plan.says.map(quoted).join(", ")}.` : "",
    plan.inputs.length ? `\n## What changes each time\n${plan.inputs.map(input).join("\n")}` : "",
    plan.needs.length || plan.logins.length ? `\n## Needs\n${[...plan.needs.map((n) => `- ${one(n)}`), ...plan.logins.map((l) => `- The sign-in ${quoted(l)} from the Vault`)].join("\n")}` : "",
    `\n## Steps\n${plan.steps.map(step).join("\n")}`,
    plan.result ? `\n## At the end\n${one(plan.result)}` : "",
    plan.runs === "mine" ? "\n## Where\nIn the apps on their own Mac, together with them. If they aren't there with you, ask them to start it." : "",
    "\nFind things by their name, not by where they were on the screen. What was shown is how it was that time: where a step's words or this time's values say otherwise, go by those. If a page or app looks different, look for the same thing under a close name; if it isn't there, ask.",
  ]
    .filter(Boolean)
    .join("\n")
    .trim();
}
