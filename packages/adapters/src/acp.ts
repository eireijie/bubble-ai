import type { ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { shortDescription, webAppKind, type AccessLevel, type AgentEvent, type CommandOption, type ConnectorSpec, type HarnessCatalog, type HarnessMode, type ModelOption, type WebAppKind } from "@bubble-ai/core";
import { findProgram, type ProgramOptions } from "@bubble-ai/core/src/programs.ts";
import type { AdapterEvent, CatalogPlace, HarnessAdapter, McpServerSpec, RunInput, RunPicture, RunResult } from "./types.ts";
import { AcpLiveSession, type AcpKeep } from "./acp-live.ts";
import { lockCommand } from "./write-lock.ts";
import { acpPrompt, shownPictures } from "./pictures.ts";
import { commandVersion, killProcessTree, launched, spawnCommand, stopProcess, versionLine, type KillOptions } from "./process.ts";
import { acpSubAgents } from "./subagents.ts";
import { heldHermes, hermesService } from "./hermes-service.ts";
import { OWN_TOOLS, ReadyTools } from "./ready-tools.ts";

/**
 * Agent Client Protocol (https://agentclientprotocol.com): JSON-RPC 2.0 over stdio, one JSON
 * object per line. Bubble AI is the client; the harness is the agent. One run is: initialize,
 * session/new (or session/load to resume), then session/prompt while session/update
 * notifications stream what the agent does.
 */

const PROTOCOL_VERSION = 1;

type Json = any;

interface Pending {
  resolve: (v: Json) => void;
  reject: (e: Error) => void;
}

/** A JSON-RPC connection to an ACP agent process. Exported for tests. */
export class AcpConnection {
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private buf = "";
  stderr = "";
  private closed: Error | null = null;
  /** the kinds of apps at a web address it's given (AcpCommand.webApps) */
  webApps?: WebAppKind[];
  /** apps' tokens it was given, and their addresses (some have a key in them): an error of its own that repeats one goes to the chat and the log without it */
  hide: string[] = [];
  /** it wrote something, whatever it was (RunInput.heard) */
  heard?: () => void;
  readonly exited: Promise<number | null>;

  constructor(
    readonly child: ChildProcessWithoutNullStreams,
    private onNotify: (method: string, params: Json) => void,
    private onRequest: (method: string, params: Json) => Promise<Json>,
    private kill: KillOptions = {},
  ) {
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      this.heard?.();
      this.buf += chunk;
      let i: number;
      while ((i = this.buf.indexOf("\n")) >= 0) {
        const line = this.buf.slice(0, i).trim();
        this.buf = this.buf.slice(i + 1);
        if (line) this.receive(line);
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (c: string) => {
      this.heard?.();
      this.stderr = (this.stderr + c).slice(-8000);
    });
    this.exited = new Promise((resolve) => {
      child.on("error", (err) => {
        this.fail(err);
        resolve(null);
      });
      child.on("close", (code) => {
        this.fail(new Error(lastLine(this.stderr) || `the agent exited with code ${code}`));
        resolve(code);
      });
    });
    // a write to an exited agent surfaces through `close`, not as an unhandled error
    child.stdin.on("error", () => {});
  }

  private plain(text: string): string {
    return this.hide.reduce((t, secret) => t.replaceAll(secret, "[hidden]"), text);
  }

  private fail(err: Error) {
    if (this.closed) return;
    err.message = this.plain(err.message);
    this.closed = err;
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }

  private write(msg: Json) {
    if (!this.closed) this.child.stdin.write(JSON.stringify(msg) + "\n");
  }

  request(method: string, params: Json, timeoutMs = 0): Promise<Json> {
    if (this.closed) return Promise.reject(this.closed);
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = timeoutMs ? setTimeout(() => (this.pending.delete(id), reject(new Error(`${method} timed out`))), timeoutMs) : null;
      this.pending.set(id, {
        resolve: (v) => (timer && clearTimeout(timer), resolve(v)),
        reject: (e) => (timer && clearTimeout(timer), reject(e)),
      });
      this.write({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method: string, params: Json) {
    this.write({ jsonrpc: "2.0", method, params });
  }

  private receive(line: string) {
    let msg: Json;
    try {
      msg = JSON.parse(line);
    } catch {
      return; // a banner or log line on stdout
    }
    if (msg.id !== undefined && msg.method === undefined) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new AcpError(this.plain(String(msg.error.message ?? "error")), msg.error.code, msg.error.data));
      else p.resolve(msg.result ?? null);
    } else if (msg.method && msg.id !== undefined) {
      this.onRequest(msg.method, msg.params).then(
        (result) => this.write({ jsonrpc: "2.0", id: msg.id, result }),
        (err) => this.write({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: (err as Error).message } }),
      );
    } else if (msg.method) {
      this.onNotify(msg.method, msg.params);
    }
  }

  private stopping = false;
  /** the process ended (or never started): nothing more will be answered */
  get dead() {
    return !!this.closed;
  }

  /** its tools are started here, and it's given an address for them (see AcpCommand.toolsReady) */
  toolsReady?: { cwd: string; lock?: RunInput["lock"] };

  /** Resolves once stopping has been carried out (on Windows: taskkill is done with the whole tree). */
  stopped: Promise<void> = Promise.resolve();

  /**
   * Stop the agent: SIGTERM then SIGKILL on Mac/Linux, its whole process tree at once on Windows.
   * On Windows the tree goes before stdin closes: an agent that quits on end of input lets cmd.exe exit
   * first, and then taskkill /T finds no tree, so a process the agent started (Gemini CLI relaunches
   * itself as a child) lives on, holding its folder and the person's sign-in.
   */
  close() {
    if (this.stopping) return;
    this.stopping = true;
    const endInput = () => {
      try {
        this.child.stdin.end();
      } catch {}
    };
    if ((this.kill.platform ?? process.platform) === "win32") {
      this.stopped = killProcessTree(this.child, this.kill).then(endInput, endInput);
      return;
    }
    endInput();
    stopProcess(this.child, undefined, this.kill);
  }
}

