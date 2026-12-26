import { HOST_CONTROL_REMOVED } from "@bubble-ai/core";
import { DEVICE_READ_ACTIONS, DEVICE_WRITE_ACTIONS, FULL_ACCESS_HOW, PAUSED_HOW, SCREEN_OFF_HOW, filesLevel, isFileAction, type AccessLevel, type Agent, type Approval, type Computer, type ComputerAction, type DeviceCapabilities, type DeviceDeleted } from "@bubble-ai/core";
import { ComputerError } from "./computers.ts";
import type { Hub } from "./hub.ts";

/** How long "Allow for this task" lasts. */
export const TASK_GRANT_MS = 2 * 60 * 60_000;

/** The hub setting that keeps a device on "ask" after a yes: its owner put it back by hand. */
export const keepAskingKey = (agentId: string, nodeId: string) => `devices.keepAsking.${agentId}.${nodeId}`;

/**
 * Whether agents may use a device's files now: its own files switch, or, on an older device that
 * has none, its screen (files opened only with it there).
 */
export function filesOpen(caps: DeviceCapabilities | undefined | null): boolean {
  if (!caps) return false;
  return caps.files === true;
}

/**
 * "Use my computers": an agent working for a device's owner may use that person's own computer
 * when they allowed it on the agent's Computer page: "ask" asks them first (a card with Allow /
 * Not now), "tell" goes ahead and says so in chat afterwards. Asked once per device: a yes moves
 * "ask" to "tell", unless the owner set it back to "ask" by hand (then a yes lasts the task). Its
 * files are one switch at the device (on unless turned off); its screen is another (off unless
 * turned on, and opened with its code when it has one). Deleting always asks, with the files listed.
 */
export class DeviceUse {
  /** "agentId:nodeId" → until when "Allow for this task" lets it */
  private grants = new Map<string, number>();
  /** per run, the devices it used and from when to when, for "tell" */
  private used = new Map<string, Map<string, { from: number; to: number }>>();

  constructor(private hub: Hub) {}

  /** The devices this agent may use, with how, for its tools. */
  list(agent: Agent): { id: string; name: string; how: "ask" | "tell"; online: boolean; screenOn: boolean; files: boolean }[] {
    return Object.entries(agent.settings.useDevices ?? {}).flatMap(([nodeId, how]) => {
      const node = this.hub.store.node(nodeId);
      if (!node || node.workspaceId !== agent.workspaceId) return [];
      const caps = this.hub.store.nodeCapabilities(nodeId);
      const screen = caps?.screen;
      return [{ id: nodeId, name: node.name, how, online: this.hub.isNodeOnline(nodeId), screenOn: false, files: filesOpen(caps) }];
    });
  }

  /**
   * The devices this agent may use, for devices_list: whether each is on, what it runs, how it asks,
   * and what this agent may do there (see `deviceNeeds` for how its access level maps).
   */
  describe(agent: Agent): { runsOn: string | null; devices: DeviceView[] } {
    const { store } = this.hub;
    const seen = new Map(store.nodes(agent.workspaceId).map((n) => [n.id, n.lastSeen]));
    const devices = this.list(agent).map((d): DeviceView => {
      const access = filesLevel(agent.settings, d.id);
      const caps = store.nodeCapabilities(d.id);
      const paused = this.hub.isNodePaused(d.id);
      const open = d.files;
      const can: DeviceView["can"] = open ? (["look", "change"] as const).filter((n) => !whyNot(access, n, caps?.fullAccess)) : [];
      return {
        name: d.name,
        os: osName(caps?.platform),
        state: !d.online ? "asleep or offline" : paused ? "paused" : open || d.screenOn ? "online" : "closed to agents",
        ...(!d.online && seen.get(d.id) ? { lastSeen: ago(seen.get(d.id)!) } : {}),
        asks: d.how === "ask" && !this.granted(agent.id, d.id) ? "asks the person once, the first time" : "allowed; deleting still asks first",
        ...(d.screenOn ? { screen: true } : {}),
        can,
        ...(d.id === agent.nodeId ? { youRunHere: true } : {}),
      };
    });
    return { runsOn: agent.nodeId ? (store.node(agent.nodeId)?.name ?? null) : null, devices };
  }

