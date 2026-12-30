import { bearer, sha } from "./auth.ts";
import { HOST_CONTROL_REMOVED, pageAddress } from "@bubble-ai/core";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { ComputerAction, DEVICE_HARNESS, FileName, MAX_TRANSFER_BYTES, HARNESS_IDS, SCREEN_OFF_HOW, loopbackHost, parseCron, runsInVm, soulPath, soulTemplate, type Agent, type Computer, type Routine, type DiscoveredAgent, type FileData, type FolderListing, type RecordedStep, ComputerMarkRequest } from "@bubble-ai/core";
import type { Caller } from "./api.ts";
import { ComputerError } from "./computers.ts";
import { decideModsApproval } from "./api-background.ts";
import { ProposalError, installProposal } from "./mod-build.ts";
import { OrgoClient, OrgoError } from "./orgo.ts";
import { routineSlug } from "./routines.ts";
import { TaughtError } from "./taught-plan.ts";
import { fromOldRecorder } from "./taught-record.ts";
import type { Hub } from "./hub.ts";
import type { FileRecord } from "./store.ts";
import { sessionName } from "./terminals.ts";
import { featureOn } from "./features.ts";
import { VM_SIZES, computerDefaults } from "./policy.ts";
import { greetNewAgent } from "./greeting.ts";
import { computerState, currentComputer, mayChangeComputer, setAgentComputer, type ComputerPick } from "./agent-computer.ts";
import { ADVANCED_KEY, adoptShared, advancedOn, createSharedComputer, mayShareOnDemand, placeAgent, setDefaultShared, shareOnDemand, sharedComputer, sharedComputerFor, sharedComputers, thinDeviceProblem, vmHostProblem, windowHostProblem } from "./shared-computer.ts";

export const HARNESS = z.union([z.enum(HARNESS_IDS as [string, ...string[]]), z.string().regex(DEVICE_HARNESS, 'a known harness, or "acp:<name>" declared on a device')]);

interface Helpers {
  need(req: FastifyRequest, reply: FastifyReply, opts?: { owner?: boolean; user?: boolean; member?: boolean }): Caller | null;
  parse<S extends z.ZodTypeAny>(schema: S, data: unknown, reply: FastifyReply): z.output<S> | null;
  commitAuthor(c: Caller): { name: string; email: string };
  agentView(a: NonNullable<ReturnType<Hub["store"]["agent"]>>): unknown;
  /** the person a caller works for */
  requesterOf(c: Caller): string | null;
  /** the channel, when the caller may see it (DMs only for their members and owners) */
  channelVisible(c: Caller, channelId: string): unknown;
  filesFor(c: Caller): (f: FileRecord | undefined) => boolean;
  deviceOwnerOf(agent: NonNullable<ReturnType<Hub["store"]["agent"]>>): string | null;
}

/**
 * A routine's steps (a taught task's too) run on the agent's device, so an agent on someone's own
 * device takes them only from that person. Sends a 403 otherwise.
 */
export function mayGiveRoutines(hub: Hub, deviceOwnerOf: Helpers["deviceOwnerOf"], c: Caller, agentId: string, reply: FastifyReply): boolean {
  const why = whyNoRoutines(hub, deviceOwnerOf, c, agentId);
  if (why) reply.code(403).send({ error: why });
  return !why;
}
/** The same, as words, for whoever asks before trying. */
export function whyNoRoutines(hub: Hub, deviceOwnerOf: Helpers["deviceOwnerOf"], c: Caller, agentId: string): string | null {
  const agent = hub.store.agent(agentId);
  const owner = agent && deviceOwnerOf(agent);
  return !owner || owner === c.actor.id ? null : `@${agent.handle} runs directly on someone's device; only they can change its routines`;
}

/**
 * Whether a routine is this caller's to see and change: the agent's own, or it runs in a chat they can open (with none
 * of its own: the one between its agent and the person it works for). Also asked for a taught task's schedule and for sharing an agent.
 */
export function maySeeRoutine(hub: Hub, channelVisible: Helpers["channelVisible"], c: Caller, r: Routine): boolean {
  if (c.actor.kind === "agent") return r.agentId === c.actor.id;
  if (r.channelId && hub.store.channel(r.channelId)) return !!channelVisible(c, r.channelId);
  return c.viewer.role === "owner" || hub.routines.personFor(r) === c.actor.id;
}

/** A picture this person uploaded themselves: nobody hands an agent someone else's file this way. */
export function ownPicture(store: Hub["store"], c: Caller, fileId: string): boolean {
  const f = store.file(fileId);
  return !!f && f.workspaceId === c.workspaceId && f.uploaderKind === "user" && f.uploaderId === c.actor.id && f.mime.startsWith("image/");
}

const NAME = z.string().trim().min(1).max(80);
/** A screen's code, passed straight to its device to check; Bubble AI never keeps it. */
const SCREEN_CODE = z.string().min(1).max(200);
export const TIMEZONE = z.string().max(64).refine((tz) => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}, "unknown time zone");
export const SCHEDULE = z
  .string()
  .max(120)
  .refine((s) => {
    try {
      parseCron(s);
      return true;
    } catch {
      return false;
    }
  }, "not a valid schedule (five fields: minute hour day month weekday)");
const STEP = z.object({
  at: z.number().int().min(0).max(24 * 3600_000),
  kind: z.enum(["click", "double_click", "right_click", "drag", "scroll", "type", "key", "note"]),
  x: z.number().min(0).max(100_000).optional(),
  y: z.number().min(0).max(100_000).optional(),
  toX: z.number().min(0).max(100_000).optional(),
  toY: z.number().min(0).max(100_000).optional(),
  text: z.string().max(5000).optional(),
  keys: z.string().max(100).optional(),
  direction: z.enum(["up", "down", "left", "right"]).optional(),
  imageFileId: z.string().max(100).optional(),
  /** type: it went in a password, code or card box */
  secret: z.boolean().optional(),
  element: z
    .object({
      url: z.string().max(2000),
      title: z.string().max(300).optional(),
      role: z.string().max(40),
      name: z.string().max(200),
      selector: z.string().max(300).optional(),
      secret: z.boolean().optional(),
      // what newer devices say about it, cut rather than refused; what's in a box (`value`) is dropped here and never kept
      rect: z.unknown(),
      value: z.unknown(),
      path: z.array(z.string()).transform((p) => p.slice(0, 40).map((s) => s.slice(0, 300))).optional().catch(undefined),
      can: z.unknown(),
    })
    .transform(({ value: _value, rect: _rect, can: _can, ...e }) => e)
    .optional(),
});

const WISP = { name: "Bubble AI", email: "wisp@localhost" };

/**
 * Routes for computers (devices' screens, VMs, Orgo), approvals, routines, harness settings and
 * importing agents that already exist on a device.
 */
