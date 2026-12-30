import { teamsBelow, type Actor, type Agent } from "@bubble-ai/core";
import { backgroundFileIds, sharedPictures } from "./chat-background.ts";
import type { Hub } from "./hub.ts";
import { screenFileKept } from "./screen-content.ts";
import type { FileRecord, Store } from "./store.ts";

/**
 * Who may open a file. It belongs to the people in the chats it's in: the one it was put up in, and any other it was sent
 * in since (Store.sendFile, which says who can do that). One in no chat (not sent yet, or its chat was deleted) is for
 * whoever put it up and the owners, but for the pictures everybody is shown.
 */

export interface Reader {
  workspaceId: string;
  actor: Actor;
  viewer: { role?: string };
}

/** Any file's name in stored JSON: a message's parts, a chat's settings, a recording. */
const NAMED = /"(file_[\w-]+)"/g;
const namesIn = (json: string) => [...json.matchAll(NAMED)].map((m) => m[1]);
const marks = (list: unknown[]) => list.map(() => "?").join(", ");

/**
 * The files named by messages in these chats, in one read of them. Never ask message by message, or once
 * per file: the database answers while everything else waits, and a long history takes a while to read.
 */
export function filesPosted(store: Store, channelIds: string[]): Set<string> {
  const out = new Set<string>();
  if (!channelIds.length) return out;
  const rows = store.db.prepare(`SELECT parts_json AS j FROM messages WHERE channel_id IN (${marks(channelIds)}) AND instr(parts_json, '"file_') > 0`).iterate(...channelIds) as Iterable<{ j: string }>;
  for (const { j } of rows) for (const id of namesIn(j)) out.add(id);
  return out;
}

/**
 * Which of these files something still uses: a message (in the chats they're in: one anywhere else only
 * knows the name), a chat's settings, a taught task's recording, or a face or background someone wears.
 */
export function filesInUse(store: Store, files: FileRecord[]): Set<string> {
  const used = filesPosted(store, [...new Set(files.flatMap((f) => store.fileChats(f)))]);
  for (const ws of new Set(files.map((f) => f.workspaceId))) {
    for (const id of backgroundFileIds(store, ws)) used.add(id);
    for (const [table, column] of [["channels", "settings_json"], ["taught_tasks", "recording_json"]])
      for (const { j } of store.db.prepare(`SELECT ${column} AS j FROM ${table} WHERE workspace_id = ? AND instr(${column}, '"file_') > 0`).iterate(ws) as Iterable<{ j: string }>) for (const id of namesIn(j)) used.add(id);
  }
  return used;
}

/**
 * Which files this reader may open, for one request. `sees`: whether they see a chat. A picture kept private (one of a
 * taught task) is only for those in its chat, and in none for whoever took it.
 */
export function fileReader(hub: Hub, c: Reader, sees: (channelId: string) => boolean): (f: FileRecord | undefined) => f is FileRecord {
  const { store } = hub;
  const chats = new Map<string, boolean>();
  const seen = (channelId: string) => {
    let v = chats.get(channelId);
    if (v === undefined) chats.set(channelId, (v = sees(channelId)));
    return v;
  };
  let pictures: Set<string> | undefined;
  // what goes with a task is there for the agent that got it, as long as it's in that chat; what comes back is for the
  // one that gave it, also from chats it hands work into without being there: the other agent's own with the person,
  // and a team that reports to it
  let below: Set<string> | undefined;
  const handsInto = (channelId: string) => store.channel(channelId)?.kind === "dm" || (below ??= new Set(teamsBelow(c.actor.id, store.teams(c.workspaceId)).map((t) => t.channelId))).has(channelId);
  let tasks: Set<string> | undefined;
  const ofTasks = () => (tasks ??= new Set(store.filesOfTasks(c.actor.id).filter((t) => seen(t.channelId) || (t.back && handsInto(t.channelId))).map((t) => t.fileId)));
  // what an agent sent with no chat to go to is for whose it is, too: who made it, and whose computer it runs on
  const agentsPeople = (f: FileRecord) => {
    const agent = f.uploaderKind === "agent" && !f.closed ? store.agent(f.uploaderId) : undefined;
    return agent ? [agent.settings.createdBy, hub.deviceOwnerOf(agent)] : [];
  };
  return (f): f is FileRecord => {
    if (!f || f.workspaceId !== c.workspaceId) return false;
    const inChats = store.fileChats(f);
    if (inChats.some(seen)) return true;
    if (c.actor.kind === "agent" && !f.private && ofTasks().has(f.id)) return true;
    if (!f.channelId && f.uploaderKind === c.actor.kind && f.uploaderId === c.actor.id) return true;
    if (f.private) return false;
    if (!f.channelId && c.actor.kind === "user" && (c.viewer.role === "owner" || (!inChats.length && agentsPeople(f).includes(c.actor.id)))) return true;
    // one an agent sends goes with the answer it's still working on, and to the agent that gave it that work
    const answering = hub.sendingIn(f.id);
    if (answering && (seen(answering.channelId) || (c.actor.kind === "agent" && store.gaveTask(c.actor.id, answering) && handsInto(answering.channelId)))) return true;
    return (pictures ??= sharedPictures(store, c.workspaceId)).has(f.id);
  };
}

/** May an agent take a copy of it elsewhere (storage)? Not of someone's screen that they keep from its model, either. */
export function agentMayCopy(hub: Hub, agent: Agent, f: FileRecord): boolean {
  const { store } = hub;
  const actor: Actor = { kind: "agent", id: agent.id };
  const sees = (channelId: string) => {
    const ch = store.channel(channelId);
    return !!ch && ((ch.kind !== "dm" && !ch.private) || store.isMember(channelId, actor));
  };
  return fileReader(hub, { workspaceId: agent.workspaceId, actor, viewer: {} }, sees)(f) && !screenFileKept(hub, f, agent);
}