  /** The device an agent named ("MacBook Air", or its id), among the workspace's. */
  private find(agent: Agent, on: string) {
    const want = on.trim().toLowerCase();
    const nodes = this.hub.store.nodes(agent.workspaceId);
    return nodes.find((n) => n.id === on) ?? nodes.find((n) => n.name.toLowerCase() === want) ?? nodes.find((n) => n.name.toLowerCase().includes(want));
  }

  /**
   * Check that this agent may use `on` now, for work `requester` asked for, and return the device's
   * screen as a computer. "ask" without a yes yet posts the card and throws (the agent ends its
   * turn and hears back), so a call only gets through once allowed.
   */
  use(agent: Agent, on: string, requester: string | null, reason: string, action?: ComputerAction, opts: { approvedStep?: boolean; runId?: string | null } = {}): Computer {
    if (!action || !isFileAction(action)) throw new ComputerError(HOST_CONTROL_REMOVED, 410);
    const { store } = this.hub;
    const node = this.find(agent, on);
    if (!node) throw new ComputerError(`There's no device called "${on}". Your choices: ${this.list(agent).map((d) => d.name).join(", ") || "none"}.`, 404);
    const how = agent.settings.useDevices?.[node.id];
    const owner = node.ownerId ? (store.user(node.ownerId)?.name ?? "its owner") : "its owner";
    if (!how || !node.ownerId) throw new ComputerError(`You can't use ${node.name}. Only ${owner} can allow it, on your Computer page (Use my computers).`, 403);
    if (requester !== node.ownerId) throw new ComputerError(`${node.name} is ${owner}'s own computer, so you can only use it for things ${owner} asked for.`, 403);
    const caps = store.nodeCapabilities(node.id);
    const need = action ? deviceNeeds(action) : null;
    const no = need && whyNot(filesLevel(agent.settings, node.id), need, caps?.fullAccess);
    if (no) throw new ComputerError(no.replace("{agent}", `@${agent.handle}`).replace("{device}", node.name), 403);
    // a device that can't answer says so now, before anyone is asked about it
    if (!this.hub.isNodeOnline(node.id)) {
      const last = store.nodes(agent.workspaceId).find((n) => n.id === node.id)?.lastSeen;
      throw new ComputerError(`${node.name} is asleep or offline${last ? ` (last seen ${ago(last)})` : ""}. Try again later, or use another device (devices_list).`, 503);
    }
    if (this.hub.isNodePaused(node.id)) throw new ComputerError(`${node.name} is paused at the device, so agents can't use it. Only ${owner}, at ${node.name}, can resume it; tell them how in one line. ${PAUSED_HOW}.`, 423);
    // its files (and commands) are one switch at the device, its screen another
    const files = !action || isFileAction(action) || action.action === "run";
    if (files && !filesOpen(caps))
      throw new ComputerError(caps?.files === false ? `${node.name} doesn't share its files with agents: that's turned off at the device. Only ${owner}, at ${node.name}, can turn it on (\`bubble-ai node files on\`); tell them how in one line.` : `${node.name} is closed to agents: its screen is off, a Bubble AI setting, not the computer sleeping. Only ${owner}, at ${node.name}, can turn it on; tell them how in one line. ${SCREEN_OFF_HOW}.`, 409);
    if (!files && caps?.screen.off) throw new ComputerError(`${node.name}'s screen is off for agents, so only its files can be used (device_search, device_read, device_copy…). That's a Bubble AI setting, not the computer sleeping: waking it won't help, and nobody else can turn it on from here. Only ${owner}, at ${node.name}, can; tell them how in one line. ${SCREEN_OFF_HOW}.`, 409);
    let screen = store.computersOnNode(node.id).find((c) => c.kind === "device");
    if (!screen) screen = store.createComputer({ workspaceId: agent.workspaceId, name: node.name, kind: "device", nodeId: node.id, config: {}, status: "ready" });
    // deleting is never covered by a general yes: a card lists the files, and a yes deletes exactly those
    if (action?.action === "fs_delete" && !opts.approvedStep) {
      this.askStep(agent, node, reason, action.paths, opts.runId ?? null);
      throw new ComputerError(`Asked ${owner} to OK deleting ${action.paths.length === 1 ? "it" : `these ${action.paths.length}`} on ${node.name}. End your turn now; once they answer you'll get a message saying what was deleted. Don't ask again with approval_request.`, 409);
    }
    if (how === "ask" && !opts.approvedStep && !this.granted(agent.id, node.id)) {
      this.ask(agent, node, screen, reason);
      throw new ComputerError(`Asked ${owner} whether you can use ${node.name}. The card already asks them, so end your turn now without a reply; you'll get a message once they answer.`, 409);
    }
    return screen;
  }

