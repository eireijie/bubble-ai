import crypto from "node:crypto";
import os from "node:os";
import { GITHUB_URL, channel, harnessLabel, reportInbox, runFailureReason, type Agent, type Approval, type ReportInbox } from "@bubble-ai/core";
import { REPO_ROOT } from "@bubble-ai/update";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Caller } from "./api.ts";
import type { Hub } from "./hub.ts";
import { Scrubber, suspects } from "./share-scrub.ts";

/**
 * Telling Bubble AI's developer about a problem in Bubble AI. Nothing goes by itself: a person sends
 * it, or an agent writes it and a person says yes to the card that shows it. What's private is taken
 * out first (share-scrub.ts). What goes is the text they were shown; its tags only repeat facts from it.
 */

/** Sentry cuts a message at 8192 characters. */
const MAX_TEXT = 7500;
const MAX_WHAT = 4000;
const MAX_ERROR = 2500;
/** how much of an error is read at all */
const MAX_READ = 20_000;
const PER_HOUR = 10;
const DAY = 24 * 3_600_000;

export class ReportError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

/** A report as it will be sent. `text` is all of it; the rest only sorts it in the inbox. */
export interface Report {
  title: string;
  text: string;
  tags: Record<string, string>;
  /** the same fault from many people is one entry in the inbox; null: an entry of its own */
  group: string[] | null;
}

interface Failure {
  agent: Agent;
  error: string;
  at: string;
}

const NOT_SET_UP = `This Bubble AI has nowhere to send reports. The person can write one at ${GITHUB_URL}/issues, which is public.`;
const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const OS: Record<string, string> = { darwin: "macOS", win32: "Windows", linux: "Linux" };

export class Reports {
  private sent = new Map<string, number[]>();

  constructor(
    private hub: Hub,
    private fetchFn: typeof fetch = fetch,
  ) {}

  get on(): boolean {
    return !!reportInbox();
  }

  /** A failed run's own error, for whoever may see that chat (the caller checks). */
  failure(runId: string): Failure | null {
    const r = this.hub.store.db.prepare("SELECT agent_id AS agentId, error, COALESCE(finished_at, created_at) AS at FROM runs WHERE id = ? AND status = 'failed'").get(runId) as { agentId: string; error: string | null; at: string } | undefined;
    const agent = r && this.hub.store.agent(r.agentId);
    return agent ? { agent, error: r.error ?? "", at: r.at } : null;
  }

  /** The agent's last failed run in one chat today: other chats aren't this card's to show. */
  private lastFailure(agentId: string, where: { channelId: string; threadId: string | null }): Failure | null {
    const r = this.hub.store.db
      .prepare("SELECT id FROM runs WHERE agent_id = ? AND channel_id = ? AND thread_id IS ? AND status = 'failed' AND created_at > ? ORDER BY created_at DESC LIMIT 1")
      .get(agentId, where.channelId, where.threadId, new Date(Date.now() - DAY).toISOString()) as { id: string } | undefined;
    return r ? this.failure(r.id) : null;
  }

