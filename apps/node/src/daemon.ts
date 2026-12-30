import { migrateHomes } from "./migrate-home.ts";
import { migrateServices } from "./migrate-services.ts";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { CONNECTOR_CATALOG, DEVICE_FORGOTTEN, DEVICE_QUIT, STOPPED_RESPONDING, HOST_CONTROL_REMOVED, OWN_COMMANDS_HOW, OWN_COMMANDS_OFF, builtInCommand, looksLikeKey, envVar, HARNESSES, HubToNode, PAUSED_HOW, SCREEN_OFF_HOW, SETTINGS_HARNESSES, VM_HARNESSES, credentialSupport, harnessInfo, harnessLabel, limitsItself, providerLabel, isFileAction, readTunnelFrame, tunnelFrame, withArticle, TERM_PREFIX, type AccessLevel, type HarnessAccountOp, type HarnessSettings, type Agent, type ComputerSpec, type ConnectorSpec, type CommandOption, type HarnessCatalog, type NodeToHub, type RunCredential, type RunRequest, type VmConfig, type DeviceCapabilities, signInProblem, CANT_SEE_PICTURES, MAX_RUN_IMAGES } from "@bubble-ai/core";
import { HARNESS_SPECS, HarnessAccounts, codexConfiguredServers, codexPersonalSkills, adapters as builtinAdapters, changeHarnessSettings, connectHermesHome, hermesHasModel, deviceAdapters, harnessConfigured, localCredentialFs, loginCommand, prepareCredential, scanShelf, harnessConfigPath, readHarnessSettings, readHarnessSkill, type CatalogPlace, type CredentialFs, type DeviceHarness, type HarnessAdapter, type McpServerSpec, type PreparedCredential, type RunPlace, type RunInput, type AdapterEvent, type LockedTo, codexConnectionArgs, hermesService, writeLockWorks, NO_PICTURE, pictureRefused, learnCodexHold } from "@bubble-ai/adapters";
import { Lanes } from "./lanes.ts";
import { SilenceWatch } from "./silence.ts";
import { LiveVoices, canCarryVoice } from "./live-voice.ts";
import { BlindModels, loadPictures } from "./pictures.ts";
import { LiveSessions, keepsOpen, liveSessionsOn, runLiveOrOnce, type LiveSession } from "./live-sessions.ts";
import { WispClient, WispError } from "@bubble-ai/sdk";
import { MEMORY_ANSWER_MAX, memoryPrompt } from "@bubble-ai/core/src/memory-import.ts";
import { findProgram, programPath, type ProgramOptions } from "@bubble-ai/core/src/programs.ts";
import { branchDiff, branchFiles, runChecks } from "./review.ts";
import { runUpdate, version } from "@bubble-ai/update";
import { ComputerHost, type Tunnel } from "./computers/index.ts";
import { type RemoteDesktopConfig } from "./computers/remote-desktop.ts";
import type { RustdeskConfig } from "./rustdesk.ts";
import { detectRemoteApps } from "./remote-apps.ts";
import { ScreenLock, type ScreenCode } from "./screen-lock.ts";
import { Terminals, deviceShell, sessionName, shellQuote, tmuxSocket, vmShell } from "./terminals.ts";
import { HarnessLogins } from "./harness-login.ts";
import { ModelLogins } from "./model-login.ts";
import { importCodexSignin, SharedSignins } from "./shared-signin.ts";
import { recipeTag, type DockerVm } from "./computers/docker.ts";
import { screenSlug } from "./computers/agent-screens.ts";
import { browserProxyBundle, mcpBundle } from "./vm-tools.ts";
import { NO_NODE, findNpmDir, harnessPrefix, npmInstall, prefixBin, withDir, withHarnessBin } from "./npm.ts";
import { HERMES_PIN, hermesBinDir, installHermes } from "./hermes-install.ts";
import { CURSOR_RELEASE, GOOSE_RELEASE, installRelease, type PinnedRelease } from "./release-install.ts";
import { installUvTool } from "./uv-install.ts";

/** Harnesses installed from a pinned GitHub release (HARNESSES[].install.installer "release"). */
const RELEASES: Record<string, PinnedRelease> = { goose: GOOSE_RELEASE, cursor: CURSOR_RELEASE };
import { discoverAgents, readDiscovered } from "./discover.ts";
import { agentFolder } from "./agent-dir.ts";
import { cacheEnv, namedFolders } from "./agent-folders.ts";
import { runFailed, withReason } from "./run-failure.ts";
import { JOB_MAX_MS, changeGiven, givenIn, type FullAccessGiven } from "./full-access.ts";
import { OutsideTools } from "./outside.ts";
import { hermesKeys, loadedLater, ownParts, prepareParts, SignIns } from "./own-folder.ts";
import { HermesHomes } from "./hermes-homes.ts";
import { mergeBranch, prepareCheckout } from "./git.ts";
import { bringBack, prepareClone } from "./vm-git.ts";
import { AppleBridge } from "./apple/index.ts";
import { DeviceMcp } from "./device-mcp.ts";

/** How often a device looks again at whether its harnesses are signed in (someone may do it in a terminal). */
const SIGN_IN_CHECK_MS = 20_000;
/** How often the hub hears which runs are still here, so one lost on the way doesn't hold its chat. */
const RUNS_HELD_MS = 2 * 60_000;
/** How often a Mac looks again at its Apple permissions (someone may change them in System Settings). */
const APPLE_CHECK_MS = 60_000;
/** How often the connection to the hub is checked for life. */
const BEAT_MS = 10_000;
/** Checks without an answer that mean it's gone. */
const MISSED_MAX = 2;
/** How long one question to the hub may take: after the computer slept, a kept-open connection can be dead and never answer. */
const ASK_MS = 5_000;
/** A run that can't reach the hub as it starts asks again for about 15 seconds before it gives up. */
const REACH_MAX_WAIT_MS = 8_000;
/** This process runs in the published Docker image, which a cloud server's device is: nobody sits there to say yes, and none of a person's files are. */
const OWN_CONTAINER = process.platform === "linux" && fs.existsSync("/.dockerenv") && envVar("DEFAULT_DATA_DIR") === "/data";
/** What its owner types there before a command of Bubble AI's: on a cloud server (docker/cloud-init.yaml) the device is in a container. */
const CLI = OWN_CONTAINER && process.env.HOME === "/opt/wisp/device" ? "cd /opt/wisp && docker compose exec device bubble-ai" : "bubble-ai";
/** Why a run was stopped, when someone here turned full access off. */
const FULL_ACCESS_OFF = "full access off";
/** Why a run was stopped, when its AI app got stuck (silence.ts). */
const STUCK = "stuck";
/** Where Hermes's servers on this computer say they're running, each with a key to it (Hermes's gateway/status.py _get_lock_dir). */
const HERMES_SERVERS = () => [...new Set([process.env.XDG_STATE_HOME, path.join(os.homedir(), ".local", "state")].filter((d): d is string => !!d && path.isAbsolute(d)).map((d) => path.join(d, "hermes", "gateway-locks"))), ...(process.env.HERMES_GATEWAY_LOCK_DIR ? [process.env.HERMES_GATEWAY_LOCK_DIR] : [])];
const MCP_BIN = fileURLToPath(new URL("../../../bin/bubble-ai-mcp.mjs", import.meta.url));
const RUN_IN_BIN = fileURLToPath(new URL("../../../bin/run-in.mjs", import.meta.url));
const BROWSER_BIN = fileURLToPath(new URL("../../../bin/bubble-ai-browser.mjs", import.meta.url));

export interface NodeConfig {
  hub: string;
  token: string;
  name: string;
  /** waiting to become a device of the hub on this same computer (`--local`), until it hands over a token */
  local?: boolean;
  /** the joined Bubble AI stable id, to find it again on the Wi-Fi when its address changes */
  hubId?: string;
  dir: string; // state + agent working directories
  /** per-harness extras passed to adapters */
  harnessOptions?: Record<string, Record<string, string>>;
  /**
   * Let agents on this device run with "full" access (no sandbox, no permission checks).
   * Off by default: the device owner opts in here, not the hub (the desktop app's menu, or
   * `bubble-ai node full-access on`).
   */
  allowFullAccess?: boolean;
  /** full access for one agent at a time, by agent id (full-access.ts) */
  fullAccess?: Record<string, FullAccessGiven>;
  /** someone here turned it off: a start with `--allow-full-access` (a service, a restart after an update) doesn't undo that */
  fullAccessOff?: boolean;
  /**
   * Let its owner start commands here from Bubble AI: an AI app's own setup screen, a command app of
   * their own, a project's checks. Off by default, and decided here (the desktop app's menu, or `bubble-ai node
   * commands on`), so a sign-in alone runs nothing on this device.
   */
  ownCommands?: boolean;
  /** change how ACP harnesses start here, or add this device's own ("acp:<name>") */
  harnesses?: Record<string, DeviceHarness>;
  /** "docker" or "podman" for VMs; default: whichever is installed */
  vmEngine?: string;
  /**
   * Offer this device's own screen to its owner and to agents that run here. Off by default, and
   * only someone at the device can turn it on (`bubble-ai node screen on`), not the hub.
   */
  shareScreen?: boolean;
  /** never offer this device's own screen, whatever shareScreen says (older setting) */
  noScreen?: boolean;
  /**
   * Let agents its owner allowed use the files in this device's home folder (find, read, copy,
   * change, delete), with or without the screen. On unless set to false here (`bubble-ai node files off`).
   */
  shareFiles?: boolean;
  /**
   * Folders besides each agent's working folder that agents may change with their own tools at
   * "Can edit files" (`bubble-ai node folders add <path>`). Their shells reach the network but
   * write nowhere else; the person's other files go through Bubble AI's device tools, which ask first.
   */
  agentFolders?: string[];
  /** the code (hashed) picked here on an earlier version: AI apps' setup screens ask for it (`bubble-ai node screen code off`); never sent to the hub */
  screenCode?: ScreenCode;
  /** Remote Desktop: this device's own VNC server for its screen (`bubble-ai node screen remote`) */
  remoteDesktop?: RemoteDesktopConfig;
  /** RustDesk, set up with `bubble-ai node rustdesk`: its ID goes to the hub for the device's owner */
  rustdesk?: RustdeskConfig;
  /** `bubble-ai node pause`: take no work from the hub (no agent runs, no computer use) until resumed */
  paused?: boolean;
  /** where to look for existing agents (default: the home folder); for tests */
  discoverHome?: string;
  /** don't get the VM image ready when connecting (it's fetched when the first VM starts instead) */
  noPrepare?: boolean;
  /** how often the connection is checked for life; for tests */
  beatMs?: number;
  /** how long an AI app may be silent, and how long a stuck one gets to stop (silence.ts); for tests */
  silentMs?: number;
  stuckMs?: number;
  /** the home folder whose harness configs Settings → Harnesses reads and changes (default: this user's); for tests */
  harnessHome?: string;
  /**
   * Keep one Claude Code process per chat between messages (live-sessions.ts) instead of starting
   * one per message. On unless false here or BUBBLE_LIVE_SESSIONS=0; an object tunes it.
   */
  liveSessions?: boolean | { idleMinutes?: number; max?: number };
}

type Log = (msg: string) => void;

/**
 * The node daemon. Keeps an outbound WebSocket to the hub, runs each agent's
 * harness headlessly when it is mentioned, and streams the output back.
 */
/** Is full access on for a device starting now? What someone switched at the device wins over the start-up flag. */
export const fullAccessAtStart = (flag: boolean | undefined, saved: Pick<NodeConfig, "allowFullAccess" | "fullAccessOff">): boolean => !saved.fullAccessOff && (flag ?? saved.allowFullAccess ?? false);

/**
 * What a device starts with that has no node.json yet and waits for the server beside it (`--local`). In Bubble AI's own
 * container (docker/cloud-init.yaml) full access is on, for the agents its owner sets to it: nobody sits there to say
 * yes, and none of a person's files are. A server from an earlier version has a file, which goes on saying what it said.
 */
export const firstSettings = (): Pick<NodeConfig, "allowFullAccess"> => (OWN_CONTAINER ? { allowFullAccess: true } : {});

/**
 * What the switch saves: on, or off as someone's choice (`fullAccessOff`). Off is off for everyone: what
 * single agents were given goes too. The desktop app's menu writes the same (apps/desktop/src/main.cjs).
 */
export const switchedFullAccess = (on: boolean): Pick<NodeConfig, "allowFullAccess" | "fullAccessOff" | "fullAccess"> => (on ? { allowFullAccess: true, fullAccessOff: undefined } : { allowFullAccess: false, fullAccessOff: true, fullAccess: undefined });

export class NodeDaemon {
  private ws: WebSocket | null = null;
  private stopped = false;
  private backoff = 1000;
  private lanes = new Lanes();
  private aborts = new Map<string, AbortController>();
  /** runs whose app takes more words while it works, and how to send them */
  private steers = new Map<string, (text: string) => Promise<boolean>>();
  /** models that said they can't see pictures */
  private blind = new BlindModels();
  private heldTimer: ReturnType<typeof setInterval> | null = null;
  /** Claude Code processes kept per chat between messages, when that's on */
  private live: LiveSessions | null;
  /** what those apps use outside their folder, by chat (outside.ts) */
  private keptOutside = new Map<string, OutsideTools>();
  /** where their sign-in files pointed before those apps started (own-folder.ts) */
  private heldSignIns = new SignIns((l) => this.log(l));
  /** the folders held Hermes agents work from, where Hermes works through a service */
  private hermesHomes: HermesHomes;
  /** those apps that were started with full access, by chat: closed when it's taken back or turned off */
  private fullKept = new Map<string, string>();
  /** agents whose harness is running right here (not in a VM), with how many runs each: they may use this screen */
  private runningHere = new Map<string, number>();
  /** runs working here with full access, by whose they are, and whether it was given for that job alone: stopped when it's taken back or turned off */
  private fullRuns = new Map<string, { agentId: string; job: boolean }>();
  /** what it last found out about itself (sendCapabilities) */
  private caps: DeviceCapabilities | null = null;
  private jobTimer: ReturnType<typeof setTimeout> | undefined;
  private sessions: Record<string, string>;
  private api: WispClient;
  private catalog: Promise<HarnessCatalog[]> | null = null;
  private catalogIncomplete = false;
  private registry: Record<string, HarnessAdapter>;
  readonly computers: ComputerHost;
  private tunnels = new Map<string, Tunnel>();
  /** installs running now, by harness */
  private installs = new Map<string, Promise<string>>();
  /** per-agent tokens for harnesses, so a harness never holds this device's own token */
  private agentTokens: Record<string, string>;
  /** harnesses given by the caller (tests), not read from node.json */
  private fixedRegistry: boolean;
  /** which version of Bubble AI's tools each VM has (by container name) */
  private vmTools = new Map<string, string>();
  /** the switches people flip at the device, as last read from node.json (people change them there with the CLI) */
  private local: { shareScreen: boolean; shareFiles: boolean; paused: boolean; code?: ScreenCode; remote?: RemoteDesktopConfig; rustdesk?: RustdeskConfig; onForAll: boolean; ownCommands: boolean; fullAccess: Record<string, FullAccessGiven> };
  /** the screen's code: checked here, with its own count of wrong tries */
  private lock: ScreenLock;
  /** tunnels opened with the screen's code */
  private codeTunnels = new Set<string>();
  /** the Code mod's shells, here and in the VMs (keys: "device:<computer>:<session>" or "vm:…") */
  private terminals = new Terminals();
  /** live voice calls carried by the Codex here */
  private voices: LiveVoices;
  /** terminals still starting (a VM coming up), and whether the hub let go of them meanwhile */
  private openingTerms = new Map<string, { end?: boolean; gone?: boolean }>();
  /** each harness's logins here, and which agent uses which */
  private accounts: HarnessAccounts;
  /** whether each harness is signed in, where it runs ("<computer id or nothing>\\n<harness>") */
  /** Harnesses in a VM ("computerId\nharness") whose last run there was turned away for its sign-in. */
  private vmSignInFailed = new Set<string>();
  private signIns = new Map<string, { accounts: Record<string, boolean | null>; agentAccounts?: Record<string, string> }>();
  private vmSpecs = new Map<string, ComputerSpec>();
  private signInTimer: ReturnType<typeof setInterval> | null = null;
  /** the Apple mod's bridge to Messages, Contacts, Calendar and Reminders: Macs only */
  private apple = process.platform === "darwin" ? new AppleBridge() : null;
  private appleTimer: ReturnType<typeof setInterval> | null = null;
  /** apps living here, run for agents on the owner's other devices */
  private deviceMcp = new DeviceMcp((m) => this.log(m));
  /** the Apple status last sent with the capabilities */
  private appleSent = "";
  /** sign-ins running for those accounts */
  private logins = new HarnessLogins((login) => {
    // OAuth may finish after the window closes. Clear durable rejection state at completion,
    // rather than depending on the UI's next status poll (keychain logins change no file stamp).
    if (login.status !== "done") return;
    this.accounts.forgetChecks(login.harness, login.account);
    void this.refreshSignIns().catch(() => {});
  });
  /** sign-ins to model providers this device runs for the hub (Settings → Models) */
  private modelLogins: ModelLogins;
  /** this device's own Codex sign-in, kept in step with the connections that share it */
  private sharedSignins: SharedSignins;
  /** connections whose folders may stay (null until the hub says); connections runs here are using right now */
  private keepConnections: Set<string> | null = null;
  private connectionsInUse = new Map<string, number>();
  /** VMs whose harnesses were listed for the hub since this process started (computer id → the listing) */
  private vmCatalogs = new Map<string, Promise<void>>();
  /** each VM's harnesses as last listed (computer id → the listing), to send again with what runs learned */
  private vmLists = new Map<string, HarnessCatalog[]>();
  /** a harness's "/" list as its own sessions reported it (Claude Code), by where it ran: "<computer id or empty>\n<harness>" */
  private runCommands = new Map<string, CommandOption[]>();
  /** which harness made each remembered session (a session id means nothing to another harness) */
  private sessionHarness: Record<string, string>;
  /** for apps with no system instructions: which ones each chat was last told, and how many messages ago */
  private toldRules = new Map<string, { session: string; rules: string; turns: number }>();
  /** per agent and thread (newest run): what resuming its harness session in a terminal needs. Only in memory: it holds sign-ins */
  /** run results that couldn't be sent (the hub was away); sent as soon as it's back */
  private outbox: NodeToHub[] = [];
  /** what was sent that must arrive, with the ping that went after it: until that's answered the hub may not have it. `over`: runs it settles */
  private unconfirmed: { m: NodeToHub | null; ping: number; over: string[] }[] = [];
  private pings = 0;
  /** apps being brought up for a call that was started (RunRequest.ready) */
  private readying = new Set<string>();
  /** early starts the person talked on after (early_drop) */
  private unsaid = new Set<string>();
  /** where each kept app's outside tools and full access are filed, since a chat can get its name later (adopt) */
  private keptAt = new Map<string, { key: string }>();
  /** runs taken on and not reported as over yet */
  private held = new Set<string>();
  /** runs begun and not settled with the hub yet, kept on disk: after a crash they're reported as cut off, never quietly done over */
  private begun: Set<string>;
  /** when the hub replaced this connection with another one using the same token */
  private replaced: number[] = [];
  /** called once the hub turns this device's token down for good; `forgotten`: someone just removed this device in Bubble AI */
  onRejected?: (forgotten: boolean) => void;
  /** called once this daemon gives up because another one with its token keeps taking its place */
  onReplaced?: () => void;
  /** asked after a few failed connections: the new address of the Bubble AI, if it moved */
  relocate?: () => Promise<string | null>;
  private failures = 0;

