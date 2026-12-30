import { harnessLabel, levelOn, type Agent, type Approval, type ComputerLevel, type DeviceCapabilities, type LevelHere } from "@bubble-ai/core";
import { ComputerError } from "./computers.ts";
import { settleHarnessChoices } from "./harness-choices.ts";
import { noteRaised } from "./spawn.ts";
import type { Hub } from "./hub.ts";

type Given = NonNullable<DeviceCapabilities["fullAccessAgents"]>;

/**
 * What each agent may do on a person's computer, and full access to the one it runs on. The hub sets
 * everything up to "change files" and can take any of it back. Full access it can only pass on the
 * question for: the yes is a click in Bubble AI's own window at that computer (or a command typed
 * there), kept in that computer's settings, and the hub hears of it afterwards (`reported`). So a
 * stolen sign-in, a page or an agent can ask, and never answer.
 */
export class FullAccess {
  constructor(private hub: Hub) {}

  /** What an agent may do on a device, and what its owner can pick. */
  level(agent: Agent, nodeId: string): LevelHere {
    return levelOn(agent, nodeId, this.hub.store.nodeCapabilities(nodeId), this.runsOn(agent, nodeId));
  }

  private runsOn(agent: Agent, nodeId: string): boolean {
    return agent.nodeId === nodeId && this.hub.harnessOnDevice(agent);
  }

  /** The agent asks for full access to the computer it runs on: one card, answered at that computer. Returns what it's told. */
  ask(agent: Agent, say: string, task: string, requester: string | null): string {
    const { store } = this.hub;
    const node = agent.nodeId ? store.node(agent.nodeId) : undefined;
    if (!node || !this.runsOn(agent, node.id)) throw new ComputerError("You don't run on a person's computer, so there's nothing to ask for: inside your own computer you already have full access.", 409);
    if (!node.ownerId) throw new ComputerError(`${node.name} has no owner to ask.`, 409);
    const owner = store.user(node.ownerId)?.name ?? "its owner";
    if (requester && requester !== node.ownerId) throw new ComputerError(`${node.name} is ${owner}'s own computer, so you can only ask for more there for something ${owner} asked for.`, 403);
    if (this.level(agent, node.id).level === "full") return `You already have full access to ${node.name}. Go ahead.`;
    const caps = store.nodeCapabilities(node.id);
    if (!caps?.fullAccessAgents) throw new ComputerError(`Bubble AI on ${node.name} is too old to give one agent full access. Tell ${owner} to update it there, and do what you can meanwhile.`, 409);
    if (this.pending(agent.id, node.id)) return `${owner} has already been asked and hasn't answered yet. End your turn; you'll be woken with the answer.`;
    const where = this.hub.whereIs(agent.id);
    if (!where) throw new ComputerError("nobody to ask: this workspace has no owner", 409);
    this.card(agent, node as { id: string; name: string; ownerId: string }, where, say.replace(/\s+/g, " ").trim(), task.trim());
    return `Asked ${owner}. The card already asks them, so end your turn now without a reply; you'll be woken with the answer.`;
  }

  /**
   * Its app can't be kept to its own folder on this computer (Windows, or Linux without bubblewrap), so
   * nothing starts there until someone at it says yes. Asked once in the chat it was asked something in.
   */
  neededFirst(agent: Agent, run: { id: string; channelId: string; threadId: string | null; kind?: string | null; requestedBy?: string | null }): { why: string; asked: boolean } | null {
    const nodeId = agent.nodeId;
    if (!nodeId || !this.runsOn(agent, nodeId) || this.level(agent, nodeId).level !== "none" || this.jobRun(run.id)) return null;
    const node = this.hub.store.node(nodeId)!;
    const app = harnessLabel(agent.harness);
    const why = `${app} can't be kept to its own folder on ${node.name}, so it only works there with full access. Its owner can give it at ${node.name}.`;
    if (run.kind || !node.ownerId || (run.requestedBy && run.requestedBy !== node.ownerId) || !this.hub.store.nodeCapabilities(nodeId)?.fullAccessAgents) return { why, asked: false };
    if (!this.pending(agent.id, nodeId)) this.card(agent, node as { id: string; name: string; ownerId: string }, { channelId: run.channelId, threadId: run.threadId }, `I need your OK before I can work on ${node.name}: ${app} can't be kept to its own folder there.`, "");
    return { why, asked: true };
  }

  /** Is this run the job someone gave full access for? */
  jobRun(runId: string): boolean {
    const id = this.hub.answered(runId)?.approvalId;
    const a = id ? this.hub.store.approval(id) : undefined;
    return a?.status === "approved" && a.fullAccess?.until === "job";
  }

