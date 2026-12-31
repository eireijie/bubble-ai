import { stepsProblem, type TeamRole, type TeamStep } from "./team-flow.ts";


export type Role = "owner" | "member" | "guest";
/** One of HARNESSES (harnesses.ts), or "acp:<name>" for an ACP agent a device declared. */
export type HarnessId = string;

/** Who did something: a human user or an agent. */
export type Actor = { kind: "user"; id: string } | { kind: "agent"; id: string };

export interface User {
  id: string;
  email: string;
  name: string;
  /** what agents call them ("Alex"); null = their name */
  preferredName: string | null;
  /** IANA time zone, e.g. "America/New_York"; agents see their local time, routines run in it */
  timezone: string | null;
  /** their picture: a hub file ("/api/files/<id>") in this workspace, or null for their initials; missing from older hubs */
  photo?: string | null;
  createdAt: string;
}

/** How Bubble AI behaves for one person, on every device they use. */
export interface UserPrefs {
  /** Enter sends (Shift+Enter for a new line), or ⌘/Ctrl+Enter sends */
  sendWith?: "enter" | "mod-enter";
  /** "auto" follows the language's usual clock */
  clock?: "auto" | "12h" | "24h";
  /** the tools an agent used for a reply: a collapsed line, open, or not shown */
  toolCalls?: "collapsed" | "expanded" | "hidden";
  /**
   * How much of Bubble AI to show. "simple" keeps advanced setup (teams, harness details, VM sizing,
   * tokens, raw files) behind "Advanced" disclosures or out of the way; "advanced" shows everything.
   * Chosen during onboarding; unset means advanced, so existing accounts see no change.
   */
  experience?: "simple" | "advanced";
  /** the desktop sidebar and phone list: pins and named sections, the same on every device */
  sidebar?: SidebarLayout;
  /** Show me around (Learn Bubble AI): which tour stops this person has seen, the same on every device */
  learn?: LearnProgress;
  /** the background every chat shows unless its agent has its own (AgentSettings.background) */
  background?: ChatBackground;
  /** which agents may be sent what's on this person's screen (hub screen-content.ts); unset = any */
  screenContent?: ScreenContent;
}

/**
 * Who may be sent what a person points at on their own screen, and live pictures of it:
 * any agent, any agent but saying so when its model isn't on their own computer, or only
 * agents whose model is.
 */
export const SCREEN_CONTENT = ["any", "prefer-local", "local-only"] as const;
export type ScreenContent = (typeof SCREEN_CONTENT)[number];

/** Progress through Show me around: stop ids seen, and whether the tour was ever started. */
export interface LearnProgress {
  seen: string[];
  started?: boolean;
}

/**
 * One person's sidebar (2026-11-25 "Bubble AI, bubbles"): up to 9 pinned agents or teams, their own
 * named sections (folded or not), what they hid and what they marked unread. Items are chat keys:
 * "a:<agentId>" for an agent, "c:<channelId>" for a team. Anything in no section is under "No section".
 */
export interface SidebarLayout {
  pins: string[];
  sections: { id: string; name: string; folded?: boolean; items: string[] }[];
  /** "No section" is folded */
  noneFolded?: boolean;
  hidden?: string[];
  unread?: string[];
}

/** The most pins a sidebar holds. */
export const MAX_PINS = 9;

/**
 * What a device does for agents, picked by its owner: run their computers (VMs), let agents that
 * run on it use its own screen, or neither (agents there run headless). Null until someone picks.
 */
export type DeviceRole = "vms" | "screen" | "headless";

/** How much an agent may do on its device. "full" also needs a yes at that device: for this agent (`fullAccess`) or for every one (`allowFullAccess`), in its own config. */
export type AccessLevel = "read-only" | "edit" | "full";