  constructor(
    private cfg: NodeConfig,
    private log: Log = (m) => console.log(`[wisp] ${m}`),
    registry?: Record<string, HarnessAdapter>,
    computers?: ComputerHost,
  ) {
    if ([".bubble-ai", ".wisp", ".warren"].includes(path.basename(cfg.dir))) {
      const migrated = migrateHomes({ home: path.dirname(cfg.dir), log });
      cfg = { ...cfg, dir: migrated.dir };
      migrateServices({ home: path.dirname(cfg.dir), log });
    }
    this.cfg = cfg = { ...cfg, hub: normalizeHubUrl(cfg.hub) };
    fs.mkdirSync(cfg.dir, { recursive: true });
    this.voices = new LiveVoices({ send: (m) => this.send(m), log: (l) => this.log(l), folder: path.join(cfg.dir, "voice") });
    // harnesses Bubble AI installed: found after the person's own, with the node they run on
    if (fs.existsSync(harnessPrefix(cfg.dir))) for (const dir of [prefixBin(harnessPrefix(cfg.dir)), findNpmDir()]) if (dir) process.env.PATH = withHarnessBin(dir, process.env.PATH);
    // and the `hermes` command its installer puts in the home folder, which a GUI-launched app's PATH misses
    const hermesBin = hermesBinDir(cfg.harnessHome ?? os.homedir());
    if (fs.existsSync(hermesBin)) process.env.PATH = withHarnessBin(hermesBin, process.env.PATH);
    this.sessions = readJson(this.sessionsFile, {});
    this.hermesHomes = new HermesHomes(path.join(cfg.dir, "hermes-homes"), (key) => key in this.sessions || !!this.live?.has(key));
    this.sessionHarness = readJson(path.join(cfg.dir, "session-harness.json"), {});
    this.agentTokens = readJson(this.tokensFile, {});
    this.modelLogins = new ModelLogins((m) => this.send(m), path.join(cfg.dir, "login-scratch"));
    this.sharedSignins = new SharedSignins((m) => this.send(m), (l) => this.log(l));
    this.local = this.readLocal();
    this.begun = new Set(readJson<string[]>(this.begunFile, []));
    this.lock = new ScreenLock(cfg.dir, () => this.local.code);
    this.api = new WispClient({ url: cfg.hub, token: cfg.token, timeoutMs: ASK_MS });
    this.accounts = new HarnessAccounts(cfg.dir, { home: cfg.harnessHome });
    this.registry = registry ?? deviceAdapters(cfg.harnesses);
    this.fixedRegistry = !!registry;
    const tune = typeof cfg.liveSessions === "object" ? cfg.liveSessions : {};
    this.live = liveSessionsOn(cfg) ? new LiveSessions({ idleMs: tune.idleMinutes ? tune.idleMinutes * 60_000 : undefined, max: tune.max, log }) : null;
    this.computers =
      computers ??
      new ComputerHost({ dir: cfg.dir, vmEngine: cfg.vmEngine, log, remoteDesktop: () => this.local.remote, onVmStatus: (computerId, status, text) => this.send({ type: "computer_status", computerId, status, text }), onAgentScreens: (computerId, supported, agents) => this.send({ type: "agent_screens", computerId, supported, agents }) });
  }

  private get sessionsFile() {
    return path.join(this.cfg.dir, "sessions.json");
  }

  private get begunFile() {
    return path.join(this.cfg.dir, "working.json");
  }

  /** Replaced in one step, so a crash while saving can't lose what's already there. */
  private saveBegun() {
    try {
      writeJson(this.begunFile + ".new", [...this.begun]);
      fs.renameSync(this.begunFile + ".new", this.begunFile);
    } catch (err) {
      this.log(`couldn't note what's being worked on: ${(err as Error).message}`);
    }
  }

  private get tokensFile() {
    return path.join(this.cfg.dir, "agent-tokens.json");
  }

  private get configFile() {
    return path.join(this.cfg.dir, "node.json");
  }

  /**
   * node.json, without what was allowed for another server: once this computer has joined another one, the file is
   * about that sign-in, and a process still running for the one before mustn't act on its yes.
   */
  private savedHere(): Partial<NodeConfig> {
    const file = readJson<Partial<NodeConfig>>(this.configFile, {});
    return !file.token || file.token === this.cfg.token ? file : { ...file, allowFullAccess: undefined, ownCommands: undefined, fullAccess: undefined };
  }

  /** The switches people flip at the device: node.json wins over what this process started with. */
  private readLocal() {
    const file = this.savedHere();
    return {
      shareScreen: false,
      shareFiles: (file.shareFiles ?? this.cfg.shareFiles) !== false,
      paused: !!(file.paused ?? this.cfg.paused),
      // These are removed from the file to turn them off, so once there's a file, it alone decides (one that can't be read says no).
      code: fs.existsSync(this.configFile) ? file.screenCode : this.cfg.screenCode,
      // Full access for every agent its owner sets to it: someone here said so (the app's menu, `bubble-ai node
      // full-access on`, `--allow-full-access`), or it was set up that way (firstSettings).
      onForAll: (fs.existsSync(this.configFile) ? file.allowFullAccess : this.cfg.allowFullAccess) === true,
      ownCommands: (fs.existsSync(this.configFile) ? file.ownCommands : this.cfg.ownCommands) === true,
      remote: fs.existsSync(this.configFile) ? file.remoteDesktop : this.cfg.remoteDesktop,
      rustdesk: fs.existsSync(this.configFile) ? file.rustdesk : this.cfg.rustdesk,
      fullAccess: givenIn(file.fullAccess),
    };
  }

  /**
   * The full access an agent has for this run: given to it until it's turned off (its own access says
   * whether it uses it), or for the one job that answers the card it was asked on.
   */
  private givenFor(agentId: string, run: Pick<RunRequest, "runId" | "answers">): FullAccessGiven | null {
    const g = givenIn(this.savedHere().fullAccess)[agentId];
    if (!g) return null;
    if (g.until === "off") return g;
    return g.runId ? (g.runId === run.runId ? g : null) : run.answers === g.approvalId ? g : null;
  }

  /** Change who has full access here, and act on it at once: who lost it is stopped, and the hub hears. */
  private changeFullAccess(change: (given: Record<string, FullAccessGiven>) => void) {
    changeGiven(this.configFile, change);
    this.onLocalChange();
  }

  /** A process to keep for a chat: with it go the tools it uses outside its folder, what its sign-in file said before, and a note that it was started with full access. */
  private keepOpen(session: LiveSession, key: string, o: { outside: OutsideTools | null; signIn: { close(): void } | null; fullFor: string | null }): LiveSession {
    const at = { key };
    this.keptAt.set(key, at);
    if (o.outside) this.keptOutside.set(key, o.outside.hold());
    if (o.fullFor) this.fullKept.set(key, o.fullFor);
    const close = session.close.bind(session);
    let closed: Promise<void> | null = null;
    session.close = () => {
      if (closed) return closed;
      if (o.fullFor) this.fullKept.delete(at.key);
      if (this.keptAt.get(at.key) === at) this.keptAt.delete(at.key);
      return (closed = close().finally(() => {
        if (o.outside && this.keptOutside.get(at.key) === o.outside) this.keptOutside.delete(at.key);
        o.outside?.close();
        o.signIn?.close();
      }));
    };
    return session;
  }

  /** Start on words that aren't certain yet, unless they've been taken back meanwhile. */
  private async startEarly(live: LiveSessions, key: string, input: RunInput, id: string) {
    if (!this.unsaid.has(id) && (await live.early(key, input, id)) && this.unsaid.has(id)) await live.dropEarly(id);
    return { finalText: "", sessionId: null };
  }

  /** The app brought up for this agent's next new chat is that chat's from now on, with what was kept for it. */
  private adoptReady(from: string, to: string) {
    if (!this.live?.adopt(from, to)) return;
    this.hermesHomes.adopt(from, to);
    const at = this.keptAt.get(from), outside = this.keptOutside.get(from), full = this.fullKept.get(from);
    if (at) { this.keptAt.delete(from); at.key = to; this.keptAt.set(to, at); }
    if (outside) { this.keptOutside.delete(from); this.keptOutside.set(to, outside); }
    if (full) { this.fullKept.delete(from); this.fullKept.set(to, full); }
  }

  /** Full access that was taken back, turned off or ran out ends with the work done on it. */
  private stopUngiven() {
    // on for every agent set to it covers those, not a job of one that isn't
    const still = (agentId: string, job = false) => this.local.fullAccess[agentId]?.until === "off" || (this.local.onForAll && !job);
    for (const [runId, { agentId, job }] of this.fullRuns) {
      if (still(agentId, job) || this.local.fullAccess[agentId]?.runId === runId) continue;
      this.fullRuns.delete(runId);
      this.aborts.get(runId)?.abort(FULL_ACCESS_OFF);
    }
    // an app still open from when it had full access has it until it's closed
    for (const [key, agentId] of this.fullKept) if (!still(agentId)) void this.live?.drop(key);
  }

  /** A job's full access runs out by itself: look again when the next one does. */
  private watchJobs() {
    clearTimeout(this.jobTimer);
    const ends = Object.values(this.local.fullAccess).flatMap((g) => (g.until === "job" ? [Date.parse(g.at) + JOB_MAX_MS] : []));
    if (!ends.length || this.stopped) return;
    this.jobTimer = setTimeout(() => this.onLocalChange(), Math.max(1000, Math.min(...ends) - Date.now() + 1000));
    this.jobTimer.unref?.();
  }

  /**
   * What an app that doesn't keep itself to a folder may change here: its working folder and those the
   * person named (not when it only looks), what it saves in its own folders as it works, and scratch space.
   * Not the settings, skills, jobs and programs there, nor the caches programs run from: a later run
   * with full access, or the person's own, would load or start those.
   */
  private lockFor(harness: string, homes: string[], folders: string[], tools: OutsideTools, home?: LockedTo["home"]): LockedTo {
    const base = os.homedir();
    const at = (...p: string[]) => path.join(base, ...p);
    const name = harness.replace(/^acp:/, "").replace(/[^\w.-]/g, "");
    const own = [...homes, at(`.${name}`), at(".local", "share", name), at(".local", "state", name), at("Library", "Application Support", name)].filter((d) => homes.includes(d) || fs.existsSync(d));
    const saves = ownParts(name, !!home);
    if (saves) for (const d of own) prepareParts(name, d);
    // Linux gives it a temp folder of its own instead (LockedTo.temp)
    const scratch = process.platform === "linux" ? [] : [os.tmpdir(), "/tmp", ...(process.platform === "darwin" ? [at("Library", "Logs")] : [])].filter((d) => fs.existsSync(d));
    // a team repo's checkout commits into the copy it came from
    const repos = folders.length ? readDirs(path.join(this.cfg.dir, "repos")) : [];
    return {
      writable: [...folders, ...repos, ...(saves ? [] : own), ...scratch, tools.dir, ...(home ? [home.dir] : [])],
      parts: saves ? own.map((dir) => ({ dir, names: saves(dir) })) : [],
      noLinks: saves ? [] : own,
      keep: [...own.flatMap((d) => loadedLater(name).map((n) => path.join(d, n))), ...repos.flatMap((d) => ["hooks", "config", ".git/hooks", ".git/config"].map((n) => path.join(d, n))),
        // a job set in there would never run, and a variable be gone the next time, so it's told it can't, as it is in the person's
        ...(home ? ["cron", ".env"].map((n) => path.join(home.dir, n)) : [])],
      shared: scratch,
      // the last two: keys to the person's running Hermes, and work given to that has no limits
      hidden: [this.configFile, this.tokensFile, path.join(this.cfg.dir, "data"), path.join(this.cfg.dir, "connections"), ...HERMES_SERVERS(), ...hermesKeys([this.accounts.dir("hermes", "default"), at(".hermes"), ...(name === "hermes" ? homes : [])], name !== "hermes" || !!home)].filter((p) => !homes.some((h) => h === p || h.startsWith(p + path.sep))),
      sockets: [tools.dir, ...(home ? [home.dir] : [])],
      ...(home ? { home } : {}),
      temp: tools.scratch,
      // what its tools are started with, and an AppImage's own folder: that one is in /tmp
      shown: [process.execPath, path.resolve(MCP_BIN, "../.."), ...(process.env.APPDIR ? [process.env.APPDIR] : [])],
    };
  }

  /** Remote Desktop's server runs while the screen is on and the device isn't paused. */
  private applyRemoteServer() {
    // Core never starts a personal-device remote desktop server. Legacy config is inert.
  }

