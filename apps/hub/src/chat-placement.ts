import crypto from "node:crypto";
import { harnessLabel, type Agent, type Approval } from "@bubble-ai/core";
import { ComputerError } from "./computers.ts";
import type { Hub } from "./hub.ts";

interface Row {
  agent_id: string;
  channel_id: string;
  node_id: string;
  stamp: string;
  handoff: string;
  handoff_pending: number;
  moved_from: string;
}

/** A run as placement needs it: chat replies have no kind; background work stays where the agent lives. */
type RunLike = { agentId: string; channelId: string; kind?: string | null };

/**
 * "Move this chat?": an agent suggests running a chat on another of the person's devices (heavy
 * work belongs there), its owner says yes on a card, and from then on the agent's replies in that
 * chat run on that device. Harness sessions live on one device, so the first reply there starts a
 * fresh session with the agent's handoff notes; each move starts its own session (the stamp).
 * Without a placement a chat runs where the agent lives (agent.nodeId), as before.
 */
export class ChatPlacements {
  constructor(private hub: Hub) {}

  private row(agentId: string, channelId: string): Row | undefined {
    return this.hub.store.db.prepare("SELECT * FROM chat_placements WHERE agent_id = ? AND channel_id = ?").get(agentId, channelId) as Row | undefined;
  }

  /** The device a run goes to: the chat's placement for a chat reply, else the agent's own device. */
  nodeFor(agent: Pick<Agent, "id" | "nodeId" | "workspaceId">, run: RunLike): string | null {
    if (run.kind) return agent.nodeId;
    const r = this.row(agent.id, run.channelId);
    const node = r ? this.hub.store.node(r.node_id) : undefined;
    return node && node.workspaceId === agent.workspaceId ? node.id : agent.nodeId;
  }

  /** The agent as it runs for this run: on the chat's device when the chat moved there. */
  agentFor<A extends Pick<Agent, "id" | "nodeId" | "workspaceId">>(agent: A, run: RunLike): A {
    const nodeId = this.nodeFor(agent, run);
    return nodeId === agent.nodeId ? agent : { ...agent, nodeId };
  }

  /**
   * The name of the computer a run goes to, when Bubble AI there is from before 0.1.24 (it doesn't say who has full access
   * there): its agents don't have the tools that came with that. Null for one that hasn't said anything yet.
   */
  outdated(agent: Pick<Agent, "id" | "nodeId" | "workspaceId">, run: RunLike): string | null {
    const nodeId = this.nodeFor(agent, run);
    const caps = nodeId ? this.hub.store.nodeCapabilities(nodeId) : null;
    return caps && !caps.fullAccessAgents ? this.hub.store.node(nodeId!)!.name : null;
  }

  /** Agents with a chat moved onto this device, as that device should see them (running there). */
  agentsPlacedOn(nodeId: string): Agent[] {
    const ids = this.hub.store.db.prepare("SELECT DISTINCT agent_id FROM chat_placements WHERE node_id = ?").all(nodeId) as { agent_id: string }[];
    return ids.flatMap(({ agent_id }) => {
      const a = this.hub.store.agent(agent_id);
      return a && a.nodeId !== nodeId ? [{ ...a, nodeId }] : [];
    });
  }

  /**
   * What a chat reply carries on a moved chat: its own harness session there (`conversation`), and
   * once, right after the move, the handoff notes to start it with (taken, so they're sent once).
   */
  forRun(run: RunLike & { kind?: string | null }, conversation: string | undefined): { conversation?: string; handoff?: string } {
    if (run.kind) return conversation ? { conversation } : {};
    const r = this.row(run.agentId, run.channelId);
    if (!r) return conversation ? { conversation } : {};
    const out = { conversation: `${conversation ?? "chat"}~${r.stamp}`.slice(-64) };
    if (!r.handoff_pending) return out;
    this.hub.store.db.prepare("UPDATE chat_placements SET handoff_pending = 0 WHERE agent_id = ? AND channel_id = ?").run(run.agentId, run.channelId);
    const to = this.hub.store.node(r.node_id)?.name ?? "this device";
    return { ...out, handoff: `This chat just moved to ${to}${r.moved_from ? ` from ${r.moved_from}` : ""} (the person said yes), so this is a fresh session here. What happened in it so far:\n${r.handoff}` };
  }