  /** It said yes to this agent on this device for the task at hand (a device kept on "ask"). */
  private granted(agentId: string, nodeId: string): boolean {
    return (this.grants.get(`${agentId}:${nodeId}`) ?? 0) >= Date.now();
  }

  /**
   * The owner changed how this agent uses a device by hand. From "tell" back to "ask": they want to
   * be asked each task, so a yes no longer moves it to "tell". Anything else starts over (asked once).
   */
  ownerSet(agentId: string, nodeId: string, was: "ask" | "tell" | undefined, how: "ask" | "tell" | undefined) {
    this.grants.delete(`${agentId}:${nodeId}`);
    const ws = this.hub.store.agent(agentId)?.workspaceId;
    if (ws) this.hub.store.setSetting(ws, keepAskingKey(agentId, nodeId), was === "tell" && how === "ask" ? "true" : null);
  }

  private ask(agent: Agent, node: { id: string; name: string; ownerId: string | null }, screen: Computer, reason: string) {
    const { store } = this.hub;
    // one card at a time for the same thing
    const open = store.approvals(agent.workspaceId, "pending").find((a) => a.agentId === agent.id && a.device?.nodeId === node.id);
    if (open) return;
    const where = this.hub.whereIs(agent.id);
    if (!where) throw new ComputerError("nobody to ask: this workspace has no owner", 409);
    const device = { nodeId: node.id, deviceName: node.name, ownerId: node.ownerId!, code: this.hub.computers.codeKind(screen) };
    const once = store.setting(agent.workspaceId, keepAskingKey(agent.id, node.id)) !== "true";
    const approval = store.createApproval({ workspaceId: agent.workspaceId, agentId: agent.id, ...where, summary: `Use your ${node.name}?`, details: reason.trim().slice(0, 2000), device });
    const body = `Can I use your ${node.name}? ${reason.trim()}${/[.!?]$/.test(reason.trim()) || !reason.trim() ? "" : "."}${once ? " I'll only ask this once; I'll still ask before deleting anything." : ""}`;
    this.hub.postMessage({ ...where, author: { kind: "agent", id: agent.id }, body: body.replace(/\s+/g, " ").trim(), parts: [{ type: "approval", approvalId: approval.id }], route: false });
  }

  /** A card for one step that a general yes doesn't cover (deleting): it lists exactly what a yes does. */
  private askStep(agent: Agent, node: { id: string; name: string; ownerId: string | null }, reason: string, paths: string[], runId: string | null) {
    const { store } = this.hub;
    const where = this.hub.whereIs(agent.id);
    if (!where) throw new ComputerError("nobody to ask: this workspace has no owner", 409);
    // the same list already waiting: one card
    const same = store.approvals(agent.workspaceId, "pending").find((a) => a.agentId === agent.id && a.device?.nodeId === node.id && JSON.stringify(a.device.step?.paths) === JSON.stringify(paths));
    if (same) return;
    const trash = trashes(store.nodeCapabilities(node.id)?.platform);
    const what = paths.length === 1 ? (paths[0].split(/[/\\]/).pop() ?? paths[0]) : `${paths.length} files`;
    const device = { nodeId: node.id, deviceName: node.name, ownerId: node.ownerId!, code: null, step: { action: "fs_delete" as const, paths, runId } };
    const details = `${paths.join("\n")}\n\n${trash ? `They go to ${node.name}'s Trash, so they can be put back.` : "They're deleted for good: this can't be undone."}${reason.trim() ? `\n\n${reason.trim().slice(0, 1000)}` : ""}`;
    const approval = store.createApproval({ workspaceId: agent.workspaceId, agentId: agent.id, ...where, summary: `Delete ${what} on ${node.name}?`, details, device });
    this.hub.postMessage({ ...where, author: { kind: "agent", id: agent.id }, body: `Can I delete ${what} on your ${node.name}? ${trash ? "They go to its Trash." : "This can't be undone."} Details lists ${paths.length === 1 ? "it" : "every one"}.`, parts: [{ type: "approval", approvalId: approval.id }], route: false });
  }