  /** A connected app that's downloaded as it starts (npx, uvx…), started from Bubble AI's own folder and not the agent's (see bin/run-in.mjs). */
  private inOwnFolder(c: ConnectorSpec): ConnectorSpec {
    if (c.kind !== "mcp-stdio" || !c.command || !(builtInCommand(c) || /^(?:npx|bunx|pnpx|uvx|pipx)(?:\.(?:cmd|exe))?$/i.test(path.basename(c.command)))) return c;
    const folder = path.join(this.cfg.dir, "apps");
    fs.mkdirSync(folder, { recursive: true });
    // without one, npx looks for the app in the folders above it, up to the home folder
    fs.writeFileSync(path.join(folder, "package.json"), '{ "private": true }\n');
    return { ...c, command: process.execPath, args: [RUN_IN_BIN, folder, c.command, ...(c.args ?? [])], env: { ...c.env, ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}) } };
  }

  /** May its owner start commands here from Bubble AI? Someone here said so, for these or for any command. */
  private ownCommands(l: { ownCommands: boolean; onForAll: boolean } = this.readLocal()): boolean {
    return l.ownCommands || l.onForAll || OWN_CONTAINER;
  }

  /** How its owner gives full access here: on its page, or, where nobody sits, with a command. */
  private get fullAccessHow() {
    return OWN_CONTAINER ? `Its owner can turn it on in that server's terminal: ${CLI} node full-access on` : `Its owner can give it at ${this.cfg.name}: What agents may do, on its page.`;
  }

  private get ownCommandsOff() {
    return `${OWN_COMMANDS_OFF} on ${this.cfg.name}. ${OWN_COMMANDS_HOW}`;
  }

  private closeTunnels() {
    for (const t of this.tunnels.values()) t.close();
    this.tunnels.clear();
    for (const id of this.codeTunnels) this.lock.lock(`tunnel:${id}`);
    this.codeTunnels.clear();
  }

  /**
   * A shell inside one of this device's VMs, or an AI app's own setup screen on the device itself,
   * where no shell opens. The hub lets only the computer's owner ask; on the device it also needs
   * something only given here: a yes to commands from Bubble AI, and the code, where one was picked.
   */
  private async openTerminal(msg: Extract<HubToNode, { type: "term_open" }>) {
    const { termId, computer } = msg;
    const closed = (error?: string, exited?: boolean) => this.send({ type: "term_closed", termId, error, exited });
    if ((computer.kind === "device" && !(msg.settings && msg.launch)) || msg.takeover) return closed(HOST_CONTROL_REMOVED);
    if (this.local.paused) return closed("the device is paused");
    if (computer.kind !== "vm" && computer.kind !== "device") return closed("this computer has no terminal here");
    if (computer.kind === "device") {
      if (!this.ownCommands()) return closed(this.ownCommandsOff);
      const r = this.lock.check(msg.code);
      this.codeResult(r);
      if (!r.ok) return closed(r.error);
    }
    const session = sessionName(msg.session);
    const key = `${computer.kind}:${computer.id}:${session}`;
    const command = async () => {
      // a harness's CLI in the pane: only ones from Bubble AI's own list, by name
      const harness = msg.launch ? HARNESSES.find((h) => h.id === msg.launch) : undefined;
      if (msg.launch && !harness) throw new Error(`${msg.launch} isn't a harness Bubble AI knows`);
      const vm = computer.kind === "vm" ? await this.computers.vm(computer) : null;
      if (computer.kind === "vm" && !vm) throw new Error("this VM isn't on this device");
      await vm?.ready();
      // on this device itself only an AI app's own setup screen, never a shell or the app as people type it
      if (!vm && !harness?.settings) throw new Error(HOST_CONTROL_REMOVED);
      // its own settings screen (Advanced on its setup page), or the command people type (not its ACP adapter)
      const run = harness ? (msg.settings ? harness.settings : undefined) ?? harness.cli ?? harness.binary : "";
      // one agent's setup: on that agent's account (its own folder), not the shared one
      const account = harness && msg.settings && msg.agentId && !vm ? this.accounts.accountOf(msg.agentId, harness.id) : undefined;
      const pane = harness ? await this.terminalLaunch(harness.id, run, msg.credential, vm, computer.name, msg.harnessOn, account) : null;
      const cmd = vm ? vmShell({ bin: vm.engine.bin, name: vm.name, user: vm.user, home: vm.home }, session, pane?.launch) : deviceShell(session, { launch: pane?.launch, only: true, socket: tmuxSocket(this.cfg.dir) });
      return { ...cmd, ended: pane?.ended };
    };
    const opening: { end?: boolean; gone?: boolean } = {};
    this.openingTerms.set(termId, opening);
    try {
      const { resumed, replay } = await this.terminals.attach(
        key,
        termId,
        { cols: msg.cols, rows: msg.rows },
        command,
        (b) => {
          if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(tunnelFrame(termId, b));
        },
        closed,
      );
      if (opening.gone) return this.terminals.detach(termId, opening.end);
      // ready first, so the page clears itself before the recent screen arrives
      this.send({ type: "term_ready", termId, resumed });
      replay();
    } catch (err) {
      closed((err as Error).message);
    } finally {
      this.openingTerms.delete(termId);
    }
  }

  /**
   * What a terminal runs to start a harness's CLI: signed in with the model connection agent runs on
   * that computer use (in the same folder, so a sign-in either renews stays shared), or the harness's
   * own sign-in there. A VM's harness with neither is said in plain words instead of opening its own
   * sign-in prompt.
   */
  private async terminalLaunch(harness: string, binary: string, cred: RunCredential | undefined, vm: DockerVm | null, where: string, harnessOn?: string, account?: string): Promise<{ launch: string; ended?: () => void }> {
    const label = harnessLabel(harness);
    const support = cred ? credentialSupport(harness, cred.provider, cred.kind) : null;
    // PowerShell has no `. file` for the variables: Windows CLIs use their own sign-in
    if (!cred || !support || (!vm && process.platform === "win32")) {
      if (vm && (await vm.signedIn(harness).catch(() => null)) === false) {
        // the agents here run it on a device, signed in there; that sign-in stays on the device
        if (harnessOn) throw new Error(`The agents on ${where} run ${label} on ${harnessOn}, signed in there. ${where} needs its own ${label} sign-in.`);
        throw new Error(`${label} isn't signed in on ${where}. Connect a model for it in Settings → Models, or sign in to ${label} once from an agent's page → Computer.`);
      }
      // an agent's own account: its folder's variable in front of the command (not on Windows' PowerShell)
      const env = !vm && process.platform !== "win32" ? this.accounts.env(harness, account) : {};
      return { launch: [...Object.entries(env).map(([k, v]) => `${k}=${shellQuote(v)}`), binary].join(" ") };
    }
    const id = safeId(cred.connectionId);
    this.keepConnections?.add(id);
    const files = vm ? vmCredentialFs(vm) : localCredentialFs;
    const baseHome = vm ? `${vm.home}/${VM_HARNESS_DIR[harness] ?? ".config"}` : this.accounts.dir(harness, account ?? this.accounts.accountOf("", harness));
    const connectionHome = vm ? `${vm.home}/.bubble-ai/connections/${id}/${harness}` : path.join(this.cfg.dir, "connections", id, harness);
    let prepared: PreparedCredential;
    // flags after the command: Codex's provider entry for an Other AI or OpenRouter, as its runs get
    let flags: string[] = [];
    try {
      prepared = await prepareCredential(harness, cred, { fs: files, baseHome, connectionHome });
      // the agent's own account folder, unless the connection brings a folder of its own
      if (!vm) prepared = { ...prepared, env: { ...this.accounts.env(harness, account), ...prepared.env } };
      if (harness === "codex" && cred.kind === "key" && (cred.provider === "custom" || cred.provider === "openrouter")) {
        const model = cred.provider === "custom" ? (cred.model ?? cred.secret.model) : undefined;
        flags = [...codexConnectionArgs({ provider: cred.provider, kind: cred.kind }, prepared.env), ...(model ? ["-m", model] : [])];
      } else if (harness === "codex" && cred.kind === "key") {
        // Codex's own screen reads an OpenAI key only from auth.json (CODEX_API_KEY is for `codex exec`), so it
        // gets one in the connection's folder, as `codex login --with-api-key` writes it
        if (cred.provider !== "openai") throw new Error(`Codex's own screen can't use ${withArticle(providerLabel(cred.provider))} key`);
        await files.write(files.join(connectionHome, "auth.json"), JSON.stringify({ auth_mode: "apikey", OPENAI_API_KEY: cred.secret.key }, null, 2), 0o600);
        for (const name of ["config.toml", "skills", "AGENTS.md", "rules", "prompts"]) await files.link(files.join(baseHome, name), files.join(connectionHome, name)).catch(() => {});
        prepared = { env: { CODEX_HOME: connectionHome }, refreshed: async () => null };
      }
    } catch (err) {
      throw new Error(`couldn't use the ${providerLabel(cred.provider)} connection: ${(err as Error).message}`);
    }
    // its variables in a private file, read by the CLI's own shell only (not left in the shell after it)
    const file = files.join(connectionHome, "terminal.env");
    await files.write(file, Object.entries(prepared.env).map(([k, v]) => `export ${k}=${shellQuote(v)}\n`).join(""), 0o600);
    // a sign-in the CLI renewed goes back to the hub, as a run's does
    const ended = () =>
      void prepared
        .refreshed()
        .then((secret) => secret && this.send({ type: "credential_refreshed", connectionId: cred.connectionId, terminal: true, secret }))
        .catch(() => {});
    return { launch: `(. ${shellQuote(file)}; ${[binary, ...flags.map(shellQuote)].join(" ")})`, ended };
  }

  /** A code was entered for this screen: tell its owner when it was wrong. */
  private codeResult(r: { ok: boolean; lockedOut?: boolean; triesLeft?: number }) {
    if (r.ok) return;
    if (r.lockedOut) this.send({ type: "screen_event", alert: true, text: "Too many wrong codes were entered for this screen, so it stopped taking codes for a while. If that wasn't you, change your Bubble AI password." });
    else if (r.triesLeft !== undefined) this.send({ type: "screen_event", alert: r.triesLeft <= 2, text: `A wrong code was entered for this screen (${r.triesLeft} ${r.triesLeft === 1 ? "try" : "tries"} left before it locks).` });
  }

  /** Someone ran `bubble-ai node screen …` or `bubble-ai node pause/resume`: apply it now. */
  private onLocalChange = () => {
    const before = this.local;
    this.local = this.readLocal();
    const codeChanged = before.code?.hash !== this.local.code?.hash;
    const remoteChanged = JSON.stringify(before.remote) !== JSON.stringify(this.local.remote);
    if (codeChanged || remoteChanged) {
      // a new code (or none) or a new server: whatever the old one opened closes
      this.lock.lockAll();
      this.closeTunnels();
      if (codeChanged) this.terminals.killAll("device:");
      this.computers.stopAll();
    }
    this.applyRemoteServer();
    const switched = before.onForAll !== this.local.onForAll;
    if (switched) this.log(`full access is now ${this.local.onForAll ? "on for the agents set to it" : "off"}`);
    const ownChanged = this.ownCommands(before) !== this.ownCommands(this.local);
    if (ownChanged && !this.ownCommands(this.local)) {
      this.terminals.killAll("device:");
      void this.deviceMcp.close();
    }
    const accessChanged = switched || ownChanged || JSON.stringify(before.fullAccess) !== JSON.stringify(this.local.fullAccess);
    // whatever changed: given and taken back between two looks at the file, it looks the same as before
    this.stopUngiven();
    if (accessChanged) this.watchJobs();
    if (before.shareScreen === this.local.shareScreen && before.paused === this.local.paused) {
      if (accessChanged) this.sendAccess();
      if (codeChanged || remoteChanged || before.rustdesk?.id !== this.local.rustdesk?.id || before.shareFiles !== this.local.shareFiles) void this.sendCapabilities();
      return;
    }
    if (this.local.paused && !before.paused) {
      this.log("paused: stopping agents and computers until `bubble-ai node resume`");
      for (const a of this.aborts.values()) a.abort("paused");
      void this.live?.closeAll();
      void this.computers.closeWindows();
      this.voices.stopAll(`${this.cfg.name} was paused`);
    }
    if (this.local.paused) this.terminals.killAll();
    if (this.local.paused || !this.local.shareScreen) {
      this.computers.stopAll();
      this.closeTunnels();
      this.lock.lockAll();
    }
    if (!before.paused && !this.local.paused) this.log(`this screen is now ${this.local.shareScreen ? "shared with you in Bubble AI (and agents that run here)" : "off"}`);
    if (before.paused && !this.local.paused) this.log("resumed");
    void this.sendCapabilities();
  };

  private async sendCapabilities() {
    const caps = await this.computers.capabilities();
    // its code, picked on an earlier version, still opens what may open here (openTerminal)
    caps.screen = { ok: false, off: true, detail: HOST_CONTROL_REMOVED, ...(this.local.code ? { code: this.local.code.kind } : {}) };
    if (this.local.rustdesk) caps.rustdesk = this.local.rustdesk;
    const apps = await detectRemoteApps().catch(() => []);
    if (apps.length) caps.remoteApps = apps;
    caps.runParts = true;
    caps.getReady = !!this.live;
    caps.startsEarly = this.live && !this.fixedRegistry && this.registry.codex && (await learnCodexHold(this.registry.codex.binary)) ? ["codex"] : [];
    caps.liveVoice = !!this.registry.codex && (await canCarryVoice(this.registry.codex.binary));
    // Bubble AI's own container doesn't hold apps where it can't, so there it says nothing (execute); apps handed
    // to it (tests) are never held to their folder, so whether that works here doesn't matter
    caps.writeLock = this.fixedRegistry || (await writeLockWorks()) || (OWN_CONTAINER ? undefined : false);
    if (CLI !== "bubble-ai") caps.cli = CLI;
    caps.commands = this.commandsHere();
    if (this.apple) {
      caps.apple = await this.apple.status().catch(() => undefined);
      this.appleSent = JSON.stringify(caps.apple ?? null);
    }
    this.caps = caps;
    this.sendAccess();
  }

  /**
   * What this device last said about itself, with what someone here allows as of now. Looking at the rest
   * can take a while (Docker that doesn't answer): a yes or a no doesn't wait for it, and isn't undone by an older look.
   */
  private sendAccess() {
    if (!this.caps) return void this.sendCapabilities();
    this.send({
      type: "capabilities",
      capabilities: {
        ...this.caps,
        paused: this.local.paused,
        // its files, apart from its screen: on unless someone here turned them off
        files: this.local.shareFiles,
        // agents using this device from elsewhere may run commands on it only with full access here
        fullAccess: this.local.onForAll,
        // and its owner may start commands here from Bubble AI
        ownCommands: this.ownCommands(this.local),
        // and the agents someone here gave it to
        fullAccessAgents: Object.entries(this.local.fullAccess).map(([agentId, g]) => ({ agentId, until: g.until, at: g.at })),
      },
    });
  }

  /** Look at the Mac's Apple permissions again; tell the hub when they changed. */
  private async recheckApple() {
    if (!this.apple || this.ws?.readyState !== WebSocket.OPEN) return;
    const now = await this.apple.status(true).catch(() => null);
    if (now && JSON.stringify(now) !== this.appleSent) await this.sendCapabilities();
  }

  start() {
    this.stopped = false;
    this.replaced = [];
    fs.watchFile(this.configFile, { interval: 1000 }, this.onLocalChange);
    if (this.local.paused) this.log("paused: no agent runs or computer use until `bubble-ai node resume`");
    this.applyRemoteServer();
    // a job this device was in the middle of when it stopped is over, and so is what it was given for it
    if (Object.values(this.local.fullAccess).some((g) => g.runId)) {
      changeGiven(this.configFile, (given) => {
        for (const [id, g] of Object.entries(given)) if (g.runId) delete given[id];
      });
      this.local = this.readLocal();
    }
    this.watchJobs();
    this.connect();
  }

  /**
   * Stop: cancel every run, wait (up to `wait` ms) for each to tell the hub it was stopped, then
   * hang up. Without the wait a Ctrl-C would leave the agents "busy" on the hub.
   */
  async stop(wait = 5000) {
    this.stopped = true;
    if (this.signInTimer) clearInterval(this.signInTimer);
    if (this.heldTimer) clearInterval(this.heldTimer);
    if (this.appleTimer) clearInterval(this.appleTimer);
    fs.unwatchFile(this.configFile, this.onLocalChange);
    clearTimeout(this.jobTimer);
    for (const a of this.aborts.values()) a.abort();
    const live = this.live?.closeAll();
    this.computers.stopAll();
    this.logins.stopAll();
    this.modelLogins.stopAll();
    this.voices.stopAll();
    this.closeTunnels();
    this.terminals.killAll();
    void this.deviceMcp.close();
    const windows = this.computers.closeWindows();
    const end = Date.now() + wait;
    while (this.aborts.size && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
    await Promise.all([windows, live]);
    this.ws?.close(1000, DEVICE_QUIT);
  }

  /** Quit without the time to stop properly: the hub at least hears it was on purpose. */
  async leave(wait = 500): Promise<void> {
    this.stopped = true;
    const ws = this.ws;
    if (ws?.readyState !== WebSocket.OPEN) return;
    const closed = new Promise<void>((r) => ws.once("close", () => r()));
    ws.close(1000, DEVICE_QUIT);
    await Promise.race([closed, new Promise((r) => setTimeout(r, wait))]);
  }

  /** Resolves once no agent is running on this device, so a restart doesn't cut one off. */
  async idle(): Promise<void> {
    while (this.aborts.size) await new Promise((r) => setTimeout(r, 2000));
  }

  private connect() {
    const url = this.cfg.hub.replace(/^http/, "ws").replace(/\/+$/, "") + "/ws/node";
    const ws = new WebSocket(url, { headers: { authorization: `Bearer ${this.cfg.token}` } });
    this.ws = ws;
    // a connection can die without closing (the computer slept, the Wi-Fi changed): ask, and start over when nothing answers
    let missed = 0;
    for (const sign of ["open", "message", "ping", "pong"]) ws.on(sign, () => (missed = 0));
    ws.on("pong", (data) => {
      const answered = Number(data.toString());
      const arrived = this.unconfirmed.filter((u) => u.ping <= answered);
      if (!arrived.length) return;
      this.unconfirmed = this.unconfirmed.filter((u) => u.ping > answered);
      const over = arrived.flatMap((u) => u.over).filter((id) => this.begun.delete(id));
      if (over.length) this.saveBegun();
    });
    const beatMs = this.cfg.beatMs ?? BEAT_MS;
    let last = Date.now();
    const beat = setInterval(() => {
      // counted, not timed: a device that was only busy still has the answers waiting to be read
      if (missed >= MISSED_MAX) {
        this.log("no answer from Bubble AI; connecting again");
        return ws.terminate();
      }
      // it slept (or was busy) through several checks: one more unanswered is enough
      missed = Date.now() - last > beatMs * 3 ? MISSED_MAX : missed + 1;
      last = Date.now();
      this.ping(ws);
    }, beatMs);
    ws.on("open", () => {
      this.backoff = 1000;
      this.failures = 0;
    });
    ws.on("message", (raw, isBinary) => {
      if (isBinary) {
        const frame = readTunnelFrame(new Uint8Array(raw as Buffer));
        if (!frame) return;
        if (frame.tunnelId.startsWith(TERM_PREFIX)) this.terminals.write(frame.tunnelId, frame.payload);
        else this.tunnels.get(frame.tunnelId)?.write(frame.payload);
        return;
      }
      let msg: HubToNode;
      try {
        msg = HubToNode.parse(JSON.parse(raw.toString()));
      } catch {
        return;
      }
      this.onMessage(msg);
    });
    ws.on("close", (code, reason) => {
      clearInterval(beat);
      // what it may not have heard is said again on the next connection; it ignores what it knows
      this.outbox.unshift(...this.unconfirmed.splice(0).flatMap((u) => u.m ?? []));
      // live views and tunnels belong to this connection; the hub asks again after a reconnect
      this.computers.stopAll();
      this.closeTunnels();
      // shells keep running for a while, so the person picks up where they were once it's back
      this.terminals.detachAll();
      // the hub can't pass anything on to a call now, or end it
      this.voices.stopAll();
      if (this.stopped) return;
      if (code === 4401) {
        this.log("hub rejected the node token. Create a new node in Bubble AI and run `bubble-ai node start` again.");
        this.stopped = true;
        // full access was given on the device this was: added again, it takes a new yes here
        if (Object.keys(this.readLocal().fullAccess).length) this.changeFullAccess((given) => { for (const id of Object.keys(given)) delete given[id]; });
        void this.live?.closeAll();
        this.onRejected?.(reason.toString() === DEVICE_FORGOTTEN);
        return;
      }
      // another daemon with this token took our place; if it keeps happening the two would replace each other forever
      if (code === 4000) {
        this.replaced = [...this.replaced.filter((t) => Date.now() - t < 60_000), Date.now()];
        if (this.replaced.length >= 2) {
          this.log("another `bubble-ai node start` is running with this device's token (the installed service, perhaps: `bubble-ai service status`). This one stops, so the two don't keep replacing each other.");
          this.stopped = true;
          void this.live?.closeAll();
          this.onReplaced?.();
          return;
        }
      }
      this.log(`disconnected (${code}${reason.length ? ` ${reason}` : ""}); retrying in ${Math.round(this.backoff / 1000)}s`);
      if (++this.failures % 3 === 0 && this.relocate) {
        void this.relocate().then((url) => {
          if (!url || this.stopped) return;
          this.log(`your Bubble AI moved to ${url}; connecting there`);
          this.cfg.hub = url;
          this.api = new WispClient({ url, token: this.cfg.token, timeoutMs: ASK_MS });
          this.backoff = 1000;
        }).catch(() => {});
      }
      setTimeout(() => this.connect(), this.backoff);
      this.backoff = Math.min(this.backoff * 2, 30_000);
    });
    ws.on("error", (err) => this.log(`connection error: ${err.message}`));
  }

  private ping(ws: WebSocket) {
    if (ws.readyState === WebSocket.OPEN) ws.ping(String(++this.pings));
  }

  /** Remember what was just sent until the hub answers a ping sent right after it. */
  private confirm(m: NodeToHub | null, over: string[]) {
    this.unconfirmed.push({ m, ping: this.pings + 1, over });
    this.ping(this.ws!);
  }

  private send(m: NodeToHub) {
    // an app brought up ahead of a message isn't a run: the hub hears nothing about it
    if ("runId" in m && m.runId && this.readying.has(m.runId)) return void (m.type === "run_failed" && this.log(`nothing ready ahead of a message: ${m.error}`));
    // every failed run says why, as a code the chat turns into a fix (Install, Sign in, …)
    if (m.type === "run_failed") m = withReason(m);
    if (m.type === "run_done" || m.type === "run_failed") this.held.delete(m.runId);
    // a run's outcome must reach the hub, or the agent stays "busy" there; so must a renewed sign-in (the old one
    // is dead once a harness renews it) and a finished model sign-in; everything else is a snapshot the hub asks for again
    const must = m.type === "run_done" || m.type === "run_failed" || m.type === "credential_refreshed" || m.type === "model_login_done" || m.type === "shared_signin_renewed";
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(m));
      if (!must) return;
      return this.confirm(m, m.type === "run_done" || m.type === "run_failed" ? [m.runId] : []);
    }
    if (must) {
      this.outbox.push(m);
      if (this.outbox.length > 200) this.outbox.shift();
      if (m.type === "run_done" || m.type === "run_failed") this.log(`hub is away; will report ${m.runId} when it's back`);
    }
  }

  /** The hub is back: deliver what finished while it was away. */
  private flushOutbox() {
    const queued = this.outbox.splice(0);
    for (const m of queued) this.send(m);
    if (queued.length) this.log(`reported ${queued.length} run${queued.length === 1 ? "" : "s"} that finished while the hub was away`);
  }

  /** Which of the commands connectors need are on this device's PATH. */
  private commandsHere(): Record<string, boolean> {
    const wanted = new Set(["node", "npx", "uv", "uvx", "docker", "python3"]);
    for (const c of CONNECTOR_CATALOG) if (c.command) wanted.add(c.command);
    return Object.fromEntries([...wanted].map((cmd) => [cmd, commandExists(cmd)]));
  }

  private async onMessage(msg: HubToNode) {
    if (msg.type === "welcome") {
      const on = this.ws;
      const agents = await this.reach(() => this.api.request<Agent[]>("GET", "/api/node/agents")).catch(() => [] as Agent[]);
      // that connection is over: the next one says hello itself
      if (this.stopped || this.ws !== on) return;
      this.log(`connected to ${this.cfg.hub} as "${this.cfg.name}" hosting ${agents.map((a) => "@" + a.handle).join(", ") || "no agents yet"}`);
      const v = await version();
      if (this.ws !== on || on?.readyState !== WebSocket.OPEN) return;
      const owed = this.outbox.flatMap((m) => (m.type === "run_done" || m.type === "run_failed" ? [m.runId] : []));
      const cut = [...this.begun].filter((id) => !this.held.has(id) && !owed.includes(id));
      this.send({ type: "hello", nodeName: this.cfg.name, agents: agents.map((a) => a.id), version: v, runs: [...this.held, ...owed], cut });
      if (cut.length) this.confirm(null, cut);
      this.flushOutbox();
      this.sendHeld();
      this.heldTimer ??= setInterval(() => this.sendHeld(), RUNS_HELD_MS);
      this.heldTimer.unref?.();
      await this.sendCapabilities();
      // the hub may have restarted: say again which agents have their own screen on the shared computer
      void this.computers.resendAgentScreens?.().catch(() => {});
      // a VM lives here: have its image ready before it's needed. None yet: nothing is fetched or
      // built until one is made and used (an older hub doesn't say, so prepare as before)
      if (!this.local.paused && !this.cfg.noPrepare && msg.vms !== 0) void this.computers.prepareImage(() => void this.sendCapabilities());
      this.send({ type: "discovered", agents: discoverAgents(this.cfg.discoverHome) });
      await this.sendCatalog();
      void this.sendShelf();
      this.signInTimer ??= setInterval(() => void this.refreshSignIns().catch(() => {}), SIGN_IN_CHECK_MS);
      this.signInTimer.unref?.();
      if (this.apple) {
        this.appleTimer ??= setInterval(() => void this.recheckApple().catch(() => {}), APPLE_CHECK_MS);
        this.appleTimer.unref?.();
      }
    } else if (msg.type === "computer") {
      if (msg.computer.kind === "device" && !isFileAction(msg.action)) return this.send({ type: "result", requestId: msg.requestId, ok: false, error: HOST_CONTROL_REMOVED });
      if (this.local.paused) return this.send({ type: "result", requestId: msg.requestId, ok: false, error: `${this.cfg.name} is paused. ${PAUSED_HOW}` });
      // its files (and, with full access here, commands) are one switch; its screen is another, with its code
      const files = isFileAction(msg.action) || msg.action.action === "run";
      if (msg.computer.kind === "device" && files && !this.local.shareFiles) return this.send({ type: "result", requestId: msg.requestId, ok: false, error: `${this.cfg.name} doesn't share its files with agents; only someone at the device can turn that on (\`bubble-ai node files on\`)` });
      if (msg.computer.kind === "device" && !files && !this.local.shareScreen) return this.send({ type: "result", requestId: msg.requestId, ok: false, error: `${this.cfg.name}'s screen is off for agents (a Bubble AI setting, not the computer sleeping). ${SCREEN_OFF_HOW}` });
      // an agent running on this device uses its screen without the code, which guards it from Bubble AI, not from what runs here
      const here = !!msg.agentId && this.runningHere.has(msg.agentId);
      if (msg.computer.kind === "device" && !files && msg.action.action !== "status" && !here && !this.lock.open()) return this.send({ type: "result", requestId: msg.requestId, ok: false, error: `${this.cfg.name}'s screen is locked with its code. Its owner opens it by entering the code in Bubble AI to watch it; agents that run on this device can use it while they work.` });
      // on the shared computer each agent works on its own screen
      this.computers.act(msg.computer, msg.action, msg.computer.kind === "vm" ? msg.screen : undefined).then(
        (result) => {
          this.send({ type: "result", requestId: msg.requestId, ok: true, result });
          if (msg.action.action === "start") this.send({ type: "computer_status", computerId: msg.computer.id, status: "ready", text: "" });
          // someone is signing a harness in on the VM's screen: stop holding its last failure against it
          if (msg.action.action === "signin") this.vmSignInFailed.delete(`${msg.computer.id}\n${msg.action.harness}`);
          // a VM that just came up: tell the hub which harnesses (and models) it has
          if (msg.action.action === "start" && msg.computer.kind === "vm") {
            void this.sendVmCatalog(msg.computer);
            void this.sweepVmConnections(msg.computer);
            // whether it gives agents screens of their own (the hub stops making them take turns)
            void this.computers.agentScreens(msg.computer).then((s) => this.send({ type: "agent_screens", computerId: msg.computer.id, ...s }), () => {});
          }
          if (msg.action.action === "destroy") {
            this.forgetVm(msg.computer.id);
            this.terminals.killAll(`vm:${msg.computer.id}:`);
          }
        },
        (err) => {
          this.send({ type: "result", requestId: msg.requestId, ok: false, error: (err as Error).message });
          if (msg.action.action === "start") this.send({ type: "computer_status", computerId: msg.computer.id, status: "error", text: (err as Error).message });
        },
      );
    } else if (msg.type === "screen_watch") {
      if (!msg.on) return this.computers.unwatch(msg.computer.id);
      if (msg.computer.kind === "device") return;
      if (this.local.paused) return;
      this.computers.watch(
        msg.computer,
        msg.fps ?? 2,
        (f) => this.send({ type: "screen_frame", computerId: msg.computer.id, ...f }),
        (error) => this.send({ type: "computer_status", computerId: msg.computer.id, status: "error", text: error }),
      );
    } else if (msg.type === "tunnel_open") {
      const { tunnelId } = msg;
      if (msg.computer.kind === "device") return this.send({ type: "tunnel_closed", tunnelId, error: HOST_CONTROL_REMOVED });
      if (this.local.paused) return this.send({ type: "tunnel_closed", tunnelId, error: this.local.paused ? "the device is paused" : "the screen is off" });
      const forget = () => {
        if (this.codeTunnels.delete(tunnelId)) this.lock.lock(`tunnel:${tunnelId}`);
      };
      this.computers
        .tunnel(
          msg.computer,
          (data) => {
            if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(tunnelFrame(tunnelId, data));
          },
          (error) => {
            this.tunnels.delete(tunnelId);
            forget();
            this.send({ type: "tunnel_closed", tunnelId, error });
          },
          msg.computer.kind === "vm" ? msg.screen : undefined,
        )
        .then(
          (t) => {
            this.tunnels.set(tunnelId, t);
            this.send({ type: "tunnel_ready", tunnelId });
          },
          (err) => {
            forget();
            this.send({ type: "tunnel_closed", tunnelId, error: (err as Error).message });
          },
        );
    } else if (msg.type === "term_open") {
      void this.openTerminal(msg);
    } else if (msg.type === "term_resize") {
      this.terminals.resize(msg.termId, msg.cols, msg.rows);
    } else if (msg.type === "term_close") {
      const opening = this.openingTerms.get(msg.termId);
      if (opening) Object.assign(opening, { gone: true, end: msg.end });
      else this.terminals.detach(msg.termId, msg.end);
    } else if (msg.type === "tunnel_close") {
      this.tunnels.get(msg.tunnelId)?.close();
      this.tunnels.delete(msg.tunnelId);
      if (this.codeTunnels.delete(msg.tunnelId)) this.lock.lock(`tunnel:${msg.tunnelId}`);
    } else if (msg.type === "screen_unlock") {
      // no screen opens with it any more, but a server from before that asks for the code with a yes to an agent using the files here
      const r = this.lock.check(msg.code);
      this.codeResult(r);
      this.send(r.ok ? { type: "result", requestId: msg.requestId, ok: true, result: { until: msg.until } } : { type: "result", requestId: msg.requestId, ok: false, error: r.error });
    } else if (msg.type === "screen_lock") {
      this.lock.lock(msg.purpose);
    } else if (msg.type === "discover") {
      this.send({ type: "discovered", agents: discoverAgents(this.cfg.discoverHome) });
    } else if (msg.type === "refresh") {
      await this.refresh();
    } else if (msg.type === "install_harness") {
      if (this.local.paused) return this.send({ type: "result", requestId: msg.requestId, ok: false, error: `${this.cfg.name} is paused` });
      this.installOnce(msg.harness).then(
        async (output) => {
          const connected = msg.credential ? await this.connectInstalled(msg.harness, msg.credential) : null;
          await this.refresh();
          this.send({ type: "result", requestId: msg.requestId, ok: true, result: { output, ...(connected ? { connected } : {}) } });
        },
        (err) => this.send({ type: "result", requestId: msg.requestId, ok: false, error: (err as Error).message }),
      );
    } else if (msg.type === "apple") {
      const { requestId, op } = msg;
      if (!this.apple) return this.send({ type: "result", requestId, ok: false, error: "Apple apps need a Mac" });
      if (this.local.paused && op.op !== "status" && op.op !== "icons") return this.send({ type: "result", requestId, ok: false, error: `${this.cfg.name} is paused` });
      this.apple.handle(op).then(
        (result) => {
          this.send({ type: "result", requestId, ok: true, result });
          // a permission asked for or a send tried may have changed what the hub should show
          if (op.op === "request_permission" || op.op === "status" || op.op === "messages_send") void this.recheckApple().catch(() => {});
        },
        (err) => {
          this.send({ type: "result", requestId, ok: false, error: (err as Error).message });
          void this.recheckApple().catch(() => {});
        },
      );
    } else if (msg.type === "device_mcp") {
      const { requestId } = msg;
      if (this.local.paused) return this.send({ type: "result", requestId, ok: false, error: `${this.cfg.name} is paused` });
      if (!builtInCommand(msg.spec) && !this.ownCommands()) return this.send({ type: "result", requestId, ok: false, error: this.ownCommandsOff });
      this.deviceMcp.handle(msg.connectorId, msg.spec, msg.op, msg.tool, msg.args).then(
        (result) => this.send({ type: "result", requestId, ok: true, result }),
        (err) => this.send({ type: "result", requestId, ok: false, error: (err as Error).message.slice(0, 1000) }),
      );
    } else if (msg.type === "read_agent") {
      const agent = readDiscovered(msg.key, this.cfg.discoverHome);
      this.send(agent ? { type: "result", requestId: msg.requestId, ok: true, result: agent } : { type: "result", requestId: msg.requestId, ok: false, error: "that agent isn't on this device anymore" });
    } else if (msg.type === "update") {
      // finishing writes the update marker, and `bubble-ai node start` restarts once agents are done
      runUpdate(undefined, { log: this.log }).then(
        (result) => this.send({ type: "result", requestId: msg.requestId, ok: true, result }),
        (err) => this.send({ type: "result", requestId: msg.requestId, ok: false, error: (err as Error).message }),
      );
    } else if (msg.type === "model_login") {
      try {
        if (msg.op === "start") {
          if (this.local.paused) throw new Error(`${this.cfg.name} is paused`);
          if (!msg.provider || !msg.harness) throw new Error("which provider and harness to sign in with?");
          this.log(`signing in to ${providerLabel(msg.provider)} with ${harnessLabel(msg.harness)} for the hub`);
          this.send({ type: "result", requestId: msg.requestId, ok: true, result: this.modelLogins.start(msg.loginId, msg.provider, msg.harness, this.registry[msg.harness]?.binary) });
        } else if (msg.op === "input") this.send({ type: "result", requestId: msg.requestId, ok: true, result: this.modelLogins.input(msg.loginId, msg.text ?? "") });
        else {
          this.modelLogins.cancel(msg.loginId);
          this.send({ type: "result", requestId: msg.requestId, ok: true, result: { ok: true } });
        }
      } catch (err) {
        this.send({ type: "result", requestId: msg.requestId, ok: false, error: (err as Error).message });
      }
    } else if (msg.type === "signin_import") {
      try {
        this.log("sharing this computer's Codex sign-in with the hub");
        this.send({ type: "result", requestId: msg.requestId, ok: true, result: importCodexSignin() });
      } catch (err) {
        this.send({ type: "result", requestId: msg.requestId, ok: false, error: (err as Error).message });
      }
    } else if (msg.type === "shared_signins") {
      this.sharedSignins.update(msg.signins);
    } else if (msg.type === "computer_catalog") {
      void this.sendVmCatalog(msg.computer, true);
    } else if (msg.type === "connections_keep") {
      this.keepConnections = new Set(msg.connectionIds.map(safeId));
      this.sweepConnections();
      for (const c of msg.computers) void this.sweepVmConnections(c);
    } else if (msg.type === "harness_settings" || msg.type === "harness_settings_change" || msg.type === "harness_skill" || msg.type === "harness_open_config" || msg.type === "harness_account") {
      this.harnessSettings(msg).then(
        (result) => this.send({ type: "result", requestId: msg.requestId, ok: true, result }),
        (err) => this.send({ type: "result", requestId: msg.requestId, ok: false, error: (err as Error).message }),
      );
    } else if (msg.type === "memory_ask") {
      if (this.local.paused) return this.send({ type: "result", requestId: msg.requestId, ok: false, error: `${this.cfg.name} is paused` });
      this.askForMemory(msg).then(
        (answer) => this.send({ type: "result", requestId: msg.requestId, ok: true, result: { answer } }),
        (err) => this.send({ type: "result", requestId: msg.requestId, ok: false, error: (err as Error).message }),
      );
    } else if (msg.type === "voice_start") {
      if (this.local.paused) return this.send({ type: "result", requestId: msg.requestId, ok: false, error: `${this.cfg.name} is paused` });
      this.startVoice(msg).then(
        (sdp) => this.send({ type: "result", requestId: msg.requestId, ok: true, result: { sdp } }),
        (err) => this.send({ type: "result", requestId: msg.requestId, ok: false, error: (err as Error).message }),
      );
    } else if (msg.type === "voice_say") {
      this.voices.say(msg.voiceId, msg.text, msg.quiet);
    } else if (msg.type === "voice_stop") {
      this.voices.stop(msg.voiceId);
    } else if (msg.type === "run") {
      const { runId } = msg.run;
      if (msg.run.ready || msg.run.early) {
        if (this.local.paused || !this.live) return;
        this.readying.add(runId);
        this.held.add(runId);
        void this.lanes.run(msg.run.agentId, "main", () => this.execute(msg.run)).catch(() => {}).finally(() => {
          this.readying.delete(runId);
          this.held.delete(runId);
          if (this.begun.delete(runId)) this.saveBegun();
        });
        return;
      }
      this.held.add(runId);
      if (this.local.paused) return this.send({ type: "run_failed", runId: msg.run.runId, error: `${this.cfg.name} is paused; ask again once someone resumes it there` });
      // one at a time in a lane, so its harness session stays consistent; sessions opened beside the
      // main chat have lanes of their own and go on at the same time
      this.lanes
        .run(msg.run.agentId, msg.run.lane ?? "main", () => this.execute(msg.run))
        .catch((err) => {
          if (this.held.has(runId)) this.send({ type: "run_failed", runId, error: (err as Error).message });
        });
    } else if (msg.type === "early_drop") {
      // it may still be waiting its turn: then it never starts
      this.unsaid.add(msg.runId);
      setTimeout(() => this.unsaid.delete(msg.runId), 30_000).unref?.();
      void this.live?.dropEarly(msg.runId);
    } else if (msg.type === "cancel") {
      const abort = this.aborts.get(msg.runId);
      if (abort) abort.abort();
      // still waiting its turn, or being set up: it never starts
      else if (this.held.has(msg.runId)) this.send({ type: "run_failed", runId: msg.runId, error: "cancelled" });
    } else if (msg.type === "full_access_off") {
      // turned off already: nothing to write
      if (this.readLocal().fullAccess[msg.agentId]) this.changeFullAccess((given) => delete given[msg.agentId]);
    } else if (msg.type === "steer") {
      const steer = this.steers.get(msg.runId);
      void Promise.resolve(steer?.(msg.text) ?? false)
        .catch(() => false)
        .then((ok) => this.send({ type: "result", requestId: msg.requestId, ok }));
    } else if (msg.type === "review") {
      const answer = (p: Promise<unknown>) =>
        p.then(
          (r) => this.send({ type: "git_done", requestId: msg.requestId, ok: true, output: JSON.stringify(r) }),
          (err) => this.send({ type: "git_done", requestId: msg.requestId, ok: false, output: (err as Error).message }),
        );
      const w = { repo: msg.repo, branch: msg.branch, base: msg.base };
      if (msg.what === "diff") void answer(branchDiff(this.cfg.dir, w));
      else if (msg.what === "files") void answer(branchFiles(this.cfg.dir, w));
      else if (msg.what === "file") void answer(branchFiles(this.cfg.dir, { ...w, file: msg.file ?? "" }));
      else {
        // the scripts are whatever the branch says they are
        if (!this.ownCommands()) return void answer(Promise.reject(new Error(this.ownCommandsOff)));
        this.log(`running checks on ${msg.branch}`);
        void answer(runChecks(this.cfg.dir, w));
      }
    } else if (msg.type === "merge") {
      this.log(`merging ${msg.branch} into ${msg.base}`);
      mergeBranch(this.cfg.dir, msg).then(
        (output) => this.send({ type: "git_done", requestId: msg.requestId, ok: true, output }),
        (err) => this.send({ type: "git_done", requestId: msg.requestId, ok: false, output: (err as Error).message }),
      );
    }
  }

  /** Tell the hub which runs are here (only while connected: on reconnect it hears it again first thing). */
  private sendHeld() {
    if (this.ws?.readyState === WebSocket.OPEN) this.send({ type: "runs_held", runIds: [...this.held] });
  }

  private async execute(run: RunRequest) {
    if (!this.held.has(run.runId)) return; // stopped while it waited
    // `bubble-ai node pause` while this run waited its turn behind another: it doesn't start either
    if (this.local.paused) return this.send({ type: "run_failed", runId: run.runId, error: `${this.cfg.name} is paused; ask again once someone resumes it there` });
    if (this.stopped) return this.send({ type: "run_failed", runId: run.runId, error: `${this.cfg.name} was stopped before this run started` });
    let agents: Agent[];
    try {
      agents = await this.reach(() => this.api.request<Agent[]>("GET", "/api/node/agents"));
    } catch (err) {
      // the hub didn't answer: say so, instead of claiming the agent isn't assigned here
      return this.send({ type: "run_failed", runId: run.runId, error: hubUnreachableMessage(this.cfg.name, this.cfg.hub, err) });
    }
    const agent = agents.find((a) => a.id === run.agentId);
    if (!agent) return this.send({ type: "run_failed", runId: run.runId, error: "agent is not assigned to this node" });
    const adapter = this.registry[agent.harness];
    if (!adapter) return this.send({ type: "run_failed", runId: run.runId, error: `no headless adapter for ${agent.harness} yet; connect it with wisp-mcp instead` });

    // its VM, when it has one here: it runs inside it (started now), or gets its browser (the VM starts on first use)
    let vm: DockerVm | null = null;
    if (run.computer?.kind === "vm") {
      try {
        vm = await this.computers.vm(run.computer);
        if (run.inComputer) await vm?.ready();
        else await vm?.identityReady();
      } catch (err) {
        if (run.inComputer) return this.send({ type: "run_failed", runId: run.runId, error: `couldn't start ${run.computer.name}: ${(err as Error).message}` });
        vm = null;
      }
    }
    const inside = !!run.inComputer && !!vm;
    if (run.inComputer && !vm) return this.send({ type: "run_failed", runId: run.runId, error: "its computer isn't a VM on this device" });
    // the model connection the hub sent, if the harness can use it (an older hub sends none)
    const support = run.credential ? credentialSupport(agent.harness, run.credential.provider, run.credential.kind) : null;
    if (run.credential && !support) this.send({ type: "run_event", runId: run.runId, event: { type: "notice", text: `${harnessLabel(agent.harness)} can't use the ${providerLabel(run.credential.provider)} connection, so it ran on its own sign-in here.` } });
    // with a connection it needs no sign-in of its own in there
    if (inside && !support) {
      const signed = await vm!.signedIn(agent.harness).catch(() => null);
      if (signed === false) {
        const label = harnessLabel(agent.harness);
        return this.send({ type: "run_failed", runId: run.runId, error: `${label} isn't signed in on ${run.computer!.name} yet. Open @${agent.handle}'s page → Computer and press "Sign in to ${label}" (you only do this once).` });
      }
    }

    // the device owner decides whether "full" access is allowed here, not the hub; inside its own VM the VM is the sandbox
    let access: AccessLevel = agent.settings?.access ?? "edit";
    const given = inside || run.bare ? null : this.givenFor(agent.id, run);
    const forJob = given?.until === "job";
    if (inside) access = access === "read-only" ? "read-only" : "full";
    else if (forJob) access = "full";
    else if (access === "full" && !this.readLocal().onForAll && !given) {
      access = "edit";
      this.send({ type: "run_event", runId: run.runId, event: { type: "status", text: `Full access is off on ${this.cfg.name}; running with edit access. ${this.fullAccessHow}` } });
    }
    // an app that doesn't keep itself to its folder is held to it here, or doesn't start. In Bubble AI's own
    // container, where none of a person's files are, it works as it always has when it can't be held
    const loose = !inside && access !== "full" && !limitsItself(agent.harness) && !this.fixedRegistry;
    const locked = loose && (await writeLockWorks());
    if (loose && !locked && !OWN_CONTAINER) {
      // a server from before 0.1.24 has no card for this, and no page to say yes on. Only its own "not found" says so
      const older = await this.api.driveHasPdf().then(() => false, (e) => e instanceof WispError && e.status === 404);
      return this.send({ type: "run_failed", runId: run.runId, error: `${harnessLabel(agent.harness)} can't be kept to its own folder on ${this.cfg.name}, so it only works there with full access. ${older ? "To allow that, first update Bubble AI on the computer your server runs on." : this.fullAccessHow}` });
    }

    // an agent with a VM here works in the folder it shares with the VM, so files go both ways
    // on the shared computer each agent has its own working folder in the shared files, which the others can still open
    const vmFiles = run.computer ? this.computers.vmFiles(run.computer) : null;
    let cwd = vmFiles ? ((run.computer!.config as VmConfig).shared ? path.join(vmFiles, agentFolder(this.cfg.dir, agent)) : vmFiles) : path.join(this.cfg.dir, "agents", agentFolder(this.cfg.dir, agent));
    try {
      // inside its VM, made in there: the shared folder is the agent's to change, links included
      if (inside) cwd !== vm!.filesDir && (await vm!.ownFolder(vm!.vmPath(cwd)));
      else fs.mkdirSync(cwd, { recursive: true });
    } catch (err) {
      return this.send({ type: "run_failed", runId: run.runId, error: `couldn't make its working folder: ${(err as Error).message}` });
    }
    // coding tasks run in their own checkout of the team repo, on the task's branch
    if (run.workspace) {
      try {
        cwd = inside ? await prepareClone(this.cfg.dir, vm!, run.workspace, (text) => this.send({ type: "run_event", runId: run.runId, event: { type: "notice", text } })) : await prepareCheckout(this.cfg.dir, agentFolder(this.cfg.dir, agent), run.workspace);
        this.send({ type: "run_event", runId: run.runId, event: { type: "status", text: `Working in ${run.workspace.mode === "work" ? "" : "a read-only checkout of "}branch ${run.workspace.branch}` } });
      } catch (err) {
        return this.send({ type: "run_failed", runId: run.runId, error: `couldn't set up the repo: ${(err as Error).message}` });
      }
    }
    // each chat (a new one starts after a quiet break) is its own harness session
    const sessionKey = `${agent.id}:${run.channelId}:${run.threadId ?? "main"}${run.conversation ? `:${run.conversation}` : ""}`;
    // a session another harness made can't be continued by this one: it switched, so the reply starts fresh
    if (this.sessions[sessionKey] && (this.sessionHarness[sessionKey] ?? agent.harness) !== agent.harness) {
      delete this.sessions[sessionKey];
      writeJson(this.sessionsFile, this.sessions);
    }
    // the connection goes where the harness reads it: its environment, or a folder of its own (kept, for resuming)
    let credential: PreparedCredential | null = null;
    let usedConnection: string | null = null;
    // the harness's own folders for this run: its account's, and its connection's
    const ownHomes = !inside && HARNESS_SPECS[agent.harness] ? [this.accounts.dir(agent.harness, this.accounts.accountOf(agent.id, agent.harness))] : [];
    if (run.credential && support) {
      const used = safeId(run.credential.connectionId);
      this.keepConnections?.add(used);
      this.connectionsInUse.set(used, (this.connectionsInUse.get(used) ?? 0) + 1);
      usedConnection = used;
      try {
        const baseHome = inside ? `${vm!.home}/${VM_HARNESS_DIR[agent.harness] ?? ".config"}` : this.accounts.dir(agent.harness, this.accounts.accountOf(agent.id, agent.harness));
        const connectionHome = inside ? `${vm!.home}/.bubble-ai/connections/${safeId(run.credential.connectionId)}/${agent.harness}` : path.join(this.cfg.dir, "connections", safeId(run.credential.connectionId), agent.harness);
        if (!inside) ownHomes.push(connectionHome);
        credential = await prepareCredential(agent.harness, run.credential, { fs: inside ? vmCredentialFs(vm!) : localCredentialFs, baseHome, connectionHome });
      } catch (err) {
        this.connectionDone(usedConnection);
        return this.send({ type: "run_failed", runId: run.runId, error: `couldn't use the ${providerLabel(run.credential.provider)} connection: ${(err as Error).message}` });
      }
    }
    if (!this.held.has(run.runId)) return this.connectionDone(usedConnection);
    const abort = new AbortController();
    this.aborts.set(run.runId, abort);
    this.begun.add(run.runId);
    this.saveBegun();
    this.log(`@${agent.handle} (${adapter.label}) working on ${run.runId}${inside ? ` inside ${run.computer!.name}` : ""}`);
    // what its person pointed at or attached, for the model to see with the message: fetched as the agent while the rest is set up
    const asAgent = new WispClient({ url: this.cfg.hub, token: this.cfg.token, agentId: agent.id });
    const fetched = loadPictures(run.bare ? [] : (run.images ?? []).slice(0, MAX_RUN_IMAGES), (id) => asAgent.downloadFile(id), { signal: abort.signal, log: (l) => this.log(`@${agent.handle}: ${l}`) });
    let mcp: McpServerSpec | undefined, browser: McpServerSpec | undefined;
    try {
      // a bare run only answers: no tools of any kind, so their descriptions cost nothing
      // its person shares their Mac with it: the request's name carries its key, and BUBBLE_MAC says which
      // tools it lists, so an app kept open between messages starts afresh when that changes
      const named = run.macKey ? `${run.runId}.${run.macKey}` : run.runId;
      if (!run.bare) mcp = inside ? await this.vmMcpSpec(agent.id, named, vm!) : await this.mcpSpec(agent.id, named);
      // an app that can't look tools up by itself gets the everyday ones, and the rest by name
      if (mcp && !(adapter.findsTools?.(run.credential) ?? false)) mcp = { ...mcp, env: { ...mcp.env, BUBBLE_TOOLS: "lean" } };
      if (mcp && run.macKey) mcp = { ...mcp, env: { ...mcp.env, BUBBLE_MAC: run.macMode ?? "together" } };
      // Bubble AI's tools run outside the app's own limits, so they keep to the same folders, and offer to ask for more
      if (mcp && !inside && access !== "full") mcp = { ...mcp, env: { ...mcp.env, BUBBLE_SAVE_DIRS: JSON.stringify([cwd, ...namedFolders(readJson<Partial<NodeConfig>>(this.configFile, {}).agentFolders ?? this.cfg.agentFolders), os.tmpdir()]), BUBBLE_ASK_FULL: "1" } };
      // the VM's Chrome as page-element tools, run inside the VM either way
      if (vm && !run.bare) {
        const browserBin = vm.user === "warren" ? "warren-browser-mcp" : "wisp-browser-mcp";
        // on the shared computer, on the agent's own screen with its own browser profile (an older image ignores it)
        browser = inside ? await this.vmBrowserSpec(agent.id, run.runId, vm, browserBin) : await this.lazyBrowser(agent.id, run.runId, vm, browserBin);
      }
    } catch (err) {
      this.aborts.delete(run.runId);
      return this.send({ type: "run_failed", runId: run.runId, error: `couldn't set up its tools: ${(err as Error).message}` });
    }
    // stopping the engine's `exec` doesn't stop what it started in the VM
    if (inside) abort.signal.addEventListener("abort", () => void vm!.stopRun(run.runId), { once: true });

    // a connector whose command isn't here can't start; say so rather than let the harness fail quietly (inside a VM the VM has its own tools)
    let connectors = run.bare ? [] : (run.connectors ?? []);
    if (run.bare) access = "read-only";
    if (!inside) {
      // a command someone typed in Bubble AI, not one of its own apps, takes a yes here
      const own = this.ownCommands();
      const unasked = connectors.filter((c) => c.kind === "mcp-stdio" && !own && !builtInCommand(c));
      if (!own)
        connectors = connectors.map((c) => {
          const risky = c.kind === "secret" ? Object.keys(c.env ?? {}).filter((k) => !looksLikeKey(k)) : [];
          if (!risky.length) return c;
          this.send({ type: "run_event", runId: run.runId, event: { type: "notice", text: `Saved key ${risky.join(", ")} wasn't used: its name isn't one keys have (like STRIPE_KEY or GITHUB_TOKEN), and some others change how programs start. ${this.ownCommandsOff}.` } });
          return { ...c, env: Object.fromEntries(Object.entries(c.env!).filter(([k]) => !risky.includes(k))) };
        });
      const missing = connectors.filter((c) => c.kind === "mcp-stdio" && c.command && (unasked.includes(c) || !commandExists(c.command)));
      for (const c of missing) {
        const text = `Connected app ${c.name} didn't start: ${unasked.includes(c) ? `${this.ownCommandsOff}.` : `"${c.command}" isn't installed on ${this.cfg.name}.`}`;
        this.log(`@${agent.handle}: ${text}`);
        this.send({ type: "run_event", runId: run.runId, event: { type: "notice", text } });
      }
      connectors = connectors.filter((c) => !missing.includes(c));
      if (access !== "full") connectors = connectors.map((c) => this.inOwnFolder(c));
      connectors = connectors.map((c) => located(c));
    }

    // a chat with a harness that can stay open (Claude Code, Hermes) keeps its process between messages
    // (live-sessions.ts, keepsOpen). Not for a job someone gave full access for: a process kept after it
    // would still have it. Nor held with the VM's browser, whose stand-in belongs to one run
    const live = this.live && keepsOpen(adapter, run, inside) && !forJob && !(locked && browser) ? this.live : null;
    // brought up when a call was started, before this chat had begun
    const ahead = !!run.ready || !!run.early;
    if (live && !ahead && run.conversation && !run.threadId && !this.sessions[sessionKey]) this.adoptReady(`${agent.id}:${run.channelId}:main:next`, sessionKey);
    if (ahead && (!live || access === "full")) {
      this.aborts.delete(run.runId);
      return this.connectionDone(usedConnection);
    }
    // what this run adds to the chat, a process kept from before wouldn't know
    if (!live && !run.fresh && !run.bare) await this.live?.drop(sessionKey);
    // held to its folder, it would hold its tools too: connectors and the VM's browser run outside, as they do for other apps
    const before = live ? this.keptOutside.get(sessionKey) : undefined;
    const outside = locked ? (before?.cwd === cwd ? before.hold() : new OutsideTools(cwd)) : null;
    if (outside) {
      try {
        if (browser) browser = await outside.standIn(browser);
        connectors = await Promise.all(connectors.map(async (c) => (c.kind === "mcp-stdio" && c.command ? { ...c, ...(await outside.standIn({ command: c.command, args: c.args ?? [], env: c.env ?? {} })) } : c)));
      } catch (err) {
        outside.close();
        this.aborts.delete(run.runId);
        this.connectionDone(usedConnection);
        return this.send({ type: "run_failed", runId: run.runId, error: `couldn't set up its tools: ${(err as Error).message}` });
      }
    }

    // a Hermes that works through a service can't be held where the person's own is: that one has no limits
    let hermesHome: ReturnType<HermesHomes["take"]> | undefined;
    try {
      if (outside && agent.harness === "hermes" && (await hermesService(adapter.binary ?? "hermes"))) hermesHome = this.hermesHomes.take(run.fresh || run.bare ? null : sessionKey);
    } catch (err) {
      outside?.close();
      this.aborts.delete(run.runId);
      this.connectionDone(usedConnection);
      return this.send({ type: "run_failed", runId: run.runId, error: (err as Error).message });
    }

    const shelved: string[] = [];
    // did the harness get going (text, a tool call)? A resumed session that failed after that isn't rerun from scratch
    let progressed = false;
    // the agent's own account of its harness here (its folder), unless it runs inside its VM; then its connection, which wins
    // "Can edit files": the harness's own tools change only the working folder, the folders named at this device, and a package cache
    const cacheDir = path.join(this.cfg.dir, "cache");
    const folders = access === "edit" && !inside ? [...namedFolders(readJson<Partial<NodeConfig>>(this.configFile, {}).agentFolders ?? this.cfg.agentFolders), cacheDir] : undefined;
    if (folders) fs.mkdirSync(cacheDir, { recursive: true });
    const lock = outside ? this.lockFor(agent.harness, ownHomes, folders ? [cwd, ...folders] : [], outside, hermesHome && { dir: hermesHome.dir, from: credential?.env.HERMES_HOME ?? ownHomes[0] }) : undefined;
    this.heldSignIns.checkAll();
    const itsOwn = (lock?.parts ?? []).map((p) => p.dir);
    const signIn = itsOwn.length ? this.heldSignIns.hold(itsOwn) : null;
    const runEnv: Record<string, string> = Object.assign(inside ? {} : this.accounts.env(agent.harness, this.accounts.accountOf(agent.id, agent.harness)), ...connectors.filter((c) => c.kind === "secret").map((c) => c.env ?? {}), credential?.env ?? {}, outside ? { TMPDIR: outside.scratch } : {});
    // what the owner needs to take the keyboard in this thread: the same session, folder and sign-in
    const startLive = async (i: RunInput) => this.keepOpen(await adapter.live!(i), sessionKey, { outside, signIn: itsOwn.length ? this.heldSignIns.hold(itsOwn) : null, fullFor: access === "full" ? agent.id : null });
    const runOnce = (input: RunInput, onEvent: (e: AdapterEvent) => void) =>
      run.early ? this.startEarly(live!, sessionKey, input, run.runId) : run.ready ? live!.ready(sessionKey, input, startLive).then(() => ({ finalText: "", sessionId: null })) : live ? runLiveOrOnce({ pool: live, key: sessionKey, input, onEvent, runId: run.runId, start: startLive, once: () => adapter.run(input, onEvent), progressed: () => progressed, log: (l) => this.log(`@${agent.handle}: ${l}`) }) : adapter.run(input, onEvent);
    // an app with no place for instructions gets them in the chat: once, then only what changed in
    // them, and all of it again when it has scrolled far enough back to be forgotten
    const rules = run.system ?? "";
    const heard = this.toldRules.get(sessionKey);
    const resumeId = run.fresh ? null : (this.sessions[sessionKey] ?? null);
    const known = !!resumeId && heard?.session === resumeId && heard.turns < RETELL_RULES_AFTER;
    // a background check can run on its own (usually smaller) model; fast mode is the agent's, for its own model
    // on a connection with no model picked: the one the hub chose from what the connection offers
    const model = run.model ?? agent.model ?? (credential ? run.credential?.model : undefined) ?? null;
    let pictures = await fetched;
    /** the prompt says the model can't see them */
    let unseen = false;
    const withoutPictures = () => {
      pictures = [];
      unseen = true;
    };
    const modelKey = `${agent.harness} ${(credential && run.credential?.connectionId) || ""} ${model ?? ""}`;
    if (pictures.length && this.blind.has(modelKey)) withoutPictures();
    const silence = new SilenceWatch({ maxMs: this.cfg.silentMs, stopMs: this.cfg.stuckMs });
    const attempt = async (sessionId: string | null) =>
      runOnce(
        {
          ...runPrompt(unseen ? { ...run, prompt: `${run.prompt}\n\n${CANT_SEE_PICTURES}` } : run, sessionId, adapter.systemPrompt === true, known ? heard!.rules : null),
          ...(pictures.length ? { images: pictures } : {}),
          cwd,
          model,
          effort: run.effort ?? (run.model ? null : (agent.settings?.effort ?? null)),
          fast: run.model ? false : (agent.settings?.fast ?? false),
          // off unless the device owner turned it on: the person's own plugins skip Bubble AI's screen switch and approvals
          ownPlugins: agent.settings?.ownPlugins === true,
          access,
          // the harness's own mode and settings the agent picked; each adapter applies only what it knows, never past `access`
          // (full access for one job: the harness's own way of skipping its checks, whatever mode it works in otherwise)
          mode: run.bare || forJob ? null : (agent.settings?.mode ?? null),
          harnessSettings: run.bare ? null : (agent.settings?.harnessSettings ?? null),
          folders,
          lock,
          sessionId,
          mcp,
          browser,
          // MCP connectors go to the harness's own config; secrets go in its environment
          connectors: connectors.filter((c: ConnectorSpec) => c.kind !== "secret"),
          env: folders ? { ...cacheEnv(cacheDir), ...runEnv } : runEnv,
          launch: inside ? vm!.launcher(run.runId, agent.id) : undefined,
          place: inside ? vmPlace(vm!) : undefined,
          connection: credential && run.credential ? { provider: run.credential.provider, kind: run.credential.kind } : undefined,
          signal: abort.signal,
          heard: (going) => silence.heard(going),
          onSteerable: (steer) => {
            this.steers.set(run.runId, steer);
            this.send({ type: "run_steerable", runId: run.runId });
          },
          options: this.cfg.harnessOptions?.[agent.harness],
        },
        (said) => {
          silence.heard();
          // a stuck app that was left behind: what it still says is nobody's
          if (this.aborts.get(run.runId) !== abort) return;
          const e = byOwnName(said, shelved);
          if (e.type === "commands") return void this.learnCommands(agent.harness, inside ? run.computer!.id : null, e.commands);
          if (e.type === "session") {
            // a fresh run is never continued, so there's nothing to remember
            if (run.fresh) return;
            // only the chat going on now is ever continued: earlier chats' sessions (and the one from before chats split) go
            if (run.conversation) {
              const base = sessionKey.slice(0, -(run.conversation.length + 1));
              for (const k of Object.keys(this.sessions)) if (k === base || (k.startsWith(`${base}:`) && k !== sessionKey)) {
                delete this.sessions[k];
                delete this.sessionHarness[k];
              }
            }
            this.sessions[sessionKey] = e.id;
            writeJson(this.sessionsFile, this.sessions);
            this.sessionHarness[sessionKey] = agent.harness;
            writeJson(path.join(this.cfg.dir, "session-harness.json"), this.sessionHarness);
          } else {
            if (e.type === "text" || e.type === "tool_call" || e.type === "tool_result") progressed = true;
            // about to be asked again without the picture; if not, the run fails with these same words
            if (e.type === "error" && pictures.length && !progressed && pictureRefused(e.message)) return;
            this.send({ type: "run_event", runId: run.runId, event: e });
          }
        },
      );

    // a sign-in the harness renewed during the run goes back to the hub, or the next run anywhere uses a dead one.
    // Before the run's outcome: the outcome is what lets the hub hand the sign-in to the next run waiting.
    const reportRenewal = async () => {
      if (!credential || !run.credential) return;
      const renewed = await credential.refreshed().catch(() => null);
      if (!renewed) return;
      this.send({ type: "credential_refreshed", connectionId: run.credential.connectionId, runId: run.runId, secret: renewed });
      this.log(`@${agent.handle}: ${providerLabel(run.credential.provider)} sign-in renewed; sent to the hub`);
    };

    /** A message is never lost to its picture: when that's what was turned down, it's asked again without. */
    const answer = async (sessionId: string | null) => {
      if (abort.signal.aborted) throw new Error("cancelled"); // stopped while the pictures were on their way
      try {
        return await attempt(sessionId);
      } catch (err) {
        const message = (err as Error).message;
        if (!pictures.length || abort.signal.aborted || progressed || signInProblem(agent.harness, message) || !this.blind.refused(modelKey, message)) throw err;
        this.log(`@${agent.handle}: the picture was turned down (${message}); trying without it`);
        this.send({ type: "run_event", runId: run.runId, event: { type: "status", text: NO_PICTURE } });
        withoutPictures();
        // the harness may keep the picture in its session and send it again with every message, so this goes on in a new one, with the conversation so far
        delete this.sessions[sessionKey];
        return attempt(null);
      }
    };

    if (!inside) this.runningHere.set(agent.id, (this.runningHere.get(agent.id) ?? 0) + 1);
    if (!inside && access === "full") {
      this.fullRuns.set(run.runId, { agentId: agent.id, job: forJob });
      if (forJob) this.changeFullAccess((all) => all[agent.id]?.approvalId === given.approvalId && (all[agent.id].runId = run.runId));
      // taken back, or turned off, between the look above and here
      else if (!this.readLocal().onForAll && !this.givenFor(agent.id, run)) abort.abort(FULL_ACCESS_OFF);
    }
    try {
      // stopped while it was being set up: it never starts
      if (abort.signal.aborted) throw new Error("cancelled");
      let result;
      // an app that got stuck, and may not even hear that it's stopped, doesn't hold its chat for good
      const unlessStuck = (sessionId: string | null) => silence.during(answer(sessionId), () => abort.abort(STUCK));
      try {
        result = await unlessStuck(resumeId);
        if (run.early) return;
        if (run.ready) return void this.log(`@${agent.handle} (${adapter.label}) is ready for a call`);
      } catch (err) {
        if (ahead) throw err;
        // a stale/expired harness session should not break the conversation: when resuming failed
        // before anything happened, start fresh. A failure after real work (a crash, quota) is just
        // a failure; doing the whole prompt again would double the cost and redo what it did.
        if (!resumeId || abort.signal.aborted || progressed) throw err;
        this.log(`@${agent.handle}: resume failed before it got going (${(err as Error).message}); starting a fresh session`);
        delete this.sessions[sessionKey];
        result = await unlessStuck(null);
      }
      if (adapter.systemPrompt !== true && !run.fresh && this.sessions[sessionKey]) this.toldRules.set(sessionKey, { session: this.sessions[sessionKey], rules, turns: known && this.sessions[sessionKey] === resumeId ? heard!.turns + 1 : 1 });
      // commits made inside the VM go to the device's copy of the repo, for reviews and merges
      if (inside && run.workspace) await bringBack(this.cfg.dir, vm!, run.workspace).catch((err) => {
        const text = `Couldn't bring its commits on ${run.workspace!.branch} back from ${run.computer!.name}, so reviews don't see them yet: ${(err as Error).message.slice(0, 300)}. They're still there, and its next message tries again.`;
        this.log(`@${agent.handle}: ${text}`);
        this.send({ type: "run_event", runId: run.runId, event: { type: "notice", text } });
      });
      await reportRenewal();
      if (!credential) this.signInWorked(agent, inside ? run.computer!.id : null);
      this.send({ type: "run_done", runId: run.runId, finalText: result.finalText });
      this.log(`@${agent.handle} finished ${run.runId}`);
    } catch (err) {
      const stuck = abort.signal.reason === STUCK;
      const message = stuck ? `${agent.name} ${STOPPED_RESPONDING}. It may have done part of it already.` : abort.signal.aborted ? (abort.signal.reason === "paused" ? `stopped: ${this.cfg.name} was paused` : abort.signal.reason === FULL_ACCESS_OFF ? `stopped: full access was turned off on ${this.cfg.name}` : "cancelled") : (err as Error).message;
      // the next message gets an app of its own, not the one that got stuck
      if (stuck) void this.live?.drop(sessionKey).catch(() => {});
      await reportRenewal();
      // turned away for its own sign-in (not a Models connection's): show it as signed out from now on
      if (!credential && !abort.signal.aborted && signInProblem(agent.harness, message)) this.signInFailed(agent, inside ? run.computer!.id : null);
      const failed = runFailed(run.runId, message, agent.harness);
      this.send(failed);
      // its program is gone (uninstalled since the list was made): look again, so the hub stops saying it's installed
      if (failed.reason === "not_installed" && !inside) {
        this.catalog = null;
        void this.sendCatalog().catch(() => {});
      }
      this.log(`@${agent.handle} failed ${run.runId}: ${message}`);
    } finally {
      this.aborts.delete(run.runId);
      this.steers.delete(run.runId);
      this.fullRuns.delete(run.runId);
      // taken back while its app was still starting: the run was stopped, but the app may be open now
      this.stopUngiven();
      outside?.close();
      signIn?.close();
      hermesHome?.done();
      // the job is done, and so is what it was given for it
      if (forJob) this.changeFullAccess((all) => all[agent.id]?.runId === run.runId && delete all[agent.id]);
      this.connectionDone(usedConnection);
      if (inside) await vm!.cleanupRun(run.runId).catch(() => {});
      // the first run in a VM since this started: tell the hub what's installed in there
      if (inside && run.computer) {
        void this.sendVmCatalog(run.computer);
        void this.sweepVmConnections(run.computer);
      }
      if (!inside) {
        const left = (this.runningHere.get(agent.id) ?? 1) - 1;
        if (left > 0) this.runningHere.set(agent.id, left);
        else this.runningHere.delete(agent.id);
      }
    }
  }

  /**
   * First-run memory import: run the harness once, read-only, in the owner's home folder, where it
   * sees their own CLAUDE.md / AGENTS.md and saved memories, with Bubble AI's memory prompt. Only the
   * final answer goes back. On the person's model connection when the hub sent one, else the
   * harness's own sign-in here.
   */
  private async askForMemory(msg: Extract<HubToNode, { type: "memory_ask" }>): Promise<string> {
    const label = harnessLabel(msg.harness);
    const adapter = this.registry[msg.harness];
    if (!adapter) throw new Error(`${label} isn't installed on ${this.cfg.name}`);
    const cred = msg.credential && credentialSupport(msg.harness, msg.credential.provider, msg.credential.kind) ? msg.credential : undefined;
    const account = this.accounts.accountOf("", msg.harness);
    let credential: PreparedCredential | null = null;
    let used: string | null = null;
    if (cred) {
      used = safeId(cred.connectionId);
      this.keepConnections?.add(used);
      this.connectionsInUse.set(used, (this.connectionsInUse.get(used) ?? 0) + 1);
      try {
        credential = await prepareCredential(msg.harness, cred, { fs: localCredentialFs, baseHome: this.accounts.dir(msg.harness, account), connectionHome: path.join(this.cfg.dir, "connections", used, msg.harness) });
      } catch (err) {
        this.connectionDone(used);
        throw new Error(`couldn't use the ${providerLabel(cred.provider)} connection: ${(err as Error).message}`);
      }
    }
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort("timeout"), msg.timeoutMs ?? 10 * 60_000);
    // Claude Code in plan mode may hand its answer over as a plan instead of a reply
    let plan = "";
    this.log(`asking ${label} what it knows, for the memory import`);
    try {
      const result = await adapter.run(
        {
          prompt: memoryPrompt(),
          cwd: this.cfg.discoverHome ?? os.homedir(),
          model: credential ? (cred?.model ?? null) : null,
          access: "read-only",
          ownPlugins: false,
          ownMemory: true,
          env: { ...this.accounts.env(msg.harness, account), ...(credential?.env ?? {}) },
          connection: credential && cred ? { provider: cred.provider, kind: cred.kind } : undefined,
          signal: abort.signal,
          options: this.cfg.harnessOptions?.[msg.harness],
        },
        (e) => {
          if (e.type === "tool_call" && e.name === "ExitPlanMode" && typeof (e.input as { plan?: unknown })?.plan === "string") plan = (e.input as { plan: string }).plan;
        },
      );
      const text = (plan.length > result.finalText.trim().length ? plan : result.finalText).trim();
      if (!text) throw new Error(`${label} didn't answer`);
      return text.slice(0, MEMORY_ANSWER_MAX);
    } catch (err) {
      if (abort.signal.aborted) throw new Error("It took too long");
      const message = (err as Error).message;
      if (!credential && signInProblem(msg.harness, message)) throw new Error(`${label} isn't signed in on ${this.cfg.name}`);
      if (/\bENOENT\b/.test(message)) throw new Error(`${label} isn't installed on ${this.cfg.name}`);
      throw err;
    } finally {
      clearTimeout(timer);
      // a sign-in it renewed goes back to the hub, as a terminal's does
      if (credential && cred) {
        const renewed = await credential.refreshed().catch(() => null);
        if (renewed) this.send({ type: "credential_refreshed", connectionId: cred.connectionId, terminal: true, secret: renewed });
      }
      this.connectionDone(used);
    }
  }

  /**
   * Carry a live voice call with the Codex here, on the agent's own ChatGPT connection when the hub sent
   * one, else on this device's sign-in. None of the person's own Codex plugins, servers or skills load.
   */
  private async startVoice(msg: Extract<HubToNode, { type: "voice_start" }>): Promise<string> {
    const adapter = this.registry.codex;
    if (!adapter) throw new Error(`Codex isn't installed on ${this.cfg.name}`);
    const cred = msg.credential && credentialSupport("codex", msg.credential.provider, msg.credential.kind) ? msg.credential : undefined;
    const account = this.accounts.accountOf("", "codex");
    let credential: PreparedCredential | null = null;
    let used: string | null = null;
    if (cred) {
      used = safeId(cred.connectionId);
      this.keepConnections?.add(used);
      this.connectionsInUse.set(used, (this.connectionsInUse.get(used) ?? 0) + 1);
      try {
        credential = await prepareCredential("codex", cred, { fs: localCredentialFs, baseHome: this.accounts.dir("codex", account), connectionHome: path.join(this.cfg.dir, "connections", used, "codex") });
      } catch (err) {
        this.connectionDone(used);
        throw new Error(`couldn't use the ${providerLabel(cred.provider)} connection: ${(err as Error).message}`);
      }
    }
    const env = { ...this.accounts.env("codex", account), ...(credential?.env ?? {}) };
    const home = env.CODEX_HOME ?? process.env.CODEX_HOME ?? path.join(os.homedir(), ".codex");
    const config = await fs.promises.readFile(path.join(home, "config.toml"), "utf8").catch(() => "");
    const how = { env, connection: credential && cred ? { provider: cred.provider, kind: cred.kind } : undefined, personalServers: codexConfiguredServers(config), personalSkills: await codexPersonalSkills(home).catch(() => []) };
    return this.voices.start(msg, adapter.binary, how, () => {
      void (async () => {
        // a sign-in it renewed goes back to the hub, as a terminal's does
        const renewed = credential && cred ? await credential.refreshed().catch(() => null) : null;
        if (renewed) this.send({ type: "credential_refreshed", connectionId: cred!.connectionId, terminal: true, secret: renewed });
        this.connectionDone(used);
      })();
    });
  }

  /** Look again at what this device has (someone installed a harness, added one to node.json, started Docker…). */
  private async refresh() {
    if (!this.fixedRegistry) this.registry = deviceAdapters(readJson<Partial<NodeConfig>>(this.configFile, {}).harnesses ?? this.cfg.harnesses);
    this.catalog = null;
    await this.sendCapabilities();
    this.send({ type: "discovered", agents: discoverAgents(this.cfg.discoverHome) });
    await this.sendCatalog();
    await this.sendShelf();
  }

  /** Skills and MCP servers the harnesses here already have, for "On your devices" (secret values stay here). */
  private async sendShelf() {
    const items = await scanShelf(this.accounts.homes()).catch((err) => (this.log(`couldn't look through the harnesses' skills and apps: ${(err as Error).message}`), []));
    this.send({ type: "shelf", items });
  }

  /** Asked for again while it installs (a reload in the middle of setup): the same install answers both. */
  private installOnce(id: string): Promise<string> {
    let job = this.installs.get(id);
    if (!job) this.installs.set(id, (job = this.installHarness(id).finally(() => this.installs.delete(id))));
    return job;
  }

  /**
   * Install a harness with this device's own recipe: only npm packages Bubble AI knows (see
   * HARNESSES[].install), so the hub can name a harness but never choose what runs here.
   */
  private async installHarness(id: string): Promise<string> {
    if (harnessInfo(id)?.install?.installer === "hermes") {
      const home = this.cfg.harnessHome ?? os.homedir();
      this.log(`installing Hermes ${HERMES_PIN.tag} (${HERMES_PIN.commit.slice(0, 12)}) with its own installer`);
      const output = await installHermes({ home, device: this.cfg.name, log: (l) => this.log(l) });
      process.env.PATH = withHarnessBin(hermesBinDir(home), process.env.PATH);
      this.log("installed Hermes");
      return output;
    }
    const release = harnessInfo(id)?.install?.installer === "release" ? RELEASES[id] : undefined;
    if (release) {
      // into Bubble AI's harness folder, like npm's, found after whatever the person has
      const bin = prefixBin(harnessPrefix(this.cfg.dir));
      this.log(`installing ${release.label} ${release.version} into ${bin}`);
      const output = await installRelease(release, { dest: bin, device: this.cfg.name });
      process.env.PATH = withHarnessBin(bin, process.env.PATH);
      this.log(`installed ${release.label}`);
      return output;
    }
    const uvPkg = harnessInfo(id)?.install?.uv;
    if (uvPkg) {
      const prefix = harnessPrefix(this.cfg.dir);
      this.log(`installing ${harnessLabel(id)} (${uvPkg}) with uv into ${prefix}`);
      const output = await installUvTool({ prefix, pkg: uvPkg, label: harnessLabel(id), device: this.cfg.name });
      process.env.PATH = withHarnessBin(prefixBin(prefix), process.env.PATH);
      this.log(`installed ${harnessLabel(id)}`);
      return output;
    }
    const pkg = harnessInfo(id)?.install?.npm;
    if (!pkg) throw new Error(`Bubble AI can't install ${harnessLabel(id)} by itself. Install it on ${this.cfg.name} with its own installer, then press Check.`);
    // look again each time: someone may have installed Node.js since the last try, and a GUI-launched app has a short PATH
    const npmDir = findNpmDir();
    if (!npmDir) throw new Error(`${NO_NODE}, and ${harnessLabel(id)} is installed with it. Install Node.js from https://nodejs.org, then try again.`);
    const npm = process.platform === "win32" ? "npm.cmd" : path.join(npmDir, "npm");
    const env = withDir(npmDir);
    // into Bubble AI's own folder, never npm's global one (Homebrew's or the system's)
    const prefix = harnessPrefix(this.cfg.dir);
    this.log(`installing ${harnessLabel(id)} (${pkg}) into ${prefix}`);
    const output = await npmInstall({ npm, env, prefix, pkg, label: harnessLabel(id), device: this.cfg.name });
    // its commands, and the node they run with, after whatever the person has (their own install wins)
    for (const dir of [prefixBin(prefix), npmDir]) process.env.PATH = withHarnessBin(dir, process.env.PATH);
    this.log(`installed ${harnessLabel(id)}`);
    return output;
  }

  /**
   * Right after an install: the owner's model connection, as the harness's own default, so it's ready
   * without its own setup (Hermes's `hermes setup`). Never over a model someone set up there already.
   * Says which one, or null when it left things as they were; a failure here doesn't undo the install.
   */
  private async connectInstalled(harness: string, cred: RunCredential): Promise<string | null> {
    if (harness !== "hermes") return null;
    const home = this.accounts.dir("hermes", "default");
    try {
      if (await hermesHasModel(home)) return null;
      await connectHermesHome(home, cred);
      const what = `${providerLabel(cred.provider)} ${cred.kind === "oauth" ? "sign-in" : "key"}`;
      this.log(`Hermes now uses your ${what}`);
      return what;
    } catch (err) {
      this.log(`couldn't connect Hermes's model: ${(err as Error).message}`);
      return null;
    }
  }

  /**
   * The harnesses' own settings (Settings → Harnesses). The hub lets only this device's owner ask;
   * the device reads and writes the files itself, so the hub names a harness and a change, never a path.
   */
  private async harnessSettings(msg: Extract<HubToNode, { type: "harness_settings" | "harness_settings_change" | "harness_skill" | "harness_open_config" | "harness_account" }>) {
    const base = this.accounts.homes();
    const known = (id: string) => {
      if (!(SETTINGS_HARNESSES as readonly string[]).includes(id)) throw new Error(`Bubble AI can't change ${harnessLabel(id)}'s settings yet`);
    };
    // each account is the harness's own folder somewhere else
    const homes = (harness: string, account = "default") => {
      if (account !== "default" && !this.accounts.list(harness).some((a) => a.id === account)) throw new Error(`${harnessLabel(harness)} has no account "${account}" on ${this.cfg.name}`);
      return { ...base, dirs: { [harness]: this.accounts.dir(harness, account) } };
    };
    const withAccounts = async (s: HarnessSettings, account = "default"): Promise<HarnessSettings> => ({ ...s, account, accounts: await this.accounts.listChecked(s.harness, this.registry[s.harness]?.binary), multiAccount: HarnessAccounts.supports(s.harness), agentAccounts: this.accounts.agentAccounts() });
    if (msg.type === "harness_settings") {
      if (this.catalogIncomplete) {
        this.catalog = null;
        void this.sendCatalog();
      }
      const installed = new Set((await this.harnessCatalog()).map((c) => c.harness));
      const here = await Promise.all(SETTINGS_HARNESSES.map(async (id) => installed.has(id) || (await harnessConfigured(id, base))));
      const ids = SETTINGS_HARNESSES.filter((id, i) => (msg.harness ? id === msg.harness : here[i]));
      return Promise.all(ids.map(async (id) => withAccounts(await readHarnessSettings(id, homes(id, msg.harness === id ? msg.account : undefined)), msg.harness === id ? (msg.account ?? "default") : "default")));
    }
    known(msg.harness);
    // only harnesses this device has (installed, or set up with a config)
    if (!(await this.harnessCatalog()).some((c) => c.harness === msg.harness) && !(await harnessConfigured(msg.harness, base))) throw new Error(`${harnessLabel(msg.harness)} isn't on ${this.cfg.name}`);
    if (msg.type === "harness_skill") return readHarnessSkill(msg.harness, msg.id, homes(msg.harness, msg.account));
    if (msg.type === "harness_open_config") {
      const file = harnessConfigPath(msg.harness, homes(msg.harness, msg.account))!;
      if (!fs.existsSync(file)) throw new Error(`${file} doesn't exist on ${this.cfg.name} yet`);
      const [cmd, args] = process.platform === "darwin" ? ["open", ["-t", file]] : process.platform === "win32" ? ["cmd", ["/c", "start", "", file]] : ["xdg-open", [file]];
      spawn(cmd, args as string[], { stdio: "ignore", detached: true }).on("error", () => {}).unref();
      return { path: file };
    }
    if (msg.type === "harness_account") return this.harnessAccount(msg.harness, msg.action);
    if (this.local.paused) throw new Error(`${this.cfg.name} is paused`);
    this.log(`changing ${harnessLabel(msg.harness)}'s settings${msg.account && msg.account !== "default" ? ` (account ${msg.account})` : ""}`);
    const settings = await withAccounts(await changeHarnessSettings(msg.harness, msg.changes, homes(msg.harness, msg.account)), msg.account);
    // a new default model shows up in the agent's model picker
    if (msg.changes.some((c) => c.op !== "toggle")) {
      this.catalog = null;
      void this.sendCatalog();
    }
    return settings;
  }

  /** Accounts of a harness here, and signing them in (the harness's own sign-in, with the account's folder). */
  private async harnessAccount(harness: string, action: HarnessAccountOp): Promise<unknown> {
    const a = this.accounts;
    if (action.op === "login_status") {
      const status = this.logins.status(action.loginId);
      if (status.status === "done") {
        a.forgetChecks(harness, status.account);
        void this.refreshSignIns();
      }
      return status;
    }
    if (action.op === "login_input") return this.logins.input(action.loginId, action.text);
    if (action.op === "login_cancel") return this.logins.cancel(action.loginId), { ok: true };
    if (this.local.paused) throw new Error(`${this.cfg.name} is paused`);
    if (action.op === "add") {
      this.log(`adding a ${harnessLabel(harness)} account (${action.label})`);
      return a.add(harness, action.label);
    }
    if (action.op === "rename") return a.rename(harness, action.account, action.label), { ok: true };
    if (action.op === "remove") return a.remove(harness, action.account);
    if (action.op === "assign") return a.assign(action.agentId, harness, action.account), { ok: true };
    if (action.account !== "default" && !a.list(harness).some((x) => x.id === action.account)) throw new Error(`${harnessLabel(harness)} has no account "${action.account}"`);
    const cmd = loginCommand(harness, action.provider);
    const env = a.env(harness, action.account);
    // a sign-in that only runs in its own screen: the command to type at the device
    if ("manual" in cmd) return { manual: [...Object.entries(env).map(([k, v]) => `${k}=${JSON.stringify(v)}`), ...cmd.manual].join(" ") };
    this.log(`signing in ${harnessLabel(harness)} (account ${action.account})`);
    return this.logins.start(harness, action.account, { command: this.registry[harness]?.binary || cmd.command, args: cmd.args, env });
  }


  /** A run stopped using a connection: if that connection was removed meanwhile, its folder can go now. */
  private connectionDone(id: string | null) {
    if (!id) return;
    const left = (this.connectionsInUse.get(id) ?? 1) - 1;
    if (left > 0) this.connectionsInUse.set(id, left);
    else this.connectionsInUse.delete(id);
    this.sweepConnections();
  }

  /** Remove this device's folders of connections it may no longer keep (their sign-ins and keys are in them). */
  private sweepConnections() {
    if (!this.keepConnections) return;
    const root = path.join(this.cfg.dir, "connections");
    const names = fs.existsSync(root) ? fs.readdirSync(root) : [];
    for (const name of names) if (!this.keepConnections.has(name) && !this.connectionsInUse.has(name)) fs.rmSync(path.join(root, name), { recursive: true, force: true });
  }

  /** The same inside a VM, when it's up (one that's down is swept when it next starts). */
  private async sweepVmConnections(spec: ComputerSpec) {
    if (!this.keepConnections || spec.kind !== "vm") return;
    const vm = await this.computers.vm(spec).catch(() => null);
    if (!vm || !(await vm.isRunning().catch(() => false))) return;
    await vm.pruneConnections([...this.keepConnections, ...this.connectionsInUse.keys()]).catch((err) => this.log(`couldn't clear removed connections from ${spec.name}: ${(err as Error).message}`));
  }

  /**
   * The harnesses that come with a VM, as installed in it, with their models: what agents that run
   * inside it use (the device itself may have none of them). Once per VM per process unless `again`;
   * only for a VM that's already up, so asking never starts one.
   */
  private sendVmCatalog(spec: ComputerSpec, again = false): Promise<void> {
    if (spec.kind !== "vm" || this.fixedRegistry) return Promise.resolve();
    const known = this.vmCatalogs.get(spec.id);
    if (known && !again) return known;
    const job = (async () => {
      const vm = await this.computers.vm(spec).catch(() => null);
      if (!vm || !(await vm.isRunning().catch(() => false))) return void this.vmCatalogs.delete(spec.id);
      const place = vmCatalogPlace(vm);
      const list = await Promise.all(
        VM_HARNESSES.map(async (id) => {
          try {
            return (await builtinAdapters[id]?.catalog?.(place)) ?? null;
          } catch {
            return null;
          }
        }),
      );
      const found = list.filter((c): c is HarnessCatalog => !!c && c.version !== null);
      this.vmLists.set(spec.id, found);
      this.vmSpecs.set(spec.id, spec);
      await this.readVmSignIns(spec.id, vm, found);
      this.send({ type: "catalog", computerId: spec.id, catalog: this.withRunCommands(found, spec.id) });
    })().catch(() => void this.vmCatalogs.delete(spec.id));
    this.vmCatalogs.set(spec.id, job);
    return job;
  }

  /** A VM was removed: drop what was listed for it and what its runs reported. */
  forgetVm(computerId: string) {
    this.vmCatalogs.delete(computerId);
    this.vmLists.delete(computerId);
    this.vmSpecs.delete(computerId);
    for (const key of [...this.signIns.keys()]) if (key.startsWith(`${computerId}\n`)) this.signIns.delete(key);
    for (const key of [...this.vmSignInFailed]) if (key.startsWith(`${computerId}\n`)) this.vmSignInFailed.delete(key);
    for (const key of [...this.runCommands.keys()]) if (key.startsWith(`${computerId}\n`)) this.runCommands.delete(key);
  }

  /** This device's harnesses, with what runs here learned about their "/" lists. */
  private async sendCatalog() {
    const list = await this.harnessCatalog();
    await this.readSignIns(list);
    this.send({ type: "catalog", catalog: this.withRunCommands(list, null) });
  }

  /** Whether each harness here is signed in, for the hub to show before anyone's first message fails. True when that changed. */
  private async readSignIns(list: HarnessCatalog[]): Promise<boolean> {
    const before = JSON.stringify(list.map((c) => this.signIns.get(`\n${c.harness}`)));
    await Promise.all(
      list.map(async (c) => {
        if (!HARNESS_SPECS[c.harness]) return;
        const accounts = await this.accounts.listChecked(c.harness, this.registry[c.harness]?.binary);
        const agentAccounts = Object.fromEntries(Object.entries(this.accounts.agentAccounts()).filter(([, id]) => accounts.some((a) => a.id === id)));
        this.signIns.set(`\n${c.harness}`, { accounts: Object.fromEntries(accounts.map((a) => [a.id, a.signedIn])), agentAccounts });
      }),
    );
    return JSON.stringify(list.map((c) => this.signIns.get(`\n${c.harness}`))) !== before;
  }

  /**
   * A run's harness said its sign-in expired or was revoked. Its status command can still say it's
   * signed in (Claude Code does, for an OAuth session it can't refresh), so remember the failure and
   * tell the hub now, so the agent shows "Needs sign-in" before anyone asks it again.
   */
  private signInFailed(agent: Pick<Agent, "id" | "harness">, computerId: string | null) {
    if (computerId) this.vmSignInFailed.add(`${computerId}\n${agent.harness}`);
    else this.accounts.markSignedOut(agent.harness, this.accounts.accountOf(agent.id, agent.harness));
    void this.refreshSignIns().catch(() => {});
  }

  /** A run worked: forget an earlier sign-in failure there. */
  private signInWorked(agent: Pick<Agent, "id" | "harness">, computerId: string | null) {
    const changed = computerId ? this.vmSignInFailed.delete(`${computerId}\n${agent.harness}`) : this.accounts.markWorked(agent.harness, this.accounts.accountOf(agent.id, agent.harness));
    if (changed) void this.refreshSignIns().catch(() => {});
  }

  /** Look again (someone signed in or out, here or inside a VM), and tell the hub what changed. */
  private async refreshSignIns() {
    if (this.stopped) return;
    const list = await this.harnessCatalog();
    if (await this.readSignIns(list)) this.send({ type: "catalog", catalog: this.withRunCommands(list, null) });
    for (const [id, found] of this.vmLists) {
      const spec = this.vmSpecs.get(id);
      const vm = spec && (await this.computers.vm(spec).catch(() => null));
      if (!vm || !(await vm.isRunning().catch(() => false))) continue;
      if (await this.readVmSignIns(id, vm, found)) this.send({ type: "catalog", computerId: id, catalog: this.withRunCommands(found, id) });
    }
  }

  private async readVmSignIns(id: string, vm: DockerVm, list: HarnessCatalog[]): Promise<boolean> {
    const before = JSON.stringify(list.map((c) => this.signIns.get(`${id}\n${c.harness}`)));
    await Promise.all(list.map(async (c) => this.signIns.set(`${id}\n${c.harness}`, { accounts: { default: this.vmSignInFailed.has(`${id}\n${c.harness}`) ? false : await vm.signedIn(c.harness).catch(() => null) } })));
    return JSON.stringify(list.map((c) => this.signIns.get(`${id}\n${c.harness}`))) !== before;
  }

  /** The catalogs with each harness's "/" list replaced by the one its sessions reported there, if any. */
  private withRunCommands(list: HarnessCatalog[], computerId: string | null): HarnessCatalog[] {
    return list.map((c) => {
      const commands = this.runCommands.get(`${computerId ?? ""}\n${c.harness}`);
      const signIns = this.signIns.get(`${computerId ?? ""}\n${c.harness}`);
      return { ...c, ...signIns, ...(commands ? { commands } : {}) };
    });
  }

  /**
   * A run's harness said what it can run (Claude Code does at the start of each session): keep it
   * for where it ran (this device or a VM), and tell the hub when that changes what "/" shows.
   */
  async learnCommands(harness: string, computerId: string | null, commands: CommandOption[]) {
    const key = `${computerId ?? ""}\n${harness}`;
    const list = computerId ? this.vmLists.get(computerId) : await this.harnessCatalog();
    const before = JSON.stringify(list ? this.withRunCommands(list, computerId).find((c) => c.harness === harness)?.commands : this.runCommands.get(key));
    this.runCommands.set(key, commands);
    if (!list || JSON.stringify(commands) === before) return;
    this.send({ type: "catalog", ...(computerId ? { computerId } : {}), catalog: this.withRunCommands(list, computerId) });
  }

  /** Models each installed harness offers here; computed once per process. */
  private harnessCatalog(): Promise<HarnessCatalog[]> {
    this.catalog ??= Promise.all(
      Object.values(this.registry).map(async (a) => {
        try {
          return (await a.catalog?.()) ?? null;
        } catch {
          return null;
        }
      }),
    ).then((list) => {
      const found = list.filter((c): c is HarnessCatalog => !!c && c.version !== null);
      // Codex listing no models (offline or not signed in at start-up) is asked again when settings are opened
      this.catalogIncomplete = found.some((c) => c.models.length === 0 && c.harness === "codex");
      return found;
    });
    return this.catalog;
  }

  /**
   * The harness gets wisp-mcp with a token for its agent alone, so whatever the agent runs can't
   * act as this device or its other agents. Only a hub from before agent tokens (it has no such
   * endpoint) gets the device's token; when the hub merely can't answer, the run fails instead.
   */
  private async mcpSpec(agentId: string, runId: string): Promise<McpServerSpec> {
    const token = await this.harnessToken(agentId);
    // in the desktop app this "node" is the app itself, which runs scripts only when told to
    const asNode: Record<string, string> = process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {};
    return {
      command: process.execPath,
      args: [MCP_BIN],
      // BUBBLE_RUN: which request its calls belong to, when the agent is answering several at once
      env: token ? { ...asNode, BUBBLE_URL: this.cfg.hub, BUBBLE_TOKEN: token, BUBBLE_RUN: runId } : { ...asNode, BUBBLE_URL: this.cfg.hub, BUBBLE_TOKEN: this.cfg.token, BUBBLE_AGENT: agentId, BUBBLE_RUN: runId },
    };
  }

  /** wisp-mcp for a harness inside a VM: Bubble AI's tools copied into the VM, talking to the hub from in there. */
  private async vmMcpSpec(agentId: string, runId: string, vm: DockerVm): Promise<McpServerSpec> {
    const token = await this.harnessToken(agentId);
    if (!token) throw new Error("the hub didn't give this agent a token of its own; update the hub");
    const bundle = await mcpBundle();
    const file = `${vm.home}/.bubble-ai/bubble-ai-mcp.mjs`;
    if (this.vmTools.get(vm.name) !== bundle.hash) {
      await vm.writeFile(file, bundle.code);
      this.vmTools.set(vm.name, bundle.hash);
    }
    return { command: "node", args: [file], env: { BUBBLE_URL: await vm.hubUrl(this.cfg.hub), BUBBLE_TOKEN: token, BUBBLE_RUN: runId } };
  }

  /**
   * The VM's browser tools for a harness inside it: the same stand-in as outside (browser-proxy.ts),
   * copied into the VM like Bubble AI's tools, so they wait while a person has the computer there too.
   */
  private async vmBrowserSpec(agentId: string, runId: string, vm: DockerVm, browserBin: string): Promise<McpServerSpec> {
    const env: Record<string, string> = vm.shared ? { WISP_AGENT: screenSlug(agentId) } : {};
    const token = await this.harnessToken(agentId);
    const bundle = await browserProxyBundle();
    const file = `${vm.home}/.bubble-ai/bubble-ai-browser.mjs`;
    if (this.vmTools.get(`${vm.name} browser`) !== bundle.hash) {
      await vm.writeFile(file, bundle.code);
      this.vmTools.set(`${vm.name} browser`, bundle.hash);
    }
    return { command: "node", args: [file], env: { ...env, BUBBLE_URL: await vm.hubUrl(this.cfg.hub), ...(token ? { BUBBLE_TOKEN: token } : {}), BUBBLE_RUN: runId, BUBBLE_BROWSER_CMD: JSON.stringify([browserBin]), BUBBLE_BROWSER_UP: "1", BUBBLE_BROWSER_TOOLS: `${vm.home}/.bubble-ai/browser-tools-${recipeTag()}.json` } };
  }

  /**
   * The VM's browser tools for a harness outside it, standing in until first used so a chat reply
   * doesn't start the computer (see browser-proxy.ts). Without a token of its own (an older hub) it
   * can't ask for that, so the computer is started here.
   */
  private async lazyBrowser(agentId: string, runId: string, vm: DockerVm, browserBin: string): Promise<McpServerSpec> {
    const direct = [programPath(vm.engine.bin), "exec", "-i", "-u", vm.user, ...(vm.shared ? ["-e", `WISP_AGENT=${screenSlug(agentId)}`] : []), vm.name, browserBin];
    const token = await this.harnessToken(agentId);
    if (!token) await vm.ready();
    const asNode: Record<string, string> = process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {};
    return {
      command: process.execPath,
      args: [BROWSER_BIN],
      env: { ...asNode, BUBBLE_URL: this.cfg.hub, ...(token ? { BUBBLE_TOKEN: token } : { BUBBLE_BROWSER_UP: "1" }), BUBBLE_RUN: runId, BUBBLE_BROWSER_CMD: JSON.stringify(direct), BUBBLE_BROWSER_TOOLS: path.join(this.cfg.dir, "computers", `browser-tools-${recipeTag()}.json`) },
    };
  }

  /** Ask the hub, waiting out a short absence: it restarts for updates, and a run may have just begun. */
  private async reach<T>(ask: () => Promise<T>): Promise<T> {
    for (let wait = 500; ; wait *= 2) {
      try {
        return await ask();
      } catch (err) {
        if (err instanceof WispError || this.stopped || wait > REACH_MAX_WAIT_MS) throw err;
        await new Promise((r) => setTimeout(r, wait));
      }
    }
  }

  private async harnessToken(agentId: string): Promise<string | null> {
    const known = this.agentTokens[agentId];
    if (known && (await this.tokenWorks(known))) return known;
    const r = await this.reach(() => this.api.request<{ token: string }>("POST", `/api/node/agents/${agentId}/token`)).catch((err) => {
      if (err instanceof WispError && err.status === 404) return null; // an older hub
      throw new Error(`the hub couldn't give this agent a token (${(err as Error).message}); try again in a moment`);
    });
    if (!r?.token) return null;
    this.agentTokens[agentId] = r.token;
    writeJson(this.tokensFile, this.agentTokens, 0o600);
    return r.token;
  }

  /** Still valid (the agent wasn't moved, deleted or its tokens revoked)? */
  private async tokenWorks(token: string): Promise<boolean> {
    const res = await fetch(`${this.cfg.hub.replace(/\/+$/, "")}/api/computers/mine`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(ASK_MS) }).catch(() => null);
    return !!res && res.status !== 401;
  }
}

