/**
 * What one person's widgets show: their agents and what each is doing, what's waiting on them, and
 * their custom widgets. Nothing here is more than the app already shows that person, and it is
 * narrower in one way: an owner's widgets leave out other people's private chats, since a Lock
 * Screen is no place for them.
 */
import {
  SNAPSHOT_AGENTS,
  SNAPSHOT_NEEDS,
  defaultAppearance,
  widgetLook,
  type Approval,
  type Channel,
  type WidgetAgent,
  type WidgetChoice,
  type WidgetNeed,
  type WidgetSnapshot,
} from "@bubble-ai/core";
import { holdsSecret } from "./connectors.ts";
import type { Hub } from "./hub.ts";
import { HIDDEN } from "./redact.ts";
import type { WidgetSignIn } from "./widgets.ts";

const NAME_MAX = 40;
const LINE_MAX = 60;
const TEXT_MAX = 120;
const LABEL_MAX = 40;
/** A question older than this has stopped waiting. */
const QUESTION_MS = 7 * 86_400_000;

/**
 * Words that make answering more than small talk: money, anything sent or posted outside, deleting,
 * accounts and code, and asking for a go-ahead. A question with one of these is answered in the app.
 */
const NEEDS_THE_APP =
  /[$€£¥₹]|\b(pay|pays|paying|paid|payment|buy|buys|buying|bought|purchase\w*|order|orders|ordering|spend\w*|subscri\w*|unsubscri\w*|charge\w*|invoice\w*|refund\w*|transfer\w*|book|books|booking|donat\w*|checkout|card|money|price|cost|costs|send\w*|sent|e-?mail\w*|mail\w*|messag\w*|text|call|calling|post\w*|publish\w*|shar(e|es|ed|ing)|reply|replies|respond\w*|submit\w*|invit\w*|apply|applies|rsvp|delet\w*|remov\w*|eras\w*|cancel\w*|drop|overwrit\w*|reset|sign(ing)? ?(up|in|off)|log(ging)? ?in|regist\w*|password|install\w*|run|running|deploy\w*|merg\w*|push\w*|releas\w*|ship|approv\w*|confirm\w*|go ahead|proceed\w*|allow\w*|authori[sz]\w*|permission|accept\w*|agree\w*|should i|shall i|can i|may i|want me|like me to|let me)\b/i;
/** The words above are English: anything written otherwise can't be judged here. */
const NOT_PLAIN_LATIN = /(?![a-zA-Z])\p{L}/u;

