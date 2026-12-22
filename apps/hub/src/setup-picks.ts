import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { APPLE_APP_INFO, APPLE_APPS, CONNECTOR_CATALOG, type Agent, type CatalogConnector, type ConnectSuggestion, type MessagePart } from "@bubble-ai/core";
import type { Caller } from "./api.ts";
import { COMPOSIO_APPS, COMPOSIO_NAMES } from "./composio-apps.ts";
import type { Hub } from "./hub.ts";

/**
 * "Make it yours", then the agent picks the apps (2026-11-27, round 7). The first run sends what the
 * person picked and wrote about themselves to the agent as their first message (POST
 * /api/agents/:id/setup-picks). The agent answers in its own words and suggests apps to connect with
 * connect_suggest (POST /api/connect-suggest), which puts a card under its reply with a one-tap
 * Connect on each. Composio is in every suggestion. When the agent can't answer (no device, not
 * signed in, the run fails) or answers without suggesting any, Bubble AI's own short list goes
 * instead, so the person always gets one.
 */

/** At most this many apps in one suggestion, besides the always-recommended ones. */
export const SUGGEST_MAX = 10;

/** The catalog apps that connect with one tap (their own sign-in page): the ones an agent can suggest. */
export const suggestable = (): CatalogConnector[] => CONNECTOR_CATALOG.filter((c) => c.signIn);

/** The apps in every suggestion (Composio). */
const alwaysRecommended = () => CONNECTOR_CATALOG.filter((c) => c.signIn && c.recommended);

/**
 * A suggestion as the card shows it: the always-recommended ones first with their own line, then
 * what was asked for, each once, only apps that connect with one tap. Unknown ids are left out.
 */
/** A Mac's Apple apps, as an agent suggests them ("apple-calendar"): added on the Mac, no sign-in. */
export const APPLE_SUGGEST = APPLE_APPS.filter((a) => APPLE_APP_INFO[a].where === "mac").map((a) => ({ id: `apple-${a}`, name: APPLE_APP_INFO[a].name, words: APPLE_APP_INFO[a].words }));

/** An app reached through Composio, as an agent suggests it: "composio:" and Composio's toolkit slug. */
export const COMPOSIO_PREFIX = "composio:";
const composioSlug = (id: string) => (id.startsWith(COMPOSIO_PREFIX) ? id.slice(COMPOSIO_PREFIX.length) : null);
const titleCase = (slug: string) => slug.replace(/_/g, " ").replace(/\b\w/g, (x) => x.toUpperCase());

/**
 * Set up from a Mac, the person already chose its Apple apps on the Apple apps page, so the card
 * after their introduction never asks again: no Apple app, and no other app for a job an added one
 * does (their Calendar is their calendar). Empty when the setup wasn't on a Mac.
 */
export function chosenOnMac(hub: Hub, agent: Agent): { skip: string[]; added: string[] } {
  if (!agent.settings.setup?.picks?.mac) return { skip: [], added: [] };
  const ws = agent.workspaceId;
  const levels = hub.apple.on(ws) ? hub.apple.settings(ws).levels : null;
  const added = APPLE_SUGGEST.filter((a) => levels && levels[a.id.slice("apple-".length) as keyof typeof levels] > 0);
  return { skip: [...APPLE_SUGGEST.map((a) => a.id), ...added.flatMap((a) => sameJob(a.id))], added: added.map((a) => a.name) };
}

