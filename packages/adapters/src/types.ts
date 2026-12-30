import type { LockedTo } from "./write-lock.ts";
import type { AccessLevel, AgentEvent, CommandOption, ConnectionKind, ConnectorSpec, HarnessCatalog, HarnessSettingValue, ModelProvider } from "@bubble-ai/core";

/** How a harness reaches the Bubble AI MCP server (memory, chat, tasks tools). */
export interface McpServerSpec {
  command: string;
  args: string[];
  env: Record<string, string>;
}

/** A file a run needs next to it (an MCP config with tokens in it, say): on disk here, and copied along by a launcher that runs the command somewhere else. */
export interface LaunchFile {
  /** where the adapter wrote it; the args refer to it by this path */
  path: string;
  content: string;
}

/** How a harness process starts: what to run, where, with which environment. */
export interface Launch {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  files?: LaunchFile[];
}

/** A picture the model sees with the message, already small enough to send. */
export interface RunPicture {
  fileId: string;
  name: string;
  mime: string;
  /** base64 */
  data: string;
}

export interface RunInput {
  prompt: string;
  /**
   * Pictures its person pointed at or attached. An adapter puts them in the turn itself where its
   * harness takes them (pictures.ts); `prompt` names each one as a file to open, for the rest.
   */
  images?: RunPicture[];
  /**
   * Bubble AI's standing instructions for the agent (who it is, how to use Bubble). Only for adapters
   * with `systemPrompt: true`, which put it in the harness's own system instructions; for the rest
   * the device puts it at the top of `prompt` instead.
   */
  system?: string | null;
  /**
   * The whole of it (instructions, the conversation so far, the message), for when `sessionId` turns
   * out to be gone and the harness starts a new session instead.
   */
  fromStart?: string;
  cwd: string;
  model?: string | null;
  /** Harness session to continue, if this conversation ran before. */
  sessionId?: string | null;
  mcp?: McpServerSpec;
  /** the agent's computer's browser, as MCP tools that work on page elements (Playwright MCP) */
  browser?: McpServerSpec;
  /** connectors the agent's owner gave it: more MCP servers (and secrets, which arrive in `env`) */
  connectors?: ConnectorSpec[];
  /**
   * Start the harness somewhere else, e.g. inside the agent's VM: gets the command as the adapter
   * would run it here (with the files it needs) and returns what to actually run.
   */
  launch?: (l: Launch) => Launch | Promise<Launch>;
  env?: Record<string, string>;
  signal?: AbortSignal;
  /**
   * Called by an adapter whose app takes more words while it works, once the run is under way, with
   * how to send them (resolves false when the app wouldn't take them).
   */
  onSteerable?: (steer: (text: string) => Promise<boolean>) => void;
  /**
   * Called whenever the app says anything, also what isn't shown, and with how many of its tools and
   * sub-agents are at work when that's known: the device tells one that's busy without a word (a build,
   * a download) from one that got stuck.
   */
  heard?: (going?: number) => void;
  /** reasoning effort; null/undefined = harness default */
  effort?: string | null;
  /** what the agent may do on this device; defaults to "edit" */
  access?: AccessLevel;
  /**
   * The harness's own permission mode the agent picked (HarnessCatalog.modes), or null for the one
   * `access` picks. The device has already dropped one that counts as more than `access`.
   */
  mode?: string | null;
  /**
   * The agent's own values for its harness's settings (HarnessCatalog.options). Each adapter applies
   * only the settings it lists, so nothing else in the harness's config can be set this way.
   */
  harnessSettings?: Record<string, HarnessSettingValue> | null;
  /**
   * At "edit": folders besides `cwd` the harness's own tools may change (the ones the person named
   * on this device, and its package cache). Everything else stays read-only to them, while the
   * network is open; the person's other files go through Bubble AI's device tools, which ask first.
   */
  folders?: string[];
  /**
   * Hold the app to these folders with the operating system (write-lock.ts), for one that doesn't keep
   * itself to them: set by the device for anything less than full access. Not for a VM, which is its own limit.
   */
  lock?: LockedTo;
  /** use the faster tier, where the harness and model offer one */
  fast?: boolean;
  /**
   * Let the harness load the person's own plugins, MCP servers and computer-use helpers.
   * Anything but `true` keeps them out: only Bubble AI's own tools and the run's connectors load.
   */
  ownPlugins?: boolean;
  /**
   * Let the harness read the person's own memory as it would on its own: their user-level
   * instructions (~/.claude/CLAUDE.md) and its saved memories. Only for the one-off memory import.
   */
  ownMemory?: boolean;
  /** Harness-specific extras from the device's config. */
  options?: Record<string, string>;
  /**
   * The model connection the run uses, when it has one (its secret is already in `env` or in the
   * harness's folder, see credentials.ts): some harnesses need a flag for it too (Codex's provider).
   */
  connection?: { provider: ModelProvider; kind: ConnectionKind };
  /** Where the harness runs when that isn't here (inside a VM): how to read what it leaves behind. */
  place?: RunPlace;
}

