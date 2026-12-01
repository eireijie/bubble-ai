import { DEVICE_READ_ACTIONS, DEVICE_WRITE_ACTIONS, PAUSED_HOW, SCREEN_OFF_HOW, type AccessLevel, type Agent, type Approval, type Computer, type ComputerAction } from "@bubble-ai/core";
import { ComputerError } from "./computers.ts";
import type { Hub } from "./hub.ts";

/** How long "Allow for this task" lasts. */
export const TASK_GRANT_MS = 2 * 60 * 60_000;

/**
 * "Use my computers": an agent working for a device's owner may use that person's own computer
 * when they allowed it on the agent's Computer page: "ask" asks them first for each task (a card
 * with Allow for this task / Not now), "tell" goes ahead and says so in chat afterwards. The
 * screen still has to be turned on at the device, and one locked with a code opens only with it.
 */
export class DeviceUse {
  /** "agentId:nodeId" → until when "Allow for this task" lets it */
  private grants = new Map<string, number>();
  /** per run, the devices it used and from when to when, for "tell" */
  private used = new Map<string, Map<string, { from: number; to: number }>>();

  constructor(private hub: Hub) {}

  /** The devices this agent may use, with how, for its tools. */
  list(agent: Agent): { id: string; name: string; how: "ask" | "tell"; online: boolean; screenOn: boolean }[] {
    return Object.entries(agent.settings.useDevices ?? {}).flatMap(([nodeId, how]) => {
      const node = this.hub.store.node(nodeId);
      if (!node || node.workspaceId !== agent.workspaceId) return [];
      const screen = this.hub.store.nodeCapabilities(nodeId)?.screen;
      return [{ id: nodeId, name: node.name, how, online: this.hub.isNodeOnline(nodeId), screenOn: !!screen?.ok && !screen.off }];
    });
  }

