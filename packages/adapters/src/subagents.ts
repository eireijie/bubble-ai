/**
 * Sub-agents, read from each AI app's own events. Only what an app really sends becomes a report:
 * an app that says nothing about sub-agents shows none. Text a sub-agent writes is never part of
 * the agent's reply; these reports and its tool calls are all that leave the adapter.
 */
import { plainStep, type SubAgentReport, type SubAgentState } from "@bubble-ai/core";

type Json = any;

/** Room to spare: the hub hides secrets first and cuts to what screens show after, so nothing is split. */
const cap = (v: unknown, n: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, n) : undefined);

function report(id: string, more: { name?: unknown; task?: unknown; state?: SubAgentState; step?: unknown; tokens?: unknown }): SubAgentReport {
  const name = cap(more.name, 120);
  const task = cap(more.task, 4000);
  const step = cap(more.step, 200);
  return {
    type: "subagent",
    id: id.slice(0, 200),
    ...(name ? { name } : {}),
    ...(task ? { task } : {}),
    ...(more.state ? { state: more.state } : {}),
    ...(step ? { step } : {}),
    ...(Number.isInteger(more.tokens) && (more.tokens as number) >= 0 ? { tokens: more.tokens as number } : {}),
  };
}

/** The many words apps use for how something went. Undefined while it's still going. */
function endState(status: unknown): SubAgentState | undefined {
  const s = String(status ?? "").toLowerCase();
  if (s === "completed" || s === "success") return "done";
  if (s === "failed" || s === "errored" || s === "error" || s === "not_found" || s === "notfound") return "failed";
  if (s === "stopped" || s === "killed" || s === "cancelled" || s === "canceled" || s === "interrupted" || s === "shutdown") return "stopped";
  return undefined;
}

// --- Claude Code ------------------------------------------------------------

/**
 * Claude Code's stream-json: its Agent tool (Task in older versions), `system` task lines, and
 * nested messages marked with `parent_tool_use_id`. A sub-agent is named by the tool call that
 * started it. Background tasks that aren't agents (a long shell command) aren't sub-agents.
 */
export class ClaudeSubAgents {
  /** agents Claude Code says are still running (task_started without an end), by tool call id */
  readonly running = new Set<string>();
  /** every sub-agent seen, and whether its tool result only says it was launched */
  private known = new Map<string, { background: boolean }>();
  private tasks = new Map<string, string>();

  line(m: Json): SubAgentReport[] {
    if (m?.type === "system") return this.system(m);
    const content = m?.message?.content;
    if (!Array.isArray(content)) return [];
    const parent: string | undefined = m.parent_tool_use_id || undefined;
    const out: SubAgentReport[] = [];
    for (const c of content) {
      if (m.type === "assistant" && c?.type === "tool_use") {
        if (c.name === "Agent" || c.name === "Task") {
          this.known.set(c.id, { background: c.input?.run_in_background === true });
          out.push(report(c.id, { name: c.input?.subagent_type || "Sub-agent", task: c.input?.description || c.input?.prompt, state: "working" }));
        }
        if (parent && this.known.has(parent)) out.push(report(parent, { step: plainStep(c.name, c.input) }));
      }
      if (m.type === "user" && c?.type === "tool_result") {
        const sub = this.known.get(c.tool_use_id);
        // in the background, the tool result only says it was launched; its end comes as a task line
        if (sub && (c.is_error || !sub.background)) out.push(report(c.tool_use_id, { state: c.is_error ? "failed" : "done" }));
        if (sub && c.is_error) this.running.delete(c.tool_use_id);
      }
    }
    return out;
  }

  private system(m: Json): SubAgentReport[] {
    const id: string | undefined = m.tool_use_id || this.tasks.get(m.task_id);
    if (m.subtype === "task_started") {
      if (!String(m.task_type ?? "").includes("agent") || !id) return [];
      this.tasks.set(m.task_id, id);
      this.known.set(id, { background: m.is_backgrounded === true || !!this.known.get(id)?.background });
      this.running.add(id);
      return [report(id, { name: m.subagent_type || "Sub-agent", task: m.description || m.prompt, state: "working" })];
    }
    if (!id || !this.known.has(id)) return [];
    if (m.subtype === "task_progress") return [report(id, { step: m.description, tokens: m.usage?.total_tokens })];
    const state = m.subtype === "task_updated" ? endState(m.patch?.status) : m.subtype === "task_notification" ? endState(m.status) : undefined;
    if (!state) return [];
    this.running.delete(id);
    return [report(id, { state, tokens: m.usage?.total_tokens })];
  }
}

// --- Codex ------------------------------------------------------------------

const lastSegment = (p: unknown) => (typeof p === "string" ? p.split("/").filter(Boolean).pop() : undefined);

