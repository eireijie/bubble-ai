/*
 * Which look a bubble shows for what its agent is doing (2026-12-20). The reference app picks a look from the
 * activity (searching → rings going out, waiting → dots circling, …); this is that table for our own kinds of work
 * (agentActivity.ts). Pure; the iPhone has the same table (BubbleWork.swift).
 */

import { workKind, toolKey, type WorkKind } from "./agentActivity.ts";
import type { Face } from "./bubbleExpr.ts";
import type { ClipName } from "./bubbleClips.ts";
import type { Morph } from "./bubbleLooks.ts";

/** What a bubble is doing, named for how it looks. */
export type BubbleState =
  | "idle"
  | "thinking"
  | "searching"
  | "reading"
  | "working"
  | "streaming"
  | "waiting"
  | "writing"
  | "sending"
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
  /** the clips it plays, in turn (the busy ones in a shuffled order); "B" and "D" are the idle turns */
  clips: readonly (ClipName | IdleClip)[];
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

const BUSY = ["busyA", "busyB", "busyC", "busyD", "busyE", "busyF"] as const;

/** every state and what it plays */
export const STATES: Record<BubbleState, StateLook> = {
  idle: { clips: [] },
  thinking: { clips: ["B"], morph: "thinking" },
  searching: { clips: ["B"], morph: "searching" },
  reading: { clips: BUSY },
  working: { clips: BUSY },
  streaming: { clips: ["writeA", "writeB", "writeC"] },
  waiting: { clips: ["B"], morph: "waiting" },
  writing: { clips: ["B"], morph: "writing" },
  sending: { clips: ["B"], morph: "sending" },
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

/** the look for a kind of work (`command` is a short command unless it is waiting on one that is still going) */
export const KIND_STATE: Record<WorkKind, BubbleState> = {
  plan: "thinking",
  tasks: "working",
  find: "searching",
  "web-search": "searching",
  "memory-read": "searching",
  approval: "waiting",
  help: "waiting",
  command: "working",
  edit: "writing",
  "memory-write": "writing",
  routine: "writing",
  post: "sending",
  delegate: "sending",
  discuss: "sending",
  read: "reading",
  browse: "reading",
  computer: "working",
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

/**
 * While an agent works its bubble never sits still on one look (2026-12-20, owner: "it should cycle through the looks").
 * The reference app cycles where it has several clips: busy work plays its six body moves one after another in a shuffled
 * order (4 to 8 s each), and writing the reply plays its three (2.4 to 2.6 s each). The dot, rings, circling dots, pencil
 * and shot dot it holds for as long as the work lasts; here, none holds longer than CYCLE_HOLD s: after that it morphs into the
 * next look of CYCLE. A busy or writing-the-reply primary stays in its own family and just keeps changing clips (none longer than
 * CLIP_CAP s); the other kinds lead with their look and go round all of CYCLE, never the same look twice in a row, and the
 * busy and writing-the-reply looks in that round play one clip each. Reading and the other busy moves are one look ("working").
 */
export const CYCLE: readonly BubbleState[] = ["thinking", "searching", "working", "waiting", "writing", "sending", "streaming"];
export const CYCLE_HOLD = 5;
/** no clip plays longer than this (the longest busy clip is 8 s) */
export const CLIP_CAP = 5;
/** the looks that are several clips of body moves rather than one morph */
export const FAMILIES: readonly BubbleState[] = ["working", "streaming"];
/** the states that cycle (everything the agent does while it works; done, failed, drowsy and the faces do not) */
export const isWorking = (s: BubbleState): boolean => s === "reading" || CYCLE.includes(s);
/** the look a working state is shown as */
export const lookOf = (s: BubbleState): BubbleState => (s === "reading" ? "working" : s);
export const isFamily = (s: BubbleState): boolean => FAMILIES.includes(lookOf(s));
/** the look after this one */
export const nextLook = (s: BubbleState): BubbleState => CYCLE[(CYCLE.indexOf(lookOf(s)) + 1) % CYCLE.length];