/** Per-agent knobs the owner can change. Instructions live on the agent; the soul lives in the vault. */
export interface AgentSettings {
  /** reasoning effort, e.g. "low" | "medium" | "high"; null = the harness default */
  effort?: string | null;
  /**
   * The harness's own permission mode, by its own id (Claude Code's "plan" or "acceptEdits", Codex's
   * "full-access", Gemini's "yolo"); null = the one its access level picks. Choosing one also sets
   * `access` to what that mode allows, so the device's full-access switch still applies.
   */
  mode?: string | null;
  /**
   * The agent's own values for its harness's settings (HarnessCatalog.options, by id), for its runs
   * only: the device's config file stays as it is. Unset ones are the harness's own.
   */
  harnessSettings?: Record<string, HarnessSettingValue> | null;
  /**
   * The model connection (models.ts) it runs on: a sign-in or API key kept on the hub and handed to
   * its device or VM with each run. Unset (or null) = the harness's own login where it runs, as before.
   */
  connectionId?: string | null;
  access?: AccessLevel;
  /** when true the agent can't rewrite its own SOUL.md */
  soulLocked?: boolean;
  /** use the model's faster (pricier) tier where the harness offers one */
  fast?: boolean;
  /**
   * Let its harness load the person's own plugins, MCP servers and computer-use helpers from their
   * own install on the device. Off unless set: they can work the screen and reach apps outside
   * Bubble AI's screen switch and approval cards.
   */
  ownPlugins?: boolean;
  /**
   * May this agent make sub-agents for its own work? `true`: yes, even if no agent made it (the depth
   * and workspace limits still apply); `false`: never (a lead may still create agents for its team);
   * unset or null: the workspace's Settings → Agents choice.
   */
  subAgents?: boolean | null;
  /** how its ghost looks; unset = a default derived from its handle */
  appearance?: import("./appearance.ts").GhostAppearance;
  /** Voice IDs per speech engine; unset voices are derived from the agent handle. */
  voice?: { device?: string; openai?: string; elevenlabs?: string; live?: string; bubble?: string };
  /** an owner chose to run it without a computer (it can't see or use a screen) */
  headless?: boolean;
  /**
   * Its harness runs directly on a person's device, so by default only that device's owner can
   * ask it for things. The device owner can open it up to everyone in the workspace.
   */
  anyoneCanAsk?: boolean;
  /**
   * Where its harness runs: inside its computer (a VM on its device; its shell, files and browser
   * all stay in there) or directly on the device. Unset means the device, as agents did before.
   */
  runIn?: "computer" | "device";
  /**
   * Its people's own computers it may use, by device id: "ask" asks the device's owner first, each
   * task; "tell" goes ahead and says so after. Only a device's owner sets its entry, and only for
   * work they asked for. Left out: it can't. A yes to "ask" moves it to "tell" (asked once per
   * device), unless the owner set it back to "ask" by hand (DeviceUse.decide).
   */
  useDevices?: Record<string, "ask" | "tell">;
  /**
   * What it may do on each of those, by device id: look at files, or change them too. Left out: what
   * its own access allows (as before levels per computer). Set by the device's owner.
   */
  deviceLevels?: Record<string, "read-only" | "edit">;
  /** made before any device could run the shared computer: it gets it once one can (set by the hub) */
  waitsForShared?: boolean;
  /** set to work on its own device ("My computer"): never moved onto the shared computer on its own */
  noShared?: boolean;
  /** made before any device was connected: it gets the first one its maker can use (set by the hub) */
  waitsForDevice?: boolean;
  /** its job title, e.g. "Engineer" or "Researcher"; the lead hands work out by it */
  role?: string;
  /** what the role means for how it works: what it owns, what to send its way */
  roleNotes?: string;
  /**
   * Whose messages wake it: only its creator ("me"; the organization's owners when it has no
   * creator), anyone in the organization, or the people in `respondPeople` (plus its creator).
   * Unset means anyone, as agents did before this existed; new agents start at "me".
   */
  respondTo?: "me" | "anyone" | "people";
  /** user ids it answers when respondTo is "people" */
  respondPeople?: string[];
  /** the person who made it (set by the hub when it's created; older agents don't have one) */
  createdBy?: string;
  /** the agent that made it, when a lead or another agent created it (Settings → Agents allows that) */
  parentAgentId?: string;
  /** how many agents up the chain it was made: 1 = by a lead, 2 = a sub-agent of that one, … */
  madeDepth?: number;
  /**
   * What a person raised on an agent an agent made: "access", "shared" (the shared computer),
   * "subAgents", "soulLocked" (it may rewrite its personality), a device's id, or "app:mode" and
   * "app:<setting>" for what was chosen for its app. Its maker being changed later leaves those alone (set by the hub).
   */
  raisedByPerson?: string[];
  /** its first chat with the person it works for: the hello Bubble AI wrote for it, then a few questions (hub greeting.ts) */
  setup?: AgentSetup;
  /** its chat's own background; unset = each person's default (UserPrefs.background) */
  background?: ChatBackground;
}

/**
 * A chat background (wallpaper): none, one #rrggbb colour, or a photo uploaded through the usual
 * file upload (`/api/files/<id>`, an image in the same organization).
 */
export type ChatBackground = { kind: "none" } | { kind: "color"; color: string } | { kind: "photo"; url: string };

/** A new agent's setup chat, in order: what they want, the role it offers, the accounts, what's signed in there, check-ins, what to ask about first, how to talk. */
export const SETUP_STEPS = ["goal", "role", "accounts", "signins", "checkins", "boundaries", "style"] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];

