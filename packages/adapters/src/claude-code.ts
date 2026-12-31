import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { planFromWindows, webAppKind, type AccessLevel, type AgentEvent, type HarnessCatalog, type HarnessMode, type HarnessOption, type PlanUsage, type PlanWindow } from "@bubble-ai/core";
import type { AdapterEvent, CatalogPlace, HarnessAdapter, RunInput, RunPlace, RunResult } from "./types.ts";
import { CLAUDE_BUILTINS, claudeCommands, claudeInitCommands, commandsIn, skillsIn } from "./commands.ts";
import { askClaudeModels } from "./claude-models.ts";
import { RunFiles, commandVersion, launched, runJsonl } from "./process.ts";
import { claudeContent, claudeRefusal, shownPictures } from "./pictures.ts";
import { ClaudeSubAgents } from "./subagents.ts";
import { claudeProjectRisks, plainFolders } from "./project-settings.ts";

const PERMISSION_MODE: Record<AccessLevel, string> = { "read-only": "plan", edit: "acceptEdits", full: "bypassPermissions" };

/**
 * Claude Code's permission modes (its --permission-mode ids). A run has nobody to answer a prompt,
 * so in the asking modes only what Bubble AI allows for the agent's access runs. Exported for tests.
 */
export const CLAUDE_MODES: HarnessMode[] = [
  { id: "plan", label: "Plan", description: "Looks around and plans; changes nothing", access: "read-only" },
  { id: "manual", label: "Ask first", description: "Asks before anything not already allowed", access: "edit" },
  { id: "acceptEdits", label: "Accept edits", description: "Edits files without asking", access: "edit" },
  { id: "auto", label: "Auto", description: "Claude checks each action and blocks risky ones", access: "edit" },
  { id: "dontAsk", label: "Don't ask", description: "Runs only what's already allowed, never asks", access: "edit" },
  { id: "bypassPermissions", label: "Bypass permissions", description: "No checks at all", access: "full" },
];

/**
 * Claude Code settings an agent can have its own value for, passed with --settings for its runs only.
 * Only these: other keys (hooks, apiKeyHelper) run commands. Exported for tests.
 */
export const CLAUDE_OPTIONS: HarnessOption[] = [
  { id: "alwaysThinkingEnabled", label: "Always think", description: "Think before every answer", type: "bool", default: false },
  {
    id: "outputStyle",
    label: "Output style",
    description: "How it writes its answers",
    type: "enum",
    choices: [{ value: "default", label: "Default" }, { value: "Explanatory", label: "Explanatory" }, { value: "Learning", label: "Learning" }],
    default: "default",
  },
  { id: "autoCompactEnabled", label: "Auto-compact", description: "Shrink the conversation when it gets full", type: "bool", default: true },
  { id: "includeCoAuthoredBy", label: "Co-author commits", description: "Add Claude as co-author on its commits", type: "bool", default: true },
];

const RANK: Record<AccessLevel, number> = { "read-only": 0, edit: 1, full: 2 };

/** The --permission-mode for a run: the agent's own pick when it is one of Claude Code's and within its access, else its access's. Exported for tests. */
export function claudeMode(input: Pick<RunInput, "mode" | "access">): string {
  const access = input.access ?? "edit";
  const mine = CLAUDE_MODES.find((m) => m.id === input.mode);
  return mine && RANK[mine.access] <= RANK[access] ? mine.id : PERMISSION_MODE[access];
}

/** The settings layered on for a run (--settings): fast mode and the agent's own values for CLAUDE_OPTIONS. Exported for tests. */
export function claudeRunSettings(input: Pick<RunInput, "fast" | "harnessSettings">): Record<string, unknown> | null {
  const out: Record<string, unknown> = {};
  // Claude Code's fast mode is a setting (what /fast toggles)
  if (input.fast) out.fastMode = true;
  for (const opt of CLAUDE_OPTIONS) {
    const v = input.harnessSettings?.[opt.id];
    if (v === undefined || v === null) continue;
    if (opt.type === "bool" && typeof v === "boolean") out[opt.id] = v;
    else if (opt.type === "enum" && opt.choices?.some((c) => c.value === v)) out[opt.id] = v;
  }
  return Object.keys(out).length ? out : null;
}
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
/** How long Claude Code waits for an MCP server to start (its MCP_TIMEOUT), in milliseconds. */
export const MCP_STARTUP_MS = 180_000;