  private pending(agentId: string, nodeId: string): Approval | undefined {
    const ws = this.hub.store.agent(agentId)?.workspaceId;
    return ws ? this.hub.store.approvals(ws, "pending").find((a) => a.agentId === agentId && a.fullAccess?.nodeId === nodeId) : undefined;
  }

  private card(agent: Agent, node: { id: string; name: string; ownerId: string }, where: { channelId: string; threadId: string | null }, say: string, task: string) {
    const caps = this.hub.store.nodeCapabilities(node.id);
    const anywhere = this.onForAll(node.id);
    // a cloud server has no window to say yes in, so the message says what does it; the card would show the command as other computers have it
    const typed = !anywhere && caps?.cli;
    if (typed) say += `\n\nTo allow it, run this in ${node.name}'s terminal (over SSH):\n\n\`\`\`\n${caps.cli} node allow @${agent.handle}\n\`\`\``;
    const platform = typed ? null : (caps?.platform ?? null);
    const approval = this.hub.store.createApproval({ workspaceId: agent.workspaceId, agentId: agent.id, ...where, summary: `Full access to ${node.name}`, details: task, fullAccess: { nodeId: node.id, deviceName: node.name, ownerId: node.ownerId, platform, ...(anywhere ? { anywhere: true } : {}) } });
    this.hub.postMessage({ ...where, author: { kind: "agent", id: agent.id }, body: say, parts: [{ type: "approval", approvalId: approval.id }], route: false });
    this.hub.broadcast(agent.workspaceId, { type: "approval", approval }, this.hub.audience(approval.channelId));
  }

  /** Full access is on there for every agent, so which ones have it is set here: someone turned it on at the device, or it's a cloud server's own container. */
  private onForAll(nodeId: string): boolean {
    return !!this.hub.store.nodeCapabilities(nodeId)?.fullAccess;
  }

  /**
   * What the owner's answer on the card does. No is no, from anywhere. A yes from here isn't one, unless
   * full access is on there for every agent already. Returns the answered card and what the agent is told.
   */
  decide(a: Approval, approve: boolean, note: string): { decided: Approval; verdict: string } {
    const ask = a.fullAccess!;
    const { store } = this.hub;
    if (!approve) return { decided: store.decideApproval(a.id, "denied", ask.ownerId, note)!, verdict: `No full access to ${ask.deviceName} for this. Do what you can without it, or say in a line what's left for me to do.` };
    if (!this.onForAll(ask.nodeId)) throw new ComputerError(`A yes to full access is given at ${ask.deviceName} itself, in Bubble AI there.`, 409);
    const agent = store.agent(a.agentId);
    if (!agent || !this.runsOn(agent, ask.nodeId)) throw new ComputerError(`That agent doesn't run on ${ask.deviceName} anymore.`, 409);
    this.setAccess(agent, "full");
    this.hub.broadcast(agent.workspaceId, { type: "agents_changed" });
    return { decided: store.settleFullAccess(a.id, ask.ownerId, { ...ask, until: "off" }), verdict: this.yes(a, "off") };
  }

  /** What an agent hears after a yes. */
  private yes(card: Approval, until: "job" | "off"): string {
    return `Yes: you have full access to ${card.fullAccess!.deviceName} ${until === "job" ? "until this job is done" : "until I turn it off"}. ${card.details ? `Your shell can change any file and run any command there now. Do what you asked it for (${card.details}), and nothing else with it.` : "Now answer what you were asked above."}`;
  }