  /** Does this chat with it run somewhere other than its own device? */
  moved(agentId: string, channelId: string): boolean {
    return !!this.row(agentId, channelId);
  }

  /** The agent asks to move the chat it's answering in to `device`: a card for the device's owner. */
  suggest(agent: Agent, device: string, handoff: string, why: string, run: { channelId: string; threadId: string | null; kind?: string | null } | undefined): { status: "asked"; message: string } {
    const { store } = this.hub;
    if (!run || run.kind) throw new ComputerError("You can only move a chat while you're answering in it.", 409);
    // the person's devices it may use, and its own
    const want = device.trim().toLowerCase();
    const ids = [...Object.keys(agent.settings.useDevices ?? {}), ...(agent.nodeId ? [agent.nodeId] : [])];
    const nodes = ids.map((id) => store.node(id)).filter((n): n is NonNullable<typeof n> => !!n && n.workspaceId === agent.workspaceId);
    const node = nodes.find((n) => n.id === device) ?? nodes.find((n) => n.name.toLowerCase() === want) ?? nodes.find((n) => n.name.toLowerCase().includes(want));
    if (!node) throw new ComputerError(`There's no device called "${device}" you could move to. Your choices: ${nodes.map((n) => n.name).join(", ") || "none"}.`, 404);
    const now = this.nodeFor(agent, { ...run, agentId: agent.id });
    if (node.id === now) throw new ComputerError(`This chat already runs on ${node.name}.`, 409);
    if (node.kind === "thin") throw new ComputerError(`${node.name} is a thin device, so chats can't move there.`, 409);
    if (!node.ownerId) throw new ComputerError(`${node.name} has no owner to ask.`, 409);
    if (node.id !== agent.nodeId && !this.opens(node.id, run.channelId)) throw new ComputerError(`${store.user(node.ownerId)?.name ?? "Its owner"}, whose computer ${node.name} is, isn't in this chat, so it can't move there.`, 409);
    const catalog = store.nodeCatalog(node.id);
    if (catalog.length && !catalog.some((h) => h.harness === agent.harness)) throw new ComputerError(`${harnessLabel(agent.harness)} isn't set up on ${node.name}, so you can't run there. The person can install it on ${node.name} first.`, 409);
    const owner = store.user(node.ownerId)?.name ?? "its owner";
    // one card at a time for the same chat
    const open = store.approvals(agent.workspaceId, "pending").find((a) => a.agentId === agent.id && a.channelId === run.channelId && a.move);
    if (open) return { status: "asked", message: `Already asked ${owner} about moving this chat. End your turn; you'll get a message once they answer.` };
    const move = { nodeId: node.id, deviceName: node.name, ownerId: node.ownerId, handoff: handoff.trim() };
    const approval = store.createApproval({ workspaceId: agent.workspaceId, agentId: agent.id, channelId: run.channelId, threadId: run.threadId, summary: `Move this chat to ${node.name}?`, details: [why.trim(), `What I'd take along:\n${move.handoff}`].filter(Boolean).join("\n\n"), move });
    this.hub.postMessage({ channelId: run.channelId, threadId: run.threadId, author: { kind: "agent", id: agent.id }, body: `Move this chat to ${node.name}? ${why.trim()}`.trim(), parts: [{ type: "approval", approvalId: approval.id }], route: false });
    this.hub.broadcast(agent.workspaceId, { type: "approval", approval }, this.hub.audience(run.channelId));
    return { status: "asked", message: `Asked ${owner} whether to move this chat to ${node.name}. The card already asks them, so end your turn now without a reply; if they say yes, your next reply runs there.` };
  }

