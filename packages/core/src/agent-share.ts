import { z } from "zod";
import { BUBBLE_SHAPES, GHOST_EYES, GHOST_MOTIONS, GHOST_SHAPES } from "./appearance.ts";
import { ModPackage, type ModCapability } from "./mods.ts";

/**
 * An agent as something to hand to someone else: one JSON file (`.bubbleagent`) with who it is and
 * what it knows how to do. Never its memory, chats, keys, sign-ins, devices or the people around it.
 */
export const AGENT_PACKAGE_FORMAT = "bubble-agent/1";
export const AGENT_PACKAGE_MAX_BYTES = 1_000_000;

const COLOR = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const oneLine = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\r\n\u2028\u2029]+$/, "must be one line");

export const AgentPackage = z
  .object({
    format: z.literal(AGENT_PACKAGE_FORMAT),
    name: oneLine(80),
    look: z
      .object({
        shape: z.enum(GHOST_SHAPES),
        color: COLOR,
        color2: COLOR.optional(),
        eyes: z.enum(GHOST_EYES),
        cheeks: z.boolean(),
        motion: z.enum(GHOST_MOTIONS),
        bubble: z.enum(BUBBLE_SHAPES).optional(),
        parts: z.boolean().optional(),
      })
      .strict()
      .optional(),
    role: z.string().trim().max(60).default(""),
    roleNotes: z.string().max(2000).default(""),
    instructions: z.string().max(20_000).default(""),
    soul: z.string().max(50_000).default(""),
    /** the AI app and model it was made for; the importer's workspace uses them only when it can */
    app: z
      .object({
        harness: z.string().max(80).regex(/^[\w:.@\[\]-]+$/),
        // never starts with "-": it ends up on a command line
        model: z.string().max(200).regex(/^[A-Za-z0-9][\w.:/@ \[\]-]*$/).nullable().default(null),
        effort: z.string().regex(/^[a-z]{1,16}$/).nullable().default(null),
      })
      .strict(),
    skills: z
      .array(z.object({ name: oneLine(60), description: z.string().max(500).default(""), content: z.string().min(1).max(100_000), tags: z.array(z.string().max(30)).max(10).default([]) }).strict())
      .max(30)
      .default([]),
    /** suggestions: they arrive switched off */
    routines: z.array(z.object({ name: oneLine(80), steps: z.string().min(1).max(50_000), schedule: z.string().max(120).nullable().default(null) }).strict()).max(20).default([]),
    /** names of the connected apps it needs; never their settings or keys */
    apps: z.array(oneLine(80)).max(40).default([]),
    mods: z.array(ModPackage).max(5).default([]),
  })
  .strict();
export type AgentPackage = z.infer<typeof AgentPackage>;

/** What never goes with a shared agent, said in every export report; anything else in `leftOut` is particular to that agent. */
export const AGENT_SHARE_ALWAYS_LEFT_OUT: readonly string[] = [
  "Its memory and notes, and what it knows about you",
  "Chats, tasks and files",
  "Keys, passwords, tokens and sign-ins, and connected apps' settings (only their names go)",
  "Devices, computers and folders",
  "Its permissions: whoever imports it starts from their own workspace's",
];

/** What an export hid or left behind, and what a person should still read before sharing. */
export interface AgentShareReport {
  leftOut: string[];
  hidden: { where: string; what: string; count: number }[];
  /** things that may still be private: a share code needs `acceptWarnings` when there are any */
  warnings: { where: string; why: string }[];
}

export interface AgentShareCode {
  id: string;
  createdAt: string;
  expiresAt: string;
  uses: number;
}

/** What importing a package would add, for the person to say yes to. */
export interface AgentImportPlan {
  /** pass it back to import, so what's made is exactly what was shown */
  hash: string;
  agent: { name: string; handle: string; role: string; instructions: string; soul: string; harness: string | null; model: string | null; access: "read-only" | "edit" };
  summary: string[];
  skills: { name: string; description: string; content: string }[];
  routines: { name: string; steps: string; schedule: string | null }[];
  apps: { name: string; connected: boolean }[];
  mods: { id: string; name: string; version: string; publisher: string; description: string; capabilities: ModCapability[]; code: string; status: "new" | "installed" | "different-code-installed" }[];
  /** only an owner can say yes to mods */
  canAddMods: boolean;
  warnings: string[];
}
