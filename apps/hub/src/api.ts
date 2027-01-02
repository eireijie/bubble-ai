import { registerModApi } from "./api-mods.ts";
import { registerAgentShareApi } from "./api-agent-share.ts";
import { channel, BUBBLE_VOICES, LIVE_VOICES, runsInVm, DEVICE_KINDS, HOST_CONTROL_REMOVED, effectiveDeviceKind, roleChangeDenial, type BubbleVoice, type DeviceKind, ClientSays } from "@bubble-ai/core";
import crypto from "node:crypto";
import { currentMode, settleHarnessChoices } from "./harness-choices.ts";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  GHOST_EYES,
  GHOST_MOTIONS,
  GHOST_SHAPES,
  BUBBLE_SHAPES,
  cleanLook,
  MAX_MODEL_ID_LENGTH,
  MAX_PINS,
  accessChecker,
  atLeast,
  cleanRulePath,
  pathKey,
  covers,
  reaches,
  soulPath,
  soulTemplate,
  personDir,
  specificity,
  startupRules,
  subjectKey,
  pickReviewer,
  teamChain,
  teamProblem,
  teamsBelow,
  DEVICE_FORGOTTEN,
  teamShrinkProblem,
  teamSizeProblem,
  chartFromSteps,
  migrateTeam,
  migrateTemplate,
  hasSteps,
  MAX_ROUNDS_LIMIT,
  MIN_TEAM_AGENTS,
  layoutSteps,
  startSteps,
  stepNeedsAgent,
  templateFromTeam,
  type TeamTemplate,
  type TeamRole,
  type TeamStep,
  type AccessRule,
  type Actor,
  type Channel,
  type ChannelTeam,
  type Decision,
  OwnRemoteDesktop,
  OwnRemoteDesktops,
  type DeviceCapabilities,
  type MemoryLevel,
  type Subject,
  type Viewer,
  credentialSupport,
  harnessLabel,
  providerLabel,
  HARNESS_SETTINGS_PATCH,
  type AgentSettings,
  isStartKind,
  WATCH_SERVICES,
  freshBubbleLook,
  ScreenPicks,
  pickFiles,
} from "@bubble-ai/core";
import { HOOK_MAX_BODY, newHookToken } from "./team-starts.ts";
import { HOOK_PATH } from "./reach.ts";
import { VaultError, mentions as namesIn, notePath, noteVersion, unlessTaken, type NoteMeta } from "@bubble-ai/vault";
import { handedTo } from "./memory.ts";
import { MEMORY_KINDS } from "./profile.ts";
import { MAX_ROUNDS } from "./discussions.ts";
import { bearer, hashPassword, issueSignIn, issueToken, lastWorkspace, resolveToken, revokeHarnessTokens, revokeSubjectTokens, revokeToken, verifyPassword, type Principal } from "./auth.ts";
import type { Hub } from "./hub.ts";
import { HARNESS, registerComputerApi } from "./api-computers.ts";
import { AGENT_TOKEN_TTL_MS } from "./db.ts";
import { guestMessage } from "./guest-computers.ts";
import { dropFiles, pickParts, picksOf, screenCheck } from "./picks.ts";
import { registerUpdateApi } from "./updates.ts";
import { deviceLabel, registerSettingsApi } from "./api-settings.ts";
import { registerVoiceApi } from "./api-voice.ts";
import { registerMemoryStorageApi } from "./api-memory.ts";
import type { MoveResult, VaultLocation } from "./vault-location.ts";
import { registerConnectorApi } from "./api-connectors.ts";
import { holdsSecret } from "./connectors.ts";
import { connectionProblem, registerModelsApi } from "./api-models.ts";
import { modelsForHarness } from "./model-connections.ts";
import { registerBackgroundApi } from "./api-background.ts";
import { registerWatchesApi } from "./api-watches.ts";
import { registerSessionsApi } from "./api-sessions.ts";
import { registerWidgetsApi } from "./api-widgets.ts";
import type { FileRecord } from "./store.ts";
import { registerLeadApi, workspaceLead } from "./lead.ts";
import { registerJoinApi } from "./join.ts";
import { registerDeviceSignInApi } from "./device-signin.ts";
import { registerPairingApi } from "./pairing.ts";
import { registerReportsApi } from "./reports.ts";
import { registerPasskeyApi } from "./passkeys.ts";
import { registerPasswordResetApi } from "./password-reset.ts";
import { registerReachApi } from "./api-reach.ts";
import { registerLoginsApi } from "./api-logins.ts";
import { registerVaultItemsApi } from "./api-vault-items.ts";
import { registerStorageApi } from "./api-storage.ts";
import { registerDriveApi } from "./api-drive.ts";
import { registerMacWorkApi, splitRunKey, WORK_KEY } from "./mac-work.ts";
import { dropCopies, registerOwnWorkApi } from "./own-work.ts";
import { registerScreenContentApi, screenFileKept, screenFilesKept, screenInFile, screenKept, showsScreenOf } from "./screen-content.ts";
import { registerAppleApi } from "./api-apple.ts";
import { registerDeviceAppsApi } from "./api-device-apps.ts";
import { DRAFT_TITLE, registerTeamDraftApi } from "./team-drafts.ts";
import { registerTaughtApi } from "./api-taught.ts";
import { forgetAgent } from "./taught-save.ts";
import { fileReader } from "./file-access.ts";
import { reportTask } from "./task-report.ts";
import { registerRemoteMcp } from "./remote-mcp.ts";
import { agentPolicy } from "./policy.ts";
import { FEATURE_PRESET, createOrganization, registerOrgApi } from "./api-orgs.ts";
import { agentDefaults, newAgentComputer, savedAgentDefaults } from "./agent-defaults.ts";
import { HOME_KEY, homeDevice, sharedComputers, simplePlacement, thinBlockers, thinDeviceProblem } from "./shared-computer.ts";
import { setAgentComputer } from "./agent-computer.ts";
import { newAgentDeviceUse } from "./device-defaults.ts";
import { NoteReads } from "./note-reads.ts";
import { askedByMaker, lowerAccess, noteRaised, passOnMade, spawnRight } from "./spawn.ts";
import { greetNewAgent, registerSetupApi } from "./greeting.ts";
import { registerSetupPicksApi } from "./setup-picks.ts";
import { registerOnboardingApi } from "./api-onboarding.ts";
import { workspaceFeatures } from "./features.ts";
import type { SetupCode } from "./setup-code.ts";
import { VM_SIZES, computerDefaults } from "./policy.ts";
import { CHAT_BACKGROUND, backgroundFileIds, backgroundProblem, lookPhotoProblem, photoHere, sharedPictures } from "./chat-background.ts";

/** Why an agent's save was refused for holding a secret (Bubble AI never keeps passwords; logins go through the person's password manager). */
const NO_SECRETS = "Memory can't hold passwords, keys, tokens or card numbers. Write where the secret lives instead (\"the API key is in the GitHub connected app\").";

export interface Caller {
  principal: Principal;
  workspaceId: string;
  actor: Actor;
  viewer: Viewer;
  /**
   * An agent working in another workspace it was let into (`x-bubble-workspace`, checked against
   * its grant on every request): `workspaceId` is that workspace, `home` the agent's own. Only
   * VISITOR_ROUTES answer it. `refused`: it asked for a workspace it has no grant for.
   */
  visit?: { home: string; access: "read" | "edit" } | { refused: true };
  /** agents: the run their device says the call is from (x-wisp-run) */
  run?: unknown;
}

/** The files with these ids, or undefined once it has answered that the caller can't send one of them. */
export type FilesNamed = (c: Caller, ids: string[], reply: FastifyReply) => FileRecord[] | undefined;

/** The header an agent names another workspace with (one it has a grant for). */
export const WORKSPACE_HEADER = "x-bubble-workspace";

/**
 * What a visiting agent may do in the workspace it was let into: read its channels and shared
 * notes, and with an edit grant post in its channels and write shared notes. Everything else in
 * that workspace (its agents, devices, computers, settings, people, tasks, teams) answers 403.
 */
export const VISITOR_ROUTES: Record<string, "read" | "edit"> = {
  "GET /api/channels": "read",
  "GET /api/channels/:id/messages": "read",
  "GET /api/vault/notes": "read",
  "GET /api/vault/note": "read",
  "GET /api/vault/search": "read",
  "POST /api/channels/:id/messages": "edit",
  "PUT /api/vault/note": "edit",
  "POST /api/vault/append": "edit",
};

const HANDLE = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/, "lowercase letters, digits and dashes; must start with a letter");
/** A team's name as the person typed it ("Release crew"): one line, no ":" (chats with an agent use it), not starting with # or @. Older names are slugs, which still fit. */
const CHANNEL_NAME = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[^#@:\s][^:\r\n]*$/, "a name on one line, without a colon");
/** One emoji (or a short emoji sequence); no text, markup or whitespace. */
const EMOJI = z
  .string()
  .min(1)
  .max(16)
  .regex(/^[\p{Extended_Pictographic}\p{Emoji_Component}\u200d\ufe0f]+$/u, "must be an emoji")
  // Emoji_Component alone also matches digits, # and *, so require a real pictograph or flag
  .refine((s) => /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(s), "must be an emoji");
const APPEARANCE = z.preprocess(
  // an older client still sends hats and things to wear, Double or Cluster, Big or Sparkle eyes: they are dropped or made plain, not refused
  (v) => (v && typeof v === "object" && !Array.isArray(v) ? cleanLook(v as Record<string, unknown>) : v),
  z
  .object({
    shape: z.enum(GHOST_SHAPES),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/, "must be a #rrggbb color"),
    color2: z.string().regex(/^#[0-9a-fA-F]{6}$/, "must be a #rrggbb color").optional(),
    // glow was removed; older clients may still send it
    glow: z.boolean().optional(),
    eyes: z.enum(GHOST_EYES),
    cheeks: z.boolean(),
    motion: z.enum(GHOST_MOTIONS),
    bubble: z.enum(BUBBLE_SHAPES).optional(),
    parts: z.boolean().optional(),
    /** a photo shown instead of the bubble: only a hub file, checked like a chat background */
    photo: z.string().regex(/^\/api\/files\/[A-Za-z0-9_-]{1,64}$/, "must be an uploaded file (/api/files/<id>)").optional(),
  })
  .strict(),
);
const SETTINGS = z
  .object({
    effort: z.string().regex(/^[a-z]{1,16}$/).nullable(),
    /** a model connection of the caller's (GET /api/model-connections) its harness can use; null = the device's own login */
    connectionId: z.string().min(1).max(64).nullable(),
    access: z.enum(["read-only", "edit", "full"]),
    /** one of its harness's own permission modes (HarnessCatalog.modes); it sets `access` to match. null = the one its access picks */
    mode: z.string().regex(/^[\w.:-]{1,64}$/).nullable(),
    /** its own values for its harness's settings (HarnessCatalog.options), merged in; null clears one, or all */
    harnessSettings: HARNESS_SETTINGS_PATCH.nullable(),
    soulLocked: z.boolean(),
    fast: z.boolean(),
    ownPlugins: z.boolean(),
    subAgents: z.boolean().nullable(),
    appearance: APPEARANCE,
    voice: z.object({ device: z.string().max(300).optional(), openai: z.string().max(100).optional(), elevenlabs: z.string().max(100).optional(), live: z.enum(LIVE_VOICES).or(z.literal("")).optional(), bubble: z.enum(BUBBLE_VOICES.map((v) => v.id) as [BubbleVoice, ...BubbleVoice[]]).or(z.literal("")).optional() }).strict(),
    headless: z.boolean(),
    anyoneCanAsk: z.boolean(),
    runIn: z.enum(["computer", "device"]),
    useDevices: z.record(z.string().min(1).max(64), z.enum(["ask", "tell"])),
    role: z.string().trim().max(60),
    roleNotes: z.string().max(2000),
    respondTo: z.enum(["me", "anyone", "people"]),
    respondPeople: z.array(z.string().min(1)).max(500),
    /** its chat's own background; null puts it back on each person's default */
    background: CHAT_BACKGROUND.nullable().transform((bg) => bg ?? undefined),
    /** set by the hub when the agent is made; accepted (and ignored) so a client can send settings back as it got them */
    createdBy: z.string().optional(),
  })
  .partial()
  .strict();
const LEVEL = z.enum(["none", "read", "edit", "manage"]);
const SUBJECT = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("user"), id: z.string().min(1) }),
  z.object({ kind: z.literal("members") }),
  z.object({ kind: z.literal("guests") }),
  z.object({ kind: z.literal("agent"), id: z.string().min(1) }),
  z.object({ kind: z.literal("team"), name: z.string().min(1).max(60) }),
  z.object({ kind: z.literal("role"), team: z.string().min(1).max(60), role: z.string().min(1).max(60) }),
  z.object({ kind: z.literal("all_agents") }),
]);

/** The name an upload came with (`x-filename`, URL-encoded by the web app), as a plain file name; a badly encoded one is taken as it is. */
export function fileName(header: unknown): string {
  const raw = typeof header === "string" ? header : "";
  let name = raw;
  try {
    name = decodeURIComponent(raw);
  } catch {}
  return name.replace(/[/\\]/g, "_").replace(/[\u0000-\u001f]/g, "").trim().slice(0, 200) || "file";
}

/** A `?limit=` query value as a whole number within [1, max]; anything else (missing, "abc", 0, -5) means the default. */
export function limitParam(raw: unknown, fallback: number, max: number): number {
  const n = Math.floor(Number(raw));
  return Number.isFinite(n) && n >= 1 ? Math.min(n, max) : fallback;
}

/**
 * A Content-Disposition for a download or a preview. `filename*` carries the real name; the plain
 * `filename` beside it is for clients that skip `filename*` (older iOS and in-app browsers fall back
 * to a nameless "download" file, which no app can open). RFC 5987 leaves ' ( ) * out of what
 * encodeURIComponent keeps, so those are escaped too.
 */
export function contentDisposition(kind: "inline" | "attachment", name: string): string {
  const star = encodeURIComponent(name).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  const plain = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `${kind}; filename="${plain}"; filename*=UTF-8''${star}`;
}

/** Uploaded files the browser may show itself; anything else downloads as plain bytes. */
export const INLINE_FILE = /^(image\/(png|jpeg|gif|webp|avif|bmp)|text\/(plain|csv|markdown)|video\/(mp4|webm|ogg|quicktime)|audio\/(mpeg|mp4|ogg|wav|webm|aac|flac|x-m4a)|application\/pdf)$/;

export interface RegisterOptions {
  filesDir: string;
  dataDir: string;
  /** where memory was opened from at startup, and what happened to an earlier vault */
  vault: { location: VaultLocation; moved: MoveResult | null };
  /** stop the hub so whatever keeps it running starts it again */
  restart: () => void;
  /** what making the first account needs */
  setupCode?: SetupCode;
}

