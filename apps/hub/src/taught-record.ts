import { TaughtStep, type RecordedStep, type Recording } from "@bubble-ai/core";
import { cleanRecording, fromRecorded } from "./taught-clean.ts";
import { TaughtError, SECRET_WORDS, secretIn } from "./taught-plan.ts";
import type { Hub } from "./hub.ts";
import { dropFiles } from "./picks.ts";

/** A recording as it arrives, before anything in it is kept. */
export interface Incoming {
  name: string;
  on: Recording["on"];
  steps: TaughtStep[];
  durationMs: number;
  /** every picture it came with, including ones on steps whose pictures are dropped before we look */
  pictures: string[];
  /** words a recorder marked private but sent anyway, to hide wherever else they turned up */
  secrets: string[];
  /** its pictures come with private boxes already blanked (the Mac app's own recorder does that) */
  blanked: boolean;
}

/** What a Bubble AI app records now (core Recording), with the request's raw steps for what parsing drops. */
export function fromNewRecorder(raw: unknown, recording: Recording): Incoming {
  const steps = (Array.isArray((raw as { steps?: unknown })?.steps) ? (raw as { steps: unknown[] }).steps : []) as { imageFileId?: unknown; secret?: unknown; text?: unknown }[];
  return {
    name: recording.name,
    on: recording.on,
    steps: recording.steps,
    durationMs: recording.durationMs,
    pictures: steps.flatMap((s) => (typeof s?.imageFileId === "string" ? [s.imageFileId] : [])),
    secrets: steps.flatMap((s) => (s?.secret && typeof s.text === "string" ? [s.text] : [])),
    blanked: recording.on.kind === "mine",
  };
}

/** What apps from before (and the iPhone) record: every click and word typed, in screen pixels. */
export function fromOldRecorder(o: { name: string; computerId: string | null; steps: RecordedStep[]; durationMs: number; narration?: string; screen?: { width: number; height: number } }): Incoming {
  const steps = fromRecorded(o.steps, o.screen);
  // what they said, as notes at the end: split, since a step holds only so much
  const said = o.narration?.trim().match(/[\s\S]{1,4000}/g) ?? [];
  said.forEach((text, i) => steps.push({ id: `s${o.steps.length + 1 + i}`, at: o.durationMs, kind: "note", text }));
  return {
    name: o.name,
    on: o.computerId ? { kind: "computer", computerId: o.computerId } : { kind: "mine" },
    steps,
    durationMs: o.durationMs,
    pictures: o.steps.flatMap((s) => (s.imageFileId ? [s.imageFileId] : [])),
    secrets: o.steps.flatMap((s) => (s.secret && s.text ? [s.text] : [])),
    blanked: false,
  };
}

/**
 * The recording as it's kept: nothing private in it, whatever the app that sent it did. Also the
 * pictures that cleaning took off it, so they can be deleted. A name that holds something private
 * is refused.
 */
export function cleanIncoming(o: Incoming, redact: (text: string) => string): { recording: Recording; dropped: string[] } {
  // words that went into private boxes, hidden wherever else they turned up (a box named after them, a note, the name)
  let gone = o.secrets.map((s) => s.trim()).filter((s) => s.length >= 4);
  const hide = (text: string) => gone.reduce((t, s) => t.split(s).join("(private)"), redact(text));
  const cleaned = cleanRecording(o.steps, { redact: hide, ownPictures: o.blanked });
  gone = [...gone, ...o.steps.flatMap((s, i) => (cleaned[i]?.secret && s.kind === "fill" && (s.text?.trim().length ?? 0) >= 4 ? [s.text!.trim()] : []))];
  if (secretIn(o.name, redact) || gone.some((s) => o.name.includes(s))) throw new TaughtError(`The name ${SECRET_WORDS}`, 400);
  const steps = cleaned.map((s) => TaughtStep.parse(s));
  const on = o.on.kind === "mine" ? { kind: "mine" as const, ...(o.on.device ? { device: hide(o.on.device) } : {}) } : o.on;
  const kept = new Set(steps.flatMap((s) => s.imageFileId ?? []));
  return { recording: { name: o.name.trim(), on, steps, durationMs: o.durationMs }, dropped: o.pictures.filter((p) => !kept.has(p)) };
}

/** Delete the pictures these people took for good, unless something else still shows them (a message, another task). */
export function deletePictures(hub: Hub, filesDir: string, ids: string[], userIds: string[]) {
  dropFiles(hub.store, filesDir, ids.filter((id) => {
    const f = hub.store.file(id);
    return f?.uploaderKind === "user" && userIds.includes(f.uploaderId);
  }));
}