  /** Write the report: what was said, the error, and what it happened on, with what's private taken out. */
  async draft(workspaceId: string, from: "person" | "agent", ask: { title?: string; what: string; error?: string }, about: { agent?: Agent; failure?: Failure | null } = {}): Promise<Report> {
    const scrub = new Scrubber(this.hub, workspaceId);
    // where in Bubble AI's own code it broke is the useful part of an error, and says nothing about anyone
    // cleaned before it's shortened: half a key wouldn't look like one
    const clean = (t: string) => scrub.clean(t.slice(0, MAX_READ).split(REPO_ROOT).join("bubble-ai/")).trim();
    const what = cut(clean(ask.what), MAX_WHAT);
    const title = cut(oneLine(clean(ask.title?.trim() || ask.what.trim().split(/\n|(?<=[.!?])\s/)[0])), 120);
    const failed = about.failure ? cut(clean(about.failure.error), MAX_ERROR) : "";
    const error = ask.error?.trim() ? cut(clean(ask.error), MAX_ERROR) : "";

    const v = await this.hub.updates.version();
    const version = v.app ?? v.commit ?? "unknown";
    const agent = about.failure?.agent ?? about.agent;
    const device = agent?.nodeId ? this.hub.store.nodeCapabilities(agent.nodeId) : null;
    const system = (platform: string, arch: string) => `${OS[platform] ?? platform} ${arch}`;
    const tags: Record<string, string> = { from, version, channel: channel().beta ? "beta" : "release", server: system(process.platform, process.arch) };
    if (agent) tags.harness = agent.harness;
    if (agent?.model) tags.model = clean(agent.model);
    if (device) tags.device = system(device.platform, device.arch);
    const reason = about.failure ? runFailureReason(about.failure.agent.harness, about.failure.error) : null;
    if (reason) tags.reason = reason;

    const facts = [
      `Bubble AI ${[v.app, v.commit].filter(Boolean).join(", ") || "unknown version"}${tags.channel === "beta" ? " (beta)" : ""}, server on ${tags.server} (${os.release()}), Node ${process.versions.node}`,
      agent ? `Agent: ${harnessLabel(agent.harness)}${tags.model ? `, ${tags.model}` : ""}${device ? `, on ${tags.device}` : ""}${agent.settings.runIn === "computer" && agent.computerId ? ", in its own computer" : ""}` : "",
    ].filter(Boolean);
    const text = [
      title === oneLine(what) ? "" : what,
      error ? `Error:\n${error}` : "",
      failed && failed !== error ? `Failed reply (${reason}, ${about.failure!.at}):\n${failed}` : "",
      facts.join("\n"),
    ]
      .filter(Boolean)
      .join("\n\n");
    // what an agent hits, many agents hit; what a person wrote is always read on its own
    const fault = error || failed;
    const group = from === "agent" && fault ? ["bubble-ai", tags.harness ?? "", cut(oneLine(fault).toLowerCase().replace(/\[[^\]]*\]/g, "").replace(/[0-9a-f]{7,}|\d+/g, "#"), 160)] : null;
    return { title, text: cut(text, MAX_TEXT - title.length), tags, group };
  }

  /** Send it. Throws a sentence for people when it didn't get there. */
  async send(workspaceId: string, report: Report): Promise<void> {
    const inbox = reportInbox();
    if (!inbox) throw new ReportError(NOT_SET_UP, 409);
    const recent = (this.sent.get(workspaceId) ?? []).filter((t) => t > Date.now() - 3_600_000);
    if (recent.length >= PER_HOUR) throw new ReportError("That's a lot of reports in an hour. Try again later.", 429);
    this.sent.set(workspaceId, [...recent, Date.now()]);
    try {
      await post(inbox, report, this.fetchFn);
    } catch (e) {
      // one that didn't arrive doesn't count
      this.sent.set(workspaceId, recent);
      throw e;
    }
  }

  /** An agent wrote a report: a person sees all of it on a card, and only their yes sends it. */
  async ask(agent: Agent, ask: { title: string; what: string; error?: string }, requestedBy: string | null): Promise<{ approval: Approval; message: string }> {
    const { hub } = this;
    if (!this.on) throw new ReportError(NOT_SET_UP, 409);
    if (hub.store.approvals(agent.workspaceId, "pending").some((a) => a.agentId === agent.id && a.report)) throw new ReportError("You already asked to send a report. Wait for the answer before asking again.", 409);
    const where = hub.whereIs(agent.id);
    if (!where) throw new ReportError("Nobody to ask: this workspace has no owner.", 409);
    const report = await this.draft(agent.workspaceId, "agent", ask, { agent, failure: this.lastFailure(agent.id, where) });
    const look = suspects(`${report.title}\n${report.text}`);
    const details = [`This is everything that's sent, to Bubble AI's developer only.${look.length ? ` Look it over first: it ${look.join(", and ")}.` : ""}`, report.title, report.text].join("\n\n");
    const approval = hub.store.createApproval({ workspaceId: agent.workspaceId, agentId: agent.id, ...where, summary: `Report a problem to Bubble AI's developer: ${report.title}`, details, report });
    hub.postMessage({ ...where, author: { kind: "agent", id: agent.id }, body: `Can I report this to Bubble AI's developer? ${report.title}`, parts: [{ type: "approval", approvalId: approval.id }], route: false, onBehalfOf: requestedBy });
    hub.broadcast(agent.workspaceId, { type: "approval", approval }, hub.audience(approval.channelId));
    return { approval, message: "Asked. The card shows them exactly what would be sent, so end your turn now without a reply; you'll get a message with the answer." };
  }

  /** The card was answered: send exactly what it showed, and say how that went. */
  async decide(approval: Approval, approve: boolean): Promise<string> {
    if (!approve) return "Don't send the report: nothing was sent.";
    const report = this.hub.store.approvalReport(approval.id) as Report | null;
    if (!report) return "The report couldn't be sent: it's no longer here. Ask again with problem_report.";
    try {
      await this.send(approval.workspaceId, report);
      return "Sent: Bubble AI's developer has the report. Carry on with what you were doing, another way if you can.";
    } catch (e) {
      return `The report wasn't sent. ${(e as Error).message}`;
    }
  }
}