export function suggestion(wanted: { id: string; name?: string; why?: string }[], opts: { mac?: boolean; skip?: readonly string[] } = {}): { apps: ConnectSuggestion[]; unknown: string[] } {
  const always = alwaysRecommended();
  const apps: ConnectSuggestion[] = always.map((c) => ({ id: c.id, name: c.name, why: c.recommended!, recommended: true }));
  const unknown: string[] = [];
  const reason = (w: { why?: string }, fallback: string) => (w.why?.trim() || fallback).replace(/\s+/g, " ").slice(0, 140);
  for (const w of wanted) {
    const id = w.id.trim().toLowerCase();
    // already answered during setup (a Mac's apps): left out, not an error
    if (opts.skip?.includes(id)) continue;
    // any of Composio's apps: shown by its own name, connected inside Composio
    const slug = composioSlug(id);
    if (slug !== null) {
      // only apps Composio really has: a made-up one would be a Connect that goes nowhere
      if (!COMPOSIO_APPS.has(slug)) {
        unknown.push(w.id);
        continue;
      }
      // the same app as a one-tap one: that one instead
      const own = suggestable().find((x) => x.id === slug && !x.recommended);
      if (own) {
        if (!apps.some((a) => a.id === own.id) && apps.length - always.length < SUGGEST_MAX) apps.push({ id: own.id, name: own.name, why: reason(w, own.description) });
        continue;
      }
      if (apps.some((a) => a.id === id)) continue;
      if (apps.length - always.length >= SUGGEST_MAX) break;
      const name = (COMPOSIO_NAMES[slug] ?? (w.name?.trim() || titleCase(slug))).replace(/\s+/g, " ").slice(0, 40);
      apps.push({ id, name, why: reason(w, `${name}, through Composio.`), via: "composio" });
      continue;
    }
    const c = suggestable().find((x) => x.id === id) ?? (opts.mac ? APPLE_SUGGEST.find((x) => x.id === id) : undefined);
    // a Composio app named without its "composio:" ("shopify"): that app
    if (!c && COMPOSIO_APPS.has(id)) {
      const more = suggestion([{ ...w, id: `${COMPOSIO_PREFIX}${id}` }], opts).apps.find((a) => !a.recommended);
      if (more && !apps.some((a) => a.id === more.id) && apps.length - always.length < SUGGEST_MAX) apps.push(more);
      continue;
    }
    if (!c) {
      unknown.push(w.id);
      continue;
    }
    if (apps.some((a) => a.id === c.id || SAME_JOB.some((p) => p.includes(c.id) && p.includes(a.id)))) continue;
    if (apps.length - always.length >= SUGGEST_MAX) break;
    apps.push({ id: c.id, name: c.name, why: reason(w, "description" in c ? c.description : c.words) });
  }
  return { apps, unknown };
}

/**
 * Bubble AI's own suggestion when the agent gives none: the apps that usually help with each pick
 * (the Make it yours ids), with a plain line on each. A fallback only; the agent's own choice wins.
 */
const FALLBACK: Record<string, { id: string; why: string }[]> = {
  days: [{ id: "gcal", why: "So I can see your day and spot clashes." }],
  msgs: [
    { id: "gmail", why: "So I can tell you which emails need you." },
    { id: "slack", why: "So I can catch messages that need a reply." },
  ],
  people: [{ id: "gcal", why: "So I can remember birthdays and plans with people." }],
  plans: [
    { id: "gcal", why: "So I can plan around what's already booked." },
    { id: "gmail", why: "So I can find bookings and confirmations." },
  ],
  money: [{ id: "gmail", why: "So I can spot bills and due dates." }],
  health: [{ id: "gcal", why: "So I can fit workouts and sleep around your day." }],
  business: [
    { id: "gmail", why: "So I can tell you which customers wrote in." },
    { id: "stripe", why: "So I can keep an eye on payments and orders." },
    { id: "slack", why: "So I can follow what your team is saying." },
  ],
  learn: [
    { id: "notion", why: "So I can keep what you're learning in your notes." },
    { id: "github", why: "So I can follow the things you're building." },
  ],
};

/** The everyday apps nearly everyone has: a short list is topped up with these. */
export const EVERYDAY = (mac: boolean): { id: string; why: string }[] => [
  ...(mac ? [{ id: "apple-calendar", why: "So I can see your day and spot clashes." }, { id: "apple-reminders", why: "So I can keep track of what's due." }] : [{ id: "gcal", why: "So I can see your day and spot clashes." }]),
  { id: "gmail", why: "So I can tell you which emails need you." },
  { id: "gdrive", why: "So I can find your files and docs." },
  { id: "composio:googlesheets", why: "So I can keep your lists and numbers in one place." },
  ...(mac ? [{ id: "apple-messages", why: "So I can help you keep up with texts." }] : []),
];