export function registerComputerApi(app: FastifyInstance, hub: Hub, h: Helpers) {
  const { store, computers } = hub;
  const { need, parse, channelVisible } = h;

  const fail = (reply: FastifyReply, err: unknown) => {
    if (err instanceof ComputerError) return reply.code(err.status).send({ error: err.message });
    if (err instanceof OrgoError) return reply.code(err.status === 401 || err.status === 403 ? 400 : 502).send({ error: err.message });
    throw err;
  };
  const taughtFail = (reply: FastifyReply, err: unknown) => {
    if (err instanceof TaughtError) return reply.code(err.status).send({ error: err.message });
    throw err;
  };

  /** The computer, if the caller may see it: someone else's own screen is as good as missing. */
  const own = (c: Caller, computerId: string): Computer | null => {
    const comp = store.computer(computerId);
    if (!comp || comp.workspaceId !== c.workspaceId) return null;
    if (c.actor.kind === "user" && !computers.canSee(comp, c.actor.id)) return null;
    return comp;
  };

  /** Removing a computer: a screen by its owner, a VM by its device's owner or a workspace owner. */
  const canRemove = (c: Caller, comp: Computer) => {
    if (comp.kind === "device") return computers.ownerOf(comp) === c.actor.id;
    if (comp.kind === "vm" || comp.kind === "window") return c.viewer.role === "owner" || (!!comp.nodeId && store.node(comp.nodeId)?.ownerId === c.actor.id);
    return true;
  };

  const startInBackground = (comp: Computer) => computers.startInBackground(comp);

  // --- computers ------------------------------------------------------------------------------

  app.get("/api/computers", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    return store
      .computers(c.workspaceId)
      .filter((x) => x.kind !== "device" && computers.canSee(x, c.actor.id))
      .map((x) => computers.view(x));
  });

  app.get("/api/computers/:id", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const comp = own(c, (req.params as { id: string }).id);
    if (!comp) return reply.code(404).send({ error: "computer not found" });
    return computers.view(comp);
  });

  app.post("/api/computers", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const body = parse(
      z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("device"), nodeId: z.string(), name: NAME.optional(), vncPort: z.number().int().min(1).max(65535).optional() }),
        z.object({
          kind: z.literal("vm"),
          nodeId: z.string(),
          name: NAME,
          resolution: z.string().regex(/^\d{3,5}x\d{3,5}$/).optional(),
          cpus: z.number().min(0.5).max(64).optional(),
          memoryGb: z.number().min(1).max(256).optional(),
          image: z.string().max(200).optional(),
        }),
        z.object({ kind: z.literal("window"), nodeId: z.string(), name: NAME }),
        z.object({ kind: z.literal("orgo"), name: NAME, ram: z.union([z.literal(4), z.literal(8), z.literal(16), z.literal(32)]).optional(), cpu: z.union([z.literal(1), z.literal(2), z.literal(4), z.literal(8)]).optional(), computerId: z.string().uuid().optional() }),
      ]),
      req.body,
      reply,
    );
    if (!body) return;
    try {
      if (body.kind === "orgo") {
        if (body.computerId) {
          // connect a computer that already exists in the Orgo account
          const client = computers.orgo(c.workspaceId);
          if (!client) throw new ComputerError("add an Orgo API key in Settings → Computers first", 412);
          const found = await client.get(body.computerId);
          const comp = store.createComputer({ workspaceId: c.workspaceId, name: body.name, kind: "orgo", nodeId: null, config: { computerId: found.id, instanceId: found.instanceId ?? undefined } });
          computers.changed(comp.id);
          return computers.view(comp);
        }
        const comp = await computers.createOrgo(c.workspaceId, body.name, { ram: body.ram, cpu: body.cpu });
        computers.changed(comp.id);
        return computers.view(comp);
      }
      const node = store.node(body.nodeId);
      if (!node || node.workspaceId !== c.workspaceId) return reply.code(400).send({ error: "unknown device" });
      if (body.kind === "device") {
        return reply.code(410).send({ error: HOST_CONTROL_REMOVED });
      }
      if (body.kind === "window") {
        const no = windowHostProblem(store, c.workspaceId, node.id, c.actor.id);
        if (no) return reply.code(no.status).send({ error: no.error });
        // it opens the first time it's needed
        const comp = store.createComputer({ workspaceId: c.workspaceId, name: body.name, kind: "window", nodeId: node.id, config: {}, status: "stopped", statusText: "Off. It starts when it's needed." });
        computers.changed(comp.id);
        return computers.view(comp);
      }
      const why = vmHostProblem(store, c.workspaceId, node.id, c.actor.id, { unknownCaps: "allow" });
      if (why) return reply.code(why.status).send({ error: why.error });
      // a custom image runs whatever it contains on someone's device
      if (body.image && c.viewer.role !== "owner") return reply.code(403).send({ error: "only owners can choose a custom VM image" });
      // a size nobody picked is the workspace's default (Settings → Computers)
      const size = VM_SIZES[computerDefaults(hub, c.workspaceId).vmSize];
      const comp = store.createComputer({ workspaceId: c.workspaceId, name: body.name, kind: "vm", nodeId: node.id, config: { resolution: body.resolution, cpus: body.cpus ?? size.cpus, memoryGb: body.memoryGb ?? size.memoryGb, image: body.image }, status: "starting" });
      startInBackground(comp);
      return computers.view(store.computer(comp.id)!);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.patch("/api/computers/:id", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const comp = own(c, (req.params as { id: string }).id);
    if (!comp) return reply.code(404).send({ error: "computer not found" });
    const body = parse(z.object({ name: NAME, vncPort: z.number().int().min(1).max(65535).nullable() }).partial(), req.body, reply);
    if (!body) return;
    const config = body.vncPort !== undefined && comp.kind === "device" ? { ...comp.config, vncPort: body.vncPort ?? undefined } : comp.config;
    store.updateComputer(comp.id, { name: body.name, config });
    computers.changed(comp.id);
    return computers.view(store.computer(comp.id)!);
  });

  app.delete("/api/computers/:id", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const comp = own(c, (req.params as { id: string }).id);
    if (!comp) return reply.code(404).send({ error: "computer not found" });
    if (!canRemove(c, comp)) return reply.code(403).send({ error: "only its device's owner or a workspace owner can delete this VM" });
    await computers.remove(comp);
    return { ok: true };
  });

  /** What people and agents did on a computer, newest first. */
  app.get("/api/computers/:id/log", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const comp = own(c, (req.params as { id: string }).id);
    if (!comp) return reply.code(404).send({ error: "computer not found" });
    return store.computerLog(comp.id);
  });

  for (const op of ["start", "stop"] as const) {
    app.post(`/api/computers/:id/${op}`, async (req, reply) => {
      const c = need(req, reply, { member: true });
      if (!c) return;
      const comp = own(c, (req.params as { id: string }).id);
      if (!comp) return reply.code(404).send({ error: "computer not found" });
      if (op === "start") {
        startInBackground(comp);
        return computers.view(store.computer(comp.id)!);
      }
      try {
        await computers.act(comp, { action: "stop" }, c.actor);
        store.updateComputer(comp.id, { status: "stopped", statusText: "Stopped; it starts again when it's next used" });
        computers.changed(comp.id);
        return computers.view(store.computer(comp.id)!);
      } catch (err) {
        return fail(reply, err);
      }
    });
  }

  /** Take control of a computer (agents wait), or hand it back (an agent that asked for help is woken). */
  app.post("/api/computers/:id/control", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const comp = own(c, (req.params as { id: string }).id);
    if (!comp) return reply.code(404).send({ error: "computer not found" });
    const body = parse(z.object({ take: z.boolean(), note: z.string().max(2000).optional(), agent: z.string().max(100).optional(), still: z.boolean().optional(), left: z.boolean().optional() }), req.body, reply);
    if (!body) return;
    // the shared computer: that agent's own screen is the one taken
    const agent = screenAgent(comp, body.agent);
    if (agent === null) return reply.code(404).send({ error: "that agent doesn't use this computer" });
    try {
      if (body.take) computers.take(comp, c.actor.id, agent && computers.ownScreens(comp) ? agent : undefined, { still: body.still });
      // leaving its page in one window keeps it while they have it open in another
      else if (body.left) computers.leave(comp, c.actor.id, body.note);
      else computers.release(comp, c.actor.id, body.note);
      return computers.view(store.computer(comp.id)!);
    } catch (err) {
      return fail(reply, err);
    }
  });

  /** `agent` (the shared computer): one of the agents on it, whose own screen is meant; null when it isn't one. */
  const screenAgent = (comp: Computer, agentId: string | undefined): string | null | undefined => {
    if (!agentId) return undefined;
    return store.agentsOnComputer(comp.id).some((a) => a.id === agentId) ? agentId : null;
  };

  /** The screen right now, as a JPEG (thumbnails, the card in chat); `agent`: that agent's own screen on the shared computer. */
  app.get("/api/computers/:id/screen", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const comp = own(c, (req.params as { id: string }).id);
    if (!comp) return reply.code(404).send({ error: "computer not found" });
    const q = req.query as { maxAge?: string; agent?: string };
    const agent = screenAgent(comp, q.agent);
    if (agent === null) return reply.code(404).send({ error: "that agent doesn't use this computer" });
    try {
      const maxAge = Math.min(60_000, Math.max(1000, Number(q.maxAge) || 5000));
      const f = agent ? await computers.latestOf(comp, agent, maxAge) : await computers.latest(comp, maxAge);
      computers.watched(comp.id, c.actor.id);
      reply.header("content-type", "image/jpeg").header("cache-control", "no-store").header("x-frame-width", String(f.width)).header("x-frame-height", String(f.height)).header("x-frame-age", String(Date.now() - f.at));
      const at = f.page ? pageAddress(f.page.url) : null;
      if (at) reply.header("x-page-url", encodeURIComponent(at));
      return reply.send(Buffer.from(f.image, "base64"));
    } catch (err) {
      return fail(reply, err);
    }
  });

  /** How to watch it live: a one-time link for the hub's relay (through the device, or to Orgo with the hub signing in). */
  app.post("/api/computers/:id/view", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const comp = own(c, (req.params as { id: string }).id);
    if (!comp) return reply.code(404).send({ error: "computer not found" });
    if (comp.kind === "device") return reply.code(410).send({ error: HOST_CONTROL_REMOVED });
    const body = parse(z.object({ code: SCREEN_CODE.optional(), agent: z.string().max(100).optional() }), req.body ?? {}, reply);
    if (!body) return;
    const agent = screenAgent(comp, body.agent);
    if (agent === null) return reply.code(404).send({ error: "that agent doesn't use this computer" });
    try {
      if (!computers.canUse(comp, c.actor.id)) return reply.code(403).send({ error: computers.notYours(comp) });
      if (!computers.online(comp)) return reply.code(503).send({ error: comp.kind === "orgo" ? "add an Orgo API key in Settings → Computers first" : `${comp.name} is offline: its device isn't connected` });
      const transport = computers.transport(comp);
      return { transport, url: `/ws/computers/${comp.id}/${transport}?ticket=${await computers.ticket(comp, c.actor.id, body.code, agent, sha(bearer(req.headers.authorization)!))}`, direct: false };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /** The computers this person can open a terminal on (the Code mod), with what the page needs to open one. */
  app.get("/api/terminals", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    return store
      .computers(c.workspaceId)
      .filter((x) => !hub.terminals.refusal(x, c.actor.id))
      .map((x) => ({ id: x.id, name: x.name, kind: x.kind, nodeId: x.nodeId ?? null, online: computers.online(x), code: x.kind === "device" ? computers.codeKind(x) : null }));
  });

  /**
   * A terminal on it (the Code mod): a one-time link to the shell named `session`, for the person
   * whose machine it is. A device's own screen needs its code, which the device checks.
   */
  app.post("/api/computers/:id/terminal", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const comp = own(c, (req.params as { id: string }).id);
    if (!comp) return reply.code(404).send({ error: "computer not found" });
    const body = parse(z.object({ session: z.string().max(60).optional(), code: SCREEN_CODE.optional(), launch: z.enum(HARNESS_IDS as [string, ...string[]]).optional() }), req.body ?? {}, reply);
    if (!body) return;
    try {
      const session = sessionName(body.session);
      return { session, url: `/ws/terminals/${comp.id}?ticket=${hub.terminals.ticket(comp, c.actor.id, session, body.code, undefined, body.launch, body.launch ? hub.terminalCredential(comp, c.actor.id, body.launch) : null, sha(bearer(req.headers.authorization)!))}` };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /** What an agent has drawn on this screen, for a view that has just opened. */
  app.get("/api/computers/:id/marks", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const comp = own(c, (req.params as { id: string }).id);
    if (!comp) return reply.code(404).send({ error: "computer not found" });
    const agent = screenAgent(comp, (req.query as { agent?: string }).agent);
    if (agent === null) return reply.code(404).send({ error: "that agent doesn't use this computer" });
    try {
      return { marks: computers.drawn(comp, c.actor.id, agent) };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /** Take marks down: the page saw what's under them change (`marks`: those), or its person cleared them all. */
  app.post("/api/computers/:id/marks/clear", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const comp = own(c, (req.params as { id: string }).id);
    if (!comp) return reply.code(404).send({ error: "computer not found" });
    const body = parse(z.object({ set: z.string().max(100), marks: z.array(z.string().max(20)).min(1).max(8).optional(), agent: z.string().max(100).optional() }), req.body, reply);
    if (!body) return;
    const agent = screenAgent(comp, body.agent);
    if (agent === null) return reply.code(404).send({ error: "that agent doesn't use this computer" });
    try {
      computers.clearDrawn(comp, c.actor.id, body.set, body.marks, agent);
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /** Do one thing on the computer as a person (needs control). Live view uses its socket instead. */
  app.post("/api/computers/:id/act", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const comp = own(c, (req.params as { id: string }).id);
    if (!comp) return reply.code(404).send({ error: "computer not found" });
    const action = parse(ComputerAction, (req.body as { action?: unknown })?.action, reply);
    if (!action) return;
    if (action.action === "fill_login") return reply.code(403).send({ error: "Bubble AI fills logins itself, from the password manager" });
    // a person typing on an agent's own screen (Keys)
    const agent = screenAgent(comp, typeof (req.body as { agent?: unknown })?.agent === "string" ? (req.body as { agent: string }).agent : undefined);
    if (agent === null) return reply.code(404).send({ error: "that agent doesn't use this computer" });
    try {
      return await computers.act(comp, action, c.actor, agent ? { screen: agent } : {});
    } catch (err) {
      return fail(reply, err);
    }
  });

  // --- clipboard and files: keeping a computer in step with your device -------------------------------

  /** A computer people may move things to and from (members; a device's screen: its owner, see `own`). */
  const transferTarget = (req: FastifyRequest, reply: FastifyReply): { c: Caller; comp: Computer } | null => {
    const c = need(req, reply, { member: true });
    if (!c) return null;
    const comp = own(c, (req.params as { id: string }).id);
    if (!comp) {
      reply.code(404).send({ error: "computer not found" });
      return null;
    }
    return { c, comp };
  };

  app.get("/api/computers/:id/clipboard", async (req, reply) => {
    const t = transferTarget(req, reply);
    if (!t) return;
    try {
      return await computers.act(t.comp, { action: "clipboard_get" }, t.c.actor);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.put("/api/computers/:id/clipboard", async (req, reply) => {
    const t = transferTarget(req, reply);
    if (!t) return;
    const body = parse(z.object({ text: z.string().max(1_000_000) }), req.body, reply);
    if (!body) return;
    try {
      return await computers.act(t.comp, { action: "clipboard_set", text: body.text }, t.c.actor);
    } catch (err) {
      return fail(reply, err);
    }
  });

  /** What's in a folder on the computer (`?path=`, default its home folder). */
  app.get("/api/computers/:id/files", async (req, reply) => {
    const t = transferTarget(req, reply);
    if (!t) return;
    const path = (req.query as { path?: string }).path;
    try {
      return (await computers.act(t.comp, { action: "files_list", path: path ? path.slice(0, 4000) : undefined }, t.c.actor)) as FolderListing;
    } catch (err) {
      return fail(reply, err);
    }
  });

  /** A file from the computer, as a download. */
  app.get("/api/computers/:id/files/download", async (req, reply) => {
    const t = transferTarget(req, reply);
    if (!t) return;
    const path = (req.query as { path?: string }).path;
    if (!path) return reply.code(400).send({ error: "which file? (?path=)" });
    try {
      const f = (await computers.act(t.comp, { action: "file_read", path: path.slice(0, 4000) }, t.c.actor)) as FileData;
      return reply
        .header("content-type", "application/octet-stream")
        .header("content-disposition", `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`)
        .header("cache-control", "no-store")
        .send(Buffer.from(f.data, "base64"));
    } catch (err) {
      return fail(reply, err);
    }
  });

  /** Put a file on the computer: the body is the file (application/octet-stream), `?folder=` where, X-Filename its name. */
  app.post("/api/computers/:id/files", async (req, reply) => {
    const t = transferTarget(req, reply);
    if (!t) return;
    const buf = req.body as Buffer;
    if (!Buffer.isBuffer(buf)) return reply.code(400).send({ error: "send the file as application/octet-stream" });
    if (buf.length > MAX_TRANSFER_BYTES) return reply.code(413).send({ error: `files bigger than ${MAX_TRANSFER_BYTES / 1024 / 1024} MB can't be sent to a computer` });
    let raw = String(req.headers["x-filename"] ?? "");
    try {
      raw = decodeURIComponent(raw);
    } catch {}
    const name = FileName.safeParse(raw.trim());
    if (!name.success) return reply.code(400).send({ error: `bad file name: ${name.error.issues[0]?.message}` });
    const folder = String((req.query as { folder?: string }).folder ?? "~").slice(0, 4000);
    try {
      return await computers.act(t.comp, { action: "file_write", folder, name: name.data, data: buf.toString("base64") }, t.c.actor);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post("/api/computers/:id/files/folder", async (req, reply) => {
    const t = transferTarget(req, reply);
    if (!t) return;
    const body = parse(z.object({ folder: z.string().max(4000), name: FileName }), req.body, reply);
    if (!body) return;
    try {
      return await computers.act(t.comp, { action: "file_mkdir", folder: body.folder, name: body.name }, t.c.actor);
    } catch (err) {
      return fail(reply, err);
    }
  });

  // --- where an agent's harness runs ----------------------------------------------------------------

  /** Whether the agent runs inside its computer, and whether its harness is signed in where it runs. */
  app.get("/api/agents/:id/harness", async (req, reply) => {
    const c = need(req, reply, { user: true });
    if (!c) return;
    const agent = store.agent((req.params as { id: string }).id);
    if (!agent || agent.workspaceId !== c.workspaceId) return reply.code(404).send({ error: "agent not found" });
    if (c.viewer.role === "guest") return { possible: false, inComputer: false, signedIn: null, computerId: null };
    const comp = agent.computerId ? store.computer(agent.computerId) : undefined;
    const possible = !!comp && comp.kind === "vm" && comp.nodeId === agent.nodeId && runsInVm(agent.harness);
    const inComputer = hub.runsInComputer(agent);
    let signedIn: boolean | null = null;
    // only ask a VM that's running; looking at the page shouldn't start one
    if (inComputer && comp && computers.online(comp) && comp.status === "ready") {
      try {
        signedIn = ((await computers.act(comp, { action: "harness_status", harness: agent.harness }, { kind: "user", id: "system" }, { timeoutMs: 120_000 })) as { signedIn: boolean | null }).signedIn;
      } catch {}
    } else if (!inComputer) {
      // on the device: a connection brings its own sign-in; otherwise what the device last reported
      const here = agent.nodeId ? store.nodeCatalog(agent.nodeId).find((h) => h.harness === agent.harness) : undefined;
      signedIn = agent.settings.connectionId ? true : (here?.accounts?.[here.agentAccounts?.[agent.id] ?? "default"] ?? null);
    }
    return { possible, inComputer, signedIn, computerId: comp?.id ?? null };
  });

  /** Open a sign-in for the agent's harness on its VM's screen, and give the caller control to finish it. */
  app.post("/api/agents/:id/signin", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const agent = store.agent((req.params as { id: string }).id);
    if (!agent || agent.workspaceId !== c.workspaceId) return reply.code(404).send({ error: "agent not found" });
    const comp = agent.computerId ? own(c, agent.computerId) : null;
    if (!comp || comp.kind !== "vm") return reply.code(400).send({ error: "it needs a VM to sign in on" });
    try {
      await computers.act(comp, { action: "signin", harness: agent.harness }, { kind: "user", id: "system" }, { timeoutMs: 10 * 60_000 });
      computers.take(comp, c.actor.id, undefined, { signin: true });
      return { computerId: comp.id };
    } catch (err) {
      return fail(reply, err);
    }
  });

  // --- an agent's own computer ---------------------------------------------------------------------

  /** `onDemand`: a task that needs a screen, so an agent with none can get the shared one now (shareOnDemand). */
  const myComputer = (c: Caller, reply: FastifyReply, onDemand = false): Computer | null => {
    const agent = store.agent(c.actor.id);
    const comp = agent?.computerId ? store.computer(agent.computerId) : onDemand && agent ? (shareOnDemand(hub, agent.id) ?? undefined) : undefined;
    if (!comp) {
      reply.code(404).send({ error: "you don't have a computer; a person can give you one on your page in Bubble AI (Agents → Computer)" });
      return null;
    }
    return comp;
  };

  app.get("/api/computers/mine", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    if (c.actor.kind !== "agent") return reply.code(403).send({ error: "agents only" });
    const comp = myComputer(c, reply);
    return comp ? computers.view(comp) : undefined;
  });

  app.post("/api/computers/mine/act", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    if (c.actor.kind !== "agent") return reply.code(403).send({ error: "agents only" });
    const borrowing = !!(req.body as { on?: unknown })?.on;
    // a person's own computer it was allowed (Use my computers) doesn't need one of its own
    const comp = borrowing ? null : myComputer(c, reply, true);
    if (!borrowing && !comp) return;
    const action = parse(ComputerAction, (req.body as { action?: unknown })?.action, reply);
    if (!action) return;
    // only the hub decides that a localhost page means the device the VM runs on
    if (action.action === "open") delete action.viaHost;
    // a command's Vault values come from vault_run, never from the agent itself
    if (action.action === "run") delete action.secretEnv;
    if (["destroy", "stop", "signin", "fill_login", "focused", "inspect"].includes(action.action))
      return reply.code(403).send({ error: action.action === "signin" ? "people sign harnesses in; use computer_ask_human" : action.action === "fill_login" ? "use login_fill: Bubble AI fills logins from the password manager" : action.action === "focused" ? "which box has focus is only for recording what a person does" : action.action === "inspect" ? "that's for a person pointing at things; take a screenshot, or use your browser tools" : "only people can stop or remove a computer" });
    const extra = parse(z.object({ on: z.string().trim().min(1).max(100).optional(), why: z.string().max(2000).optional() }), { on: (req.body as { on?: unknown })?.on, why: (req.body as { why?: unknown })?.why }, reply);
    if (!extra) return;
    try {
      // its computer is a person's own computer its AI doesn't run on: that's using it with their OK too
      const away = !extra.on && comp?.kind === "device" && comp.nodeId && comp.nodeId !== store.agent(c.actor.id)?.nodeId ? comp.nodeId : undefined;
      // one of the person's own computers, when they allowed it (Use my computers)
      const on = extra.on ?? away;
      if (on) {
        const agent = store.agent(c.actor.id)!;
        const requester = h.requesterOf(c);
        const run = hub.runFor(agent.id, req.headers["x-wisp-run"]);
        const screen = hub.deviceUse.use(agent, on, requester, extra.why ?? "", action, { runId: run?.id ?? null });
        const result = await computers.act(screen, action, c.actor, { requester, borrowed: true });
        hub.deviceUse.noteUse(run?.id, screen.nodeId!);
        return result;
      }
      if (action.action === "open") {
        const local = localPage(store.agent(c.actor.id)!, comp!, action.target);
        if (local === "unreachable") return reply.code(409).send({ error: unreachableLocal(store, store.agent(c.actor.id)!, comp!, action.target) });
        if (local === "via-host") return await computers.act(comp!, { ...action, viaHost: true }, c.actor, { requester: h.requesterOf(c) });
      }
      return await computers.act(comp!, action, c.actor, { requester: h.requesterOf(c) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  /** Draw on its own computer's screen, for the people watching it. */
  app.post("/api/computers/mine/marks", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    if (c.actor.kind !== "agent") return reply.code(403).send({ error: "agents only" });
    const comp = myComputer(c, reply);
    if (!comp) return;
    const body = parse(ComputerMarkRequest, req.body, reply);
    if (!body) return;
    try {
      computers.draw(comp, c.actor.id, hub.runFor(c.actor.id, req.headers["x-wisp-run"])?.id ?? null, body);
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /**
   * May this agent act on its computer now? Its browser tools run inside the VM, where Bubble AI doesn't
   * see each click, so they ask first (browser-proxy.ts): refused while a person has its screen, in the
   * same words as its other computer tools. `ending`: they're only stopping, and would close its tab.
   */
  app.get("/api/computers/mine/free", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    if (c.actor.kind !== "agent") return reply.code(403).send({ error: "agents only" });
    const comp = myComputer(c, reply);
    if (!comp) return;
    const q = req.query as { acting?: string; ending?: string };
    try {
      if (q.ending === "1") return { ok: true, ...computers.leaving(comp, c.actor.id) };
      computers.checkFree(comp, c.actor.id);
    } catch (err) {
      return fail(reply, err);
    }
    // it's working on it again, so a hand it asked for isn't needed any more
    computers.dropHelp(comp.id, c.actor.id);
    return { ok: true, ...computers.browsing(comp, c.actor.id, q.acting === "1") };
  });

  /** The person's own computers this agent may use, and how (Use my computers). */
  app.get("/api/computers/mine/devices", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    if (c.actor.kind !== "agent") return reply.code(403).send({ error: "agents only" });
    const agent = store.agent(c.actor.id);
    return agent ? hub.deviceUse.list(agent) : [];
  });

  /** The person's devices this agent may use, with whether each is on, its OS, and what it may do there (devices_list). */
  app.get("/api/devices/mine", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    if (c.actor.kind !== "agent") return reply.code(403).send({ error: "agents only" });
    const agent = store.agent(c.actor.id);
    return agent ? hub.deviceUse.describe(agent) : { runsOn: null, devices: [] };
  });

  /**
   * An agent suggesting this chat moves to another device (heavy work belongs there). It asks the
   * device's owner with a card; only a yes moves it (see the approvals' decide, and chat-placement.ts).
   */
  app.post("/api/chats/move", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    if (c.actor.kind !== "agent") return reply.code(403).send({ error: "agents only" });
    const body = parse(z.object({ device: z.string().trim().min(1).max(100), handoff: z.string().trim().min(1).max(6000), why: z.string().max(1000).default("") }), req.body, reply);
    if (!body) return;
    try {
      return hub.placements.suggest(store.agent(c.actor.id)!, body.device, body.handoff, body.why, hub.runFor(c.actor.id, req.headers["x-wisp-run"]));
    } catch (err) {
      return fail(reply, err);
    }
  });

  /**
   * Every screen this agent can work on, for its tools: its own computer, the person's own computers
   * it may use (Use my computers), and whether the shared computer would be made for it on demand.
   */
  app.get("/api/computers/mine/choices", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    if (c.actor.kind !== "agent") return reply.code(403).send({ error: "agents only" });
    const agent = store.agent(c.actor.id);
    if (!agent) return reply.code(404).send({ error: "agent not found" });
    const own = agent.computerId ? store.computer(agent.computerId) : undefined;
    return { own: own ? computers.view(own) : null, devices: hub.deviceUse.list(agent), onDemand: !own && mayShareOnDemand(hub, agent.id) };
  });

  app.post("/api/computers/mine/help", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    if (c.actor.kind !== "agent") return reply.code(403).send({ error: "agents only" });
    const comp = myComputer(c, reply);
    if (!comp) return;
    const body = parse(z.object({ request: z.string().trim().min(1).max(2000) }), req.body, reply);
    if (!body) return;
    const where = hub.whereIs(c.actor.id);
    if (!where) return reply.code(409).send({ error: "nobody to ask: this workspace has no owner" });
    const msg = computers.requestHelp(comp, c.actor.id, body.request, where);
    return { ok: true, messageId: msg.id };
  });

  // --- approvals ------------------------------------------------------------------------------

  app.post("/api/approvals", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    if (c.actor.kind !== "agent") return reply.code(403).send({ error: "agents ask for approval; people give it" });
    const body = parse(z.object({ summary: z.string().trim().min(1).max(300), details: z.string().max(20_000).default("") }), req.body, reply);
    if (!body) return;
    const where = hub.whereIs(c.actor.id);
    if (!where) return reply.code(409).send({ error: "nobody to ask: this workspace has no owner" });
    const approval = store.createApproval({ workspaceId: c.workspaceId, agentId: c.actor.id, ...where, ...body });
    hub.macWork.asking(c.actor.id, req, approval.id);
    hub.postMessage({ ...where, author: c.actor, body: `Can I go ahead? ${body.summary}`, parts: [{ type: "approval", approvalId: approval.id }], route: false });
    hub.broadcast(c.workspaceId, { type: "approval", approval }, hub.audience(approval.channelId));
    return approval;
  });

  /** An agent asks for full access to the computer it runs on. */
  app.post("/api/full-access", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    if (c.actor.kind !== "agent") return reply.code(403).send({ error: "agents ask for full access; people give it, at the computer" });
    const body = parse(z.object({ say: z.string().trim().min(1).max(600), task: z.string().trim().min(1).max(120) }), req.body, reply);
    if (!body) return;
    try {
      return { text: hub.fullAccess.ask(store.agent(c.actor.id)!, body.say, body.task, hub.requester(c.actor)) };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /** What one agent may do on a device: its owner's call. Full access is only taken back here, never given. */
  app.put("/api/nodes/:id/levels/:agentId", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const p = req.params as { id: string; agentId: string };
    const node = store.node(p.id);
    const agent = store.agent(p.agentId);
    if (!node || node.workspaceId !== c.workspaceId || !agent || agent.workspaceId !== c.workspaceId) return reply.code(404).send({ error: "not found" });
    if (node.ownerId !== c.actor.id) return reply.code(403).send({ error: `Only ${node.ownerId ? (store.user(node.ownerId)?.name ?? "its owner") : "its owner"} decides what agents may do on ${node.name}` });
    const body = parse(z.object({ level: z.enum(["none", "read-only", "edit", "full"]) }), req.body, reply);
    if (!body) return;
    try {
      hub.fullAccess.set(agent, node.id, body.level);
    } catch (err) {
      return fail(reply, err);
    }
    return hub.fullAccess.level(store.agent(agent.id)!, node.id);
  });

  /** An approval is part of the conversation it was asked in: only people who can see that see it. */
  const canSeeApproval = (c: Caller, a: { workspaceId: string; channelId: string }) => a.workspaceId === c.workspaceId && !!channelVisible(c, a.channelId);

  app.get("/api/approvals", async (req, reply) => {
    const c = need(req, reply, { user: true });
    if (!c) return;
    const status = (req.query as { status?: string }).status;
    return store.approvals(c.workspaceId, status === "pending" || status === "approved" || status === "denied" ? status : undefined).filter((a) => canSeeApproval(c, a));
  });

  app.get("/api/approvals/:id", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    const a = store.approval((req.params as { id: string }).id);
    if (!a || !canSeeApproval(c, a)) return reply.code(404).send({ error: "not found" });
    return a;
  });

  app.post("/api/approvals/:id/decide", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const a = store.approval((req.params as { id: string }).id);
    if (!a || !canSeeApproval(c, a)) return reply.code(404).send({ error: "not found" });
    const body = parse(z.object({ approve: z.boolean(), note: z.string().max(4000).default(""), always: z.boolean().optional(), code: SCREEN_CODE.optional(), text: z.string().min(1).max(4000).optional() }), req.body, reply);
    if (!body) return;
    if (a.status !== "pending") return reply.code(409).send({ error: `already ${a.status}` });
    const agent = store.agent(a.agentId);
    const note = body.note.trim() ? ` ${body.note.trim()}` : "";
    if (a.login) {
      // a login from the password manager is the call of whoever connected it
      const ask = a.login;
      const owner = store.user(ask.ownerId)?.name ?? "whoever connected the password manager";
      if (c.actor.id !== ask.ownerId) return reply.code(403).send({ error: `Only ${owner} can let agents use the ${ask.title} login` });
      const decided = store.decideApproval(a.id, body.approve ? "approved" : "denied", c.actor.id, body.note)!;
      hub.broadcast(c.workspaceId, { type: "approval", approval: decided }, hub.audience(a.channelId));
      // filling happens after answering, so the card doesn't wait on the computer
      void hub.logins.decide(a, body.approve, !!body.always, c.actor.id).then((verdict) => {
        if (agent && store.channel(a.channelId)) hub.answerApproval(a, c.actor, `${verdict}${note}`, ask.requestedBy ?? c.actor.id);
      });
      return decided;
    }
    if (a.device) {
      // using a person's own computer is theirs to allow
      const ask = a.device;
      const who = store.user(ask.ownerId)?.name ?? "its owner";
      if (c.actor.id !== ask.ownerId) return reply.code(403).send({ error: `Only ${who} can let agents use ${ask.deviceName}` });
      let verdict: string;
      try {
        verdict = await hub.deviceUse.decide(a, body.approve, body.code);
      } catch (err) {
        return fail(reply, err);
      }
      const decided = store.decideApproval(a.id, body.approve ? "approved" : "denied", c.actor.id, body.note)!;
      hub.broadcast(c.workspaceId, { type: "approval", approval: decided }, hub.audience(a.channelId));
      if (agent && store.channel(a.channelId)) hub.answerApproval(a, c.actor, `${verdict}${note}`);
      return decided;
    }
    if (a.fullAccess) {
      // no is said anywhere; a yes only at that computer, which tells the hub itself (FullAccess.reported)
      const ask = a.fullAccess;
      if (c.actor.id !== ask.ownerId) return reply.code(403).send({ error: `Only ${store.user(ask.ownerId)?.name ?? "its owner"} decides about ${ask.deviceName}` });
      let r: ReturnType<typeof hub.fullAccess.decide>;
      try {
        r = hub.fullAccess.decide(a, body.approve, body.note);
      } catch (err) {
        return fail(reply, err);
      }
      hub.broadcast(c.workspaceId, { type: "approval", approval: r.decided }, hub.audience(a.channelId));
      if (agent && store.channel(a.channelId)) hub.answerApproval(a, c.actor, `${r.verdict}${note}`);
      return r.decided;
    }
    if (a.move) {
      // running an agent on a device is its owner's call
      const ask = a.move;
      const who = store.user(ask.ownerId)?.name ?? "its owner";
      if (c.actor.id !== ask.ownerId) return reply.code(403).send({ error: `Only ${who} can move chats to ${ask.deviceName}` });
      const decided = store.decideApproval(a.id, body.approve ? "approved" : "denied", c.actor.id, body.note)!;
      hub.broadcast(c.workspaceId, { type: "approval", approval: decided }, hub.audience(a.channelId));
      const verdict = hub.placements.decide(a, body.approve);
      if (agent && store.channel(a.channelId)) hub.answerApproval(a, c.actor, `${verdict}${note}`);
      return decided;
    }
    if (a.taught) {
      // turning a schedule on is for whoever showed the task or an owner, and only for an agent they may give work
      if (body.approve && !mayGiveRoutines(hub, h.deviceOwnerOf, c, a.agentId, reply)) return;
      let verdict: string;
      try {
        verdict = hub.taught.schedules.decide(a, body.approve, c.actor.id, c.viewer.role);
      } catch (err) {
        return taughtFail(reply, err);
      }
      const decided = store.decideApproval(a.id, body.approve ? "approved" : "denied", c.actor.id, body.note)!;
      hub.broadcast(c.workspaceId, { type: "approval", approval: decided }, hub.audience(a.channelId));
      if (agent && store.channel(a.channelId)) hub.answerApproval(a, c.actor, `${verdict}${note}`);
      return decided;
    }
    if (a.apple) {
      // texts go out as the person and events are theirs: the owner of the workspace decides, like Settings → Apple
      if (c.viewer.role !== "owner") return reply.code(403).send({ error: "Only owners can answer for the Apple apps" });
      if (body.text !== undefined && a.apple.op.op !== "messages_send") return reply.code(400).send({ error: "Only a text can be edited" });
      // the card shows what was actually sent
      if (body.approve && body.text !== undefined) store.db.prepare("UPDATE approvals SET apple_json = ? WHERE id = ?").run(JSON.stringify({ ...a.apple, bubble: body.text }), a.id);
      const decided = store.decideApproval(a.id, body.approve ? "approved" : "denied", c.actor.id, body.note)!;
      hub.broadcast(c.workspaceId, { type: "approval", approval: decided }, hub.audience(a.channelId));
      void hub.apple.decide(a, body.approve, body.approve ? body.text : undefined).then((verdict) => {
        if (agent && store.channel(a.channelId)) hub.answerApproval(a, c.actor, `${verdict}${note}`, a.apple!.requestedBy ?? c.actor.id);
      });
      return decided;
    }
    if (a.storage) {
      // changing files on the workspace's storage is an owner's call, like setting the storage up
      if (c.viewer.role !== "owner") return reply.code(403).send({ error: "Only owners can let agents change files on storage" });
      const decided = store.decideApproval(a.id, body.approve ? "approved" : "denied", c.actor.id, body.note)!;
      hub.broadcast(c.workspaceId, { type: "approval", approval: decided }, hub.audience(a.channelId));
      void hub.storage.decide(a, body.approve, !!body.always).then((verdict) => {
        if (agent && store.channel(a.channelId)) hub.answerApproval(a, c.actor, `${verdict}${note}`, a.storage!.requestedBy ?? c.actor.id);
      });
      return decided;
    }
    if (a.mods) {
      // turning on mods is an owner's call, like Settings → Mods
      if (c.viewer.role !== "owner") return reply.code(403).send({ error: "Only owners can add these" });
      const decided = store.decideApproval(a.id, body.approve ? "approved" : "denied", c.actor.id, body.note)!;
      hub.broadcast(c.workspaceId, { type: "approval", approval: decided }, hub.audience(a.channelId));
      const verdict = decideModsApproval(hub, a, body.approve);
      if (agent && store.channel(a.channelId)) hub.answerApproval(a, c.actor, `${verdict}${note}`, a.mods.requestedBy);
      return decided;
    }
    if (a.mod) {
      // code an agent wrote: adding it is an owner's call, like POST /api/mods
      if (c.viewer.role !== "owner") return reply.code(403).send({ error: "Only owners can add mods" });
      let verdict = `Don't add the mod "${a.mod.name}": nothing changed.`;
      try {
        // installs before the card is marked, so a yes that can't be done stays open
        if (body.approve) verdict = installProposal(hub, a);
      } catch (err) {
        if (err instanceof ProposalError) return reply.code(err.status).send({ error: err.message });
        throw err;
      }
      const decided = store.decideApproval(a.id, body.approve ? "approved" : "denied", c.actor.id, body.note)!;
      hub.broadcast(c.workspaceId, { type: "approval", approval: decided }, hub.audience(a.channelId));
      if (agent && store.channel(a.channelId)) hub.answerApproval(a, c.actor, `${verdict}${note}`, a.mod.requestedBy);
      return decided;
    }
    const decided = store.decideApproval(a.id, body.approve ? "approved" : "denied", c.actor.id, body.note)!;
    hub.broadcast(c.workspaceId, { type: "approval", approval: decided }, hub.audience(a.channelId));
    if (a.report) {
      // sending happens after answering, so the card doesn't wait on the internet
      void hub.reports.decide(a, body.approve).then((verdict) => {
        if (agent && store.channel(a.channelId)) hub.answerApproval(a, c.actor, `${verdict}${note}`);
      });
      return decided;
    }
    if (a.flow) {
      // an ask-me step of a team's flow: the team moves on (or goes back with your note) instead of an agent being told
      hub.flows.askDecided(a, body.approve, body.note, c.actor.id);
      return decided;
    }
    if (agent && store.channel(a.channelId)) {
      const verdict = body.approve ? `Approved: go ahead with "${a.summary}".` : `Don't do "${a.summary}".`;
      hub.answerApproval(a, c.actor, `${verdict}${note}`);
    }
    return decided;
  });

  // --- routines -------------------------------------------------------------------------------

  const seesRoutine = (c: Caller, r: Routine) => maySeeRoutine(hub, channelVisible, c, r);
  const routineFor = (c: Caller, routineId: string, reply: FastifyReply) => {
    const r = store.routine(routineId);
    if (!r || r.workspaceId !== c.workspaceId || !seesRoutine(c, r)) {
      reply.code(404).send({ error: "routine not found" });
      return null;
    }
    return r;
  };

  /** A routine as anyone here may see it. What fills in a taught task is on its own page, for the people who see that (taught.ts). */
  const shownRoutine = <T extends { taughtInputs?: unknown }>({ taughtInputs: _theirs, ...r }: T) => r;

  app.get("/api/routines", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    const agentId = c.actor.kind === "agent" ? c.actor.id : (req.query as { agent?: string }).agent;
    const latest = store.db.prepare(`SELECT r.status FROM runs r JOIN messages m ON m.id = r.trigger_message_id JOIN channels ch ON ch.id = m.channel_id
      WHERE r.agent_id = ? AND ch.workspace_id = ? AND EXISTS
      (SELECT 1 FROM json_each(m.parts_json) part WHERE json_extract(part.value, '$.type') = 'routine' AND json_extract(part.value, '$.routineId') = ?)
      ORDER BY r.created_at DESC, r.rowid DESC LIMIT 1`);
    return store.routines(c.workspaceId, agentId || undefined).filter((r) => seesRoutine(c, r)).map(r => ({ ...shownRoutine(r), lastRunStatus: (latest.get(r.agentId, c.workspaceId, r.id) as {status:string} | undefined)?.status ?? null }));
  });

  const gives = (c: Caller, agentId: string, reply: FastifyReply) => mayGiveRoutines(hub, h.deviceOwnerOf, c, agentId, reply);
  const schedules = hub.taught.schedules;

  /** People write a routine's steps themselves (or agents save what they learned: see /save). */
  app.post("/api/routines", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const body = parse(z.object({ agentId: z.string(), name: NAME, steps: z.string().max(50_000), schedule: SCHEDULE.nullable().default(null), timezone: TIMEZONE.default("UTC"), channelId: z.string().nullable().default(null) }), req.body, reply);
    if (!body) return;
    const agent = store.agent(body.agentId);
    if (!agent || agent.workspaceId !== c.workspaceId) return reply.code(400).send({ error: "unknown agent" });
    if (!gives(c, agent.id, reply)) return;
    if (body.channelId && !h.channelVisible(c, body.channelId)) return reply.code(400).send({ error: "unknown channel" });
    // one that does a taught task runs only a version a person looked over (taught-schedule.ts)
    const task = schedules.named(agent.id, body.steps);
    try {
      if (task) schedules.refuseMine(task, body.schedule);
    } catch (e) {
      return taughtFail(reply, e);
    }
    const notePath = `agents/${agent.id}/routines/${routineSlug(body.name)}-${Date.now().toString(36)}.md`;
    await hub.vault(c.workspaceId).write(notePath, body.steps.trim().startsWith("#") ? body.steps : `# ${body.name}\n\n${body.steps}\n`, h.commitAuthor(c), `Routine "${body.name}" for @${agent.handle}`);
    const reviewed = !!task && schedules.reviewed(task);
    const r = store.createRoutine({ workspaceId: c.workspaceId, agentId: agent.id, name: body.name, notePath, schedule: body.schedule, timezone: body.timezone, channelId: body.channelId, status: "ready", createdBy: c.actor, ...(task ? { taughtId: task.id, taughtVersion: reviewed ? task.version : null, enabled: !body.schedule || reviewed } : {}) });
    if (task && body.schedule && !reviewed) schedules.ask(task, r, schedules.homeChat(task, r, { channelId: body.channelId ?? store.dmChannel(c.workspaceId, c.actor.id, agent.id).id, threadId: null }));
    if (task) hub.taught.changed(task);
    hub.broadcast(c.workspaceId, { type: "routines_changed" });
    return r;
  });

  app.patch("/api/routines/:id", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const found = routineFor(c, (req.params as { id: string }).id, reply);
    if (!found || !gives(c, found.agentId, reply)) return;
    const body = parse(z.object({ name: NAME, schedule: SCHEDULE.nullable(), timezone: TIMEZONE, channelId: z.string().nullable(), enabled: z.boolean() }).partial(), req.body, reply);
    if (!body) return;
    if (body.channelId && !h.channelVisible(c, body.channelId)) return reply.code(400).send({ error: "unknown channel" });
    const task = await schedules.adopt(found);
    const r = store.routine(found.id)!;
    // nobody has looked it over: its schedule can be set, but it stays off until someone does
    const unseen = !!task && r.taughtVersion == null;
    if (task) {
      const schedule = body.schedule !== undefined ? body.schedule : r.schedule;
      try {
        if (body.schedule !== undefined || body.enabled) schedules.refuseMine(task, schedule);
      } catch (e) {
        return taughtFail(reply, e);
      }
      if (unseen && body.enabled) return reply.code(409).send({ error: `Look it over first: open ${hub.taught.name(task)} and turn on its schedule there.` });
    }
    const updated = store.updateRoutine(r.id, { ...body, ...(unseen && body.schedule ? { enabled: false } : {}) })!;
    if (unseen && (body.schedule !== undefined || body.timezone !== undefined)) {
      if (updated.schedule) schedules.ask(task, updated, schedules.homeChat(task, updated, { channelId: updated.channelId ?? store.dmChannel(c.workspaceId, c.actor.id, r.agentId).id, threadId: null }));
      else schedules.closeCards({ routineId: r.id }, "denied", c.actor.id, "It no longer has a schedule.");
    }
    if (task) hub.taught.changed(task);
    hub.broadcast(c.workspaceId, { type: "routines_changed" });
    return shownRoutine(updated);
  });

  app.delete("/api/routines/:id", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const r = routineFor(c, (req.params as { id: string }).id, reply);
    if (!r || !gives(c, r.agentId, reply)) return;
    if (r.taughtId) schedules.closeCards({ routineId: r.id }, "denied", c.actor.id, "The routine was removed.");
    store.deleteRoutine(r.id);
    const task = r.taughtId ? hub.taught.rows.get(r.taughtId) : undefined;
    if (task) hub.taught.changed(task);
    hub.broadcast(c.workspaceId, { type: "routines_changed" });
    return { ok: true };
  });

  app.post("/api/routines/:id/run", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    if (c.actor.kind === "user" && c.viewer.role === "guest") return reply.code(403).send({ error: "guests can't run routines" });
    const r = routineFor(c, (req.params as { id: string }).id, reply);
    if (!r) return;
    if (r.status !== "ready") return reply.code(409).send({ error: "the agent is still learning this one" });
    const why = await schedules.runRefusal(r, c.actor.kind);
    if (why) return reply.code(409).send({ error: why });
    const msg = hub.routines.run(store.routine(r.id)!, c.actor);
    if (!msg) return reply.code(409).send({ error: "no channel to run it in" });
    return { ok: true, messageId: msg.id, channelId: msg.channelId };
  });

  /**
   * Teach a task, from apps that record the old way (every iPhone app so far): it becomes a taught task
   * (taught.ts). Those apps have no page to read and save its plan on, and say it ends in a skill, so it does:
   * the plan is saved as soon as it passes its checks.
   */
  app.post("/api/routines/teach", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const body = parse(z.object({ agentId: z.string(), name: NAME, computerId: z.string().nullable().default(null), steps: z.array(STEP).min(1).max(500), durationMs: z.number().int().min(0).max(24 * 3600_000), narration: z.string().max(10_000).optional(), screen: z.object({ width: z.number().positive().max(100_000), height: z.number().positive().max(100_000) }).optional() }), req.body, reply);
    if (!body) return;
    const agent = store.agent(body.agentId);
    if (!agent || agent.workspaceId !== c.workspaceId) return reply.code(400).send({ error: "unknown agent" });
    if (!gives(c, agent.id, reply)) return;
    if (body.computerId && !own(c, body.computerId)) return reply.code(400).send({ error: "unknown computer" });
    if (body.steps.some((s) => s.imageFileId && !ownPicture(store, c, s.imageFileId))) return reply.code(400).send({ error: "That picture isn't one you took" });
    try {
      const { task, channelId, threadId, messageId } = hub.taught.create({ agent, userId: c.actor.id, savesItself: true, incoming: fromOldRecorder({ ...body, steps: body.steps as RecordedStep[] }) });
      return { name: body.name, channelId, messageId, threadId, taskId: task.id };
    } catch (e) {
      return taughtFail(reply, e);
    }
  });

  /** An agent saves the steps of a routine it learned (or a new one it was asked to keep). */
  app.post("/api/routines/save", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    if (c.actor.kind !== "agent") return reply.code(403).send({ error: "agents only; people use PATCH /api/routines/:id" });
    const body = parse(z.object({ routineId: z.string().optional(), name: NAME.optional(), steps: z.string().min(1).max(50_000), schedule: SCHEDULE.nullable().optional(), timezone: TIMEZONE.optional() }), req.body, reply);
    if (!body) return;
    const agent = store.agent(c.actor.id)!;
    let r = body.routineId ? routineFor(c, body.routineId, reply) : null;
    if (body.routineId && !r) return;
    if (!r && !body.name) return reply.code(400).send({ error: "name a new routine" });
    const notePath = r?.notePath ?? `agents/${agent.id}/routines/${routineSlug(body.name!)}-${Date.now().toString(36)}.md`;
    const name = body.name ?? r!.name;
    const content = body.steps.trim().startsWith("#") ? body.steps : `# ${name}\n\n${body.steps}\n`;
    const task = schedules.followed(agent.id, body.steps, r?.taughtId);
    const schedule = body.schedule !== undefined ? body.schedule : (r?.schedule ?? null);
    try {
      if (task) schedules.refuseMine(task, schedule);
    } catch (e) {
      return taughtFail(reply, e);
    }
    const before = task && r ? await hub.vault(c.workspaceId).read(r.notePath).then((n) => n.content, () => null) : null;
    await hub.vault(c.workspaceId).write(notePath, content, { name: `@${agent.handle}`, email: `${agent.handle}@agents.wisp` }, `Routine "${name}"`);
    // an agent changing what a schedule does, or when, switches it off until its person says yes again
    const changed = !!task && (!r || !r.taughtId || before?.trim() !== content.trim() || schedule !== r.schedule || (!!body.timezone && body.timezone !== r.timezone));
    const off = changed && !!schedule;
    if (r) r = store.updateRoutine(r.id, { name, status: "ready", ...(body.schedule !== undefined ? { schedule: body.schedule } : {}), ...(body.timezone ? { timezone: body.timezone } : {}), ...(task ? { taughtId: task.id } : {}), ...(off ? { enabled: false, taughtVersion: null } : {}) })!;
    else {
      // a routine an agent keeps is for the person who asked for it: on schedule it runs on their behalf, as if they'd
      // asked again, and its runs go to their chat with the agent
      const asker = h.requesterOf(c);
      const person = asker && store.role(c.workspaceId, asker) ? asker : null;
      r = store.createRoutine({ workspaceId: c.workspaceId, agentId: agent.id, name, notePath, schedule: body.schedule ?? null, timezone: body.timezone ?? "UTC", channelId: null, status: "ready", createdBy: person ? { kind: "user", id: person } : c.actor, ...(task ? { taughtId: task.id, taughtVersion: null, enabled: !off } : {}) });
    }
    if (task && changed) {
      if (off) schedules.ask(task, r, schedules.homeChat(task, r, hub.whereIs(agent.id)));
      else schedules.closeCards({ routineId: r.id }, "denied", "system", "It no longer has a schedule.");
      hub.taught.changed(task);
    }
    hub.broadcast(c.workspaceId, { type: "routines_changed" });
    return task && r.schedule && !r.enabled && r.taughtVersion == null ? { ...r, waiting: `It's off until ${hub.taught.personName(task.createdBy)} says yes on the card in your chat.` } : r;
  });

  // --- settings -------------------------------------------------------------------------------

  /** Simple (agents share one computer, Bubble AI places them) or Advanced, and the shared computer if there is one. */
  const placement = (workspaceId: string) => {
    const def = sharedComputer(hub, workspaceId, false)?.id ?? null;
    return {
      advanced: advancedOn(store, workspaceId),
      // the default shared computer (what older clients read)
      sharedComputerId: def,
      sharedComputers: sharedComputers(store, workspaceId).map((x) => ({ id: x.id, name: x.name, nodeId: x.nodeId, default: x.id === def })),
    };
  };

  /** Every shared computer of the workspace, the default first, and which one that is. */
  app.get("/api/computers/shared", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    return { computers: sharedComputers(store, c.workspaceId).map((x) => computers.view(x)), defaultId: sharedComputer(hub, c.workspaceId, false)?.id ?? null };
  });

  /** One more shared computer, on a device that can run it (default: where the first one would go). */
  app.post("/api/computers/shared/new", async (req, reply) => {
    const c = need(req, reply, { owner: true });
    if (!c) return;
    const body = parse(z.object({ name: NAME, nodeId: z.string().max(100).nullish() }), req.body, reply);
    if (!body) return;
    try {
      return computers.view(createSharedComputer(hub, c.workspaceId, c.actor.id, body));
    } catch (err) {
      return fail(reply, err);
    }
  });

  /** The workspace's shared computer, made (off, as a record) if there isn't one yet: owners' agents switch to it. */
  app.post("/api/computers/shared", async (req, reply) => {
    const c = need(req, reply, { owner: true });
    if (!c) return;
    // made only on a device this person may use: the same rule as /shared/new and a VM of one's own
    try {
      return computers.view(sharedComputerFor(hub, c.workspaceId, c.actor.id));
    } catch (err) {
      return fail(reply, err);
    }
  });

  /** First run, "Where should it work?": the shared desktop, the device it runs on, or no screen; also the default from then on. */
  app.post("/api/agents/:id/where", async (req, reply) => {
    const c = need(req, reply, { owner: true });
    if (!c) return;
    const body = parse(z.object({ where: z.enum(["shared", "device", "none"]), computerId: z.string().max(100).optional(), nodeId: z.string().min(1).max(64).optional() }), req.body, reply);
    if (!body) return;
    const agent = store.agent((req.params as { id: string }).id);
    if (!agent || agent.workspaceId !== c.workspaceId) return reply.code(404).send({ error: "agent not found" });
    try {
      const placed = placeAgent(hub, agent.id, body.where, c.actor.id, { computerId: body.computerId, nodeId: body.nodeId });
      const comp = placed.computerId ? store.computer(placed.computerId) : undefined;
      return { agent: placed, computer: comp ? computers.view(comp) : null, state: computerState(hub, placed.id, c.actor.id) };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /**
   * An agent's computer: what it is now, whether it can be used (and if not, why, and whether trying
   * again may help), where its AI runs, and what it could switch to. One answer for every app.
   */
  app.get("/api/agents/:id/computer", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const agent = store.agent((req.params as { id: string }).id);
    if (!agent || agent.workspaceId !== c.workspaceId) return reply.code(404).send({ error: "agent not found" });
    return computerState(hub, agent.id, c.actor.id);
  });

  /**
   * Switch an agent's computer: { kind: "shared" } | { kind: "device", nodeId? } | { kind: "none" }.
   * Only where its desktop, terminal and file actions run changes; its AI, chats and settings stay.
   * Sending the same pick again tries again (the shared computer that couldn't start, say).
   */
  const putComputer = async (req: FastifyRequest, reply: FastifyReply, retry: boolean) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const agent = store.agent((req.params as { id: string }).id);
    if (!agent || agent.workspaceId !== c.workspaceId) return reply.code(404).send({ error: "agent not found" });
    if (!mayChangeComputer(hub, agent, c.actor.id)) return reply.code(403).send({ error: `Only an owner, or whoever made @${agent.handle}, can change its computer.` });
    const owner = h.deviceOwnerOf(agent);
    if (owner && owner !== c.actor.id) return reply.code(403).send({ error: `@${agent.handle} runs directly on ${store.user(owner)?.name ?? "its owner"}'s device, so only they can change it.` });
    let pick: ComputerPick | null;
    if (retry) {
      const now = currentComputer(hub, agent);
      pick = now.kind === "shared" ? { kind: "shared" } : now.kind === "device" && now.nodeId ? { kind: "device", nodeId: now.nodeId } : null;
      if (!pick) {
        // its own VM that failed: start it again
        const comp = agent.computerId ? store.computer(agent.computerId) : undefined;
        if (comp && (comp.status === "error" || comp.status === "stopped")) computers.startInBackground(comp);
        return computerState(hub, agent.id, c.actor.id);
      }
    } else {
      pick = parse(z.discriminatedUnion("kind", [z.object({ kind: z.literal("shared"), computerId: z.string().max(100).optional() }), z.object({ kind: z.literal("device"), nodeId: z.string().min(1).max(64).optional() }), z.object({ kind: z.literal("none") })]), req.body, reply) ?? null;
      if (!pick) return;
    }
    try {
      const before = agent.computerId;
      const after = setAgentComputer(hub, agent.id, pick, c.actor.id);
      // a device that's back, or a pick made again: work that waited for a computer can go
      if (after.computerId !== before || retry) hub.dispatchQueued(after.id);
      return computerState(hub, agent.id, c.actor.id);
    } catch (err) {
      return fail(reply, err);
    }
  };
  app.put("/api/agents/:id/computer", (req, reply) => putComputer(req, reply, false));
  app.post("/api/agents/:id/computer/retry", (req, reply) => putComputer(req, reply, true));

  app.get("/api/settings/computers", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const key = store.setting(c.workspaceId, "orgo.apiKey");
    return { orgo: { configured: !!key, hint: key ? `…${key.slice(-4)}` : null }, defaults: computerDefaults(hub, c.workspaceId), ...placement(c.workspaceId) };
  });

  app.put("/api/settings/computers", async (req, reply) => {
    const c = need(req, reply, { owner: true });
    if (!c) return;
    const body = parse(
      z.object({ orgoApiKey: z.string().trim().max(300).nullable(), vmSize: z.enum(["small", "medium", "large"]), controlIdleMinutes: z.number().int().min(1).max(240), advanced: z.boolean(), defaultSharedId: z.string().max(100) }).partial(),
      req.body,
      reply,
    );
    if (!body) return;
    if (body.defaultSharedId) {
      try {
        setDefaultShared(store, c.workspaceId, body.defaultSharedId);
      } catch (err) {
        return fail(reply, err);
      }
    }
    if (body.vmSize) store.setSetting(c.workspaceId, "computers.vmSize", body.vmSize);
    if (body.controlIdleMinutes) store.setSetting(c.workspaceId, "computers.controlIdleMinutes", String(body.controlIdleMinutes));
    // Advanced: owners choose where each agent runs; back to Simple, agents waiting for a computer get the shared one
    if (body.advanced !== undefined) {
      store.setSetting(c.workspaceId, ADVANCED_KEY, body.advanced ? "true" : null);
      if (!body.advanced) adoptShared(hub, c.workspaceId);
      hub.broadcast(c.workspaceId, { type: "agents_changed" });
    }
    if (body.orgoApiKey === undefined) {
      const key = store.setting(c.workspaceId, "orgo.apiKey");
      return { orgo: { configured: !!key, hint: key ? `…${key.slice(-4)}` : null }, defaults: computerDefaults(hub, c.workspaceId), ...placement(c.workspaceId) };
    }
    if (body.orgoApiKey) {
      // check the key before saving it
      try {
        await new OrgoClient(body.orgoApiKey, hub.fetchImpl).request("GET", "/workspaces", undefined, 20_000);
      } catch (err) {
        return reply.code(400).send({ error: `Orgo didn't accept that key: ${(err as Error).message}` });
      }
    }
    store.setSetting(c.workspaceId, "orgo.apiKey", body.orgoApiKey || null);
    for (const comp of store.computers(c.workspaceId).filter((x) => x.kind === "orgo")) computers.changed(comp.id);
    return { orgo: { configured: !!body.orgoApiKey, hint: body.orgoApiKey ? `…${body.orgoApiKey.slice(-4)}` : null }, defaults: computerDefaults(hub, c.workspaceId), ...placement(c.workspaceId) };
  });

  // --- bringing in existing agents ---------------------------------------------------------------

  app.post("/api/nodes/:id/discover", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const node = store.node((req.params as { id: string }).id);
    if (!node || node.workspaceId !== c.workspaceId) return reply.code(404).send({ error: "device not found" });
    if (node.ownerId !== c.actor.id && !node.shared) return reply.code(403).send({ error: `only the person who connected ${node.name} can look for agents on it` });
    if (!hub.sendToNode(node.id, { type: "discover" })) return reply.code(503).send({ error: "the device is offline" });
    return { ok: true };
  });

  /** Make a Bubble AI agent from one that already exists on a device: its soul, instructions and notes come along. */
  app.post("/api/agents/import", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const body = parse(
      z.object({
        nodeId: z.string(),
        key: z.string().max(200),
        handle: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/),
        name: NAME.optional(),
        harness: HARNESS.optional(),
        computerId: z.string().nullable().default(null),
        headless: z.boolean().default(false),
        runIn: z.enum(["computer", "device"]).optional(),
      }),
      req.body,
      reply,
    );
    if (!body) return;
    /** Where it would go, checked before asking the device and again after (its role, sharing or the handle may change meanwhile). */
    const placementProblem = (): { status: number; error: string } | null => {
      const node = store.node(body.nodeId);
      if (!node || node.workspaceId !== c.workspaceId) return { status: 400, error: "unknown device" };
      const thinWhy = thinDeviceProblem(store, node.id);
      if (thinWhy) return { status: 409, error: thinWhy };
      if (node.ownerId !== c.actor.id && !node.shared) return { status: 403, error: `only the person who connected ${node.name} can bring in agents from it` };
      if (store.agentByHandle(c.workspaceId, body.handle)) return { status: 409, error: "handle taken" };
      if (body.computerId) {
        const comp = own(c, body.computerId);
        if (!comp) return { status: 400, error: "unknown computer" };
        const compThin = thinDeviceProblem(store, comp.nodeId);
        if (compThin) return { status: 409, error: compThin };
      }
      return null;
    };
    const before = placementProblem();
    if (before) return reply.code(before.status).send({ error: before.error });
    const node = store.node(body.nodeId)!;
    let found: DiscoveredAgent;
    try {
      found = (await computers.nodeRequest(node.id, (requestId) => ({ type: "read_agent", requestId, key: body.key }), 30_000)) as DiscoveredAgent;
    } catch (err) {
      return fail(reply, err);
    }
    const after = placementProblem();
    if (after) return reply.code(after.status).send({ error: after.error });
    const harness = body.harness ?? found.harness;
    const agent = store.createAgent({ workspaceId: c.workspaceId, handle: body.handle, name: body.name ?? found.name.slice(0, 80), harness, model: found.model ?? null, nodeId: node.id, computerId: body.computerId, instructions: (found.instructions ?? "").slice(0, 20_000) });
    // like any new agent, it remembers who brought it in and answers only them to start with
    store.updateAgent(agent.id, { settings: { respondTo: "me", createdBy: c.actor.id, ...(body.headless ? { headless: true } : {}), ...(body.runIn ? { runIn: body.runIn } : {}) } });
    const general = store.channelByName(c.workspaceId, "general");
    if (general) store.addChannelMember(general.id, { kind: "agent", id: agent.id });
    const author = h.commitAuthor(c);
    await hub.vault(c.workspaceId).write(soulPath(agent.id), found.soul?.trim() ? found.soul : soulTemplate(agent.name, agent.handle), author, `Import @${agent.handle} from ${node.name}`);
    for (const m of found.memories ?? []) {
      const name = m.name.replace(/[^\w.-]+/g, "-").replace(/\.md$/i, "");
      await hub.vault(c.workspaceId).write(`agents/${agent.id}/imported/${name}.md`, m.content, author, `Import ${m.name} for @${agent.handle}`);
    }
    await hub.ensureBuiltinSkills([agent.id]);
    greetNewAgent(hub, store.agent(agent.id)!, c.actor.id);
    return h.agentView(store.agent(agent.id)!);
  });
}

