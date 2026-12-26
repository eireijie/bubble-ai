import { z } from "zod";

export const ModCapability = z.enum(["memory.search", "memory.read", "memory.write"]);
export type ModCapability = z.infer<typeof ModCapability>;
/** Portable source-only packages. No native binaries, npm dependencies or host entrypoints. */
export const ModPackage = z.object({
  format: z.literal("bubble-mod"), apiVersion: z.literal(1),
  id: z.string().regex(/^[a-z0-9][a-z0-9.-]{2,79}$/),
  name: z.string().trim().min(1).max(80), publisher: z.string().trim().min(1).max(80),
  version: z.string().regex(/^\d{1,5}\.\d{1,5}\.\d{1,5}$/), description: z.string().max(240),
  capabilities: z.array(ModCapability).max(3).default([]),
  /** A function expression: (input) => ({text, state, fields, actions, requests}). */
  code: z.string().min(1).max(64_000),
}).strict();
export type ModPackage = z.infer<typeof ModPackage>;
export const ModOutput = z.object({
  title: z.string().max(120).optional(), text: z.string().max(16_000).default(""),
  state: z.unknown().optional(),
  fields: z.array(z.object({ id: z.string().regex(/^[\w-]{1,40}$/), label: z.string().max(80), value: z.string().max(4000).default("") }).strict()).max(8).default([]),
  actions: z.array(z.object({ id: z.string().regex(/^[\w-]{1,40}$/), label: z.string().max(80) }).strict()).max(8).default([]),
  requests: z.array(z.object({ id: z.string().max(40), method: ModCapability, query: z.string().max(500).optional(), path: z.string().max(500).optional(), content: z.string().max(16_000).optional() }).strict()).max(4).default([]),
}).strict();
export type ModOutput = z.infer<typeof ModOutput>;
/** A mod an agent asks the owner to add: the card shows its code, and a yes installs exactly that (`hash`). */
export interface ModProposal {
  id: string;
  name: string;
  version: string;
  hash: string;
  agentIds: string[];
  grants: ModCapability[];
  /** the installed code it was asked against; null for a new mod */
  previousHash: string | null;
  requestedBy: string | null;
}
export interface InstalledMod { package: ModPackage; hash: string; grants: ModCapability[]; agentIds: string[]; published: boolean; installedAt: string }
