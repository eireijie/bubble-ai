/**
 * Sharing an agent and adding a shared one: the link, the file, and what a shared agent's words
 * are allowed to be on screen (plain text, nothing else).
 */
import { AGENT_PACKAGE_MAX_BYTES, AGENT_SHARE_ALWAYS_LEFT_OUT, type AgentImportPlan, type AgentPackage, type AgentShareReport } from "@bubble-ai/core";
import { api } from "./api.ts";
import { linkReach, originReach, type AccessInfo } from "./access.ts";

/** How long a copied link works. */
export const LINK_DAYS = 7;

/** Whether this person may share this agent: the hub's own answer (the same people who can change it). */
export const mayShare = (agentId: string) =>
  api("GET", `/api/agents/${agentId}/share/codes`).then(
    () => true,
    () => false,
  );

export const shareLink = (origin: string, code: string) => `${origin.replace(/\/+$/, "")}/#/shared/${encodeURIComponent(code)}`;

/** The one line under the buttons when a link from here wouldn't open everywhere; null when it would. */
export function reachLine(origin: string, info: AccessInfo | null): string | null {
  if (originReach(origin) === "this-computer") return "The link only works on this computer.";
  const reach = linkReach(origin, info);
  if (reach === "wifi") return "The link only works on your home network.";
  return reach === "tailscale" ? "The link only works on your Tailscale devices." : null;
}

/** What was pasted: a share link or the code alone. `origin` is the link's, when it was a link. */
export function readShareLink(text: string): { code: string; origin: string | null } | null {
  const s = text.trim();
  const inLink = /#\/shared\/([^/?#\s]+)/.exec(s);
  let code: string;
  try {
    code = inLink ? decodeURIComponent(inLink[1]) : s;
  } catch {
    return null;
  }
  // 20 letters and digits, however they're grouped
  if (!/^[0-9a-z]{20}$/i.test(code.replace(/[\s-]/g, ""))) return null;
  let origin: string | null = null;
  if (inLink) {
    try {
      origin = new URL(s).origin;
    } catch {}
  }
  return { code: code.replace(/\s+/g, "-"), origin };
}

export const TOO_BIG = "That file is too big to be an agent (over 1 MB).";
export const NOT_AN_AGENT = "That file isn't an agent Bubble AI can read.";

/** A chosen file as a package to check. The hub does the checking; this only keeps the obvious ones back. */
export async function readAgentFile(file: Pick<File, "size" | "text">): Promise<unknown> {
  // room for a file written with spaces and new lines; the limit itself is on what's in it
  if (file.size > AGENT_PACKAGE_MAX_BYTES * 3) throw new Error(TOO_BIG);
  let parsed: unknown;
  try {
    parsed = JSON.parse(await file.text());
  } catch {
    throw new Error(NOT_AN_AGENT);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(NOT_AN_AGENT);
  if (new TextEncoder().encode(JSON.stringify(parsed)).length > AGENT_PACKAGE_MAX_BYTES) throw new Error(TOO_BIG);
  return parsed;
}

export type ShareSource = { code: string } | { package: unknown };

export interface SharedFound {
  package: AgentPackage;
  plan: AgentImportPlan;
  /** who made the share code; a file says nothing */
  from?: string;
}

export interface Imported {
  agent: { id: string; handle: string; name: string };
  problems: string[];
  appsToConnect: string[];
}

export const inspectShared = (source: ShareSource) => api<SharedFound>("POST", "/api/agents/share/inspect", source);

/** Adds exactly what was looked at: its skills (they're listed on the page), and only the mods picked. */
export const importShared = (source: ShareSource, found: SharedFound, mods: string[]) =>
  api<Imported>("POST", "/api/agents/share/import", { ...source, hash: found.plan.hash, skills: found.package.skills.map((s) => s.name), mods });

/** What a person should know went missing from this agent, beyond what never goes with any. */
export const extrasLeftOut = (report: AgentShareReport) => report.leftOut.filter((l) => !AGENT_SHARE_ALWAYS_LEFT_OUT.includes(l));

const upper = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
/** "An email address, taken out of its instructions" */
export const hiddenLine = (h: AgentShareReport["hidden"][number]) => `${upper(h.what)}${h.count > 1 ? ` (${h.count})` : ""}, taken out of ${h.where}`;
export const warningLine = (w: AgentShareReport["warnings"][number]) => `${upper(w.where)} ${w.why}`;

/**
 * Someone else's words, ready to show: still only ever as text, and without the invisible marks
 * that make text read in a different order than it is.
 */
export const plainText = (s: string) => s.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "");
