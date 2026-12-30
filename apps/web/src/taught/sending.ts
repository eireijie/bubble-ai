import { cleanStep, holdsSecret, type Recording, type TaughtStep, type TaughtTaskView } from "@bubble-ai/core";
import { create } from "zustand";
import { api, ApiError, uploadFile } from "../api.ts";
import { takeBack } from "../components/composer/pickStore.ts";
import { go, goReplace } from "../router.ts";
import { EditRefused, replaceStep } from "./planEdit.ts";
import { takeAgain, type Again } from "./startTeaching.ts";

/**
 * A finished recording on its way to the hub, wherever it was recorded: the task's page opens at once
 * and shows its steps while the pictures go up, then the task is made (or, for Record again, the one
 * step of its plan is replaced). Nothing is lost when the connection drops: it's kept here until it's
 * sent or thrown away, and pictures that went up lately aren't sent twice.
 */
export interface Sending {
  agentId: string;
  recording: Recording;
  busy: boolean;
  error: string | null;
}
/** null: nothing on its way. */
export const useSending = create<{ now: Sending | null }>(() => ({ now: null }));

interface Job {
  agentId: string;
  /** what was handed over, to tell the same one handed in twice */
  from: Recording;
  /** without anything private */
  recording: Recording;
  pictures: Record<string, Blob>;
  /** pictures that are up, by step id, and when each went */
  files: Map<string, { id: string; at: number }>;
  /** pictures that can never go up: their steps go without one */
  refused: Set<string>;
  again: Again | null;
  error: string | null;
  working: Promise<void> | null;
  /** thrown away while it was being sent */
  dropped: boolean;
  /** the task it became */
  taskId: string | null;
}

/** What `#/taught/new` shows; a newer recording takes its place and the failed one waits behind. */
let current: Job | null = null;
const waiting: Job[] = [];

const AT_ONCE = 3;
/** The hub won't ever take these, so asking again wouldn't help: not a picture, or too big. */
const NEVER = new Set([400, 413, 415, 422]);
/** The hub clears a picture no task has named within a day (dropUnsentPictures): one this old goes up again. */
const STILL_UP = 12 * 60 * 60_000;
const isUp = (job: Job, stepId: string) => Date.now() - (job.files.get(stepId)?.at ?? 0) < STILL_UP;

/** A sentence of ours, said as it is. */
class Stop extends Error {}

/** What went wrong, in words to show: the hub says its own refusals, the rest is the connection. */
export function why(e: unknown): string {
  if (e instanceof Stop || e instanceof EditRefused) return e.message;
  if (!(e instanceof ApiError)) return "Couldn't reach Bubble AI. Check your connection and try again.";
  if (e.status >= 500) return "Bubble AI couldn't take it just now. Try again.";
  if (e.status === 413) return "That's too much to send at once.";
  const said = e.message.trim();
  // a field's name and a rule about it, from a check nobody should ever see
  if (/^[\w.]+: /.test(said)) return "Bubble AI couldn't read that recording.";
  return `${said.charAt(0).toUpperCase()}${said.slice(1)}${/[.!?]$/.test(said) ? "" : "."}`;
}

/** Spoken words and notes that hold a password, a key or a card never leave: only that something was said. */
function withoutPrivateWords(recording: Recording): Recording {
  const steps = recording.steps.map((s): TaughtStep => {
    const secret = s.secret || ((s.kind === "say" || s.kind === "note") && holdsSecret(s.text ?? ""));
    return secret ? cleanStep({ ...s, secret: true }) : s;
  });
  return { ...recording, steps };
}

/** The recording with the pictures that are up named on their steps. */
function withPictures(job: Job): Recording {
  const steps = job.recording.steps.map((s): TaughtStep => {
    const { imageFileId: _old, ...step } = s;
    const file = job.files.get(s.id)?.id;
    return file ? { ...step, imageFileId: file } : step;
  });
  return { ...job.recording, steps };
}

/** Closing the window asks first while something hasn't gone. */
const ask = (e: BeforeUnloadEvent) => {
  e.preventDefault();
  e.returnValue = "";
};
let watching = false;

function publish() {
  useSending.setState({ now: current ? { agentId: current.agentId, recording: withPictures(current), busy: !!current.working, error: current.error } : null });
  const unsent = !!current;
  if (unsent !== watching && typeof window !== "undefined") {
    watching = unsent;
    window[unsent ? "addEventListener" : "removeEventListener"]("beforeunload", ask);
  }
}