/** Text for a widget: secrets hidden, markdown marks dropped, one line, cut to fit. */
export function widgetText(hub: Hub, workspaceId: string, raw: string, max: number): { text: string; whole: boolean } {
  const redacted = hub.redact(workspaceId, raw);
  const safe = holdsSecret(redacted) ? HIDDEN : redacted;
  const flat = safe
    .replace(/```[\s\S]*?```/g, "[code]")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\*\*|__|`|^#+\s*/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  return { text: flat.length > max ? `${flat.slice(0, max - 1)}…` : flat, whole: flat.length <= max && safe === raw };
}

/** One person looking at one workspace, with the chats they're in. */
export interface View extends WidgetSignIn {
  memberOf: Set<string>;
}

export function viewOf(hub: Hub, who: WidgetSignIn): View {
  return { ...who, memberOf: hub.store.memberOf({ kind: "user", id: who.userId }) };
}

/** The API's rule (api.ts channelVisible): a DM or private channel is for its members and owners. */
export function canSeeChannel(view: View, ch: Channel | undefined): boolean {
  return !!ch && ch.workspaceId === view.workspaceId && (!(ch.kind === "dm" || ch.private) || view.memberOf.has(ch.id) || view.role === "owner");
}

/** Theirs to have on a Lock Screen: a chat they're in, or one open to everyone. */
export function ownChannel(view: View, ch: Channel | undefined): boolean {
  return !!ch && ch.workspaceId === view.workspaceId && (!(ch.kind === "dm" || ch.private) || view.memberOf.has(ch.id));
}

/**
 * A pending card as this person's widget shows it, or null when it isn't theirs to answer. Who may
 * answer follows POST /api/approvals/:id/decide; an answered one still resolves, so a late tap gets
 * "already answered" rather than "gone".
 *
 * Only a plain card's "no" can be answered from a widget. Every approval_request is for something
 * sensitive or hard to undo and carries nothing that says otherwise, so the OK takes the app.
 */
export function approvalNeed(hub: Hub, view: View, a: Approval): WidgetNeed | null {
  if (view.role === "guest" || a.workspaceId !== view.workspaceId) return null;
  const ch = hub.store.channel(a.channelId);
  if (!canSeeChannel(view, ch)) return null;
  // these belong to one person, or to owners
  const named = a.login?.ownerId ?? a.device?.ownerId ?? a.move?.ownerId ?? a.fullAccess?.ownerId;
  if (named !== undefined && named !== view.userId) return null;
  const ownersOnly = !!(a.apple || a.storage || a.mods || a.mod);
  if (ownersOnly && view.role !== "owner") return null;
  const special = named !== undefined || ownersOnly || !!a.flow;
  // an owner can see other people's DMs, but their cards there aren't what's waiting on the owner
  if (named === undefined && !ownersOnly && !ownChannel(view, ch)) return null;
  return {
    id: a.id,
    kind: "approval",
    agentId: a.agentId,
    text: widgetText(hub, a.workspaceId, a.summary, TEXT_MAX).text,
    choices: [
      { id: "approve", label: "Approve", openInApp: true },
      { id: "deny", label: "Deny", openInApp: special },
    ],
    openInApp: true,
    channelId: a.channelId,
    ...(a.threadId ? { threadId: a.threadId } : {}),
    createdAt: a.createdAt,
  };
}

/** An agent's question with quick answers, still the last thing said in this person's DM with it. */
export function openQuestion(hub: Hub, view: View, ch: Channel): WidgetNeed | null {
  if (view.role === "guest" || ch.workspaceId !== view.workspaceId || ch.kind !== "dm" || ch.archivedAt || !view.memberOf.has(ch.id)) return null;
  const last = hub.store.db.prepare("SELECT id FROM messages WHERE channel_id = ? AND thread_id IS NULL AND deleted_at IS NULL ORDER BY created_at DESC, rowid DESC LIMIT 1").get(ch.id) as { id: string } | undefined;
  const m = last && hub.store.message(last.id);
  if (!m || m.author.kind !== "agent" || !hub.store.agent(m.author.id) || Date.now() - Date.parse(m.createdAt) > QUESTION_MS) return null;
  const part = m.parts.find((p) => p.type === "checkback");
  if (part?.type !== "checkback" || !part.replies.length) return null;
  const q = widgetText(hub, view.workspaceId, m.body, TEXT_MAX);
  const replies = part.replies.map((r) => ({ raw: r, ...widgetText(hub, view.workspaceId, r, LABEL_MAX) }));
  const said = [m.body, ...part.replies].join(" ");
  // half a question, a cut answer, or words that would act as a command or call another agent
  const app = !q.whole || NEEDS_THE_APP.test(said) || NOT_PLAIN_LATIN.test(said) || replies.some((r) => !r.whole || r.text !== r.raw || /^\/|@/.test(r.raw));
  const choices: WidgetChoice[] = replies.map((r, i) => ({ id: String(i), label: r.text, openInApp: app }));
  return { id: m.id, kind: "question", agentId: m.author.id, text: q.text, choices, openInApp: app, channelId: ch.id, createdAt: m.createdAt };
}

/** Everything waiting on this person, newest first. */
export function needsOf(hub: Hub, view: View): WidgetNeed[] {
  if (view.role === "guest") return [];
  const { store } = hub;
  const out: WidgetNeed[] = [];
  for (const a of store.approvals(view.workspaceId, "pending")) {
    const n = approvalNeed(hub, view, a);
    if (n) out.push(n);
  }
  for (const c of store.computers(view.workspaceId)) {
    if (!c.help || !hub.computers.canSee(c, view.userId) || !ownChannel(view, store.channel(c.help.channelId))) continue;
    out.push({ id: c.id, kind: "help", agentId: c.help.agentId, text: widgetText(hub, view.workspaceId, c.help.request, TEXT_MAX).text, choices: [], openInApp: true, channelId: c.help.channelId, ...(c.help.threadId ? { threadId: c.help.threadId } : {}), createdAt: c.help.at });
  }
  for (const ch of store.channels(view.workspaceId)) {
    if (ch.kind !== "dm" || !view.memberOf.has(ch.id)) continue;
    const q = openQuestion(hub, view, ch);
    if (q) out.push(q);
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
}

/** Steps that say nothing on their own: what was asked says more. */
const VAGUE = new Set(["Thinking", "Writing a reply", "Using a tool"]);
const RANK = { waiting: 0, working: 1, idle: 2 } as const;

function agentsOf(hub: Hub, view: View, needs: WidgetNeed[]): WidgetAgent[] {
  const { store, sessions } = hub;
  const ws = view.workspaceId;
  const guest = view.role === "guest";
  const waiting = new Map<string, WidgetNeed>();
  for (const n of needs) if (!waiting.has(n.agentId)) waiting.set(n.agentId, n);
  // the latest working session of each agent, in the person's own chats; guests get none, as in the app
  const busyIn = new Map<string, ReturnType<typeof sessions.rows>[number]>();
  const seen = new Map<string, boolean>();
  const own = (channelId: string) => {
    let v = seen.get(channelId);
    if (v === undefined) seen.set(channelId, (v = ownChannel(view, store.channel(channelId))));
    return v;
  };
  if (!guest) for (const r of sessions.sort(sessions.rows(ws).filter((r) => r.state === "working" && own(r.channelId)))) if (!busyIn.has(r.agentId)) busyIn.set(r.agentId, r);
  const dms = guest ? [] : store.channels(ws).filter((c) => c.kind === "dm" && view.memberOf.has(c.id)).map((c) => c.id);
  const dmOf = new Map(Object.entries(store.agentMemberIds(dms)).flatMap(([channelId, ids]) => ids.map((agentId) => [agentId, channelId] as const)));

  return store.agents(ws).map((a): WidgetAgent => {
    const need = waiting.get(a.id);
    const state = need ? "waiting" : hub.agentStatus(a) === "busy" ? "working" : "idle";
    const agent: WidgetAgent = { id: a.id, name: widgetText(hub, ws, a.name, NAME_MAX).text, look: widgetLook(a.settings.appearance ?? defaultAppearance(a.handle)), state };
    const channelId = dmOf.get(a.id);
    if (channelId) agent.channelId = channelId;
    if (need) Object.assign(agent, { line: widgetText(hub, ws, need.text, LINE_MAX).text, since: need.createdAt });
    const row = state === "working" ? busyIn.get(a.id) : undefined;
    const s = row && sessions.view(ws, row);
    if (s) {
      const said = (s.step && !VAGUE.has(s.step) ? s.step : null) ?? (s.asked || s.step);
      if (said) agent.line = widgetText(hub, ws, said, LINE_MAX).text;
      agent.since = s.startedAt;
    }
    return agent;
  }).sort((x, y) => RANK[x.state] - RANK[y.state] || x.name.localeCompare(y.name) || x.id.localeCompare(y.id));
}

export function widgetSnapshot(hub: Hub, who: WidgetSignIn): WidgetSnapshot {
  const view = viewOf(hub, who);
  const needs = needsOf(hub, view);
  const agents = agentsOf(hub, view, needs);
  const count = (s: WidgetAgent["state"]) => agents.filter((a) => a.state === s).length;
  const here = new Set(agents.map((a) => a.id));
  const widgets =
    view.role === "guest"
      ? []
      : hub.widgets
          .list(view.workspaceId, view.userId, { shown: true })
          .filter((w) => here.has(w.agentId))
          .map((w) => {
            // hidden again on the way out: a value saved before it became a secret doesn't show
            const { channelId, ...rest } = hub.vaultItems.redactor(view.workspaceId).deep(w);
            return channelId && canSeeChannel(view, hub.store.channel(channelId)) ? { ...rest, channelId } : rest;
          });
  return {
    v: 1,
    agents: agents.slice(0, SNAPSHOT_AGENTS),
    counts: { working: count("working"), waiting: count("waiting"), idle: count("idle"), needsYou: needs.length },
    needsYou: needs.slice(0, SNAPSHOT_NEEDS),
    widgets,
  };
}