/** A new agent getting to know the person it works for, in their DM (hub greeting.ts). */
export interface AgentSetup {
  userId: string;
  channelId: string;
  startedAt: string;
  /** the hello Bubble AI wrote for it */
  greetingId?: string;
  /** A real model wrote the greeting; a scripted welcome never proves readiness. */
  greetingVerified?: boolean;
  greetingRoute?: string;
  /** what the person wrote during setup, in order */
  replies: string[];
  /** each step the agent finished (setup_step), with a one-line summary */
  steps: Partial<Record<SetupStep, string>>;
  /** the accounts the person named */
  accounts?: string[];
  /** what its hello read from their apps just before (hub glance.ts): each app, and words the UI can underline */
  read?: { app: string; terms: string[] }[];
  /** what the person picked on Make it yours, sent as their first message (hub setup-picks.ts); answered once the agent replied */
  picks?: { messageId: string; goals: string[]; answered?: boolean; /** set up from a Mac: the agent may suggest its Apple apps too */ mac?: boolean; /** answered by Bubble AI's backup list, not the agent: sending it again is allowed */ backup?: boolean };
  done: boolean;
}

/**
 * Who takes a task nobody assigned: the workspace's lead. `leadId` is what an owner picked (null =
 * not picked); `lead` is who actually gets the work, which falls back to a team's lead.
 */
export interface LeadStatus {
  leadId: string | null;
  lead: string | null;
}

/** A model a device's harness can run, as reported by that device. */
export interface ModelOption {
  id: string;
  label: string;
  description?: string;
  efforts?: string[];
  defaultEffort?: string;
  /** usable context window in tokens */
  contextWindow?: number;
  /** a faster tier this model offers, e.g. "1.5x speed, increased usage" */
  fast?: { description?: string };
  /** whether it sees pictures, only where its own list says so; unset = not known */
  images?: boolean;
}

/** How an app at a web address (a remote MCP server) is spoken to. */
export type WebAppKind = "http" | "sse";

export interface HarnessCatalog {
  harness: string;
  version: string | null;
  models: ModelOption[];
  /** effort levels the harness accepts when a model doesn't list its own */
  efforts: string[];
  /** whether each of its accounts is signed in where it runs (account id → true, false, or null when it can't tell) */
  accounts?: Record<string, boolean | null>;
  /** agents that use an account other than the default one (agent id → account id) */
  agentAccounts?: Record<string, string>;
  /** what the harness uses when the agent doesn't pick (from the device's harness config) */
  defaultModel?: string;
  defaultEffort?: string;
  /** what can follow a "/" in chat for this harness on this device */
  commands?: CommandOption[];
  /** its own permission modes, as it names them; missing when it has none Bubble AI can pick */
  modes?: HarnessMode[];
  /** the mode it starts in when the agent doesn't pick one */
  defaultMode?: string;
  /** its other settings an agent can have its own value for */
  options?: HarnessOption[];
  /** the kinds of apps at a web address it's given, for one that speaks ACP; missing when it gets none */
  webApps?: WebAppKind[];
}

/** One of a harness's own permission modes. */
export interface HarnessMode {
  /** the harness's own id ("plan", "acceptEdits", "yolo") */
  id: string;
  label: string;
  description?: string;
  /** what Bubble AI counts it as: the device's full-access switch and device tools go by this */
  access: AccessLevel;
}

export type HarnessSettingValue = string | number | boolean;

/** One of a harness's own settings ("Output style", "Web search", "Verbosity"). */
export interface HarnessOption {
  /** its key in the harness's config ("outputStyle", "model_verbosity"), or an ACP config option id */
  id: string;
  label: string;
  description?: string;
  type: "bool" | "enum" | "string" | "number";
  /** for "enum": the values it takes */
  choices?: { value: string; label?: string }[];
  /** what it is when the agent doesn't set it, where known */
  default?: HarnessSettingValue;
}

/**
 * Something a person can run with "/" for an agent: one of its harness's own commands, or a skill.
 * "raw" ones go to the harness exactly as typed ("/compact"); "prompt" ones (a skill the harness
 * can't run by name) become a request to use that skill.
 */
export interface CommandOption {
  name: string;
  description?: string;
  /** what goes after it, e.g. "topic" */
  hint?: string;
  kind: "command" | "skill";
  via: "raw" | "prompt";
  /** the harness ships it (not a file the person added) */
  builtIn?: boolean;
}

/** The latest usage report for an agent in one conversation. */
export interface ContextUsage {
  model?: string;
  effort?: string | null;
  contextUsed?: number;
  contextWindow?: number;
  /** tokens the whole run used, where the harness reports it */
  inputTokens?: number;
  outputTokens?: number;
  /** the part of `inputTokens` served from the harness's cache */
  cachedInputTokens?: number;
  /** how much of the subscription's limit was used, where the harness reports it */
  plan?: import("./models.ts").PlanUsage;
  /** the harness and model connection the run used (null: the device's own login); missing on older runs */
  harness?: string;
  connectionId?: string | null;
  at: string;
}