/** The report as a Sentry envelope: one line for the envelope, one for the item, then the event. */
export function envelope(report: Report, at = new Date(), id = crypto.randomUUID().replace(/-/g, "")): string {
  const event = JSON.stringify({
    event_id: id,
    timestamp: at.toISOString(),
    platform: "other",
    level: "error",
    logger: "report",
    release: `bubble-ai@${report.tags.version}`,
    environment: report.tags.channel === "beta" ? "beta" : "production",
    message: { formatted: `${report.title}\n\n${report.text}` },
    tags: report.tags,
    fingerprint: report.group ?? [id],
    // it would note the sender's internet address otherwise
    sdk: { name: "bubble-ai.report", version: "1.0.0", settings: { infer_ip: "never" } },
  });
  return [JSON.stringify({ event_id: id, sent_at: at.toISOString() }), JSON.stringify({ type: "event", content_type: "application/json", length: Buffer.byteLength(event) }), event].join("\n") + "\n";
}

async function post(inbox: ReportInbox, report: Report, fetchFn: typeof fetch): Promise<void> {
  let res: Response;
  try {
    res = await fetchFn(inbox.url, {
      method: "POST",
      headers: { "content-type": "application/x-sentry-envelope", "x-sentry-auth": `Sentry sentry_version=7, sentry_client=bubble-ai/1.0.0, sentry_key=${inbox.key}` },
      body: envelope(report),
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new ReportError("Couldn't reach the developer's inbox. Check the internet connection and try again.", 502);
  }
  await res.body?.cancel().catch(() => {});
  if (res.status === 429) throw new ReportError("The developer's inbox is full right now. Try again later.", 503);
  if (!res.ok) throw new ReportError(`The developer's inbox didn't take it (${res.status}). Try again later.`, 502);
}

type Helpers = {
  need(req: FastifyRequest, reply: FastifyReply, opts?: { user?: boolean; notGuest?: boolean }): Caller | null;
  parse<S extends z.ZodTypeAny>(schema: S, data: unknown, reply: FastifyReply): z.output<S> | null;
  requesterOf(c: Caller): string | null;
  channelVisible(c: Caller, channelId: string): unknown;
};

const WHAT = z.string().trim().min(1).max(MAX_WHAT);
const FROM_PERSON = z.object({ what: WHAT, runId: z.string().max(100).optional() }).strict();
const FROM_AGENT = z.object({ title: z.string().trim().min(1).max(200), what: WHAT, error: z.string().max(MAX_READ).optional() }).strict();

export function registerReportsApi(app: FastifyInstance, hub: Hub, { need, parse, requesterOf, channelVisible }: Helpers) {
  const { reports, store } = hub;
  const fail = (reply: FastifyReply, err: unknown) => {
    if (err instanceof ReportError) return reply.code(err.status).send({ error: err.message });
    throw err;
  };

  /** Whether reports can be sent from here. */
  app.get("/api/reports", async (req, reply) => {
    if (!need(req, reply)) return;
    return { on: reports.on };
  });

  /** What a person wrote, with the failed reply it's about when they can see that chat. */
  const write = async (req: FastifyRequest, reply: FastifyReply) => {
    const c = need(req, reply, { user: true, notGuest: true });
    if (!c) return null;
    const body = parse(FROM_PERSON, req.body, reply);
    if (!body) return null;
    const run = body.runId ? store.run(body.runId) : undefined;
    if (body.runId && (!run || store.agent(run.agentId)?.workspaceId !== c.workspaceId || !channelVisible(c, run.channelId))) {
      reply.code(404).send({ error: "That run is gone." });
      return null;
    }
    return { workspaceId: c.workspaceId, report: await reports.draft(c.workspaceId, "person", { what: body.what }, { failure: run ? reports.failure(run.id) : null }) };
  };

  /** Exactly what POST /api/reports would send. */
  app.post("/api/reports/preview", async (req, reply) => {
    const w = await write(req, reply);
    return w ? { title: w.report.title, text: w.report.text, look: suspects(`${w.report.title}\n${w.report.text}`) } : undefined;
  });

  app.post("/api/reports", async (req, reply) => {
    const w = await write(req, reply);
    if (!w) return;
    try {
      await reports.send(w.workspaceId, w.report);
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /** An agent asks to report a problem; the person decides on the card (see the approvals' decide). */
  app.post("/api/reports/ask", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    if (c.actor.kind !== "agent") return reply.code(403).send({ error: "agents ask; people send a report with POST /api/reports" });
    const body = parse(FROM_AGENT, req.body, reply);
    if (!body) return;
    try {
      const asked = await reports.ask(store.agent(c.actor.id)!, body, requesterOf(c));
      return { approvalId: asked.approval.id, message: asked.message };
    } catch (err) {
      return fail(reply, err);
    }
  });
}