  /**
   * The devices this agent may use, for devices_list: whether each is on, what it runs, how it asks,
   * and what this agent may do there (see `deviceNeeds` for how its access level maps).
   */
  describe(agent: Agent): { runsOn: string | null; devices: DeviceView[] } {
    const { store } = this.hub;
    const seen = new Map(store.nodes(agent.workspaceId).map((n) => [n.id, n.lastSeen]));
    const access = agent.settings.access ?? "edit";
    const devices = this.list(agent).map((d): DeviceView => {
      const caps = store.nodeCapabilities(d.id);
      const paused = this.hub.isNodePaused(d.id);
      const open = !caps?.screen.off;
      const can: DeviceView["can"] = open ? (["look", "change", "run"] as const).filter((n) => !whyNot(access, n, caps?.fullAccess)) : [];
      return {
        name: d.name,
        os: osName(caps?.platform),
        state: !d.online ? "asleep or offline" : paused ? "paused" : open ? "online" : "closed to agents",
        ...(!d.online && seen.get(d.id) ? { lastSeen: ago(seen.get(d.id)!) } : {}),
        asks: d.how === "ask" ? "asks the person first (once per task)" : "allowed; the person is told after",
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
  use(agent: Agent, on: string, requester: string | null, reason: string, action?: ComputerAction): Computer {
    const { store } = this.hub;
    const node = this.find(agent, on);
    if (!node) throw new ComputerError(`There's no device called "${on}". Your choices: ${this.list(agent).map((d) => d.name).join(", ") || "none"}.`, 404);
    const how = agent.settings.useDevices?.[node.id];
    const owner = node.ownerId ? (store.user(node.ownerId)?.name ?? "its owner") : "its owner";
    if (!how || !node.ownerId) throw new ComputerError(`You can't use ${node.name}. Only ${owner} can allow it, on your Computer page (Use my computers).`, 403);
    if (requester !== node.ownerId) throw new ComputerError(`${node.name} is ${owner}'s own computer, so you can only use it for things ${owner} asked for.`, 403);
    const caps = store.nodeCapabilities(node.id);
    const need = action ? deviceNeeds(action) : null;
    const no = need && whyNot(agent.settings.access ?? "edit", need, caps?.fullAccess);
    if (no) throw new ComputerError(no.replace("{agent}", `@${agent.handle}`).replace("{device}", node.name), 403);
    // a device that can't answer says so now, before anyone is asked about it
    if (!this.hub.isNodeOnline(node.id)) {
      const last = store.nodes(agent.workspaceId).find((n) => n.id === node.id)?.lastSeen;
      throw new ComputerError(`${node.name} is asleep or offline${last ? ` (last seen ${ago(last)})` : ""}. Try again later, or use another device (devices_list).`, 503);
    }
    if (this.hub.isNodePaused(node.id)) throw new ComputerError(`${node.name} is paused at the device, so agents can't use it. Only ${owner}, at ${node.name}, can resume it; tell them how in one line. ${PAUSED_HOW}.`, 423);
    if (caps?.screen.off) throw new ComputerError(`${node.name}'s screen is off for agents. That's a Bubble AI setting, not the computer sleeping: waking it won't help, and nobody else can turn it on from here. Only ${owner}, at ${node.name}, can; tell them how in one line. ${SCREEN_OFF_HOW}.`, 409);
    let screen = store.computersOnNode(node.id).find((c) => c.kind === "device");
    if (!screen) screen = store.createComputer({ workspaceId: agent.workspaceId, name: node.name, kind: "device", nodeId: node.id, config: {}, status: "ready" });
    if (how === "ask" && (this.grants.get(`${agent.id}:${node.id}`) ?? 0) < Date.now()) {
      this.ask(agent, node, screen, reason);
      throw new ComputerError(`Asked ${owner} whether you can use ${node.name} for this. The card already asks them, so end your turn now without a reply; you'll get a message once they answer.`, 409);
    }
    return screen;
  }

  private ask(agent: Agent, node: { id: string; name: string; ownerId: string | null }, screen: Computer, reason: string) {
    const { store } = this.hub;
    // one card at a time for the same thing
    const open = store.approvals(agent.workspaceId, "pending").find((a) => a.agentId === agent.id && a.device?.nodeId === node.id);
    if (open) return;
    const where = this.hub.whereIs(agent.id);
    if (!where) throw new ComputerError("nobody to ask: this workspace has no owner", 409);
    const device = { nodeId: node.id, deviceName: node.name, ownerId: node.ownerId!, code: this.hub.computers.codeKind(screen) };
    const approval = store.createApproval({ workspaceId: agent.workspaceId, agentId: agent.id, ...where, summary: `Use your ${node.name}?`, details: reason.trim().slice(0, 2000), device });
    this.hub.postMessage({ ...where, author: { kind: "agent", id: agent.id }, body: `Can I use your ${node.name}? ${reason.trim()}`.trim(), parts: [{ type: "approval", approvalId: approval.id }], route: false });
  }

  /**
   * Its owner answered. A yes lets the agent use it for this task (and, for a screen with a code,
   * opens it for the agent with that code meanwhile); the agent is told either way.
   */
  async decide(a: Approval, approve: boolean, code: string | undefined): Promise<string> {
    const d = a.device!;
    const key = `${a.agentId}:${d.nodeId}`;
    if (!approve) {
      this.grants.delete(key);
      return `Don't use ${d.deviceName} for this.`;
    }
    const until = Date.now() + TASK_GRANT_MS;
    const screen = this.hub.store.computersOnNode(d.nodeId).find((c) => c.kind === "device");
    if (screen && this.hub.computers.codeKind(screen)) await this.hub.computers.unlockScreen(screen, `agent:${a.agentId}`, code, until);
    this.grants.set(key, until);
    return `Go ahead: you can use ${d.deviceName} for this task (pass its name to computer_switch).`;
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
  /** look: list, search and read files (and its screen); change: write and edit files; run: commands */
  can: ("look" | "change" | "run")[];
  youRunHere?: boolean;
}

/**
 * What an action on a person's device needs, beyond being allowed to use the device at all. The
 * agent's own access level (Permissions on its page) decides, the same knob as on its own device:
 * Read only looks (lists, searches and reads files), Can edit files also writes and edits them, and
 * Full access also runs commands, only where someone at the device allowed full access too
 * (`--allow-full-access`), as for agents that run there. Its screen is unchanged: null.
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
  if (need === "change" && access === "read-only") return "{agent} is Read only, so it can search and read files on {device} but not change them. A person can change that on its page (Permissions).";
  if (need === "run" && access !== "full") return `Running commands on {device} needs Full access; {agent} has ${level}. A person can change that on its page (Permissions).`;
  if (need === "run" && fullAccessAtDevice === false) return "{device} doesn't take commands: full access is off at the device. Someone at {device} can allow it with `bubble-ai node start --allow-full-access`.";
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
