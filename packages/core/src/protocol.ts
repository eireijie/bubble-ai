import { z } from "zod";
import { AppleOp } from "./apple.ts";
import { ComputerAction, DeviceCapabilities, WindowPage } from "./computers.ts";
import { ConnectorSpec } from "./connectors.ts";
import { HarnessAccountOp, HarnessSettingsChange } from "./harness-settings.ts";
import { RUN_FAILURE_REASONS } from "./harnesses.ts";
import { MacMode } from "./mac-work.ts";
import { ConnectionSecret, ModelProviderId, PlanUsage, RunCredential } from "./models.ts";
import { ShelfItem } from "./shop.ts";

/**
 * Hub <-> node wire protocol. Nodes dial out to the hub over WebSocket and
 * authenticate with a node token, so they work behind NAT.
 */

export const MAX_MODEL_ID_LENGTH = 200;

export const AgentEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), text: z.string() }),
  z.object({ type: z.literal("tool_call"), name: z.string(), input: z.unknown() }),
  z.object({ type: z.literal("tool_result"), name: z.string(), output: z.unknown() }),
  z.object({ type: z.literal("status"), text: z.string(), link: z.object({ label: z.string(), href: z.string().regex(/^#\//) }).optional() }),
  /** something people should know about the run, kept with the reply ("connector X didn't start") */
  z.object({ type: z.literal("notice"), text: z.string().max(2000) }),
  z.object({ type: z.literal("error"), message: z.string() }),
  /**
   * A sub-agent the AI app started during the run, or news of it (sessions.ts): only what changed.
   * Devices send it only when their app says so; the hub keeps it with the run and never shows it in chat.
   */
  z.object({
    type: z.literal("subagent"),
    id: z.string().min(1).max(200),
    name: z.string().max(120).optional(),
    task: z.string().max(4000).optional(),
    state: z.enum(["working", "done", "failed", "stopped"]).optional(),
    /** what it's doing, in plain words */
    step: z.string().max(200).optional(),
    tokens: z.number().int().nonnegative().optional(),
  }),
  /** what a run actually used: reported by the harness once the reply is done */
  z.object({
    type: z.literal("usage"),
    model: z.string().max(MAX_MODEL_ID_LENGTH).optional(),
    effort: z.string().max(32).nullable().optional(),
    /** tokens in the conversation's context after this reply */
    contextUsed: z.number().int().nonnegative().optional(),
    /** usable context window for that model */
    contextWindow: z.number().int().positive().optional(),
    /** tokens the whole run read, cached ones included (what a bill counts); only where the harness reports it */
    inputTokens: z.number().int().nonnegative().optional(),
    /** tokens the whole run wrote, reasoning included */
    outputTokens: z.number().int().nonnegative().optional(),
    /** the part of `inputTokens` that came from the harness's cache */
    cachedInputTokens: z.number().int().nonnegative().optional(),
    /** how much of the subscription's limit is used, where the harness reports it (models.ts) */
    plan: PlanUsage.optional(),
  }),
]);
export type AgentEvent = z.infer<typeof AgentEvent>;

export const HarnessCatalogSchema = z.object({
  harness: z.string(),
  version: z.string().nullable(),
  models: z
    .array(
      z.object({
        id: z.string().max(MAX_MODEL_ID_LENGTH),
        label: z.string(),
        description: z.string().optional(),
        efforts: z.array(z.string()).optional(),
        defaultEffort: z.string().optional(),
        contextWindow: z.number().int().positive().optional(),
        fast: z.object({ description: z.string().max(200).optional() }).optional(),
        images: z.boolean().optional(),
      }),
    )
    .max(200),
  efforts: z.array(z.string()),
  /** whether each of its accounts is signed in where it runs (account id → true, false, or null when it can't tell) */
  accounts: z.record(z.string().max(64), z.boolean().nullable()).optional(),
  /** agents that use an account other than the default one (agent id → account id) */
  agentAccounts: z.record(z.string().max(64), z.string().max(64)).optional(),
  defaultModel: z.string().max(MAX_MODEL_ID_LENGTH).optional(),
  defaultEffort: z.string().optional(),
  commands: z
    .array(
      z.object({
        name: z.string().max(120),
        description: z.string().max(300).optional(),
        hint: z.string().max(120).optional(),
        kind: z.enum(["command", "skill"]),
        via: z.enum(["raw", "prompt"]),
        builtIn: z.boolean().optional(),
      }),
    )
    .max(500)
    .optional(),
  modes: z
    .array(z.object({ id: z.string().max(64), label: z.string().max(80), description: z.string().max(300).optional(), access: z.enum(["read-only", "edit", "full"]) }))
    .max(30)
    .optional(),
  defaultMode: z.string().max(64).optional(),
  options: z
    .array(
      z.object({
        id: z.string().max(120),
        label: z.string().max(120),
        description: z.string().max(300).optional(),
        type: z.enum(["bool", "enum", "string", "number"]),
        choices: z.array(z.object({ value: z.string().max(200), label: z.string().max(120).optional() })).max(100).optional(),
        default: z.union([z.string().max(500), z.number(), z.boolean()]).optional(),
      }),
    )
    .max(100)
    .optional(),
  webApps: z.array(z.enum(["http", "sse"])).max(2).optional(),
});

/** Where a coding run works: its own checkout of a team repo, on the task's branch. */
export const RunWorkspace = z.object({
  /** git URL, or a path to a repo on the device */
  repo: z.string(),
  branch: z.string(),
  base: z.string(),
  /** "work": a checkout of the branch to commit on; "review": a read-only (detached) checkout of it */
  mode: z.enum(["work", "review"]),
});
export type RunWorkspace = z.infer<typeof RunWorkspace>;

/** What a device needs to know about a computer it runs (its screen, or a VM it hosts). */
export const ComputerSpec = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(["device", "vm", "window"]),
  config: z.record(z.unknown()),
});
export type ComputerSpec = z.infer<typeof ComputerSpec>;

/** An agent identity that already exists on a device (a Hermes profile, OpenClaw workspace, Claude Code subagent). */
export const DiscoveredAgent = z.object({
  /** unique on the device, e.g. "hermes:default" */
  key: z.string().max(200),
  harness: z.string().max(60),
  name: z.string().max(120),
  description: z.string().max(2000).optional(),
  model: z.string().max(MAX_MODEL_ID_LENGTH).optional(),
  soul: z.string().max(50_000).optional(),
  instructions: z.string().max(50_000).optional(),
  /** notes it kept (MEMORY.md, USER.md, memory/*.md) */
  memories: z.array(z.object({ name: z.string().max(200), content: z.string().max(100_000) })).max(50).optional(),
  /** where it came from, for people to recognize it */
  path: z.string().max(1000),
  /** in the list a device reports (contents come only when someone imports it) */
  hasSoul: z.boolean().optional(),
  memoryCount: z.number().int().optional(),
});
export type DiscoveredAgent = z.infer<typeof DiscoveredAgent>;

/** The voices a live voice call can speak with, the ones offered first at the front. */
export const LIVE_VOICES = ["juniper", "vale", "ember", "cove", "maple", "spruce", "breeze", "arbor", "sol"] as const;
export type LiveVoice = (typeof LIVE_VOICES)[number];

/** The most pictures one message shows a model. */
export const MAX_RUN_IMAGES = 4;

/** Told to an agent whose model can't take the pictures of a message, so it doesn't make up what's in them. */
export const CANT_SEE_PICTURES = "[The model you run on can't see the pictures with this message, and file_view won't help. Work from the words you have, and say you can't see the picture if the answer depends on it.]";

/**
 * A picture for the model to see with the message itself, instead of opening it with file_view. Only
 * its name travels here: the device fetches it as the agent (GET /api/files/:id), so the hub's rules
 * about who may open a file hold, and a run stays a small message.
 */
export const RunImage = z.object({
  fileId: z.string().max(100),
  /** what the agent calls it: the file's name, or what the person pointed at */
  name: z.string().max(300),
  mime: z.string().max(100),
  size: z.number().int().nonnegative(),
});
export type RunImage = z.infer<typeof RunImage>;

export const RunRequest = z.object({
  runId: z.string(),
  agentId: z.string(),
  channelId: z.string(),
  threadId: z.string().nullable(),
  prompt: z.string(),
  /**
   * Who the agent is and how Bubble AI works for it (soul, role, instructions, its Bubble tools). The
   * harness gets it as its own system instructions where it can take them; elsewhere it leads the prompt.
   * Devices from before this ignore it, so the hub only sends it apart to devices that say they take it.
   */
  system: z.string().max(400_000).optional(),
  /**
   * The conversation so far. A harness continuing its session already has it, so the device only
   * adds it when the harness starts a new session for this chat.
   */
  context: z.string().max(400_000).optional(),
  hop: z.number().int(),
  /**
   * Nothing is asked yet: a call with the agent was started, so its app is brought up in the chat, with
   * what a message there would start it with, and waits. `conversation` "next": the chat's next message
   * starts a new one. Nothing is reported about it. Only sent to devices that say they take it
   * (capabilities.getReady): another would run it as a message.
   */
  ready: z.boolean().optional(),
  /**
   * On a call, words that seem finished but aren't certain yet: the kept-open app starts on them with its
   * tools held (LiveSession.early). The same request coming for real carries on from there; `early_drop`,
   * or any other request in the chat, undoes it. Nothing is reported about it. Only sent to devices that
   * name the agent's harness in capabilities.startsEarly.
   */
  early: z.boolean().optional(),
  /**
   * Its person is working with the agent on their own Mac (mac-work.ts). `macKey` proves a call comes
   * from this very request: the device adds it to the request's id for the agent's tools, and nobody
   * else is told it.
   */
  macKey: z.string().max(100).optional(),
  /** how far they let it go there: it decides which tools the agent gets (older hubs don't say: together) */
  macMode: MacMode.optional(),
  /** start a new harness session instead of continuing this conversation's (background checks) */
  fresh: z.boolean().optional(),
  /**
   * Only an answer is wanted: no Bubble AI tools, no browser, no connectors, read-only. For sorting work
   * (is this change worth a full look?), where every tool's description would cost more than the question.
   */
  bare: z.boolean().optional(),
  /** the card this run answers: full access given for one job at the device counts for the run that answers its card */
  answers: z.string().max(100).optional(),
  /** the chat this run answers in (a new one after a quiet break): its harness session is that chat's own */
  conversation: z.string().max(64).optional(),
  /**
   * A session its person opened beside the agent's main chat: work in one lane goes one at a time,
   * lanes side by side. Without it, the agent's main lane. Older devices do everything in one.
   */
  lane: z.string().max(64).optional(),
  /** run on this model instead of the agent's own (background checks) */
  model: z.string().max(MAX_MODEL_ID_LENGTH).optional(),
  /** and with this reasoning effort */
  effort: z.string().max(32).optional(),
  workspace: RunWorkspace.optional(),
  /** the agent's computer when this device runs it (a VM shares a folder with the agent) */
  computer: ComputerSpec.optional(),
  /** run the harness inside `computer` (a VM) rather than on the device */
  inComputer: z.boolean().optional(),
  /** the agent's enabled connectors (MCP servers and secrets), resolved */
  connectors: z.array(ConnectorSpec).max(100).optional(),
  /**
   * The model connection the agent runs on (models.ts), when it has one its harness can use. The
   * device puts it where the harness reads it, for this run only; without it the harness uses the
   * device's (or VM's) own login, as before. Devices from before connections ignore it.
   */
  credential: RunCredential.optional(),
  /** pictures its person pointed at or attached, most important first; the prompt names each one too, for a device or harness that can't show them */
  images: z.array(RunImage).max(20).optional(),
});
export type RunRequest = z.infer<typeof RunRequest>;

/** A model sign-in running on a device (POST /api/model-connections/login), as people see it. */
export const ModelLogin = z.object({
  id: z.string().max(64),
  provider: ModelProviderId,
  harness: z.string().max(60),
  status: z.enum(["running", "done", "failed"]),
  /** the page to open */
  url: z.string().max(2000).optional(),
  /** the one-time code to enter there (device sign-ins); sign-ins that show a code on the page instead take it through input */
  code: z.string().max(100).optional(),
  /** whether it waits for a code pasted back from the page (Claude's sign-in) */
  wantsInput: z.boolean().optional(),
  output: z.string().max(4000),
  error: z.string().max(1000).optional(),
  /** the connection it made, once done */
  connectionId: z.string().max(64).optional(),
});
export type ModelLogin = z.infer<typeof ModelLogin>;

/** node -> hub */
export const NodeToHub = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("hello"),
    nodeName: z.string(),
    agents: z.array(z.string()),
    /** the Bubble AI version this device runs (missing from devices older than updates) */
    version: z.object({ commit: z.string().nullable(), date: z.string().nullable(), source: z.enum(["git", "app", "other"]).optional(), app: z.string().nullable().optional() }).optional(),
    /** the runs it still has: working, waiting their turn, or finished and about to be reported (missing from older devices) */
    runs: z.array(z.string()).optional(),
    /** runs it had begun when it stopped or crashed: they're over, and may have done part of their work */
    cut: z.array(z.string()).optional(),
  }),
  /**
   * Models each installed harness offers on this device; sent after hello because it can take a few
   * seconds. With `computerId`, the harnesses installed inside that VM instead (what agents running in it use).
   */
  z.object({ type: z.literal("catalog"), catalog: z.array(HarnessCatalogSchema).max(50), computerId: z.string().max(100).optional() }),
  /**
   * A run's sign-in was renewed by its harness (Codex and Hermes rotate ChatGPT's refresh token):
   * the hub keeps the new one, so the next run anywhere doesn't use the old, now dead one.
   */
  z.object({ type: z.literal("credential_refreshed"), connectionId: z.string().max(64), runId: z.string().max(64).optional(), terminal: z.boolean().optional(), secret: ConnectionSecret }),
  /** how a model sign-in this device runs is going (the link and code to show); never the secret */
  z.object({ type: z.literal("model_login"), login: ModelLogin }),
  /** a model sign-in finished: on success, what the hub keeps as the new connection */
  z.object({ type: z.literal("model_login_done"), loginId: z.string().max(64), ok: z.boolean(), secret: ConnectionSecret.optional(), account: z.string().max(200).nullable().optional(), plan: z.string().max(40).nullable().optional(), error: z.string().max(1000).optional() }),
  /**
   * The device's own Codex sign-in changed (Codex renewed it there) and a connection shares it: the
   * hub keeps the newer one, or the next run anywhere would use a dead refresh token.
   */
  z.object({ type: z.literal("shared_signin_renewed"), connectionId: z.string().max(64), secret: ConnectionSecret }),
  z.object({ type: z.literal("run_event"), runId: z.string(), event: AgentEvent }),
  z.object({ type: z.literal("run_done"), runId: z.string(), finalText: z.string() }),
  /** this run's AI app takes more words while it works (`steer`) */
  z.object({ type: z.literal("run_steerable"), runId: z.string() }),
  /**
   * The runs this device holds right now (working on, or waiting their turn behind another), sent on
   * connect and every few minutes: a run the hub thinks is running here that isn't in the list was
   * lost on the way (a dropped connection, a crash), and would otherwise hold its chat forever.
   */
  z.object({ type: z.literal("runs_held"), runIds: z.array(z.string().max(64)).max(1000) }),
  /** `reason` is why, as a code (see runFailureReason); devices from before it send none and the hub works it out */
  z.object({ type: z.literal("run_failed"), runId: z.string(), error: z.string(), reason: z.enum(RUN_FAILURE_REASONS).optional() }),
  z.object({ type: z.literal("git_done"), requestId: z.string(), ok: z.boolean(), output: z.string() }),
  /** what this device can offer as computers */
  z.object({ type: z.literal("capabilities"), capabilities: DeviceCapabilities }),
  /** the answer to a request the hub made (a computer action, reading an agent to import) */
  z.object({ type: z.literal("result"), requestId: z.string(), ok: z.boolean(), result: z.unknown().optional(), error: z.string().optional() }),
  /** a computer this device runs changed state (a VM building, starting, failing) */
  z.object({ type: z.literal("computer_status"), computerId: z.string(), status: z.enum(["ready", "starting", "stopped", "error"]), text: z.string().max(1000) }),
  /**
   * The shared computer's agents' own screens: `supported` when its image gives agents screens of
   * their own (an older one has the one screen they take turns on), and which agents have one up now
   */
  z.object({ type: z.literal("agent_screens"), computerId: z.string(), supported: z.boolean(), agents: z.array(z.string().max(100)).max(200) }),
  /** a frame of a watched screen (base64 JPEG) */
  z.object({ type: z.literal("screen_frame"), computerId: z.string(), image: z.string(), width: z.number().int(), height: z.number().int(), page: WindowPage.optional() }),
  z.object({ type: z.literal("tunnel_ready"), tunnelId: z.string() }),
  z.object({ type: z.literal("tunnel_closed"), tunnelId: z.string(), error: z.string().optional() }),
  /** a terminal is showing (`resumed`: it was already running, and its recent screen follows) */
  z.object({ type: z.literal("term_ready"), termId: z.string(), resumed: z.boolean() }),
  /** a terminal stopped showing; `exited`: its shell ended (otherwise it may still be running) */
  z.object({ type: z.literal("term_closed"), termId: z.string(), error: z.string().max(500).optional(), exited: z.boolean().optional() }),
  /** a live voice call this device carried ended by itself (the line dropped, the plan ran out) */
  z.object({ type: z.literal("voice_closed"), voiceId: z.string().max(64), error: z.string().max(1000).nullable() }),
  /** something about the screen's code its owner should hear about (wrong codes, a lockout) */
  z.object({ type: z.literal("screen_event"), text: z.string().max(500), alert: z.boolean().optional() }),
  /** agents that already exist on this device and could be brought into Bubble AI */
  z.object({ type: z.literal("discovered"), agents: z.array(DiscoveredAgent).max(100) }),
  /** skills and MCP servers this device's harnesses already have (secret values stay on the device) */
  z.object({ type: z.literal("shelf"), items: z.array(ShelfItem).max(1000) }),
]);
export type NodeToHub = z.infer<typeof NodeToHub>;