/**
 * An agent opening a localhost page (127.0.0.1:4812, localhost:3000) on a computer that isn't the
 * machine its harness runs on: that address means the person's computer where it runs, not the
 * VM. "via-host": the VM is on that same device, so it opens through it; "unreachable": it's
 * elsewhere and can't; null: not a localhost page, or the agent runs inside this computer (its
 * own localhost, a server it started there).
 */
export function localPage(agent: Agent, comp: Computer, target: string): "via-host" | "unreachable" | null {
  if (comp.kind === "device" || !loopbackHost(target)) return null;
  const runsInside = agent.computerId === comp.id && agent.settings.runIn === "computer";
  if (runsInside || !agent.nodeId) return null;
  return comp.kind === "vm" && comp.nodeId === agent.nodeId ? "via-host" : "unreachable";
}

/** What an agent hears when a localhost page can't be opened on its computer: why, and what to do instead. */
export function unreachableLocal(store: { node(id: string): { name: string } | undefined }, agent: Agent, comp: Computer, target: string): string {
  const here = (agent.nodeId && store.node(agent.nodeId)?.name) || "the person's computer";
  if (comp.kind === "window") return `${target} is a page on ${here} (localhost means the machine you run on), and your window opens public websites only. Open it with your own tools on ${here}, where you run, and tell the person in a line.`;
  return `${target} is a page on ${here} (localhost means the machine you run on), and ${comp.name} is a separate machine, so its browser can't reach it. Open it with your own tools on ${here}, where you run, or ask the person for its address on their network (like http://192.168.1.20:${new URL(/^[a-z]+:\/\//i.test(target) ? target : `http://${target}`).port || "80"}) and open that. Tell them which in a line.`;
}