export interface Agent {
  id: string;
  workspaceId: string;
  handle: string; // used in @mentions, unique per workspace
  name: string;
  harness: HarnessId;
  model: string | null;
  /** the device its harness runs on */
  nodeId: string | null;
  /** the computer it sees and uses (computers.ts); null = headless */
  computerId: string | null;
  settings: AgentSettings;
  status: "online" | "busy" | "offline";
  /**
   * Set (by the hub, on agents it sends) when its harness is known not to be signed in where it
   * runs, so it can't answer until someone signs in there: missing or null when it is, or when
   * nobody can tell yet.
   */
  signIn?: AgentSignIn | null;
  /** Set (by the hub, on agents it sends) where its AI app says which apps at a web address it takes (HarnessCatalog.webApps). */
  webApps?: WebAppKind[];
  createdAt: string;
}

/** Where an agent's harness needs signing in before it can answer. */
export interface AgentSignIn {
  harness: string;
  /** the device, or the agent's own computer (a VM), its harness runs on: its name */
  where: string;
  /** the device it runs on, or the device the VM is on */
  nodeId: string;
  /** set when it runs inside its own computer (a VM): sign-in happens on that computer's screen */
  computerId: string | null;
  /** the harness account it uses on the device ("default" unless picked) */
  account: string;
}

export interface Channel {
  id: string;
  workspaceId: string;
  name: string;
  kind: "channel" | "dm";
  topic: string;
  /** sidebar section; null = the default "Channels" group */
  sectionId: string | null;
  /** only its members (and the workspace owner) can see a private channel */
  private: boolean;
  /** set while archived: read-only, out of the sidebar, can be brought back */
  archivedAt: string | null;
  settings: ChannelSettings;
  createdAt: string;
}

/** How agents behave in one channel. */
export interface ChannelSettings {
  /** the agent that answers messages nobody @mentions; null = only @mentioned agents answer */
  defaultAgentId: string | null;
  /** agents answer a top-level message in a thread under it, keeping the channel tidy */
  replyInThread: boolean;
  /** standing notes every agent reads when it works here ("use the web repo", "keep replies short") */
  instructions: string;
  /** the channel's agent team, drawn as a flow chart; null = no team (the older rules above apply) */
  team: ChannelTeam | null;
  /** the image chosen as the team's icon (a file shared in this channel); unset = its first two agents' ghosts */
  iconFileId?: string | null;
}

/**
 * A channel's agent team. Leads read every new message in the channel; when there's more than one
 * they talk it over and agree on a plan before handing out work. An arrow means "hands work to".
 */
export interface ChannelTeam {
  nodes: ChannelTeamNode[];
  edges: { from: string; to: string }[];
  /** a memory folder the whole team reads and writes, e.g. teams/web; missing or "" = none */
  folder?: string;
  /** git repository the team codes in (URL or a path on the agents' device); missing or null = none */
  repo?: string | null;
  /** the branch its work merges into; "main" when missing */
  baseBranch?: string;
  /** an agent outside the team that it reports to (its boss), who can see and steer its work */
  reportsTo?: string | null;
  /**
   * Roles and the steps they take (team-flow.ts). With these the team runs step by step and
   * `nodes`/`edges` are kept in step with them for older apps.
   */
  roles?: TeamRole[];
  steps?: TeamStep[];
}

export interface ChannelTeamNode {
  agentId: string;
  lead: boolean;
  /** where it sits on the flow chart */
  x: number;
  y: number;
  /** its role on this team, e.g. "Reviewer", and what that role means for how it works */
  role?: string;
  roleNotes?: string;
}

export const DEFAULT_CHANNEL_SETTINGS: ChannelSettings = { defaultAgentId: null, replyInThread: false, instructions: "", team: null };

/** What's wrong with a team's chart, in plain words, or null when it's fine. */
export function teamProblem(team: ChannelTeam): string | null {
  const steps = stepsProblem(team);
  if (steps) return steps;
  if (!team.nodes.length) return "Add at least one agent to the team.";
  if (!team.nodes.some((n) => n.lead)) return "Make at least one agent a lead.";
  const ids = new Set(team.nodes.map((n) => n.agentId));
  if (ids.size !== team.nodes.length) return "An agent is on the chart twice.";
  for (const e of team.edges) {
    if (!ids.has(e.from) || !ids.has(e.to)) return "An arrow points at an agent that isn't on the chart.";
    if (e.from === e.to) return "An agent can't hand work to itself.";
  }
  const lead = new Set(team.nodes.filter((n) => n.lead).map((n) => n.agentId));
  if (team.edges.some((e) => lead.has(e.to))) return "Leads hear every message already; arrows can't point at a lead.";
  // every agent that isn't a lead gets work from someone
  if (team.nodes.some((n) => !n.lead && !team.edges.some((e) => e.to === n.agentId))) return "Connect every agent that isn't a lead to whoever hands it work.";
  // and no loops
  const next = (id: string) => team.edges.filter((e) => e.from === id).map((e) => e.to);
  const seen = new Set<string>();
  const walk = (id: string, path: Set<string>): boolean => {
    if (path.has(id)) return true;
    if (seen.has(id)) return false;
    seen.add(id);
    path.add(id);
    const loop = next(id).some((n) => walk(n, path));
    path.delete(id);
    return loop;
  };
  if (team.nodes.some((n) => walk(n.agentId, new Set()))) return "The arrows go round in a loop.";
  if (team.reportsTo && ids.has(team.reportsTo)) return "The team can't report to an agent on it.";
  return null;
}

