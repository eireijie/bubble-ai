import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { SCREEN_CONTENT, envVar, pickFiles, type Agent, type Message, type MessagePart, type RunCredential, type ScreenContent } from "@bubble-ai/core";
import type { Caller } from "./api.ts";
import type { Hub } from "./hub.ts";
import { localAddress } from "./model-connections.ts";
import { HOME_KEY } from "./shared-computer.ts";
import type { FileRecord } from "./store.ts";

/** These name a model "provider/model", and one from another provider is asked there, whatever the agent is connected to. */
const NAMES_PROVIDER = new Set(["opencode", "pi"]);
/** Ollama runs a model named like this on its own servers, though it's asked at the same local address. */
const ELSEWHERE = /[:-]cloud$/i;

/** What a request runs on: the device its app starts on, and the address and model that app asks. */
export interface RunsOn {
  nodeId: string | null;
  harness: string;
  /** an address its person connected themselves; null for a model company, or an app on its own sign-in */
  address: string | null;
  /** every model it may be asked for; null where that isn't settled yet */
  models: (string | null)[];
}

/** From what a request is really sent with. */
export function runsOn(agent: Pick<Agent, "nodeId" | "harness">, credential: RunCredential | null, models: (string | null | undefined)[]): RunsOn {
  return { nodeId: agent.nodeId, harness: agent.harness, address: (credential?.provider === "custom" && credential.secret.baseUrl) || null, models: models.map((m) => m ?? null) };
}

/** Which request it's about; without any of these, the agent's next one. */
export interface AtRun {
  /** the chat it's in: one can run on another device than the agent's own ("Move this chat?") */
  channelId?: string;
  /** a request that's going already: what it was started on, whatever the agent has been set to since */
  runId?: string;
  /** the request's own model, when it isn't the agent's (a check on a smaller one); null when that's only picked later */
  model?: string | null;
}

/**
 * What the agent's next request will run on, settled the way dispatchRun does, without waiting on
 * anything: its connection when its app can use it, and the request's model, the agent's, or, with
 * neither, the connection's own or the app's default (whichever the address offers, so both count).
 */
function nextRunsOn(hub: Hub, agent: Agent, at: AtRun): RunsOn {
  const placed = at.channelId ? hub.placements.agentFor(agent, { agentId: agent.id, channelId: at.channelId }) : agent;
  const credential = hub.credentialFor(placed);
  const model = at.model !== undefined ? at.model : agent.model;
  if (model || at.model === null) return runsOn(placed, credential, [model]);
  const own = credential?.secret.model;
  const usual = hub.catalogFor(placed)?.defaultModel;
  // an app that names providers is only offered the connection's own models, under its name
  if (NAMES_PROVIDER.has(placed.harness)) return runsOn(placed, credential, [own && `custom/${own}`]);
  return runsOn(placed, credential, [own, ...(usual ? [usual] : [])]);
}

/**
 * Does that run on a computer of this person's? Only when it's certain: a model at an address on that
 * computer or its own network, asked from a device they own. A model company's sign-in is not, nor is
 * an app on its own sign-in: nothing here knows what it talks to.
 */
export function onOwnComputer(hub: Hub, userId: string, on: RunsOn | null): boolean {
  if (!on?.nodeId || !on.address || !localAddress(on.address) || hub.store.node(on.nodeId)?.ownerId !== userId) return false;
  return on.models.every((m) => !!m && !ELSEWHERE.test(m) && (!NAMES_PROVIDER.has(on.harness) || m.startsWith("custom/")));
}

/** Their choice. Someone who isn't here any more can't change it, so what they showed stays with whoever was certain to be allowed it: nobody new. */
export const screenContent = (hub: Hub, userId: string): ScreenContent => (hub.store.user(userId) ? (hub.store.prefs(userId).screenContent ?? "any") : "local-only");

export interface ScreenVerdict {
  /** it may be sent what's on this person's screen */
  ok: boolean;
  /** its model runs on this person's own computer, for certain */
  local: boolean;
  /** in plain words, for the person: why not, or (still ok, at "prefer-local") that it leaves their computers */
  why?: string;
  /** an agent of theirs whose model does run on their computer */
  instead?: { id: string; name: string };
}