export class AcpError extends Error {
  constructor(
    message: string,
    readonly code?: number,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

/**
 * Flags that keep a harness's own extensions and MCP servers out of a run, for the ACP harnesses
 * that have them (Bubble AI's servers are passed in with the session, by name). Exported for tests.
 */
export function acpIsolationArgs(id: string, input: Pick<RunInput, "mcp" | "browser" | "connectors">): string[] {
  if (id !== "gemini") return [];
  const names = acpMcpServers(input.mcp, input.browser, input.connectors).map((s) => String(s.name));
  return ["-e", "none", ...(names.length ? names.flatMap((n) => [`--allowed-mcp-server-names=${n}`]) : ["--allowed-mcp-server-names=wisp"])];
}

/** pi-acp starts Pi by its name, in the agent's folder: on Windows it's told where Pi is. Exported for tests. */
export function acpEnv(id: string, opts: ProgramOptions = {}): Record<string, string> {
  const wanted = id === "pi" && (opts.platform ?? process.platform) === "win32" && !(opts.env ?? process.env).PI_ACP_PI_COMMAND;
  const pi = wanted ? findProgram("pi", { ...opts, scripts: true }) : null;
  return pi ? { PI_ACP_PI_COMMAND: pi } : {};
}

/** ACP wants MCP server env as a list of {name, value}. Exported for tests. */
export function acpMcpServers(mcp: McpServerSpec | undefined, browser?: McpServerSpec, connectors: ConnectorSpec[] = []): Json[] {
  const out: Json[] = [];
  for (const [name, s] of [["wisp", mcp], ["browser", browser]] as [string, McpServerSpec | undefined][]) {
    if (s) out.push({ name, command: s.command, args: s.args, env: Object.entries(s.env).map(([n, value]) => ({ name: n, value })) });
  }
  // every ACP agent must accept stdio servers; those at a web address are optional in the protocol (acpWebServers)
  for (const c of connectors) {
    if (c.kind !== "mcp-stdio" || out.some((o) => o.name === c.name)) continue;
    out.push({ name: c.name, command: c.command ?? "", args: c.args ?? [], env: Object.entries(c.env ?? {}).map(([n, value]) => ({ name: n, value })) });
  }
  return out;
}

/** The apps connected by a web address, for an agent that takes those kinds, with the headers that sign in to them. Exported for tests. */
export function acpWebServers(connectors: ConnectorSpec[] = [], takes: readonly WebAppKind[]): Json[] {
  return connectors.flatMap((c) => {
    if (c.kind !== "mcp-http" || !c.url || !takes.includes(webAppKind(c.url))) return [];
    return [{ type: webAppKind(c.url), name: c.name, url: c.url, headers: Object.entries(c.headers ?? {}).map(([n, value]) => ({ name: n, value })) }];
  });
}

/**
 * Hermes takes both kinds (its gateway/session_local_mcp.py), and refuses a session with more servers than this. Others
 * get none, also those that say they'd take them (`mcpCapabilities`): Goose signs in by itself to one that isn't signed
 * in, in a browser, and answers nobody until that's done. They can have them once each is tried from here first.
 */
const HERMES_WEB_APPS: WebAppKind[] = ["http", "sse"];
const HERMES_MOST = 16;

/**
 * Answer a permission request from the agent. Read-only agents may look but not change or run
 * anything; "edit" and "full" agents may go ahead (headless runs have nobody to ask, and Bubble AI's
 * own tools are checked by the hub). Exported for tests.
 */
export function permissionOutcome(params: Json, access: AccessLevel): Json {
  const options: Json[] = Array.isArray(params?.options) ? params.options : [];
  const kind: string = params?.toolCall?.kind ?? "other";
  const blocked = access === "read-only" && ["edit", "delete", "move", "execute"].includes(kind);
  const pick = (kinds: string[]) => kinds.map((k) => options.find((o) => o.kind === k)).find(Boolean);
  const choice = blocked ? pick(["reject_once", "reject_always"]) : pick(["allow_once", "allow_always"]);
  return choice ? { outcome: { outcome: "selected", optionId: choice.optionId } } : { outcome: { outcome: "cancelled" } };
}

/** Text of an ACP content block (or list of them). */
function contentText(c: Json): string {
  if (!c) return "";
  if (Array.isArray(c)) return c.map(contentText).filter(Boolean).join("\n");
  if (c.type === "text") return String(c.text ?? "");
  if (c.type === "content") return contentText(c.content);
  if (c.type === "diff") return `edited ${c.path ?? "a file"}`;
  if (c.type === "terminal") return "[terminal]";
  if (c.type === "resource_link") return String(c.uri ?? "");
  if (c.type === "resource") return String(c.resource?.text ?? c.resource?.uri ?? "");
  return `[${c.type}]`;
}

/**
 * Translate one session/update into Bubble AI events. `tools` remembers each tool call's name so
 * results can be matched to it. Exported for tests.
 */
export function parseAcpUpdate(update: Json, tools = new Map<string, string>(), agents = new Map<string, string[]>()): AdapterEvent[] {
  return [...parseAcpMessage(update, tools), ...acpSubAgents(update, agents)];
}

/** Keeps `going` in step with one session/update: the tool calls at work. Returns how many. */
export function acpGoing(update: Json, going: Set<string>): number {
  const id = update?.toolCallId;
  if (id && (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update")) {
    if (update.status === "completed" || update.status === "failed") going.delete(id);
    else if (update.sessionUpdate === "tool_call" || update.status === "in_progress") going.add(id);
  }
  return going.size;
}

function parseAcpMessage(update: Json, tools: Map<string, string>): AdapterEvent[] {
  switch (update?.sessionUpdate) {
    case "agent_message_chunk": {
      const t = contentText(update.content);
      return t ? [{ type: "text", text: t }] : [];
    }
    case "tool_call": {
      const name = toolName(update);
      tools.set(update.toolCallId, name);
      const out: AdapterEvent[] = [{ type: "tool_call", name, input: update.rawInput ?? (update.locations?.length ? { locations: update.locations } : {}) }];
      if (update.status === "completed" || update.status === "failed") out.push({ type: "tool_result", name, output: update.rawOutput ?? contentText(update.content).slice(0, 4000) });
      return out;
    }
    case "tool_call_update": {
      if (update.status !== "completed" && update.status !== "failed") return [];
      const name = tools.get(update.toolCallId) ?? toolName(update);
      const output = update.rawOutput ?? contentText(update.content).slice(0, 4000);
      return [{ type: "tool_result", name, output: update.status === "failed" ? { error: output } : output }];
    }
    case "plan": {
      const entries: Json[] = update.entries ?? [];
      const active = entries.find((e) => e.status === "in_progress") ?? entries.find((e) => e.status === "pending");
      return active ? [{ type: "status", text: String(active.content).slice(0, 200) }] : [];
    }
    default:
      return [];
  }
}

/** A tool call's name: MCP tools keep their server-qualified name so Bubble AI can recognize its own. */
function toolName(u: Json): string {
  // Hermes's service adds to the name of each of a session's MCP servers: "mcp__editor_notion_1a2b3c4d__search"
  const plain = (name: string) => name.replace(/^mcp__editor_(.+?)_[0-9a-f]{8}__/, "mcp__$1__");
  const title = plain(String(u.title ?? "").trim());
  const raw = u._meta?.toolName ?? u.rawInput?.tool ?? null;
  if (typeof raw === "string" && raw) return plain(raw);
  // agents title MCP calls like "wisp/chat_send", "mcp__wisp__chat_send" or "chat_send (wisp MCP Server)"
  const m = title.match(/^(?:mcp__)?wisp(?:__|\/|\.|:)\s*([a-z_]+)/i) ?? title.match(/^([a-z][a-z_]+)\s*\(wisp/i);
  if (m) return `wisp.${m[1]}`;
  if (u.kind && u.kind !== "other") return title ? `${u.kind}: ${title}`.slice(0, 120) : u.kind;
  return (title || "tool").slice(0, 120);
}

export interface AcpCommand {
  command: string;
  args: string[];
  /** over the run's own */
  env?: Record<string, string>;
  /** it gives its tools a few seconds to start and goes on without those that take longer, so it's only told of them once they're up (ready-tools.ts) */
  toolsReady?: boolean;
  /** the kinds of apps at a web address it's given */
  webApps?: WebAppKind[];
  /** once it's gone */
  ended?: () => void;
}

/** Pick a model with whatever the agent offers: the `models` list, or a "model" config option. */
async function chooseModel(conn: AcpConnection, sessionId: string, session: Json, model: string | null | undefined) {
  if (!model) return;
  const options: Json[] = session?.configOptions ?? [];
  const opt = options.find((o) => o?.category === "model" || o?.id === "model");
  if (opt) return conn.request("session/set_config_option", { sessionId, configId: opt.id, value: model }, 15_000).catch(() => {});
  if (session?.models) return conn.request("session/set_model", { sessionId, modelId: model }, 15_000).catch(() => {});
}

/** Effort is a "thought_level" config option where an agent has one. None asked for is the one the session began with. */
export async function chooseEffort(conn: AcpConnection, sessionId: string, session: Json, effort: string | null | undefined) {
  const opt = (session?.configOptions ?? []).find((o: Json) => o?.category === "thought_level");
  const want = String(effort || (opt?.currentValue ?? "")).toLowerCase();
  const value = want && opt?.options?.find((o: Json) => String(o.value ?? o.id).toLowerCase() === want);
  if (value) await conn.request("session/set_config_option", { sessionId, configId: opt.id, value: value.value ?? value.id }, 15_000).catch(() => {});
}

/**
 * The agent's own pick of the harness's permission modes when it has one there; otherwise full
 * access turns on a mode that skips the agent's own approvals ("yolo", "bypassPermissions") and
 * read-only a planning one. A mode that counts as more than the run's access (the device turned
 * full access off) is never set.
 */
async function chooseMode(conn: AcpConnection, sessionId: string, session: Json, access: AccessLevel, picked?: string | null) {
  const { modes = [] } = acpModes(session);
  const allowed = (m: HarnessMode) => RANK[m.access] <= RANK[access];
  const mine = picked ? modes.find((m) => m.id === picked && allowed(m)) : undefined;
  const want = access === "full" ? /yolo|bypass|full|auto/i : access === "read-only" ? /plan|read|ask/i : null;
  const mode = mine ?? (want ? modes.find((m) => want.test(`${m.id} ${m.label}`) && allowed(m)) : undefined);
  if (!mode) return;
  const opt = (session?.configOptions ?? []).find((o: Json) => o?.category === "mode");
  if (!session?.modes && opt) await conn.request("session/set_config_option", { sessionId, configId: opt.id, value: mode.id }, 15_000).catch(() => {});
  else await conn.request("session/set_mode", { sessionId, modeId: mode.id }, 15_000).catch(() => {});
}

const RANK: Record<AccessLevel, number> = { "read-only": 0, edit: 1, full: 2 };

/** What a mode counts as, from its id and name: skipping approvals is full access, planning or reading is read-only. Exported for tests. */
export function modeAccess(text: string): AccessLevel {
  if (/yolo|bypass|full|danger|unrestricted/i.test(text)) return "full";
  if (/plan|read[-_ ]?only|readonly|\bread\b|view/i.test(text)) return "read-only";
  return "edit";
}

/** Categories Bubble AI picks itself (model, effort, mode); the rest of an agent's config options are its other settings. */
const OWN_CATEGORIES = new Set(["model", "thought_level", "mode"]);

/** The agent's own values for its other config options, where the session has them and the value is one it offers. */
async function chooseSettings(conn: AcpConnection, sessionId: string, session: Json, settings: RunInput["harnessSettings"]) {
  if (!settings) return;
  for (const opt of acpOptions(session).options ?? []) {
    const v = settings[opt.id];
    if (v === undefined || v === null) continue;
    const value = opt.choices?.find((c) => c.value === String(v))?.value;
    if (value !== undefined) await conn.request("session/set_config_option", { sessionId, configId: opt.id, value }, 15_000).catch(() => {});
  }
}

function lastLine(s: string) {
  return s.trim().split("\n").pop() ?? "";
}

/** Start an ACP agent and connect to it (through the run's launcher, if it has one), held to its folders when the run says so. */
export async function spawnAcp(label: string, input: RunInput, cmd: AcpCommand, onNotify: (method: string, params: Json) => void, onRequest: (method: string, params: Json) => Promise<Json>): Promise<AcpConnection> {
  const l = await launched(input, cmd.command, cmd.args, { ...cmd.env, ...input.env });
  const held = input.lock ? lockCommand(input.lock, l.command, l.args) : l;
  if (!held) throw new Error(`${label} can't be kept to its own folder on this computer, so it needs full access here`);
  const conn = new AcpConnection(spawnCommand(held.command, held.args, { cwd: l.cwd, env: { ...process.env, ...l.env, ...cmd.env }, stdio: ["pipe", "pipe", "pipe"] }), onNotify, onRequest);
  if (cmd.toolsReady) conn.toolsReady = { cwd: l.cwd, lock: input.lock };
  conn.webApps = cmd.webApps;
  conn.hide = (input.connectors ?? []).flatMap((c) => (c.kind === "mcp-http" ? [c.url ?? "", ...Object.values(c.headers ?? {})] : [])).map((v) => v.replace(/^(?:Bearer|Basic|Token)\s+/i, "")).filter((v) => v.length >= 6);
  if (cmd.ended) void conn.exited.then(cmd.ended).catch(() => {});
  return conn;
}

/**
 * Initialize a started agent and give it its session (resumed, or a new one) with the run's mode,
 * model, effort and settings. `opened` hears the session id as soon as there is one. Returns it with
 * the prompt to send: all of it (`fromStart`) when the session to resume turned out to be gone, and
 * whether the agent says it takes pictures in a prompt.
 */
export async function openAcpSession(conn: AcpConnection, label: string, input: RunInput, onEvent: (e: AdapterEvent) => void, opened: (sessionId: string) => void): Promise<{ sessionId: string; prompt: string; session: Json; takesPictures: boolean }> {
  let servers = acpMcpServers(input.mcp, input.browser, input.connectors);
  // they start while the app does, and the ones at a web address are reached with them
  if (conn.toolsReady) servers.push(...acpWebServers(input.connectors, HERMES_WEB_APPS));
  if (conn.toolsReady && servers.length > HERMES_MOST) {
    onEvent({ type: "notice", text: `${label} takes ${HERMES_MOST} connected apps and tools at a time, so it goes without ${servers.slice(HERMES_MOST).map((s) => s.name).join(", ")}.` });
    servers = servers.slice(0, HERMES_MOST);
  }
  const tools = conn.toolsReady && servers.length ? new ReadyTools(conn.toolsReady) : null;
  if (tools) void conn.exited.then(() => tools.close());
  const starting = tools?.start(servers);
  const init = await conn.request("initialize", { protocolVersion: PROTOCOL_VERSION, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: "wisp", version: "0.1.0" } }, 60_000);
  if (!tools) servers.push(...acpWebServers(input.connectors, conn.webApps ?? []));
  for (const { name, why } of (await starting) ?? []) {
    if (name === OWN_TOOLS) throw new AcpError(`Bubble's tools didn't start, so this stopped before it began: ${why}`);
    onEvent({ type: "notice", text: `Connected app ${name} didn't start: ${why}` });
  }
  let at = await enterSession(conn, label, input, tools?.servers() ?? servers, init, onEvent, opened);
  // an app that was too busy to look at them is asked again, as if they were new to it
  for (let again = 0; tools?.unasked().length && again < 2; again++) at = await enterSession(conn, label, input, tools.servers(), init, onEvent, opened);
  for (const name of tools?.unasked() ?? []) {
    if (name === OWN_TOOLS) throw new AcpError(`${label} started without Bubble's tools, so this stopped before it began. This computer may be very busy: try again in a moment.`);
    onEvent({ type: "notice", text: `${label} started without ${name}, so it can't use it for now.` });
  }
  await chooseMode(conn, at.sessionId, at.session, input.access ?? "edit", input.mode);
  await chooseModel(conn, at.sessionId, at.session, input.model);
  if (input.effort) await chooseEffort(conn, at.sessionId, at.session, input.effort);
  await chooseSettings(conn, at.sessionId, at.session, input.harnessSettings);
  return { ...at, takesPictures: init?.agentCapabilities?.promptCapabilities?.image === true };
}

/** The session to go on with, or a new one when it's gone. */
async function enterSession(conn: AcpConnection, label: string, input: RunInput, mcpServers: Json[], init: Json, onEvent: (e: AdapterEvent) => void, opened: (sessionId: string) => void): Promise<{ sessionId: string; prompt: string; session: Json }> {
  let sessionId: string | null = null;
  let session: Json = null;
  let prompt = input.prompt;
  if (input.sessionId && init?.agentCapabilities?.loadSession) {
    try {
      session = await conn.request("session/load", { sessionId: input.sessionId, cwd: input.cwd, mcpServers }, 120_000);
      sessionId = input.sessionId;
      opened(sessionId);
    } catch {
      session = null; // gone or expired: start fresh below
    }
  }
  if (!sessionId) {
    // the chat it was in is gone, so this one needs to hear what that one already knew
    if (input.sessionId && input.fromStart) prompt = input.fromStart;
    try {
      session = await conn.request("session/new", { cwd: input.cwd, mcpServers }, 120_000);
    } catch (err) {
      if (!mcpServers.length || !/mcp/i.test((err as Error).message)) throw err;
      const problem = `${label} rejected Bubble's tools. Shared memory is required, so this run stopped before your task started. Choose a harness that accepts MCP tools in Agent settings → AI, or connect this harness as an external agent with bubble-ai-mcp configured in its own settings.`;
      onEvent({ type: "status", text: problem });
      throw new AcpError(problem);
    }
    sessionId = session?.sessionId as string | null;
    if (!sessionId) throw new AcpError(`${label} didn't start a session`);
    opened(sessionId);
    onEvent({ type: "session", id: sessionId });
  }
  return { sessionId, prompt, session };
}

/** One prompt in an open session, with the pictures it shows: ends with the agent's stopReason. `said` is the text its updates carried. */
export async function promptAcp(conn: AcpConnection, label: string, input: RunInput, sessionId: string, prompt: string, pictures: RunPicture[], onEvent: (e: AdapterEvent) => void, said: () => string, usageOf: (usage: Json) => Json = (u) => u): Promise<RunResult> {
  const res = await conn.request("session/prompt", { sessionId, prompt: acpPrompt(prompt, pictures) });
  const spent = usageOf(res?.usage);
  if (input.signal?.aborted || res?.stopReason === "cancelled") throw new Error("cancelled");
  if (res?.stopReason === "refusal" && !said().trim()) throw new Error(`${label} refused the request`);
  const usage = acpUsage(spent, input);
  if (usage) onEvent(usage);
  return { finalText: said().trim(), sessionId };
}

/** A failed run in words for the chat. */
export function acpFailure(err: unknown, label: string): string {
  return err instanceof AcpError && /auth/i.test(err.message) ? `${label} isn't signed in on this device: ${err.message}` : (err as Error).message;
}

/**
 * ACP apps whose process is kept between messages (acp-live.ts). Only Hermes: its ACP server was
 * checked for this (cancel, late updates, per-session MCP servers, usage). The rest start one
 * process per message until theirs is checked too.
 */
export const ACP_KEEP_OPEN: Record<string, AcpKeep> = {
  hermes: {
    // where its sign-in and provider live: a process started before they changed must not go on
    home: (env) => env.HERMES_HOME || path.join(os.homedir(), ".hermes"),
    // it reports the tokens of the whole process's life, not of the last prompt
    totalUsage: true,
    // acp_adapter/server.py: "User correction/guidance after interrupt"
    repeatsCancelled: true,
  },
};

/**
 * An adapter for any harness that speaks ACP, started with `binary args...` (a device changes
 * these in its node.json `harnesses` section; see deviceAdapters).
 */
export function acpAdapter(info: { id: string; label: string; binary: string; args: string[]; /** asked for the version when the ACP program prints none (pi-acp: pi) */ cli?: string; vm?: { binary: string; args: string[] } }): HarnessAdapter {
  /** What to start for a run here: `command`, unless it's a Hermes that works through a service (hermes-service.ts). */
  const starts = async (input: RunInput): Promise<AcpCommand> => {
    const cmd = { ...command(input), ...(info.id === "hermes" ? { webApps: HERMES_WEB_APPS } : {}) };
    const service = info.id === "hermes" && !input.launch ? await hermesService(cmd.command) : null;
    if (!service) return cmd;
    return { ...(input.lock?.home ? await heldHermes(service, input.lock.home) : cmd), toolsReady: true };
  };
  const command = (input?: RunInput): AcpCommand => {
    // inside a VM the agent is the copy that comes with the image, not whatever this device's node.json points at
    const base: AcpCommand = input?.launch && info.vm ? { command: info.vm.binary, args: info.vm.args } : { command: info.binary, args: info.args, env: acpEnv(info.id) };
    return input && input.ownPlugins !== true ? { ...base, args: [...base.args, ...acpIsolationArgs(info.id, input)] } : base;
  };

  return {
    id: info.id,
    label: info.label,
    binary: info.binary,

    ...(ACP_KEEP_OPEN[info.id] ? { live: async (input: RunInput) => AcpLiveSession.start(info.label, await starts(input), ACP_KEEP_OPEN[info.id], input) } : {}),

    async run(input: RunInput, onEvent: (e: AdapterEvent) => void): Promise<RunResult> {
      const tools = new Map<string, string>();
      const agents = new Map<string, string[]>();
      const going = new Set<string>();
      let text = "";
      let prompting = false;
      let sessionId: string | null = null;

      const conn = await spawnAcp(
        info.label,
        input,
        await starts(input),
        (method, params) => {
          if (method !== "session/update" || !prompting || (sessionId && params?.sessionId !== sessionId)) return;
          for (const e of parseAcpUpdate(params.update, tools, agents)) {
            if (e.type === "text") text += e.text;
            onEvent(e);
          }
          input.heard?.(acpGoing(params.update, going));
        },
        async (method, params) => {
          if (method === "session/request_permission") return permissionOutcome(params, input.access ?? "edit");
          // Bubble AI doesn't offer files or terminals to the agent; it uses its own
          throw new Error(`${method} is not supported by Bubble AI`);
        },
      );
      conn.heard = () => input.heard?.();
      const onAbort = () => {
        if (sessionId) conn.notify("session/cancel", { sessionId });
        setTimeout(() => conn.close(), 3000).unref();
      };
      input.signal?.addEventListener("abort", onAbort, { once: true });
      // cancelled while it was starting: the listener won't hear of that
      if (input.signal?.aborted) onAbort();

      try {
        const s = await openAcpSession(conn, info.label, input, onEvent, (id) => (sessionId = id));
        prompting = true;
        return await promptAcp(conn, info.label, input, s.sessionId, s.prompt, s.takesPictures ? shownPictures(input, s.prompt) : [], onEvent, () => text);
      } catch (err) {
        if (input.signal?.aborted) throw new Error("cancelled");
        throw new Error(acpFailure(err, info.label));
      } finally {
        input.signal?.removeEventListener("abort", onAbort);
        conn.close();
        await Promise.race([conn.exited, new Promise((r) => setTimeout(r, 2000))]);
      }
    },

    /**
     * Start the agent once to read the models it offers (from session/new). Agents that list
     * none still get a catalog entry so people can see the harness is installed. With `place`, the
     * copy installed there (a VM) is asked instead.
     */
    async catalog(place?: CatalogPlace): Promise<HarnessCatalog> {
      if (place && !info.vm) return { harness: info.id, version: null, models: [], efforts: [] };
      const cmd: AcpCommand = place ? { command: info.vm!.binary, args: info.vm!.args } : command();
      const version = place ? await place.exec(cmd.command, ["--version"], { timeout: 20_000 }).then(versionLine, () => null) : await commandVersion(info.cli ?? info.binary);
      const base: HarnessCatalog = { harness: info.id, version, models: [], efforts: [], ...(info.id === "hermes" && version !== null ? { webApps: HERMES_WEB_APPS } : {}) };
      if (version === null) return base;
      const dir = place ? null : fs.mkdtempSync(path.join(os.tmpdir(), "wisp-acp-"));
      const l = place ? await place.launch({ command: cmd.command, args: cmd.args, cwd: "", env: {} }) : { command: cmd.command, args: cmd.args, cwd: dir!, env: cmd.env ?? {} };
      const child = spawnCommand(l.command, l.args, { cwd: l.cwd, env: { ...process.env, ...l.env }, stdio: ["pipe", "pipe", "pipe"] });
      // agents announce their "/" commands in a session/update right after the session starts
      let announced: (c: Json) => void = () => {};
      const commands = new Promise<Json>((r) => (announced = r));
      const conn = new AcpConnection(
        child,
        (method, params) => {
          if (method === "session/update" && params?.update?.sessionUpdate === "available_commands_update") announced(params.update.availableCommands);
        },
        async () => ({ outcome: { outcome: "cancelled" } }),
      );
      try {
        await conn.request("initialize", { protocolVersion: PROTOCOL_VERSION, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } }, 20_000);
        const session = await conn.request("session/new", { cwd: dir ?? `${place!.home}/files`, mcpServers: [] }, place ? 60_000 : 20_000);
        const listed = await Promise.race([commands, new Promise((r) => setTimeout(() => r(null), 3000).unref())]);
        return { ...base, ...acpModels(session), ...acpModes(session), ...acpOptions(session), commands: acpCommands(listed) };
      } catch {
        return base;
      } finally {
        conn.close();
        if (dir) {
          // On Windows the agent's folder can't be removed while the agent is still exiting (it starts
          // through a .cmd shim, so closing stops the shim first). A folder left behind must never
          // cost the harness its place in the list.
          await Promise.race([Promise.all([conn.exited, conn.stopped]), new Promise((r) => setTimeout(r, 3000).unref())]);
          await fsp.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 }).catch(() => {});
        }
      }
    },
  };
}