/** One person's own setting for a channel: how loud it is. */
export type ChannelNotify = "all" | "default" | "mute";

/** A sidebar group of channels, shared by the whole workspace. */
export interface Section {
  id: string;
  name: string;
  emoji: string;
  position: number;
}

/** Everyone who reacted with one emoji. Viewer-independent so it can be broadcast as is. */
export interface Reaction {
  emoji: string;
  actors: Actor[];
}

/** The quick reactions on top of a message's menu, in order. */
export const TAPBACKS = ["❤️", "👍", "👎", "😂", "‼️", "❓"] as const;

/** The message a reply quotes, as it reads now. Filled in by the hub when messages are sent out. */
export interface ReplyQuote {
  id: string;
  author: Actor;
  /** the start of its text (or the file it carried); empty when it was deleted */
  snippet: string;
  deleted?: boolean;
  /** when it was written, and the chat it's in (top-level messages): a quote from an earlier chat shows its date */
  createdAt?: string;
  conversationId?: string;
}

export interface Message {
  id: string;
  channelId: string;
  threadId: string | null;
  author: Actor;
  body: string;
  /** structured parts such as tool calls; free-form for forward compatibility */
  parts: MessagePart[];
  hop: number; // how many agent-to-agent hops led to this message (loop guard)
  reactions?: Reaction[];
  /** set when this message replies to another one in the same channel: a quote, not a thread */
  replyToId?: string;
  replyTo?: ReplyQuote;
  /**
   * The chat it's part of, at the top of a DM or team (see CONVERSATION_GAP_MS): the id of the
   * chat's first message. Thread messages have none.
   */
  conversationId?: string;
  /** an earlier chat this message brings back (a reply into it, a check-back on it): its id and when it started */
  context?: { conversationId: string; at: string };
  createdAt: string;
  /** set when its author changed the text */
  editedAt?: string;
  /** set when it was deleted but kept so its thread's replies stay reachable; body and parts are empty */
  deletedAt?: string;
}

export type MessagePart =
  | { type: "tool_call"; name: string; input: unknown; output?: unknown }
  | { type: "file"; fileId: string; name: string }
  /** what the person pointed at on a screen with this message (Point and Chat). Its pictures are file parts too, so apps that don't know picks still show them */
  | { type: "screen"; picks: import("./screen.ts").ScreenPick[]; /** whose own screen it shows, in a message someone else wrote: an agent that took their request on in work of its own. Only the hub sets it */ screenOf?: string }
  /** a line from Bubble AI; `link` is one place in the app it points to, an address inside the app ("#/settings/usage") */
  | { type: "status"; text: string; link?: { label: string; href: string }; /** the computer a person just stopped holding: the agent this line wakes goes on there */ freed?: string }
  /** the run this message reports failed: what the person can do next. retry when asking again makes sense; fix when something must be signed in first */
  | {
      type: "run_failed";
      runId: string;
      retry: boolean;
      fix?: "signin" | "computer" | "connection" | "install" | "device";
      /** why, as a code (runFailureReason in harnesses.ts), and as one short plain line */
      reason?: import("./harnesses.ts").RunFailureReason;
      why?: string;
      /** for fix "install": the harness to install and the device it goes on */
      harness?: string;
      nodeId?: string;
    }
  /** a quiet line from Bubble AI, e.g. "Round 2 of 3" */
  | { type: "notice"; text: string }
  /** this message is the summary a /compact asked for: it seeds the next conversation, and clients show it collapsed, not as a normal message */
  | { type: "summary" }
  /** the agent saved a new skill during this reply, or followed one */
  | { type: "skill"; action: "learned" | "used"; skillId: string; slug: string }
  /** this message starts a discussion; its thread is where it happens */
  | { type: "discussion"; discussionId: string }
  /** an agent's computer: a live view, and what it asked a person to do there ("Sign in to Zendesk") */
  | { type: "computer"; computerId: string; request?: string }
  /** an agent wants a person's OK before it does something */
  | { type: "approval"; approvalId: string }
  /** a routine was changed or run */
  | { type: "routine"; routineId: string }
  /** a person showed the agent how to do something (Teach a task); it saves the steps as a skill. `recordingPath` is the note with what they did */
  | { type: "lesson"; name: string; recordingPath: string }
  /**
   * A taught task (taught.ts): the agent is asked to write up its plan, or to try it. `screenOf`: the
   * person whose own screen the request shows it (a recording made on their computer), so it goes only
   * to a model they allow. Apps that don't know it show the words.
   */
  | { type: "taught"; taskId: string; name: string; what: "plan" | "try"; tryId?: string; screenOf?: string }
  /** this message hands out a task: people see a task card; the assignee gets its id and how to report back */
  | { type: "task"; taskId: string }
  /** an agent's answer to /context: how full its conversation is */
  | { type: "context"; usage: ContextUsage | null }
  /** an agent changed a setting or a mod for the person it works for; they see what changed and can undo it */
  | { type: "change"; changeId: string }
  /** something the agent will come back to, shown under its reply ("Check the build · 4:35 PM"); kept up to date */
  | { type: "followup"; followupId: string; label: string; dueAt: string; waitingOn: "agent" | "person"; status: "pending" | "done" | "cancelled" }
  /** the agent came back to something on its own; `replies` are quick answers the person can tap */
  | { type: "checkback"; replies: string[] }
  /** the agent finished what this chat was about */
  | { type: "wrapup"; did: string; saved: string; next: string }
  /** the agent dropped what this chat was about after the person didn't answer */
  | { type: "closed" }
  /** apps the agent suggests connecting, each with a one-tap Connect (catalog ids; `why` is its one line on each) */
  | { type: "connect"; apps: ConnectSuggestion[] }
  /** what an agent read through the Apple mod during this reply ("Read your last 5 texts with Sam") */
  | import("./apple.ts").AppleReadPart;

