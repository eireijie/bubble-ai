import type { Actor, Message } from "@bubble-ai/core";
import type { Hub } from "./hub.ts";

type Task = NonNullable<ReturnType<Hub["store"]["task"]>>;
const SYSTEM: Actor = { kind: "user", id: "system" };

/** Where a finished task's result goes back to: where its delegator was working, if that's still there. */
function originOf(hub: Hub, task: Task): { channelId: string; threadId: string | null } | null {
  const o = hub.store.taskOrigin(task.id);
  if (!o || !hub.store.channel(o.channelId)) return null;
  if (o.threadId && hub.store.message(o.threadId)?.channelId !== o.channelId) return null;
  return o;
}

/** How far the task this one is a piece of has got, for whoever planned it ("" for a task that's no piece). */
export function subtaskProgress(hub: Hub, task: Task): string {
  const parent = task.parentId ? hub.store.task(task.parentId) : undefined;
  if (!parent) return "";
  const siblings = hub.store.subtasks(parent.id);
  return `Part of **${parent.title}** (\`${parent.id}\`): ${siblings.filter((t) => t.status === "done").length}/${siblings.length} subtasks done.`;
}

/**
 * A task just finished (done or failed): say so once in the task's thread, and hand the result
 * straight to the agent that handed it out, in the chat it was working in when it did (its DM with
 * the person, the team thread it was in), so it finishes the person's request there. Who hears it
 * is the task's `from`, never whoever the result happens to @mention. Call it only when the
 * status actually changed, so a repeated task_update says nothing new and wakes nobody.
 *
 * `posted`: the message that already says it in the thread (the run's own final reply, for an
 * agent that answered without task_update). Returns the thread's message.
 */
export function reportTask(hub: Hub, task: Task, o: { author: Actor; posted?: Message | null; onBehalfOf: string | null }): Message | null {
  const { store } = hub;
  if (!task.channelId || (task.status !== "done" && task.status !== "failed")) return null;
  const done = task.status === "done";
  const from = task.from.kind === "agent" ? store.agent(task.from.id) : undefined;
  let record = o.posted ?? null;
  if (!record) {
    const progress = subtaskProgress(hub, task);
    // a hand-off in a sub-thread reports back in the thread it came from, where the lead and the person are
    const above = task.threadId ? (store.message(task.threadId)?.threadId ?? null) : null;
    record = hub.postMessage({
      channelId: task.channelId,
      threadId: above ?? task.threadId,
      author: o.author,
      body: `${from ? `@${from.handle} ` : ""}Task **${task.title}** ${done ? "is done" : "failed"}.${task.result ? `\n\n${task.result}` : ""}${progress ? `\n\n${progress}` : ""}`,
      ...(above ? { parts: [{ type: "task" as const, taskId: task.id }] } : {}),
      hop: 1,
      // its mentions are talk: the result goes to whoever handed the task out, below
      route: false,
      onBehalfOf: o.onBehalfOf,
    });
  }
  if (!from || !wakeable(from)) return record;
  // the delegator carries on where it handed the work out; a line there says the result came in
  const origin = originOf(hub, task);
  let trigger = record;
  if (origin && (origin.channelId !== record.channelId || origin.threadId !== (record.threadId ?? null))) {
    const who = doerName(hub, task, false);
    trigger = hub.postMessage({
      channelId: origin.channelId,
      threadId: origin.threadId,
      author: SYSTEM,
      body: "",
      parts: [
        { type: "status", text: `${who} ${done ? "finished" : "couldn't finish"} “${task.title}”` },
        { type: "task", taskId: task.id },
      ],
      hop: 1,
      route: false,
      onBehalfOf: o.onBehalfOf,
    });
  }
  hub.wake(from.id, trigger, task.workspaceId, trigger.threadId ?? null, o.onBehalfOf);
  return record;
}

/** Who did a task: its agent, or the team it went to (an agent's team_run). */
function doerName(hub: Hub, task: Task, handle: boolean): string {
  const agent = task.toAgentId ? hub.store.agent(task.toAgentId) : undefined;
  if (agent) return handle ? `@${agent.handle}` : agent.name;
  const team = !task.toAgentId && task.channelId ? hub.store.channel(task.channelId) : undefined;
  return team?.kind === "channel" ? `#${team.name}` : "The agent";
}

/** An agent connected from outside (no device to run on) reads its results with task_list; a run for it would wait for ever. */
function wakeable(agent: { harness: string; nodeId: string | null }): boolean {
  return !(agent.harness === "custom" && !agent.nodeId);
}

/**
 * What the agent that handed out a task reads when its result comes back: the result (when the
 * message that woke it doesn't already say it) and to finish the person's request where it is.
 * Starts with a blank line; empty when the message isn't a finished task of this agent's.
 */
export function taskReportFor(hub: Hub, agentId: string, trigger: { body: string; parts: { type: string; taskId?: string }[] }): string {
  const taskId = trigger.parts.find((p) => p.type === "task")?.taskId;
  const task = taskId ? hub.store.task(taskId) : undefined;
  if (!task || task.from.kind !== "agent" || task.from.id !== agentId || (task.status !== "done" && task.status !== "failed")) return "";
  const name = doerName(hub, task, true);
  const result = (task.result ?? "").trim();
  const shown = !!result && trigger.body.includes(result.slice(0, 200));
  const progress = subtaskProgress(hub, task);
  return [
    `\n\n${name} ${task.status === "done" ? "finished" : "couldn't finish"} the task you handed out, **${task.title}** (\`${task.id}\`)${shown ? "." : result ? `. The result:\n\n${result}` : ", with no result given."}`,
    progress ? `\n\n${progress}` : "",
    `\n\nIt came back to you in the chat where you handed it out. Carry on with what you were asked here: check the work if you said you would, then answer here. There's no need to thank ${name} or tell them you got it.`,
  ].join("");
}