/**
 * Commands that make no sense in a chat run one message at a time: Bubble AI has its own (/new, /compact,
 * /stop, /model, /context), or they act on a running turn that Bubble AI's runs never leave open.
 */
const ACP_CHAT_SKIP = new Set(["new", "reset", "clear", "compact", "compress", "model", "mode", "config", "context", "steer", "queue", "stop"]);

/** The commands from an available_commands_update; an agent runs them when a prompt starts with "/name". Exported for tests. */
export function acpCommands(list: Json): CommandOption[] {
  if (!Array.isArray(list)) return [];
  return list
    .filter((c: Json) => typeof c?.name === "string" && c.name.trim() && !ACP_CHAT_SKIP.has(c.name.trim().replace(/^\//, "")))
    .slice(0, 500)
    .map((c: Json) => ({ name: c.name.trim().replace(/^\//, ""), description: shortDescription(c.description), hint: typeof c.input?.hint === "string" ? c.input.hint.slice(0, 120) : undefined, kind: "command" as const, via: "raw" as const, builtIn: true }));
}

/** Models and effort levels from a session/new response. Exported for tests. */
export function acpModels(session: Json): Pick<HarnessCatalog, "models" | "efforts" | "defaultModel" | "defaultEffort"> {
  const options: Json[] = session?.configOptions ?? [];
  const modelOpt = options.find((o) => o?.category === "model");
  const effortOpt = options.find((o) => o?.category === "thought_level");
  const flat = (opt: Json): Json[] => (opt?.options ?? []).flatMap((o: Json) => (Array.isArray(o.options) ? o.options : [o]));
  let models: ModelOption[] = flat(modelOpt).map((o) => ({ id: String(o.value ?? o.id), label: String(o.name ?? o.value), description: o.description ?? undefined }));
  let defaultModel: string | undefined = modelOpt?.currentValue ?? undefined;
  if (!models.length && session?.models?.availableModels) {
    models = session.models.availableModels.map((m: Json) => ({ id: String(m.modelId), label: String(m.name ?? m.modelId), description: m.description ?? undefined }));
    defaultModel = session.models.currentModelId ?? undefined;
  }
  const efforts = flat(effortOpt).map((o) => String(o.value ?? o.id));
  return { models: models.slice(0, 200), efforts, defaultModel, defaultEffort: effortOpt?.currentValue ?? undefined };
}

/** The permission modes a session/new response offers (its `modes`, or a "mode" config option). Exported for tests. */
export function acpModes(session: Json): Pick<HarnessCatalog, "modes" | "defaultMode"> {
  const listed: Json[] = Array.isArray(session?.modes?.availableModes) ? session.modes.availableModes : [];
  const opt = (session?.configOptions ?? []).find((o: Json) => o?.category === "mode");
  const raw = listed.length ? listed.map((m) => ({ id: m.id, name: m.name, description: m.description })) : (opt?.options ?? []).flatMap((o: Json) => (Array.isArray(o.options) ? o.options : [o])).map((o: Json) => ({ id: o.value ?? o.id, name: o.name, description: o.description }));
  const modes = raw
    .filter((m: Json) => typeof m.id === "string" && m.id.trim())
    .slice(0, 30)
    .map((m: Json) => ({ id: String(m.id).slice(0, 64), label: String(m.name ?? m.id).slice(0, 80), ...(m.description ? { description: shortDescription(m.description) } : {}), access: modeAccess(`${m.id} ${m.name ?? ""}`) }));
  if (!modes.length) return {};
  const current = listed.length ? session.modes.currentModeId : opt?.currentValue;
  return { modes, ...(typeof current === "string" ? { defaultMode: current } : {}) };
}

/** A session's other config options (not its model, effort or mode), as settings an agent can pick for itself. Exported for tests. */
export function acpOptions(session: Json): Pick<HarnessCatalog, "options"> {
  const options = ((session?.configOptions ?? []) as Json[])
    .filter((o) => typeof o?.id === "string" && !OWN_CATEGORIES.has(o.category) && o.id !== "model" && (o.type === "select" || Array.isArray(o.options)))
    .slice(0, 100)
    .map((o) => {
      const choices = (o.options ?? []).flatMap((c: Json) => (Array.isArray(c.options) ? c.options : [c])).filter((c: Json) => (c.value ?? c.id) !== undefined).slice(0, 100).map((c: Json) => ({ value: String(c.value ?? c.id), ...(c.name ? { label: String(c.name).slice(0, 120) } : {}) }));
      return { id: String(o.id).slice(0, 120), label: String(o.name ?? o.id).slice(0, 120), ...(o.description ? { description: shortDescription(o.description) } : {}), type: "enum" as const, choices, ...(o.currentValue !== undefined ? { default: String(o.currentValue) } : {}) };
    })
    .filter((o) => o.choices.length);
  return options.length ? { options } : {};
}

/**
 * The `usage` ACP agents may return with the end of a prompt (ACP's token usage fields). Agents
 * that don't send it give nothing. Exported for tests.
 */
export function acpUsage(usage: any, input: { model?: string | null; effort?: string | null } = {}): Extract<AgentEvent, { type: "usage" }> | null {
  if (!usage || !(usage.totalTokens || usage.inputTokens || usage.outputTokens)) return null;
  const n = (v: unknown) => (typeof v === "number" && v >= 0 ? v : undefined);
  const inputTokens = n(usage.inputTokens);
  const outputTokens = n(usage.outputTokens);
  return {
    type: "usage",
    model: input.model ?? undefined,
    effort: input.effort ?? null,
    contextUsed: n(usage.totalTokens) ?? (inputTokens ?? 0) + (outputTokens ?? 0),
    ...(inputTokens !== undefined || outputTokens !== undefined ? { inputTokens: inputTokens ?? 0, outputTokens: (outputTokens ?? 0) + (n(usage.thoughtTokens) ?? 0), cachedInputTokens: n(usage.cachedReadTokens) } : {}),
  };
}
