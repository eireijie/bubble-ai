import type { AgentEvent } from "./protocol.ts";

/**
 * Sessions: one agent working in one chat (or thread), with its current or latest run and the
 * sub-agents its AI app started. The hub builds them from runs (hub sessions.ts); this is the
 * shape clients get and the pure rules both sides use.
 */

export const SESSION_STATES = ["working", "waiting", "paused", "queued", "done", "failed", "stopped"] as const;
export type SessionState = (typeof SESSION_STATES)[number];

export const SUBAGENT_STATES = ["working", "done", "failed", "stopped"] as const;
export type SubAgentState = (typeof SUBAGENT_STATES)[number];

/** Most sub-agents kept for one run, and most recent steps kept. */
export const MAX_SUBAGENTS = 50;
export const MAX_SESSION_STEPS = 50;

export interface SubAgent {
  id: string;
  name: string;
  /** what it was asked, as the app reported it; "" when the app doesn't say */
  task: string;
  state: SubAgentState;
  startedAt: string;
  endedAt: string | null;
  /** what it's doing, in plain words */
  step: string | null;
  tokens?: number;
}

/** What an AI app said about one sub-agent: only what changed (adapters send it as a run event). */
export type SubAgentReport = Extract<AgentEvent, { type: "subagent" }>;

export interface SessionStep {
  at: string;
  text: string;
  /** set when a sub-agent did it */
  subAgentId?: string;
}

export interface Session {
  /** one agent in one chat: stays the same from run to run */
  id: string;
  runId: string;
  agentId: string;
  agentName: string;
  agentHandle: string;
  channelId: string;
  threadId: string | null;
  channelName: string;
  dm: boolean;
  /** what it's called, on one line: the words that opened it, or in an agent's main chat what it's on now */
  title: string;
  /** what it was asked last, short */
  asked: string;
  /** the last thing the agent said there, short; null before it has said anything */
  last: string | null;
  state: SessionState;
  /** why it's waiting, paused, queued or failed, in a sentence; null otherwise */
  note: string | null;
  /** messages sent since, waiting for this work to end or be resumed; left out when there are none */
  messagesWaiting?: number;
  /** the AI app and model */
  app: { harness: string; label: string; model: string | null };
  device: { id: string; name: string; online: boolean } | null;
  startedAt: string;
  finishedAt: string | null;
  lastActivityAt: string;
  step: string | null;
  tokens: { input?: number; output?: number; context?: number } | null;
  subAgents: SubAgent[];
  /** a check it runs on its own, not a reply to anyone */
  background: boolean;
  /** this run can be tried again */
  retryable: boolean;
  /** its AI app takes more words while it works */
  steerable: boolean;
  /** new words from the agent, in a direct chat, that its person hasn't opened yet */
  unread?: true;
}

/** The stable id of an agent's work in a chat or thread. */
export function sessionId(agentId: string, channelId: string, threadId: string | null): string {
  return `${agentId}~${channelId}~${threadId ?? ""}`;
}

export function parseSessionId(id: string): { agentId: string; channelId: string; threadId: string | null } | null {
  const [agentId, channelId, threadId, ...rest] = id.split("~");
  return agentId && channelId && threadId !== undefined && !rest.length ? { agentId, channelId, threadId: threadId || null } : null;
}

/** A run's error that means someone stopped it rather than it going wrong. */
export function wasStopped(status: string, error: string | null | undefined): boolean {
  return status === "cancelled" || (status === "failed" && (error === "cancelled" || !!error?.startsWith("stopped:")));
}

/**
 * The state of a session from its run. `waiting`: the agent put up a card or asked for help here
 * and nobody has answered. `paused`: a person paused it, which says so before anything else. A new
 * request that's queued or a failure says so next.
 */
export function sessionState(run: { status: string; error?: string | null; paused?: boolean }, waiting: boolean): SessionState {
  if (run.paused) return "paused";
  if (run.status === "queued") return "queued";
  if (wasStopped(run.status, run.error)) return waiting ? "waiting" : "stopped";
  if (run.status === "failed") return "failed";
  if (waiting) return "waiting";
  return run.status === "running" ? "working" : "done";
}

const RANK: Record<SessionState, number> = { working: 0, waiting: 1, paused: 2, queued: 3, failed: 4, stopped: 4, done: 4 };

/** Working first, then what waits for you, then paused, then queued, then the rest; newest activity first. */
export function compareSessions(a: Pick<Session, "state" | "lastActivityAt" | "id">, b: Pick<Session, "state" | "lastActivityAt" | "id">): number {
  return RANK[a.state] - RANK[b.state] || b.lastActivityAt.localeCompare(a.lastActivityAt) || a.id.localeCompare(b.id);
}

/**
 * A report added to a run's sub-agents: the new list and the one that changed (null when nothing
 * did). A sub-agent is only made from a report that says who it is or what it does, so a stray
 * progress line never invents one; one that ended stays ended.
 */