export function registerApi(app: FastifyInstance, hub: Hub, opts: RegisterOptions) {
  app.addHook("onRequest", async (req) => splitRunKey(req));
  app.addHook("onRequest", (req, _reply, done) => hub.calling.run({ run: req.headers["x-wisp-run"], work: req.headers[WORK_KEY] }, done));
  const { store } = hub;
  /** The memory vault of the caller's organization. */
  const vaultOf = (c: Caller) => hub.vault(c.workspaceId);
  const db = store.db;

  // --- helpers ----------------------------------------------------------------

  function caller(req: FastifyRequest): Caller | null {
    const p = resolveToken(db, bearer(req.headers.authorization));
    if (!p) return null;
    if (p.kind === "session") {
      const role = store.role(p.workspaceId, p.subjectId);
      if (!role) return null;
      return { principal: p, workspaceId: p.workspaceId, actor: { kind: "user", id: p.subjectId }, viewer: { actor: { kind: "user", id: p.subjectId }, role } };
    }
    let agentId = p.kind === "agent" ? p.subjectId : null;
    // Nodes act on behalf of the agents they host (the harness gets the node token + agent id).
    if (p.kind === "node") {
      const as = req.headers["x-wisp-agent"] ?? req.headers["x-warren-agent"];
      if (typeof as === "string") {
        const a = store.agent(as);
        if (!a || a.nodeId !== p.subjectId) return null;
        agentId = a.id;
      }
    }
    if (!agentId) return { principal: p, workspaceId: p.workspaceId, actor: { kind: "agent", id: "" }, viewer: { actor: { kind: "agent", id: "" } } };
    const agent = store.agent(agentId);
    if (!agent) return null;
    const actor = { kind: "agent" as const, id: agent.id };
    // another workspace, named on this request: only through a grant, looked up now (not carried in the token)
    const target = req.headers[WORKSPACE_HEADER];
    if (typeof target === "string" && target && target !== agent.workspaceId) {
      const access = store.agentGrantAccess(agent.id, target);
      if (!access || !store.workspace(target)) return { principal: p, workspaceId: agent.workspaceId, actor, viewer: hub.access.agentViewer(agent), visit: { refused: true } };
      return { principal: p, workspaceId: target, actor, viewer: { actor, visiting: access }, visit: { home: agent.workspaceId, access } };
    }
    return { principal: p, workspaceId: p.workspaceId, actor, viewer: hub.access.agentViewer(agent), run: req.headers["x-wisp-run"] };
  }

  /**
   * The caller, or a 401/403. `user`: people only; `member`: people who aren't guests; `owner`:
   * workspace owners; `notGuest`: people who aren't guests, and agents (which act for a member);
   * `hubOwner`: an owner of the hub's first workspace, wherever they are now. Hub-wide controls
   * (reach, updates, restart, looking around the hub's computer, creating organizations) use it,
   * because anyone can own a workspace of their own.
   */
  function need(req: FastifyRequest, reply: FastifyReply, opts: { owner?: boolean; user?: boolean; member?: boolean; notGuest?: boolean; hubOwner?: boolean } = {}): Caller | null {
    // a widget's own sign-in works here only to answer what its snapshot offers (widgets.ts)
    const widget = hub.widgets.answering(req);
    if (widget && "error" in widget) {
      reply.code(widget.status).send({ error: widget.error });
      return null;
    }
    const c = widget ? widget.caller : caller(req);
    if (!c || (c.actor.kind === "agent" && !c.actor.id)) {
      reply.code(401).send({ error: "unauthorized" });
      return null;
    }
    // people switch workspaces by signing in there; only an agent names another one on a request
    if (c.actor.kind === "user" && req.headers[WORKSPACE_HEADER] && req.headers[WORKSPACE_HEADER] !== c.workspaceId) {
      reply.code(403).send({ error: "switch workspaces to work there" });
      return null;
    }
    if (c.visit && "refused" in c.visit) {
      reply.code(403).send({ error: "This agent hasn't been let into that workspace." });
      return null;
    }
    if (c.visit) {
      const needs = VISITOR_ROUTES[`${req.method} ${req.routeOptions.url}`];
      const name = store.workspace(c.workspaceId)?.name ?? "that workspace";
      if (!needs) {
        reply.code(403).send({ error: `In ${name}, an agent from another workspace can only read chats and shared notes, and post or write them when it may edit.` });
        return null;
      }
      if (needs === "edit" && c.visit.access !== "edit") {
        reply.code(403).send({ error: `This agent can read in ${name}, but not change anything there.` });
        return null;
      }
    }
    if ((opts.user || opts.owner || opts.member || opts.hubOwner) && c.actor.kind !== "user") {
      reply.code(403).send({ error: "users only" });
      return null;
    }
    if ((opts.member || opts.notGuest) && c.actor.kind === "user" && c.viewer.role === "guest") {
      reply.code(403).send({ error: opts.member ? "guests can't change agents or devices" : "guests can look around, but can't give agents work" });
      return null;
    }
    if (opts.owner && c.viewer.role !== "owner") {
      reply.code(403).send({ error: "owner only" });
      return null;
    }
    if (opts.hubOwner && !isHubOwner(c)) {
      reply.code(403).send({ error: "only the hub's owner can do this" });
      return null;
    }
    return c;
  }

  /** Whether this caller is a person who owns the hub's first workspace (the hub's owner). */
  function isHubOwner(c: Caller): boolean {
    const first = store.firstWorkspace();
    return c.actor.kind === "user" && !!first && store.role(first.id, c.actor.id) === "owner";
  }

  function parse<S extends z.ZodTypeAny>(schema: S, data: unknown, reply: FastifyReply): z.output<S> | null {
    const r = schema.safeParse(data);
    if (!r.success) {
      reply.code(400).send({ error: r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ") });
      return null;
    }
    return r.data;
  }

  /** What this caller may do with each memory path. */
  const memory = (c: Caller) => hub.access.checker(c.workspaceId, c.viewer);
  /** The same for something that has to wait in between (Access.asNow). */
  const memoryNow = (c: Caller) => hub.access.asNow(c.workspaceId, c.viewer);
  const readable = (c: Caller) => {
    const check = memoryNow(c);
    return (p: string) => atLeast(check(p).level, "read");
  };

  const noteReads = new NoteReads();

  /** To ask right before something is saved: whether the caller may still edit the note at `p`, which can be a closed one by now. */
  const stillEdits = (c: Caller, p: string) => () => {
    const check = memory(c);
    // a visiting agent's grant may have been taken back meanwhile
    if (c.visit && store.agentGrantAccess(c.actor.id, c.workspaceId) !== "edit") throw new VaultError("This agent can't change anything in that workspace any more.", 403);
    if (![p, vaultOf(c).onDisk(p)].every((q) => atLeast(check(q).level, "edit"))) throw new VaultError(`no edit access to ${p}`, 403);
  };

  /** Notes with a format of their own (souls, skills, what's remembered about people): no front matter is added. */
  const ownFormat = (p: string) => /^people\//i.test(p) || /(^|\/)SOUL\.md$/i.test(p) || /(^|\/)skills\/[^/]+\/SKILL\.md$/i.test(p);

  /** Whether this caller may change what's in an agent's folder (see hub.mayShape). */
  const mayShape = (c: Caller, p: string) => !covers("agents", p) || hub.mayShape(c.workspaceId, askerOf(c), c.actor.kind === "agent" ? c.actor.id : undefined)(p);

  /** What to call a path from here on: as it was typed, the way the apps list it, unless it leads somewhere else on disk (a link, a short name on Windows). */
  const goesBy = (typed: string, there: string) => (pathKey(there) === pathKey(typed) ? typed : there);

  /**
   * Validate a note path and require at least `need` on the note it leads to, however it's written.
   * Returns the path that note is listed by. `from`: it's a new name for this note, not one that's there.
   */
  function noteFor(c: Caller, raw: string, need: MemoryLevel, reply: FastifyReply, from?: string): string | null {
    const vault = vaultOf(c);
    let p: string;
    let typed: string;
    let there: string;
    try {
      typed = notePath(raw);
      there = vault.onDisk(typed);
      // a folder is given other capitals note by note, each keeping its own name
      const respelled = !!from && pathKey(from) === pathKey(typed) && from.split("/").pop() === typed.split("/").pop();
      p = respelled ? typed : ((!from && vault.listed(typed)) || vault.place(typed));
    } catch {
      reply.code(400).send({ error: "invalid path" });
      return null;
    }
    if (need !== "read" && !(mayShape(c, there) && mayShape(c, p))) {
      reply.code(403).send({ error: "That agent runs directly on someone's device; only they can change its notes" });
      return null;
    }
    // a taught task's steps are what its person read and saved: no agent rewrites them (taught.ts)
    const theirs = need !== "read" && c.actor.kind === "agent" ? (hub.taught.skillFileRefusal(c.workspaceId, there) ?? hub.taught.skillFileRefusal(c.workspaceId, p)) : null;
    if (theirs) {
      reply.code(409).send({ error: theirs });
      return null;
    }
    const check = memory(c);
    if (atLeast(check(there).level, need) && atLeast(check(p).level, need)) return p;
    const lockedSoul = c.actor.kind === "agent" && c.viewer.soulLocked && p.toLowerCase() === soulPath(c.actor.id).toLowerCase();
    // as it was typed: the spelling on disk would say that the note is there
    reply.code(403).send({ error: lockedSoul ? "your personality is locked by your owner" : `no ${need} access to ${typed}` });
    return null;
  }

  /** What `get` finds about a note the caller may read. That's asked again once it's there: a closed note may have been given the name meanwhile. */
  async function readNote<T>(c: Caller, raw: string, reply: FastifyReply, get: (p: string) => Promise<T> | T): Promise<T | undefined> {
    const p = noteFor(c, raw, "read", reply);
    if (!p) return undefined;
    const found = await get(p);
    return noteFor(c, raw, "read", reply) ? found : undefined;
  }

  /** A folder or note path for an access rule ("" is the whole vault). */
  function rulePathFor(c: Caller, raw: string, reply: FastifyReply): string | null {
    const p = cleanRulePath(raw);
    try {
      return p && goesBy(p, vaultOf(c).onDisk(p));
    } catch {
      reply.code(400).send({ error: "invalid path" });
      return null;
    }
  }

  /** People who restrict a folder keep managing it, so nobody locks themselves out by accident. */
  function keepManaging(c: Caller, path: string) {
    if (c.actor.kind === "user" && !atLeast(memory(c)(path).level, "manage")) store.setAccessRule(c.workspaceId, { path, subject: { kind: "user", id: c.actor.id }, level: "manage", createdBy: c.actor });
  }

  /** Owners can look at memory through an agent's or person's eyes ("agent:<id>" / "user:<id>"). */
  function viewAs(c: Caller, key: string, reply: FastifyReply): Viewer | null {
    if (c.viewer.role !== "owner") {
      reply.code(403).send({ error: "owner only" });
      return null;
    }
    const [kind, id] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)];
    const agent = kind === "agent" ? store.agent(id) : undefined;
    if (agent && agent.workspaceId === c.workspaceId) return hub.access.agentViewer(agent);
    const role = kind === "user" ? store.role(c.workspaceId, id) : undefined;
    if (role) return { actor: { kind: "user", id }, role };
    reply.code(404).send({ error: "no such agent or person" });
    return null;
  }

  function commitAuthor(c: Caller) {
    if (c.actor.kind === "agent") {
      const a = store.agent(c.actor.id)!;
      return { name: `@${a.handle}`, email: `${a.handle}@agents.wisp`, ...(c.visit ? { visitor: true } : {}) };
    }
    const u = store.user(c.actor.id)!;
    return { name: u.name, email: u.email };
  }

  function channelVisible(c: Caller, channelId: string) {
    const ch = store.channel(channelId);
    if (!ch || ch.workspaceId !== c.workspaceId) return undefined;
    if (ch.kind === "dm" || ch.private) {
      const members = store.channelMembers(ch.id);
      const isMember = members.some((m) => m.kind === c.actor.kind && m.id === c.actor.id);
      if (!isMember && c.viewer.role !== "owner") return undefined;
    }
    return ch;
  }

  /** Which files this caller may open (file-access.ts), for one request. */
  const filesSeen = (c: Caller) => fileReader(hub, c, (channelId) => !!channelVisible(c, channelId));
  /** The same, but for a picture of a screen its person keeps from this agent's model: it isn't given that, nor told its name. */
  const filesFor = (c: Caller): ((f: FileRecord | undefined) => f is FileRecord) => {
    const may = filesSeen(c);
    const reader = c.actor.kind === "agent" ? store.agent(c.actor.id) : undefined;
    return (f): f is FileRecord => may(f) && !(reader && screenFileKept(hub, f, reader));
  };
  /** The files these ids name. Nobody passes on what they can't open, and it's said, so nothing goes out without its file. */
  const filesNamed: FilesNamed = (c, ids, reply) => {
    const may = filesFor(c);
    const files = ids.map((id) => store.file(id)).filter(may);
    if (files.length === ids.length) return files;
    const missing = ids.filter((id) => !files.some((f) => f.id === id));
    return void reply.code(404).send({ error: `There's no file ${missing.join(", ")} you can send.` });
  };

  // the setup answers are between the agent and the person it asked, so they stay on the hub; only
  // where and when its first chat started (and its hello) go out, for the first chat's extras
  const agentView = (a: NonNullable<ReturnType<typeof store.agent>>) => {
    const { setup, ...rest } = a.settings;
    const settings = setup ? { ...rest, setup: { userId: setup.userId, channelId: setup.channelId, startedAt: setup.startedAt, greetingId: setup.greetingId, done: setup.done, replies: [], steps: {} } } : rest;
    const webApps = hub.catalogFor(a)?.webApps;
    return { ...a, settings, status: hub.agentStatus(a), signIn: hub.signInNeeded(a), ...(webApps ? { webApps } : {}) };
  };
  // a visiting agent reads what was said, not what the agents here did for it: what their tools gave them can be a note it can't
  // open. Nor what somebody pointed at on a screen, as for guests, or showed and saved in memory
  const NOT_FOR_VISITORS = new Set(["tool_call", "computer", "apple_read", "screen", "lesson"]);
  const messageView = <T extends Parameters<typeof guestMessage>[0]>(c: Caller, m: T): T => {
    if (c.visit) m = { ...m, parts: m.parts.filter((p) => !NOT_FOR_VISITORS.has(p.type)).map((p) => (p.type === "wrapup" ? { ...p, saved: "" } : p)) };
    else if (c.viewer.role === "guest") return guestMessage(m);
    const reader = c.actor.kind === "agent" ? store.agent(c.actor.id) : undefined;
    if (!reader) return m;
    const kept = screenKept(hub, m, reader);
    const whose = showsScreenOf(kept);
    if (whose) hub.screenSessions.saw(hub.currentRun(reader.id), whose);
    return kept;
  };

  /** Can this person put agents and VMs on the device? Its owner can; others once the owner shares it. */
  const canUseDevice = (c: Caller, nodeId: string) => {
    const n = store.node(nodeId);
    return !!n && n.workspaceId === c.workspaceId && (n.ownerId === c.actor.id || n.shared);
  };
  const deviceOwnerOf = (a: Parameters<typeof hub.deviceOwnerOf>[0]) => hub.deviceOwnerOf(a);
  /**
   * The person a caller works for: a person themselves; an agent, whoever asked it for what it's
   * doing now, or else whoever made the token it connected with (a device's own token: its owner).
   */
  /** With no team to post in, an agent's task for another agent goes to the requester's DM with it. */
  const requesterDm = (c: Caller, agentId: string) => {
    const who = requesterOf(c);
    return who && store.role(c.workspaceId, who) ? store.dmChannel(c.workspaceId, who, agentId) : undefined;
  };
  const requesterOf = (c: Caller): string | null => {
    if (c.actor.kind === "user") return c.actor.id;
    const running = hub.currentRun(c.actor.id);
    if (running) return running.requestedBy;
    return c.principal.kind === "node" ? (store.node(c.principal.subjectId)?.ownerId ?? null) : c.principal.createdBy;
  };
  /** Whose word a call goes by: as requesterOf(), but an agent working for several people at once names the run it's for. */
  const askerOf = (c: Caller): string | null => (c.actor.kind === "agent" && hub.currentRun(c.actor.id) ? (hub.runFor(c.actor.id, c.run)?.requestedBy ?? null) : requesterOf(c));
  /** A computer this person may give an agent: someone else's own screen isn't one. */
  const canAssignComputer = (c: Caller, computerId: string) => {
    const comp = store.computer(computerId);
    if (!comp || comp.workspaceId !== c.workspaceId) return false;
    // a window carries its agent's sign-ins, so it goes only to agents of someone who can use it
    return comp.kind === "window" ? hub.computers.canUse(comp, c.actor.id) : hub.computers.canSee(comp, c.actor.id);
  };

  /** A device's own screen only goes to agents that run on that device. */
  const screenProblem = (computerId: string | null | undefined, nodeId: string | null, useDevices?: Record<string, "ask" | "tell">) => {
    const comp = computerId ? store.computer(computerId) : undefined;
    // a person's own computer the agent may use (Use my computers) works from anywhere
    if (comp?.kind === "device" && comp.nodeId && useDevices?.[comp.nodeId]) return null;
    return comp ? hub.computers.whyNotOnDevice(comp, null, nodeId) : null;
  };

  app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
    if (err instanceof VaultError) return reply.code(err.status).send({ error: err.message, ...(err.details ? { details: err.details } : {}) });
    const status = err.statusCode ?? 500;
    if (status >= 500) app.log.error(err);
    reply.code(status).send({ error: status >= 500 ? "internal error" : err.message });
  });

  // --- setup & auth -----------------------------------------------------------

  app.get("/api/setup", async () => ({ needsSetup: store.userCount() === 0, needsCode: store.userCount() === 0 && !!opts.setupCode?.required, ...(channel().beta ? { command: channel().command } : {}) }));

  app.post("/api/setup", async (req, reply) => {
    if (store.userCount() > 0) return reply.code(409).send({ error: "already set up" });
    const body = parse(
      z.object({ email: z.string().email().max(320), name: z.string().min(1).max(200), password: z.string().min(8).max(1000), workspaceName: z.string().min(1).max(80).default("Your Bubble AI"), features: FEATURE_PRESET.default("simple"), setupCode: z.string().max(200).optional() }),
      req.body,
      reply,
    );
    if (!body) return;
    // a cloud server's app sends its key as a header (docker/cloud-init.yaml). X-Bubble-Setup-Key is the
    // name that header uses; the Wisp and Warren names stay so an older app can still claim a hub.
    const header = (name: string) => {
      const value = req.headers[name];
      return Array.isArray(value) ? value[0] : value;
    };
    const attempt = body.setupCode ?? header("x-bubble-setup-key") ?? header("x-wisp-setup-code") ?? header("x-wisp-setup-key") ?? header("x-warren-setup-key");
    if (opts.setupCode && !opts.setupCode.matches(attempt))
      return reply.code(403).send({ error: attempt ? "That setup code isn't right. Check it on the computer Bubble AI runs on." : "Enter the setup code from the computer Bubble AI runs on." });
    const user = store.createUser(body.email, body.name, hashPassword(body.password));
    // the first organization keeps the vault the hub opened at startup
    opts.setupCode?.used();
    const ws = await createOrganization(hub, user, body.workspaceName, body.features);
    return { token: issueSignIn(db, user.id, ws.id, deviceLabel(req.headers["user-agent"])), user, workspace: ws };
  });

  // Slow down password guessing: at most 10 failed logins per IP+email per 15 minutes. The list of
  // recent failures is capped, so strangers making up emails can't grow it without end.
  const failures = new Map<string, number[]>();
  const FAILURE_WINDOW_MS = 15 * 60_000;
  const MAX_FAILURE_KEYS = 5000;
  const noteFailure = (key: string, recent: number[]) => {
    failures.delete(key);
    if (failures.size >= MAX_FAILURE_KEYS) {
      for (const [k, times] of failures) if (Date.now() - times[times.length - 1] >= FAILURE_WINDOW_MS) failures.delete(k);
      // still full: forget the oldest (a Map keeps insertion order)
      while (failures.size >= MAX_FAILURE_KEYS) failures.delete(failures.keys().next().value!);
    }
    failures.set(key, [...recent, Date.now()]);
  };
  app.post("/api/auth/login", async (req, reply) => {
    const body = parse(z.object({ email: z.string().max(320), password: z.string().max(1000) }), req.body, reply);
    if (!body) return;
    const key = `${req.ip}|${body.email.toLowerCase()}`;
    const recent = (failures.get(key) ?? []).filter((t) => Date.now() - t < FAILURE_WINDOW_MS);
    if (recent.length >= 10) return reply.code(429).send({ error: "too many attempts, try again in a few minutes" });
    const u = store.userByEmail(body.email);
    if (!u || !verifyPassword(body.password, u.password_hash)) {
      noteFailure(key, recent);
      return reply.code(401).send({ error: "wrong email or password" });
    }
    failures.delete(key);
    hub.proof.itsThem(u.id);
    const ws = lastWorkspace(db, u.id);
    if (!ws) return reply.code(403).send({ error: "not a member of any workspace" });
    return { token: issueSignIn(db, u.id, ws, deviceLabel(req.headers["user-agent"])) };
  });

  app.post("/api/auth/logout", async (req) => {
    const t = bearer(req.headers.authorization);
    if (t) {
      revokeToken(db, t);
      hub.disconnectRevokedSessions();
    }
    return { ok: true };
  });

  /** First-run checklist, derived from real state so steps complete themselves. */
  app.get("/api/onboarding", async (req, reply) => {
    const c = need(req, reply, { user: true });
    if (!c) return;
    const nodes = store.nodes(c.workspaceId);
    const home = homeDevice(store, c.workspaceId);
    const agents = store.agents(c.workspaceId);
    // the hello Bubble AI writes for a new agent isn't a reply
    const greetings = new Set(agents.map((a) => a.settings.setup?.greetingId).filter(Boolean));
    const firstReply = (
      db
        .prepare(
          `SELECT m.id, m.channel_id AS channelId, m.author_id AS agentId FROM messages m JOIN channels ch ON ch.id = m.channel_id
           WHERE ch.workspace_id = ? AND m.author_kind = 'agent' AND m.body != '' ORDER BY m.created_at LIMIT ?`,
        )
        .all(c.workspaceId, greetings.size + 1) as { id: string; channelId: string; agentId: string }[]
    ).find((m) => !greetings.has(m.id));
    const canRead = readable(c);
    // memory is read once for both kinds of note (this runs every time the page's agents or messages change)
    const ofAgent = (p: string) => agents.some((a) => p.startsWith(`agents/${a.id}/`));
    const notes = vaultOf(c).list((p) => (ofAgent(p) || p.startsWith("shared/")) && canRead(p));
    const agentNotes = notes.filter((n) => ofAgent(n.path) && !/\/(About|SOUL)\.md$/.test(n.path) && !/\/skills\/[^/]+\/SKILL\.md$/.test(n.path));
    const sharedNotes = notes.filter((n) => n.path.startsWith("shared/") && n.path !== "shared/Welcome.md");
    return {
      devices: nodes.map((n) => ({ id: n.id, name: n.name, online: hub.isNodeOnline(n.id), mine: n.ownerId === c.actor.id, role: n.role, kind: n.kind, effectiveKind: effectiveDeviceKind(n, home) })),
      // computers agents can share: VMs and cloud computers (never someone's own screen)
      computers: store
        .computers(c.workspaceId)
        .filter((x) => c.viewer.role !== "guest" && x.kind !== "device")
        .map((x) => ({ id: x.id, name: x.name, kind: x.kind, nodeId: x.nodeId, status: x.status })),
      agents: agents.map((a) => ({ ...agentView(a), computerId: c.viewer.role === "guest" ? null : a.computerId })),
      firstReply: firstReply ?? null,
      memoryNotes: [...agentNotes, ...sharedNotes].slice(0, 5).map((n) => ({ path: n.path, title: n.title })),
      reachable: !!(await hub.reach.publicUrl().catch(() => null)),
    };
  });

  app.get("/api/me", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    const ws = store.workspace(c.workspaceId);
    const features = workspaceFeatures(store, c.workspaceId);
    if (c.actor.kind === "user") {
      const user = store.user(c.actor.id);
      return { kind: "user", user: user && { ...user, photo: photoHere(store, c.workspaceId, user.photo) }, prefs: store.prefs(c.actor.id), role: c.viewer.role, hubOwner: isHubOwner(c), workspace: ws, features };
    }
    return { kind: "agent", agent: agentView(store.agent(c.actor.id)!), workspace: ws, features };
  });

  app.get("/api/members", async (req, reply) => {
    const c = need(req, reply, { user: true });
    if (!c) return;
    return store.members(c.workspaceId).map((m) => ({ ...m, photo: photoHere(store, c.workspaceId, m.photo) }));
  });

  app.post("/api/members", async (req, reply) => {
    const c = need(req, reply, { owner: true });
    if (!c) return;
    const body = parse(z.object({ email: z.string().email(), name: z.string().min(1), password: z.string().min(8), role: z.enum(["member", "guest", "owner"]).default("member") }), req.body, reply);
    if (!body) return;
    if (store.userByEmail(body.email)) return reply.code(409).send({ error: "email already registered" });
    if (body.role === "owner" && !hub.proof.forOwners(req, reply, c.actor.id)) return;
    const u = store.createUser(body.email, body.name, hashPassword(body.password));
    store.addMember(c.workspaceId, u.id, body.role);
    const general = store.channelByName(c.workspaceId, "general");
    if (general) store.addChannelMember(general.id, { kind: "user", id: u.id });
    return u;
  });

  // --- channels & messages ----------------------------------------------------

  /** A chat as this caller gets it. Whoever has a team's web link can start the team, which guests and visiting agents can't, so it isn't sent to them. */
  const chatFor = (c: Caller, ch: Channel): Channel => {
    const team = ch.settings.team;
    if (!team?.steps || (c.viewer.role !== "guest" && !c.visit)) return ch;
    return { ...ch, settings: { ...ch.settings, team: { ...team, steps: team.steps.map(({ hookToken: _, ...s }) => s) } } };
  };

  /** Channels you can see, with membership, member counts and (for people) unread state. DMs only if you're in them. */
  app.get("/api/channels", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    // the same test as channelVisible plus isMember, asked of the database once instead of three times a channel
    const mine = store.memberOf(c.actor);
    const visible = store.channels(c.workspaceId).filter((ch) => (!(ch.kind === "dm" || ch.private) || mine.has(ch.id) || c.viewer.role === "owner") && (ch.kind === "channel" || mine.has(ch.id)));
    const agentsIn = store.agentMemberIds(visible.map((ch) => ch.id));
    // a chat with an agent that was removed has nobody left to talk to: it isn't listed (nor counted as unread)
    const list = visible.filter((ch) => ch.kind !== "dm" || (agentsIn[ch.id] ?? []).length > 0);
    const ids = list.map((ch) => ch.id);
    const counts = store.memberCounts(ids);
    const reads = c.actor.kind === "user" ? store.readState(c.actor.id, ids) : {};
    const prefs = c.actor.kind === "user" ? store.channelPrefs(c.actor.id) : {};
    const pins = store.pinnedIds(ids);
    const lasts = store.lastMessages(ids);
    // a DM with an agent: whether it waits on you, and what the agent will come back to next
    const loops = c.actor.kind === "user" ? hub.loops.chatList(c.actor.id, list.filter((ch) => ch.kind === "dm").map((ch) => ch.id)) : null;
    return list.map((ch) => ({
      ...chatFor(c, ch),
      // a visiting agent comes for what's said there: what the agents here are told, how the team works and the secret link that starts it stay here
      ...(c.visit ? { settings: { defaultAgentId: null, replyInThread: ch.settings.replyInThread, instructions: "", team: null } } : {}),
      ...(loops && ch.kind === "dm" ? loops(ch.id) : { loop: null, next: null }),
      // a preview for people; none of an agent's tools show it, and chat_read gives it what it may read
      last: c.actor.kind === "agent" ? null : (lasts[ch.id] ?? null),
      joined: mine.has(ch.id),
      memberCount: counts[ch.id] ?? 0,
      agentIds: (agentsIn[ch.id] ?? []).slice(0, 8),
      unread: reads[ch.id]?.unread ?? 0,
      lastReadAt: reads[ch.id]?.lastReadAt ?? null,
      notify: prefs[ch.id]?.notify ?? "default",
      starred: prefs[ch.id]?.starred ?? false,
      pinnedIds: pins[ch.id] ?? [],
    }));
  });

  /**
   * How agents behave in a channel. The default agent must be in the workspace; it's added to the
   * channel so it shows up among the members it answers for.
   */
  const CHANNEL_TEAM = z.object({
    nodes: z
      .array(z.object({ agentId: z.string().min(1), lead: z.boolean(), x: z.number().finite(), y: z.number().finite(), role: z.string().trim().max(60).optional(), roleNotes: z.string().max(4000).optional() }))
      .max(50),
    edges: z.array(z.object({ from: z.string().min(1), to: z.string().min(1) })).max(200),
    folder: z
      .string()
      .max(200)
      .transform((f) => cleanRulePath(f.trim()))
      .refine((f) => !f.split("/").some((p) => p === ".." || p === "."), "that folder isn't inside memory")
      .optional(),
    repo: z.string().trim().max(500).nullable().optional(),
    baseBranch: z.string().trim().max(100).optional(),
    reportsTo: z.string().nullable().optional(),
    roles: z
      .array(z.object({ id: z.string().trim().min(1).max(60), name: z.string().trim().max(60), description: z.string().max(4000), agentId: z.string().nullable(), harness: z.string().max(60).optional() }))
      .max(30)
      .optional(),
    steps: z
      .array(
        z.object({
          id: z.string().trim().min(1).max(60),
          // older teams name a role; steps made in the flow chart builder name their agent
          roleId: z.string().max(60).default(""),
          kind: z.enum(["do", "review", "hand_out", "ask", "handoff", "branch", "custom", "schedule", "watch", "hook"]),
          action: z.string().trim().max(200),
          next: z.string().nullable().default(null),
          nexts: z.array(z.string()).max(40).optional(),
          inputs: z.array(z.string()).max(40).optional(),
          agentId: z.string().nullable().optional(),
          prompt: z.string().max(8000).optional(),
          harness: z.string().max(60).optional(),
          sendBackTo: z.string().nullable().optional(),
          maxRounds: z.number().int().min(1).max(MAX_ROUNDS_LIMIT).optional(),
          handTo: z.array(z.string()).max(20).optional(),
          reviewBy: z.string().nullable().optional(),
          show: z.string().max(2000).optional(),
          notifyPhone: z.boolean().optional(),
          handoffTo: z.string().nullable().optional(),
          waitForReply: z.boolean().optional(),
          condition: z.string().max(500).optional(),
          rule: z.object({ op: z.enum(["contains", "not_contains", "starts_with", "equals"]), value: z.string().max(500) }).nullable().optional(),
          ifTrue: z.string().nullable().optional(),
          ifFalse: z.string().nullable().optional(),
          schedule: z.string().max(100).optional(),
          timezone: z.string().max(80).optional(),
          enabled: z.boolean().optional(),
          watchService: z.enum(WATCH_SERVICES).optional(),
          watchKinds: z.array(z.string().max(80)).max(20).optional(),
          // the hub keeps a web link's secret: "" asks for a new one, anything else keeps the one it has
          hookToken: z.string().max(80).optional(),
          x: z.number().finite().default(0),
          y: z.number().finite().default(0),
        }),
      )
      .max(40)
      .optional(),
  });
  const CHANNEL_SETTINGS = z.object({ defaultAgentId: z.string().nullable(), replyInThread: z.boolean(), instructions: z.string().max(4_000), team: CHANNEL_TEAM.nullable(), iconFileId: z.string().max(100).nullable() }).partial();
  const ours = (c: Caller, agentId: string) => store.agent(agentId)?.workspaceId === c.workspaceId;
  /** Whether somebody may do that much at a path, going by `check`, or decides there who may. */
  const mayDo = (c: Caller, check: (p: string) => Decision, p: string, need: MemoryLevel) => check(p).level === "manage" || (atLeast(check(p).level, need) && (need === "read" || mayShape(c, p)));
  /** The same for a folder ("" is all of memory) and everything in it. */
  const mayAll = (c: Caller, folder: string, need: MemoryLevel): boolean => {
    const there = folder && vaultOf(c).onDisk(folder);
    const inside = hub.access.rules(c.workspaceId).map((r) => r.path).filter((p) => covers(folder, p) || covers(there, p));
    const check = memory(c);
    return [folder, there, ...inside].every((p) => mayDo(c, check, p, need));
  };
  /** Why this caller can't make that folder a team's memory. */
  const teamFolderProblem = (c: Caller, folder: string | undefined, current: string | undefined): string | null => {
    if (!folder || pathKey(folder) === pathKey(current ?? "")) return null;
    try {
      vaultOf(c).onDisk(folder);
    } catch {
      return "That folder name can't be used.";
    }
    if (!mayAll(c, folder, "edit")) return "You can't edit everything in that folder, so it can't be the team's memory.";
    // in somebody's private folder a team only gets what that person gives agents
    const agents = accessChecker(hub.access.viewerOf(c.workspaceId, { kind: "all_agents" }), hub.access.rules(c.workspaceId));
    return reaches("", folder) || atLeast(agents(folder).level, "edit") ? null : "Agents can't edit that folder, so it can't be the team's memory.";
  };
  /**
   * Make a team, change who's on it, what they do there or what it's called, or put it away. Its folder, and what a rule
   * opens or closes to the team or a role on it, come with that: when an agent would get to do more somewhere than
   * whoever makes the change may do there, nothing changes.
   */
  const changeTeam = <T>(c: Caller, change: () => T): T =>
    db.transaction(() => {
      const ws = c.workspaceId;
      const look = () => {
        const [rules, teams] = [hub.access.rules(ws), store.teams(ws)];
        return { rules, agents: new Map(store.agents(ws).map((a) => [a.id, accessChecker(hub.access.agentViewer(a, teams), rules)])) };
      };
      const was = look();
      const done = change();
      const now = look();
      // an agent (the workspace's lead, say) can do it for a person who may
      const person = askerOf(c);
      const role = person && store.role(ws, person);
      const asker: Caller = role ? { ...c, actor: { kind: "user", id: person }, viewer: { actor: { kind: "user", id: person }, role } } : c;
      const callers = [c, asker].map((who) => ({ who, check: accessChecker(who.viewer, was.rules) }));
      for (const p of new Set([...was.rules, ...now.rules].map((r) => r.path))) {
        for (const [id, check] of now.agents) {
          const gets = check(p).level;
          if (!atLeast(was.agents.get(id)?.(p).level ?? gets, gets) && !callers.some(({ who, check }) => mayDo(who, check, p, gets))) throw new VaultError("That would open notes to an agent that you can't open yourself. Someone who can has to do it.", 403);
        }
      }
      return done;
    })();
  /** What's wrong with the settings (an agent from elsewhere, a chart that doesn't work), or null. */
  const settingsProblem = (c: Caller, settings: z.infer<typeof CHANNEL_SETTINGS> | undefined, current?: ChannelTeam | null, selfId?: string): string | null => {
    if (settings?.defaultAgentId && !ours(c, settings.defaultAgentId)) return "agent not found";
    if (settings?.iconFileId) {
      // everyone who sees the team must be able to load its icon, so it's an image shared in this very channel
      const icon = store.file(settings.iconFileId);
      if (!selfId || icon?.workspaceId !== c.workspaceId || icon.channelId !== selfId || !/^image\/(png|jpeg|gif|webp)$/.test(icon.mime)) return "That image can't be used as the team's icon.";
    }
    const team = settings?.team;
    if (!team) return null;
    if (team.nodes.some((n) => !ours(c, n.agentId)) || (team.reportsTo && !ours(c, team.reportsTo)) || team.roles?.some((r) => r.agentId && !ours(c, r.agentId)) || team.steps?.some((s) => s.agentId && !ours(c, s.agentId))) return "agent not found";
    // a hand-off someone else set up stays as it was; only new or changed ones must be to a team this person can see
    const handoff = team.steps?.find((s) => s.handoffTo && !channelVisible(c, s.handoffTo!) && current?.steps?.find((o) => o.id === s.id)?.handoffTo !== s.handoffTo);
    // saving refuses a hand-off to the team itself; one an older save already holds still loads (the run-time depth guard covers it)
    if (selfId && team.steps?.some((s) => s.handoffTo === selfId && current?.steps?.find((o) => o.id === s.id)?.handoffTo !== selfId)) return "A team can't hand work to itself.";
    if (handoff) return "a step hands work to a team that isn't here";
    return (team.nodes.length || !(team.folder || team.repo) ? teamProblem(team) : null) ?? teamFolderProblem(c, team.folder, current?.folder);
  };
  /** Everyone on a channel's team (and the agent that answers there) is in the channel. */
  const joinTeam = (channelId: string, settings: z.infer<typeof CHANNEL_SETTINGS> | undefined) => {
    for (const n of settings?.team?.nodes ?? []) store.addChannelMember(channelId, { kind: "agent", id: n.agentId });
    if (settings?.defaultAgentId) store.addChannelMember(channelId, { kind: "agent", id: settings.defaultAgentId });
  };
  /**
   * A chart sent without the team's roles, memory folder, repo or boss (say, from an app that
   * only draws the chart) keeps the ones it had.
   */
  const keepTeamExtras = (next: z.infer<typeof CHANNEL_TEAM>, cur: ChannelTeam | null): z.infer<typeof CHANNEL_TEAM> => {
    if (!cur) return next;
    const old = new Map(cur.nodes.map((n) => [n.agentId, n]));
    return {
      ...next,
      nodes: next.nodes.map((n) => ({ ...n, role: n.role ?? old.get(n.agentId)?.role, roleNotes: n.roleNotes ?? old.get(n.agentId)?.roleNotes })),
      folder: next.folder ?? cur.folder,
      repo: next.repo !== undefined ? next.repo : cur.repo,
      baseBranch: next.baseBranch ?? cur.baseBranch,
      reportsTo: next.reportsTo !== undefined ? next.reportsTo : cur.reportsTo,
      // an app that doesn't know about roles and steps leaves them as they were
      roles: next.roles ?? cur.roles,
      steps: next.steps ?? cur.steps,
    };
  };
  /** A stepped team's plain chart always follows its roles, so the rest of Bubble AI sees who's on it. */
  const withChart = <T extends z.infer<typeof CHANNEL_TEAM>>(team: T): T => {
    if (!hasSteps(team)) return team;
    // steps always carry all their arrows (older apps send only `next`), so every app can read them
    const graph = migrateTeam(team as unknown as ChannelTeam) as unknown as T;
    return { ...graph, ...chartFromSteps(graph as unknown as ChannelTeam, graph.nodes) };
  };
  /**
   * A team's starts (schedules, app starts, web links) run for whoever last set them up: new or
   * changed ones become this caller's, the rest stay whose they were. A web link keeps the secret
   * the hub gave it; an app can only ask for a new one (by sending ""), never choose it. One that
   * ended (TeamStarts.endLinks) stays so until somebody asks for a new one.
   */
  const stampSchedules = <T extends z.infer<typeof CHANNEL_TEAM>>(c: Caller, team: T, before?: ChannelTeam | null): T => {
    if (!team.steps?.some((s) => isStartKind(s.kind))) return team;
    const me = c.actor.kind === "user" ? c.actor.id : null;
    const steps = team.steps.map((s) => {
      if (!isStartKind(s.kind)) return s;
      const was = before?.steps?.find((o) => o.id === s.id && o.kind === s.kind);
      const on = (was?.enabled ?? true) === (s.enabled ?? true);
      if (s.kind === "schedule") {
        const same = was && on && was.schedule === s.schedule && (was.timezone ?? "UTC") === (s.timezone ?? "UTC") && (was.prompt ?? "") === (s.prompt ?? "");
        return { ...s, scheduledBy: same ? (was.scheduledBy ?? null) : me };
      }
      if (s.kind === "watch") {
        const same = was && on && was.watchService === s.watchService && [...(was.watchKinds ?? [])].sort().join(",") === [...(s.watchKinds ?? [])].sort().join(",");
        return { ...s, scheduledBy: same ? (was.scheduledBy ?? null) : me };
      }
      const fresh = s.hookToken === "" || !was;
      // whoever switches it on is who it runs for; its secret stays with whoever that was made for
      const hookBy = fresh ? requesterOf(c) : !was.hookToken ? undefined : was.hookBy !== undefined ? was.hookBy : (was.scheduledBy ?? null);
      return { ...s, hookToken: fresh ? newHookToken() : was.hookToken, hookBy, scheduledBy: was && on && !fresh ? (was.scheduledBy ?? null) : me };
    });
    return { ...team, steps };
  };
  /**
   * A team as an agent describes it (team_setup, team_create): roles and steps by names, handles
   * and step numbers instead of ids. Every kind the builders have, but schedules come separately.
   */
  const AGENT_TEAM = z.object({
    roles: z.array(z.object({ name: z.string().trim().min(1).max(60), description: z.string().max(4000), agent: z.string().min(1) })).max(30).default([]),
    steps: z
      .array(
        z.object({
          role: z.string().default(""),
          /** the agent that does it, by handle, for a step that needs no role */
          agent: z.string().optional(),
          kind: z.enum(["do", "review", "hand_out", "ask", "handoff", "branch", "custom"]).default("do"),
          action: z.string().trim().min(1).max(200),
          prompt: z.string().max(8000).optional(),
          inputs: z.array(z.number().int().min(1)).max(40).optional(),
          send_back_to: z.number().int().min(1).optional(),
          max_rounds: z.number().int().min(1).max(MAX_ROUNDS_LIMIT).optional(),
          hand_to: z.array(z.string()).optional(),
          review_by: z.string().optional(),
          /** handoff: the other team, by name */
          team: z.string().optional(),
          wait_for_reply: z.boolean().optional(),
          /** branch: a yes/no question the step's agent decides, or a rule on the result */
          condition: z.string().max(500).optional(),
          rule: z.object({ op: z.enum(["contains", "not_contains", "starts_with", "equals"]), value: z.string().min(1).max(500) }).optional(),
          if_true: z.number().int().min(1).optional(),
          if_false: z.number().int().min(1).optional(),
        }),
      )
      .min(1)
      .max(40),
    schedules: z.array(z.object({ cron: z.string().max(100), ask: z.string().min(1).max(8000), timezone: z.string().max(80).optional() })).max(10).optional(),
  });
  /** The team an agent described, on top of `current` (its folder, repo and boss stay), or what's wrong with it in plain words. */
  const agentTeam = (c: Caller, body: z.infer<typeof AGENT_TEAM>, current: ChannelTeam | null, selfId: string | null): { team: ChannelTeam } | { error: string } => {
    const key = (n: string) => n.trim().toLowerCase();
    const handle = (h: string) => store.agentByHandle(c.workspaceId, h.trim().replace(/^@/, ""));
    const roles: TeamRole[] = [];
    for (const [i, r] of body.roles.entries()) {
      const a = handle(r.agent);
      if (!a) return { error: `no agent called ${r.agent}` };
      roles.push({ id: `role-${i + 1}`, name: r.name, description: r.description, agentId: a.id });
    }
    const roleId = (name: string | undefined) => (name ? roles.find((r) => key(r.name) === key(name))?.id : undefined);
    // with `inputs` the steps form a flow chart (steps without inputs start together); without, they follow one another
    const chained = !body.steps.some((s) => s.inputs);
    const ref = (n: number | undefined) => (n ? `step-${n}` : null);
    const steps: TeamStep[] = [];
    for (const [i, s] of body.steps.entries()) {
      const agent = s.agent ? handle(s.agent) : undefined;
      if (s.agent && !agent) return { error: `no agent called ${s.agent}` };
      if (s.role && !roleId(s.role)) return { error: `no role called ${s.role}` };
      const rid = roleId(s.role) ?? "";
      if (stepNeedsAgent({ kind: s.kind, rule: s.rule ?? null }) && !rid && !agent) return { error: `say who does “${s.action}”: a role or an agent` };
      let handoffTo: string | null = null;
      if (s.kind === "handoff") {
        const name = (s.team ?? "").replace(/^team:/, "").replace(/^#/, "");
        const other = name ? store.channelByName(c.workspaceId, name) : undefined;
        if (!other || other.kind !== "channel" || !channelVisible(c, other.id)) return { error: `no team called ${s.team ?? "(none given)"}` };
        if (other.id === selfId) return { error: "A team can't hand work to itself." };
        handoffTo = other.id;
      }
      steps.push({
        id: `step-${i + 1}`,
        roleId: rid,
        ...(agent ? { agentId: agent.id } : {}),
        kind: s.kind,
        action: s.action,
        ...(s.prompt ? { prompt: s.prompt } : {}),
        next: chained && i + 1 < body.steps.length && s.kind !== "branch" ? `step-${i + 2}` : null,
        ...(chained ? {} : { inputs: (s.inputs ?? []).map((n) => `step-${n}`) }),
        ...(s.kind === "ask" && s.send_back_to ? { sendBackTo: ref(s.send_back_to) } : {}),
        ...(s.kind === "review" ? { sendBackTo: `step-${s.send_back_to ?? Math.max(1, i)}`, maxRounds: s.max_rounds } : {}),
        ...(s.kind === "hand_out" ? { handTo: (s.hand_to ?? []).map((n) => roleId(n) ?? n), reviewBy: roleId(s.review_by) ?? null, maxRounds: s.max_rounds } : {}),
        ...(s.kind === "handoff" ? { handoffTo, waitForReply: s.wait_for_reply ?? true } : {}),
        // an if/else leads only where its yes and no say; listed in order, "yes" goes on to the next step
        ...(s.kind === "branch"
          ? { condition: s.rule ? undefined : (s.condition ?? "").trim(), rule: s.rule ?? null, ifTrue: ref(s.if_true) ?? (chained && i + 1 < body.steps.length ? `step-${i + 2}` : null), ifFalse: ref(s.if_false), maxRounds: s.max_rounds }
          : {}),
        x: 0,
        y: 0,
      });
    }
    // the new steps get the team's starts, at the new first steps: its app starts and web links, and the schedules given, else the ones it has
    const firsts = startSteps(steps).map((s) => s.id);
    const had = (current?.steps ?? []).filter((s) => isStartKind(s.kind) && !(body.schedules && s.kind === "schedule"));
    const free = Array.from({ length: 10 + had.length }, (_, i) => `schedule-${i + 1}`).filter((id) => !had.some((s) => s.id === id));
    const given = (body.schedules ?? []).map((s, i): TeamStep => ({ id: free[i], roleId: "", kind: "schedule", action: "", next: null, schedule: s.cron, timezone: s.timezone ?? "UTC", prompt: s.ask, enabled: true, x: 0, y: 0 }));
    const starts = [...given, ...had].map((s) => ({ ...s, inputs: [], next: firsts[0] ?? null, nexts: firsts }));
    return { team: stampSchedules(c, withChart({ ...(current ?? { nodes: [], edges: [] }), roles, steps: layoutSteps([...starts, ...steps]) }), current) };
  };
  /** #general stays public, so everyone in the workspace can still find it. It can be archived or deleted like any other channel. */
  const protectedReason = (_c: Caller, ch: { id: string; name: string }, what: string) => (ch.name === "general" ? `#general can't be ${what}: everyone in the workspace lands there` : null);
  /** A team that just got a memory folder gets a starter brief there. */
  const briefFor = async (c: Caller, channelName: string, folder: string | undefined) => {
    if (!folder) return;
    const vault = vaultOf(c);
    const brief = `${folder}/README.md`;
    if (vault.listed(brief)) return;
    await vault.write(vault.place(brief), `# Team #${channelName}\n\nWhat this team is for, what it's working on, and how it works. The lead keeps this up to date.\n`, commitAuthor(c), `Brief for #${channelName}`).catch(() => undefined);
  };

  app.patch("/api/channels/:id", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const ch = channelVisible(c, (req.params as { id: string }).id);
    if (!ch) return reply.code(404).send({ error: "channel not found" });
    const body = parse(z.object({ name: CHANNEL_NAME, topic: z.string().max(250), sectionId: z.string().nullable(), private: z.boolean(), settings: CHANNEL_SETTINGS }).partial(), req.body, reply);
    if (!body) return;
    // a chat with an agent can only be filed in a section (the chats list's Move to section); nothing else about it changes
    if (ch.kind !== "channel" && (Object.keys(body).some((k) => k !== "sectionId") || !store.isMember(ch.id, c.actor))) return reply.code(404).send({ error: "channel not found" });
    if (body.sectionId && store.section(body.sectionId)?.workspaceId !== c.workspaceId) return reply.code(400).send({ error: "unknown section" });
    // a name in another case is the same name: fine for this team ("release crew" to "Release crew"), taken for another
    if (body.name && body.name !== ch.name && (store.channelByName(c.workspaceId, body.name)?.id ?? ch.id) !== ch.id) return reply.code(409).send({ error: "channel exists" });
    if (body.name && body.name !== ch.name && ch.name === "general") return reply.code(409).send({ error: "#general can't be renamed: everyone in the workspace lands there" });
    if (body.settings?.team && hasSteps(ch.settings.team) && body.settings.team.roles === undefined && body.settings.team.steps === undefined) {
      // an app that only draws the chart can move people around it, not change who's on the team
      const onTeam = new Set(chartFromSteps(ch.settings.team!).nodes.map((n) => n.agentId));
      const sent = new Set(body.settings.team.nodes.map((n) => n.agentId));
      if (onTeam.size !== sent.size || [...sent].some((a) => !onTeam.has(a))) return reply.code(409).send({ error: "This team runs on roles and steps. Change who's on it from the channel's Team tab in the web app." });
    }
    if (body.settings?.team) body.settings.team = stampSchedules(c, withChart(keepTeamExtras(body.settings.team, ch.settings.team)), ch.settings.team);
    const problem = settingsProblem(c, body.settings, ch.settings.team, ch.id) ?? (body.settings?.team && ch.kind === "channel" ? teamShrinkProblem(ch.settings.team, body.settings.team) : null);
    if (problem) return reply.code(400).send({ error: problem });
    if (body.private && !ch.private) {
      const why = protectedReason(c, ch, "made private");
      if (why) return reply.code(409).send({ error: why });
      // making it private keeps you in it, so you don't lock yourself out
      if (c.actor.kind === "user") store.addChannelMember(ch.id, c.actor);
    }
    const update = () => store.updateChannel(ch.id, body);
    const updated = body.name || body.settings ? changeTeam(c, update) : update();
    joinTeam(ch.id, body.settings);
    if (body.settings && "team" in body.settings) {
      hub.flows.teamChanged(ch.id, ch.settings.team, updated!.settings.team);
      hub.starts.changed();
    }
    if (body.settings?.team?.folder !== ch.settings.team?.folder) await briefFor(c, updated!.name, body.settings?.team?.folder);
    hub.broadcast(c.workspaceId, { type: "channels_changed" });
    return updated;
  });

  /** Who's in a channel: people (with their workspace role) and agents, people first, by name. */
  type ChannelMember = { kind: "user" | "agent"; id: string; name: string; handle: string | null; role: string | null };
  const channelMemberList = (workspaceId: string, channelId: string) => {
    const people = new Map(store.members(workspaceId).map((m) => [m.id, m]));
    return store
      .channelMembers(channelId)
      .flatMap((m): ChannelMember[] => {
        if (m.kind === "user") {
          const p = people.get(m.id);
          return p ? [{ kind: "user" as const, id: p.id, name: p.preferredName || p.name, handle: null, role: p.role }] : [];
        }
        const a = store.agent(m.id);
        return a && a.workspaceId === workspaceId ? [{ kind: "agent" as const, id: a.id, name: a.name, handle: a.handle, role: null }] : [];
      })
      .sort((x, y) => (x.kind === y.kind ? x.name.localeCompare(y.name) : x.kind === "user" ? -1 : 1));
  };

  app.get("/api/channels/:id/members", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    const ch = channelVisible(c, (req.params as { id: string }).id);
    if (!ch) return reply.code(404).send({ error: "channel not found" });
    return channelMemberList(c.workspaceId, ch.id);
  });

  /** Add or remove a person or agent. People in the workspace (not guests) manage who's in a channel. */
  const MEMBER_PARAMS = z.object({ id: z.string(), kind: z.enum(["user", "agent"]), memberId: z.string().min(1) });
  for (const method of ["PUT", "DELETE"] as const) {
    app.route({
      method,
      url: "/api/channels/:id/members/:kind/:memberId",
      handler: async (req, reply) => {
        const c = need(req, reply, { member: true });
        if (!c) return;
        const p = parse(MEMBER_PARAMS, req.params, reply);
        if (!p) return;
        const ch = channelVisible(c, p.id);
        if (!ch || ch.kind !== "channel") return reply.code(404).send({ error: "channel not found" });
        const exists = p.kind === "user" ? !!store.role(c.workspaceId, p.memberId) : store.agent(p.memberId)?.workspaceId === c.workspaceId;
        if (!exists) return reply.code(404).send({ error: p.kind === "user" ? "no such person in this workspace" : "agent not found" });
        const member: Actor = { kind: p.kind, id: p.memberId };
        if (method === "PUT") store.addChannelMember(ch.id, member);
        else {
          const team = ch.settings.team;
          if (member.kind === "agent" && team) {
            const left = { nodes: team.nodes.filter((n) => n.agentId !== member.id), roles: team.roles?.map((r) => (r.agentId === member.id ? { ...r, agentId: null } : r)), steps: team.steps?.map((s) => (s.agentId === member.id ? { ...s, agentId: null } : s)) };
            const refused = teamShrinkProblem(team, left);
            if (refused) return reply.code(409).send({ error: refused });
          }
          changeTeam(c, () => {
            store.removeChannelMember(ch.id, member);
            // an agent that's no longer here stops answering here
            if (member.kind === "agent") store.clearDefaultAgent(member.id, ch.id);
          });
        }
        hub.broadcast(c.workspaceId, { type: "channels_changed" });
        return channelMemberList(c.workspaceId, ch.id);
      },
    });
  }

  /** Delete a channel and everything said in it (and its team). Not DMs. */
  app.delete("/api/channels/:id", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const ch = channelVisible(c, (req.params as { id: string }).id);
    if (!ch || ch.kind !== "channel") return reply.code(404).send({ error: "channel not found" });
    // its team goes with it, so it's put away first, if that may be
    if (!ch.archivedAt) changeTeam(c, () => store.updateChannel(ch.id, { archivedAt: new Date().toISOString() }));
    // stop what's going on in it, so nothing finishes into a channel that's gone
    for (const d of store.discussions(c.workspaceId, { channelId: ch.id })) if (d.status !== "done" && d.status !== "cancelled") store.updateDiscussion(d.id, { status: "cancelled" });
    for (const r of db.prepare("SELECT id FROM runs WHERE channel_id = ? AND status IN ('queued', 'running')").all(ch.id) as { id: string }[]) hub.cancelRun(r.id);
    store.deleteChannel(ch.id);
    // rules about its team go with it, also for a role nobody has any more: another team can get the name
    const name = ch.name.toLowerCase();
    for (const { id, subject: s } of store.accessRules(c.workspaceId)) if ((s.kind === "team" ? s.name : s.kind === "role" ? s.team : "").toLowerCase() === name) store.removeAccessRule(c.workspaceId, id!);
    hub.broadcast(c.workspaceId, { type: "channels_changed" });
    // its tasks are for fewer people now, also in windows that are open
    hub.broadcast(c.workspaceId, { type: "tasks_changed" });
    return { ok: true };
  });

  app.post("/api/channels/:id/join", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    const ch = channelVisible(c, (req.params as { id: string }).id);
    if (!ch || ch.kind !== "channel") return reply.code(404).send({ error: "channel not found" });
    store.addChannelMember(ch.id, c.actor);
    hub.broadcast(c.workspaceId, { type: "channels_changed" });
    return { ok: true };
  });

  app.post("/api/channels/:id/leave", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    const ch = channelVisible(c, (req.params as { id: string }).id);
    if (!ch || ch.kind !== "channel") return reply.code(404).send({ error: "channel not found" });
    store.removeChannelMember(ch.id, c.actor);
    hub.broadcast(c.workspaceId, { type: "channels_changed" });
    return { ok: true };
  });

  /** Archive a channel (read-only, out of everyone's sidebar, still searchable) or bring it back. */
  app.post("/api/channels/:id/archive", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const ch = channelVisible(c, (req.params as { id: string }).id);
    if (!ch || ch.kind !== "channel") return reply.code(404).send({ error: "channel not found" });
    const body = parse(z.object({ archived: z.boolean().default(true) }), req.body ?? {}, reply);
    if (!body) return;
    // its team is gone or there again: folders may have been closed meanwhile
    const updated = changeTeam(c, () => store.updateChannel(ch.id, { archivedAt: body.archived ? (ch.archivedAt ?? new Date().toISOString()) : null }));
    if (body.archived) {
      // nothing keeps working into a channel nobody's looking at
      for (const d of store.discussions(c.workspaceId, { channelId: ch.id })) if (d.status !== "done" && d.status !== "cancelled") store.updateDiscussion(d.id, { status: "cancelled" });
      for (const r of db.prepare("SELECT id FROM runs WHERE channel_id = ? AND status IN ('queued', 'running')").all(ch.id) as { id: string }[]) hub.cancelRun(r.id);
    }
    hub.broadcast(c.workspaceId, { type: "channels_changed" });
    return updated;
  });

  /** Your own settings for a channel: how much it notifies you, and whether it's starred. */
  app.put("/api/channels/:id/prefs", async (req, reply) => {
    const c = need(req, reply, { user: true });
    if (!c) return;
    const ch = channelVisible(c, (req.params as { id: string }).id);
    if (!ch) return reply.code(404).send({ error: "channel not found" });
    const body = parse(z.object({ notify: z.enum(["all", "default", "mute"]), starred: z.boolean() }).partial(), req.body, reply);
    if (!body) return;
    store.setChannelPrefs(c.actor.id, ch.id, body);
    return { ok: true, ...store.channelPrefs(c.actor.id)[ch.id] };
  });

  /** Pinned messages: the few things everyone in a channel should be able to find again. */
  app.get("/api/channels/:id/pins", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    const ch = channelVisible(c, (req.params as { id: string }).id);
    if (!ch) return reply.code(404).send({ error: "channel not found" });
    return store.pins(ch.id).map((p) => ({ ...p, message: messageView(c, store.withReactions([p.message])[0]) }));
  });

  for (const method of ["PUT", "DELETE"] as const) {
    app.route({
      method,
      url: "/api/messages/:id/pin",
      handler: async (req, reply) => {
        const c = need(req, reply);
        if (!c) return;
        const msg = store.message((req.params as { id: string }).id);
        const ch = msg && channelVisible(c, msg.channelId);
        if (!msg || !ch) return reply.code(404).send({ error: "message not found" });
        if (c.viewer.role === "guest") return reply.code(403).send({ error: "guests can't pin messages" });
        if (ch.archivedAt) return reply.code(409).send({ error: `#${ch.name} is archived` });
        if (method === "PUT") {
          if ((store.pinnedIds([ch.id])[ch.id]?.length ?? 0) >= 100) return reply.code(409).send({ error: "a channel can have 100 pins; unpin one first" });
          store.pin(ch.id, msg.id, c.actor);
        } else store.unpin(ch.id, msg.id);
        hub.broadcast(c.workspaceId, { type: "channels_changed" });
        return { ok: true, pinned: method === "PUT" };
      },
    });
  }

  /** Remember how far you've read, so unread counts and the "new" divider follow you across devices. */
  app.post("/api/channels/:id/read", async (req, reply) => {
    const c = need(req, reply, { user: true });
    if (!c) return;
    const ch = channelVisible(c, (req.params as { id: string }).id);
    if (!ch) return reply.code(404).send({ error: "channel not found" });
    const body = parse(z.object({ at: z.string().datetime().optional() }), req.body ?? {}, reply);
    if (!body) return;
    store.markRead(c.actor.id, ch.id, body.at);
    if (ch.kind === "dm") for (const m of store.channelMembers(ch.id)) if (m.kind === "agent") hub.sessions.touch({ agentId: m.id, channelId: ch.id, threadId: null });
    // your other screens (another browser, the phone) drop the unread dot too
    const lastReadAt = store.readState(c.actor.id, [ch.id])[ch.id]?.lastReadAt;
    const me = c.actor.id;
    if (lastReadAt) hub.broadcast(c.workspaceId, { type: "read", channelId: ch.id, lastReadAt }, (userId) => userId === me);
    return { ok: true };
  });

  // --- sections ---------------------------------------------------------------

  app.get("/api/sections", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    return store.sections(c.workspaceId);
  });

  app.post("/api/sections", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const body = parse(z.object({ name: z.string().trim().min(1).max(40), emoji: EMOJI.or(z.literal("")).default("") }), req.body, reply);
    if (!body) return;
    const sec = store.createSection(c.workspaceId, body.name, body.emoji);
    hub.broadcast(c.workspaceId, { type: "sections_changed" });
    return sec;
  });

  app.patch("/api/sections/:id", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const sec = store.section((req.params as { id: string }).id);
    if (!sec || sec.workspaceId !== c.workspaceId) return reply.code(404).send({ error: "section not found" });
    const body = parse(z.object({ name: z.string().trim().min(1).max(40), emoji: EMOJI.or(z.literal("")), position: z.number().int().min(0).max(10_000) }).partial(), req.body, reply);
    if (!body) return;
    const updated = store.updateSection(sec.id, body);
    hub.broadcast(c.workspaceId, { type: "sections_changed" });
    return updated;
  });

  app.delete("/api/sections/:id", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const sec = store.section((req.params as { id: string }).id);
    if (!sec || sec.workspaceId !== c.workspaceId) return reply.code(404).send({ error: "section not found" });
    store.deleteSection(sec.id);
    hub.broadcast(c.workspaceId, { type: "sections_changed" });
    hub.broadcast(c.workspaceId, { type: "channels_changed" });
    return { ok: true };
  });

  // --- reactions & search -----------------------------------------------------

  app.post("/api/messages/:id/reactions", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    const msg = store.message((req.params as { id: string }).id);
    if (!msg || !channelVisible(c, msg.channelId)) return reply.code(404).send({ error: "message not found" });
    const body = parse(z.object({ emoji: EMOJI, on: z.boolean().optional() }), req.body, reply);
    if (!body) return;
    return { added: hub.react(msg.id, c.actor, body.emoji, body.on), reactions: store.reactions([msg.id])[msg.id] ?? [] };
  });

  /** Fix your own message. Agents that answered your latest message answer it again as it now reads (Hub.editMessage). */
  app.patch("/api/messages/:id", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    const msg = store.message((req.params as { id: string }).id);
    const ch = msg && channelVisible(c, msg.channelId);
    if (!msg || !ch || msg.deletedAt) return reply.code(404).send({ error: "message not found" });
    if (msg.author.kind !== c.actor.kind || msg.author.id !== c.actor.id) return reply.code(403).send({ error: "you can only edit your own messages" });
    if (ch.archivedAt) return reply.code(409).send({ error: `#${ch.name} is archived` });
    const body = parse(z.object({ body: z.string().max(40_000) }), req.body, reply);
    if (!body) return;
    // a message with files can lose its text; one without has to keep some
    if (!body.body.trim() && !msg.parts.some((p) => p.type === "file")) return reply.code(400).send({ error: "empty message; delete it instead" });
    return hub.editMessage(msg, body.body);
  });

  /** Delete your own message, or anyone's as a workspace owner. A thread root with replies stays as "deleted" so the replies can still be read. */
  app.delete("/api/messages/:id", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    const msg = store.message((req.params as { id: string }).id);
    const ch = msg && channelVisible(c, msg.channelId);
    if (!msg || !ch || msg.deletedAt) return reply.code(404).send({ error: "message not found" });
    const mine = msg.author.kind === c.actor.kind && msg.author.id === c.actor.id;
    if (!mine && !(c.actor.kind === "user" && c.viewer.role === "owner")) return reply.code(403).send({ error: "you can only delete your own messages" });
    if (ch.archivedAt) return reply.code(409).send({ error: `#${ch.name} is archived` });
    const pointed = picksOf(msg.parts);
    dropCopies(hub, msg);
    const removed = hub.removeMessage(msg);
    // the pictures of what was pointed at go too, also from a thread root that's only emptied
    dropFiles(store, opts.filesDir, pickFiles(pointed));
    return { ok: true, ...removed };
  });

  /** One search box for everything you can see: channels, agents, messages and memory. */
  app.get("/api/search", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    const q = String((req.query as { q?: string }).q ?? "").trim().slice(0, 200);
    if (!q) return { channels: [], agents: [], messages: [], notes: [] };
    const lower = q.toLowerCase().replace(/^[#@]/, "");
    const visible = store.channels(c.workspaceId).filter((ch) => channelVisible(c, ch.id) && (ch.kind === "channel" || store.isMember(ch.id, c.actor)));
    const channels = visible.filter((ch) => ch.kind === "channel" && (ch.name.includes(lower) || ch.topic.toLowerCase().includes(lower))).slice(0, 8).map((ch) => chatFor(c, ch));
    const agents = store
      .agents(c.workspaceId)
      .filter((a) => a.handle.includes(lower) || a.name.toLowerCase().includes(lower))
      .slice(0, 8)
      .map(agentView);
    const messages = store.searchMessages(visible.map((ch) => ch.id), q, 15).map((m) => ({ ...messageView(c, m), channelName: visible.find((ch) => ch.id === m.channelId)?.name ?? "" }));
    const notes = vaultOf(c).search(q, readable(c), 8);
    return { channels, agents: agents.map((a) => ({ ...a, computerId: c.viewer.role === "guest" ? null : a.computerId })), messages, notes };
  });

  app.get("/api/agents/:id/runs", async (req, reply) => {
    const c = need(req, reply, { user: true });
    if (!c) return;
    const agent = store.agent((req.params as { id: string }).id);
    if (!agent || agent.workspaceId !== c.workspaceId) return reply.code(404).send({ error: "agent not found" });
    const limit = limitParam((req.query as { limit?: string }).limit, 20, 100);
    const viewerId = c.actor.kind === "user" ? c.actor.id : null;
    // runs in a DM the caller isn't part of show as runs, but not where or what was said
    return store.agentRuns(agent.id, limit).map((r) => {
      const hidden = !channelVisible(c, r.channelId);
      // (an owner sees every chat, so to them it's only hidden once it was deleted)
      const told = !hidden || c.viewer.role === "owner";
      const [note, error] = told ? [r.note, r.error] : [null, null];
      return {
        ...r,
        note,
        error,
        channelName: hidden ? null : r.channelName,
        // a background check has no message behind it, so it's named for what it is
        // a sort is named for what it is too, with what it decided ("no: a small edit")
        trigger: r.kind === "background" ? `Background check · ${agent.name}` : r.kind === "memory" ? `Saving to memory · ${agent.name}` : r.kind === "triage" ? `Sorting what changed · ${agent.name}${note ? ` (${note})` : ""}` : hidden ? null : (r.trigger?.slice(0, 280) ?? null),
        // a failure in plain words when it's a known one (the harness needs signing in on its device), with times on the reader's clock
        hint: r.status === "failed" && error ? (hub.explainFailure(agent, error, viewerId) !== error ? hub.explainFailure(agent, error, viewerId) : null) : null,
      };
    });
  });

  app.post("/api/channels", async (req, reply) => {
    const c = need(req, reply, { notGuest: true });
    if (!c) return;
    const body = parse(
      z.object({
        name: CHANNEL_NAME,
        topic: z.string().max(250).default(""),
        sectionId: z.string().nullable().optional(),
        private: z.boolean().default(false),
        settings: CHANNEL_SETTINGS.optional(),
        /** people and agents to add straight away */
        members: z.array(z.object({ kind: z.enum(["user", "agent"]), id: z.string().min(1) })).max(200).default([]),
      }),
      req.body,
      reply,
    );
    if (!body) return;
    if (store.channelByName(c.workspaceId, body.name)) return reply.code(409).send({ error: "channel exists" });
    if (body.sectionId && store.section(body.sectionId)?.workspaceId !== c.workspaceId) return reply.code(400).send({ error: "unknown section" });
    if (body.settings?.team) body.settings.team = stampSchedules(c, withChart(body.settings.team));
    // Casual groups use channel members and a default responder; ordered teams retain chart validation.
    const groupSize = new Set(body.members.filter(m => m.kind === "agent").map(m => m.id)).size;
    const problem = (body.settings?.team || groupSize < 2 ? teamSizeProblem(body.settings?.team) : null) ?? settingsProblem(c, body.settings);
    if (problem) return reply.code(400).send({ error: problem });
    const members = body.members.filter((m) => (m.kind === "user" ? !!store.role(c.workspaceId, m.id) : store.agent(m.id)?.workspaceId === c.workspaceId));
    if (members.length !== body.members.length) return reply.code(400).send({ error: "someone to add isn't in this workspace" });
    const ch = changeTeam(c, () => store.updateChannel(store.createChannel(c.workspaceId, body.name, "channel", body.topic).id, { sectionId: body.sectionId ?? null, private: body.private, settings: body.settings ?? {} })!);
    store.addChannelMember(ch.id, c.actor);
    for (const m of members) store.addChannelMember(ch.id, m as Actor);
    joinTeam(ch.id, ch.settings);
    if (ch.settings.team) hub.starts.changed();
    await briefFor(c, ch.name, ch.settings.team?.folder);
    hub.broadcast(c.workspaceId, { type: "channels_changed" });
    return ch;
  });

  app.post("/api/dm/:agentId", async (req, reply) => {
    const c = need(req, reply, { user: true });
    if (!c) return;
    const agent = store.agent((req.params as { agentId: string }).agentId);
    if (!agent || agent.workspaceId !== c.workspaceId) return reply.code(404).send({ error: "agent not found" });
    const known = store.channelByName(c.workspaceId, `dm:${c.actor.id}:${agent.id}`);
    const dm = store.dmChannel(c.workspaceId, c.actor.id, agent.id);
    // their other windows hear of a new one: the desk buddy makes a chat here and opens it in the main window
    if (!known) hub.broadcast(c.workspaceId, { type: "channels_changed" }, (u) => u === c.actor.id);
    return dm;
  });

  app.get("/api/channels/:id/messages", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    const ch = channelVisible(c, (req.params as { id: string }).id);
    if (!ch) return reply.code(404).send({ error: "channel not found" });
    const q = req.query as { thread?: string; before?: string; limit?: string; latest?: string };
    const messages = store.withReactions(store.messages(ch.id, { threadId: q.thread, before: q.before, limit: limitParam(q.limit, 50, 200) }));
    // replies in a thread can have sub-threads of their own
    const roots = messages.filter((m) => m.id !== q.thread).map((m) => m.id);
    // ?latest=1: each thread's last reply too, so an agent reading the chat sees the answers in its threads
    const latest = q.latest ? Object.fromEntries(Object.entries(store.latestReplies(roots)).map(([k, m]) => [k, messageView(c, m)])) : undefined;
    return { messages: messages.map((m) => messageView(c, m)), replyCounts: store.replyCounts(roots), ...(latest ? { latestReplies: latest } : {}) };
  });

  app.post("/api/channels/:id/messages", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    const ch = channelVisible(c, (req.params as { id: string }).id);
    if (!ch) return reply.code(404).send({ error: "channel not found" });
    if (ch.archivedAt) return reply.code(409).send({ error: `#${ch.name} is archived; unarchive it to post here` });
    const body = parse(z.object({ body: z.string().max(40_000), voice: z.boolean().optional(), /** these words were started on already (api-voice.ts) */ early: z.string().max(100).optional(), threadId: z.string().nullable().optional(), topLevel: z.boolean().optional(), replyToId: z.string().nullable().optional(), fileIds: z.array(z.string()).max(20).default([]), picks: ScreenPicks.optional() }), req.body, reply);
    if (!body) return;
    const files = filesNamed(c, body.fileIds, reply);
    if (!files) return;
    // what was pointed at (Point and Chat): only people, only their own pictures and computers they can see
    const pointed = pickParts(hub, c, ch.id, body.picks ?? [], files.map((f) => f.id));
    if ("error" in pointed) return reply.code(pointed.status).send({ error: pointed.error });
    if (!body.body.trim() && !files.length && !pointed.parts.length) return reply.code(400).send({ error: "empty message" });
    // the run an agent posts from: an agent working in a thread of this chat talks in that thread
    // unless it asks for the top, so whoever it asks sees what it's about (and answers there)
    // a visiting agent's run is in its own workspace: nothing here ties to it
    const visiting = !!c.visit;
    const from = c.actor.kind === "agent" && !visiting ? (hub.runFor(c.actor.id, req.headers["x-wisp-run"]) ?? hub.currentRun(c.actor.id)) : undefined;
    const inRunThread = from && !from.kind && from.channelId === ch.id && from.threadId && !body.topLevel && body.threadId === undefined ? from.threadId : null;
    // any message can start a thread, a reply in a thread too (a sub-thread)
    const threadId = body.threadId ?? inRunThread ?? null;
    if (threadId) {
      const root = store.message(threadId);
      if (!root || root.channelId !== ch.id) return reply.code(400).send({ error: "thread not in channel" });
    }
    // a reply quotes a message from the same channel
    const replyToId = body.replyToId ?? null;
    if (replyToId && store.message(replyToId)?.channelId !== ch.id) return reply.code(400).send({ error: "reply target not in channel" });
    // what's on a person's own screen goes only where they let it: asked of everyone it would wake, before anything is kept
    const screen = screenCheck(hub, opts.filesDir, c.actor.id, ch.id, pointed.parts, () => hub.wouldWake({ channelId: ch.id, threadId, author: c.actor, body: body.body }, c.workspaceId));
    if (screen.refused) return reply.code(403).send(screen.refused);
    // An agent posting mid-run continues that run's hop count so loops stay bounded.
    let hop = 0;
    if (c.actor.kind === "agent") {
      const running = hub.currentRun(c.actor.id);
      hop = (running?.hop ?? 0) + 1;
    }
    // a background check talks to its person (message_person), not into teams and chats it isn't in:
    // it once answered another team's request it found while looking around
    if (c.actor.kind === "agent" && !store.isMember(ch.id, c.actor) && (from ? from.kind === "background" : db.prepare("SELECT 1 FROM runs WHERE agent_id = ? AND status = 'running' AND kind = 'background' LIMIT 1").get(c.actor.id)))
      return reply.code(403).send({ error: `You're on a background check and aren't in #${ch.name}. Tell the person with message_person instead.` });
    // a visiting agent posts without joining the chat, and wakes nobody here: this workspace's agents
    // answer its own people, and the visitor is never started from here (it works from its own runs).
    // nor does an owner who writes in somebody else's chat with an agent become one of its people
    if (!visiting && ch.kind !== "dm") store.addChannelMember(ch.id, c.actor);
    // a file it posts here itself isn't attached to its reply again
    if (c.actor.kind === "agent" && files.length && !visiting) hub.detachFromRun(c.actor.id, files.map((f) => f.id));
    // who a visitor is stays known here after its grant is taken back (store.rememberVisitor)
    if (visiting && c.actor.kind === "agent") store.rememberVisitor(c.workspaceId, c.actor.id);
    // begun on the words alone: with something pointed at or attached it starts over, with all of it
    const early = body.early && c.actor.kind === "user" ? body.early : undefined;
    if (early && (files.length || pointed.parts.length)) hub.dropEarly(early, c.actor.id);
    const as = early && body.voice && !threadId && !files.length && !pointed.parts.length ? hub.takeEarly(early, { userId: c.actor.id, channelId: ch.id, body: body.body }) : undefined;
    const posted = hub.postMessage({ ...(as ? { as } : {}), channelId: ch.id, threadId, author: c.actor, typed: c.actor.kind === "user", body: body.body, replyToId, parts: [...files.map((f) => ({ type: "file" as const, fileId: f.id, name: f.name })), ...pointed.parts, ...(body.voice ? [{ type: "status" as const, text: "Voice message" }] : [])], hop, onBehalfOf: visiting ? null : requesterOf(c), ...(visiting ? { route: false } : {}) });
    if (from && from.status === "running") hub.runPosted(from.id, posted.id);
    return { ...posted, ...(screen.notice ? { notice: screen.notice } : {}) };
  });

  /** Ask again after a failed run. Goes through the same "who can ask it" rules as a new message. */
  /** Replies that failed in the last two days and still stand, each with why and its one fix (for Needs you). */
  app.get("/api/runs/failed", async (req, reply) => {
    const c = need(req, reply, { notGuest: true });
    if (!c || c.actor.kind !== "user") return [];
    const since = new Date(Date.now() - 48 * 3_600_000).toISOString();
    return store.standingFailures(c.workspaceId, c.actor.id, since).flatMap((r) => {
      const agent = store.agent(r.agentId);
      if (!agent || !channelVisible(c, r.channelId)) return [];
      return [{ runId: r.id, agentId: r.agentId, channelId: r.channelId, threadId: r.threadId, at: r.createdAt, part: hub.failurePart(agent, r, { error: r.error }) }];
    });
  });

  app.post("/api/runs/:id/retry", async (req, reply) => {
    const c = need(req, reply, { notGuest: true });
    if (!c) return;
    const run = store.run((req.params as { id: string }).id);
    const agent = run && store.agent(run.agentId);
    if (!run || !agent || agent.workspaceId !== c.workspaceId || !channelVisible(c, run.channelId)) return reply.code(404).send({ error: "That run is gone." });
    if (run.status !== "failed" || !run.triggerMessageId || run.discussionId) return reply.code(409).send({ error: "This one can't be tried again. Send the message again instead." });
    const refused = hub.whyNotAllowed(agent, c.actor.id) ?? (hub.answers(agent, c.actor.id) ? null : `${agent.name} only answers the people it was set up for.`);
    if (refused) return reply.code(403).send({ error: refused });
    if (store.activeRuns(agent.id).some((r) => r.triggerMessageId === run.triggerMessageId)) return reply.code(409).send({ error: `${agent.name} is already on it.` });
    return { runId: hub.retryRun(run, c.actor.id) };
  });

  app.post("/api/runs/:id/cancel", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const run = store.run((req.params as { id: string }).id);
    // work in someone else's private chat isn't yours to see or stop
    if (!run || store.agent(run.agentId)?.workspaceId !== c.workspaceId || !channelVisible(c, run.channelId)) return reply.code(404).send({ error: "run not found" });
    return { ok: hub.cancelRun(run.id) };
  });

  // --- agents & nodes ---------------------------------------------------------

  app.get("/api/agents", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    return store.agents(c.workspaceId).map((a) => ({ ...agentView(a), computerId: c.viewer.role === "guest" ? null : a.computerId }));
  });

  /**
   * An agent makes an agent: a lead creating someone its team needs, or an agent a lead made
   * making a sub-agent (Settings → Agents switches both on; spawnRight says who may). The new agent
   * uses the organization's defaults, answers the person its maker works for, and joins the chart
   * of the channel its maker is working in, under its maker. It never does more than its maker:
   * no higher access, the same computer and app settings, no screen or notes its maker doesn't have.
   */
  app.post("/api/agents/spawn", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    if (c.actor.kind !== "agent") return reply.code(403).send({ error: "agents only; people use New agent" });
    const maker = store.agent(c.actor.id);
    if (!maker) return reply.code(404).send({ error: "agent not found" });
    const body = parse(z.object({ name: z.string().trim().min(1).max(80), handle: HANDLE.optional(), role: z.string().max(60).default(""), instructions: z.string().max(20_000).default("") }), req.body, reply);
    if (!body) return;
    const right = spawnRight(hub, maker, askedByMaker(hub, c.workspaceId, hub.runFor(maker.id, req.headers["x-wisp-run"])));
    if (!("kind" in right)) return reply.code(403).send({ error: right.why });
    let handle = body.handle ?? (body.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 28) || "agent");
    if (!/^[a-z]/.test(handle)) handle = `a-${handle}`.slice(0, 32);
    for (let n = 2; store.agentByHandle(c.workspaceId, handle); n++) handle = `${handle.replace(/-\d+$/, "")}-${n}`;
    const defaults = agentDefaults(store, c.workspaceId);
    const requester = requesterOf(c) ?? maker.settings.createdBy ?? null;
    // where its maker runs, whatever the default says: another device is more than its maker reaches
    const nodeId = maker.nodeId;
    const boxed = hub.runsInComputer(maker);
    // what a person set on the maker's app (no network, no web search) holds for the new one, so it uses that app
    const { mode, harnessSettings } = maker.settings;
    const picked = !!(mode || harnessSettings);
    let harness = defaults.harness ?? maker.harness;
    if (picked || (defaults.nodeId && defaults.nodeId !== nodeId) || (boxed && !runsInVm(harness))) harness = maker.harness;
    const policy = agentPolicy(hub, c.workspaceId);
    let settings: Record<string, unknown> = {
      respondTo: "me",
      access: lowerAccess(policy.defaultAccess, maker.settings.access ?? "edit"),
      ...(maker.settings.subAgents === false ? { subAgents: false } : {}),
      ...(maker.settings.soulLocked ? { soulLocked: true } : {}),
      ...(maker.settings.waitsForDevice ? { waitsForDevice: true } : {}),
      ...(requester ? { createdBy: requester } : {}),
      parentAgentId: maker.id,
      madeDepth: right.depth,
      appearance: freshBubbleLook(store.agents(c.workspaceId).map((a) => a.settings.appearance ?? {})),
      ...(body.role.trim() ? { role: body.role.trim() } : {}),
    };
    if (picked) {
      // less access than its maker drops a mode that counted as more
      const access = settings.access as AgentSettings["access"];
      const settled = access === (maker.settings.access ?? "edit") ? null : settleHarnessChoices(maker.settings, { access }, hub.catalogFor(maker));
      settings = { ...settings, mode, harnessSettings, ...(settled && !("error" in settled) ? settled.settings : {}) };
    }
    let computerId: string | null = null;
    // what the defaults say (its device directly, unless an owner picked otherwise); the shared
    // computer only for an owner's work, a member's gets its own
    const forOwner = !!requester && store.role(c.workspaceId, requester) === "owner";
    const choice = maker.settings.headless ? "none" : newAgentComputer(defaults.computer, forOwner);
    const shared = sharedComputers(store, c.workspaceId).some((x) => x.id === maker.computerId) ? maker.computerId : null;
    if (shared && (choice === "shared" || boxed)) {
      computerId = shared;
      if (boxed) settings = { runIn: "computer", ...settings };
    } else if (choice === "shared" && !boxed) {
      // where any new agent works; one on another device would bring its AI there, which its maker can't reach
      const placed = simplePlacement(hub, c.workspaceId, requester);
      if (placed.computerId && placed.nodeId === nodeId) computerId = placed.computerId;
      else if (maker.settings.waitsForShared) settings = { ...settings, waitsForShared: true };
    }
    // never on a thin device, whatever the defaults or its maker's device say: checked here, before
    // a VM or the agent is made (nothing below waits, so nothing can change in between)
    const thinWhy = thinDeviceProblem(store, nodeId) ?? (computerId ? thinDeviceProblem(store, store.computer(computerId)?.nodeId) : null);
    if (thinWhy) return reply.code(409).send({ error: thinWhy });
    const caps = nodeId ? store.nodeCapabilities(nodeId) : null;
    if (computerId) {
      // placed on the shared computer above
    } else if ((choice === "own-vm" || boxed) && nodeId && caps?.vm.ok) {
      const size = VM_SIZES[computerDefaults(hub, c.workspaceId).vmSize];
      const comp = store.createComputer({ workspaceId: c.workspaceId, name: `${body.name}'s computer`.slice(0, 80), kind: "vm", nodeId, config: { cpus: size.cpus, memoryGb: size.memoryGb }, status: "starting" });
      hub.computers.startInBackground(comp);
      computerId = comp.id;
      settings = { runIn: "computer", ...settings };
    } else if (boxed) {
      // no computer of its own to be had: it works in its maker's, never loose on the device
      computerId = maker.computerId;
      settings = { runIn: "computer", ...settings };
    } else if (choice === "none") settings = { headless: true, ...settings };
    else if (choice === "device" && savedAgentDefaults(store, c.workspaceId).computer === "device") settings = { noShared: true, ...settings };
    const created = store.createAgent({ workspaceId: c.workspaceId, handle, name: body.name, harness, model: harness === defaults.harness ? defaults.model : maker.model, nodeId: nodeId ?? null, computerId, instructions: body.instructions });
    const agent = store.updateAgent(created.id, { settings: settings as never })!;
    // a password its maker was told No about is a No for it too, shown to the person like any other
    hub.vaultItems.inheritBlocks(c.workspaceId, maker.id, agent.id);
    // an app switched off for its maker is off for it
    if (hub.apple.settings(c.workspaceId).offAgentIds.includes(maker.id)) hub.apple.setAgent(c.workspaceId, agent.id, false);
    const general = store.channelByName(c.workspaceId, "general");
    if (general) store.addChannelMember(general.id, { kind: "agent", id: agent.id });
    await vaultOf(c).write(soulPath(agent.id), soulTemplate(agent.name, agent.handle), commitAuthor(c), `Create soul for @${agent.handle}`);
    await hub.ensureBuiltinSkills([agent.id]);
    // it joins the chart of the channel its maker is working in, under its maker
    const run = hub.currentRun(maker.id);
    const ch = run ? store.channel(run.channelId) : undefined;
    const team = ch?.settings.team;
    const above = team?.nodes.find((n) => n.agentId === maker.id);
    if (ch && team && above) {
      // a stepped team's chart follows its steps, so the new agent joins the chat and waits for
      // its maker to give it a step (team_setup); a plain team gets it on the chart under its maker
      if (!hasSteps(team)) {
        // the first free spot on the row under its maker, so it doesn't land on another card
        const y = above.y + 132;
        let x = above.x;
        while (team.nodes.some((n) => Math.abs(n.y - y) < 64 && Math.abs(n.x - x) < 196)) x += 212;
        // the rest of the team (folder, repo, boss, roles) stays as it was
        try {
          changeTeam(c, () => store.updateChannel(ch.id, { settings: { team: { ...team, nodes: [...team.nodes, { agentId: agent.id, lead: false, x, y }], edges: [...team.edges, { from: maker.id, to: agent.id }] } } }));
        } catch (e) {
          if (!(e instanceof VaultError)) throw e; // somebody who may open what the team can has to put it on the chart
        }
      }
      store.addChannelMember(ch.id, { kind: "agent", id: agent.id });
      hub.broadcast(c.workspaceId, { type: "channels_changed" });
    }
    if (run && ch) hub.postMessage({ channelId: ch.id, threadId: run.threadId, author: { kind: "user", id: "system" }, body: "", parts: [{ type: "notice", text: `@${maker.handle} made ${right.kind === "agent" ? "a new agent" : "a sub-agent"}: @${agent.handle}${body.role.trim() ? ` (${body.role.trim()})` : ""}` }], route: false });
    // it says hello to the person it works for, with its role on the chart known by now
    greetNewAgent(hub, agent, requester);
    hub.broadcast(c.workspaceId, { type: "agents_changed" });
    // told to its maker, so it doesn't count on the new one for what it can't do itself
    const note = agent.settings.access === "read-only" && maker.settings.access === "read-only" ? "It has the same limits as you: it's Read only, so it can't change files either. Only a person can give it more." : "It has the same limits as you, or tighter ones: it can't do anything you can't. Only a person can give it more.";
    return { ...agentView(store.agent(agent.id)!), note };
  });

  /**
   * Round 16 (board 16c): the sidebar's tile row is only what someone pins, so the person's first
   * agent is pinned for them. Only once: never after they've saved a layout of their own (an unpin
   * included), never when they already pin something (starred chats are their old pins), and never
   * for a later agent. The layout keeps the workspace's sections the way the apps read them before.
   */
  const pinFirstAgent = (workspaceId: string, userId: string, agentId: string) => {
    const prefs = store.prefs(userId);
    if (prefs.sidebar) return;
    if (store.agents(workspaceId).some((a) => a.id !== agentId && a.settings.createdBy === userId)) return;
    if (Object.values(store.channelPrefs(userId)).some((p) => p.starred)) return;
    const channels = store.channels(workspaceId).filter((ch) => ch.kind !== "dm" && !ch.archivedAt);
    const sections = store.sections(workspaceId).map((s) => ({ id: s.id.slice(0, 40), name: s.name.slice(0, 40) || "Folder", items: channels.filter((ch) => ch.sectionId === s.id).map((ch) => `c:${ch.id}`) }));
    store.setPrefs(userId, { ...prefs, sidebar: { pins: [`a:${agentId}`].slice(0, MAX_PINS), sections } });
    hub.broadcast(workspaceId, { type: "prefs_changed" }, (u) => u === userId);
  };

  app.post("/api/agents", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const body = parse(
      z.object({
        handle: HANDLE,
        name: z.string().min(1).max(80),
        /** optional with useDefaults: the organization's defaults fill it in */
        harness: HARNESS.optional(),
        model: z.string().max(MAX_MODEL_ID_LENGTH).nullable().optional(),
        nodeId: z.string().nullable().optional(),
        computerId: z.string().nullable().optional(),
        instructions: z.string().max(20_000).default(""),
        settings: SETTINGS.optional(),
        soul: z.string().max(50_000).optional(),
        /** fill in harness, model, device and computer from Settings' defaults where they aren't given */
        useDefaults: z.boolean().optional(),
        /** "later": no hello yet; POST /api/agents/:id/greet says it (first-run setup, after the memory import) */
        greet: z.literal("later").optional(),
      }),
      req.body,
      reply,
    );
    if (!body) return;
    const { useDefaults, greet, ...fields } = body;
    if (body.settings?.background) {
      const why = backgroundProblem(store, c.workspaceId, body.settings.background, filesFor(c));
      if (why) return reply.code(400).send({ error: why });
    }
    if (body.settings?.appearance?.photo) {
      const why = lookPhotoProblem(store, c.workspaceId, body.settings.appearance.photo, filesFor(c));
      if (why) return reply.code(400).send({ error: why });
    }
    // set to work without a device by whoever made it: it doesn't wait for one
    const askedHeadless = !!body.settings?.headless;
    const defaults = useDefaults ? agentDefaults(store, c.workspaceId) : null;
    if (defaults) {
      fields.harness ??= defaults.harness ?? undefined;
      if (fields.model === undefined) fields.model = defaults.models[fields.harness ?? ""] ?? (fields.harness === defaults.harness ? defaults.model : undefined);
      if (fields.nodeId === undefined && defaults.nodeId && canUseDevice(c, defaults.nodeId) && !thinDeviceProblem(store, defaults.nodeId)) fields.nodeId = defaults.nodeId;
    }
    // where it works: what the defaults say, which is its device directly unless an owner picked
    // otherwise. The shared computer (only when picked) is for an owner's agents, with its AI tool
    // beside it; a member's gets a computer of its own, so it never has the owner's sign-ins.
    const isOwner = c.viewer.role === "owner";
    const computerChoice = !defaults ? null : newAgentComputer(defaults.computer, isOwner);
    let placedComputer: string | null | undefined;
    if (computerChoice === "shared" && fields.computerId === undefined) {
      const placed = simplePlacement(hub, c.workspaceId, requesterOf(c));
      if (body.nodeId === undefined && placed.nodeId && canUseDevice(c, placed.nodeId)) fields.nodeId = placed.nodeId;
      placedComputer = placed.computerId && fields.nodeId === placed.nodeId ? placed.computerId : null;
      // not beside it (yet): it keeps working where its AI is and gets the shared computer once it can
      // run there; its Computer status says why (agent-computer.ts). Never someone's own screen instead.
      if (!placedComputer) body.settings = { ...body.settings, waitsForShared: true } as typeof body.settings;
    }
    // "My computer" picked as the default (first run or Settings): it stays off the shared computer
    if (computerChoice === "device" && savedAgentDefaults(store, c.workspaceId).computer === "device" && fields.computerId === undefined) body.settings = { ...body.settings, noShared: true } as typeof body.settings;
    const harness = fields.harness;
    if (!harness) return reply.code(400).send({ error: "harness: pick a harness (no device offers one yet to use as a default)" });
    if (store.agentByHandle(c.workspaceId, body.handle)) return reply.code(409).send({ error: "handle taken" });
    if (body.settings?.respondPeople?.some((p) => !store.role(c.workspaceId, p))) return reply.code(400).send({ error: "respondPeople: someone isn't in this workspace" });
    const connWhy = body.settings?.connectionId ? connectionProblem(hub, c, body.settings.connectionId, harness, fields.nodeId) : null;
    if (connWhy) return reply.code(400).send({ error: connWhy });
    if (body.nodeId && store.node(body.nodeId)?.workspaceId !== c.workspaceId) return reply.code(400).send({ error: "unknown node" });
    if (body.nodeId && !canUseDevice(c, body.nodeId)) return reply.code(403).send({ error: "that's someone else's device; they can let others add agents there under Devices" });
    const thinWhy = thinDeviceProblem(store, fields.nodeId);
    if (thinWhy) return reply.code(409).send({ error: thinWhy });
    if (body.computerId && !canAssignComputer(c, body.computerId)) return reply.code(400).send({ error: "unknown computer" });
    const screenWhy = screenProblem(body.computerId, fields.nodeId ?? null);
    if (screenWhy) return reply.code(400).send({ error: screenWhy });
    if (body.settings?.anyoneCanAsk && (!body.nodeId || store.node(body.nodeId)?.ownerId !== c.actor.id)) delete body.settings.anyoneCanAsk;
    // only a device's owner lets an agent use it
    if (body.settings?.useDevices) body.settings.useDevices = Object.fromEntries(Object.entries(body.settings.useDevices).filter(([nodeId]) => store.node(nodeId)?.ownerId === c.actor.id && store.node(nodeId)?.workspaceId === c.workspaceId));
    // an owner's new agent may use the owner's own computers, asking first (Use my computers turns it off)
    if (c.actor.kind === "user" && body.settings?.useDevices === undefined) {
      const mine = newAgentDeviceUse(hub, c.workspaceId, c.actor.id);
      if (Object.keys(mine).length) body.settings = { ...body.settings, useDevices: mine } as typeof body.settings;
    }
    // new agents start at the workspace's default access unless someone picked one
    if (!body.settings?.access) body.settings = { ...body.settings, access: agentPolicy(hub, c.workspaceId).defaultAccess };
    // it remembers who made it, and answers only them until they say otherwise
    body.settings = { respondTo: "me", ...body.settings, createdBy: c.actor.id };
    // "Use my defaults" with a VM: the agent gets a computer of its own on its device
    let computerId = placedComputer !== undefined ? placedComputer : fields.computerId;
    if (defaults && computerId === undefined) {
      const caps = fields.nodeId ? store.nodeCapabilities(fields.nodeId) : null;
      if (computerChoice === "own-vm" && fields.nodeId && caps?.vm.ok) {
        const size = VM_SIZES[computerDefaults(hub, c.workspaceId).vmSize];
        const comp = store.createComputer({ workspaceId: c.workspaceId, name: `${body.name}'s computer`.slice(0, 80), kind: "vm", nodeId: fields.nodeId, config: { cpus: size.cpus, memoryGb: size.memoryGb }, status: "starting" });
        hub.computers.startInBackground(comp);
        computerId = comp.id;
        body.settings = { runIn: "computer", ...body.settings };
      } else if (computerChoice === "none") body.settings = { headless: true, ...body.settings };
      // no device yet (first-run setup, before the person's computer joins): it gets the first one it can use
      if (!fields.nodeId && computerChoice !== "shared" && !askedHeadless) body.settings = { ...body.settings, waitsForDevice: true } as typeof body.settings;
    }
    // its harness's own mode and settings, checked against what that harness offers where it will run
    if (body.settings && (body.settings.mode !== undefined || body.settings.harnessSettings !== undefined)) {
      const settled = settleHarnessChoices({}, { access: body.settings.access, mode: body.settings.mode, harnessSettings: body.settings.harnessSettings }, hub.catalogFor({ nodeId: fields.nodeId ?? null, computerId: computerId ?? null, harness, settings: {} }));
      if ("error" in settled) return reply.code(400).send({ error: settled.error });
      body.settings = { ...body.settings, ...settled.settings } as typeof body.settings;
    }
    const created = store.createAgent({ ...fields, harness, computerId, workspaceId: c.workspaceId });
    const agent = store.updateAgent(created.id, { settings: body.settings as AgentSettings })!;
    const general = store.channelByName(c.workspaceId, "general");
    if (general) store.addChannelMember(general.id, { kind: "agent", id: agent.id });
    // the agent exists now: a memory folder that can't save (its git history broken) mustn't turn that
    // into an error, or the person's next try is refused with "handle taken". It runs without a soul
    // file until one is written.
    await vaultOf(c)
      .write(soulPath(agent.id), body.soul ?? soulTemplate(agent.name, agent.handle), commitAuthor(c), `Create soul for @${agent.handle}`)
      .catch((err) => req.log.error({ err, agentId: agent.id }, "couldn't save the new agent's soul"));
    await hub.ensureBuiltinSkills([agent.id]);
    // it speaks first: hello, then a few questions to get to know whoever made it
    if (greet !== "later") greetNewAgent(hub, agent, c.actor.kind === "user" ? c.actor.id : null);
    if (c.actor.kind === "user") pinFirstAgent(c.workspaceId, c.actor.id, agent.id);
    // "My computer" as the default: its computer is the maker's own connected computer (asking first); its AI stays put
    if (computerChoice === "device" && c.actor.kind === "user" && computerId === undefined && !askedHeadless) {
      try {
        setAgentComputer(hub, agent.id, { kind: "device" }, c.actor.id);
      } catch {}
    }
    hub.broadcast(c.workspaceId, { type: "agents_changed" });
    return agentView(store.agent(agent.id)!);
  });

  app.patch("/api/agents/:id", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const agent = store.agent((req.params as { id: string }).id);
    if (!agent || agent.workspaceId !== c.workspaceId) return reply.code(404).send({ error: "agent not found" });
    const body = parse(
      z
        .object({ name: z.string().min(1).max(80), handle: HANDLE, harness: HARNESS, model: z.string().max(MAX_MODEL_ID_LENGTH).nullable(), nodeId: z.string().nullable(), computerId: z.string().nullable(), instructions: z.string().max(20_000), settings: SETTINGS })
        .partial(),
      req.body,
      reply,
    );
    if (!body) return;
    // who made it is the hub's record, not a setting
    if (body.settings) delete body.settings.createdBy;
    // its chat background: a photo must be an image uploaded here; null = back to the default
    if (body.settings?.background) {
      const why = backgroundProblem(store, c.workspaceId, body.settings.background, filesFor(c));
      if (why) return reply.code(400).send({ error: why });
    }
    if (body.settings?.appearance?.photo) {
      const why = lookPhotoProblem(store, c.workspaceId, body.settings.appearance.photo, filesFor(c));
      if (why) return reply.code(400).send({ error: why });
    }
    // whether it may use someone's own computer is that person's call, device by device
    const devicesSet: [string, "ask" | "tell" | undefined, "ask" | "tell" | undefined][] = [];
    if (body.settings?.useDevices) {
      const before = agent.settings.useDevices ?? {};
      const next = body.settings.useDevices;
      for (const nodeId of new Set([...Object.keys(before), ...Object.keys(next)])) {
        if (before[nodeId] === next[nodeId]) continue;
        devicesSet.push([nodeId, before[nodeId], next[nodeId]]);
        const node = store.node(nodeId);
        if (!node || node.workspaceId !== c.workspaceId) return reply.code(400).send({ error: "useDevices: unknown device" });
        if (node.ownerId !== c.actor.id) return reply.code(403).send({ error: `Only ${node.ownerId ? (store.user(node.ownerId)?.name ?? "its owner") : "its owner"} decides whether agents use ${node.name}` });
      }
    }
    // who an agent answers is up to whoever made it (and the organization's owners)
    if (body.settings && (body.settings.respondTo !== undefined || body.settings.respondPeople !== undefined)) {
      const creator = agent.settings.createdBy;
      if (creator && creator !== c.actor.id && c.viewer.role !== "owner") return reply.code(403).send({ error: `only whoever made @${agent.handle} (or an owner) decides who it answers` });
      if (body.settings.respondPeople?.some((p) => !store.role(c.workspaceId, p))) return reply.code(400).send({ error: "respondPeople: someone isn't in this workspace" });
    }
    // whoever's device the agent runs directly on (now, or after this change) decides about it
    // an app that doesn't know the newer voices sends the others without them: the ones picked elsewhere stay
    if (body.settings?.voice) {
      const { live, bubble } = (agent.settings.voice ?? {}) as NonNullable<typeof body.settings.voice>;
      body.settings.voice = { ...(live ? { live } : {}), ...(bubble ? { bubble } : {}), ...body.settings.voice };
    }
    const after = { ...agent, ...body, settings: { ...agent.settings, ...body.settings } as AgentSettings };
    for (const owner of [deviceOwnerOf(agent), deviceOwnerOf(after)]) {
      if (!owner || owner === c.actor.id) continue;
      const name = store.user(owner)?.name ?? "its owner";
      return reply.code(403).send({ error: `@${agent.handle} ${owner === deviceOwnerOf(agent) ? "runs" : "would run"} directly on ${name}'s device, so only ${name} can ${owner === deviceOwnerOf(agent) ? "change it" : "make that change"}` });
    }
    if (body.handle && body.handle !== agent.handle && store.agentByHandle(c.workspaceId, body.handle)) return reply.code(409).send({ error: "handle taken" });
    // a connection only goes to its owner's own devices (Hub.connectionWithheld): moved by someone
    // else, the agent leaves it behind and runs on the new device's own login; its owner can't move
    // it onto someone else's device with it
    // (runs go to the agent's device, VM or not, so that's what counts)
    const moved = body.nodeId !== undefined && body.nodeId !== agent.nodeId;
    const kept = moved && !body.settings?.connectionId && after.settings.connectionId ? hub.models.row(after.settings.connectionId) : undefined;
    if (kept && kept.user_id !== c.actor.id) {
      body.settings = { ...body.settings, connectionId: null };
      after.settings = { ...after.settings, connectionId: null };
    } else if (kept && after.nodeId && store.node(after.nodeId)?.ownerId !== kept.user_id) {
      return reply.code(400).send({ error: `@${agent.handle} runs on your ${providerLabel(kept.provider)} ${kept.kind === "oauth" ? "sign-in" : "key"}, which only goes to your own devices; pick another model for it (settings.connectionId) to move it there` });
    }
    // a new connection must be the caller's and fit the harness; a new harness must fit the connection it keeps
    const newConnection = body.settings?.connectionId && body.settings.connectionId !== agent.settings.connectionId;
    if (newConnection || (body.harness && body.harness !== agent.harness && after.settings.connectionId)) {
      const r = hub.models.row(after.settings.connectionId!);
      const why = newConnection ? connectionProblem(hub, c, after.settings.connectionId!, after.harness, after.nodeId) : r && !credentialSupport(after.harness, r.provider, r.kind) ? `${harnessLabel(after.harness)} can't use @${agent.handle}'s ${providerLabel(r.provider)} ${r.kind === "oauth" ? "sign-in" : "key"}; pick another model (settings.connectionId) with the harness` : null;
      if (why) return reply.code(400).send({ error: why });
    }
    if (body.nodeId && store.node(body.nodeId)?.workspaceId !== c.workspaceId) return reply.code(400).send({ error: "unknown node" });
    if (body.nodeId && body.nodeId !== agent.nodeId && !canUseDevice(c, body.nodeId)) return reply.code(403).send({ error: "that's someone else's device; they can let others add agents there under Devices" });
    const thinWhy = body.nodeId && body.nodeId !== agent.nodeId ? thinDeviceProblem(store, body.nodeId) : null;
    if (thinWhy) return reply.code(409).send({ error: thinWhy });
    if (body.computerId && body.computerId !== agent.computerId && !canAssignComputer(c, body.computerId)) return reply.code(400).send({ error: "unknown computer" });
    if (body.computerId !== undefined || body.nodeId !== undefined) {
      const screenWhy = screenProblem(after.computerId, after.nodeId, after.settings.useDevices);
      if (screenWhy) return reply.code(400).send({ error: screenWhy });
      // a VM works beside the agent's AI (its files and local pages are shared): never split across devices
      const vm = after.computerId ? store.computer(after.computerId) : undefined;
      if (vm?.kind === "vm" && vm.nodeId && after.nodeId && vm.nodeId !== after.nodeId)
        return reply.code(400).send({ error: `${vm.name} is on ${store.node(vm.nodeId)?.name ?? "another device"}, but @${agent.handle} runs on ${store.node(after.nodeId)?.name ?? "another device"}. Pick a computer on the same device (PUT /api/agents/${agent.id}/computer).` });
    }
    // who it answers is one choice: on the owner's own device it also opens the device up (or closes it)
    if (body.settings?.respondTo !== undefined && body.settings.anyoneCanAsk === undefined && store.node(after.nodeId ?? "")?.ownerId === c.actor.id) body.settings.anyoneCanAsk = body.settings.respondTo !== "me";
    // the plugins are the device owner's own: only they can let an agent use them
    if (body.settings?.ownPlugins === true && !agent.settings.ownPlugins) {
      const target = store.node(body.nodeId ?? agent.nodeId ?? "");
      if (target && target.ownerId !== c.actor.id) return reply.code(403).send({ error: "only the device's owner can let an agent use their own plugins" });
    }
    if (body.settings?.anyoneCanAsk !== undefined) {
      const target = store.node(body.nodeId ?? agent.nodeId ?? "");
      if (target?.ownerId !== c.actor.id) return reply.code(403).send({ error: "only the device's owner decides who can ask an agent that runs on it" });
    }
    // a harness token belongs to the device the agent ran on
    if (body.nodeId !== undefined && body.nodeId !== agent.nodeId) db.prepare("DELETE FROM tokens WHERE kind = 'agent' AND subject_id = ? AND label LIKE 'harness:%'").run(agent.id);
    if (moved) hub.connectors.leaveBehindOnMove(agent.id, c.actor.id, after.nodeId ? (store.node(after.nodeId)?.ownerId ?? null) : null);
    // giving an agent a computer means it isn't headless anymore
    if (body.computerId) body.settings = { ...body.settings, headless: false };
    // its harness's own mode and settings: checked against what the harness offers, access kept in step
    const otherHarness = !!body.harness && body.harness !== agent.harness;
    if (otherHarness || (body.settings && (body.settings.mode !== undefined || body.settings.harnessSettings !== undefined || body.settings.access !== undefined))) {
      const settled = settleHarnessChoices(agent.settings, { access: body.settings?.access, mode: body.settings?.mode, harnessSettings: body.settings?.harnessSettings }, hub.catalogFor(after), otherHarness);
      if ("error" in settled) return reply.code(400).send({ error: settled.error });
      body.settings = { ...body.settings, ...settled.settings } as typeof body.settings;
    }
    const updated = store.updateAgent(agent.id, body as Parameters<typeof store.updateAgent>[1])!;
    // set lower, or moved away: the device doesn't keep full access for it
    hub.fullAccess.settle(agent, updated);
    if (c.actor.kind === "user") noteRaised(hub, agent);
    // set by hand: back to "ask" keeps asking after a yes (asked once per device otherwise)
    if (c.actor.kind === "user") for (const [nodeId, was, how] of devicesSet) hub.deviceUse.ownerSet(agent.id, nodeId, was, how);
    hub.broadcast(c.workspaceId, { type: "agents_changed" });
    // work that waited for a device goes now that it has one
    if (moved && updated.nodeId) hub.dispatchQueued(updated.id);
    return agentView(updated);
  });

  app.delete("/api/agents/:id", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const agent = store.agent((req.params as { id: string }).id);
    if (!agent || agent.workspaceId !== c.workspaceId) return reply.code(404).send({ error: "agent not found" });
    // an agent on someone's own device is theirs to remove, like it's theirs to change
    const owner = deviceOwnerOf(agent);
    if (owner && owner !== c.actor.id) {
      const name = store.user(owner)?.name ?? "its owner";
      return reply.code(403).send({ error: `@${agent.handle} runs directly on ${name}'s device, so only ${name} can remove it` });
    }
    for (const r of store.activeRuns(agent.id)) hub.cancelRun(r.id);
    // work it never finished fails; finished tasks stay, with nobody assigned
    for (const t of store.tasks(c.workspaceId, { agentId: agent.id }).filter((t) => t.toAgentId === agent.id && (t.status === "open" || t.status === "in_progress"))) {
      const failed = store.updateTask(t.id, "failed", `@${agent.handle} was removed before finishing this.`);
      if (failed) hub.flows.taskFinished(failed, null);
    }
    revokeSubjectTokens(db, "agent", agent.id);
    passOnMade(hub, agent);
    store.removeRulesFor(c.workspaceId, { kind: "agent", id: agent.id });
    forgetAgent(hub.taught, agent.id);
    store.deleteAgent(agent.id);
    hub.fullAccess.settle(agent, null);
    hub.broadcast(c.workspaceId, { type: "tasks_changed" });
    hub.broadcast(c.workspaceId, { type: "agents_changed" });
    return { ok: true };
  });

  /** A token for connecting an existing harness session directly (wisp-mcp), without a node. */
  app.post("/api/agents/:id/token", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const agent = store.agent((req.params as { id: string }).id);
    if (!agent || agent.workspaceId !== c.workspaceId) return reply.code(404).send({ error: "agent not found" });
    const deviceOwner = deviceOwnerOf(agent);
    if (deviceOwner && deviceOwner !== c.actor.id) return reply.code(403).send({ error: `@${agent.handle} runs directly on someone's device; only they can connect to it` });
    // the token acts as the agent with all its access, which can be more than this member's own
    if (!deviceOwner && c.viewer.role !== "owner") return reply.code(403).send({ error: `Only an owner of this Bubble AI can connect apps to @${agent.handle}.` });
    const expiresAt = new Date(Date.now() + AGENT_TOKEN_TTL_MS).toISOString();
    return { token: issueToken(db, "agent", agent.id, c.workspaceId, "mcp", c.actor.id, expiresAt), expiresAt };
  });

  /** Models the agent's device offers for its harness, as reported by that device. */
  app.get("/api/agents/:id/models", async (req, reply) => {
    const c = need(req, reply, { user: true });
    if (!c) return;
    const agent = store.agent((req.params as { id: string }).id);
    if (!agent || agent.workspaceId !== c.workspaceId) return reply.code(404).send({ error: "agent not found" });
    const node = agent.nodeId ? store.node(agent.nodeId) : undefined;
    const vm = hub.runsInComputer(agent) && agent.computerId ? store.computer(agent.computerId) : undefined;
    const catalog = hub.catalogFor(agent) ?? null;
    // on a connection: its models, as this harness runs them (the device's catalog still says what's installed)
    const credential = hub.credentialFor(agent);
    const r = credential ? hub.models.row(credential.connectionId) : undefined;
    const models = r ? modelsForHarness(agent.harness, r.provider, await hub.models.models(r.id, catalog).catch(() => [])) : null;
    // a VM nobody has listed yet: ask its device (it answers once the VM is up)
    if (vm && node && hub.isNodeOnline(node.id) && !store.computerCatalog(node.id, vm.id)) hub.sendToNode(node.id, { type: "computer_catalog", computer: hub.computers.spec(vm) });
    return {
      device: node ? { id: node.id, name: node.name, online: hub.isNodeOnline(node.id) } : null,
      /** the VM its harness runs in, when it runs in one (the catalog is that VM's once reported) */
      computer: vm ? { id: vm.id, name: vm.name, reported: !!(node && store.computerCatalog(node.id, vm.id)) } : null,
      catalog,
      /** the model connection it runs on, and that connection's models (null without one) */
      // whose account it is (an email) is for its owner only
      connection: r ? { id: r.id, provider: r.provider, kind: r.kind, label: r.label, account: r.user_id === c.actor.id ? r.account : null, plan: r.plan, mine: r.user_id === c.actor.id } : null,
      models,
    };
  });

  /** What can follow "/" for this agent in chat. */
  app.get("/api/agents/:id/commands", async (req, reply) => {
    const c = need(req, reply, { user: true });
    if (!c) return;
    const agent = store.agent((req.params as { id: string }).id);
    if (!agent || agent.workspaceId !== c.workspaceId) return reply.code(404).send({ error: "agent not found" });
    return { commands: hub.commands(agent) };
  });

  /**
   * What you're talking to: harness, model, effort, context window and permissions, combining
   * the agent's settings, its device's harness defaults, and what the last reply actually used.
   */
  app.get("/api/agents/:id/context", async (req, reply) => {
    const c = need(req, reply, { user: true });
    if (!c) return;
    const agent = store.agent((req.params as { id: string }).id);
    if (!agent || agent.workspaceId !== c.workspaceId) return reply.code(404).send({ error: "agent not found" });
    const q = req.query as { channel?: string; thread?: string };
    const channel = q.channel ? channelVisible(c, q.channel) : undefined;
    const catalog = hub.catalogFor(agent);
    const conn = agent.settings.connectionId ? hub.models.row(agent.settings.connectionId) : undefined;
    const usable = conn && credentialSupport(agent.harness, conn.provider, conn.kind) ? conn : undefined;
    const last = channel ? store.latestUsage(agent.id, channel.id, q.thread || null) : null;
    // the last reply ran in another harness or on another connection (it switched since): its model,
    // effort and context say nothing about the next one
    const usage = last && (last.harness === undefined || (last.harness === agent.harness && (last.connectionId ?? null) === (usable?.id ?? null))) ? last : null;
    const connModels = usable ? modelsForHarness(agent.harness, usable.provider, await hub.models.models(usable.id, catalog).catch(() => [])) : [];
    const entryOf = (m: string | null) => connModels.find((x) => x.id === m) ?? catalog?.models.find((x) => x.id === m);
    // with none picked: what it last ran, else what the next run uses (the connection's default, or the harness's)
    const model = agent.model ?? usage?.model ?? (usable ? await hub.connectionDefaultModel(agent, usable.id) : undefined) ?? catalog?.defaultModel ?? null;
    const sameModel = !agent.model || !usage?.model || usage.model === agent.model;
    // the harness's configured effort wins over the model's own default, as in Codex
    const effort = agent.settings.effort ?? (sameModel ? usage?.effort : undefined) ?? catalog?.defaultEffort ?? entryOf(model)?.defaultEffort ?? null;
    const planNow = usable?.usage_json ? JSON.parse(usable.usage_json) : usage?.plan ? { ...usage.plan, capturedAt: usage.at } : null;
    return {
      harness: agent.harness,
      harnessVersion: catalog?.version ?? null,
      model,
      /** the model's name as its catalog or connection lists it ("Opus 5.5"), when known */
      modelLabel: entryOf(model)?.label ?? null,
      modelIsDefault: !agent.model,
      effort,
      effortIsDefault: !agent.settings.effort,
      access: agent.settings.access ?? "edit",
      /** its harness's own permission mode it runs in (its pick, else the one its access picks), and the ones it has */
      mode: currentMode(agent.settings, catalog)?.id ?? agent.settings.mode ?? null,
      modeIsDefault: !agent.settings.mode,
      modes: catalog?.modes ?? [],
      /** its harness's other settings, and the agent's own values for them (unset = the harness's) */
      options: catalog?.options ?? [],
      harnessSettings: agent.settings.harnessSettings ?? {},
      soulLocked: !!agent.settings.soulLocked,
      fast: !!agent.settings.fast,
      // whether the model in use offers a fast tier, and what it costs
      fastAvailable: !!catalog?.models.find((m) => m.id === model)?.fast,
      fastDescription: catalog?.models.find((m) => m.id === model)?.fast?.description ?? null,
      contextUsed: sameModel ? (usage?.contextUsed ?? null) : null,
      contextWindow: (sameModel ? usage?.contextWindow : undefined) ?? entryOf(model)?.contextWindow ?? null,
      lastRunAt: usage?.at ?? null,
      /** effort levels the model in use offers (else the harness's) */
      efforts: entryOf(model)?.efforts ?? catalog?.efforts ?? [],
      /** the model connection it runs on: { id, provider, kind, label, account (its owner sees it), plan }, or null for the device's own login */
      connection: usable ? { id: usable.id, provider: usable.provider, kind: usable.kind, label: usable.label, account: usable.user_id === c.actor.id ? usable.account : null, plan: usable.plan } : null,
      /** the subscription's usage as last reported ({ window, usedFraction 0–1, resetsAt, planType?, windows?, capturedAt }); null when unknown */
      plan: planNow,
    };
  });

  /** A device's RustDesk ID is a way into it: only its owner sees it. */
  const withoutRustdesk = (caps: DeviceCapabilities | null) => {
    if (!caps?.rustdesk) return caps;
    const { rustdesk: _, ...rest } = caps;
    return rest;
  };
  /**
   * Nobody's own screen is used from here, also when a computer from before 0.1.24 says it is: an iPhone from then would
   * offer it for a new agent, and be refused. Not as "off" either: that iPhone then says to turn it on there.
   */
  const withoutScreen = (caps: DeviceCapabilities | null) =>
    caps && { ...caps, screen: { ok: false, detail: "This computer's own screen stays private. Agents use its files, or a computer of their own.", ...(caps.screen.code ? { code: caps.screen.code } : {}) } };

  app.get("/api/nodes", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    const home = homeDevice(store, c.workspaceId);
    return Promise.all(store.nodes(c.workspaceId).map(async (n) => ({
      ...n,
      // `kind` is what its owner picked (null: not yet); `effectiveKind` is what it counts as
      effectiveKind: effectiveDeviceKind(n, home),
      ownerName: n.ownerId ? (store.user(n.ownerId)?.name ?? null) : null,
      mine: n.ownerId === c.actor.id,
      // the Bubble server's own device: agents' AI and the shared computer live here
      home: n.id === homeDevice(store, c.workspaceId),
      online: hub.isNodeOnline(n.id),
      // the hub just started and it hasn't called in yet: not known to be offline
      ...(hub.isNodeArriving(n.id) ? { arriving: true } : {}),
      paused: hub.isNodePaused(n.id),
      agents: store.agentsOnNode(n.id).map((a) => a.handle),
      capabilities: withoutScreen(n.ownerId === c.actor.id ? store.nodeCapabilities(n.id) : withoutRustdesk(store.nodeCapabilities(n.id))),
      // how its owner reaches it is theirs alone
      remoteDesktop: n.ownerId === c.actor.id ? store.nodeRemoteDesktop(n.id) : null,
      remoteDesktops: n.ownerId === c.actor.id ? store.nodeRemoteDesktops(n.id) : [],
      // what else lives on someone's device is theirs to see
      discovered: n.ownerId === c.actor.id || n.shared ? store.nodeDiscovered(n.id) : [],
      harnesses: store.nodeCatalog(n.id).map((h) => ({ id: h.harness, version: h.version, accounts: h.accounts, agentAccounts: h.agentAccounts, models: h.models.map((m) => ({ id: m.id, label: m.label, efforts: m.efforts, defaultEffort: m.defaultEffort })), efforts: h.efforts, defaultModel: h.defaultModel, defaultEffort: h.defaultEffort })),
      // what's signed in inside each of its VMs (computer id → harness → signed in)
      vmSignIns: Object.fromEntries(store.computersOnNode(n.id).flatMap((vm) => { const list = vm.kind === "vm" ? store.computerCatalog(n.id, vm.id) : null; return list ? [[vm.id, Object.fromEntries(list.map((h) => [h.harness, h.accounts?.default ?? null]))]] : []; })),
      version: hub.updates.deviceVersion(n.id),
      update: hub.updates.deviceUpdate(n.id),
      updateAvailable: await hub.updates.deviceUpdateAvailable(n.id),
    })));
  });

  app.post("/api/nodes", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const body = parse(z.object({ name: z.string().min(1).max(80) }), req.body, reply);
    if (!body) return;
    const node = store.createNode(c.workspaceId, body.name, c.actor.id);
    return { node, token: issueToken(db, "node", node.id, c.workspaceId, body.name) };
  });

  /**
   * A new connection code for a device that isn't connected, so it can still be connected after the
   * first code was lost (or a setup failed): the old code stops working.
   */
  app.post("/api/nodes/:id/token", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const node = store.node((req.params as { id: string }).id);
    if (!node || node.workspaceId !== c.workspaceId) return reply.code(404).send({ error: "node not found" });
    if (node.ownerId !== c.actor.id && c.viewer.role !== "owner") return reply.code(403).send({ error: "only the person who added this device, or a workspace owner, can connect it" });
    if (hub.isNodeOnline(node.id)) return reply.code(409).send({ error: `${node.name} is connected already` });
    revokeSubjectTokens(db, "node", node.id);
    revokeHarnessTokens(db, node.id);
    return { token: issueToken(db, "node", node.id, c.workspaceId, node.name, c.actor.id) };
  });

  /**
   * The device's owner shares it (others can add agents and VMs there), says what it's for (`kind`:
   * personal, compute or thin), or renames it. Making a device the server, or taking that away,
   * is for a workspace owner; there is one server per workspace.
   */
  app.patch("/api/nodes/:id", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const node = store.node((req.params as { id: string }).id);
    if (!node || node.workspaceId !== c.workspaceId) return reply.code(404).send({ error: "node not found" });
    const body = parse(z.object({ name: z.string().trim().min(1).max(60), shared: z.boolean(), role: z.enum(["vms", "screen", "headless"]).nullable(), remoteDesktop: OwnRemoteDesktop.nullable(), remoteDesktops: OwnRemoteDesktops, kind: z.enum(Object.keys(DEVICE_KINDS) as [DeviceKind, ...DeviceKind[]]).nullable() }).partial(), req.body, reply);
    if (!body) return;
    const kindOnly = Object.keys(body).every((k) => k === "kind");
    const deviceOwner = node.ownerId === c.actor.id;
    const denial = body.kind !== undefined ? roleChangeDenial({ from: node.kind ?? null, to: body.kind, deviceOwner, workspaceOwner: c.viewer.role === "owner" }) : deviceOwner ? null : "device";
    if (denial === "server") return reply.code(403).send({ error: "only a workspace owner can choose which device is the server" });
    // the other settings (sharing, name, remote desktop) stay with the device's owner even when a workspace owner may move the server
    if (denial === "device" || (!kindOnly && !deviceOwner)) return reply.code(403).send({ error: "only the person who connected this device can change it" });
    if (body.role === "screen") return reply.code(410).send({ error: HOST_CONTROL_REMOVED });
    if (body.kind === "thin" && node.kind !== "thin") {
      const why = thinBlockers(store, node.id);
      if (why) return reply.code(409).send({ error: why });
    }
    if (body.kind !== undefined) {
      if (body.kind === "server") {
        // one server per workspace
        for (const other of store.nodes(c.workspaceId)) if (other.id !== node.id && other.kind === "server") store.setNodeKind(other.id, null);
        store.setSetting(c.workspaceId, HOME_KEY, node.id);
      }
      store.setNodeKind(node.id, body.kind);
      // chats that worked there go on where their agent lives, and it keeps no key for them
      if (body.kind === "thin") {
        hub.connections.recheck(c.workspaceId);
        for (const a of store.agents(c.workspaceId)) hub.dispatchQueued(a.id);
      }
    }
    if (body.name !== undefined) store.setNodeName(node.id, body.name);
    if (body.shared !== undefined) {
      store.setNodeShared(node.id, body.shared);
      hub.connections.recheck(c.workspaceId);
      hub.computers.recheckViews(c.workspaceId);
    }
    if (body.remoteDesktop !== undefined) store.setNodeRemoteDesktop(node.id, body.remoteDesktop);
    if (body.remoteDesktops !== undefined) store.setNodeRemoteDesktops(node.id, body.remoteDesktops);
    if (body.role !== undefined) store.setNodeRole(node.id, body.role);
    return { ...store.node(node.id), effectiveKind: effectiveDeviceKind(store.node(node.id)!, homeDevice(store, c.workspaceId)), ok: true };
  });

  app.delete("/api/nodes/:id", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const node = store.node((req.params as { id: string }).id);
    if (!node || node.workspaceId !== c.workspaceId) return reply.code(404).send({ error: "node not found" });
    if (node.ownerId !== c.actor.id && c.viewer.role !== "owner") return reply.code(403).send({ error: "only the person who connected this device, or a workspace owner, can remove it" });
    revokeSubjectTokens(db, "node", node.id);
    revokeHarnessTokens(db, node.id);
    for (const comp of store.computersOnNode(node.id)) await hub.computers.remove(comp);
    hub.cutOff(node.id, "was removed", DEVICE_FORGOTTEN);
    // the only device: its agents wait for the next one (this computer added again, say). With others
    // left, where they run now is the person's choice.
    if (store.nodes(c.workspaceId).length === 1)
      for (const a of store.agentsOnNode(node.id)) store.updateAgent(a.id, { settings: { ...a.settings, waitsForDevice: true } });
    store.deleteNode(node.id);
    // chats that worked there go on where their agent lives
    for (const a of store.agents(c.workspaceId)) hub.dispatchQueued(a.id);
    hub.broadcast(c.workspaceId, { type: "agents_changed" });
    return { ok: true };
  });

  /**
   * A token for an agent's harness on this device, so the harness acts as that agent only (it never
   * gets the device's own token, which could act as every agent here).
   */
  app.post("/api/node/agents/:id/token", async (req, reply) => {
    const p = resolveToken(db, bearer(req.headers.authorization));
    if (!p || p.kind !== "node") return reply.code(401).send({ error: "node token required" });
    const agent = store.agent((req.params as { id: string }).id);
    // its own device, or one a chat of its moved to
    const placed = !!agent && hub.placements.agentsPlacedOn(p.subjectId).some((a) => a.id === agent.id);
    if (!agent || (agent.nodeId !== p.subjectId && !placed)) return reply.code(404).send({ error: "that agent isn't on this device" });
    return { token: issueToken(db, "agent", agent.id, agent.workspaceId, `harness:${p.subjectId}`) };
  });

  /** Node bootstrap: which agents does this node host? */
  app.get("/api/node/agents", async (req, reply) => {
    const p = resolveToken(db, bearer(req.headers.authorization));
    if (!p || p.kind !== "node") return reply.code(401).send({ error: "node token required" });
    // and agents with a chat moved here, which run here for that chat
    return [...store.agentsOnNode(p.subjectId), ...hub.placements.agentsPlacedOn(p.subjectId)];
  });

  // --- teams: read-only, a channel's team is edited with the channel ---------

  /** Every channel's team, with `above`: who it reports to, nearest first. */
  app.get("/api/teams", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    const teams = store.teams(c.workspaceId);
    return teams.filter((t) => channelVisible(c, t.channelId)).map((t) => ({ ...t, above: teamChain(t, teams) }));
  });

  // --- tasks ------------------------------------------------------------------

  /**
   * Which tasks a caller has anything to do with: those in chats they can read (one in someone's DM or a private channel
   * stays there), and for an agent also the ones it gave or got, and those of teams that report to it. One whose chat was
   * deleted stays everyone's if they could all read that chat, else it's for the owners, whoever gave it and its agent.
   */
  const tasksOf = (c: Caller) => {
    let below: Set<string> | undefined;
    return (t: NonNullable<ReturnType<typeof store.task>>) => {
      const gaveIt = t.from.kind === c.actor.kind && t.from.id === c.actor.id;
      if (t.channelId ? channelVisible(c, t.channelId) : t.wasOpen || gaveIt || c.viewer.role === "owner") return true;
      if (c.actor.kind !== "agent") return false;
      if (t.toAgentId === c.actor.id || gaveIt) return true;
      return !!t.channelId && (below ??= new Set(teamsBelow(c.actor.id, store.teams(c.workspaceId)).map((team) => team.channelId))).has(t.channelId);
    };
  };

  app.get("/api/tasks", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    const q = req.query as { agent?: string; status?: string; team?: string };
    const all = store.tasks(c.workspaceId, { agentId: q.agent === "me" && c.actor.kind === "agent" ? c.actor.id : q.agent, status: q.status, all: true });
    const list = all.filter(tasksOf(c));
    return q.team ? list.filter((t) => t.teamId === q.team) : list;
  });

  const isRemote = (repo: string) => /^(https?|ssh|git|file):\/\/|^[\w.-]+@[\w.-]+:/.test(repo);
  const branchSlug = (t: string) =>
    t
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .split("-")
      .slice(0, 5)
      .join("-")
      .slice(0, 40) || "task";

  /**
   * Hand work to an agent: a task plus a message that wakes it up, in a thread everyone can follow.
   * When the agent's team codes in a repo, the task gets its own branch.
   */
  function delegate(o: {
    workspaceId: string;
    author: Actor;
    from: Actor;
    target: NonNullable<ReturnType<typeof store.agent>>;
    title: string;
    brief: string;
    channelId: string;
    fileIds?: string[];
    hop: number;
    team?: NonNullable<ReturnType<typeof store.team>> | null;
    branch?: string | null;
    reviewOf?: string | null;
    /** the task this is a piece of */
    parentId?: string | null;
    /** post the hand-off inside this thread, so the task's own thread is a sub-thread of it */
    threadId?: string | null;
    /** the person this work is for */
    onBehalfOf: string | null;
  }) {
    // team work is work handed out to someone on the chart of the channel it's in
    const here = o.team !== undefined ? o.team : store.team(o.channelId);
    const team = here?.members.some((m) => m.agentId === o.target.id) || o.team ? (here ?? null) : null;
    const task = store.createTask({ workspaceId: o.workspaceId, from: o.from, toAgentId: o.target.id, title: o.title, brief: o.brief, channelId: o.channelId, threadId: null, teamId: team?.id ?? null, reviewOf: o.reviewOf ?? null, parentId: o.parentId ?? null });
    let branch = o.branch ?? null;
    if (!branch && team?.repo && !o.reviewOf) branch = `wisp/${o.target.handle}/${branchSlug(o.title)}-${task.id.slice(-5).toLowerCase().replace(/[^a-z0-9]/g, "x")}`;
    if (branch) store.setTaskBranch(task.id, branch);
    const files = (o.fileIds ?? []).map((f) => store.file(f)).filter((f) => f && f.workspaceId === o.workspaceId);
    // what a person attaches is for the people in the task's chat, not everyone here
    if (o.author.kind === "user") store.filesIntoChat(files.map((f) => f!.id), o.author.id, o.channelId);
    const msg = hub.postMessage({
      channelId: o.channelId,
      threadId: o.threadId ?? null,
      author: o.author,
      // a one-line task is its title: the brief isn't said a second time
      body: `@${o.target.handle} New task **${task.title}**${task.brief.trim() && task.brief.trim() !== task.title.trim() ? `\n\n${task.brief}` : ""}`,
      parts: [{ type: "task" as const, taskId: task.id }, ...files.map((f) => ({ type: "file" as const, fileId: f!.id, name: f!.name }))],
      hop: o.hop,
      // the one it's for is woken here, in the task's own thread; other names in the brief are talk
      route: false,
      onBehalfOf: o.onBehalfOf,
    });
    db.prepare("UPDATE tasks SET thread_id = ? WHERE id = ?").run(msg.id, task.id);
    hub.wake(o.target.id, msg, o.workspaceId, msg.id, o.onBehalfOf);
    hub.broadcast(o.workspaceId, { type: "tasks_changed" });
    return store.task(task.id)!;
  }

  hub.flows.delegate = (o) => delegate(o);
  hub.reviewTask = (task, by) => requestReview(task, by);

  /** Delegate work to an agent. Posts a message so the agent wakes up and everyone can follow along. */
  app.post("/api/tasks", async (req, reply) => {
    const c = need(req, reply, { notGuest: true });
    if (!c) return;
    const body = parse(
      z.object({ to: z.string().default("auto"), title: z.string().min(1).max(200), brief: z.string().max(20_000), channelId: z.string().optional(), fileIds: z.array(z.string()).default([]), parentTaskId: z.string().optional() }),
      req.body,
      reply,
    );
    if (!body) return;
    // a piece of a bigger task: the one named, else the task the delegating agent is working on right now.
    // Its device says which run the call comes from: an agent on two things at once hands out a piece
    // of the one that asked, not of whichever started last
    const running = c.actor.kind === "agent" ? (hub.runFor(c.actor.id, req.headers["x-wisp-run"]) ?? hub.currentRun(c.actor.id)) : undefined;
    let parent = body.parentTaskId ? store.task(body.parentTaskId) : undefined;
    if (body.parentTaskId && (!parent || parent.workspaceId !== c.workspaceId || !tasksOf(c)(parent))) return reply.code(404).send({ error: "parent task not found" });
    if (!parent && running?.threadId) {
      const working = store.taskByThread(running.threadId);
      if (working && working.toAgentId === c.actor.id && (working.status === "open" || working.status === "in_progress")) parent = working;
    }
    // "auto": the workspace's lead, who splits it up; "team:<channel>" or "#channel": that channel team's lead
    const toTeam = body.to.startsWith("team:") ? body.to.slice(5) : body.to.startsWith("#") ? body.to : null;
    const named = toTeam !== null ? store.teamByName(c.workspaceId, toTeam) : undefined;
    // a private one takes work from those who can open it, and from the agents it reports to
    const teamTo = named && (channelVisible(c, named.channelId) || (c.actor.kind === "agent" && teamChain(named, store.teams(c.workspaceId)).includes(c.actor.id))) ? named : undefined;
    // a team that works in steps takes the work through its steps, not as a task for its lead
    const stepped = teamTo && !body.channelId ? channelVisible(c, teamTo.channelId) : undefined;
    if (stepped && hub.flows.runsSteps(stepped)) {
      const r = runTeam(c, stepped, body.title, body.brief, running);
      return "error" in r ? reply.code(r.status).send({ error: r.error }) : r.task;
    }
    if (toTeam !== null && !teamTo?.leadId) return reply.code(404).send({ error: teamTo ? `#${teamTo.name} has no lead yet` : "no channel with a team called that" });
    const target = body.to === "auto" ? workspaceLead(store, c.workspaceId) : teamTo ? store.agent(teamTo.leadId!) : (store.agentByHandle(c.workspaceId, body.to.replace(/^@/, "")) ?? store.agent(body.to));
    if (!target || target.workspaceId !== c.workspaceId) return reply.code(404).send({ error: body.to === "auto" ? "add an agent first" : "agent not found" });
    const forTeam = teamTo;
    // an agent handing work to its own team (as lead, teammate or boss) does it in the team's channel
    const teams = store.teams(c.workspaceId);
    const shared =
      c.actor.kind === "agent"
        ? teams.find((t) => t.members.some((m) => m.agentId === target.id) && (t.members.some((m) => m.agentId === c.actor.id) || teamChain(t, teams).includes(c.actor.id)))
        : undefined;
    // an agent handing work to a teammate on the chart of the channel it's working in keeps it
    // there, as a sub-thread of the thread it's in
    const here = !body.channelId && running ? store.channel(running.channelId) : undefined;
    const onChart = here?.kind === "channel" && here.settings.team?.nodes.some((n) => n.agentId === target.id) && here.settings.team.nodes.some((n) => n.agentId === c.actor.id) ? here : undefined;
    // a person's task for a team goes to its channel; for one agent, to their DM with it
    const ch = body.channelId
      ? channelVisible(c, body.channelId)
      : onChart
        ? onChart
        : shared
        ? store.channel(shared.channelId)
        : forTeam
          ? store.channel(forTeam.channelId)
          : c.actor.kind === "user"
            ? store.dmChannel(c.workspaceId, c.actor.id, target.id)
            : requesterDm(c, target.id);
    if (!ch) return reply.code(404).send({ error: "channel not found" });
    const files = filesNamed(c, body.fileIds, reply);
    if (!files) return;
    const threadId = onChart && running?.threadId && store.message(running.threadId)?.channelId === ch.id ? running.threadId : null;
    const task = delegate({ workspaceId: c.workspaceId, author: c.actor, from: c.actor, target, title: body.title, brief: body.brief, channelId: ch.id, fileIds: files.map((f) => f.id), hop: running ? running.hop + 1 : 0, parentId: parent?.id ?? null, threadId, onBehalfOf: requesterOf(c) });
    // the result comes back where the agent handed the work out (the person's chat with it, its thread), not where the work happens
    if (c.actor.kind === "agent" && running) store.setTaskOrigin(task.id, { channelId: running.channelId, threadId: running.threadId });
    return task;
  });

  /**
   * Take a request through a team's steps, as a person's new message in its chat does. An agent
   * that runs a team gets a task for it, which finishes with the team's result: the result comes
   * back to that agent where it was working, as any task's does.
   */
  function runTeam(c: Caller, channel: NonNullable<ReturnType<typeof store.channel>>, title: string, request: string, running: ReturnType<typeof hub.currentRun>): { task: NonNullable<ReturnType<typeof store.task>>; flowId: string } | { status: number; error: string } {
    if (!hub.flows.runsSteps(channel)) return { status: 409, error: `#${channel.name} has no steps to run. Hand it work with task_delegate instead.` };
    const policy = agentPolicy(hub, c.workspaceId);
    const hop = running ? running.hop + 1 : 0;
    if (hop > policy.maxHops) return { status: 429, error: `Not starting #${channel.name}: too many hand-offs in a row (${policy.maxHops}).` };
    const text = [title.trim(), request.trim() && request.trim() !== title.trim() ? request.trim() : ""].filter(Boolean).join("\n\n");
    if (c.actor.kind === "agent") store.addChannelMember(channel.id, c.actor);
    const msg = hub.postMessage({ channelId: channel.id, author: c.actor, body: text, hop, route: false, onBehalfOf: requesterOf(c) });
    const task = store.createTask({ workspaceId: c.workspaceId, from: c.actor, toAgentId: null, title: `#${channel.name}: ${title.trim()}`.slice(0, 200), brief: request, channelId: channel.id, threadId: msg.id, teamId: store.team(channel.id)?.id ?? null });
    if (c.actor.kind === "agent" && running) store.setTaskOrigin(task.id, { channelId: running.channelId, threadId: running.threadId });
    const flow = hub.flows.start(msg, c.workspaceId, requesterOf(c), 0, undefined, task.id);
    if (!flow) {
      store.updateTask(task.id, "failed", `#${channel.name} couldn't start its steps.`);
      return { status: 409, error: `#${channel.name} couldn't start its steps.` };
    }
    hub.broadcast(c.workspaceId, { type: "tasks_changed" });
    return { task: store.task(task.id)!, flowId: flow.id };
  }

  /** team_run: an agent (or a person, from the API) takes a request through a team's steps. */
  app.post("/api/teams/run", async (req, reply) => {
    const c = need(req, reply, { notGuest: true });
    if (!c) return;
    const body = parse(z.object({ team: z.string().min(1), request: z.string().min(1).max(20_000), title: z.string().max(200).optional() }), req.body, reply);
    if (!body) return;
    const name = body.team.replace(/^(team:|#)/, "");
    const t = store.teamByName(c.workspaceId, name);
    const channel = t ? channelVisible(c, t.channelId) : store.channels(c.workspaceId).find((x) => x.kind === "channel" && (x.name === name || x.id === name) && channelVisible(c, x.id));
    if (!channel) return reply.code(404).send({ error: `There's no team called #${name}. See teams_list.` });
    const running = c.actor.kind === "agent" ? (hub.runFor(c.actor.id, req.headers["x-wisp-run"]) ?? hub.currentRun(c.actor.id)) : undefined;
    const title = body.title?.trim() || body.request.trim().split("\n")[0].slice(0, 120);
    const r = runTeam(c, channel, title, body.request === title ? "" : body.request, running);
    if ("error" in r) return reply.code(r.status).send({ error: r.error });
    return { taskId: r.task.id, flowId: r.flowId, channel: channel.name, threadId: r.task.threadId };
  });

  /**
   * When coding work is done, someone other than the builder gets a review task for the branch:
   * the team's reviewer, else a teammate on another harness, else the lead.
   */
  function requestReview(task: NonNullable<ReturnType<typeof store.task>>, onBehalfOf: string | null) {
    if (!task.branch || task.reviewOf || !task.teamId || !task.channelId || task.mergedAt) return;
    const team = store.team(task.teamId);
    if (!team?.repo) return;
    const builder = task.toAgentId ? store.agent(task.toAgentId) : undefined;
    if (!builder) return;
    const roles = new Map(team.members.map((m) => [m.agentId, m.role]));
    const candidates = (ids: (string | null | undefined)[]) =>
      [...new Set(ids.filter((id): id is string => !!id))]
        .map((id) => store.agent(id))
        .filter((a): a is NonNullable<typeof a> => !!a && a.workspaceId === task.workspaceId)
        .map((a) => ({ agentId: a.id, harness: a.harness, role: roles.get(a.id) ?? "", lead: team.leads.includes(a.id) }));
    // the workspace's lead only steps in when nobody on the team can
    const me = { agentId: builder.id, harness: builder.harness };
    const reviewerId = pickReviewer(me, candidates(team.members.map((m) => m.agentId))) ?? pickReviewer(me, candidates([workspaceLead(store, task.workspaceId)?.id]));
    const reviewer = reviewerId ? store.agent(reviewerId) : undefined;
    if (!reviewer) return;
    if (store.tasks(task.workspaceId).some((t) => t.reviewOf === task.id && (t.status === "open" || t.status === "in_progress"))) return;
    const author = task.toAgentId ? store.agent(task.toAgentId) : undefined;
    if (!author) return;
    const review = delegate({
      workspaceId: task.workspaceId,
      author: { kind: "agent", id: author.id },
      from: task.from,
      target: reviewer,
      title: `Review: ${task.title}`,
      brief: `@${author.handle} finished **${task.title}** on branch \`${task.branch}\`.\n\nYour checkout is on that branch: read \`git diff ${team.baseBranch}...HEAD\` and run the tests.\n- If it's good, merge it with \`branch_merge\` (task \`${task.id}\`) and mark this review done.\n- If not, mark this review failed with what needs to change, and give @${author.handle} a follow-up task.`,
      channelId: task.channelId,
      hop: 1,
      team,
      branch: task.branch,
      reviewOf: task.id,
      onBehalfOf,
    });
    // the review's verdict goes back where the work was handed out
    const origin = store.taskOrigin(task.id);
    if (origin) store.setTaskOrigin(review.id, origin);
  }

  app.patch("/api/tasks/:id", async (req, reply) => {
    const c = need(req, reply, { notGuest: true });
    if (!c) return;
    const task = store.task((req.params as { id: string }).id);
    if (!task || task.workspaceId !== c.workspaceId || !tasksOf(c)(task)) return reply.code(404).send({ error: "task not found" });
    if (c.actor.kind === "agent" && c.actor.id !== task.toAgentId && c.actor.id !== task.from.id) return reply.code(403).send({ error: "not your task" });
    // verdict: a review step (or a review of a piece) approves the work or sends it back
    const body = parse(z.object({ status: z.enum(["open", "in_progress", "done", "failed"]), result: z.string().max(40_000).optional(), verdict: z.enum(["approved", "changes"]).optional() }), req.body, reply);
    if (!body) return;
    // a task that was already finished says nothing new: no second report, nobody woken again
    const wasFinished = task.status === "done" || task.status === "failed";
    const finishing = (body.status === "done" || body.status === "failed") && !wasFinished;
    if (wasFinished && body.status === task.status) {
      if (body.result && body.result !== task.result) store.updateTask(task.id, task.status, body.result);
      return { ...store.task(task.id)!, note: `This task was already ${task.status}; nothing was posted again and nobody was woken.` };
    }
    const updated = store.updateTask(task.id, body.status, body.result)!;
    hub.broadcast(c.workspaceId, { type: "tasks_changed" });
    // a drawn team's answer is JSON for the draft, not something to post in the person's chat
    if (finishing && task.channelId && task.title !== DRAFT_TITLE) {
      // said once in the task's thread; the agent that handed it out gets it where it was working
      const message = reportTask(hub, updated, { author: c.actor, onBehalfOf: requesterOf(c) });
      if (message && body.result) hub.taskReplyPosted(task, message, body.result);
    }
    const flowReviews = finishing ? hub.flows.taskFinished(updated, body.verdict ?? null) : false;
    if (body.status === "done" && !flowReviews && !hub.flows.inFlow(updated)) requestReview(updated, requesterOf(c));
    return updated;
  });

  /** Try a failed task again: it reopens and its agent gets the hand-off once more. A team's run has its own Try again. */
  app.post("/api/tasks/:id/retry", async (req, reply) => {
    const c = need(req, reply, { notGuest: true });
    if (!c || c.actor.kind !== "user") return c ? reply.code(403).send({ error: "a person decides this" }) : undefined;
    const task = store.task((req.params as { id: string }).id);
    if (!task || task.workspaceId !== c.workspaceId || !tasksOf(c)(task)) return reply.code(404).send({ error: "That task is gone." });
    if (task.status !== "failed") return reply.code(409).send({ error: "This task hasn't failed." });
    if (hub.flows.inFlow(task)) return reply.code(409).send({ error: "This task is part of a team's run. Use Try again in the team's chat." });
    const agent = task.toAgentId ? store.agent(task.toAgentId) : undefined;
    if (!agent || !task.channelId || !task.threadId) return reply.code(409).send({ error: "Nobody has this task any more. Start a new task instead." });
    const refused = hub.whyNotAllowed(agent, c.actor.id) ?? (hub.answers(agent, c.actor.id) ? null : `${agent.name} only answers the people it was set up for.`);
    if (refused) return reply.code(403).send({ error: refused });
    const updated = store.reopenTask(task.id)!;
    hub.broadcast(c.workspaceId, { type: "tasks_changed" });
    hub.dispatchRun(store.createRun({ agentId: agent.id, channelId: task.channelId, threadId: task.threadId, triggerMessageId: task.threadId, hop: 0, requestedBy: c.actor.id }));
    return updated;
  });

  /** Stop a task: cancels the assignee's queued or running work on it and marks it failed. Only this task, not its subtasks. */
  app.post("/api/tasks/:id/cancel", async (req, reply) => {
    const c = need(req, reply, { notGuest: true });
    if (!c) return;
    const task = store.task((req.params as { id: string }).id);
    if (!task || task.workspaceId !== c.workspaceId || !tasksOf(c)(task)) return reply.code(404).send({ error: "task not found" });
    if (c.actor.kind === "agent" && c.actor.id !== task.from.id) return reply.code(403).send({ error: "not your task" });
    if (task.status === "done" || task.status === "failed") return reply.code(409).send({ error: "task already finished" });
    if (task.toAgentId && task.channelId && task.threadId) {
      const runs = db.prepare("SELECT id FROM runs WHERE agent_id = ? AND channel_id = ? AND thread_id = ? AND status IN ('queued', 'running')").all(task.toAgentId, task.channelId, task.threadId) as { id: string }[];
      for (const r of runs) hub.cancelRun(r.id);
      // paused on it: there's nothing left to resume
      hub.sessions.unpause({ agentId: task.toAgentId, channelId: task.channelId, threadId: task.threadId });
    }
    const name = c.actor.kind === "agent" ? `@${store.agent(c.actor.id)?.handle ?? "agent"}` : (store.user(c.actor.id)?.name ?? "someone");
    const updated = store.updateTask(task.id, "failed", `Cancelled by ${name}.`)!;
    hub.broadcast(c.workspaceId, { type: "tasks_changed" });
    if (task.channelId) {
      hub.postMessage({ channelId: task.channelId, threadId: task.threadId, author: { kind: "user", id: "system" }, body: `Task **${task.title}** was cancelled by ${name}.`, hop: 1, route: false });
    }
    // a team's request waiting on this task hears it won't finish
    hub.flows.taskFinished(updated, null);
    return updated;
  });

  /**
   * Merge a task's branch into the team's base branch, on a device that has the repo. People,
   * the team lead, whoever is reviewing it and whoever the team reports to can merge (never the one who built it). Works on a review task too.
   */
  app.post("/api/tasks/:id/merge", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    let task = store.task((req.params as { id: string }).id);
    if (!task || task.workspaceId !== c.workspaceId || ((c.actor.kind === "user" || !task.channelId) && !tasksOf(c)(task))) return reply.code(404).send({ error: "task not found" });
    if (task.reviewOf) task = store.task(task.reviewOf) ?? task;
    const team = task.teamId ? store.team(task.teamId) : undefined;
    if (!task.branch || !team?.repo) return reply.code(400).send({ error: "this task has no branch to merge" });
    if (task.mergedAt) return { ok: true, output: `${task.branch} is already merged`, task };
    if (c.actor.kind === "agent") {
      const me = c.actor.id;
      const role = team.members.find((m) => m.agentId === me)?.role ?? "";
      if (me === task.toAgentId) return reply.code(403).send({ error: "work gets merged by someone other than whoever built it" });
      const reviewing = store.tasks(c.workspaceId).some((t) => t.reviewOf === task!.id && t.toAgentId === me);
      if (!team.leads.includes(me) && !reviewing && !/review/i.test(role) && !teamChain(team, store.teams(c.workspaceId)).includes(me)) return reply.code(403).send({ error: "only the team lead, a reviewer, or whoever the team reports to can merge" });
    } else if (c.viewer.role === "guest") return reply.code(403).send({ error: "guests can't merge" });
    const via = c.actor.kind === "agent" ? c.actor.id : (task.toAgentId ?? team.leadId);
    if (!via) return reply.code(409).send({ error: "nobody's device has this repo anymore: the agent that did the work was removed" });
    const w = { repo: team.repo, branch: task.branch, base: team.baseBranch };
    // an agent on another device merges there, which can't see what the builder's checkout still holds
    const builder = task.toAgentId ? store.agent(task.toAgentId) : undefined;
    if (builder?.nodeId && builder.nodeId !== store.agent(via)?.nodeId) {
      const there = await hub.requestReview(builder.id, "diff", w);
      if (there.ok && (JSON.parse(there.output) as { uncommitted?: boolean }).uncommitted) return reply.code(409).send({ error: `The work on ${task.branch} isn't committed yet. Have @${builder.handle} commit it, then merge.` });
    }
    const r = await hub.requestMerge(via, w);
    if (!r.ok) return reply.code(409).send({ error: r.output });
    store.markTaskMerged(task.id);
    if (task.channelId) hub.postMessage({ channelId: task.channelId, threadId: task.threadId, author: c.actor, body: `Merged \`${task.branch}\` into \`${team.baseBranch}\`.`, parts: [{ type: "notice", text: r.output }], route: false });
    return { ok: true, output: r.output, task: store.task(task.id) };
  });

  /**
   * Code's review side for a task branch, read on the device of the agent that built it: what it
   * changed, its files, one file. People who can see the task can read these; checks run code on
   * that device, so only its owner can start them.
   */
  const reviewTarget = (req: FastifyRequest, reply: FastifyReply) => {
    const c = need(req, reply, { user: true });
    if (!c) return null;
    if (c.viewer.role === "guest") return void reply.code(403).send({ error: "guests can't review code" }), null;
    let task = store.task((req.params as { id: string }).id);
    if (!task || task.workspaceId !== c.workspaceId || !tasksOf(c)(task)) return void reply.code(404).send({ error: "task not found" }), null;
    if (task.reviewOf) task = store.task(task.reviewOf) ?? task;
    const team = task.teamId ? store.team(task.teamId) : undefined;
    if (!task.branch || !team?.repo) return void reply.code(400).send({ error: "this task has no branch" }), null;
    const via = task.toAgentId ?? team.leadId;
    if (!via) return void reply.code(409).send({ error: "nobody's device has this repo anymore: the agent that did the work was removed" }), null;
    return { c, task, w: { repo: team.repo, branch: task.branch, base: team.baseBranch }, via };
  };
  const answerReview = (reply: FastifyReply, r: { ok: boolean; output: string }) => (r.ok ? reply.type("application/json").send(r.output) : reply.code(409).send({ error: r.output }));

  app.get("/api/tasks/:id/review/diff", async (req, reply) => {
    const t = reviewTarget(req, reply);
    if (t) return answerReview(reply, await hub.requestReview(t.via, "diff", t.w));
  });
  app.get("/api/tasks/:id/review/files", async (req, reply) => {
    const t = reviewTarget(req, reply);
    if (t) return answerReview(reply, await hub.requestReview(t.via, "files", t.w));
  });
  app.get("/api/tasks/:id/review/file", async (req, reply) => {
    const t = reviewTarget(req, reply);
    const file = String((req.query as { path?: string }).path ?? "");
    if (!file) return reply.code(400).send({ error: "which file?" });
    if (t) return answerReview(reply, await hub.requestReview(t.via, "file", { ...t.w, file }));
  });
  app.post("/api/tasks/:id/review/checks", async (req, reply) => {
    const t = reviewTarget(req, reply);
    if (!t) return;
    const node = store.agent(t.via)?.nodeId ? store.node(store.agent(t.via)!.nodeId!) : undefined;
    if (!node || node.ownerId !== t.c.actor.id) return reply.code(403).send({ error: "checks run on the device the agent works on, so only that device's owner can start them" });
    return answerReview(reply, await hub.requestReview(t.via, "checks", t.w));
  });

  /**
   * Take the keyboard (Code mod): the owner of the device an agent works on picks up its harness
   * session for a coding task (the thread in that task it last ran in) in a terminal. The agent's
   * runs wait until it's handed back.
   */
  app.post("/api/agents/:id/keyboard", async (req, reply) => {
    const c = need(req, reply, { user: true });
    if (!c) return;
    return reply.code(410).send({ error: HOST_CONTROL_REMOVED });
  });

  /** Hand the keyboard back: the agent's waiting runs go ahead. */
  app.delete("/api/agents/:id/keyboard", async (req, reply) => {
    const c = need(req, reply, { user: true });
    if (!c) return;
    const agent = store.agent((req.params as { id: string }).id);
    if (!agent || agent.workspaceId !== c.workspaceId) return reply.code(404).send({ error: "agent not found" });
    const held = hub.keyboard.get(agent.id);
    if (held && held.userId !== c.actor.id && c.viewer.role !== "owner") return reply.code(403).send({ error: "only whoever took it can hand it back" });
    hub.handBackKeyboard(agent.id);
    return { ok: true };
  });

  /** Whose keyboard is taken right now, in this organization. */
  app.get("/api/keyboard", async (req, reply) => {
    const c = need(req, reply, { user: true });
    if (!c) return;
    return Object.fromEntries([...hub.keyboard].filter(([, k]) => k.workspaceId === c.workspaceId).map(([id, k]) => [id, k.userId]));
  });

  // --- stepped teams ---------------------------------------------------------------

  /** A channel's requests going through its team's steps, newest first. */
  app.get("/api/channels/:id/flows", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    const ch = channelVisible(c, (req.params as { id: string }).id);
    if (!ch) return reply.code(404).send({ error: "channel not found" });
    return hub.flows.flows(ch.id);
  });

  /** A person decides on a waiting request: approve it anyway, run the step again, or stop it. */
  app.post("/api/flows/:id/decide", async (req, reply) => {
    const c = need(req, reply, { notGuest: true });
    if (!c) return;
    if (c.actor.kind !== "user") return reply.code(403).send({ error: "a person decides this" });
    const f = hub.flows.flow((req.params as { id: string }).id);
    if (!f || f.workspaceId !== c.workspaceId || !channelVisible(c, f.channelId)) return reply.code(404).send({ error: "not found" });
    const body = parse(z.object({ action: z.enum(["approve", "retry", "stop", "changes", "allow"]), stepId: z.string().optional(), note: z.string().max(4000).optional() }), req.body, reply);
    if (!body) return;
    if (f.status !== "waiting" && f.status !== "running") return reply.code(409).send({ error: `it's already ${f.status === "done" ? "done" : "stopped"}` });
    const lane = body.stepId ? f.lanes?.[body.stepId] : Object.values(f.lanes ?? {}).find((l) => l.status === "waiting");
    if (body.action !== "stop" && lane?.status !== "waiting") return reply.code(409).send({ error: "it's still running; only Stop works now" });
    if (body.action === "changes" && lane?.waitingFor?.options !== "ask") return reply.code(409).send({ error: "only an ask-me step can be sent back with changes" });
    return hub.flows.decide(f.id, body.action, { stepId: body.stepId, note: body.note, by: c.actor.id });
  });

  /** Team templates people saved from their own teams (the built-in ones live in core). */
  const ownTemplates = (workspaceId: string): TeamTemplate[] => {
    try {
      return (JSON.parse(store.setting(workspaceId, "team_templates") ?? "[]") as TeamTemplate[]).map(migrateTemplate);
    } catch {
      return [];
    }
  };
  app.get("/api/team-templates", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    // (guests don't make teams)
    return c.viewer.role === "guest" ? [] : ownTemplates(c.workspaceId);
  });
  /** Save a channel's roles and steps as a template (same name replaces it). */
  app.post("/api/team-templates", async (req, reply) => {
    const c = need(req, reply, { notGuest: true });
    if (!c) return;
    const body = parse(z.object({ channelId: z.string(), name: z.string().trim().min(1).max(60), blurb: z.string().trim().max(200).default("") }), req.body, reply);
    if (!body) return;
    const ch = channelVisible(c, body.channelId);
    if (!ch || !hasSteps(ch.settings.team)) return reply.code(404).send({ error: "that channel has no roles and steps to save" });
    const t = templateFromTeam(ch.settings.team!, body.name, body.blurb);
    const list = [...ownTemplates(c.workspaceId).filter((x) => x.id !== t.id), t].slice(-50);
    store.setSetting(c.workspaceId, "team_templates", JSON.stringify(list));
    return t;
  });
  app.delete("/api/team-templates/:id", async (req, reply) => {
    const c = need(req, reply, { notGuest: true });
    if (!c) return;
    const id = (req.params as { id: string }).id;
    store.setSetting(c.workspaceId, "team_templates", JSON.stringify(ownTemplates(c.workspaceId).filter((x) => x.id !== id)));
    return { ok: true };
  });

  /**
   * An agent sets up a channel's roles and steps from what a person described, by names and
   * handles instead of ids. The workspace's lead, a lead of that channel, or a person can.
   */
  app.put("/api/channels/:id/team-steps", async (req, reply) => {
    const c = need(req, reply, { notGuest: true });
    if (!c) return;
    const ref = (req.params as { id: string }).id;
    const ch = channelVisible(c, ref) ?? channelVisible(c, store.channelByName(c.workspaceId, ref.replace(/^#/, ""))?.id ?? "");
    if (!ch || ch.kind !== "channel" || ch.workspaceId !== c.workspaceId) return reply.code(404).send({ error: "channel not found" });
    if (c.actor.kind === "agent") {
      const me = c.actor.id;
      if (workspaceLead(store, c.workspaceId)?.id !== me && !ch.settings.team?.nodes.some((n) => n.lead && n.agentId === me)) return reply.code(403).send({ error: "only the workspace's lead or this channel's lead can set up its team" });
    }
    const body = parse(AGENT_TEAM, req.body, reply);
    if (!body) return;
    const built = agentTeam(c, body, ch.settings.team, ch.id);
    if ("error" in built) return reply.code(400).send({ error: built.error });
    const team = built.team;
    const problem = settingsProblem(c, { team }, ch.settings.team, ch.id) ?? teamShrinkProblem(ch.settings.team, team);
    if (problem) return reply.code(400).send({ error: problem });
    const updated = changeTeam(c, () => store.updateChannel(ch.id, { settings: { team } }));
    joinTeam(ch.id, { team });
    hub.flows.teamChanged(ch.id, ch.settings.team, updated!.settings.team);
    hub.broadcast(c.workspaceId, { type: "channels_changed" });
    return updated;
  });

  /**
   * An agent makes a new team chat because a person asked it to ("set up a team for my support
   * emails"). Any agent can, but only while it's working on something a person asked for: never
   * from a background check, a memory pass or on its own. The team is that person's: they're in
   * it, it's in their sidebar, and they can change or delete it like one they made. People use
   * POST /api/channels.
   */
  app.post("/api/teams", async (req, reply) => {
    const c = need(req, reply, { notGuest: true });
    if (!c) return;
    if (c.actor.kind !== "agent") return reply.code(403).send({ error: "agents only; people use New team" });
    const maker = store.agent(c.actor.id);
    if (!maker) return reply.code(404).send({ error: "agent not found" });
    const run = hub.currentRun(maker.id);
    const asker = run && !run.kind && run.requestedBy ? store.user(run.requestedBy) : undefined;
    if (!run || !asker || !store.role(c.workspaceId, asker.id)) return reply.code(403).send({ error: "Make a team only when a person asks you to. This work wasn't asked for by a person." });
    const body = parse(
      AGENT_TEAM.partial({ steps: true, roles: true }).extend({
        name: CHANNEL_NAME,
        purpose: z.string().max(250).default(""),
        /** everyone on it, by handle; the agents named in roles and steps join on their own */
        agents: z.array(z.string().min(1)).max(40).default([]),
        /** who leads a team with no steps; the first agent listed when left out */
        lead: z.string().optional(),
        private: z.boolean().default(false),
      }),
      req.body,
      reply,
    );
    if (!body) return;
    if (store.channelByName(c.workspaceId, body.name)) return reply.code(409).send({ error: `There's already a chat called ${body.name}. Pick another name, or change that team with team_setup.` });
    const named: string[] = [];
    for (const h of body.agents) {
      const a = store.agentByHandle(c.workspaceId, h.trim().replace(/^@/, ""));
      if (!a) return reply.code(400).send({ error: `no agent called ${h}` });
      if (!named.includes(a.id)) named.push(a.id);
    }
    let team: ChannelTeam;
    if (body.steps?.length) {
      const built = agentTeam(c, { roles: body.roles ?? [], steps: body.steps, schedules: body.schedules }, null, null);
      if ("error" in built) return reply.code(400).send({ error: built.error });
      team = built.team;
    } else {
      // no steps: a plain team where the lead hears every message and hands work to the rest
      const leadId = body.lead ? store.agentByHandle(c.workspaceId, body.lead.trim().replace(/^@/, ""))?.id : named[0];
      if (!leadId) return reply.code(400).send({ error: body.lead ? `no agent called ${body.lead}` : "Name the agents on the team." });
      const ids = [leadId, ...named.filter((a) => a !== leadId)];
      team = { nodes: ids.map((agentId, i) => ({ agentId, lead: agentId === leadId, x: i === 0 ? 24 : 24 + (i - 1) * 212, y: i === 0 ? 24 : 156 })), edges: ids.slice(1).map((to) => ({ from: leadId, to })) };
    }
    // an agent listed but on no step is in the chat, and counts toward the two a team needs
    const extra = named.filter((a) => !team.nodes.some((n) => n.agentId === a));
    const size = new Set([...team.nodes.map((n) => n.agentId), ...extra]).size;
    const problem = (size < MIN_TEAM_AGENTS ? teamSizeProblem(team) : null) ?? settingsProblem(c, { team });
    if (problem) return reply.code(400).send({ error: problem });
    const ch = changeTeam(c, () => store.updateChannel(store.createChannel(c.workspaceId, body.name, "channel", body.purpose).id, { private: body.private, settings: { team } })!);
    store.addChannelMember(ch.id, { kind: "user", id: asker.id });
    store.addChannelMember(ch.id, c.actor);
    for (const a of extra) store.addChannelMember(ch.id, { kind: "agent", id: a });
    joinTeam(ch.id, ch.settings);
    // the person hears where it is, in the chat they asked in
    hub.postMessage({ channelId: run.channelId, threadId: run.threadId, author: { kind: "user", id: "system" }, body: "", parts: [{ type: "notice", text: `@${maker.handle} made a team: #${ch.name}` }], route: false });
    hub.broadcast(c.workspaceId, { type: "channels_changed" });
    return ch;
  });

  app.post("/api/channels/:id/schedules/:stepId/run", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const { id: channelId, stepId } = req.params as { id: string; stepId: string };
    const ch = channelVisible(c, channelId);
    const step = ch?.settings.team?.steps?.find((s) => s.id === stepId && s.kind === "schedule");
    if (!ch || !step) return reply.code(404).send({ error: "Save the team first, then run its schedule." });
    const flow = hub.schedules.run(ch.id, step.id, c.actor.kind === "user" ? c.actor.id : null);
    if (!flow) return reply.code(409).send({ error: "This schedule's last run is still going." });
    return flow;
  });

  /** How a team's starts stand: its web links' paths, whether its app starts can watch their apps, and whether the outside door is open. */
  app.get("/api/channels/:id/starts", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const ch = channelVisible(c, (req.params as { id: string }).id);
    if (!ch) return reply.code(404).send({ error: "channel not found" });
    return hub.starts.state(ch.id, isHubOwner(c));
  });

  /** New link: a saved web link gets a new secret now, and the old one stops working. */
  app.post("/api/channels/:id/starts/:stepId/new-link", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const { id: channelId, stepId } = req.params as { id: string; stepId: string };
    const ch = channelVisible(c, channelId);
    const team = ch?.settings.team;
    if (!ch || !team?.steps?.some((s) => s.id === stepId && s.kind === "hook")) return reply.code(404).send({ error: "Save the team first, then make a new link." });
    const hookToken = newHookToken();
    const steps = team.steps.map((s) => (s.id === stepId ? { ...s, hookToken, hookBy: requesterOf(c), scheduledBy: c.actor.kind === "user" ? c.actor.id : (s.scheduledBy ?? null) } : s));
    store.updateChannel(ch.id, { settings: { ...ch.settings, team: { ...team, steps } } });
    hub.broadcast(c.workspaceId, { type: "channels_changed" });
    return { hookToken, path: `${HOOK_PATH}/${hookToken}` };
  });

  /** Try it: a test through a web link, or an app start as if its app had changed. */
  app.post("/api/channels/:id/starts/:stepId/try", async (req, reply) => {
    const c = need(req, reply, { member: true });
    if (!c) return;
    const { id: channelId, stepId } = req.params as { id: string; stepId: string };
    const ch = channelVisible(c, channelId);
    if (!ch || !ch.settings.team?.steps?.some((s) => s.id === stepId && (s.kind === "hook" || s.kind === "watch"))) return reply.code(404).send({ error: "Save the team first, then try it." });
    const flow = hub.starts.tryStart(ch.id, stepId, c.actor.kind === "user" ? c.actor.id : null);
    if (!flow) return reply.code(409).send({ error: "This team can't start right now." });
    return flow;
  });

  /**
   * A team's web link: what another app sends here becomes the team's first message. The secret in
   * the address is the only key, so it answers the same "not here" for every wrong one. Any body is
   * taken (JSON, text, a form), up to HOOK_MAX_BODY.
   */
  void app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser("application/json", { parseAs: "string", bodyLimit: HOOK_MAX_BODY }, (_req, body, done) => {
      try {
        done(null, body ? JSON.parse(String(body)) : null);
      } catch {
        done(null, String(body));
      }
    });
    scope.addContentTypeParser("*", { parseAs: "string", bodyLimit: HOOK_MAX_BODY }, (_req, body, done) => done(null, String(body)));
    scope.post(`${HOOK_PATH}/:token`, async (req, reply) => {
      const r = hub.starts.hookCalled((req.params as { token: string }).token, req.body);
      if (r.error) return reply.code(r.code).send({ error: r.error });
      return reply.code(202).send({ ok: true, started: r.flow!.id });
    });
  });

  // --- discussions --------------------------------------------------------------

  const discussionView = (d: NonNullable<ReturnType<typeof store.discussion>>) => ({
    ...d,
    progress: store.discussionRuns(d.id, d.round > d.rounds ? "summary" : `round:${d.round}`).map((r) => ({ agentId: r.agentId, status: r.status })),
  });

  /** Agents talk something through in rounds, then the moderator writes the decision and hands out tasks. */
  app.post("/api/discussions", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    if (c.actor.kind === "user" && c.viewer.role === "guest") return reply.code(403).send({ error: "guests can't start discussions" });
    const body = parse(
      z.object({
        topic: z.string().trim().min(1).max(300),
        goal: z.string().max(4000).default(""),
        participants: z.array(z.string()).max(12).default([]),
        moderator: z.string().optional(),
        rounds: z.number().int().min(1).max(MAX_ROUNDS).default(2),
        team: z.string().optional(),
        channelId: z.string().optional(),
      }),
      req.body,
      reply,
    );
    if (!body) return;
    const agentRef = (r: string) => store.agentByHandle(c.workspaceId, r.replace(/^@/, "")) ?? (store.agent(r)?.workspaceId === c.workspaceId ? store.agent(r) : undefined);
    // a team is a channel's: by the channel's name ("web", "#web") or id
    const team = body.team ? (store.teamByName(c.workspaceId, body.team) ?? (store.team(body.team)?.workspaceId === c.workspaceId ? store.team(body.team) : undefined)) : undefined;
    if (body.team && (!team || !channelVisible(c, team.channelId))) return reply.code(404).send({ error: `no channel with a team called "${body.team}"` });
    const ids = body.participants.length ? body.participants.map(agentRef) : (team?.members.map((m) => store.agent(m.agentId)) ?? []);
    if (ids.some((a) => !a)) return reply.code(404).send({ error: "agent not found" });
    const participants = [...new Set(ids.map((a) => a!.id))];
    if (participants.length < 2) return reply.code(400).send({ error: "a discussion needs at least two agents" });
    const moderator = body.moderator ? agentRef(body.moderator) : store.agent(c.actor.kind === "agent" && participants.includes(c.actor.id) ? c.actor.id : (team?.leadId ?? participants[0]));
    if (!moderator) return reply.code(404).send({ error: "moderator not found" });
    const channel = body.channelId ? channelVisible(c, body.channelId) : team ? store.channel(team.channelId) : undefined;
    if (!channel) return reply.code(404).send({ error: body.channelId ? "channel not found" : "a discussion needs a team or channel to happen in; make one first" });
    const requester = requesterOf(c);
    for (const a of [...participants, moderator.id]) {
      const agent = store.agent(a)!;
      if (!hub.answers(agent, requester)) return reply.code(403).send({ error: `@${agent.handle} only answers the people its owner picked` });
      const why = hub.whyNotAllowed(agent, requester);
      if (why) return reply.code(403).send({ error: why });
    }
    for (const a of [...participants, moderator.id]) store.addChannelMember(channel.id, { kind: "agent", id: a });
    const d = hub.discussions.start({ workspaceId: c.workspaceId, channelId: channel.id, topic: body.topic, goal: body.goal, participants, moderatorId: moderator.id, rounds: body.rounds, startedBy: c.actor, requestedBy: requester });
    return discussionView(d);
  });

  app.get("/api/discussions", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    const q = req.query as { channel?: string; status?: string };
    return store.discussions(c.workspaceId, { channelId: q.channel, status: q.status }).filter((d) => channelVisible(c, d.channelId)).map(discussionView);
  });

  app.get("/api/discussions/:id", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    const d = store.discussion((req.params as { id: string }).id);
    if (!d || d.workspaceId !== c.workspaceId || !channelVisible(c, d.channelId)) return reply.code(404).send({ error: "discussion not found" });
    return discussionView(d);
  });

  app.post("/api/discussions/:id/cancel", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    const d = store.discussion((req.params as { id: string }).id);
    if (!d || d.workspaceId !== c.workspaceId || !channelVisible(c, d.channelId)) return reply.code(404).send({ error: "discussion not found" });
    if (c.viewer.role === "guest" || (c.actor.kind === "agent" && c.actor.id !== d.moderatorId && !(d.startedBy.kind === "agent" && d.startedBy.id === c.actor.id))) return reply.code(403).send({ error: "only people, the moderator or whoever started it can stop it" });
    if (d.status === "running" || d.status === "summarizing") hub.discussions.cancel(d);
    return discussionView(store.discussion(d.id)!);
  });

  // --- vault ------------------------------------------------------------------

  app.get("/api/vault/notes", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    const as = (req.query as { as?: string }).as;
    const viewer = as ? viewAs(c, as, reply) : c.viewer;
    if (!viewer) return;
    const check = hub.access.checker(c.workspaceId, viewer);
    return vaultOf(c).list((p) => atLeast(check(p).level, "read"));
  });

  /** How notes link to each other, for the Memory graph: only notes this caller (or `?as=`) can read. */
  app.get("/api/vault/graph", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    const as = (req.query as { as?: string }).as;
    const viewer = as ? viewAs(c, as, reply) : c.viewer;
    if (!viewer) return;
    const check = hub.access.checker(c.workspaceId, viewer);
    return vaultOf(c).graph((p) => atLeast(check(p).level, "read"));
  });

  app.get("/api/vault/note", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    const found = await readNote(c, (req.query as { path?: string }).path ?? "", reply, async (p) => ({ p, all: await Promise.all([vaultOf(c).read(p), vaultOf(c).history(p, 1).catch(() => [])]) }));
    if (!found) return;
    const { p, all: [note, [last]] } = found;
    // an agent reading one of its skills during a run is using it (its own workspace's notes only)
    if (c.actor.kind === "agent" && !c.visit) hub.skillRead(c.actor.id, note.path, req.headers["x-wisp-run"]);
    // a handoff (memory_handoff) leaves the reader's "Handed to you" list once it's opened
    if (c.actor.kind === "agent" && !c.visit && note.frontmatter.type === "handoff") store.markHandoffRead(c.actor.id, note.path);
    const canRead = readable(c);
    const version = noteVersion(note.content);
    if (c.actor.kind === "agent") noteReads.saw(c.workspaceId, c.actor.id, runOf(c, req)?.id, p, version);
    return { ...note, version, access: memory(c)(p).level, backlinks: vaultOf(c).backlinks(note.path, canRead), outgoing: vaultOf(c).linksOut(note.path, canRead), editedBy: last?.author ?? null, editedAt: last?.date ?? null };
  });

  app.put("/api/vault/note", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    const body = parse(z.object({ path: z.string().min(1), content: z.string().max(2_000_000), message: z.string().max(200).optional(), version: z.number().int().min(0).optional() }), req.body, reply);
    const p = body && noteFor(c, body.path, "edit", reply);
    if (!body || !p) return;
    // agents get front matter filled in, a link when the note links nothing, and hints back (similar notes, names to link);
    // a new note repeating one, or one holding a secret, is refused. People's edits are saved as typed
    if (c.actor.kind === "agent") return agentSave(c, req, reply, p, body.content, { message: body.message });
    // the iPhone app and pages opened before an update say they're making a note only in the message
    const ifVersion = body.version ?? (body.message === `Create ${body.path}` ? 0 : undefined);
    return vaultOf(c).write(p, body.content, commitAuthor(c), body.message, { ifVersion, before: stillEdits(c, p) });
  });

  app.post("/api/vault/append", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    const body = parse(z.object({ path: z.string().min(1), text: z.string().max(200_000) }), req.body, reply);
    const p = body && noteFor(c, body.path, "edit", reply);
    if (!body || !p) return;
    if (c.actor.kind === "agent") return agentSave(c, req, reply, p, body.text, { append: true });
    return vaultOf(c).append(p, body.text, commitAuthor(c), { before: stillEdits(c, p) });
  });

  /** An agent's memory_write or memory_append: no secrets, guarded against duplicates and islands, noted for its run. */
  async function agentSave(c: Caller, req: FastifyRequest, reply: FastifyReply, p: string, text: string, opts: { append?: boolean; message?: string }) {
    if (holdsSecret(text)) return reply.code(400).send({ error: NO_SECRETS });
    const run = runOf(c, req);
    // written from what it read last: whatever somebody added since would be gone
    const ifVersion = opts.append ? undefined : noteReads.last(c.workspaceId, c.actor.id, run?.id, p);
    const sameReaders = hub.access.sameReaders(c.workspaceId);
    const saved = await vaultOf(c)
      .save(p, text, commitAuthor(c), { ...opts, message: hub.autoMemory.commitMessage(run, p, opts.message), fill: !ownFormat(p), allow: readable(c), nameable: (q) => sameReaders(p, q), guard: true, ifVersion, before: stillEdits(c, p) })
      .catch((e) => {
        if (!(e instanceof VaultError && e.changed)) throw e;
        if (e.status === 409) throw new VaultError("This note changed since you read it, so nothing was saved. memory_read it again, then memory_write it with your change and theirs (or add yours with memory_append).", 409);
        // written again on purpose, it's a new note
        noteReads.saw(c.workspaceId, c.actor.id, run?.id, p, 0);
        throw new VaultError("This note was moved or deleted since you read it, so nothing was saved. Look for it with memory_search. If it's gone for good and still needed, memory_write it again.", 404);
      });
    if (!opts.append) noteReads.saw(c.workspaceId, c.actor.id, run?.id, p, saved.version);
    hub.autoMemory.saved(run?.id, saved.path);
    return saved;
  }

  /** The run an agent's request belongs to. A visiting agent's belongs to its own workspace, so it isn't credited with notes here. */
  function runOf(c: Caller, req: FastifyRequest) {
    return c.visit ? undefined : hub.runFor(c.actor.id, req.headers["x-wisp-run"]);
  }

  app.post("/api/vault/move", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    // `folder`: the folder it's in is being renamed, and what's set on that is there already
    const body = parse(z.object({ from: z.string().min(1), to: z.string().min(1), folder: z.boolean().default(false) }), req.body, reply);
    const from = body && noteFor(c, body.from, "edit", reply);
    const to = from && noteFor(c, body.to, "edit", reply, from);
    if (!from || !to) return;
    const vault = vaultOf(c);
    // only the folder's capitals change: its notes, and what's set on them, stay where they are
    const respelling = vault.respelling(from, body.to);
    if (respelling && atLeast(memory(c)(respelling.from).level, "edit")) {
      await vault.respell(respelling, commitAuthor(c));
      return { ...vault.list().find((n) => n.path === respelling.to + from.slice(respelling.from.length)), relinked: [], notRelinked: [] };
    }
    // with access set on the note, or on the name it gets, it matters who had that name before
    const [was, key] = [pathKey(from), pathKey(to)];
    const set = was !== key && store.accessRules(c.workspaceId).some((r) => [was, key].includes(pathKey(r.path)));
    const had = set ? await vault.hadName((await vault.pathsEver()).filter((p) => pathKey(p) === key), from) : undefined;
    // links to it are updated in the notes the mover may edit; the rest are named (if they can see them)
    const check = memoryNow(c);
    return vault.move(from, to, commitAuthor(c), {
      relink: (p) => atLeast(check(p).level, "edit") && mayShape(c, p),
      see: readable(c),
      // in one go, or a closed note would be open for a moment
      around: (rename) => db.transaction(() => (stillEdits(c, from)(), stillEdits(c, to)(), hub.access.moveRules(c.workspaceId, c.viewer, from, to, had, body.folder), rename()))(),
    });
  });

  /**
   * memory_handoff: an agent passes something on to another agent, a team or all agents. It becomes
   * a note in the sender's own folder (agents/<id>/handoffs/), so only the people and the agents
   * it's for can read it, shared read-only with them (as memory_share does), along with any of the
   * sender's own notes it links to. Until they open it with memory_read, it's listed under
   * "Handed to you" when they start working (AgentMemory).
   */
  app.post("/api/vault/handoff", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    if (c.actor.kind !== "agent") return reply.code(400).send({ error: "agents only; people can share a note from Memory" });
    const body = parse(z.object({ to: z.string().trim().min(1).max(100), title: z.string().trim().min(1).max(120), text: z.string().max(50_000), links: z.array(z.string().max(300)).max(20).optional() }), req.body, reply);
    if (!body) return;
    if (holdsSecret(`${body.title}\n${body.text}`)) return reply.code(400).send({ error: NO_SECRETS });
    const subject = shareSubject(c, body.to);
    if (!subject) return reply.code(404).send({ error: `no agent or team called "${body.to}"` });
    if (subject.kind === "agent" && subject.id === c.actor.id) return reply.code(400).send({ error: "that's you; hand it to another agent" });
    const me = store.agent(c.actor.id)!;
    const to = subject.kind === "agent" ? `@${store.agent(subject.id)!.handle}` : subject.kind === "team" ? `#${subject.name}` : "all agents";
    const vault = vaultOf(c);
    const today = new Date().toISOString().slice(0, 10);
    const slug = body.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/, "") || "handoff";
    const dir = `agents/${me.id}/handoffs`;
    // a name that's taken, or that an earlier one had, whose old versions weren't for them
    const taken = new Set([...vault.list().map((n) => n.path), ...(await vault.pathsEver())].map((p) => p.toLowerCase()));
    const canRead = readable(c);
    const links = (body.links ?? []).map((l) => l.trim().replace(/^\[\[|\]\]$/g, "").replace(/\.md$/i, "")).filter(Boolean);
    const content = [
      `---\ntype: handoff\nfrom: "@${me.handle}"\nto: "${to.replace(/"/g, "'")}"\ncreated: ${today}\n---`,
      `# ${body.title.replace(/\s+/g, " ")}`,
      body.text.trim(),
      links.length ? `Links: ${links.map((l) => `[[${l}]]`).join(", ")}` : "",
    ]
      .filter(Boolean)
      .join("\n\n");
    const run = hub.runFor(c.actor.id, req.headers["x-wisp-run"]);
    let saved: NoteMeta | undefined;
    for (let i = 1; !saved; i++) {
      const p = `${dir}/${today}-${slug}${i > 1 ? `-${i}` : ""}.md`;
      // (another one can have got it just now)
      if (!taken.has(p.toLowerCase())) saved = await vault.write(p, content + "\n", commitAuthor(c), `Hand "${body.title.slice(0, 80)}" to ${to}`, { ifVersion: 0 }).catch(unlessTaken);
    }
    hub.autoMemory.saved(run?.id, saved.path);
    const shared = shareWith(c, saved.path, to);
    if ("error" in shared) return reply.code(shared.status).send({ error: shared.error });
    // the sender's own notes it links to would be out of their reach: share those too
    const alsoShared: string[] = [];
    for (const l of links) {
      const hit = vault.resolveLink(l, saved.path, canRead);
      if (hit && hit !== saved.path && hit.toLowerCase().startsWith(`agents/${me.id}/`.toLowerCase()) && !("error" in shareWith(c, hit, to))) alsoShared.push(hit);
    }
    return { path: saved.path, to, alsoShared };
  });

  /** Obsidian's linked and unlinked mentions of a note, among the notes the caller can read. */
  app.get("/api/vault/mentions", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    return readNote(c, (req.query as { path?: string }).path ?? "", reply, (p) => vaultOf(c).mentions(p, readable(c)));
  });

  /** Turn the first unlinked mention of `target` in the note at `path` into a [[link]]. */
  app.post("/api/vault/link-mention", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    const body = parse(z.object({ path: z.string().min(1), target: z.string().min(1) }), req.body, reply);
    const p = body && noteFor(c, body.path, "edit", reply);
    const target = p && noteFor(c, body.target, "read", reply);
    if (!p || !target) return;
    const saved = await vaultOf(c).linkMention(p, target, commitAuthor(c), readable(c), { before: stillEdits(c, p) });
    return { ok: true, path: saved.path };
  });

  /**
   * Every handoff (memory_handoff) the caller can read, newest first: who it's from and for, which
   * agents have opened it, and whether it's waiting on the caller (an agent it's for that hasn't
   * opened it, or a person its `to:` names).
   */
  app.get("/api/vault/handoffs", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    const vault = vaultOf(c);
    const readers = store.handoffReaders();
    const me = c.actor.kind === "agent" ? store.agent(c.actor.id) : undefined;
    const teams = me ? store.teams(c.workspaceId) : [];
    const person = c.actor.kind === "user" ? store.user(c.actor.id) : undefined;
    const out: { path: string; title: string; from: string; to: string; created: string; updatedAt: number; excerpt: string; readBy: string[]; forYou: boolean }[] = [];
    const canRead = readable(c);
    for (const h of vault.ofType("handoff", canRead)) {
      const note = await vault.read(h.path).catch(() => null);
      if (!note || !canRead(h.path)) continue;
      const field = (k: string) => (typeof note.frontmatter[k] === "string" ? (note.frontmatter[k] as string) : "");
      const [from, to] = [field("from"), field("to")];
      const readBy = (readers.get(h.path.toLowerCase()) ?? [])
        .map((id) => store.agent(id))
        .filter((a) => a && a.workspaceId === c.workspaceId)
        .map((a) => `@${a!.handle}`);
      const gist = note.content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "").replace(/^\s*#\s+.*$/m, "").replace(/\s+/g, " ").trim();
      const forYou = me
        ? handedTo(to, me, teams) && from.replace(/^@/, "").toLowerCase() !== me.handle.toLowerCase() && !readBy.includes(`@${me.handle}`)
        : !!person?.name.trim() && namesIn(to.toLowerCase(), person.name.trim().toLowerCase().replace(/\s+/g, " "));
      out.push({ path: h.path, title: h.title, from, to, created: field("created"), updatedAt: h.updatedAt, excerpt: gist.length > 200 ? gist.slice(0, 200) + "…" : gist, readBy, forYou });
    }
    return out.filter((h) => canRead(h.path)).sort((a, b) => b.created.localeCompare(a.created) || b.updatedAt - a.updatedAt);
  });

  app.delete("/api/vault/note", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    const p = noteFor(c, (req.query as { path?: string }).path ?? "", "edit", reply);
    if (!p) return;
    await vaultOf(c).remove(p, commitAuthor(c), { before: stillEdits(c, p) });
    return { ok: true };
  });

  app.get("/api/vault/search", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    const q = req.query as { q?: string; limit?: string };
    return vaultOf(c).search(q.q ?? "", readable(c), limitParam(q.limit, 20, 100));
  });

  app.get("/api/vault/resolve", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    const q = req.query as { target?: string; from?: string };
    // resolved among the notes the caller can read, so a hidden note never shadows one it can open
    return { path: vaultOf(c).resolveLink(q.target ?? "", q.from, readable(c)) };
  });

  /** Where a note went that isn't there by this name any more: a page may still have it open, with words in it that aren't saved yet. */
  app.get("/api/vault/moved", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    const asked = (req.query as { path?: string }).path ?? "";
    const p = noteFor(c, asked, "read", reply);
    if (!p) return;
    // it's there all the same, or only its capitals are others now
    if (vaultOf(c).has(p)) return { path: p === notePath(asked) ? null : p, here: true };
    return { path: await vaultOf(c).movedTo(p, readable(c)) };
  });

  app.get("/api/vault/history", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    return readNote(c, (req.query as { path?: string }).path ?? "", reply, (p) => vaultOf(c).history(p, 50, readable(c)));
  });

  app.get("/api/vault/at", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    const q = req.query as { path?: string; rev?: string };
    return readNote(c, q.path ?? "", reply, async (p) => ({ content: await vaultOf(c).readAt(p, q.rev ?? "", readable(c)) }));
  });

  /** Pick up edits made outside Bubble AI (Obsidian, git pull). */
  app.post("/api/vault/sync", async (req, reply) => {
    const c = need(req, reply, { user: true });
    if (!c) return;
    // edits found on disk are credited to Obsidian, not to whoever pressed the button
    const changed = await vaultOf(c).syncFromDisk();
    return { notes: vaultOf(c).list().length, changed };
  });

  /** Who last changed each line of a note. */
  app.get("/api/vault/blame", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    return readNote(c, (req.query as { path?: string }).path ?? "", reply, (p) => vaultOf(c).blame(p));
  });

  /** Recent edits across memory that you can see: who changed which notes, newest first. */
  app.get("/api/vault/changes", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    const q = req.query as { limit?: string; author?: string; path?: string; since?: string };
    const canRead = readable(c);
    const prefix = q.path ? cleanRulePath(q.path).toLowerCase() : "";
    const limit = limitParam(q.limit, 50, 200);
    const since = q.since ? new Date(q.since) : undefined;
    if (since && Number.isNaN(since.getTime())) return reply.code(400).send({ error: "since: use a date like 2026-11-30 or 2026-11-30T09:00:00Z" });
    return (await vaultOf(c).changes(limit * 4, { since, allow: canRead }))
      .map(({ open, ...ch }) => {
        const files = ch.files.filter((f) => canRead(f.path) && (!prefix || f.path.toLowerCase() === prefix || f.path.toLowerCase().startsWith(prefix + "/"))).map(({ from, ...f }) => ({ ...f, ...(from && canRead(from) ? { from } : {}) }));
        return { ...ch, files, message: open ? ch.message : `Update ${files.length === 1 ? files[0].path : `${files.length} notes`}` };
      })
      .filter((ch) => ch.files.length && (!q.author || ch.author === q.author))
      .slice(0, limit);
  });

  // --- what agents remember about people ------------------------------------------

  /** A person by id, name, or "me" (the caller, when it's a person). */
  function personRef(c: Caller, ref: string | undefined): { id: string; name: string } | null {
    const members = store.members(c.workspaceId);
    const r = (ref ?? "").trim();
    if (!r || r === "me") {
      if (c.actor.kind === "user") return members.find((m) => m.id === c.actor.id) ?? null;
      const run = hub.currentRun(c.actor.id);
      return run ? hub.memory.personFor(c.workspaceId, run.channelId, run.threadId, run.triggerMessageId) : (members.find((m) => m.role === "owner") ?? null);
    }
    return members.find((m) => m.id === r || m.name.toLowerCase() === r.toLowerCase()) ?? null;
  }

  /** Everything saved about a person: preferences, plans, journal entries and details. */
  app.get("/api/memory/profile", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    const person = personRef(c, (req.query as { user?: string }).user);
    if (!person) return reply.code(404).send({ error: "person not found" });
    const level = memory(c)(`${personDir(person.id)}/x.md`).level;
    if (!atLeast(level, "read")) return reply.code(403).send({ error: `you can't see what's saved about ${person.name}` });
    return { person: { id: person.id, name: person.name }, level, items: await hub.memory.profiles(c.workspaceId).items(person.id, readable(c)) };
  });

  /**
   * Remember something about a person. Agents call this as they learn; people use it to add or
   * correct things. Similar memories aren't duplicated: you get them back to replace instead.
   */
  app.post("/api/memory/remember", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    const body = parse(
      z.object({
        kind: z.enum(MEMORY_KINDS),
        text: z.string().max(4000).optional(),
        about: z.string().max(100).optional(),
        title: z.string().max(120).optional(),
        status: z.enum(["active", "done", "dropped"]).optional(),
        due: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD").nullable().optional(),
        pinned: z.boolean().optional(),
        replaces: z.string().max(500).optional(),
        force: z.boolean().optional(),
      }),
      req.body,
      reply,
    );
    if (!body) return;
    if (c.actor.kind === "agent" && holdsSecret(body.text ?? "")) return reply.code(400).send({ error: NO_SECRETS });
    const person = personRef(c, body.about);
    if (!person) return reply.code(404).send({ error: `no person "${body.about ?? ""}"` });
    const run = c.actor.kind === "agent" ? (hub.runFor(c.actor.id, req.headers["x-wisp-run"]) ?? hub.currentRun(c.actor.id)) : undefined;
    const channel = run ? store.channel(run.channelId) : undefined;
    const origin = {
      by: c.actor.kind === "agent" ? `@${store.agent(c.actor.id)!.handle}` : store.user(c.actor.id)!.name,
      source: channel ? (channel.kind === "dm" ? "a direct message" : `#${channel.name}`) : null,
      channelId: channel?.id ?? null,
      messageId: run?.triggerMessageId ?? null,
    };
    const check = memoryNow(c);
    const result = await hub.memory.profiles(c.workspaceId).remember(person.id, body, origin, commitAuthor(c), { read: readable(c), edit: (p) => atLeast(check(p).level, "edit") });
    if (!result.saved && result.error) return reply.code(result.error.startsWith("no edit access") ? 403 : 400).send({ error: result.error });
    if (result.saved && run) hub.autoMemory.saved(run.id, result.path ?? "");
    return { ...result, person: { id: person.id, name: person.name } };
  });

  /** The memory an agent starts with (for MCP sessions that don't get Bubble AI's prompt). */
  app.get("/api/memory/context", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    if (c.actor.kind !== "agent") return reply.code(400).send({ error: "agents only" });
    const q = req.query as { about?: string; q?: string };
    return { text: await hub.memory.sections(store.agent(c.actor.id)!, { person: personRef(c, q.about), query: q.q ?? "" }) };
  });

  // --- memory access ------------------------------------------------------------

  /**
   * Who can do what with a folder or note, and why: every person and agent with their
   * effective level and the rule that decided it, plus the rules set right here.
   */
  app.get("/api/access", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    const typed = cleanRulePath((req.query as { path?: string }).path ?? "");
    const path = rulePathFor(c, typed, reply);
    if (path === null) return;
    const rules = hub.access.rules(c.workspaceId);
    const mine = accessChecker(c.viewer, rules)(path).level;
    if (!atLeast(mine, "read")) return reply.code(403).send({ error: `no read access to ${typed || "the vault"}` });
    const applying = rules.filter((r) => reaches(r.path, path));
    const decide = (v: Viewer) => {
      const d = accessChecker(v, rules)(path);
      return { level: d.level, via: d.rule };
    };
    const agents = store.agents(c.workspaceId);
    const teams = store.teams(c.workspaceId);
    // a private team, and what its roles are called, is for those who can open it
    const open = teams.filter((t) => channelVisible(c, t.channelId));
    const roles = open.flatMap((t) => [...new Set(t.members.map((m) => m.role).filter(Boolean))].map((role) => ({ kind: "role" as const, team: t.name, role })));
    const kinds: Subject[] = [{ kind: "all_agents" }, ...open.map((t) => ({ kind: "team" as const, name: t.name })), ...roles, { kind: "members" }, { kind: "guests" }];
    const depth = (r: AccessRule) => (r.path ? r.path.split("/").length : 0);
    return {
      path,
      level: mine,
      people: store.members(c.workspaceId).map((m) => ({ id: m.id, name: m.name, role: m.role, ...decide({ actor: { kind: "user", id: m.id }, role: m.role }) })),
      agents: agents.map((a) => {
        const v = hub.access.agentViewer(a, teams);
        const d = decide(v);
        return { id: a.id, handle: a.handle, ...d, startup: atLeast(d.level, "read") && startupRules(v, applying).length > 0 };
      }),
      // "everyone"-style subjects, decided only by rules that name them
      subjects: kinds.map((s) => {
        const via = applying.filter((r) => subjectKey(r.subject) === subjectKey(s)).sort((a, b) => depth(b) - depth(a) || Number(!!a.builtin) - Number(!!b.builtin))[0] ?? null;
        return { subject: s, level: via?.level ?? "none", via };
      }),
      rules: applying.filter((r) => !r.builtin && pathKey(r.path) === pathKey(path)),
    };
  });

  /** Set the level (and "load at startup") for one subject on a folder or note. Needs manage there. */
  app.put("/api/access", async (req, reply) => {
    const c = need(req, reply, { user: true });
    if (!c) return;
    const body = parse(z.object({ path: z.string().max(500), subject: SUBJECT, level: LEVEL, startup: z.boolean().default(false) }), req.body, reply);
    if (!body) return;
    const path = rulePathFor(c, body.path, reply);
    if (path === null) return;
    if (!atLeast(memory(c)(path).level, "manage")) return reply.code(403).send({ error: `you can't change who has access to ${cleanRulePath(body.path) || "the vault"}` });
    // a team is named by its channel: "#web" and "web" are the same
    const ruleTeam = body.subject.kind === "team" || body.subject.kind === "role" ? store.teamByName(c.workspaceId, body.subject.kind === "team" ? body.subject.name : body.subject.team) : undefined;
    const s: Subject = body.subject.kind === "team" && ruleTeam ? { kind: "team", name: ruleTeam.name } : body.subject.kind === "role" && ruleTeam ? { ...body.subject, team: ruleTeam.name } : body.subject;
    const forAgents = s.kind === "agent" || s.kind === "team" || s.kind === "role" || s.kind === "all_agents";
    if (forAgents && body.level === "manage") return reply.code(400).send({ error: "agents can read or edit, but can't manage access" });
    if (forAgents && body.level !== "none" && !mayAll(c, path, "read")) return reply.code(403).send({ error: "There's something in that folder you can't open yourself, so you can't open all of it to agents." });
    if (s.kind === "agent" && store.agent(s.id)?.workspaceId !== c.workspaceId) return reply.code(404).send({ error: "agent not found" });
    if ((s.kind === "team" || s.kind === "role") && !ruleTeam) return reply.code(404).send({ error: "no channel with a team called that" });
    const role = s.kind === "user" ? store.role(c.workspaceId, s.id) : undefined;
    if (s.kind === "user" && !role) return reply.code(404).send({ error: "person not found" });
    if ((s.kind === "guests" || role === "guest") && atLeast(body.level, "edit")) return reply.code(400).send({ error: "guests can only read" });
    const rule = store.setAccessRule(c.workspaceId, { path, subject: s, level: body.level, startup: forAgents && body.startup, createdBy: c.actor });
    keepManaging(c, path);
    return rule;
  });

  /** Whether old versions are all that's left under a rule's path (renamed, moved or deleted since), and taking it off would open them. */
  async function closesOldVersions(c: Caller, rule: AccessRule): Promise<boolean> {
    const without = accessChecker(hub.access.viewerOf(c.workspaceId, rule.subject), hub.access.rules(c.workspaceId).filter((r) => r.id !== rule.id));
    const under = (p: string) => covers(rule.path, p);
    return rule.level === "none" && atLeast(without(rule.path).level, "read") && !vaultOf(c).list(under).length && (await vaultOf(c).pathsEver()).some(under);
  }

  /** Remove a rule so the folder or note goes back to what it inherits. Agents can undo their own shares. */
  app.delete("/api/access/:id", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    const rule = store.accessRule((req.params as { id: string }).id);
    if (!rule || rule.workspaceId !== c.workspaceId) return reply.code(404).send({ error: "rule not found" });
    const ownShare = c.actor.kind === "agent" && rule.createdBy?.kind === "agent" && rule.createdBy.id === c.actor.id;
    if (!ownShare && !(c.actor.kind === "user" && atLeast(memory(c)(rule.path).level, "manage"))) return reply.code(403).send({ error: `you can't change who has access to ${rule.path || "the vault"}` });
    if (await closesOldVersions(c, rule)) return reply.code(409).send({ error: `${rule.path} is gone, but its old versions are still kept, and this rule keeps them closed. To open them, add the rule again with “can read”.` });
    store.removeAccessRule(c.workspaceId, rule.id!);
    keepManaging(c, rule.path);
    return { ok: true };
  });

  /** Custom rules on folders and notes you can read. */
  app.get("/api/access/rules", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    const canRead = readable(c);
    return store.accessRules(c.workspaceId).filter((r) => canRead(r.path));
  });

  /**
   * Share a note or folder read-only with an agent ("@nova"), a team, or "all agents".
   * Anyone who can edit it may share; a level a person set for that subject there wins.
   */
  app.post("/api/access/share", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    const body = parse(z.object({ path: z.string().max(500), with: z.string().trim().min(1).max(100) }), req.body, reply);
    if (!body) return;
    const path = rulePathFor(c, body.path, reply);
    if (path === null) return;
    const shared = shareWith(c, path, body.with);
    return "error" in shared ? reply.code(shared.status).send({ error: shared.error }) : shared.rule;
  });

  /** Who "@nova", "#web", "team web" or "all agents" is, as an access subject. */
  function shareSubject(c: Caller, who: string): Subject | null {
    const w = who.trim().replace(/^@/, "");
    if (/^all[ _-]?agents$/i.test(w)) return { kind: "all_agents" };
    const agent = store.agentByHandle(c.workspaceId, w.toLowerCase());
    if (agent) return { kind: "agent", id: agent.id };
    const team = store.teamByName(c.workspaceId, w.replace(/^team\s+/i, ""));
    return team ? { kind: "team", name: team.name } : null;
  }

  /** Give an agent, a team or all agents read access to a note or folder the caller can edit (memory_share, memory_handoff). */
  function shareWith(c: Caller, path: string, who: string): { rule: AccessRule } | { status: number; error: string } {
    if (!path || !atLeast(memory(c)(path).level, "edit")) return { status: 403, error: "you can only share notes and folders you can edit" };
    if (!mayAll(c, path, "read")) return { status: 403, error: "there's something in that folder you can't open, so you can't share all of it" };
    const subject = shareSubject(c, who);
    if (!subject) return { status: 404, error: `no agent or team called "${who}"` };
    const existing = store.accessRuleAt(c.workspaceId, path, subject);
    if (existing?.createdBy?.kind === "user") return { status: 409, error: "a person already set access for them here; ask them to change it" };
    if (existing && atLeast(existing.level, "read")) return { rule: existing };
    return { rule: store.setAccessRule(c.workspaceId, { path, subject, level: "read", createdBy: c.actor }) };
  }

  /** Everything an agent's memory access comes from, and who its own folder is shared with. */
  app.get("/api/access/agents/:id", async (req, reply) => {
    const c = need(req, reply, { user: true });
    if (!c) return;
    const agent = store.agent((req.params as { id: string }).id);
    if (!agent || agent.workspaceId !== c.workspaceId) return reply.code(404).send({ error: "agent not found" });
    const v = hub.access.agentViewer(agent);
    // but for what it has from being in a private team the caller can't open, and what's on notes closed to them
    const closed = new Set(store.teams(c.workspaceId).filter((t) => !channelVisible(c, t.channelId)).map((t) => t.name));
    const canRead = readable(c);
    const rules = hub.access.rules(c.workspaceId).filter((r) => canRead(r.path) && !closed.has(r.subject.kind === "team" ? r.subject.name : r.subject.kind === "role" ? r.subject.team : ""));
    return {
      rules: rules.filter((r) => specificity(v, r.subject) > 0),
      sharedOut: rules.filter((r) => !r.builtin && covers(`agents/${agent.id}`, r.path) && specificity(v, r.subject) === 0),
    };
  });

  // --- files ------------------------------------------------------------------

  app.addContentTypeParser("application/octet-stream", { parseAs: "buffer", bodyLimit: 100 * 1024 * 1024 }, (_req, body, done) => done(null, body));

  app.post("/api/files", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    const buf = req.body as Buffer;
    if (!Buffer.isBuffer(buf) || !buf.length) return reply.code(400).send({ error: "send the file as application/octet-stream" });
    const name = fileName(req.headers["x-filename"]);
    const mime = String(req.headers["x-mime-type"] ?? "application/octet-stream");
    const named = typeof req.headers["x-channel-id"] === "string" ? req.headers["x-channel-id"] : null;
    if (named && !channelVisible(c, named)) return reply.code(404).send({ error: "channel not found" });
    // what an agent sends while it answers is for the people in that chat, not everyone here (a visiting
    // agent's request is in its own workspace, so it doesn't say anything about this one)
    const run = c.actor.kind === "agent" ? (hub.runFor(c.actor.id, req.headers["x-wisp-run"]) ?? hub.currentRun(c.actor.id)) : undefined;
    const here = run && store.channel(run.channelId)?.workspaceId === c.workspaceId ? run.channelId : null;
    const channelId = named ?? here;
    const sha = crypto.createHash("sha256").update(buf).digest("hex");
    const dest = path.join(opts.filesDir, sha.slice(0, 2), sha);
    if (!fs.existsSync(dest)) {
      await fsp.mkdir(path.dirname(dest), { recursive: true });
      await fsp.writeFile(dest, buf);
    }
    const file = store.insertFile({ workspaceId: c.workspaceId, sha256: sha, name, mime, size: buf.length, uploader: c.actor, channelId, private: req.headers["x-private"] === "1" });
    // an agent sending a file while it answers: the file goes with its reply in that chat
    if (run && here && channelId === here) hub.attachToRun(run.id, file);
    return file;
  });

  app.get("/api/files", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    const channel = (req.query as { channel?: string }).channel;
    if (channel && !channelVisible(c, channel)) return reply.code(404).send({ error: "channel not found" });
    // chat backgrounds (chat-background.ts) aren't shared files
    const walls = backgroundFileIds(store, c.workspaceId);
    const opens = filesSeen(c);
    const reader = c.actor.kind === "agent" ? store.agent(c.actor.id) : undefined;
    return store.files(c.workspaceId, channel, (page) => {
      const theirs = page.filter((f) => !walls.has(f.id) && opens(f));
      const kept = reader ? screenFilesKept(hub, theirs, reader) : null;
      return kept?.size ? theirs.filter((f) => !kept.has(f.id)) : theirs;
    });
  });

  app.get("/api/files/:id", async (req, reply) => {
    const c = need(req, reply);
    if (!c) return;
    const f = store.file((req.params as { id: string }).id);
    if (!filesSeen(c)(f)) return reply.code(404).send({ error: "file not found" });
    const reader = c.actor.kind === "agent" ? store.agent(c.actor.id) : undefined;
    const kept = reader ? screenFileKept(hub, f, reader) : null;
    if (kept) return reply.code(403).send({ error: kept });
    const whose = reader ? screenInFile(hub, f) : null;
    if (whose) hub.screenSessions.saw(hub.currentRun(reader!.id), whose);
    // The uploader chose this type: only plain media and PDFs show in the browser, and nothing an
    // upload holds may run as part of Bubble AI's page (text/xml, for one, can carry a script).
    const inline = INLINE_FILE.test(f.mime);
    reply
      .header("content-type", inline ? f.mime : "application/octet-stream")
      .header("content-disposition", contentDisposition(inline ? "inline" : "attachment", f.name))
      .header("x-content-type-options", "nosniff");
    if (f.mime !== "application/pdf") reply.header("content-security-policy", "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox; frame-ancestors 'self'");
    return reply.send(fs.createReadStream(path.join(opts.filesDir, f.sha256.slice(0, 2), f.sha256)));
  });

  /** Take back something you sent up that nothing uses: a picture of what you pointed at, when its message didn't go. */
  app.delete("/api/files/:id", async (req, reply) => {
    const c = need(req, reply, { user: true });
    if (!c) return;
    const f = store.file((req.params as { id: string }).id);
    if (!f || f.workspaceId !== c.workspaceId || f.uploaderKind !== "user" || f.uploaderId !== c.actor.id) return reply.code(404).send({ error: "file not found" });
    dropFiles(store, opts.filesDir, [f.id]);
    if (store.file(f.id)) return reply.code(409).send({ error: "It's in use, so it stays." });
    return { ok: true };
  });

  registerComputerApi(app, hub, { need, parse, commitAuthor, agentView, requesterOf, channelVisible, deviceOwnerOf, filesFor });
  registerSettingsApi(app, hub, { need, parse, dataDir: opts.dataDir, channelVisible, filesFor });
  registerOrgApi(app, hub, { need, parse });
  registerMemoryStorageApi(app, hub, { need, parse, dataDir: opts.dataDir, started: opts.vault, restart: opts.restart });
  registerConnectorApi(app, hub, { need, parse, commitAuthor, deviceOwnerOf });
  registerModelsApi(app, hub, { need, parse });
  registerVoiceApi(app, hub, { need, channelVisible });
  registerBackgroundApi(app, hub, { need, parse, requesterOf, filesNamed });
  registerSetupApi(app, hub, { need, parse });
  registerSetupPicksApi(app, hub, { need, parse });
  registerOnboardingApi(app, hub, { need, parse });
  registerWatchesApi(app, hub, { need, parse, requesterOf });
  registerSessionsApi(app, hub, { need, parse, channelVisible, messageView, filesNamed, filesDir: opts.filesDir });
  registerMacWorkApi(app, hub, { need, parse, channelVisible });
  registerOwnWorkApi(app, hub, { need, parse });
  registerTaughtApi(app, hub, { need, parse, channelVisible, deviceOwnerOf, filesDir: opts.filesDir });
  registerScreenContentApi(app, hub, { need, parse });
  registerWidgetsApi(app, hub, { need, parse, filesDir: opts.filesDir });
  registerLeadApi(app, hub, { need, parse });
  registerUpdateApi(app, hub, { need });
  registerModApi(app, hub, { need, parse, requesterOf });
  registerAgentShareApi(app, hub, { need, parse, commitAuthor, channelVisible, deviceOwnerOf });
  registerReportsApi(app, hub, { need, parse, requesterOf, channelVisible });
  registerJoinApi(app, hub, { need, parse });
  registerPairingApi(app, hub, { need, parse });
  registerDeviceSignInApi(app, hub, { need, parse });
  registerPasswordResetApi(app, hub, { need, parse, dataDir: opts.dataDir });
  registerPasskeyApi(app, hub, { need, parse });
  registerReachApi(app, hub, { need, parse });
  registerLoginsApi(app, hub, { need, parse, requesterOf });
  registerVaultItemsApi(app, hub, { need, parse, requesterOf });
  registerStorageApi(app, hub, { need, parse, requesterOf, channelVisible, filesFor, dataDir: opts.dataDir, filesDir: opts.filesDir });
  registerDriveApi(app, hub, { need, parse, requesterOf, channelVisible, filesFor, dataDir: opts.dataDir, filesDir: opts.filesDir });
  registerAppleApi(app, hub, { need, parse, requesterOf, dataDir: opts.dataDir });
  registerDeviceAppsApi(app, hub, { need, parse, requesterOf });
  registerTeamDraftApi(app, hub, { need, parse });
  registerRemoteMcp(app, hub, { need, parse, deviceOwnerOf });

  // --- websockets -------------------------------------------------------------

  /** Live view of a computer: a one-time ticket from POST /api/computers/:id/view travels in the URL. */
  app.get("/ws/computers/:id/:transport", { websocket: true, preValidation: async (req, reply) => {
    if (caller(req)?.viewer.role === "guest") need(req, reply, { member: true });
  } }, (socket, req) => {
    const { id: computerId, transport } = req.params as { id: string; transport: string };
    const ticket = hub.computers.redeem((req.query as { ticket?: string }).ticket, computerId);
    const comp = ticket ? store.computer(computerId) : undefined;
    if (!ticket || !comp || comp.workspaceId !== ticket.workspaceId || ticket.kind !== transport) return socket.close(4401, "unauthorized");
    hub.computers.trackSession(socket, ticket);
    socket.on("close", () => hub.computers.viewerGone(comp, ticket));
    if (transport !== "vnc") hub.computers.addFrameViewer(comp, socket, ticket.userId);
    else if (comp.kind === "orgo") hub.computers.openOrgoRelay(comp, socket, ticket.userId);
    else hub.computers.openTunnel(comp, socket, ticket.userId, ticket.code, ticket.screen);
  });

  /** A terminal (the Code mod): a one-time ticket from POST /api/computers/:id/terminal; the pane's size rides along. */
  app.get("/ws/terminals/:id", { websocket: true }, (socket, req) => {
    const q = req.query as { ticket?: string; cols?: string; rows?: string };
    hub.terminals.connect(socket, (req.params as { id: string }).id, q.ticket, { cols: Number(q.cols), rows: Number(q.rows) });
  });

  /** Browsers can't set headers on WebSockets, so the session token arrives in the first frame. */
  app.get("/ws", { websocket: true }, (socket) => {
    const timer = setTimeout(() => socket.close(4401, "auth timeout"), 5000);
    socket.once("message", (raw) => {
      clearTimeout(timer);
      let token: string | undefined;
      try {
        token = JSON.parse(raw.toString()).token;
      } catch {}
      const c = caller({ headers: { authorization: `Bearer ${token}` } } as FastifyRequest);
      if (!c || c.actor.kind !== "user") return socket.close(4401, "unauthorized");
      const client = hub.addClient(socket, c.workspaceId, c.actor.id, crypto.createHash("sha256").update(token!).digest("hex"));
      socket.send(JSON.stringify({ type: "ready" }));
      hub.sayRunning(client);
      // a shared Mac's page names its work here, so its steps come to this connection only
      socket.on("message", (data) => {
        let said: unknown;
        try {
          said = JSON.parse(data.toString());
        } catch {
          return;
        }
        const work = ClientSays.safeParse(said);
        if (work.success) hub.macWork.named(client, work.data.work);
      });
    });
  });

  app.get("/ws/node", { websocket: true }, (socket, req) => {
    const p = resolveToken(db, bearer(req.headers.authorization));
    if (!p || p.kind !== "node" || !store.node(p.subjectId)) return socket.close(4401, "unauthorized");
    hub.addNode(socket, p.subjectId, p.workspaceId);
  });
}