/** A suggestion this short gets the everyday apps added after the agent's own picks. */
export const SUGGEST_MIN = 5;

/** Same job, different app: only one of each pair goes on a card (the first one picked). */
const SAME_JOB = [["apple-calendar", "gcal"], ["apple-reminders", "composio:googletasks"]];

const sameJob = (id: string) => SAME_JOB.find((p) => p.includes(id)) ?? [id];

/** The agent's picks, then the everyday apps until there are SUGGEST_MIN, never two for the same job. */
export function toppedUp(apps: ConnectSuggestion[], mac: boolean, skip: readonly string[] = []): ConnectSuggestion[] {
  const own = apps.filter((a) => !a.recommended).length;
  if (own >= SUGGEST_MIN) return apps;
  const extra = EVERYDAY(mac).filter((e) => !skip.includes(e.id) && !apps.some((a) => sameJob(e.id).includes(a.id)));
  return suggestion([...apps.filter((a) => !a.recommended), ...extra.slice(0, SUGGEST_MIN - own)], { mac, skip }).apps;
}

export function fallbackSuggestion(goals: readonly string[], mac = false, skip: readonly string[] = []): ConnectSuggestion[] {
  return toppedUp(suggestion(goals.flatMap((g) => FALLBACK[g] ?? []), { mac, skip }).apps, mac, skip);
}

/** Bubble AI's list for the setup's picks: the Mac's apps were already chosen on their own page. */
const picksFallback = (hub: Hub, agent: Agent, goals: readonly string[]) => fallbackSuggestion(goals, false, chosenOnMac(hub, agent).skip);

export const FALLBACK_TEXT = "Thanks, that helps! Here's what I'd connect for that. Tap Connect on any of them, or skip them for now and tell me what to start on.";

/** The setup's picks message, while it's waiting on an answer. */
const waiting = (agent: Agent | undefined, triggerMessageId: string | null | undefined) => {
  const p = agent?.settings.setup?.picks;
  return p && !p.answered && triggerMessageId && p.messageId === triggerMessageId ? p : null;
};

function markAnswered(hub: Hub, agentId: string, backup = false) {
  const s = hub.store.agent(agentId)?.settings.setup;
  if (s?.picks) hub.store.updateAgent(agentId, { settings: { setup: { ...s, picks: { ...s.picks, answered: true, ...(backup ? { backup: true } : {}) } } } });
}

/** Post Bubble AI's own answer to the picks, in the agent's name. */
function postFallback(hub: Hub, agent: Agent, channelId: string, goals: readonly string[]) {
  hub.postMessage({ channelId, author: { kind: "agent", id: agent.id }, body: FALLBACK_TEXT, parts: [{ type: "connect", apps: picksFallback(hub, agent, goals) }], route: false });
  markAnswered(hub, agent.id, true);
}

/**
 * A run ended (hub.finishRun, after Loops has put its cards under the reply). When it was the answer
 * to the picks: a reply with no apps gets Bubble AI's list under it; no reply at all (it failed) gets
 * Bubble AI's whole answer.
 */
export function picksRunEnded(hub: Hub, run: { agentId: string; channelId: string; triggerMessageId: string | null }, replyId: string | null) {
  const { store } = hub;
  const agent = store.agent(run.agentId);
  const p = waiting(agent, run.triggerMessageId);
  if (!agent || !p) return;
  const reply = replyId ? store.message(replyId) : undefined;
  if (!reply || reply.deletedAt) return postFallback(hub, agent, run.channelId, p.goals);
  if (!reply.parts.some((x) => x.type === "connect")) {
    const parts: MessagePart[] = [...reply.parts, { type: "connect", apps: picksFallback(hub, agent, p.goals) }];
    store.db.prepare("UPDATE messages SET parts_json = ? WHERE id = ?").run(JSON.stringify(parts), reply.id);
    hub.broadcast(agent.workspaceId, { type: "message_updated", message: store.withReactions([{ ...reply, parts }])[0] }, hub.audience(reply.channelId));
  }
  markAnswered(hub, agent.id);
}