/** The MCP servers a run gets (Bubble AI's tools, its computer's browser, its connectors), as Claude Code's config, or null without any. Exported for tests. */
export function claudeMcpConfig(input: RunInput): { mcpServers: Record<string, unknown> } | null {
  const servers: Record<string, unknown> = {};
  if (input.mcp) servers.wisp = { type: "stdio", ...input.mcp };
  if (input.browser) servers.browser = { type: "stdio", ...input.browser };
  for (const c of input.connectors ?? []) {
    if (servers[c.name]) continue;
    if (c.kind === "mcp-stdio") servers[c.name] = { type: "stdio", command: c.command, args: c.args ?? [], env: c.env ?? {} };
    else if (c.kind === "mcp-http") servers[c.name] = { type: webAppKind(c.url ?? ""), url: c.url, headers: c.headers ?? {} };
  }
  return Object.keys(servers).length ? { mcpServers: servers } : null;
}

/**
 * Claude Code's own tools an agent may use without anyone there to say yes, by access level. A run
 * has nobody to answer a permission prompt, so anything not listed is refused. At "edit" it reads
 * the web; it changes files in its working folder and the folders it was given (acceptEdits with
 * --add-dir), and runs commands only inside Claude Code's sandbox (claudeSandbox), which allows them
 * on its own. "read-only" stays in plan mode; "full" bypasses prompts altogether.
 */
const OWN_TOOLS: Record<AccessLevel, string[]> = { "read-only": ["WebSearch", "WebFetch"], edit: ["WebSearch", "WebFetch"], full: [] };

/**
 * Claude Code's own tools that can't do anything in a Bubble AI run, so their descriptions (about
 * 2,400 tokens, read before every chat) are left out: timers and wake-ups die with the run (Bubble AI
 * has follow-ups, routines and watches), findings and phone alerts go to an app nobody has open,
 * cloud triggers and plugins belong to the person's own account, and ListAgents would show an agent
 * the person's other Claude Code sessions. Exported for tests.
 */
export const CLAUDE_UNUSED_TOOLS = ["CronCreate", "CronDelete", "CronList", "ScheduleWakeup", "ReportFindings", "PushNotification", "RemoteTrigger", "SavePlugin", "ListAgents"];

/** "/" commands that never run a workflow; the rest (a deep research, a code review, a person's own) might. */
const PLAIN_COMMANDS = /^\s*\/(?:compact|context|cost|init|pr-comments|review|security-review|usage)\b/;

/**
 * Claude Code runs a workflow only when someone asks for one, and its tool's description costs about
 * 1,500 tokens in every chat, so it's there when the request asks: in words, or with a "/" command
 * that may run one. Exported for tests.
 */