/**
 * The hub's address as people type it ("my-server:4747", "https://wisp.example.com/",
 * "ws://..."), as the http(s) URL the daemon needs. Throws, with a hint, for something that isn't an address.
 */
export function normalizeHubUrl(raw: string): string {
  let s = (raw ?? "").trim().replace(/\/+$/, "");
  if (/^wss?:\/\//i.test(s)) s = s.replace(/^ws/i, "http");
  if (!/^https?:\/\//i.test(s)) s = `http://${s}`;
  let u: URL | null = null;
  try {
    u = new URL(s);
  } catch {}
  if (!u || !/^https?:$/.test(u.protocol) || !u.hostname) throw new Error(`"${raw}" isn't a hub address. It should look like http://my-server:4747 (what you open in the browser).`);
  return u.toString().replace(/\/+$/, "");
}

/** A connected app with its command by full path, on Windows: the agent's app starts it in the agent's folder. */
export function located(c: ConnectorSpec, opts: ProgramOptions = {}): ConnectorSpec {
  const command = (opts.platform ?? process.platform) === "win32" && c.kind === "mcp-stdio" && c.command ? findProgram(c.command, { ...opts, scripts: true }) : null;
  return command ? { ...c, command } : c;
}

/** Is `cmd` on this process's PATH (as the harness would find it)? A path to a file counts when it exists. */
export function commandExists(cmd: string): boolean {
  if (!cmd) return false;
  if (cmd.includes("/") || cmd.includes("\\")) return fs.existsSync(cmd);
  const dirs = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  const exts = process.platform === "win32" ? (process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").concat("") : [""];
  return dirs.some((dir) => exts.some((ext) => fs.existsSync(path.join(dir, cmd + ext))));
}

/** Each VM harness's folder in the VM's home (where its settings are, for a connection's own folder to copy). */
const VM_HARNESS_DIR: Record<string, string> = { "claude-code": ".claude", codex: ".codex", hermes: ".hermes", kimi: ".kimi-code", pi: ".pi/agent" };

/** The folders in a folder; none when it isn't there. */
function readDirs(dir: string): string[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => path.join(dir, d.name));
  } catch {
    return [];
  }
}

function safeId(id: string): string {
  return id.replace(/[^\w-]/g, "");
}

/** A VM's files, as the credential code writes them (as the VM's user, private to it). */
function vmCredentialFs(vm: DockerVm): CredentialFs {
  return {
    join: (...p) => path.posix.join(...p),
    read: (f) => vm.readFile(f),
    write: (f, content, mode) => vm.writeFile(f, content, mode ? mode.toString(8) : "644"),
    link: (target, link) => vm.symlink(target, link),
  };
}

/** Reading what a harness left in a VM (Codex's session file). */
function vmPlace(vm: DockerVm): RunPlace {
  return { home: vm.home, readFile: (f) => vm.readFile(f), readDir: (d) => vm.readDir(d) };
}

/** Asking a VM's own harnesses what they offer. */
function vmCatalogPlace(vm: DockerVm): CatalogPlace {
  return {
    ...vmPlace(vm),
    exec: (command, args, opts) => vm.runCommand(command, args, opts?.timeout),
    // a long-running agent (ACP) starts in the VM's shared folder
    launch: (l) => vm.launcher(`catalog-${Date.now()}`)({ ...l, cwd: vm.filesDir }),
  };
}

function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJson(file: string, value: unknown, mode?: number) {
  fs.writeFileSync(file, JSON.stringify(value, null, 2), mode ? { mode } : undefined);
}

/** Plain words for why a device couldn't ask the hub which agents it hosts. */
export function hubUnreachableMessage(device: string, hub: string, err: unknown): string {
  const status = (err as { status?: number })?.status;
  if (status === 401 || status === 403) return `${device} isn't signed in to Bubble AI any more (${hub} turned it away). Pair it again from Computers, then ask again.`;
  if (typeof status === "number") return `${device} reached Bubble AI but it answered with an error (${status}: ${(err as Error).message}). Try again in a moment.`;
  return `${device} couldn't reach Bubble AI at ${hub}. Check that it's online and the Bubble AI hub is running, then try again.`;
}

/** An app with no system instructions hears Bubble AI's again after this many messages in a chat. */
const RETELL_RULES_AFTER = 12;

/**
 * What a harness is sent for a run: Bubble AI's standing instructions as its own system instructions
 * where it takes them (else at the top; for a session that was `told` some lately, only what's
 * different now), and the conversation so far only when it starts a new session, since a continued
 * session already holds it. `fromStart` is all of it, should the session turn out to be gone.
 * Exported for tests.
 */
export function runPrompt(run: { prompt: string; system?: string; context?: string }, sessionId: string | null, takesSystem: boolean, told: string | null = null): { prompt: string; system?: string; fromStart?: string } {
  const join = (...parts: (string | undefined)[]) => parts.filter((s) => s?.trim()).join("\n\n");
  const prompt = join(takesSystem ? "" : sessionId && told !== null ? changedRules(told, run.system ?? "") : run.system, sessionId ? "" : run.context, run.prompt);
  if (takesSystem) return run.system?.trim() ? { prompt, system: run.system } : { prompt };
  return sessionId ? { prompt, fromStart: join(run.system, run.context, run.prompt) } : { prompt };
}

/** The sections ("## …") of the standing instructions that aren't as they were told, for a chat that still holds the old ones; "" when nothing changed. */
function changedRules(told: string, now: string): string {
  if (told === now) return "";
  const parts = (t: string) => t.split(/\n+(?=## )/).map((p) => p.trim()).filter(Boolean);
  const heading = (p: string) => (p.startsWith("## ") ? p.split("\n")[0].slice(3) : "");
  const before = parts(told);
  const after = parts(now);
  const changed = after.filter((p) => !before.includes(p));
  const gone = before.map(heading).filter((h) => h && !after.some((p) => heading(p) === h));
  return [
    changed.length ? `Your instructions changed. This replaces what they said before under the same heading${changed.length > 1 ? "s" : ""}:\n\n${changed.join("\n\n")}` : "",
    gone.length ? `No longer part of your instructions: ${gone.join("; ")}.` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

/**
 * A call to one of Bubble AI's shelved tools (use_tool, packages/mcp lean.ts) as a call to the tool
 * itself, so the chat, the activity line and memory see "team_run" and not "use_tool". `open` holds
 * the calls still waiting for their result. Exported for tests.
 */
export function byOwnName<E extends { type: string }>(e: E, open: string[]): E {
  const ev = e as unknown as { type: string; name?: string; input?: { name?: unknown; arguments?: unknown } };
  if ((ev.type !== "tool_call" && ev.type !== "tool_result") || !/(?:^|__|\.)use_tool$/.test(ev.name ?? "")) return e;
  if (ev.type === "tool_result") return { ...e, name: open.shift() ?? ev.name };
  const input = typeof ev.input === "object" && ev.input ? ev.input : {};
  const name = typeof input.name === "string" && /^[\w.]+$/.test(input.name) ? ev.name!.replace(/use_tool$/, input.name.replace(/^.*(?:__|\.)/, "")) : ev.name!;
  open.push(name);
  return { ...e, name, ...(name !== ev.name ? { input: input.arguments ?? {} } : {}) };
}
