import type { TaskPlan } from "@bubble-ai/core";
import { nameOfKey, pieces } from "./planEdit.ts";

/** A refusal, said about the step or the pill it's about, so the page can show it there. */
export interface Problem {
  text: string;
  stepId?: string;
  inputKey?: string;
}

const BLANK = /\{\{\s*([^{}]*?)\s*\}\}/g;
const and = (list: string[], last = "or") => (list.length < 2 ? (list[0] ?? "") : `${list.slice(0, -1).join(", ")} ${last} ${list.at(-1)}`);

/** "Nothing says what (Location) is": for blanks nothing fills. */
export function unfilled(keys: string[], plan: TaskPlan | null): Problem {
  const names = keys.map((k) => `(${nameOfKey(k) || "something"})`);
  const many = names.length > 1;
  const step = plan?.steps.find((s) => [s.say, s.when, s.check, s.instead].some((t) => pieces(t ?? "", []).some((p) => "key" in p && p.key === keys[0])));
  return { text: `Nothing says what ${and(names)} ${many ? "are" : "is"}. Add ${many ? "them" : "it"} above, or take ${many ? "them" : "it"} out.`, ...(step ? { stepId: step.id } : {}) };
}

const FIELDS: Record<string, string> = { say: "its words", when: "only if", check: "how to tell it worked", instead: "the faster way" };

/**
 * What the hub said, in the page's words: keys and {{ }} never reach a person, and it's pinned to the
 * step or the thing it names when it names one.
 */
export function problemFrom(message: string, plan: TaskPlan | null): Problem {
  if (/^Nothing fills in /.test(message)) return unfilled([...message.matchAll(BLANK)].map((m) => m[1]), plan);
  const label = /^(.*?) under what changes each time /.exec(message)?.[1] ?? /^(.*?) is a choice:/.exec(message)?.[1] ?? /^(.*?)'s usual value has to be /.exec(message)?.[1];
  const input = label ? plan?.inputs.find((i) => i.label === label) : undefined;
  const step = /^Step (\d+)\b/.exec(message);
  const inStep = step ? plan?.steps[Number(step[1]) - 1] : undefined;
  let text = message
    .replace(BLANK, (_, key: string) => `(${plan?.inputs.find((i) => i.key === key)?.label ?? nameOfKey(key)})`)
    .replace(/^Step (\d+), (\w+):/, (all, n: string, field: string) => (FIELDS[field] ? `Step ${n}, ${FIELDS[field]}:` : all))
    .replace(/^name:/, "The name");
  if (input) text = text.replace(" under what changes each time", "");
  return { text, ...(inStep ? { stepId: inStep.id } : {}), ...(input ? { inputKey: input.key } : {}) };
}