export const wantsWorkflow = (prompt: string) =>
  (/^\s*\//.test(prompt) && !PLAIN_COMMANDS.test(prompt)) || /\b(?:workflows?|ultracode|orchestrat\w*|multi-?agent|sub-?agents?|fan(?:s|ned|ning)?[ -]?out)\b/i.test(prompt);

/**
 * Skills that come with Claude Code. Each is listed by name alone: the agent can still use one and
 * "/" still runs it, without about 1,600 tokens of descriptions in every chat. The person's own and
 * a project's skills keep theirs.
 */
const CLAUDE_BUNDLED_SKILLS = [
  "batch", "claude-api", "claude-approvals", "code-review", "dataviz", "debug", "deep-research", "design-sync", "doctor", "eval-builder", "fewer-permission-prompts",
  "keybindings-help", "loop", "plugin-authoring", "run", "run-skill-generator", "schedule", "simplify", "update-config", "verify", "workflow-authoring",
];

/**
 * "Can edit files" means the same on every harness: commands reach the network (local servers too)
 * but write only in the working folder and `input.folders` (plus the sandbox's own temp folder). A
 * command can't step outside the sandbox, and where the sandbox can't run, commands are refused
 * rather than run without it. Exported for tests.
 */
export function claudeSandbox(input: RunInput): Record<string, unknown> | null {
  if ((input.access ?? "edit") !== "edit") return null;
  return {
    enabled: true,
    autoAllowBashIfSandboxed: true,
    allowUnsandboxedCommands: false,
    filesystem: { allowWrite: [...new Set(input.folders ?? [])] },
    network: { allowedDomains: ["*"], allowLocalBinding: true },
  };
}

/** The project settings that keep a run from using the project's own (claudeProjectRisks): below full access, outside a VM. */
export function claudeSkipsProject(input: Pick<RunInput, "access" | "cwd" | "ownPlugins" | "launch">): string[] {
  return input.access === "full" || input.launch ? [] : claudeProjectRisks(input.cwd, input.ownPlugins !== true);
}

/** Said once in a run that leaves them out. */
export const skippedProject = (risks: string[]) => `What this folder brings for Claude Code can do more here than this agent may (${risks.join(", ")}), so only its instructions are used, not its settings and skills.`;

/**
 * CLI arguments for one run. Bubble AI's standing instructions (`system`) go in as Claude Code's own
 * system prompt from a private file, with the snapshot off so a resumed session rebuilds it every turn
 * and edits to the soul or instructions reach an ongoing conversation. The MCP config holds the agent's
 * token and connector secrets, so a run passes it as a private file (`mcpConfigFile`) rather than
 * inline, where `ps` would show it. Exported for tests.
 */
export function claudeArgs(input: RunInput, opts: { mcpConfigFile?: string; systemFile?: string } = {}): string[] {
  // partial messages stream the reply as it's written, so a voice call can speak its first sentence early
  const args = ["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages"];
  if (input.sessionId) args.push("--resume", input.sessionId);
  if (input.model) args.push("--model", input.model);
  if (input.effort) args.push("--effort", input.effort);
  args.push("--permission-mode", claudeMode(input));
  // fast mode, the agent's own settings and, at "edit", the sandbox, layered on for this run only (the person's settings.json stays as it is)
  const settings: Record<string, unknown> = claudeRunSettings(input) ?? {};
  // with the person's own setup let in, their choices about skills stand
  if (input.ownPlugins !== true) settings.skillOverrides = Object.fromEntries(CLAUDE_BUNDLED_SKILLS.map((n) => [n, "name-only"]));
  const sandbox = claudeSandbox(input);
  if (sandbox) settings.sandbox = sandbox;
  // a hook runs outside the sandbox and the permission mode, so one left in the working folder would undo both
  if (input.access !== "full" && input.ownPlugins !== true) settings.disableAllHooks = true;
  // nor a project's own settings when they can run something: its CLAUDE.md and rules still count (claudeEnv)
  const risky = claudeSkipsProject(input).length > 0;
  if (Object.keys(settings).length) args.push("--settings", JSON.stringify(settings));
  // a shared folder that brings skills like that is left to the shell, which the sandbox holds to it
  for (const dir of new Set([...(sandbox ? plainFolders(input.folders) : []), ...(risky ? [input.cwd] : [])])) args.push("--add-dir", dir);
  // not the person's own plugins, hooks, MCP servers or browser link: only what Bubble AI passes in below
  if (input.ownPlugins !== true) args.push("--strict-mcp-config", "--setting-sources", [...(input.ownMemory ? ["user"] : []), ...(risky ? [] : ["project", "local"])].join(","), "--no-chrome");
  else if (risky) args.push("--setting-sources", "user");
  if (input.system?.trim()) {
    if (opts.systemFile) args.push("--append-system-prompt-file", opts.systemFile);
    else args.push("--append-system-prompt", input.system);
    args.push("--system-prompt-snapshot", "off");
  }
  const mcp = claudeMcpConfig(input);
  if (mcp) args.push("--mcp-config", opts.mcpConfigFile ?? JSON.stringify(mcp));
  const allowed = [...OWN_TOOLS[input.access ?? "edit"], ...Object.keys(mcp?.mcpServers ?? {}).map((n) => `mcp__${n}`)];
  if (allowed.length) args.push("--allowedTools", allowed.join(","));
  args.push("--disallowedTools", [...CLAUDE_UNUSED_TOOLS, ...(wantsWorkflow(input.prompt) ? [] : ["Workflow"])].join(","));
  return args;
}

/**
 * Environment for one run. Claude Code keeps its own memory as it would in a terminal: it lives with
 * the agent's folder, so it's the agent's own; Bubble AI's shared memory sits beside it as tools.
 */
export function claudeEnv(input: RunInput): Record<string, string> {
  // a tool server that's slow to start (a busy or small computer) gets time to, instead of a run without Bubble AI's tools
  return { MCP_TIMEOUT: String(MCP_STARTUP_MS), ...(claudeSkipsProject(input).length ? { CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: "1" } : {}), ...input.env };
}

/** The line Claude Code's realtime input (`--input-format stream-json`) takes for one message, with the pictures it shows. */
export function claudeUserLine(input: Pick<RunInput, "prompt" | "images">, sessionId: string | null): string {
  return JSON.stringify({ type: "user", message: { role: "user", content: claudeContent(input.prompt, shownPictures(input, input.prompt)) }, parent_tool_use_id: null, session_id: sessionId ?? "" }) + "\n";
}

/**
 * Claude Code in print mode with stream-json output.
 * Docs: `claude -p --output-format stream-json --verbose [--resume <id>]`.
 */
export const claudeCode: HarnessAdapter = {
  id: "claude-code",
  label: "Claude Code",
  binary: "claude",
  systemPrompt: true,
  // its tool search is Anthropic's own API at work; anyone else's gets every tool in full
  findsTools: (connection) => !connection || connection.provider === "anthropic",

  async catalog(place?: CatalogPlace): Promise<HarnessCatalog> {
    // the user's default model, if they set one in Claude Code's settings
    const settingsFile = place ? `${place.home}/.claude/settings.json` : path.join(os.homedir(), ".claude", "settings.json");
    const text = place ? await place.readFile(settingsFile) : await fs.readFile(settingsFile, "utf8").catch(() => null);
    let settings: any = {};
    try {
      settings = text ? JSON.parse(text) : {};
    } catch {}
    const [version, known] = await Promise.all([
      place ? place.exec(this.binary, ["--version"], { timeout: 15_000 }).then((o) => o.trim().split("\n")[0] || null, () => null) : commandVersion(this.binary),
      askClaudeModels(this.binary, place),
    ]);
    // the default by the name the list has it under ("claude-opus-5-5" is "opus" while that's the newest)
    const usual = typeof settings.model === "string" ? (Object.keys(known.resolved).find((id) => known.resolved[id] === settings.model) ?? settings.model) : known.default;
    return {
      harness: this.id,
      version,
      defaultModel: usual,
      efforts: EFFORTS,
      modes: CLAUDE_MODES,
      defaultMode: PERMISSION_MODE.edit,
      options: CLAUDE_OPTIONS,
      // in a VM: its built-in commands (its own skill folders there aren't read from here)
      commands: place ? CLAUDE_BUILTINS : await claudeCommands(),
      models: known.models,
    };
  },

  async run(input: RunInput, onEvent: (e: AdapterEvent) => void): Promise<RunResult> {
    const turn = new ClaudeTurn(input, onEvent);
    const skipped = claudeSkipsProject(input);
    if (skipped.length) onEvent({ type: "status", text: skippedProject(skipped) });
    const files = new RunFiles("wisp-claude-");
    let proc;
    try {
      const mcp = claudeMcpConfig(input);
      const mcpFile = mcp ? await files.add("mcp.json", JSON.stringify(mcp)) : undefined;
      const systemFile = input.system?.trim() ? await files.add("system.md", input.system) : undefined;
      // plain words go in as they are; pictures only fit its JSON input, which ends the run once its input closes
      const shows = shownPictures(input, input.prompt).length > 0;
      const args = [...claudeArgs(input, { mcpConfigFile: mcpFile?.path, systemFile: systemFile?.path }), ...(shows ? ["--input-format", "stream-json"] : [])];
      const l = await launched(input, this.binary, args, claudeEnv(input), files.list);
      proc = await runJsonl(l.command, l.args, { cwd: l.cwd, env: l.env, stdin: shows ? claudeUserLine(input, input.sessionId ?? null) : input.prompt, signal: input.signal, heard: () => input.heard?.() }, (m) => turn.line(m));
    } finally {
      await files.cleanup();
    }

    if (input.signal?.aborted) throw new Error("cancelled");
    const { finalText, sessionId, error } = await turn.finish();
    if (error) throw new Error(error);
    if (proc.exitCode !== 0 && !finalText) throw new Error(lastLine(proc.stderr) || `claude exited with code ${proc.exitCode}`);
    return { finalText, sessionId };
  },
};

/**
 * One turn of Claude Code's stream-json output turned into Bubble AI events: what a one-shot run
 * reads until the process exits, and what a live session (claude-live.ts) reads until the turn's
 * `result` line. `finish` reports what only the end of a turn knows (its "/" list, usage).
 */
export class ClaudeTurn {
  finalText = "";
  sessionId: string | null;
  error: string | null = null;
  /** the turn's `result` line has arrived */
  done = false;
  private subAgents = new ClaudeSubAgents();
  /** a sub-agent finished after the `result`, so Claude Code is about to say more */
  private followUp = false;
  private toolNames = new Map<string, string>();
  /** tool calls without a result yet, its sub-agents' too */
  private tools = new Set<string>();
  private streamed = new Set<string>();
  private lastAssistant: any = null;
  private result: any = null;
  private plan: PlanUsage | undefined;
  private init: any = null;

  constructor(
    private input: RunInput,
    private onEvent: (e: AdapterEvent) => void,
  ) {
    this.sessionId = input.sessionId ?? null;
  }

  /** sub-agents still working in the background */
  get agentsRunning() {
    return this.subAgents.running.size;
  }

  /** A `result` came but the turn isn't over: background sub-agents, or what Claude Code says once they're in. */
  get more() {
    return !this.error && (this.followUp || this.agentsRunning > 0);
  }

  line(m: any) {
    for (const c of Array.isArray(m.message?.content) ? m.message.content : []) {
      if (m.type === "assistant" && c?.type === "tool_use") this.tools.add(c.id);
      if (m.type === "user" && c?.type === "tool_result") this.tools.delete(c.tool_use_id);
    }
    const running = this.agentsRunning;
    for (const e of this.subAgents.line(m)) this.onEvent(e);
    if (m.type === "result") this.followUp = false;
    else if (this.done && this.agentsRunning < running) this.followUp = true;
    const refused = this.input.images?.length ? claudeRefusal(m) : null;
    for (const e of refused ?? parseClaudeLine(m, this.toolNames, this.streamed)) {
      if (e.type === "session") this.sessionId = e.id;
      this.onEvent(e);
    }
    if (m.type === "system" && m.subtype === "init") this.init = m;
    const compacted = claudeCompactNotice(m);
    if (compacted) this.onEvent({ type: "notice", text: compacted });
    // a sub-agent's context isn't the agent's
    if (m.type === "assistant" && m.message?.usage && !m.parent_tool_use_id) this.lastAssistant = m;
    if (m.type === "rate_limit_event") this.plan = claudePlan(m.rate_limit_info) ?? this.plan;
    if (m.type === "result") {
      this.done = true;
      this.result = m;
      if (typeof m.result === "string") this.finalText = m.result;
      if (m.is_error) this.error = typeof m.result === "string" ? m.result : (m.subtype ?? "error");
    }
    this.input.heard?.(this.tools.size + this.agentsRunning);
  }

  async finish(): Promise<{ finalText: string; sessionId: string | null; error: string | null }> {
    const { input, init, plan } = this;
    // the session's own "/" list: what the device's catalog shows from now on
    if (init) {
      const known = input.place ? CLAUDE_BUILTINS : await claudeCommands().catch(() => []);
      const cwd = typeof init.cwd === "string" && init.cwd ? init.cwd : input.cwd;
      const project = await projectCommands(cwd, input.place);
      const mcpServers = Object.keys(claudeMcpConfig(input)?.mcpServers ?? {});
      const commands = claudeInitCommands(init, known, { project, mcpServers, vm: !!input.place });
      if (commands) this.onEvent({ type: "commands", commands });
    }
    const usage = claudeUsage(this.lastAssistant, this.result);
    if (usage) this.onEvent({ ...usage, effort: input.effort ?? null, ...(plan ? { plan } : {}) });
    else if (plan) this.onEvent({ type: "usage", plan });
    return { finalText: this.finalText, sessionId: this.sessionId, error: this.error };
  }
}

/**
 * Context in use = the last model call's full prompt (fresh + cached tokens) plus its output.
 * The window comes from the final result's per-model usage. The final result's `usage` is the
 * sum over every model call in the run, which is what the run cost. Exported for tests.
 */
/** "Compacted: 84k → 22k tokens" from the `compact_boundary` line a /compact run streams, else null. Exported for tests. */
export function claudeCompactNotice(m: any): string | null {
  if (m?.type !== "system" || m.subtype !== "compact_boundary") return null;
  const meta = m.compact_metadata ?? m.compactMetadata ?? {};
  const pre = Number(meta.pre_tokens ?? meta.preTokens);
  const post = Number(meta.post_tokens ?? meta.postTokens);
  const k = (n: number) => (n >= 1000 ? `${Math.round(n / 100) / 10}k` : String(n));
  if (pre > 0 && post > 0) return `Compacted: ${k(pre)} → ${k(post)} tokens`;
  return pre > 0 ? `Compacted (it was ${k(pre)} tokens).` : "Compacted.";
}

export function claudeUsage(lastAssistant: any, result: any): Extract<AgentEvent, { type: "usage" }> | null {
  const u = lastAssistant?.message?.usage;
  // an error Claude Code writes itself (not signed in, say) names "<synthetic>" as its model
  const named: string | undefined = lastAssistant?.message?.model;
  const model = named?.startsWith("<") ? undefined : named;
  const perModel = result?.modelUsage ?? {};
  const entry = (model && perModel[model]) ?? Object.values(perModel)[0];
  const total = result?.usage;
  if (!u && !entry && !total) return null;
  const cached = total ? (total.cache_read_input_tokens ?? 0) : 0;
  return {
    type: "usage",
    model: model ?? (Object.keys(perModel)[0] || undefined),
    contextUsed: u ? (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.output_tokens ?? 0) : undefined,
    contextWindow: (entry as any)?.contextWindow ?? undefined,
    // fresh, cache-written and cache-read input all count as read
    ...(total ? { inputTokens: (total.input_tokens ?? 0) + (total.cache_creation_input_tokens ?? 0) + cached, outputTokens: total.output_tokens ?? 0, cachedInputTokens: cached } : {}),
  };
}

const CLAUDE_WINDOWS: Record<string, string> = { five_hour: "5-hour", seven_day: "weekly", seven_day_opus: "weekly Opus", seven_day_sonnet: "weekly Sonnet", seven_day_overage_included: "weekly", overage: "extra usage" };

/**
 * A subscription's limits from Claude Code's `rate_limit_event` (stream-json): `utilization` is the
 * used fraction (0–1) and `resetsAt` epoch seconds, for the window that applies now and, where it
 * says, for each window (`unifiedWindows`). Nothing for API keys, which have no such limits. Exported for tests.
 */
export function claudePlan(info: any): PlanUsage | undefined {
  if (!info || typeof info !== "object") return undefined;
  const when = (s: unknown) => (typeof s === "number" && s > 0 ? new Date(s * 1000).toISOString() : null);
  const windows: PlanWindow[] = [];
  for (const [id, w] of Object.entries<any>(info.unifiedWindows ?? {})) {
    if (typeof w?.utilization === "number") windows.push({ window: CLAUDE_WINDOWS[id] ?? id, usedFraction: Math.max(0, w.utilization), resetsAt: when(w.resetsAt) });
  }
  if (!windows.length && typeof info.utilization === "number") windows.push({ window: CLAUDE_WINDOWS[info.rateLimitType] ?? info.rateLimitType ?? "limit", usedFraction: Math.max(0, info.utilization), resetsAt: when(info.resetsAt) });
  return planFromWindows(windows);
}

/** Translate one stream-json line into Bubble AI events. Exported for tests. */
export function parseClaudeLine(m: any, toolNames = new Map<string, string>(), streamed = new Set<string>()): AdapterEvent[] {
  const out: AdapterEvent[] = [];
  if (m.type === "system" && m.subtype === "init" && m.session_id) out.push({ type: "session", id: m.session_id });
  // what a sub-agent writes isn't the agent's reply; only its tool calls show
  const nested = !!m.parent_tool_use_id;
  // a message whose text already arrived piece by piece isn't sent again when it completes
  if (m.type === "stream_event" && !nested) {
    const e = m.event;
    if (e?.type === "message_start" && e.message?.id) streamed.add(e.message.id);
    if (e?.type === "content_block_delta" && e.delta?.type === "text_delta" && e.delta.text) out.push({ type: "text", text: e.delta.text });
  }
  if (m.type === "assistant" && Array.isArray(m.message?.content)) {
    const sent = streamed.has(m.message.id);
    for (const c of m.message.content) {
      if (c.type === "text" && c.text && !sent && !nested) out.push({ type: "text", text: c.text });
      if (c.type === "tool_use") {
        toolNames.set(c.id, c.name);
        out.push({ type: "tool_call", name: c.name, input: c.input });
      }
    }
  }
  if (m.type === "user" && Array.isArray(m.message?.content)) {
    for (const c of m.message.content) {
      if (c.type === "tool_result") out.push({ type: "tool_result", name: toolNames.get(c.tool_use_id) ?? "tool", output: summarize(c.content) });
    }
  }
  return out;
}

function summarize(content: unknown): unknown {
  if (typeof content === "string") return content.slice(0, 4000);
  if (Array.isArray(content)) return content.map((c: any) => (c?.type === "text" ? String(c.text).slice(0, 4000) : `[${c?.type}]`)).join("\n");
  return content;
}

function lastLine(s: string) {
  return s.trim().split("\n").pop() ?? "";
}

/**
 * The names a project's own .claude folder adds to "/" (commands, as "folder:name" one level down,
 * and skills): they belong to the run in that folder, not to every agent on the device.
 */
async function projectCommands(cwd: string, place?: RunPlace): Promise<string[]> {
  if (!place) return [...(await commandsIn(path.join(cwd, ".claude", "commands"))), ...(await skillsIn(path.join(cwd, ".claude", "skills"), { via: "raw" }))].map((c) => c.name);
  const list = (dir: string) => place.readDir(dir).catch(() => [] as string[]);
  const out: string[] = [];
  const commands = `${cwd}/.claude/commands`;
  for (const n of await list(commands)) {
    if (n.startsWith(".")) continue;
    if (n.endsWith(".md")) out.push(n.slice(0, -3));
    else for (const m of await list(`${commands}/${n}`)) if (m.endsWith(".md")) out.push(`${n}:${m.slice(0, -3)}`);
  }
  for (const n of await list(`${cwd}/.claude/skills`)) if (!n.startsWith(".")) out.push(n);
  return out;
}
