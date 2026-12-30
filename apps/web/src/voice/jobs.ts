import type { SubAgentReport } from "@bubble-ai/core/src/sessions.ts";
import { kindWords, workKind, type WorkKind } from "../components/agentActivity.ts";

/**
 * What an agent gets done while you're on a call with it: one row per piece of work, from the
 * tools it uses and the helpers it starts. Repeats in a row fold into one ("Read 6 pages").
 */
export interface CallJob {
  id: number;
  kind: WorkKind | "helper";
  /** which helper, or which app, so its next step lands on the same row */
  key: string;
  /** what about, in a few words: the search, the file, what the command is for */
  detail: string;
  count: number;
  state: "now" | "done" | "failed";
}

/** Rows kept; the call shows the last few. */
const KEPT = 20;
/** Thinking to itself, looking things up in memory and looking at your screen aren't something it got done. */
const QUIET = new Set<WorkKind>(["plan", "memory-read", "screen"]);
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const short = (s: string, n = 44) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** "mcp__google_drive__search" → "Google drive": the connected app a tool belongs to, null for Bubble AI's own tools. */
function appOf(name: string): string | null {
  const server = /^mcp__(.+?)__/.exec(name)?.[1] ?? /^([a-z0-9-]+)\./i.exec(name)?.[1];
  if (!server || /^(wisp|warren|bubble)/i.test(server) || /browser|playwright|fetch|search/i.test(server)) return null;
  return cap(server.replace(/[_-]+/g, " ").trim());
}

function detailOf(kind: WorkKind, input: unknown): string {
  const i = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const str = (...keys: string[]) => {
    for (const k of keys) if (typeof i[k] === "string" && (i[k] as string).trim()) return (i[k] as string).trim();
    return "";
  };
  if (kind === "web-search") return short(str("query", "q"));
  if (kind === "edit" || kind === "read") return short(str("file_path", "path", "notebook_path").split(/[\\/]/).filter(Boolean).at(-1) ?? "");
  if (kind === "command") return short(str("description"));
  if (kind === "browse") {
    try { return short(new URL(str("url")).hostname.replace(/^www\./, "")); } catch { return ""; }
  }
  if (kind === "delegate" || kind === "routine") return short(str("title", "name"));
  return "";
}

const settle = (jobs: CallJob[], state: "done" | "failed") => jobs.map((j) => (j.state === "now" && j.kind !== "helper" ? { ...j, state } : j));

/** It started using a tool: whatever it was on before is done. */
export function startJob(jobs: CallJob[], name: string, input?: unknown): CallJob[] {
  const app = appOf(name);
  // a connected app is said by its name, whatever its tool is called
  const kind = app ? "other" : workKind(name);
  const before = settle(jobs, "done");
  if (QUIET.has(kind) || (kind === "other" && !app)) return before;
  const key = app ?? kind;
  const last = before.at(-1);
  const detail = detailOf(kind, input);
  if (last && last.kind === kind && last.key === key) return [...before.slice(0, -1), { ...last, detail, count: last.count + 1, state: "now" }];
  return [...before, { id: (last?.id ?? 0) + 1, kind, key, detail, count: 1, state: "now" as const }].slice(-KEPT);
}

/** News of a helper it started. */
export function helperJob(jobs: CallJob[], r: SubAgentReport): CallJob[] {
  const at = jobs.findIndex((j) => j.kind === "helper" && j.key === r.id);
  const state = !r.state || r.state === "working" ? "now" : r.state === "done" ? "done" : "failed";
  if (at >= 0) return jobs.map((j, i) => (i === at ? { ...j, state: r.state ? state : j.state, ...(r.name || r.task ? { detail: short(r.name || r.task || "") } : {}) } : j));
  return [...jobs, { id: (jobs.at(-1)?.id ?? 0) + 1, kind: "helper" as const, key: r.id, detail: short(r.name || r.task || ""), count: 1, state: state as CallJob["state"] }].slice(-KEPT);
}

/** It answered (or failed): nothing is under way any more. */
export function endJobs(jobs: CallJob[], failed = false): CallJob[] {
  return jobs.some((j) => j.state === "now") ? jobs.map((j) => (j.state === "now" ? { ...j, state: failed ? "failed" : "done" } : j)) : jobs;
}

/** You stopped it: what was under way isn't done, so it leaves the list. */
export const dropJobs = (jobs: CallJob[]): CallJob[] => (jobs.some((j) => j.state === "now") ? jobs.filter((j) => j.state !== "now") : jobs);

/** "Searching the web", "Read 6 pages", "Using Gmail". */
export function jobText(j: CallJob): string {
  if (j.kind === "helper") return j.detail || "A helper";
  if (j.kind === "other") return `${j.state === "now" ? "Using" : "Used"} ${j.key}`;
  return cap(kindWords(j.kind, j.state === "now", j.count));
}

/** The small text at the end of a row. */
export const jobNote = (j: CallJob): string => (j.state === "now" ? "Now" : j.state === "failed" ? "Didn't work" : j.kind === "helper" || (j.count > 1 && j.kind !== "edit") ? "" : j.detail);
