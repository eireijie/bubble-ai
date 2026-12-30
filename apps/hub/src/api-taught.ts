import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { Recording, TaskPlan, type Routine, type TaughtVersion } from "@bubble-ai/core";
import { mayGiveRoutines, maySeeRoutine, ownPicture, SCHEDULE, TIMEZONE, whyNoRoutines } from "./api-computers.ts";
import type { Caller } from "./api.ts";
import type { Hub } from "./hub.ts";
import { skillHolders } from "./skill-files.ts";
import { TaughtError, planProblems } from "./taught-plan.ts";
import { fromNewRecorder } from "./taught-record.ts";
import { deleteTask, restoreVersion, saveTask } from "./taught-save.ts";
import type { TaskRow } from "./taught-store.ts";

interface Helpers {
  need(req: FastifyRequest, reply: FastifyReply, opts?: { user?: boolean; member?: boolean; notGuest?: boolean }): Caller | null;
  parse<S extends z.ZodTypeAny>(schema: S, data: unknown, reply: FastifyReply): z.output<S> | null;
  channelVisible(c: Caller, channelId: string): unknown;
  deviceOwnerOf(agent: NonNullable<ReturnType<Hub["store"]["agent"]>>): string | null;
  filesDir: string;
}

const INPUTS = z.record(z.string().max(60), z.string().max(300)).refine((o) => Object.keys(o).length <= 30, "too many values");
const ONLY_THEM = "Only the person who showed it can do that.";

/**
 * Taught tasks (core taught.ts). Whoever showed one and the workspace's owners see and change it;
 * the agent sees its own, and hands in plans and tries. Anyone else is told it doesn't exist.
 */