  /**
   * Its owner answered. A yes lets the agent use it for this task (and, for a screen with a code,
   * opens it for the agent with that code meanwhile); the agent is told either way.
   */
  async decide(a: Approval, approve: boolean, code: string | undefined): Promise<string> {
    const d = a.device!;
    const key = `${a.agentId}:${d.nodeId}`;
    if (d.step) return this.decideStep(a, approve);
    if (!approve) {
      this.grants.delete(key);
      return `Don't use ${d.deviceName} for this.`;
    }
    const { store } = this.hub;
    const until = Date.now() + TASK_GRANT_MS;
    const screen = store.computersOnNode(d.nodeId).find((c) => c.kind === "device");
    if (screen && this.hub.computers.codeKind(screen)) await this.hub.computers.unlockScreen(screen, `agent:${a.agentId}`, code, until);
    this.grants.set(key, until);
    // asked once per device: from now on it goes ahead (and says so after), unless its owner chose to be asked each task
    const agent = store.agent(a.agentId);
    let always = false;
    if (agent && agent.settings.useDevices?.[d.nodeId] === "ask" && store.setting(agent.workspaceId, keepAskingKey(agent.id, d.nodeId)) !== "true") {
      store.updateAgent(agent.id, { settings: { ...agent.settings, useDevices: { ...agent.settings.useDevices, [d.nodeId]: "tell" } } });
      this.hub.broadcast(agent.workspaceId, { type: "agents_changed" });
      always = true;
    }
    return `Go ahead: you can use ${d.deviceName}${always ? " from now on, without asking again" : " for this task"}. Use the device tools with device "${d.deviceName}": device_search, device_list, device_read, device_write, device_copy (and device_delete, which asks first)${agent && this.list(agent).find((x) => x.id === d.nodeId)?.screenOn ? "; computer_switch only when you need its screen" : ""}.`;
  }

  /** The owner answered a card for one step: a yes runs exactly that step, once. */
  private async decideStep(a: Approval, approve: boolean): Promise<string> {
    const d = a.device!;
    const step = d.step!;
    const what = step.paths.length === 1 ? step.paths[0] : `the ${step.paths.length} files`;
    if (!approve) return `Don't delete ${what} on ${d.deviceName}.`;
    const agent = this.hub.store.agent(a.agentId);
    if (!agent) return "That agent is gone; nothing was deleted.";
    try {
      const action: ComputerAction = { action: "fs_delete", paths: step.paths };
      // every check again (still allowed, on, files open) except asking: this card was the asking
      const screen = this.use(agent, d.nodeId, d.ownerId, "", action, { approvedStep: true });
      const r = (await this.hub.computers.act(screen, action, { kind: "agent", id: agent.id }, { requester: d.ownerId, borrowed: true })) as DeviceDeleted;
      if (step.runId) this.noteUse(step.runId, d.nodeId);
      const gone = r.deleted.length ? `${r.trash ? "Moved to the Trash" : "Deleted for good"} on ${d.deviceName}: ${r.deleted.join(", ")}.` : "Nothing was deleted.";
      return `Done, as approved. ${gone}${r.missing.length ? ` Not found (left alone): ${r.missing.join(", ")}.` : ""} Tell them in a line.`;
    } catch (err) {
      return `I approved it, but deleting on ${d.deviceName} failed: ${(err as Error).message}. Nothing else was tried.`;
    }
  }