  /** Whether the person whose computer this is can open the chat. */
  private opens(nodeId: string, channelId: string): boolean {
    const node = this.hub.store.node(nodeId);
    return !!node?.ownerId && !!this.hub.store.role(node.workspaceId, node.ownerId) && this.hub.audience(channelId)?.(node.ownerId) !== false;
  }

  /**
   * A chat works on somebody's computer as long as they can open that chat. When they can't any more (they left, or were
   * taken out of a private team) it goes back to where its agent lives: what that computer was doing in it ends (also when
   * the chat has moved on since), what waited for it goes out again, and it keeps no key for the agent.
   */
  endStray(workspaceId: string) {
    const { store } = this.hub;
    const rows = store.db.prepare("SELECT p.* FROM chat_placements p JOIN channels c ON c.id = p.channel_id WHERE c.workspace_id = ?").all(workspaceId) as Row[];
    const stray = rows.filter((r) => store.agent(r.agent_id)?.nodeId !== r.node_id && !this.opens(r.node_id, r.channel_id));
    for (const r of stray) {
      const ids = store.db.prepare("SELECT id FROM runs WHERE agent_id = ? AND channel_id = ? AND kind IS NULL AND status IN ('queued', 'running') ORDER BY created_at").all(r.agent_id, r.channel_id) as { id: string }[];
      const there = ids.filter(({ id }) => store.run(id)?.status === "running" && this.hub.nodeOf(id) === r.node_id);
      store.db.prepare("DELETE FROM chat_placements WHERE agent_id = ? AND channel_id = ?").run(r.agent_id, r.channel_id);
      for (const { id } of there) this.hub.stopOn(r.node_id, id);
      for (const { id } of ids) this.hub.dispatchRun(id);
    }
    const left = this.hub.onMovedChats().filter((r) => store.agent(r.agentId)?.nodeId !== r.nodeId && store.channel(r.channelId)?.workspaceId === workspaceId && !this.opens(r.nodeId, r.channelId));
    for (const r of left) this.hub.stopOn(r.nodeId, r.id);
    if (stray.length || left.length) this.hub.connections.recheck(workspaceId);
  }

  /** Its owner answered: a yes moves the chat; the agent hears either way (the returned line). */
  decide(a: Approval, approve: boolean): string {
    const m = a.move!;
    if (!approve) return `Don't move this chat to ${m.deviceName}; keep working where you are.`;
    // it may have been made thin since the card was asked
    if (this.hub.store.node(m.nodeId)?.kind === "thin") return `Don't move this chat: ${m.deviceName} is a thin device now. Keep working where you are.`;
    const agent = this.hub.store.agent(a.agentId);
    if (agent?.nodeId !== m.nodeId && !this.opens(m.nodeId, a.channelId)) return `Don't move this chat: whoever ${m.deviceName} belongs to can't open it any more. Keep working where you are.`;
    const fromId = agent ? this.nodeFor(agent, { agentId: a.agentId, channelId: a.channelId }) : null;
    const from = fromId ? (this.hub.store.node(fromId)?.name ?? "") : "";
    this.hub.store.db
      .prepare(
        "INSERT INTO chat_placements (agent_id, channel_id, node_id, stamp, handoff, handoff_pending, moved_from, created_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?) ON CONFLICT (agent_id, channel_id) DO UPDATE SET node_id = excluded.node_id, stamp = excluded.stamp, handoff = excluded.handoff, handoff_pending = 1, moved_from = excluded.moved_from, created_at = excluded.created_at",
      )
      .run(a.agentId, a.channelId, m.nodeId, crypto.randomBytes(4).toString("hex"), m.handoff, from, new Date().toISOString());
    // the computer it leaves doesn't keep a key for this agent, unless it still works there
    this.hub.connections.recheck(a.workspaceId);
    return `Moved this chat to ${m.deviceName}: you run there from now on, in a fresh session that starts with your notes. Carry on with the work.`;
  }
}
