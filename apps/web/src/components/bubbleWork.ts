/*
 * Which look a bubble shows for what its agent is doing (2026-12-20). The reference app picks a look from the
 * activity; this is that table for our own kinds of work (agentActivity.ts). The eyes always show (2026-12-22): only
 * thinking (the three dots) and editing a file (the pencil) turn the body into something else, and both go back to the face
 * in between. Which moves play when is each agent's own plan (bubbleMoves.ts). Pure.
 */

import { workKind, toolKey, type WorkKind } from "./agentActivity.ts";
import type { Face } from "./bubbleExpr.ts";
import type { ClipName } from "./bubbleClips.ts";
import type { Morph } from "./bubbleLooks.ts";
import type { MoveName } from "./bubbleMoves.ts";

/** What a bubble is doing, named for how it looks. */
export type BubbleState =
  | "idle"
  | "thinking"
  | "searching"
  | "reading"
  | "working"
  | "running"
  | "computing"
  | "chatting"
  | "streaming"
  | "waiting"
  | "writing"
  | "finished"
  | "failed"
  | "drowsy"
  | "listening"
  | "sleeping"
  | "waking"
  | "curious"
  | "confused"
  | "annoyed";

/** a clip of the quiet idle turns the working looks sit on (bubbleFace.ts) */
export type IdleClip = "B" | "D";

export interface StateLook {
  /** the clips and moves it plays (in turn; while it works, in the agent's own order with rests between); "B" and "D" are the idle turns */
  clips: readonly (ClipName | IdleClip | MoveName)[];
  /** the look the body morphs into */
  morph?: Morph;
  /** a face it holds the whole time (without it the clips' own faces play) */
  face?: Face;
  /** the state it goes to when its clips are over, or after `hold` seconds */
  next?: BubbleState;
  hold?: number;
}

/** how long a bubble waits on the same thing before it dozes off (s) */
export const STUCK_AFTER = 120;
/** how long the surprise of waking up lasts (s) */
export const WAKING_FOR = 1.6;

/** the reference's busy clips; busyC (a hard flick from side to side in 0.3 s) is left out: these bubbles are all over the app */
const BUSY = ["busyA", "busyB", "busyD", "busyE", "busyF"] as const;

/** every state and what it plays */
export const STATES: Record<BubbleState, StateLook> = {
  idle: { clips: [] },
  thinking: { clips: ["ponder", "mull", "headTilt"], morph: "thinking" },
  searching: { clips: ["lookAround", "peek", "dart", "busyB"] },
  reading: { clips: ["readLines", "readClose", "readTilt"] },
  working: { clips: [...BUSY, "rock"] },
  running: { clips: ["bounces", "crouch", "watch"] },
  computing: { clips: ["leanIn", "clicks", "dart"] },
  chatting: { clips: ["talkRight", "talkLeft", "chatter"] },
  streaming: { clips: ["writeA", "writeB", "writeC", "rock"] },
  waiting: { clips: ["rock", "shrink", "headTilt"] },
  writing: { clips: ["proof", "pore"], morph: "writing" },
  finished: { clips: ["doneB", "doneA"], face: "happy", next: "idle" },
  failed: { clips: ["stopB"], next: "idle" },
  drowsy: { clips: ["stopC"] },
  listening: { clips: ["D"], face: "calm" },
  sleeping: { clips: ["B"], face: "sleepy" },
  waking: { clips: ["B"], face: "surprised", next: "idle", hold: WAKING_FOR },
  curious: { clips: ["busyB"], face: "inspecting" },
  confused: { clips: ["stopA"] },
  annoyed: { clips: ["stopA"], face: "squinted" },
};

/** a tool that checks on a command it left running: the agent is waiting on it */
const WAITS_ON_COMMAND = /^(bashoutput|killshell|await|wait|wait_for|check_command|command_status)$/;

/** the look for a kind of work (`command` runs, unless it is waiting on one that is still going); the pencil is for files and notes only */
export const KIND_STATE: Record<WorkKind, BubbleState> = {
  plan: "thinking",
  tasks: "working",
  find: "searching",
  "web-search": "searching",
  "memory-read": "searching",
  approval: "waiting",
  help: "waiting",
  command: "running",
  edit: "writing",
  "memory-write": "writing",
  routine: "working",
  post: "chatting",
  delegate: "chatting",
  discuss: "chatting",
  read: "reading",
  browse: "reading",
  computer: "computing",
  mac: "computing",
  screen: "reading",
  other: "working",
};

/** What a bubble shows while its agent uses `tool` (null: nothing yet, so it is thinking), or writes its reply. */
export function workState(tool: string | null | undefined, writing = false): BubbleState {
  if (writing) return "streaming";
  if (!tool) return "thinking";
  if (WAITS_ON_COMMAND.test(toolKey(tool))) return "waiting";
  return KIND_STATE[workKind(tool)];
}

/** the face each state holds or ends on, for what it says about the agent (the table above, as the face triggers) */
export const FACE_FOR: Partial<Record<BubbleState, Face>> = {
  finished: "happy",
  failed: "sad",
  drowsy: "sleepy",
  listening: "calm",
  sleeping: "sleepy",
  waking: "surprised",
  curious: "inspecting",
  confused: "confused",
  annoyed: "squinted",
};

/** the states an agent works in: each goes through its moves in the agent's own order (done, failed, drowsy and the faces do not) */
export const WORKING: readonly BubbleState[] = ["thinking", "searching", "reading", "working", "running", "computing", "chatting", "streaming", "waiting", "writing"];
export const isWorking = (s: BubbleState): boolean => WORKING.includes(s);
