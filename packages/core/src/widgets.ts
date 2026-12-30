import { z } from "zod";
import type { GhostAppearance } from "./appearance.ts";

/**
 * iPhone Home Screen and Lock Screen widgets: what the hub sends them (the snapshot), the custom
 * widgets agents make for their person, and what a Live Activity shows. The Swift copies are in
 * apps/ios/WidgetShared; apps/hub/test/widgets.test.ts writes the JSON their tests decode.
 */

// --- custom widgets ----------------------------------------------------------

export const CUSTOM_WIDGET_KINDS = ["number", "progress", "list", "note", "countdown"] as const;
export type CustomWidgetKind = (typeof CUSTOM_WIDGET_KINDS)[number];

/** Small on purpose: a widget holds a few words, and the snapshot has to stay small. */
export const WIDGET_LIMITS = { perPerson: 20, perAgent: 5, key: 40, title: 30, value: 12, unit: 10, caption: 40, note: 160, rows: 5, rowLabel: 30, rowValue: 12 } as const;

const line = (max: number) => z.string().trim().min(1).max(max);
const common = { title: line(WIDGET_LIMITS.title) };
const amount = z.number().finite().min(0).max(1e12);

/** What a custom widget shows: values only, never markup or code. */
export const WIDGET_CONTENT = z.discriminatedUnion("kind", [
  /** one big value, with a ring when `progress` (0 to 1) is given */
  z.object({ kind: z.literal("number"), ...common, value: line(WIDGET_LIMITS.value), caption: line(WIDGET_LIMITS.caption).optional(), progress: z.number().min(0).max(1).optional() }).strict(),
  /** how far along something is */
  z.object({ kind: z.literal("progress"), ...common, current: amount, total: amount.refine((n) => n > 0, "must be more than 0"), unit: line(WIDGET_LIMITS.unit).optional(), caption: line(WIDGET_LIMITS.caption).optional() }).strict(),
  z.object({ kind: z.literal("list"), ...common, items: z.array(z.object({ label: line(WIDGET_LIMITS.rowLabel), value: line(WIDGET_LIMITS.rowValue).optional(), done: z.boolean().optional() }).strict()).min(1).max(WIDGET_LIMITS.rows) }).strict(),
  z.object({ kind: z.literal("note"), ...common, text: line(WIDGET_LIMITS.note) }).strict(),
  z.object({ kind: z.literal("countdown"), ...common, until: z.string().datetime({ offset: true }), caption: line(WIDGET_LIMITS.caption).optional() }).strict(),
]);
export type WidgetContent = z.infer<typeof WIDGET_CONTENT>;

export const WIDGET_KEY = z.string().trim().regex(/^[a-z0-9][a-z0-9-]{0,39}$/, "lowercase letters, digits and dashes");

export type CustomWidget = WidgetContent & {
  id: string;
  agentId: string;
  /** the agent's own name for it: setting the same key again replaces it */
  key: string;
  /** the chat it opens */
  channelId?: string;
  updatedAt: string;
  /** after this it should look out of date */
  staleAfter?: string;
};

// --- built-in widgets ----------------------------------------------------------

/** The widgets a phone can have on a screen, as the app reports them (PUT /api/widgets/placed). */
export const PLACED_WIDGETS = ["agent", "custom", "needs_you", "agents", "lock_circle", "lock_rectangle"] as const;
export type PlacedWidget = (typeof PLACED_WIDGETS)[number];

/** The parts of an agent's look a widget draws its bubble from. */
export type WidgetLook = Pick<GhostAppearance, "color" | "color2" | "bubble" | "parts" | "photo"> & Partial<Pick<GhostAppearance, "eyes">>;

export function widgetLook(a: GhostAppearance): WidgetLook {
  return {
    color: a.color,
    ...(a.color2 && a.color2 !== a.color ? { color2: a.color2 } : {}),
    ...(a.bubble ? { bubble: a.bubble } : {}),
    // eyes only count once they were picked for the bubble
    ...(a.parts ? { eyes: a.eyes, parts: true } : {}),
    ...(a.photo ? { photo: a.photo } : {}),
  };
}

export type WidgetAgentState = "working" | "waiting" | "idle";

export interface WidgetAgent {
  id: string;
  name: string;
  look: WidgetLook;
  state: WidgetAgentState;
  /** one short line of what it's doing or waiting for */
  line?: string;
  /** since when it's been doing that */
  since?: string;
  /** the person's DM with it, to open */
  channelId?: string;
}

export interface WidgetChoice {
  /** "approve" / "deny" for an approval; the reply's place for a question */
  id: string;
  label: string;
  /** true: tapping it opens Bubble AI instead of answering */
  openInApp: boolean;
}

/** Something waiting on this person. */
export interface WidgetNeed {
  /** the approval's id, the question's message id, or the computer's id */
  id: string;
  kind: "approval" | "question" | "help";
  agentId: string;
  text: string;
  choices: WidgetChoice[];
  /** true: saying yes (or answering at all) takes the app */
  openInApp: boolean;
  channelId: string;
  threadId?: string;
  createdAt: string;
}

export interface WidgetSnapshot {
  v: 1;
  agents: WidgetAgent[];
  counts: { working: number; waiting: number; idle: number; needsYou: number };
  needsYou: WidgetNeed[];
  widgets: CustomWidget[];
}

/** How many agents and waiting things one snapshot carries; the counts cover all of them. */
export const SNAPSHOT_AGENTS = 40;
export const SNAPSHOT_NEEDS = 5;

// --- Live Activities -----------------------------------------------------------

/** The Swift type's name: APNs' `attributes-type` must match it. */
export const ACTIVITY_ATTRIBUTES_TYPE = "AgentJobAttributes";

/** Fixed for the life of one activity. */
export interface AgentJobAttributes {
  sessionId: string;
  agentId: string;
  agentName: string;
  channelId: string;
  threadId?: string;
  look: WidgetLook;
}

/**
 * What changes. Times are seconds since 1970 as plain numbers: ActivityKit decodes pushes with
 * Swift's default strategies, where a Date counts from 2001.
 */
export interface AgentJobState {
  state: "working" | "waiting" | "done" | "failed" | "stopped";
  line: string;
  startedAt: number;
  endedAt?: number;
  /** sub-agents finished and started, when it has any: the only real measure of progress */
  done?: number;
  total?: number;
}

export type ActivityEvent = "start" | "update" | "end";