  /** It used a device in this run: remembered for the note afterwards ("tell"). */
  noteUse(runId: string | undefined, nodeId: string) {
    if (!runId) return;
    let m = this.used.get(runId);
    if (!m) this.used.set(runId, (m = new Map()));
    const was = m.get(nodeId);
    m.set(nodeId, { from: was?.from ?? Date.now(), to: Date.now() });
  }

  /** A run ended: for each device it used on "Allowed, tell me after", a line in chat saying so. */
  runEnded(run: { id: string; agentId: string; channelId: string; threadId: string | null }) {
    const m = this.used.get(run.id);
    this.used.delete(run.id);
    const agent = this.hub.store.agent(run.agentId);
    if (!m || !agent) return;
    for (const [nodeId, span] of m) {
      if (agent.settings.useDevices?.[nodeId] !== "tell") continue;
      const node = this.hub.store.node(nodeId);
      if (!node || !this.hub.store.channel(run.channelId)) continue;
      const mins = Math.max(1, Math.round((span.to - span.from) / 60_000));
      this.hub.postMessage({ channelId: run.channelId, threadId: run.threadId, author: { kind: "user", id: "system" }, body: "", parts: [{ type: "notice", text: `@${agent.handle} used your ${node.name} for ${mins} min` }], route: false });
    }
  }
}

/** A device as devices_list shows it. */
export interface DeviceView {
  name: string;
  os: string;
  state: "online" | "asleep or offline" | "paused" | "closed to agents";
  lastSeen?: string;
  asks: string;
  /** look: list, search, read and copy files from it; change: write, edit, copy to and delete (asked first); run: commands */
  can: ("look" | "change" | "run")[];
  /** its screen is on at the device too (computer_switch) */
  screen?: boolean;
  youRunHere?: boolean;
}

/** Whether a device's deletes go to a Trash (Mac, Linux) or are for good (Windows). */
function trashes(platform: string | undefined): boolean {
  return platform === "darwin" || platform === "linux";
}

/**
 * What an action on a person's device needs, beyond being allowed to use the device at all. The
 * agent's own access level (Permissions on its page) decides, the same knob as on its own device:
 * Read only looks (lists, searches and reads files), Can edit files also writes and edits them, and
 * Full access also runs commands, only where someone at the device allowed full access too
 * (FULL_ACCESS_HOW), as for agents that run there. Copying from it is a look, to it a change;
 * deleting is a change that also always asks (see `use`). Its screen is unchanged: null.
 */
export function deviceNeeds(action: ComputerAction): "look" | "change" | "run" | null {
  if ((DEVICE_READ_ACTIONS as readonly string[]).includes(action.action)) return "look";
  if ((DEVICE_WRITE_ACTIONS as readonly string[]).includes(action.action)) return "change";
  if (action.action === "run") return "run";
  return null;
}

/** Why an agent with `access` can't do `need` on a device ({agent} and {device} filled in later), or null. */
export function whyNot(access: AccessLevel, need: "look" | "change" | "run", fullAccessAtDevice: boolean | undefined): string | null {
  const level = access === "read-only" ? "Read only" : access === "edit" ? "Can edit files" : "Full access";
  if (need === "change" && access === "read-only") return "{agent} is Read only, so it can search and read files on {device} but not change them. A person can change that on {device}'s page (What agents may do).";
  if (need === "run" && access !== "full") return `Running commands on {device} needs Full access; {agent} has ${level}. A person can change that on its page (Permissions).`;
  if (need === "run" && fullAccessAtDevice === false) return `{device} doesn't take commands: full access is off at the device. Only someone at {device} can allow it; tell them how in one line. ${FULL_ACCESS_HOW}.`;
  return null;
}

/** "macOS", "Windows" or "Linux" from Node's platform name. */
function osName(platform: string | undefined): string {
  return platform === "darwin" ? "macOS" : platform === "win32" ? "Windows" : platform === "linux" ? "Linux" : (platform ?? "unknown");
}

/** "2h ago" from a time. */
export function ago(iso: string, at = Date.now()): string {
  const s = Math.max(0, Math.round((at - Date.parse(iso)) / 1000));
  if (s < 90) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h}h ago`;
  return `${Math.round(h / 24)} days ago`;
}