/** Why the hub closed a device's connection (with 4401) when someone forgot it in Bubble AI: it stays out until it's added again. */
export const DEVICE_FORGOTTEN = "device forgotten";
/** Why a device closed its own connection: Bubble AI was quit there, so nobody needs to hear that it's gone. */
export const DEVICE_QUIT = "quit";
/** In a run's error when its device ended it because its AI app got stuck: it may have done its work, or half of it. */
export const STOPPED_RESPONDING = "stopped responding, so this was ended";

/** hub -> node */
export const HubToNode = z.discriminatedUnion("type", [
  /** `vms`: how many VMs the hub has on this device (an older hub leaves it out) */
  z.object({ type: z.literal("welcome"), nodeId: z.string(), vms: z.number().int().min(0).optional() }),
  z.object({ type: z.literal("run"), run: RunRequest }),
  z.object({ type: z.literal("cancel"), runId: z.string() }),
  /** the person went on talking: the request sent with `early` under this id wasn't one */
  z.object({ type: z.literal("early_drop"), runId: z.string() }),
  /** take back the full access someone at the device gave this agent, stopping what it's doing with it. There's no message that gives it. */
  z.object({ type: z.literal("full_access_off"), agentId: z.string().max(100) }),
  /** more words from the person who asked, for a run that's working; answered with a result (ok: the app took them) */
  z.object({ type: z.literal("steer"), requestId: z.string(), runId: z.string(), text: z.string().max(20_000) }),
  /** merge a task branch into the base branch, in the device's checkout of the repo */
  z.object({ type: z.literal("merge"), requestId: z.string(), agentId: z.string(), repo: z.string(), branch: z.string(), base: z.string() }),
  /** Code's review side: a task branch's diff, its files or one file, or its checks; answered with git_done (JSON in output) */
  z.object({ type: z.literal("review"), requestId: z.string(), what: z.enum(["diff", "files", "file", "checks"]), repo: z.string(), branch: z.string(), base: z.string(), file: z.string().max(1000).optional() }),
  /** do something on a computer this device runs */
  /** `agentId`: the agent doing it, so a device can let agents whose harness runs on it use its screen */
  /** `screen`: on the shared computer, the agent whose own screen it's on (a device with an older image uses the one screen) */
  z.object({ type: z.literal("computer"), requestId: z.string(), computer: ComputerSpec, action: ComputerAction, agentId: z.string().optional(), screen: z.string().max(100).optional() }),
  /** the Apple mod: read or (after a person approved it) change Messages, Contacts, Calendar or Reminders on this Mac; answered with `result` */
  z.object({ type: z.literal("apple"), requestId: z.string(), op: AppleOp }),
  /** an app that lives on this device (a connector's command): list its tools, or call one for an agent elsewhere */
  z.object({ type: z.literal("device_mcp"), requestId: z.string(), connectorId: z.string().max(100), spec: ConnectorSpec, op: z.enum(["list", "call"]), tool: z.string().max(128).optional(), args: z.record(z.unknown()).optional() }),
  /** start or stop streaming a computer's screen to people watching it */
  z.object({ type: z.literal("screen_watch"), computer: ComputerSpec, on: z.boolean(), fps: z.number().min(0.2).max(10).optional() }),
  /** relay a computer's VNC server: binary frames carry the bytes (see tunnelFrame) */
  /** `screen`: watch that agent's own screen on the shared computer instead of the main one */
  z.object({ type: z.literal("tunnel_open"), tunnelId: z.string(), computer: ComputerSpec, code: z.string().max(200).optional(), screen: z.string().max(100).optional() }),
  /**
   * Open the device's own screen for `purpose` (a viewer) until `until`, if `code` is
   * the one picked at the device; answered with a result ({ until }). The device checks the code and
   * keeps the time limit itself, so the hub never holds the code.
   */
  z.object({ type: z.literal("screen_unlock"), requestId: z.string(), purpose: z.string().max(100), code: z.string().max(200), until: z.string() }),
  /** close the screen again for `purpose` (the viewer left) */
  z.object({ type: z.literal("screen_lock"), purpose: z.string().max(100) }),
  z.object({ type: z.literal("tunnel_close"), tunnelId: z.string() }),
  /**
   * The Code mod's terminals, a shell on a computer this device runs: open (or reattach to) the shell
   * named `session` there; keys and screen bytes travel as binary frames with `termId` (see tunnelFrame).
   * A device's own screen asks for its code, as live view does.
   */
  z.object({
    type: z.literal("term_open"),
    termId: z.string(),
    computer: ComputerSpec,
    session: z.string().max(60),
    cols: z.number().int().min(2).max(1000),
    rows: z.number().int().min(1).max(500),
    code: z.string().max(200).optional(),
    /** a harness's CLI to start in a plain shell (an id from HARNESSES) */
    launch: z.string().max(40).optional(),
    /** start that harness's own settings screen (HARNESSES[].settings) instead of its CLI */
    settings: z.boolean().optional(),
    /** that screen is one agent's setup: it opens on that agent's account (its own folder) */
    agentId: z.string().max(64).optional(),
    /** the model sign-in that CLI uses */
    credential: RunCredential.optional(),
    /** a VM's agents run that harness on this device, signed in there: its name */
    harnessOn: z.string().max(120).optional(),
    /** the owner took the keyboard: the shell is this agent's own harness session for that thread, resumed */
    takeover: z.object({ agentId: z.string(), channelId: z.string(), threadId: z.string().nullable() }).optional(),
  }),
  z.object({ type: z.literal("term_resize"), termId: z.string(), cols: z.number().int().min(2).max(1000), rows: z.number().int().min(1).max(500) }),
  /** stop showing it; `end`: the pane was closed, so the shell stops too */
  z.object({ type: z.literal("term_close"), termId: z.string(), end: z.boolean().optional() }),
  /** look again for agents that already exist on this device */
  z.object({ type: z.literal("discover") }),
  /** check again what this device has: harnesses and their models, its screen and VM support, agents to import */
  z.object({ type: z.literal("refresh") }),
  /**
   * install a harness with the device's own recipe (npm, or a pinned official installer); answered
   * with a result. `credential`: the owner's model connection, for a harness that keeps its model in
   * its own config (Hermes), put there once it's installed unless the harness has one already
   */
  z.object({ type: z.literal("install_harness"), requestId: z.string(), harness: z.string().max(60), credential: RunCredential.optional() }),
  /** send everything about one discovered agent (its soul, instructions and notes), to import it */
  z.object({ type: z.literal("read_agent"), requestId: z.string(), key: z.string() }),
  /** update this device's copy of Bubble AI from GitHub and restart; answered with a result (UpdateResult) */
  z.object({ type: z.literal("update"), requestId: z.string() }),
  /** read the harnesses' own settings (all of them, or one); answered with a result (HarnessSettings[]) */
  z.object({ type: z.literal("harness_settings"), requestId: z.string(), harness: z.string().max(60).optional(), account: z.string().max(64).optional() }),
  /** change a harness's own settings; the device edits its config file and answers with a result (HarnessSettings) */
  z.object({ type: z.literal("harness_settings_change"), requestId: z.string(), harness: z.string().max(60), account: z.string().max(64).optional(), changes: z.array(HarnessSettingsChange).min(1).max(20) }),
  /** add, rename, remove or sign in a harness's accounts, or pick which one an agent uses; answered with a result */
  z.object({ type: z.literal("harness_account"), requestId: z.string(), harness: z.string().max(60), action: HarnessAccountOp }),
  /** send one of a harness's skills (its SKILL.md) to share it; answered with a result (HarnessSkillFile) */
  z.object({ type: z.literal("harness_skill"), requestId: z.string(), harness: z.string().max(60), account: z.string().max(64).optional(), id: z.string().max(300) }),
  /**
   * Sign in to a model provider with a harness on this device, in a scratch folder, so the hub can
   * keep the sign-in (models.ts). "start" answers with a result (ModelLogin); progress arrives as
   * model_login messages and the end as model_login_done. "input" types a pasted code into it.
   */
  z.object({ type: z.literal("model_login"), requestId: z.string(), op: z.enum(["start", "input", "cancel"]), loginId: z.string().max(64), provider: ModelProviderId.optional(), harness: z.enum(["claude-code", "codex", "hermes"]).optional(), text: z.string().max(2000).optional() }),
  /** report the harnesses (and their models) installed inside this VM; answered with a catalog message */
  z.object({ type: z.literal("computer_catalog"), computer: ComputerSpec }),
  /** the model connections this device may keep folders for; any other's sign-ins and keys are removed, here and in these VMs */
  z.object({ type: z.literal("connections_keep"), connectionIds: z.array(z.string()), computers: z.array(ComputerSpec) }),
  /** open a harness's config file in the device's own editor; answered with a result ({ path }) */
  z.object({ type: z.literal("harness_open_config"), requestId: z.string(), harness: z.string().max(60), account: z.string().max(64).optional() }),
  /**
   * First-run memory import: run this harness once, read-only, in the device owner's home folder,
   * with Bubble AI's memory prompt (the device builds it itself; the hub sends no prompt). Answered with
   * a result ({ answer }). `credential`: the person's own model connection for it, when they have one.
   */
  /**
   * "Use this sign-in": read the device's own Codex sign-in (~/.codex/auth.json) so the hub can keep
   * it as a connection. Answered with a result ({ secret, account, plan }) or an error.
   */
  z.object({ type: z.literal("signin_import"), requestId: z.string(), provider: z.literal("openai") }),
  /**
   * Connections that share this device's Codex sign-in, with the hub's copy of each. The device
   * writes the hub's copy back when it's newer, sends its own with shared_signin_renewed when that's
   * newer, and watches its sign-in for changes from then on. Sent on connect and after each change.
   */
  z.object({ type: z.literal("shared_signins"), signins: z.array(z.object({ connectionId: z.string().max(64), secret: ConnectionSecret })).max(5) }),
  /**
   * Open a live voice call through this device's Codex and its ChatGPT sign-in (or `credential`).
   * `sdp` is the caller's WebRTC offer; answered with a result ({ sdp }). The sound never comes
   * through here. Only sent to devices that say they can (capabilities.liveVoice).
   */
  z.object({
    type: z.literal("voice_start"),
    requestId: z.string(),
    voiceId: z.string().max(64),
    sdp: z.string().min(1).max(40_000),
    voice: z.enum(LIVE_VOICES),
    prompt: z.string().max(20_000),
    items: z.array(z.object({ role: z.enum(["user", "assistant", "developer"]), text: z.string().max(20_000) })).max(100),
    credential: RunCredential.optional(),
  }),
  /** on that call: say this out loud, or only let it know (`quiet`) */
  z.object({ type: z.literal("voice_say"), voiceId: z.string().max(64), text: z.string().min(1).max(4000), quiet: z.boolean().optional() }),
  z.object({ type: z.literal("voice_stop"), voiceId: z.string().max(64) }),
  z.object({ type: z.literal("memory_ask"), requestId: z.string(), harness: z.enum(["claude-code", "codex"]), credential: RunCredential.optional(), timeoutMs: z.number().int().positive().max(15 * 60_000).optional() }),
]);
export type HubToNode = z.infer<typeof HubToNode>;