/** One app an agent suggests connecting (the "connect" message part). */
export interface ConnectSuggestion {
  /** a catalog id (CONNECTOR_CATALOG) */
  id: string;
  name: string;
  why: string;
  /** always recommended (Composio): shown with a "Recommended" mark */
  recommended?: boolean;
  /** an app reached through Composio ("composio:metaads"): connected by picking it inside Composio */
  via?: "composio";
}

/** An agent asking a person's OK before it acts ("Send these 3 intros?"). */
export interface Approval {
  id: string;
  workspaceId: string;
  agentId: string;
  channelId: string;
  threadId: string | null;
  /** what it wants to do, in one line */
  summary: string;
  /** the draft, list or reasoning behind it */
  details: string;
  status: "pending" | "approved" | "denied";
  decidedBy: string | null;
  note: string;
  createdAt: string;
  decidedAt: string | null;
  /** set when the agent is asking to use a login from the password manager: only whoever connected it can decide */
  login?: import("./logins.ts").LoginRequest | null;
  /** set when it's an ask-me step of a team's flow: deciding it moves that request on */
  flow?: { flowId: string; stepId: string } | null;
  /** set when an agent asks to add, replace or delete a file on a storage (the Storage mod) */
  storage?: import("./storage.ts").StorageRequest | null;
  /** set when an agent asks to send a text or change an event or reminder (the Apple mod) */
  apple?: import("./apple.ts").AppleRequest | null;
  /** set when an agent asks to use a person's own computer for a task ("Use my computers", ask first) */
  device?: DeviceUseRequest | null;
  /** set when an agent asks for full access to the computer it runs on: no is said anywhere, yes only at that computer */
  fullAccess?: FullAccessRequest | null;
  /** set when an agent asks to turn on mods that widen its reach: an owner decides, and a yes turns them on */
  mods?: { mods: Partial<Record<import("./features.ts").FeatureKey, boolean>>; requestedBy: string } | null;
  /** set when an agent asks to move this chat to another device (its harness runs there from then on) */
  move?: ChatMoveRequest | null;
  /** set when an agent asks to add or update a community mod it wrote: an owner decides */
  mod?: import("./mods.ts").ModProposal | null;
  /**
   * set when a taught task is to run on a schedule and nobody has looked this version over: a yes from
   * whoever showed it (or an owner) turns the routine on with that version (`version` 0: never saved)
   */
  taught?: { taskId: string; routineId: string; version: number } | null;
  /** set when an agent asks to report a problem to Bubble AI's developer: `details` is all of what a yes sends */
  report?: { title: string } | null;
}

/** An agent asking to run this chat on another device; only that device's owner answers. */
export interface ChatMoveRequest {
  nodeId: string;
  deviceName: string;
  ownerId: string;
  /** what's happened in the chat so far, for the fresh session there */
  handoff: string;
}

/**
 * An agent asking for full access (any file, any command) to the computer it runs on. The hub can't
 * give it: the yes is a click in Bubble AI's own window at that computer, which tells the hub after.
 */