  /**
   * A device said who has full access there. Someone new: their card is answered, and an agent that has
   * it until it's turned off works that way from now on. Someone gone: back to changing files. What the
   * device still holds for an agent that has left it, or was set lower here meanwhile, is taken back.
   */
  reported(nodeId: string, before: DeviceCapabilities | null | undefined, now: DeviceCapabilities) {
    const given = now.fullAccessAgents;
    if (!given) return;
    const { store } = this.hub;
    const node = store.node(nodeId);
    if (!node) return;
    const had: Given = before?.fullAccessAgents ?? [];
    const same = JSON.stringify(had) === JSON.stringify(given) && before?.fullAccess === now.fullAccess && before?.writeLock === now.writeLock;
    for (const g of given) {
      const agent = store.agent(g.agentId);
      if (!agent || agent.workspaceId !== node.workspaceId || !this.runsOn(agent, nodeId)) {
        this.off(nodeId, g.agentId);
        continue;
      }
      if (had.some((h) => h.agentId === g.agentId && h.at === g.at && h.until === g.until)) {
        // set lower here while the device was away
        if (g.until === "off" && agent.settings.access !== "full") this.off(nodeId, g.agentId);
        continue;
      }
      if (g.until === "off") this.setAccess(agent, "full");
      const card = this.pending(agent.id, nodeId);
      if (!card || !node.ownerId) continue;
      const decided = store.settleFullAccess(card.id, node.ownerId, { ...card.fullAccess!, until: g.until });
      this.hub.broadcast(agent.workspaceId, { type: "approval", approval: decided }, this.hub.audience(card.channelId));
      this.hub.answerApproval(card, { kind: "user", id: node.ownerId }, this.yes(card, g.until));
    }
    for (const h of had) {
      if (h.until !== "off" || now.fullAccess || given.some((g) => g.agentId === h.agentId)) continue;
      const agent = store.agent(h.agentId);
      if (agent && this.runsOn(agent, nodeId) && agent.settings.access === "full") this.setAccess(agent, "edit");
    }
    if (!same) this.hub.broadcast(node.workspaceId, { type: "agents_changed" });
  }

  /** The device's owner picks what an agent may do there. "full" only sticks when that computer already gave it. */
  set(agent: Agent, nodeId: string, level: ComputerLevel) {
    const { store } = this.hub;
    const node = store.node(nodeId)!;
    const here = this.level(agent, nodeId);
    if (!here.options.includes(level)) {
      if (level === "full") throw new ComputerError(this.runsOn(agent, nodeId) ? `Update Bubble AI on ${node.name} first.` : `${agent.name} doesn't run on ${node.name}, so it can only use files there.`, 409);
      throw new ComputerError(level === "none" ? `${agent.name} runs on ${node.name}. To stop it working there, move it to another computer on its page.` : `${harnessLabel(agent.harness)} can't be kept to its own folder on ${node.name}: there it's full access or nothing.`, 409);
    }
    if (this.runsOn(agent, nodeId)) {
      if (level === "full") {
        const caps = store.nodeCapabilities(nodeId);
        if (!caps?.fullAccess && !caps?.fullAccessAgents?.some((g) => g.agentId === agent.id && g.until === "off")) throw new ComputerError(`A yes to full access is given at ${node.name} itself, in Bubble AI there.`, 409);
        this.setAccess(agent, "full");
      } else {
        this.setAccess(agent, level === "read-only" ? "read-only" : "edit");
        this.off(nodeId, agent.id);
      }
    } else {
      const { [nodeId]: was, ...others } = agent.settings.useDevices ?? {};
      const { [nodeId]: _level, ...levels } = agent.settings.deviceLevels ?? {};
      const how = level === "none" ? undefined : (was ?? "tell");
      store.updateAgent(agent.id, { settings: { ...agent.settings, useDevices: how ? { ...others, [nodeId]: how } : others, deviceLevels: level === "read-only" || level === "edit" ? { ...levels, [nodeId]: level } : levels } });
      if (was !== how) this.hub.deviceUse.ownerSet(agent.id, nodeId, was, how);
      noteRaised(this.hub, agent);
    }
    this.hub.broadcast(agent.workspaceId, { type: "agents_changed" });
  }

  /** An agent's own page changed its access, or it moved or is gone: a device doesn't keep full access for it. */
  settle(before: Agent, after: Agent | null) {
    if (!before.nodeId) return;
    if (after && this.runsOn(after, before.nodeId) && after.settings.access === "full") return;
    // full access for a job in progress stays, unless this change is about what it may do
    if (after && this.runsOn(after, before.nodeId) && after.settings.access === before.settings.access) return;
    this.off(before.nodeId, before.id);
  }

  /** Take it back at the device, stopping what the agent is doing with it. A device that's away hears when it's back (`reported`). */
  private off(nodeId: string, agentId: string) {
    if (!this.hub.store.nodeCapabilities(nodeId)?.fullAccessAgents?.some((g) => g.agentId === agentId)) return;
    this.hub.sendToNode(nodeId, { type: "full_access_off", agentId });
  }

  private setAccess(agent: Agent, access: "read-only" | "edit" | "full") {
    const settled = settleHarnessChoices(agent.settings, { access }, this.hub.catalogFor(agent));
    if ("error" in settled) throw new ComputerError(settled.error, 400);
    this.hub.store.updateAgent(agent.id, { settings: { ...agent.settings, access, ...settled.settings } });
    noteRaised(this.hub, agent);
  }
}