/** The prompt lines for the reply to the picks: what to do with them. Empty when it isn't that reply. */
export function picksSection(hub: Hub, agent: Agent, triggerMessageId: string | null | undefined, personName: string): string {
  const p = waiting(agent, triggerMessageId);
  if (!p) return "";
  const apps = suggestable().filter((c) => !c.recommended);
  const { added } = chosenOnMac(hub, agent);
  return [
    `## ${personName}'s picks from setup`,
    `${personName}'s message above came from the setup screen: what they'd like help with, and anything they wrote about themselves. That's the goal step: record it with setup_step goal. In this reply, say in a line or two what you'll help with, in your own voice and in the style they picked. Then go through everything they told you (each business, job, goal, hobby and tool they named) and pick every app that would clearly help with one of them: at least one for each thing they named, plus the ones people like them usually use even if they didn't name them. Aim for six to ten, most important first. Don't pick two apps that do the same job (like two calendars) unless they said they use both. Call connect_suggest with them, each with its proper name and a short, friendly reason tied to what they said (under 12 words). If they said very little, pick the everyday ones (email, calendar, files). A card with a one-tap Connect on each shows under your reply, so don't paste links or explain how to connect. Composio is added to every suggestion for you (it brings hundreds more apps with an easy sign-in), so don't list it yourself; you may mention it in a few words. End with one short question about what to start on. Don't ask the other setup questions in this reply.`,
    `Apps that connect with one tap (id: name, what it is): ${apps.map((c) => `${c.id}: ${c.name}`).join("; ")}.`,
    `Any other app works through Composio: use the id composio:<Composio's toolkit slug> and give its name, Composio has over a thousand, for example: ads and marketing: composio:metaads (Meta Ads), composio:googleads (Google Ads), composio:instagram (Instagram), composio:facebook (Facebook), composio:linkedin (LinkedIn), composio:youtube (YouTube), composio:mailchimp (Mailchimp), composio:hubspot (HubSpot), composio:canva (Canva); selling: composio:shopify (Shopify), composio:square (Square), composio:stripe (Stripe); money: composio:quickbooks (QuickBooks), composio:xero (Xero); trading and markets: composio:alpaca (Alpaca), composio:coinbase (Coinbase); data: composio:googlesheets (Google Sheets), composio:airtable (Airtable); messaging: composio:whatsapp (WhatsApp), composio:discord (Discord). Any other app they'd use works the same way, by its Composio slug; only real Composio apps show, so if one isn't there, connect_suggest tells you and you can pick another. Use a one-tap app above when one fits; reach for Composio ones when what they named isn't there.`,
    p.mac
      ? `${personName} already chose their Mac's own apps (Messages, Calendar, Reminders, Contacts) on the setup screen${added.length ? `: ${added.join(", ")} ${added.length === 1 ? "is" : "are"} added for you` : " and left them off"}. Don't suggest them again${added.length ? ", or another app for the same job (another calendar or to-do list) unless they said they use one" : ""}.`
      : "",
  ]
    .filter(Boolean)
    .join("\n");
}

interface Helpers {
  need(req: FastifyRequest, reply: FastifyReply, opts?: { owner?: boolean; user?: boolean; member?: boolean }): Caller | null;
  parse<S extends z.ZodTypeAny>(schema: S, data: unknown, reply: FastifyReply): z.output<S> | null;
}

/** Make it yours' ids, as the web sends them. */
const GOAL_IDS = ["days", "msgs", "people", "plans", "money", "health", "business", "learn"] as const;