/** A Codex item about sub-agents (app server, camelCase; `exec --json`, snake_case). */
export function codexSubAgentItem(it: Json): SubAgentReport[] {
  if (it?.type === "subAgentActivity") {
    const id = it.agentThreadId;
    if (!id) return [];
    const name = lastSegment(it.agentPath) || "Sub-agent";
    if (it.kind === "started") return [report(id, { name, state: "working" })];
    const state = it.kind === "completed" ? "done" : it.kind === "interrupted" ? "stopped" : undefined;
    return [report(id, state ? { name, state } : { name })];
  }
  const collab = it?.type === "collabAgentToolCall" || it?.type === "collab_tool_call";
  if (!collab) return [];
  const spawn = it.tool === "spawnAgent" || it.tool === "spawn_agent";
  const states: Record<string, Json> = it.agentsStates ?? it.agents_states ?? {};
  const out: SubAgentReport[] = [];
  if (spawn) for (const id of it.receiverThreadIds ?? it.receiver_thread_ids ?? []) out.push(report(id, { name: "Sub-agent", task: it.prompt, state: "working" }));
  for (const [id, s] of Object.entries(states)) {
    const state = endState(s?.status);
    if (state) out.push(report(id, { state }));
  }
  return out;
}

/** A notification from a sub-agent's own thread (the app server sends them on the same connection). */
export function codexSubThread(m: Json, threadId: string): SubAgentReport[] {
  const p = m?.params ?? {};
  if (m.method === "turn/completed") return [report(threadId, { state: endState(p.turn?.status) ?? "done" })];
  if (m.method !== "item/started" && m.method !== "item/completed") return [];
  const it = p.item ?? {};
  const step =
    it.type === "commandExecution"
      ? "Running a command"
      : it.type === "mcpToolCall"
        ? plainStep(`${it.server}.${it.tool}`, it.arguments)
        : it.type === "fileChange"
          ? "Editing files"
          : it.type === "webSearch"
            ? "Searching the web"
            : it.type === "agentMessage" && m.method === "item/completed"
              ? "Writing up what it found"
              : undefined;
  return step ? [report(threadId, { step })] : [];
}

// --- Agent Client Protocol --------------------------------------------------

/**
 * ACP has no sub-agent messages, only tool calls, so each app's own delegation tool is recognised:
 * Gemini CLI's `invoke_agent`, Hermes' `delegate_task` (one sub-agent per listed task) and any
 * tool call that names a `subagent_type`. `calls` remembers which sub-agents a call started.
 */
export function acpSubAgents(update: Json, calls: Map<string, string[]>): SubAgentReport[] {
  const callId: string | undefined = update?.toolCallId;
  if (!callId || (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update")) return [];
  const text = (Array.isArray(update.content) ? update.content : []).map((c: Json) => c?.content?.text ?? c?.text ?? "").join("\n");
  const out: SubAgentReport[] = [];
  let ids = calls.get(callId);
  if (!ids) {
    const found = delegation(callId, update, text);
    if (!found.length) return [];
    ids = found.map((f) => f.id);
    calls.set(callId, ids);
    for (const f of found) out.push(report(f.id, { name: f.name, task: f.task, state: "working" }));
  }
  const state = endState(update.status);
  if (!state) return out;
  // Hermes lists how each task of a batch went
  const each = new Map<number, SubAgentState>();
  for (const [, mark, n] of text.matchAll(/([✅✗❌])\s*Task (\d+)/g)) each.set(Number(n), mark === "✅" ? "done" : "failed");
  ids.forEach((id, i) => out.push(report(id, { state: each.get(i + 1) ?? state })));
  return out;
}

function delegation(callId: string, update: Json, text: string): { id: string; name: string; task?: string }[] {
  const title = String(update.title ?? "");
  if (/^delegate batch\b/i.test(title)) {
    return [...text.matchAll(/^(\d+)\.\s+(.+)$/gm)].map(([, n, goal]) => ({ id: `${callId}#${n}`, name: "Sub-agent", task: goal }));
  }
  const hermes = /^delegate(?:: (.*)| task)$/i.exec(title);
  if (hermes) return [{ id: callId, name: "Sub-agent", task: hermes[1] || text.replace(/^Delegating task:\s*/i, "") }];
  if (/^invoke_agent\b/.test(callId)) return [{ id: callId, name: /agent '([^']+)'/.exec(title)?.[1] ?? "Sub-agent", task: update.rawInput?.prompt }];
  const type = update.rawInput?.subagent_type;
  if (typeof type === "string" && type) return [{ id: callId, name: type, task: update.rawInput.description ?? update.rawInput.prompt }];
  return [];
}