/**
 * May `agent` be sent what's on this person's screen: what they pointed at, a look at it, or live
 * pictures? It's their own choice (screenContent), asked before anything is stored or sent, and again
 * at every step of a live session, since an agent's model can change. A few reads of the hub's own
 * database, nothing else, so it can be asked that often. A no is said to the person and never worked
 * around by leaving the picture out. For a step, name its request (`runId`): one the hub didn't start
 * since it came up isn't certain to be anywhere.
 */
export function mayReceiveScreen(hub: Hub, userId: string, agent: Agent, at: AtRun = {}): ScreenVerdict {
  return screenVerdict(hub, userId, agent, at.runId === undefined ? nextRunsOn(hub, agent, at) : (hub.startedOn.get(at.runId) ?? null));
}

/** The same, for a request whose app, address and model are already settled. */
export function screenVerdict(hub: Hub, userId: string, agent: Agent, on: RunsOn | null): ScreenVerdict {
  const local = onOwnComputer(hub, userId, on);
  const choice = screenContent(hub, userId);
  if (local || choice === "any") return { ok: true, local };
  const other = hub.store.agents(agent.workspaceId).find((a) => a.id !== agent.id && onOwnComputer(hub, userId, nextRunsOn(hub, a, {})) && hub.answers(a, userId) && !hub.whyNotAllowed(a, userId));
  const instead = other ? { instead: { id: other.id, name: other.name } } : {};
  if (choice === "prefer-local") return { ok: true, local, why: `${agent.name}'s model isn't on your computer, so what you show it leaves your computers.${other ? ` ${other.name}'s is.` : ""}`, ...instead };
  return {
    ok: false,
    local,
    why: `You keep what's on your screen on your own computers, and ${agent.name}'s model isn't on one of them. ${other ? `Ask ${other.name} instead` : `Give ${agent.name} a model that runs on your computer`}, or change Screen content in Settings.`,
    ...instead,
  };
}

/**
 * Whose own screen a message shows: its author, when they pointed at something on their own computer
 * (not on an agent's); the person an agent carried that along for (handedOn); or whoever's recording
 * of their screen it asks to be written up (taught.ts).
 */
export function showsScreenOf(m: Pick<Message, "parts" | "author">): string | null {
  const person = m.author.kind === "user" ? m.author.id : null;
  for (const p of m.parts) {
    if (p.type === "screen" && p.picks.some((k) => k.on.kind === "mine")) {
      const whose = person ?? p.screenOf;
      if (whose) return whose;
    }
    if (person && p.type === "taught" && p.screenOf) return p.screenOf;
  }
  return null;
}

/**
 * What a message carries (files and what was pointed at), for a message someone else will write:
 * whose screen it shows goes along, however often it's handed on, so their choice still holds there.
 */
export function handedOn(m: Pick<Message, "parts" | "author">): MessagePart[] {
  const whose = showsScreenOf(m);
  return m.parts.flatMap((p): MessagePart[] => (p.type === "file" ? [p] : p.type === "screen" ? [{ type: "screen", picks: p.picks, ...(whose ? { screenOf: whose } : {}) }] : []));
}

/** Said to an agent in place of what it may not be shown. */
export const SCREEN_KEPT = "(Something private was left out here: what they pointed at on their own screen, which they keep on their own computers.)";

/** May this agent see it now? Without `at` it's reading by itself (chat_read, file_view): everything it has going must be allowed it, else its next request. */
function mayRead(hub: Hub, userId: string, agent: Agent, at?: AtRun): boolean {
  if (screenContent(hub, userId) !== "local-only") return true;
  if (at) return mayReceiveScreen(hub, userId, agent, at).ok;
  const going = hub.store.activeRuns(agent.id).filter((r) => hub.store.run(r.id)?.status === "running");
  return going.length ? going.every((r) => mayReceiveScreen(hub, userId, agent, { runId: r.id }).ok) : mayReceiveScreen(hub, userId, agent).ok;
}

/**
 * An older message as this agent may read it: every way the hub hands one to an agent goes through
 * here. Unchanged, or, when its person keeps their screen from this agent's model, without what they
 * pointed at (its words, names, addresses and pictures), and saying so in one line. An agent can join
 * a chat, or be given another model, long after the message was sent. What they typed stays, and so
 * do picks on an agent's own computer. `at`: the request it's for, when it isn't reading by itself.
 */
export function screenKept<T extends Pick<Message, "parts" | "author" | "body" | "replyTo">>(hub: Hub, message: T, agent: Agent, at?: AtRun): T {
  let m = message;
  // a quote of a message with no words of its own is made from what was pointed at
  const quoted = m.replyTo && !m.replyTo.deleted ? hub.store.message(m.replyTo.id) : undefined;
  const theirs = quoted && !quoted.body.trim() ? showsScreenOf(quoted) : null;
  if (theirs && !mayRead(hub, theirs, agent, at)) m = { ...m, replyTo: { ...m.replyTo!, snippet: "something private on their screen" } };
  const whose = showsScreenOf(m);
  if (!whose || mayRead(hub, whose, agent, at)) return m;
  const mine = m.parts.flatMap((p) => (p.type === "screen" ? p.picks.filter((k) => k.on.kind === "mine") : []));
  const pictures = new Set(pickFiles(mine));
  const parts = m.parts.flatMap((p): Message["parts"] => {
    if (p.type === "file") return pictures.has(p.fileId) ? [] : [p];
    if (p.type !== "screen") return [p];
    const picks = p.picks.filter((k) => k.on.kind !== "mine");
    return picks.length ? [{ ...p, picks }] : [];
  });
  return { ...m, parts, body: [m.body, SCREEN_KEPT].filter(Boolean).join("\n") };
}

/** Whose own screens this agent is shown by looking back at these messages. */
export function screensIn(hub: Hub, messages: Pick<Message, "parts" | "author">[], agent: Agent, at: AtRun): string[] {
  return [...new Set(messages.map(showsScreenOf).filter((u): u is string => !!u))].filter((userId) => mayRead(hub, userId, agent, at));
}

/**
 * The pictures of their own screen in these chats: in this person's own messages, and in those an agent carried
 * one along in for them (handedOn), which may be all that's left. Read once, however many files are asked about.
 */
function screenPictures(hub: Hub, userId: string, channelIds: string[]): Set<string> {
  const out = new Set<string>();
  if (!channelIds.length) return out;
  const rows = hub.store.db
    .prepare(
      `SELECT author_kind AS kind, parts_json AS j FROM messages WHERE channel_id IN (${channelIds.map(() => "?").join(", ")}) AND instr(parts_json, '"type":"screen"') > 0
       AND ((author_kind = 'user' AND author_id = ?) OR (author_kind = 'agent' AND instr(parts_json, '"screenOf":' || json_quote(?)) > 0))`,
    )
    .iterate(...channelIds, userId, userId) as Iterable<{ kind: string; j: string }>;
  for (const { kind, j } of rows)
    for (const p of JSON.parse(j) as Message["parts"])
      if (p.type === "screen" && (kind === "user" || p.screenOf === userId)) for (const id of pickFiles(p.picks.filter((k) => k.on.kind === "mine"))) out.add(id);
  return out;
}

/** Whose own screen this file is a picture of, or null. */
export function screenInFile(hub: Hub, file: FileRecord): string | null {
  if (file.uploaderKind !== "user") return null;
  if (file.ownScreen) return file.uploaderId;
  // one from before that was kept with the file: in a recording of their own screen (a taught task), or of something they pointed at
  return hub.taught.rows.ofOwnScreen(file.id, file.uploaderId) || screenPictures(hub, file.uploaderId, hub.store.fileChats(file)).has(file.id) ? file.uploaderId : null;
}

/** The files in a list this agent may not be told of: pictures of a screen whose person keeps it from its model. */
export function screenFilesKept(hub: Hub, files: FileRecord[], agent: Agent): Set<string> {
  const kept = new Set<string>();
  const by = new Map<string, FileRecord[]>();
  for (const f of files) if (f.uploaderKind === "user") by.set(f.uploaderId, [...(by.get(f.uploaderId) ?? []), f]);
  for (const [userId, theirs] of by) {
    if (mayRead(hub, userId, agent)) continue;
    const pictures = screenPictures(hub, userId, [...new Set(theirs.flatMap((f) => (f.ownScreen ? [] : hub.store.fileChats(f))))]);
    for (const f of theirs) if (f.ownScreen || pictures.has(f.id) || hub.taught.rows.ofOwnScreen(f.id, userId)) kept.add(f.id);
  }
  return kept;
}

/** Why this agent may not open a file: it's a picture of the screen of someone who keeps that on their own computers. */
export function screenFileKept(hub: Hub, file: FileRecord, agent: Agent): string | null {
  if (file.uploaderKind !== "user" || mayRead(hub, file.uploaderId, agent) || !screenInFile(hub, file)) return null;
  const owner = hub.store.user(file.uploaderId);
  return `This is a picture of ${owner?.preferredName || owner?.name || "someone"}'s screen, which they keep on their own computers. Your model isn't on one, so you can't open it. Tell them if you need it.`;
}

/** Where the computer Bubble AI itself runs on is, as far as this person goes. */
export type ServerPlace = "mine" | "elsewhere" | "unknown";

/**
 * Is that computer this person's? It keeps what they send, picks included, whatever the model. A Mac
 * or a PC is a person's own, its owner's; the app gives a server it rents its setup key (docker/
 * cloud-init.yaml); any other Linux computer could be under a desk or in a data centre.
 */
export function serverPlace(hub: Hub, userId: string, platform: NodeJS.Platform = process.platform, rented = !!envVar("SETUP_CODE")): ServerPlace {
  const first = hub.store.firstWorkspace();
  if (!first || hub.store.role(first.id, userId) !== "owner" || rented) return "elsewhere";
  if (platform !== "darwin" && platform !== "win32") return "unknown";
  if (hub.store.members(first.id).filter((m) => m.role === "owner").length === 1) return "mine";
  // several owners: the computer is whoever's device it was registered or marked as
  const nodes = hub.store.nodes(first.id);
  const owner = (nodes.find((n) => n.kind === "server") ?? nodes.find((n) => n.id === hub.store.setting(first.id, HOME_KEY)))?.ownerId;
  return owner ? (owner === userId ? "mine" : "elsewhere") : "unknown";
}

interface Helpers {
  need(req: FastifyRequest, reply: FastifyReply, opts?: { user?: boolean }): Caller | null;
  parse<S extends z.ZodTypeAny>(schema: S, data: unknown, reply: FastifyReply): z.output<S> | null;
}

/**
 * GET and PUT /api/me/screen-content: a person's own choice (`value`: any, prefer-local, local-only),
 * which of the agents here have a model on their computer (`local`), and where the computer that
 * keeps what they send is (`server`), which the choice doesn't change.
 */
export function registerScreenContentApi(app: FastifyInstance, hub: Hub, { need, parse }: Helpers) {
  const view = (c: Caller) => ({
    value: screenContent(hub, c.actor.id),
    local: hub.store.agents(c.workspaceId).filter((a) => onOwnComputer(hub, c.actor.id, nextRunsOn(hub, a, {}))).map((a) => a.id),
    server: serverPlace(hub, c.actor.id),
  });

  app.get("/api/me/screen-content", async (req, reply) => {
    const c = need(req, reply, { user: true });
    return c ? view(c) : undefined;
  });

  app.put("/api/me/screen-content", async (req, reply) => {
    const c = need(req, reply, { user: true });
    if (!c) return;
    const body = parse(z.object({ value: z.enum(SCREEN_CONTENT) }), req.body, reply);
    if (!body) return;
    hub.store.setPrefs(c.actor.id, { ...hub.store.prefs(c.actor.id), screenContent: body.value });
    // the person's other windows and phone show the same choice
    hub.broadcast(c.workspaceId, { type: "prefs_changed" }, (u) => u === c.actor.id);
    return view(c);
  });
}