/**
 * POST /api/agents/:id/setup-picks { text, goals } → { messageId, channelId, answered }: the person's
 * picks go to the agent in their DM, as their message. Its creator only, once per agent.
 * POST /api/connect-suggest { apps: [{ id, why }] }: the agent suggests apps to connect (MCP
 * connect_suggest); they show under its reply.
 */
export function registerSetupPicksApi(app: FastifyInstance, hub: Hub, h: Helpers) {
  app.post("/api/agents/:id/setup-picks", async (req, reply) => {
    const c = h.need(req, reply, { user: true });
    if (!c) return;
    const { store } = hub;
    const agent = store.agent((req.params as { id: string }).id);
    if (!agent || agent.workspaceId !== c.workspaceId) return reply.code(404).send({ error: "agent not found" });
    if (agent.settings.createdBy !== c.actor.id) return reply.code(403).send({ error: "only whoever made this agent can send its setup picks" });
    const body = h.parse(z.object({ text: z.string().trim().min(1).max(2000), goals: z.array(z.enum(GOAL_IDS)).max(GOAL_IDS.length), mac: z.boolean().optional() }).strict(), req.body, reply);
    if (!body) return;
    // once only, unless only Bubble AI's backup list answered it (the agent couldn't): then it gets another go, after its AI is fixed
    const before = agent.settings.setup?.picks;
    if (before && !before.backup) return reply.code(409).send({ error: "already sent" });
    const dm = store.dmChannel(agent.workspaceId, c.actor.id, agent.id);
    // can it answer now? if not, Bubble AI's own answer goes right away instead of a reply that never comes
    const cant = !hub.agentAvailable(agent) || !!hub.signInNeeded(agent) || !!hub.connectionWithheld(agent) || !!hub.whyNotAllowed(agent, c.actor.id) || hub.limits.reached(agent);
    const msg = hub.postMessage({ channelId: dm.id, author: { kind: "user", id: c.actor.id }, body: body.text, route: false });
    const s = store.agent(agent.id)!.settings.setup;
    if (s) store.updateAgent(agent.id, { settings: { setup: { ...s, picks: { messageId: msg.id, goals: body.goals, ...(body.mac ? { mac: true } : {}) } } } });
    if (cant || !s) {
      postFallback(hub, store.agent(agent.id)!, dm.id, body.goals);
      return { messageId: msg.id, channelId: dm.id, answered: true };
    }
    hub.route(msg, agent.workspaceId, false, c.actor.id);
    return { messageId: msg.id, channelId: dm.id, answered: false };
  });

  app.post("/api/connect-suggest", async (req, reply) => {
    const c = h.need(req, reply);
    if (!c) return;
    if (c.actor.kind !== "agent") return reply.code(403).send({ error: "agents only" });
    const body = h.parse(z.object({ apps: z.array(z.object({ id: z.string().max(100), name: z.string().max(60).optional(), why: z.string().max(300).optional() })).max(20) }).strict(), req.body, reply);
    if (!body) return;
    const run = hub.runFor(c.actor.id, req.headers["x-wisp-run"]);
    if (!run) return reply.code(409).send({ error: "only while answering someone" });
    const agent = hub.store.agent(c.actor.id);
    // the reply to the setup picks: the Mac's apps were already chosen on their page, and a short list gets the everyday apps too
    const picks = agent && waiting(agent, run.triggerMessageId) ? chosenOnMac(hub, agent).skip : null;
    const mac = !picks && !!agent?.settings.setup?.picks?.mac;
    const { apps: picked, unknown } = suggestion(body.apps, { mac, skip: picks ?? [] });
    const apps = picks ? toppedUp(picked, false, picks) : picked;
    hub.loops.queue(run.id, { type: "connect", apps });
    return { shown: apps.map((a) => a.id), unknown, valid: unknown.length ? [...suggestable().map((x) => x.id), ...(mac ? APPLE_SUGGEST.map((x) => x.id) : []), `${COMPOSIO_PREFIX}<toolkit slug>`] : undefined };
  });
}