export interface FullAccessRequest {
  nodeId: string;
  deviceName: string;
  /** whose computer it is: only they can answer */
  ownerId: string;
  /** Node's platform name, for "this Mac" */
  platform: string | null;
  /** nobody sits at it (a cloud server's own container), or full access is already on there for every agent: its owner's yes counts from anywhere */
  anywhere?: boolean;
  /** once there was a yes: for the job it asked for, or until it's turned off */
  until?: "job" | "off";
}

/** An agent asking to use someone's own computer for the task at hand. */
export interface DeviceUseRequest {
  nodeId: string;
  deviceName: string;
  /** whose device it is: only they can answer */
  ownerId: string;
  /** the device's screen opens with a code picked there: the answer comes with it */
  code: "pin" | "password" | null;
  /**
   * Not using the device in general but one step on it, built by the hub from the agent's call: a
   * yes runs exactly this once (nothing else, and not again). `paths`: what a delete removes.
   */
  step?: { action: "fs_delete"; paths: string[]; runId?: string | null } | null;
}

/**
 * Something an agent knows how to do again: steps in a memory note (often learned by watching a
 * person do it once), optionally on a schedule.
 */
export interface Routine {
  id: string;
  workspaceId: string;
  agentId: string;
  name: string;
  /** the steps, in the agent's memory folder */
  notePath: string;
  /** five-field cron in `timezone`; null = only when someone runs it */
  schedule: string | null;
  timezone: string;
  /** where runs are posted; null = a DM with whoever made it */
  channelId: string | null;
  enabled: boolean;
  /** "ready". Older hubs made taught routines "learning" until the agent saved steps; teaching now saves a skill, and those are migrated */
  status: "learning" | "ready";
  createdBy: Actor;
  /** when it was last asked to run (by a person or the schedule); the run may still be queued */
  lastRunAt: string | null;
  /** when a run it asked for last finished with a result; null until one has */
  lastCompletedAt: string | null;
  createdAt: string;
  /** set when it does a taught task (taught.ts) */
  taughtId?: string | null;
  /** the version of it a person looked over, which is what runs; null: nobody has, so it can't run on its own */
  taughtVersion?: number | null;
  /** what fills the task's blanks each time, where its usual values aren't enough */
  taughtInputs?: Record<string, string>;
}

/**
 * An agent working in the background for one person: it wakes on its own, looks at what it can
 * reach (connected apps, memory, tasks, conversations) and messages them only when something
 * needs them. It decides when to look again; `everyMinutes` is the pace when it doesn't say.
 */
export interface BackgroundWork {
  agentId: string;
  userId: string;
  enabled: boolean;
  everyMinutes: number;
  /** what the person most wants watched, in their words; empty = everything it can reach */
  focus: string;
  /** quiet hours in the person's timezone ("HH:MM"); no regular checks, and messages only if urgent */
  quietStart: string;
  quietEnd: string;
  nextAt: string | null;
  /** why the agent picked `nextAt` */
  nextReason: string;
  lastAt: string | null;
  /** the agent's note to itself from its last check */
  lastNote: string;
  /** a check is running or waiting for the device right now */
  checking: boolean;
  /** the model for checks (from the device's catalog); null = the agent's own */
  model: string | null;
  /** reasoning effort for checks; null = the harness default (or the agent's, when the model isn't changed) */
  effort: string | null;
  /** most regular checks a day on the person's clock; null = no limit */
  dailyCap: number | null;
  /** tokens a day its unattended work (checks, sorting changes, memory passes) may use for this person; null = Bubble AI's default */
  dailyTokens?: number | null;
  /** the agent picked `nextAt` itself (next_check), so that look happens even when Bubble AI sees nothing to look at */
  nextPicked?: boolean;
  /** when it first looked around successfully (its computer included); null = it still owes that look */
  lookedAt?: string | null;
  /** checks in a row that found nothing to say: each one doubles the wait, up to a day */
  quietStreak: number;
  /** someone set it on or off; false while it's Bubble AI's own default (it turns on by itself once an app is connected) */
  chosen?: boolean;
}

/** How much of a person's AI usage background checks may use each day, across all their agents. */
export interface Allowance {
  /** tokens a day; null = no limit */
  dailyTokens: number | null;
  /** used since midnight on the person's clock, across every agent */
  todayTokens: number;
  /** some checks didn't say what they used, so part of `todayTokens` is a guess */
  estimated: boolean;
  /** used, per agent, biggest first */
  agents: { agentId: string; tokens: number; checks: number }[];
}

/** A setting or mod an agent changed for someone, kept so they can see it and undo it. */
export interface Change {
  id: string;
  /** the person it was changed for */
  userId: string;
  /** the agent that changed it */
  agentId: string;
  /** one line per thing that changed, e.g. "Checks: every 30 min → every 2 hours" */
  lines: string[];
  createdAt: string;
  undoneAt: string | null;
}