export function applySubAgent(list: SubAgent[], report: SubAgentReport, at: string): { list: SubAgent[]; changed: SubAgent | null } {
  const i = list.findIndex((s) => s.id === report.id);
  if (i < 0) {
    if ((!report.name && !report.task) || list.length >= MAX_SUBAGENTS) return { list, changed: null };
    const state = report.state ?? "working";
    const made: SubAgent = { id: report.id, name: report.name || "Sub-agent", task: report.task ?? "", state, startedAt: at, endedAt: state === "working" ? null : at, step: report.step ?? null, ...(report.tokens !== undefined ? { tokens: report.tokens } : {}) };
    return { list: [...list, made], changed: made };
  }
  const cur = list[i];
  const next: SubAgent = { ...cur };
  if (report.name && cur.name === "Sub-agent") next.name = report.name;
  if (report.task && !cur.task) next.task = report.task;
  if (report.tokens !== undefined) next.tokens = report.tokens;
  if (cur.state === "working") {
    if (report.step) next.step = report.step;
    if (report.state && report.state !== "working") {
      next.state = report.state;
      next.endedAt = at;
    }
  }
  if (next.name === cur.name && next.task === cur.task && next.tokens === cur.tokens && next.step === cur.step && next.state === cur.state) return { list, changed: null };
  return { list: list.map((s, n) => (n === i ? next : s)), changed: next };
}

/** When a run ends, sub-agents that never said they finished ended with it. */
export function endSubAgents(list: SubAgent[], at: string): SubAgent[] {
  return list.map((s) => (s.state === "working" ? { ...s, state: "stopped" as const, endedAt: at } : s));
}

const basename = (p: string) => p.replace(/[/\\]+$/, "").split(/[/\\]/).pop() ?? p;
const short = (s: string, n = 80) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** A tool call as a few plain words: "Editing hub.ts", "Running a command". */
export function plainStep(tool: string, input?: unknown): string {
  const inp = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const str = (k: string) => (typeof inp[k] === "string" && (inp[k] as string).trim() ? (inp[k] as string).trim() : null);
  const server = /^mcp__(.+?)__/.exec(tool)?.[1] ?? /^([a-z0-9-]+)\./i.exec(tool)?.[1] ?? null;
  const name = tool.replace(/^mcp__.+?__/, "").replace(/^[a-z0-9-]+\./i, "").toLowerCase();
  const file = str("file_path") ?? str("path") ?? str("notebook_path");
  const on = (verb: string, otherwise: string) => (file ? `${verb} ${short(basename(file), 60)}` : otherwise);
  if (name === "task" || name === "agent" || name === "invoke_agent" || name === "delegate_task") return "Starting a sub-agent";
  if (name === "computer_ask_human") return "Asking for your help on its computer";
  if (name === "computer" || name.startsWith("computer_") || server === "browser") return "Using its computer";
  if (name === "approval_request") return "Asking for your OK";
  if (/^memory_(remember|write|append)$/.test(name)) return "Saving to memory";
  if (/^(memory|vault)_/.test(name)) return "Checking memory";
  if (name === "task_delegate" || name === "team_run") return "Handing off work";
  if (/^(edit|multiedit|write|apply_patch|str_replace|notebookedit|write_file|edit_file|edit_files|create_file|replace)$/.test(name)) return on("Editing", "Editing files");
  if (/^(read|view|cat|read_file|notebookread|file_view)$/.test(name)) return on("Reading", "Reading files");
  if (/^(glob|grep|ls|list_dir|list_directory|search_files|file_search|codebase_search)$/.test(name)) return "Looking through files";
  if (/^(bash|shell|exec|execute|exec_command|run_command|terminal|command|powershell)$/.test(name) || name.startsWith("execute:")) {
    const why = str("description");
    return why ? short(why) : "Running a command";
  }
  if (/(web_?search|search_web|google_web)/.test(name)) return "Searching the web";
  if (/(web_?fetch|fetch|browse|navigate)/.test(name)) return "Reading a web page";
  if (/^(todowrite|todo|update_plan|plan|think)$/.test(name) || name.startsWith("think:")) return "Planning";
  if (server && server !== "wisp") return `Using ${short(server, 40)}`;
  return "Using a tool";
}

/** A change to the session list, as the live event stream sends it. */
export type SessionEvent =
  /** a session appeared, or its run or state changed */
  | { type: "session_changed"; session: Session }
  /** it moved on: only what changed (sub-agents listed are the changed ones) */
  | { type: "session_progress"; id: string; runId: string; step: string | null; lastActivityAt: string; tokens?: Session["tokens"]; subAgents?: SubAgent[] }
  | { type: "session_removed"; id: string };

/**
 * A client's session list kept current from the event stream, in list order. A step for a session
 * it doesn't have (or an earlier run of it) changes nothing; refetch after a reconnect.
 */
export function applySessionEvent(list: Session[], event: SessionEvent): Session[] {
  if (event.type === "session_removed") return list.filter((s) => s.id !== event.id);
  if (event.type === "session_changed") return [...list.filter((s) => s.id !== event.session.id), event.session].sort(compareSessions);
  const cur = list.find((s) => s.id === event.id);
  if (!cur || cur.runId !== event.runId) return list;
  const subs = new Map(cur.subAgents.map((s) => [s.id, s]));
  for (const s of event.subAgents ?? []) subs.set(s.id, s);
  const next: Session = { ...cur, step: event.step, lastActivityAt: event.lastActivityAt, subAgents: [...subs.values()], ...(event.tokens !== undefined ? { tokens: event.tokens } : {}) };
  return list.map((s) => (s === cur ? next : s)).sort(compareSessions);
}