/**
 * A filesystem the harness runs on that isn't this process's own (a VM's). Adapters read the
 * harness's own records through it, such as Codex's session file for context and plan usage.
 */
export interface RunPlace {
  /** the home folder there */
  home: string;
  readFile(file: string): Promise<string | null>;
  readDir(dir: string): Promise<string[]>;
}

/**
 * Where to look when listing what a harness offers somewhere other than this device (a VM):
 * how to run a command there and read its files. Without it, catalog() looks here.
 */
export interface CatalogPlace extends RunPlace {
  exec(command: string, args: string[], opts?: { timeout?: number }): Promise<string>;
  /** start a long-running process there (an ACP agent), as RunInput.launch does */
  launch: NonNullable<RunInput["launch"]>;
}

/**
 * What adapters report during a run besides Bubble AI's own events: the harness session to continue,
 * and the harness's "/" list as the session itself sees it (Claude Code's start-up line), which
 * the device merges into its catalog for where the run ran.
 */
export type AdapterEvent = AgentEvent | { type: "session"; id: string } | { type: "commands"; commands: CommandOption[] };

export interface RunResult {
  finalText: string;
  sessionId: string | null;
}

/** A harness process kept for a chat between messages (the device pools them, apps/node live-sessions.ts). */
export interface LiveSession {
  readonly alive: boolean;
  readonly busy: boolean;
  /** later uses are greater */
  readonly lastUsed: number;
  /** can this process take `input` as its next turn? */
  compatible(input: RunInput): boolean;
  /** `runId` is the run Bubble AI's tools work on during it. Throws LiveSessionError when the process itself failed. */
  turn(input: RunInput, onEvent: (e: AdapterEvent) => void, runId?: string): Promise<RunResult>;
  /** Start up and open the chat's session ahead of a message (a call was started), for one that waits for its first. */
  open?(input: RunInput): Promise<void>;
  /**
   * Start on `input` before it's certain, so the answer is on its way once it is. None of its tools run
   * and nothing is told until the same input comes as a turn; anything else stops it, and the
   * conversation is as if it had never been asked. False when it can't promise that.
   */
  early?(input: RunInput): Promise<boolean>;
  /** It wasn't to be after all. */
  dropEarly?(): Promise<void>;
  close(): Promise<void>;
}

/**
 * A harness adapter turns one Bubble AI run into one headless harness invocation.
 * Adding a harness means implementing this interface.
 */
export interface HarnessAdapter {
  id: string;
  label: string;
  /** Binary the adapter shells out to; used for `bubble-ai doctor`. */
  binary: string;
  /** Takes `RunInput.system` as the harness's own system instructions, applied fresh on every resumed turn. */
  systemPrompt?: boolean;
  /**
   * Looks tools up when it needs them instead of putting every tool's description in front of the
   * model with every message. The rest get Bubble AI's tools the short way (packages/mcp lean.ts).
   */
  findsTools?(connection: RunInput["connection"]): boolean;
  run(input: RunInput, onEvent: (e: AdapterEvent) => void): Promise<RunResult>;
  /** A process to keep for a chat, for a harness that can take message after message in one. */
  live?(input: RunInput): Promise<LiveSession>;
  /** Models and effort levels this harness offers on this device, or in `place` (shown in agent settings). */
  catalog?(place?: CatalogPlace): Promise<HarnessCatalog>;
}