/** browser -> hub, on the live connection after its token */
export const ClientSays = z.discriminatedUnion("type", [
  /** "<workId>.<key>": this connection is the one a shared Mac's steps come to (mac-work.ts) */
  z.object({ type: z.literal("mac_work"), work: z.string().max(300) }),
]);
export type ClientSays = z.infer<typeof ClientSays>;

/** hub -> browser clients */
export interface JoinRequestView {
  id: string;
  name: string;
  kind: "computer";
  platform: string;
  code: string;
  createdAt: string;
}

export type ClientEvent =
  | { type: "join_request"; request: JoinRequestView }
  | { type: "join_request_done"; id: string }
  /** `quiet`: nothing to notify anyone of (an agent's own session saying what it's already told them) */
  | { type: "message"; message: import("./types.ts").Message; quiet?: true }
  /** an edited message, or a deleted thread root kept for its replies */
  | { type: "message_updated"; message: import("./types.ts").Message }
  /** a deleted message, or a system notice that no longer applies (the "queued until its device reconnects" line once the run starts) */
  | { type: "message_removed"; messageId: string; channelId: string; threadId: string | null }
  | { type: "agent_status"; agentId: string; status: "online" | "busy" | "offline" }
  /** you read a channel on another screen: its unread count is 0 up to `lastReadAt` (sent only to you) */
  | { type: "read"; channelId: string; lastReadAt: string }
  /** someone took an agent's keyboard (its runs wait), or handed it back (userId null) */
  | { type: "keyboard"; agentId: string; userId: string | null }
  /**
   * An agent's run event. `threadId` is the thread it works in (null at the top of the channel) and
   * `threadPath` every thread above it, outermost first, so a parent thread can show who's working in its sub-threads.
   */
  | { type: "run_event"; runId: string; agentId: string; channelId: string; threadId?: string | null; threadPath?: string[]; event: AgentEvent }
  /**
   * What agents are working on now, said once to a page that has just connected: the rest it hears as run_event.
   * `last` is the step each is on, `text` what it has written so far. It's not sent as run_events, which mean
   * something happened just now (a call would count and speak the same step twice when it reconnects).
   */
  | { type: "running"; runs: { runId: string; agentId: string; channelId: string; threadId: string | null; threadPath: string[]; text: string; tools: string[]; last: { name: string; input: unknown } | null }[] }
  | { type: "reactions"; messageId: string; channelId: string; threadId: string | null; reactions: import("./types.ts").Reaction[] }
  | { type: "sections_changed" }
  | { type: "channels_changed" }
  | { type: "agents_changed" }
  /** an agent was let into (or out of) a workspace: who's visiting, and their names, changed */
  | { type: "grants_changed" }
  /** your own prefs changed on the hub (the sidebar's first pin, round 16); refetch GET /api/me */
  | { type: "prefs_changed" }
  | { type: "lead_changed" }
  | { type: "discussion"; discussion: import("./types.ts").Discussion }
  | { type: "computer"; computer: import("./computers.ts").Computer }
  | { type: "computer_removed"; computerId: string }
  /** what an agent has drawn on a computer's screen changed (sent to people who may use it); null: nothing any more */
  | { type: "computer_marks"; computerId: string; screen: string | null; marks: import("./computer-marks.ts").ComputerMarks | null }
  | { type: "approval"; approval: import("./types.ts").Approval }
  | { type: "routines_changed" }
  /** a taught task changed, or how its write-up or try is going (sent to whoever showed it and the owners); refetch GET /api/taught/:id */
  | { type: "taught_changed"; taskId: string }
  /** skills or connectors were added, changed, removed, given to agents, learned or used; refetch GET /api/skills (and /api/connectors) */
  | { type: "skills_changed" }
  | { type: "background_changed"; agentId: string }
  /** a watch on someone's app was added, changed or stopped; refetch GET /api/watches */
  | { type: "watches_changed" }
  /** an agent changed a setting or mod for someone, or someone undid one */
  | { type: "changes_changed" }
  /** your custom widgets changed (sent only to you); refetch GET /api/widgets/snapshot */
  | { type: "widgets_changed" }
  | { type: "tasks_changed" }
  /** a stepped team's request moved on (team-flow.ts) */
  | { type: "flows_changed"; channelId: string }
  /** notes were changed outside Bubble AI (Obsidian, a git pull or push) */
  | { type: "memory_changed" }
  /** an agent working with you on your Mac asks for its next step there; only the Mac app that started it answers (mac-work.ts) */
  | { type: "mac_request"; workId: string; requestId: string; request: import("./mac-work.ts").MacRequest }
  /**
   * To the connection that named that work: paused (the agent may no longer be sent their screen) or
   * ended (the agent was changed or moved by someone else, or from another window). `why` is for them.
   */
  | { type: "mac_work"; workId: string; state: "paused" | "ended"; why: string }
  /** a step (mac_request) still waiting there is no longer wanted: its request was stopped, or is over. Only that step goes */
  | { type: "mac_withdraw"; workId: string; requestId: string }
  /** a drive file or folder was added, changed, moved or removed; reload what you're showing */
  | { type: "drive_changed" }
  /** someone's model connections changed (added, removed, renamed, plan usage); refetch GET /api/model-connections */
  | { type: "model_connections_changed" }
  /** a model sign-in moved on (sent to the person who started it only) */
  | { type: "model_login"; login: ModelLogin }
  /** an owner switched optional features on or off (Settings → General → Mods) */
  | { type: "features"; features: import("./features.ts").Features }
  /** Apple mod settings, a Mac's permissions or the iPhone list changed: refetch GET /api/apple */
  | { type: "apple_changed" }
  /** a live voice call ended by itself (sent only to whoever is on it) */
  | { type: "voice_closed"; callId: string; error: string | null }
  /** the session list changed (sessions.ts); not sent to guests */
  | import("./sessions.ts").SessionEvent;

/** Terminal ids start with this, so a binary frame goes to the right place. */
export const TERM_PREFIX = "term_";

/**
 * Tunnel bytes travel as binary WebSocket frames: one byte with the tunnel id's length, the id,
 * then the payload. JSON messages stay text frames.
 */
export function tunnelFrame(tunnelId: string, payload: Uint8Array): Uint8Array {
  const id = new TextEncoder().encode(tunnelId);
  const out = new Uint8Array(1 + id.length + payload.length);
  out[0] = id.length;
  out.set(id, 1);
  out.set(payload, 1 + id.length);
  return out;
}

export function readTunnelFrame(frame: Uint8Array): { tunnelId: string; payload: Uint8Array } | null {
  if (frame.length < 1 || frame.length < 1 + frame[0]) return null;
  return { tunnelId: new TextDecoder().decode(frame.subarray(1, 1 + frame[0])), payload: frame.subarray(1 + frame[0]) };
}
