import crypto from "node:crypto";
import type { Agent } from "@bubble-ai/core";
import type { Hub } from "./hub.ts";
import { screenVerdict, type RunsOn } from "./screen-content.ts";

/** Said in the status of a request that couldn't go on in the app's session. */
export const STARTED_FRESH = "Starting fresh, so what it saw on screen isn't sent to this model.";

interface Row {
  base: string;
  stamp: string;
  seen_json: string;
}
/** A chat reply, as far as its app's session goes: one per agent, chat and thread. */
interface Reply {
  agentId: string;
  channelId: string;
  threadId: string | null;
}

/**
 * Whose screen the session an app keeps for a chat has been shown. An app sends its whole session with
 * every message, so when an agent goes from a model on its person's computer to one that isn't, going
 * on in that session would send everything it saw. For someone who keeps their screen on their own
 * computers it starts a new one instead, with the conversation so far as that model may read it. A
 * session that was never shown a screen is left alone.
 */
export class ScreenSessions {
  constructor(private hub: Hub) {}

  /** What's noted about one of its sessions, or (no `base`) about the one it was last in. */
  private row(r: Reply, base?: string): Row | undefined {
    const one = base === undefined ? "ORDER BY used_at DESC, rowid DESC LIMIT 1" : "AND base = ?";
    return this.hub.store.db.prepare(`SELECT base, stamp, seen_json FROM screen_sessions WHERE agent_id = ? AND channel_id = ? AND thread_id = ? ${one}`).get(r.agentId, r.channelId, r.threadId ?? "", ...(base === undefined ? [] : [base])) as Row | undefined;
  }

  private keep(r: Reply, base: string, stamp: string, seen: string[]) {
    this.hub.store.db
      .prepare(
        `INSERT INTO screen_sessions (agent_id, channel_id, thread_id, base, stamp, seen_json, used_at) VALUES (@a, @c, @t, @base, @stamp, @seen, (SELECT COALESCE(MAX(used_at), 0) + 1 FROM screen_sessions WHERE agent_id = @a AND channel_id = @c AND thread_id = @t))
         ON CONFLICT (agent_id, channel_id, thread_id, base) DO UPDATE SET stamp = excluded.stamp, seen_json = excluded.seen_json, used_at = excluded.used_at`,
      )
      .run({ a: r.agentId, c: r.channelId, t: r.threadId ?? "", base, stamp, seen: JSON.stringify(seen) });
  }

  /**
   * The session a reply goes on in, by the name its device knows it by (`conversation`: the one it
   * would have), when it's about to be sent to run on `on` with the screens of `shown` in it. `fresh`:
   * the one it had saw a screen this model may not be sent, so this starts another.
   *
   * Each device, app and chat has a session of its own, and one left behind is still there to go back to,
   * so what each has seen is noted apart.
   */
  next(reply: Reply, agent: Agent, on: RunsOn, conversation: string | undefined, shown: string[]): { conversation?: string; fresh: boolean } {
    const base = [on.nodeId, on.harness, conversation ?? ""].join(" ");
    const kept = this.row(reply, base);
    let seen = kept ? (JSON.parse(kept.seen_json) as string[]) : [];
    let stamp = kept?.stamp ?? "";
    const fresh = seen.some((userId) => !screenVerdict(this.hub, userId, agent, on).ok);
    if (fresh) {
      stamp = crypto.randomBytes(4).toString("hex");
      seen = [];
    }
    seen = [...new Set([...seen, ...shown])];
    this.keep(reply, base, stamp, seen);
    const name = stamp ? `${conversation ?? "chat"}~${stamp}`.slice(-64) : conversation;
    return { ...(name ? { conversation: name } : {}), fresh };
  }

  /** The session a message there would go on in, with nothing noted; null when it would start another. */
  now(reply: Reply, agent: Agent, on: RunsOn, conversation: string | undefined): { conversation?: string } | null {
    const kept = this.row(reply, [on.nodeId, on.harness, conversation ?? ""].join(" "));
    if (kept && (JSON.parse(kept.seen_json) as string[]).some((userId) => !screenVerdict(this.hub, userId, agent, on).ok)) return null;
    const name = kept?.stamp ? `${conversation ?? "chat"}~${kept.stamp}`.slice(-64) : conversation;
    return name ? { conversation: name } : {};
  }

  /** The agent was shown this person's screen while it works on a reply: it read it back, or opened its picture. */
  saw(reply: (Reply & { kind?: string | null }) | undefined, userId: string) {
    if (!reply || reply.kind) return; // a check starts a session of its own every time
    const kept = this.row(reply);
    const seen = kept ? (JSON.parse(kept.seen_json) as string[]) : [];
    if (kept && !seen.includes(userId)) this.keep(reply, kept.base, kept.stamp, [...seen, userId]);
  }
}
