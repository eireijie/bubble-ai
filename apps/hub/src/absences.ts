import { now } from "./auth.ts";
import { ago } from "./device-use.ts";
import type { Hub } from "./hub.ts";

/**
 * Devices that go away. Most are back in a moment (the Wi-Fi, a restart, a lid closed on the way to a
 * meeting), and nobody needs to hear of that. When one stays away that agents needed or were at work on, its
 * owner hears so once, and once more when it's back. It's kept in the database, so a restart of the hub
 * neither forgets it nor says it again.
 *
 * What it was working on stays its own, however long it's away: it may have done it already, or still be at
 * it when it's back, and the same work given out again could send an email twice. A person can stop it.
 */

/** How long a device may be away before that counts. */
export const AWAY_MS = 10 * 60_000;
/** How long it has to stay before it counts as back: a sleeping Mac wakes for a moment now and then. */
export const BACK_MS = 2 * 60_000;
/** A wait that ends this much too late: the hub's own computer slept, and the device couldn't call in either. */
const SLEPT_MS = 30_000;

interface Absence {
  since: string;
  /** it said goodbye: Bubble AI was quit there, or the computer was shut down */
  quit: 0 | 1;
  /** an agent that needed it meanwhile */
  needed_by: string | null;
  /** its owner heard */
  told_at: string | null;
}

export class Absences {
  /** both shorter in tests */
  awayMs = AWAY_MS;
  backMs = BACK_MS;
  /** by device: until its being away, or back, counts */
  private timers = new Map<string, NodeJS.Timeout>();

  constructor(private hub: Hub) {}

  shutdown() {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }

  private get db() {
    return this.hub.store.db;
  }

  private row(nodeId: string): Absence | undefined {
    return this.db.prepare("SELECT since, quit, needed_by, told_at FROM device_absences WHERE node_id = ?").get(nodeId) as Absence | undefined;
  }

  private after(nodeId: string, ms: number, then: () => void) {
    clearTimeout(this.timers.get(nodeId));
    const due = Date.now() + ms;
    const t = setTimeout(() => {
      if (Date.now() - due > SLEPT_MS) return this.after(nodeId, ms, then);
      this.timers.delete(nodeId);
      then();
    }, ms);
    t.unref?.();
    this.timers.set(nodeId, t);
  }

  /** Its connection closed. `quit`: it said goodbye first. */
  gone(nodeId: string, quit: boolean) {
    // away again before it was back to stay: the same absence, which its owner knows of
    if (this.row(nodeId)?.told_at) this.db.prepare("UPDATE device_absences SET quit = ? WHERE node_id = ?").run(quit ? 1 : 0, nodeId);
    else this.db.prepare("INSERT OR REPLACE INTO device_absences (node_id, since, quit) VALUES (?, ?, ?)").run(nodeId, now(), quit ? 1 : 0);
    this.after(nodeId, this.awayMs, () => this.counts(nodeId));
  }

  /** The hub just started and it hasn't called in. It may be on its way, so it gets the whole time from here. */
  missing(nodeId: string) {
    this.db.prepare("INSERT OR IGNORE INTO device_absences (node_id, since) SELECT id, COALESCE(last_seen, ?) FROM nodes WHERE id = ?").run(now(), nodeId);
    this.after(nodeId, this.awayMs, () => this.counts(nodeId));
  }

  /** It's connected again. */
  back(nodeId: string) {
    clearTimeout(this.timers.get(nodeId));
    this.timers.delete(nodeId);
    if (!this.row(nodeId)?.told_at) return this.forget(nodeId);
    this.after(nodeId, this.backMs, () => {
      const node = this.hub.store.node(nodeId);
      if (!node || !this.hub.isNodeOnline(nodeId)) return;
      this.forget(nodeId);
      this.alert(node, `${node.name} is back online`, "It's connected again.");
    });
  }

  /** It was removed, or its code was taken back: whoever did that knows. */
  forget(nodeId: string) {
    clearTimeout(this.timers.get(nodeId));
    this.timers.delete(nodeId);
    this.db.prepare("DELETE FROM device_absences WHERE node_id = ?").run(nodeId);
  }

  /** It has been away for so long that its owner should hear. */
  private counts(nodeId: string) {
    if (!this.hub.store.node(nodeId) || this.hub.isNodeOnline(nodeId)) return;
    const agents = this.hub.agentsAtWorkOn(nodeId);
    if (agents.length) this.tell(nodeId, `${agents.join(" and ")} ${agents.length === 1 ? "was" : "were"} working there.`);
    else this.tellNeeded(nodeId);
  }

  /**
   * An agent couldn't use it. Its owner hears that once it has been away for a while, or now if it has
   * been; not for something an agent only looked at by itself. Says who knows, for the agent to pass on.
   */
  needed(nodeId: string, agentId: string): string {
    if (!this.hub.currentRun(agentId)?.kind) this.db.prepare("UPDATE device_absences SET needed_by = COALESCE(needed_by, ?) WHERE node_id = ?").run(agentId, nodeId);
    if (!this.timers.has(nodeId) && !this.hub.isNodeArriving(nodeId)) this.tellNeeded(nodeId);
    if (!this.row(nodeId)?.told_at) return "";
    const ownerId = this.hub.store.node(nodeId)?.ownerId;
    return ` ${(ownerId && this.hub.store.user(ownerId)?.name) || "Its owner"} has been told.`;
  }

  /** "went offline 35 min ago", for whoever needs it. */
  when(nodeId: string): string {
    const since = this.row(nodeId)?.since ?? this.hub.store.nodeLastSeen(nodeId);
    return since ? `went offline ${ago(since)}` : "isn't connected";
  }

  private tellNeeded(nodeId: string) {
    const by = this.row(nodeId)?.needed_by;
    if (by) this.tell(nodeId, `${this.hub.store.agent(by)?.name ?? "An agent"} needs it.`);
  }

  private tell(nodeId: string, why: string) {
    const row = this.row(nodeId);
    const node = this.hub.store.node(nodeId);
    // whoever quit or paused it knows
    if (!row || row.told_at || row.quit || !node?.ownerId || this.hub.isNodePaused(nodeId)) return;
    this.db.prepare("UPDATE device_absences SET told_at = ? WHERE node_id = ?").run(now(), nodeId);
    this.alert(node, `${node.name} is offline`, `${why} It went offline ${ago(row.since)}.`);
  }

  private alert(node: NonNullable<ReturnType<Hub["store"]["node"]>>, title: string, body: string) {
    const on = this.hub.store.computersOnNode(node.id);
    const computer = on.find((c) => c.kind === "device") ?? on[0];
    if (computer) this.hub.computers.log(computer, { kind: "user", id: "system" }, `${title}. ${body}`);
    void this.hub.apns.sendTo(node.workspaceId, node.ownerId!, { aps: { alert: { title, body } }, wisp: { kind: "computer", category: "help", ...(computer ? { computerId: computer.id } : {}) } }).catch(() => {});
    void this.hub.push.notify(node.workspaceId, [node.ownerId!], { title, body, tag: `offline-${node.id}`, url: `/#/computers/d/${node.id}` }).catch(() => {});
  }
}
