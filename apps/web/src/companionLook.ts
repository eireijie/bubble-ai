/*
 * What the floating bubble shows for what's going on: facts in, one look out (the ten states of the approved boards).
 * Pure, so every row and the order between them can be tested; views/BuddyView.tsx draws it.
 */
import type { Agent, Approval } from "@bubble-ai/core";
import type { CompanionSignal } from "./desktop.ts";
import type { ComputerInfo, LiveRun } from "./store.ts";
import type { Pose } from "./components/bubbleEyes.ts";
import type { Face } from "./components/bubbleExpr.ts";
import type { Dot, Ring } from "./components/BubbleSigns.tsx";
import { REST_POSE } from "./components/bubbleFace.ts";
import { agentMood } from "./ghostMood.ts";

export type CompanionState = "needs" | "recording" | "working" | "watching" | "speaking" | "listening" | "thinking" | "paused" | "idle" | "offline";
/** A live run: none, one with no tool yet, or one on a tool. */
export type RunState = "none" | "thinking" | "working";

export interface CompanionFacts {
  /** the agent's name, for the words */
  name: string;
  /** this page hears the server */
  connected: boolean;
  /** the agent can answer: not offline, its computer on, nothing keeping it from running */
  reachable: boolean;
  /** one of its approvals waits for a yes */
  needsYou: boolean;
  run: RunState;
  signal: CompanionSignal | null;
  /** which way the pointer is from the bubble, −1 to 1 each way, right and up (while it watches or records) */
  toward?: [number, number];
}

export interface CompanionLook {
  state: CompanionState;
  face: Face;
  pose: Pose;
  /** the three thinking dots instead of the face */
  dots: boolean;
  ring: Ring | null;
  dot: Dot | null;
  /** the microphone is open, waiting for "Hey Bubble": a sign of its own, beside whatever else is on */
  mic: boolean;
  /** the button's name for a screen reader: "Scout, listening" */
  words: string;
}

/** The boards' poses: which way the eyes look. */
export const LOOK = {
  front: [0, 0, 0],
  up: [6, 18, 0],
  down: [0, -16, 0],
  left: [-24, 6, 0],
  right: [24, 6, 0],
} satisfies Record<string, Pose>;

const within = (v: number) => Math.max(-1, Math.min(1, v));

/** Looking at the pointer: the boards' left, right, up and down at its edges. */
export const towardPose = ([x, y]: [number, number]): Pose => [24 * within(x), 6 + (y > 0 ? 12 : 22) * within(y), 0];

/** What the workspace knows about one agent. */
export function agentFacts(agent: Agent | undefined, approvals: Record<string, Approval>, computers: ComputerInfo[], live: Record<string, LiveRun>): Pick<CompanionFacts, "reachable" | "needsYou" | "run"> {
  const mood = agentMood(agent, approvals, computers);
  const runs = Object.values(live).filter((r) => r.agentId === agent?.id);
  return {
    reachable: mood !== "away" && mood !== "error",
    needsYou: Object.values(approvals).some((a) => a.agentId === agent?.id && a.status === "pending"),
    run: !runs.length ? "none" : runs.some((r) => r.last) ? "working" : "thinking",
  };
}

/**
 * The one look for what's going on. When several things are true the first of these wins: needs you, recording,
 * working, watching, a shared screen on pause, speaking, listening, thinking, paused, idle. Offline, what the page last heard about runs,
 * approvals and calls no longer counts; what this computer itself does (recording, acting, watching, on pause) still shows,
 * so its sign is never missing. The microphone waiting for "Hey Bubble" is shown and said beside all of them.
 */
export function companionLook(facts: CompanionFacts): CompanionLook {
  const offline = !facts.connected || !facts.reachable;
  const signal = facts.signal;
  const run = offline ? "none" : facts.run;
  const call = offline ? undefined : signal?.call?.phase;
  const mic = signal?.listening === true;
  const watched = towardPose(facts.toward ?? [-1, 0]);
  const look = (state: CompanionState, said: string, face: Face, pose: Pose, sign: Partial<Pick<CompanionLook, "dots" | "ring" | "dot">> = {}): CompanionLook => ({
    state, face, pose, dots: false, ring: null, dot: null, mic, ...sign, words: [facts.name, said, mic && "listening for Hey Bubble"].filter(Boolean).join(", "),
  });

  if (!offline && facts.needsYou) return look("needs", "needs you", "surprised", LOOK.front, { dot: "need" });
  if (signal?.recording) return look("recording", "recording", "neutral", watched, { ring: "rec", dot: "rec" });
  // the closed ring is only for this computer; work anywhere else is a plain dot
  if (signal?.acting) return look("working", "working on this computer", "neutral", LOOK.down, { ring: "act" });
  if (run === "working" || call === "working") return look("working", "working", "neutral", LOOK.down, { dot: "else" });
  if (signal?.watching) return look("watching", "watching", "inspecting", watched, { ring: "see" });
  // what they paused themselves shows, on a call too: listening would say it goes on
  if (signal?.sessionPaused) return look("paused", "paused", "sleepy", LOOK.front, { dot: "pause" });
  if (call === "speaking") return look("speaking", "speaking", "neutral", LOOK.front, { ring: "speak" });
  if (call === "listening" || call === "hearing") return look("listening", "listening", "calm", LOOK.up, { ring: "hear" });
  if (run === "thinking" || call === "connecting" || call === "thinking") return look("thinking", "thinking", "neutral", REST_POSE, { dots: true });
  if (offline) return look("offline", "offline", "sad", LOOK.front);
  if (signal?.paused) return look("paused", "paused", "sleepy", LOOK.front, { dot: "pause" });
  return look("idle", "", "neutral", REST_POSE);
}