export function registerTaughtApi(app: FastifyInstance, hub: Hub, h: Helpers) {
  const { store, taught } = hub;
  const { need, parse, channelVisible } = h;
  taught.filesDir = h.filesDir;

  const fail = (reply: FastifyReply, err: unknown) => {
    if (err instanceof TaughtError) return reply.code(err.status).send({ error: err.message });
    throw err;
  };

  const visible = (c: Caller, task: TaskRow) =>
    task.workspaceId === c.workspaceId && (c.actor.kind === "agent" ? task.agentId === c.actor.id : c.viewer.role !== "guest" && (task.createdBy === c.actor.id || c.viewer.role === "owner"));

  /** The caller and the task, when they may see it; `people`: only a person may do this. Sends the refusal otherwise. */
  const find = (req: FastifyRequest, reply: FastifyReply, o: { people?: boolean } = {}) => {
    const c = need(req, reply);
    if (!c) return null;
    const task = taught.rows.get((req.params as { id: string }).id);
    if (!task || !visible(c, task)) {
      reply.code(404).send({ error: "That task isn't here." });
      return null;
    }
    if (o.people && c.actor.kind !== "user") {
      reply.code(403).send({ error: ONLY_THEM });
      return null;
    }
    return { c, task, agent: store.agent(task.agentId)! };
  };

  const gives = (c: Caller, agentId: string, reply: FastifyReply) => mayGiveRoutines(hub, h.deviceOwnerOf, c, agentId, reply);
  /** Changing a skill changes it for everyone who has it, so each of them follows the same rule. */
  const givesSkill = (c: Caller, task: TaskRow, reply: FastifyReply) => {
    const skill = task.skillId ? hub.skills.get(task.skillId) : undefined;
    return [task.agentId, ...(skill ? skillHolders(hub, skill) : [])].every((a) => gives(c, a, reply));
  };
  const author = (c: Caller) => {
    const u = store.user(c.actor.id)!;
    return { name: u.name, email: u.email };
  };
  /** The same rule as the list of routines: one in a chat they can't open is neither told nor changed. */
  const sees = (c: Caller) => (r: Routine) => maySeeRoutine(hub, channelVisible, c, r);
  const view = (c: Caller, task: TaskRow, short = false) => taught.view(task, c.actor.kind === "agent" ? store.agent(c.actor.id) : undefined, short, sees(c));
  const now = (c: Caller, taskId: string) => view(c, taught.rows.get(taskId)!);

  app.post("/api/taught", { bodyLimit: 5 * 1024 * 1024 }, async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const body = parse(z.object({ agentId: z.string().max(100), recording: z.unknown() }), req.body, reply);
    if (!body) return;
    const agent = store.agent(body.agentId);
    if (!agent || agent.workspaceId !== c.workspaceId) return reply.code(400).send({ error: "unknown agent" });
    if (!gives(c, agent.id, reply)) return;
    const recording = parse(Recording, body.recording, reply);
    if (!recording) return;
    if (new Set(recording.steps.map((s) => s.id)).size !== recording.steps.length) return reply.code(400).send({ error: "Two steps have the same id." });
    const incoming = fromNewRecorder(body.recording, recording);
    if (incoming.pictures.some((id) => !ownPicture(store, c, id))) return reply.code(400).send({ error: "That picture isn't one you took" });
    if (recording.on.kind === "computer") {
      const comp = store.computer(recording.on.computerId);
      if (!comp || comp.workspaceId !== c.workspaceId || !hub.computers.canSee(comp, c.actor.id)) return reply.code(400).send({ error: "unknown computer" });
    }
    try {
      return taught.create({ agent, userId: c.actor.id, incoming });
    } catch (e) {
      return fail(reply, e);
    }
  });

  /**
   * Could this person show this agent a task now? Asked before anything is recorded; `screen`: only what they
   * keep on their own computers stands in the way, so the agent's computer would do. An agent of another
   * workspace answers as one that was never there.
   */
  app.get("/api/taught/may", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const q = parse(z.object({ agent: z.string().max(100), on: z.enum(["mine", "computer"]), again: z.literal("1").optional() }), req.query, reply);
    if (!q) return;
    const agent = store.agent(q.agent);
    if (!agent || agent.workspaceId !== c.workspaceId) return reply.code(400).send({ error: "unknown agent" });
    const device = whyNoRoutines(hub, h.deviceOwnerOf, c, agent.id);
    if (device) return { ok: false, why: device };
    const no = taught.refusal(agent, c.actor.id, { mine: q.on === "mine", again: !!q.again });
    return no ? { ok: false, why: no.why, ...(no.screen ? { screen: true } : {}) } : { ok: true };
  });

  /** Without the recorded steps, which can be long: how many there were. `full=1` for all of it. */
  app.get("/api/taught", async (req, reply) => {
    const c = need(req, reply, { notGuest: true });
    if (!c) return;
    const q = req.query as { agent?: string; full?: string };
    const agentId = c.actor.kind === "agent" ? c.actor.id : q.agent;
    return taught.rows
      .list(c.workspaceId, { agentId: agentId || undefined, createdBy: c.actor.kind === "user" && c.viewer.role !== "owner" ? c.actor.id : undefined })
      .filter((t) => visible(c, t))
      .map((t) => view(c, t, q.full !== "1"));
  });

  /** For the agent: is the request it's on about a taught task, and which? */
  app.get("/api/taught/work", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    const agent = c.actor.kind === "agent" ? store.agent(c.actor.id) : undefined;
    return agent ? taught.work(agent, hub.runFor(agent.id, req.headers["x-wisp-run"])) : { taskId: null };
  });

  app.get("/api/taught/:id", async (req, reply) => {
    const f = find(req, reply);
    return f ? view(f.c, f.task) : undefined;
  });

  app.patch("/api/taught/:id/steps", async (req, reply) => {
    const f = find(req, reply, { people: true });
    if (!f) return;
    const body = parse(z.object({ id: z.string().max(60), left: z.boolean().optional(), important: z.boolean().optional() }), req.body, reply);
    if (!body) return;
    try {
      return view(f.c, taught.markStep(f.task, body.id, body));
    } catch (e) {
      return fail(reply, e);
    }
  });

  app.post("/api/taught/:id/write", async (req, reply) => {
    const f = find(req, reply, { people: true });
    if (!f || !gives(f.c, f.task.agentId, reply)) return;
    const body = parse(z.object({ note: z.string().trim().max(4000).optional() }), req.body ?? {}, reply);
    if (!body) return;
    try {
      return view(f.c, taught.write(f.task, f.c.actor.id, body.note || undefined));
    } catch (e) {
      return fail(reply, e);
    }
  });

  app.put("/api/taught/:id/plan", async (req, reply) => {
    const f = find(req, reply, { people: true });
    if (!f) return;
    const plan = TaskPlan.safeParse((req.body as { plan?: unknown } | null)?.plan);
    if (!plan.success) return reply.code(400).send({ error: planProblems(plan.error) });
    try {
      return view(f.c, taught.setPlan(f.task, plan.data));
    } catch (e) {
      return fail(reply, e);
    }
  });

  /** taught_plan: the agent hands in its write-up, while it's asked for one. */
  app.post("/api/taught/:id/plan", async (req, reply) => {
    const f = find(req, reply);
    if (!f) return;
    if (f.c.actor.kind !== "agent") return reply.code(403).send({ error: "Use PUT to change a plan." });
    const run = hub.runFor(f.agent.id, req.headers["x-wisp-run"]);
    const work = taught.work(f.agent, run);
    if (work.taskId !== f.task.id || work.what !== "plan") return reply.code(409).send({ error: "Hand in a plan when you're asked to write it up." });
    try {
      const { task, saved, notSaved } = await taught.handIn(f.task, f.agent, (req.body as { plan?: unknown } | null)?.plan);
      // its reply says "Learned: ..." under it, as for any skill it saves
      if (saved && run) hub.skillUsed(run.id, task.skillId!, "learned");
      return { ok: true, name: taught.name(task), ...(saved ? { saved: hub.skills.get(task.skillId!)!.slug } : {}), ...(notSaved ? { notSaved } : {}) };
    } catch (e) {
      return fail(reply, e);
    }
  });

  app.post("/api/taught/:id/save", async (req, reply) => {
    const f = find(req, reply, { people: true });
    if (!f || !givesSkill(f.c, f.task, reply)) return;
    try {
      await saveTask(taught, f.task.id, f.c.actor.id, author(f.c));
      return now(f.c, f.task.id);
    } catch (e) {
      return fail(reply, e);
    }
  });

  app.get("/api/taught/:id/versions", async (req, reply) => {
    const f = find(req, reply);
    if (!f) return;
    return taught.rows.versions(f.task.id).map((v): TaughtVersion => ({ version: v.version, plan: v.plan, by: { kind: v.byKind, id: v.byId }, createdAt: v.createdAt }));
  });

  app.post("/api/taught/:id/versions/:version/restore", async (req, reply) => {
    const f = find(req, reply, { people: true });
    if (!f || !givesSkill(f.c, f.task, reply)) return;
    const version = Number((req.params as { version: string }).version);
    try {
      await restoreVersion(taught, f.task.id, version, f.c.actor.id, author(f.c));
      return now(f.c, f.task.id);
    } catch (e) {
      return fail(reply, e);
    }
  });

  app.post("/api/taught/:id/try", async (req, reply) => {
    const f = find(req, reply, { people: true });
    if (!f || !gives(f.c, f.task.agentId, reply)) return;
    const body = parse(z.object({ step: z.string().max(60).optional(), inputs: INPUTS.optional(), channelId: z.string().max(100).optional() }), req.body ?? {}, reply);
    if (!body) return;
    if (body.channelId && !channelVisible(f.c, body.channelId)) return reply.code(404).send({ error: "That chat isn't here." });
    try {
      return taught.tries.start(f.task, f.c.actor.id, body);
    } catch (e) {
      return fail(reply, e);
    }
  });

  /** taught_done: the agent says how its try went. */
  app.post("/api/taught/:id/tries/:tryId/done", async (req, reply) => {
    const f = find(req, reply);
    if (!f) return;
    if (f.c.actor.kind !== "agent") return reply.code(403).send({ error: "The agent says how its try went." });
    const body = parse(z.object({ ok: z.boolean(), note: z.string().max(2000).optional(), steps: z.array(z.object({ id: z.string().max(60), ok: z.boolean(), why: z.string().max(2000).optional() })).max(100).default([]) }), req.body, reply);
    if (!body) return;
    try {
      taught.tries.done(f.task, (req.params as { tryId: string }).tryId, body);
      return { ok: true };
    } catch (e) {
      return fail(reply, e);
    }
  });

  app.delete("/api/taught/:id", async (req, reply) => {
    const f = find(req, reply, { people: true });
    if (!f || !givesSkill(f.c, f.task, reply)) return;
    await deleteTask(taught, f.task, author(f.c));
    return { ok: true };
  });

  app.post("/api/taught/:id/schedule", async (req, reply) => {
    const f = find(req, reply, { people: true });
    if (!f || !gives(f.c, f.task.agentId, reply)) return;
    const body = parse(z.object({ version: z.number().int().min(1), schedule: SCHEDULE, timezone: TIMEZONE, inputs: INPUTS.optional(), channelId: z.string().max(100).nullable().optional() }), req.body, reply);
    if (!body) return;
    if (body.channelId && !(channelVisible(f.c, body.channelId) && store.isMember(body.channelId, { kind: "agent", id: f.task.agentId }))) return reply.code(400).send({ error: `Pick a chat ${f.agent.name} is in.` });
    try {
      await taught.schedules.schedule(f.task, f.c.actor.id, body, sees(f.c));
      return now(f.c, f.task.id);
    } catch (e) {
      return fail(reply, e);
    }
  });

  app.delete("/api/taught/:id/schedule", async (req, reply) => {
    const f = find(req, reply, { people: true });
    if (!f || !gives(f.c, f.task.agentId, reply)) return;
    await taught.schedules.unschedule(f.task, author(f.c), sees(f.c));
    return now(f.c, f.task.id);
  });
}