/** What background checks used, from the token counts harnesses report. Null = no check reported any. */
export interface BackgroundUsage {
  /** tokens in the latest finished check */
  lastTokens: number | null;
  /** since midnight on the person's clock */
  todayTokens: number | null;
  /** over the last 7 days */
  weekTokens: number | null;
  /** checks started today, of any kind */
  checksToday: number;
  /** the daily cap is used up, so regular checks wait for tomorrow */
  capReached: boolean;
}

/** Something a background check can look at: an app the agent is connected to, its computer, or a memory folder. */
export interface BackgroundSource {
  kind: "app" | "computer" | "memory";
  name: string;
  detail: string;
}

/** Something an agent said it would come back to at a set time ("8am tomorrow: remind Sam about the essay"). */
export interface Followup {
  id: string;
  agentId: string;
  /** the person it's for */
  userId: string | null;
  dueAt: string;
  note: string;
  status: "pending" | "done" | "cancelled";
  createdAt: string;
  /** what the person sees under the agent's reply, 2–5 words ("Check the build"); null = not shown */
  label: string | null;
  /** who owes the next step: the agent ("I'll check the build") or the person ("I'll send it tonight") */
  waitingOn: "agent" | "person";
  /** when it only matters if something hasn't happened yet ("only if it hasn't gone out") */
  condition: string;
  /** "checkback" = Bubble AI set it because a chat stopped while waiting on the person; never shown as a pill */
  kind: "followup" | "checkback";
  /** the chat it came from, and the reply that shows it */
  channelId: string | null;
  messageId: string | null;
}

/**
 * Where a DM with an agent stands, as the agent last said with chat_status. "waiting" = on the
 * person (an answer, a next step); "working" = on the agent; "done" = finished; "closed" = dropped
 * after the person didn't answer its check-backs.
 */
export interface ChatLoop {
  channelId: string;
  agentId: string;
  userId: string;
  status: "open" | "waiting" | "done" | "closed";
  /** what's open, in the person's terms ("send Sam the deck") */
  summary: string;
  /** check-backs sent since the person last wrote */
  nudges: number;
  updatedAt: string;
}

/** A line of a chat's wrap-up card: what got done, what was saved, what's next. */
export interface WrapUp {
  did: string;
  saved: string;
  next: string;
}

/** A web page element, as a person would point at it: "the Export button on reports.example.com". */
export interface PageElement {
  /** the page's address; "" in an app that isn't a browser */
  url: string;
  /** the app it's in, when that isn't the browser */
  app?: string;
  title?: string;
  /** button, link, textbox, checkbox… */
  role: string;
  /** its visible text or label */
  name: string;
  /** a CSS selector when it has a stable one (id, name, data-testid) */
  selector?: string;
  /** where it is, in the screen's own pixels (older devices don't say) */
  rect?: { x: number; y: number; width: number; height: number };
  /** what a field holds; never a password's */
  value?: string;
  /** what it sits in, outermost first */
  path?: string[];
  /** what can be done to it: press, edit, open */
  can?: string[];
  /** a password box: its value is never read, and it can't be pointed at */
  secret?: boolean;
}

/** One thing a person did while teaching an agent a task. Coordinates are in the screenshot's pixels. */
export interface RecordedStep {
  /** ms since the recording started */
  at: number;
  kind: "click" | "double_click" | "right_click" | "drag" | "scroll" | "type" | "key" | "note";
  x?: number;
  y?: number;
  toX?: number;
  toY?: number;
  text?: string;
  keys?: string;
  direction?: "up" | "down" | "left" | "right";
  /** a screenshot right before this step (an uploaded file) */
  imageFileId?: string;
  /** what was clicked, or the box typed in, when it was in a web page */
  element?: PageElement;
  /** type: it went in a password, code or card box, so `text` isn't here */
  secret?: boolean;
}

/**
 * Agents talking something through before doing it: every participant answers on its own in
 * round 1, then they respond to each other, then the moderator writes the decision and hands out tasks.
 */
export interface Discussion {
  id: string;
  workspaceId: string;
  channelId: string;
  /** the message that started it; the discussion happens in its thread */
  threadId: string;
  /** no longer set: a discussion's team is its channel's */
  teamId: string | null;
  topic: string;
  goal: string;
  participants: string[];
  moderatorId: string;
  rounds: number;
  /** 0 before it starts; rounds + 1 while the moderator writes the decision */
  round: number;
  status: "running" | "summarizing" | "done" | "cancelled";
  decisionPath: string | null;
  startedBy: Actor;
  /** the person it's for (who started it, or who asked the agent that did) */
  requestedBy?: string | null;
  /** "plan": a channel's leads agreeing on a plan for a request before they hand out the work */
  kind?: "plan" | null;
  createdAt: string;
  updatedAt: string;
}