/** Every picture that isn't up yet, a few at a time. One failing for good is left out; the connection failing stops it all. */
async function upload(job: Job) {
  const todo = job.recording.steps.map((step, i) => ({ step, n: i + 1 })).filter(({ step }) => job.pictures[step.id] && !step.secret && !isUp(job, step.id) && !job.refused.has(step.id));
  let next = 0;
  let failure: { error: unknown } | null = null;
  const worker = async () => {
    while (!failure && !job.dropped && next < todo.length) {
      const { step, n } = todo[next++];
      const picture = job.pictures[step.id];
      if (!picture.size) {
        job.refused.add(step.id);
        continue;
      }
      // one from too long ago may be gone: nothing names it from here on
      takeBack([job.files.get(step.id)?.id]);
      job.files.delete(step.id);
      try {
        const file = await uploadFile(new File([picture], `step-${n}.jpg`, { type: "image/jpeg" }), undefined, { private: true });
        // thrown away while it went up: it goes again
        if (job.dropped) return takeBack([file.id]);
        job.files.set(step.id, { id: file.id, at: Date.now() });
        publish();
      } catch (e) {
        if (e instanceof ApiError && NEVER.has(e.status)) job.refused.add(step.id);
        else failure = { error: e };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, todo.length) }, worker));
  if (failure) throw (failure as { error: unknown }).error;
}

/** Record again: the one step of a plan gets what was shown in its place. A plan holds no pictures, so none go up. */
async function sendStep(job: Job, again: Again) {
  const task = await api<TaughtTaskView>("GET", `/api/taught/${again.taskId}`);
  if (!task.plan) throw new Stop("That task isn't written up yet. Try again in a moment.");
  if (!task.plan.steps.some((s) => s.id === again.stepId)) throw new Stop("That step isn't in the task anymore.");
  if (job.dropped) return;
  const mac = typeof navigator === "undefined" || /Mac|iPhone|iPad/.test(navigator.platform);
  await api("PUT", `/api/taught/${again.taskId}/plan`, { plan: replaceStep(task.plan, again.stepId, job.recording.steps, mac) });
  job.taskId = again.taskId;
}

async function send(job: Job) {
  if (job.again) return sendStep(job, job.again);
  await upload(job);
  if (job.dropped) return;
  const made = await api<{ task: TaughtTaskView }>("POST", "/api/taught", { agentId: job.agentId, recording: withPictures(job) });
  job.taskId = made.task.id;
}

/** It went (or was thrown away while it went): off the list, and on to the task if its page is still the one open. */
function finished(job: Job) {
  job.working = null;
  const shown = current === job;
  if (shown) current = waiting.pop() ?? null;
  else if (waiting.includes(job)) waiting.splice(waiting.indexOf(job), 1);
  if (job.dropped) {
    // made anyway, after they said no: take it back
    if (job.taskId && !job.again) void api("DELETE", `/api/taught/${job.taskId}`).catch(() => {});
  } else if (shown && job.taskId && location.hash.startsWith("#/taught/new")) goReplace({ view: "taught", taskId: job.taskId });
  publish();
}

function run(job: Job): Promise<void> {
  if (job.working) return job.working;
  job.error = null;
  job.working = send(job).then(
    () => finished(job),
    (e: unknown) => {
      job.working = null;
      if (job.dropped) return;
      job.error = why(e);
      publish();
    },
  );
  publish();
  return job.working;
}

/**
 * Send a recording: opens the task's page at once, which shows it from `useSending`. Handing in the
 * same one twice sends it once.
 */
export function sendTaught(t: { agentId: string; recording: Recording; pictures: Record<string, Blob> }): Promise<void> {
  const same = [current, ...waiting].find((j) => j?.from === t.recording);
  if (same) return same.working ?? Promise.resolve();
  const job: Job = { agentId: t.agentId, from: t.recording, recording: withoutPrivateWords(t.recording), pictures: t.pictures, files: new Map(), refused: new Set(), again: takeAgain(), error: null, working: null, dropped: false, taskId: null };
  if (current) waiting.push(current);
  current = job;
  publish();
  go({ view: "taught", taskId: "new" });
  return run(job);
}

/** After an error. */
export function sendAgain(): Promise<void> {
  return current ? run(current) : Promise.resolve();
}

/** Forget it, here and on the server: the pictures that are up go too (with the task, if it was made meanwhile). */
export function throwAway(): void {
  if (!current) return;
  current.dropped = true;
  takeBack([...current.files.values()].map((f) => f.id));
  current = waiting.pop() ?? null;
  publish();
}
