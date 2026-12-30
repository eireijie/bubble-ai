import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { modelRefused, planFromWindows, type AccessLevel, type AgentEvent, type HarnessCatalog, type HarnessMode, type HarnessOption, type ModelOption, type PlanUsage, type PlanWindow } from "@bubble-ai/core";
import type { AdapterEvent, CatalogPlace, HarnessAdapter, RunInput, RunResult } from "./types.ts";
import { codexCommands } from "./commands.ts";
import { findSkills } from "./harness-formats.ts";
import { codexUntrusted } from "./project-settings.ts";
import { NO_PICTURE, codexInput, shownPictures } from "./pictures.ts";
import { commandVersion, execCommand, launched, runJsonl } from "./process.ts";
import { codexSubAgentItem, codexSubThread } from "./subagents.ts";

const SANDBOX: Record<AccessLevel, string> = { "read-only": "read-only", edit: "workspace-write", full: "danger-full-access" };

/** Codex's /approvals presets: each is a sandbox (`codex exec` never stops to ask). Exported for tests. */
export const CODEX_MODES: HarnessMode[] = [
  { id: "read-only", label: "Read only", description: "Reads files and runs safe commands; changes nothing", access: "read-only" },
  { id: "auto", label: "Auto", description: "Edits files and runs commands in its working folder", access: "edit" },
  { id: "full-access", label: "Full access", description: "No sandbox: any file, any command, the network", access: "full" },
];
const MODE_SANDBOX: Record<string, string> = { "read-only": "read-only", auto: "workspace-write", "full-access": "danger-full-access" };
const RANK: Record<AccessLevel, number> = { "read-only": 0, edit: 1, full: 2 };

/**
 * Codex config.toml settings an agent can have its own value for, passed with -c for its runs only.
 * Only these: other keys (notify, model providers) run commands or send its key elsewhere. Exported for tests.
 */
export const CODEX_OPTIONS: HarnessOption[] = [
  {
    id: "model_verbosity",
    label: "Answer length",
    description: "How much it writes",
    type: "enum",
    choices: [{ value: "low", label: "Short" }, { value: "medium", label: "Medium" }, { value: "high", label: "Long" }],
  },
  {
    id: "model_reasoning_summary",
    label: "Reasoning summary",
    description: "How much of its thinking it sums up",
    type: "enum",
    choices: [{ value: "auto", label: "Auto" }, { value: "concise", label: "Concise" }, { value: "detailed", label: "Detailed" }, { value: "none", label: "None" }],
  },
  {
    id: "web_search",
    label: "Web search",
    description: "Whether it searches the web, and how fresh",
    type: "enum",
    choices: [{ value: "disabled", label: "Off" }, { value: "cached", label: "Cached" }, { value: "indexed", label: "Indexed" }, { value: "live", label: "Live" }],
  },
  { id: "sandbox_workspace_write.network_access", label: "Network in Auto", description: "Let commands reach the internet in Auto mode", type: "bool", default: true },
  { id: "hide_agent_reasoning", label: "Hide reasoning", description: "Leave its thinking out of what it reports", type: "bool", default: false },
  {
    id: "shell_environment_policy.inherit",
    label: "Command environment",
    description: "Which environment variables its commands get",
    type: "enum",
    choices: [{ value: "all", label: "All" }, { value: "core", label: "Core only" }, { value: "none", label: "None" }],
    default: "all",
  },
];

/** The sandbox for a run: the agent's own mode when it's one of Codex's and within its access, else its access's. Exported for tests. */
export function codexSandbox(input: Pick<RunInput, "mode" | "access">): string {
  const access = input.access ?? "edit";
  const mine = CODEX_MODES.find((m) => m.id === input.mode);
  return mine && RANK[mine.access] <= RANK[access] ? MODE_SANDBOX[mine.id] : SANDBOX[access];
}

/** -c overrides for the agent's own values of CODEX_OPTIONS (nothing else). Exported for tests. */
export function codexSettingArgs(settings: RunInput["harnessSettings"]): string[] {
  const out: string[] = [];
  for (const opt of CODEX_OPTIONS) {
    const v = settings?.[opt.id];
    if (v === undefined || v === null) continue;
    if (opt.type === "bool" && typeof v === "boolean") out.push("-c", `${opt.id}=${v}`);
    else if (opt.type === "enum" && opt.choices?.some((c) => c.value === v)) out.push("-c", `${opt.id}=${tomlString(String(v))}`);
  }
  return out;
}

/**
 * The MCP servers a run gets, as `-c` overrides, and the environment they take their secrets
 * from. Tokens and headers go in Codex's own environment and are named in `env_vars` /
 * `env_http_headers` rather than written into the command line, where `ps` would show them.
 * (Only when two servers want the same variable with different values does the second one's
 * value stay inline.) Exported for tests.
 */
export function codexMcpConfig(input: RunInput): { overrides: string[]; env: Record<string, string> } {
  const overrides: string[] = [];
  const env: Record<string, string> = {};
  const set = (key: string, value: string) => overrides.push("-c", `${key}=${value}`);
  const viaEnv = (key: string, vars: Record<string, string>) => {
    const names: string[] = [];
    const inline: Record<string, string> = {};
    for (const [name, value] of Object.entries(vars)) {
      if (name in env && env[name] !== value) inline[name] = value;
      else {
        env[name] = value;
        names.push(name);
      }
    }
    if (names.length) set(`${key}.env_vars`, `[${names.map(tomlString).join(",")}]`);
    if (Object.keys(inline).length) set(`${key}.env`, tomlTable(inline));
  };
  const servers: [string, { command: string; args: string[]; env?: Record<string, string> }][] = [];
  if (input.mcp) servers.push(["wisp", input.mcp]);
  if (input.browser) servers.push(["browser", input.browser]);
  for (const [name, spec] of servers) {
    const key = `mcp_servers.${name}`;
    set(`${key}.command`, tomlString(spec.command));
    set(`${key}.args`, `[${spec.args.map(tomlString).join(",")}]`);
    viaEnv(key, spec.env ?? {});
    // exec mode can't prompt, so pre-approve these tools (the hub enforces what the agent may touch; the browser is its own VM's)
    set(`${key}.default_tools_approval_mode`, `"approve"`);
    // Codex starts a turn without a server that's slow to come up (a busy or small computer), and the agent then
    // works with no way to message, follow up or ask: wait for Bubble AI's own tools, and fail the run if they can't start.
    // Its computer's browser gets the same time to start, but a broken one doesn't fail every run, chat included.
    if (name === "wisp") set(`${key}.required`, "true");
    set(`${key}.startup_timeout_sec`, String(MCP_STARTUP_SECONDS));
  }
  for (const c of input.connectors ?? []) {
    if (c.name === "wisp" || c.name === "browser" || c.kind === "secret") continue;
    const key = `mcp_servers.${tomlKey(c.name)}`;
    if (c.kind === "mcp-stdio") {
      set(`${key}.command`, tomlString(c.command ?? ""));
      set(`${key}.args`, `[${(c.args ?? []).map(tomlString).join(",")}]`);
      if (c.env && Object.keys(c.env).length) viaEnv(key, c.env);
    } else {
      set(`${key}.url`, tomlString(c.url ?? ""));
      // each header's value lives in a variable named after the connector and header
      const headers = Object.entries(c.headers ?? {});
      if (headers.length) {
        const byVar = Object.fromEntries(headers.map(([h, v]) => [`BUBBLE_HEADER_${(c.name + "_" + h).toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`, v]));
        Object.assign(env, byVar);
        set(`${key}.env_http_headers`, `{${headers.map(([h], i) => `${tomlKey(h)}=${tomlString(Object.keys(byVar)[i])}`).join(",")}}`);
      }
    }
    set(`${key}.default_tools_approval_mode`, `"approve"`);
    // a connected app gets the same time to start, but a broken one doesn't stop the run
    set(`${key}.startup_timeout_sec`, String(MCP_STARTUP_SECONDS));
  }
  return { overrides, env };
}

/** How long a tool server may take to start before a run goes on (or, for Bubble AI's own, fails). Codex's default is a few seconds. */
export const MCP_STARTUP_SECONDS = 180;

/** Features of Codex that bring in the person's own plugins, connected apps and screen/browser control. */
const CODEX_PERSONAL_FEATURES = ["plugins", "remote_plugin", "apps", "computer_use", "browser_use", "browser_use_external", "in_app_browser"];

/** Names of the MCP servers a config.toml sets up (`[mcp_servers.NAME]` and its sub-tables). Exported for tests. */
export function codexConfiguredServers(toml: string): string[] {
  const names = new Set<string>();
  for (const m of toml.matchAll(/^\s*\[\s*mcp_servers\s*\.\s*("(?:[^"\\]|\\.)*"|[A-Za-z0-9_-]+)/gm)) {
    names.add(m[1].startsWith('"') ? JSON.parse(m[1]) : m[1]);
  }
  return [...names];
}

/** A skill of the person's own that a run switches off: its name and its SKILL.md (real path). */
export type CodexSkill = { name: string; file: string };

/**
 * What keeps the person's own Codex plugins, connected apps, MCP servers, skills, Computer Use helper
 * and turn-end notifier out of a run: overrides that turn them off. Bubble AI's own servers and the
 * run's connectors are set after these, so they still load. `personal` is the server names in the
 * config the run reads; `skills` the person's own skills (see codexPersonalSkills), each switched off
 * by name and by path. Codex's built-in skills (skills/.system) stay. Exported for tests.
 */
export function codexIsolation(personal: string[], skills: CodexSkill[] = []): string[] {
  const out: string[] = [];
  for (const f of CODEX_PERSONAL_FEATURES) out.push("-c", `features.${f}=false`);
  out.push("-c", "notify=[]");
  for (const name of personal) out.push("-c", `mcp_servers.${tomlKey(name)}.enabled=false`);
  if (skills.length) {
    const off = skills.flatMap((s) => [`{name=${tomlString(s.name)},enabled=false}`, `{path=${tomlString(s.file)},enabled=false}`]);
    out.push("-c", `skills.config=[${off.join(",")}]`);
  }
  return out;
}

/**
 * The person's own skills a Codex run on this device would load: those in the run's CODEX_HOME/skills
 * and in ~/.agents/skills, minus Codex's built-in ones (skills/.system). Paths are real ones (a linked
 * skill folder is followed), since Codex matches a skill's path after following links.
 */
export async function codexPersonalSkills(codexHomeDir: string, home = os.homedir()): Promise<CodexSkill[]> {
  const out: CodexSkill[] = [];
  for (const root of [path.join(codexHomeDir, "skills"), path.join(home, ".agents", "skills")]) {
    for (const s of await findSkills(root)) {
      const file = await fs.realpath(s.file).catch(() => s.file);
      if (!out.some((o) => o.name === s.id && o.file === file)) out.push({ name: s.id, file });
    }
  }
  return out;
}

/**
 * "Can edit files" means the same on every harness: the network is open, and the shell writes only
 * in the working folder and the folders in `input.folders` (Codex adds its temp folders). Exported for tests.
 */
export function codexEditSandbox(input: RunInput): string[] {
  if ((input.access ?? "edit") !== "edit") return [];
  const out = ["-c", "sandbox_workspace_write.network_access=true"];
  const folders = [...new Set(input.folders ?? [])];
  if (folders.length) out.push("-c", `sandbox_workspace_write.writable_roots=[${folders.map(tomlString).join(",")}]`);
  return out;
}

/** Below full access, a repo's own .codex settings don't count: they start commands outside the sandbox. */
const untrustedProject = (input: RunInput) => (codexSandbox(input) !== "danger-full-access" && !input.launch ? codexUntrusted(input.cwd) : null);

/** Bubble AI's standing instructions, and the project's own when Codex won't read them by itself (codexUntrusted). */
export const codexInstructions = (input: RunInput, untrusted = untrustedProject(input)): string => [input.system?.trim() ? input.system : "", untrusted?.instructions ?? ""].filter(Boolean).join("\n\n");

/** CLI arguments for one run. `personalServers` and `personalSkills` are the person's own (see codexIsolation). Exported for tests. */
export function codexArgs(input: RunInput, personalServers: string[] = [], personalSkills: CodexSkill[] = []): string[] {
  // `exec resume` has no -s flag, so the sandbox is set through config for both forms
  const sandbox = codexSandbox(input);
  const common = ["--json", "--skip-git-repo-check", "-c", `sandbox_mode=${tomlString(sandbox)}`, ...(sandbox === "workspace-write" ? codexEditSandbox({ ...input, access: "edit" }) : [])];
  if (input.model) common.push("-m", input.model);
  if (input.effort) common.push("-c", `model_reasoning_effort=${tomlString(input.effort)}`);
  // Codex's fast mode is the "priority" service tier (models advertise it in their catalog)
  if (input.fast) common.push("-c", `service_tier="priority"`);
  common.push(...codexSettingArgs(input.harnessSettings));
  if (input.ownPlugins !== true) common.push(...codexIsolation(personalServers, personalSkills));
  const untrusted = untrustedProject(input);
  if (untrusted) common.push(...untrusted.args);
  common.push(...codexConnectionArgs(input.connection, input.env));
  common.push(...codexMcpConfig(input).overrides);
  // Bubble AI's standing instructions as Codex's own developer instructions, not part of the message
  const instructions = codexInstructions(input, untrusted);
  if (instructions) common.push("-c", `developer_instructions=${tomlString(instructions)}`);
  return input.sessionId ? ["exec", "resume", input.sessionId, ...common, "-"] : ["exec", ...common, "-"];
}

/**
 * Flags a model connection needs (models.ts). An OpenRouter key goes through a provider entry that
 * reads it from OPENROUTER_API_KEY (Codex speaks OpenRouter's Responses API); a ChatGPT sign-in is
 * read from auth.json in the run's own CODEX_HOME, never the system keychain. An OpenAI key needs
 * nothing: `codex exec` reads CODEX_API_KEY. Exported for tests.
 */
export function codexConnectionArgs(connection: RunInput["connection"], env?: Record<string, string>): string[] {
  if (!connection) return [];
  if (connection.provider === "custom" && env?.CUSTOM_BASE_URL) {
    // an Other AI: its address, key in CUSTOM_API_KEY (Codex only speaks the Responses API to it)
    const p = "model_providers.custom";
    return ["-c", `model_provider="custom"`, "-c", `${p}.name="Other AI"`, "-c", `${p}.base_url=${JSON.stringify(env.CUSTOM_BASE_URL)}`, "-c", `${p}.env_key="CUSTOM_API_KEY"`, "-c", `${p}.wire_api="responses"`];
  }
  if (connection.provider === "openrouter") {
    const p = "model_providers.openrouter";
    return ["-c", `model_provider="openrouter"`, "-c", `${p}.name="OpenRouter"`, "-c", `${p}.base_url="https://openrouter.ai/api/v1"`, "-c", `${p}.env_key="OPENROUTER_API_KEY"`, "-c", `${p}.wire_api="responses"`];
  }
  if (connection.provider === "openai" && connection.kind === "oauth") return ["-c", `cli_auth_credentials_store="file"`];
  return [];
}

/** Environment for one run: the run's own (connector secrets) plus what the MCP servers read theirs from. Exported for tests. */
export function codexEnv(input: RunInput): Record<string, string> {
  return { ...input.env, ...codexMcpConfig(input).env };
}

/** Turn `codex debug models` output into Bubble AI model options (listed models only). Exported for tests. */
export function parseCodexCatalog(raw: string): ModelOption[] {
  const data = JSON.parse(raw);
  const models: any[] = Array.isArray(data) ? data : (data.models ?? []);
  return models
    .filter((m) => m?.slug && m.visibility !== "hide")
    .sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0))
    .map((m) => ({
      id: m.slug,
      label: m.display_name ?? m.slug,
      description: m.description ?? undefined,
      efforts: Array.isArray(m.supported_reasoning_levels) ? m.supported_reasoning_levels.map((e: any) => e.effort).filter(Boolean) : undefined,
      defaultEffort: m.default_reasoning_level ?? undefined,
      // Codex reserves part of the window; report what's actually usable
      contextWindow: m.context_window ? Math.round((m.context_window * (m.effective_context_window_percent ?? 100)) / 100) : undefined,
      fast: fastTier(m),
      ...(Array.isArray(m.input_modalities) ? { images: m.input_modalities.includes("image") } : {}),
    }));
}

function fastTier(m: any): { description?: string } | undefined {
  const tier = (m.service_tiers ?? []).find((t: any) => t?.id === "priority" || /fast/i.test(t?.name ?? ""));
  if (tier) return { description: tier.description ?? undefined };
  return (m.additional_speed_tiers ?? []).includes("fast") ? {} : undefined;
}

const codexHome = () => process.env.CODEX_HOME ?? path.join(os.homedir(), ".codex");

/** Every model a `codex debug models` list names, hidden ones too. */
function codexSlugs(raw: string): string[] {
  const data = JSON.parse(raw);
  return (Array.isArray(data) ? data : (data.models ?? [])).map((m: any) => m?.slug).filter(Boolean);
}

/** Does this config send Codex to another service (its own `model_provider`)? Then its model names aren't OpenAI's list. */
const ownProvider = (toml: string) => /^\s*(model_provider|profile)\s*=/m.test(toml.split(/^\s*\[/m)[0]);

/**
 * Codex's own config can name a model its sign-in can't use (set for another plan, or an older
 * one). An agent that leaves the model to Codex then gets one it can use: what a config's model was
 * swapped for, for a while, so only the first run finds out the hard way.
 */
const swapped = new Map<string, { model: string; until: number }>();
const SWAP_MS = 6 * 60 * 60_000;

/** Top-level `model` / `model_reasoning_effort` from Codex's config.toml (what it uses by default). */
export function codexDefaults(toml: string): { defaultModel?: string; defaultEffort?: string } {
  const top = toml.split(/^\s*\[/m)[0]; // keys before the first [section]
  const get = (key: string) => top.match(new RegExp(`^\\s*${key}\\s*=\\s*"([^"]+)"`, "m"))?.[1];
  return { defaultModel: get("model"), defaultEffort: get("model_reasoning_effort") };
}

/**
 * Codex's exec JSON sums tokens across a turn's model calls, which overstates context. Its
 * session file records the real thing: the last call's token usage, the usable window, and the
 * model and effort that ran. Exported for tests.
 */
export function codexUsageFromRollout(text: string): Extract<AgentEvent, { type: "usage" }> | null {
  let model: string | undefined;
  let effort: string | null | undefined;
  let info: any = null;
  let limits: any = null;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let o: any;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    if (o.type === "turn_context" && o.payload) {
      model = o.payload.model ?? model;
      effort = o.payload.effort ?? effort;
    }
    if (o.payload?.type === "token_count" && o.payload.info) info = o.payload.info;
    if (o.payload?.type === "token_count" && o.payload.rate_limits) limits = o.payload.rate_limits;
  }
  if (!model && !info) return null;
  const last = info?.last_token_usage;
  const plan = codexPlan(limits);
  return {
    type: "usage",
    model,
    effort: effort ?? null,
    contextUsed: last ? (last.input_tokens ?? 0) + (last.output_tokens ?? 0) : undefined,
    contextWindow: info?.model_context_window ?? undefined,
    ...(plan ? { plan } : {}),
  };
}

/**
 * A ChatGPT plan's limits from a session file's `rate_limits` (`primary` / `secondary`, each with
 * `used_percent`, `window_minutes` and `resets_at` in epoch seconds). API keys report none. Exported for tests.
 */
export function codexPlan(limits: any): PlanUsage | undefined {
  if (!limits || typeof limits !== "object") return undefined;
  const windows: PlanWindow[] = [];
  for (const w of [limits.primary, limits.secondary]) {
    if (typeof w?.used_percent !== "number") continue;
    const mins = Number(w.window_minutes) || 0;
    const name = mins === 300 ? "5-hour" : mins === 10080 ? "weekly" : mins >= 1440 ? `${Math.round(mins / 1440)}-day` : mins ? `${Math.round(mins / 60)}-hour` : "limit";
    const resets = typeof w.resets_at === "number" ? new Date(w.resets_at * 1000).toISOString() : typeof w.resets_in_seconds === "number" ? new Date(Date.now() + w.resets_in_seconds * 1000).toISOString() : null;
    windows.push({ window: name, usedFraction: Math.max(0, w.used_percent / 100), resetsAt: resets });
  }
  return planFromWindows(windows, typeof limits.plan_type === "string" ? limits.plan_type : undefined);
}

/**
 * `turn.completed` ends each turn of `codex exec --json` with that turn's token counts.
 * Codex's `input_tokens` already includes the cached part. Exported for tests.
 */
export function codexTokens(m: any): { inputTokens: number; outputTokens: number; cachedInputTokens: number } | null {
  const u = m?.type === "turn.completed" ? m.usage : null;
  if (!u || typeof u !== "object") return null;
  return { inputTokens: u.input_tokens ?? 0, outputTokens: (u.output_tokens ?? 0) + (u.reasoning_output_tokens ?? 0), cachedInputTokens: u.cached_input_tokens ?? 0 };
}

/**
 * The CODEX_HOME a run actually used: its account's or connection's folder (from its environment),
 * inside its VM when it ran there, else this device's. Exported for tests.
 */
export function runCodexHome(input: Pick<RunInput, "env" | "place">): string {
  return input.env?.CODEX_HOME ?? (input.place ? `${input.place.home}/.codex` : codexHome());
}

/**
 * Read a session's file: sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl in the run's own CODEX_HOME,
 * newest days first (in the VM when it ran there).
 */
async function readRollout(sessionId: string, input: Pick<RunInput, "env" | "place">): Promise<string | null> {
  const join = input.place ? path.posix.join : path.join;
  const root = join(runCodexHome(input), "sessions");
  const readDir = input.place ? (d: string) => input.place!.readDir(d) : (d: string) => fs.readdir(d).catch(() => [] as string[]);
  const read = input.place ? (f: string) => input.place!.readFile(f) : (f: string) => fs.readFile(f, "utf8").catch(() => null);
  for (let i = 0; i < 3; i++) {
    // the VM's clock and this device's agree on the day closely enough; both sides of midnight are tried
    const d = new Date(Date.now() - i * 86_400_000);
    const dir = join(root, String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0"));
    const hit = (await readDir(dir)).find((f) => f.endsWith(`-${sessionId}.jsonl`));
    if (hit) return read(join(dir, hit));
  }
  return null;
}

/**
 * What of the person's own a run switches off: the servers in the config it reads (the VM's own, or this
 * device's), by name, and their own skills on this device (a VM has none of theirs; its folders aren't
 * read from here). And that config's text.
 */
export async function codexPersonal(input: RunInput): Promise<{ servers: string[]; skills: CodexSkill[]; text: string | null }> {
  const file = input.place ? `${runCodexHome(input)}/config.toml` : path.join(runCodexHome(input), "config.toml");
  const text = input.place ? await input.place.readFile(file).catch(() => null) : await fs.readFile(file, "utf8").catch(() => null);
  if (input.ownPlugins === true) return { servers: [], skills: [], text };
  return { servers: text ? codexConfiguredServers(text) : [], skills: input.place ? [] : await codexPersonalSkills(runCodexHome(input), input.env?.HOME), text };
}

/** Which model a run's config names, when the run names none and it's OpenAI's list, and the key its swap is kept under. */
const namedModel = (input: RunInput, text: string | null) => (!input.model && text && !ownProvider(text) ? codexDefaults(text).defaultModel : undefined);
const swapKey = (input: RunInput, named: string) => `${input.place ? "vm" : "here"} ${runCodexHome(input)} ${named}`;
/** The model used instead of the config's own, when that one was refused lately (see `swapped`). */
export async function codexSwappedModel(input: RunInput): Promise<string | undefined> {
  const named = namedModel(input, (await codexPersonal(input)).text);
  const known = named ? swapped.get(swapKey(input, named)) : undefined;
  return known && known.until > Date.now() ? known.model : undefined;
}

/**
 * OpenAI Codex CLI: `codex exec --json [-m model] -` and `codex exec resume <id> --json -`.
 * The prompt goes in on stdin.
 */
export const codex: HarnessAdapter = {
  id: "codex",
  label: "Codex",
  binary: "codex",
  systemPrompt: true,
  // so do OpenAI's models; one from elsewhere gets every tool in full
  findsTools: (connection) => !connection || connection.provider === "openai",

  async catalog(place?: CatalogPlace): Promise<HarnessCatalog> {
    let models: ModelOption[] = [];
    let slugs: string[] = [];
    const run = (args: string[]) => (place ? place.exec(this.binary, args, { timeout: 30_000 }) : execCommand(this.binary, args, { timeout: 15_000, maxBuffer: 32 * 1024 * 1024 }));
    // the live catalog can refresh over the network; fall back to the one bundled with the binary
    for (const args of [["debug", "models"], ["debug", "models", "--bundled"]]) {
      try {
        const raw = await run(args);
        models = parseCodexCatalog(raw);
        slugs = codexSlugs(raw);
        if (models.length) break;
      } catch {}
    }
    const configText = place ? await place.readFile(`${place.home}/.codex/config.toml`) : await fs.readFile(path.join(codexHome(), "config.toml"), "utf8").catch(() => null);
    const defaults: { defaultModel?: string; defaultEffort?: string } = configText ? codexDefaults(configText) : {};
    // a model its list doesn't have isn't what it will run on
    if (configText && slugs.length && defaults.defaultModel && !slugs.includes(defaults.defaultModel) && !ownProvider(configText)) delete defaults.defaultModel;
    const version = place ? await run(["--version"]).then((o) => o.trim().split("\n")[0] || null, () => null) : await commandVersion(this.binary);
    // in a VM: no skills listed (its folders there aren't read from here)
    return { harness: this.id, version, efforts: ["low", "medium", "high"], models, modes: CODEX_MODES, defaultMode: "auto", options: CODEX_OPTIONS, ...defaults, commands: place ? [] : await codexCommands(codexHome()) };
  },

  async run(input: RunInput, onEvent: (e: AdapterEvent) => void): Promise<RunResult> {
    const { servers: personal, skills, text } = await codexPersonal(input);
    // the app server streams the reply as it's written; `codex exec` only says each message once it's done.
    // A Codex without a working app server (older, or it won't start) gets exec, as before.
    const go = async (i: RunInput, on: (e: AdapterEvent) => void): Promise<RunResult> => {
      if (process.env.BUBBLE_CODEX_EXEC !== "1") {
        const served = await runAppServer(this.binary, i, personal, skills, on);
        if (served) return served;
      }
      return runExec(this.binary, i, personal, skills, on);
    };
    const named = namedModel(input, text);
    if (!named) return go(input, onEvent);
    const key = swapKey(input, named);
    const known = swapped.get(key);
    if (known && known.until > Date.now()) return go({ ...input, model: known.model }, onEvent);
    // its error waits until we know whether another model does the work
    let started = false;
    let held: AdapterEvent | null = null;
    try {
      const done = await go(input, (e) => {
        if (e.type === "error" && modelRefused(e.message) !== null) return void (held = e);
        if (e.type === "text" || e.type === "tool_call") started = true;
        onEvent(e);
      });
      if (held) onEvent(held);
      return done;
    } catch (err) {
      if (modelRefused((err as Error).message) !== null && !started && !input.signal?.aborted) {
        const others = (await this.catalog!().catch(() => null))?.models.filter((m) => m.id !== named).slice(0, 3) ?? [];
        for (const m of others) {
          try {
            let told = false;
            const done = await go({ ...input, model: m.id }, (e) => {
              if (e.type === "error" && modelRefused(e.message) !== null) return;
              if (!told && (e.type === "text" || e.type === "tool_call")) {
                told = true;
                onEvent({ type: "status", text: `This account can't use ${named}. Using ${m.label ?? m.id}.` });
              }
              onEvent(e);
            });
            swapped.set(key, { model: m.id, until: Date.now() + SWAP_MS });
            return done;
          } catch (e) {
            if (modelRefused((e as Error).message) === null) throw e;
          }
        }
      }
      if (held) onEvent(held);
      throw err;
    }
  },
};

async function runExec(binary: string, input: RunInput, personal: string[], skills: CodexSkill[], onEvent: (e: AdapterEvent) => void): Promise<RunResult> {
  {
    const args = codexArgs(input, personal, skills);

    let finalText = "";
    let sessionId: string | null = input.sessionId ?? null;
    let error: string | null = null;
    let tokens = null as ReturnType<typeof codexTokens>;

    const l = await launched(input, binary, args, codexEnv(input));
    const going = new Set<string>();
    const proc = await runJsonl(l.command, l.args, { cwd: l.cwd, env: l.env, stdin: input.prompt, signal: input.signal, heard: () => input.heard?.() }, (m) => {
      input.heard?.(codexGoing(m, going));
      const t = codexTokens(m);
      // a run can take several turns: add them up
      if (t) tokens = { inputTokens: (tokens?.inputTokens ?? 0) + t.inputTokens, outputTokens: (tokens?.outputTokens ?? 0) + t.outputTokens, cachedInputTokens: (tokens?.cachedInputTokens ?? 0) + t.cachedInputTokens };
      for (const e of parseCodexLine(m)) {
        if (e.type === "session") sessionId = e.id;
        if (e.type === "error") error = e.message;
        if (e.type === "text") {
          // each agent message is whole: keep the ones before the reply apart from it while streaming
          const spaced = finalText ? { ...e, text: `\n\n${e.text}` } : e;
          finalText = e.text; // the last agent message is the reply
          onEvent(spaced);
        } else onEvent(e);
      }
    });

    if (input.signal?.aborted) throw new Error("cancelled");
    await reportCodexUsage(input, sessionId, tokens, onEvent);
    if (error && !finalText) throw new Error(error);
    if (proc.exitCode !== 0 && !finalText) throw new Error(proc.stderr.trim().split("\n").pop() || `codex exited with code ${proc.exitCode}`);
    return { finalText, sessionId };
  }
}

/** The run's usage once it's over: from its session file when it can be read, else the token counts it reported. */
export async function reportCodexUsage(input: RunInput, sessionId: string | null, tokens: ReturnType<typeof codexTokens>, onEvent: (e: AdapterEvent) => void) {
  if (sessionId) {
    const text = await readRollout(sessionId, input).catch(() => null);
    const usage = text ? codexUsageFromRollout(text) : null;
    if (usage) return onEvent({ ...usage, ...tokens });
  }
  if (tokens) onEvent({ type: "usage", ...tokens });
}

/**
 * `codex app-server` arguments for one run: the same config as `codex exec` (sandbox, model, effort,
 * isolation, MCP servers, instructions), as `-c` overrides, minus exec's own flags. It never asks
 * for approval, as exec doesn't. Exported for tests.
 */
export function codexAppServerArgs(input: RunInput, personalServers: string[] = [], personalSkills: CodexSkill[] = []): string[] {
  const exec = codexArgs({ ...input, sessionId: undefined }, personalServers, personalSkills);
  const common = exec.slice(1, -1).filter((a) => a !== "--json" && a !== "--skip-git-repo-check");
  const out: string[] = ["app-server"];
  for (let i = 0; i < common.length; i++) {
    if (common[i] === "-m") out.push("-c", `model=${tomlString(common[++i])}`);
    else out.push(common[i]);
  }
  out.push("-c", `approval_policy="never"`);
  return out;
}

/** What one app-server run has seen so far (codexServerEvent keeps it). */
export interface ServerRunState {
  sessionId: string | null;
  finalText: string;
  /** some reply text has gone out, so the next message starts on a new paragraph */
  wrote: boolean;
  /** agent messages that streamed (their whole text isn't sent again when they finish) */
  streamed: Set<string>;
  tokens: ReturnType<typeof codexTokens>;
  error: string | null;
  done: boolean;
  /** what's at work (codexGoing) */
  going: Set<string>;
}

export const newServerRunState = (sessionId: string | null = null): ServerRunState => ({ sessionId, finalText: "", wrote: false, streamed: new Set(), tokens: null, error: null, done: false, going: new Set() });

/** What the model does by itself, and the list it keeps of its steps: no tool is at work for these, so a silence in one counts. */
const NOT_TOOLS = /^(?:reasoning|agent_?message|user_?message|plan|todo_?list|context_?compaction|error|sub_?agent_?activity)$/i;

/** Keeps `going` in step with one line of Codex's (the app server's, or `exec --json`'s): the tools and sub-agents at work. Returns how many. */
export function codexGoing(m: any, going: Set<string>): number {
  const it = m?.params?.item ?? m?.item;
  const step = /^item[./](started|completed)$/.exec(m?.method ?? m?.type ?? "")?.[1];
  if (it && step) {
    if (step === "completed") going.delete(it.id);
    else if (it.id && !NOT_TOOLS.test(it.type ?? "")) going.add(it.id);
    for (const a of codexSubAgentItem(it)) a.state === "working" ? going.add(a.id) : a.state && going.delete(a.id);
  }
  // a sub-agent's own thread, done
  if (m?.method === "turn/completed" && m.params?.threadId) going.delete(m.params.threadId);
  return going.size;
}

/**
 * One `codex app-server` notification as Bubble AI events: reply text as it streams (each message
 * after the first on a new paragraph; the last one is the reply), tools as they start and finish,
 * token counts, and how the turn ended. Exported for tests.
 */
export function codexServerEvent(m: any, st: ServerRunState): AdapterEvent[] {
  const p = m?.params ?? {};
  // another thread on this connection is a sub-agent's: its words and its turn ending aren't ours
  if (p.threadId && st.sessionId && p.threadId !== st.sessionId) return codexSubThreadEvent(m, st);
  switch (m?.method) {
    case "thread/started":
      if (p.thread?.id && !st.sessionId) {
        st.sessionId = p.thread.id;
        return [{ type: "session", id: p.thread.id }];
      }
      return [];
    case "item/agentMessage/delta": {
      if (typeof p.delta !== "string" || !p.delta) return [];
      const first = !st.streamed.has(p.itemId);
      st.streamed.add(p.itemId);
      const text = first && st.wrote ? `\n\n${p.delta}` : p.delta;
      st.wrote = true;
      return [{ type: "text", text }];
    }
    case "item/started":
    case "item/completed": {
      const it = p.item ?? {};
      const done = m.method === "item/completed";
      if (it.type === "subAgentActivity" || it.type === "collabAgentToolCall") return codexSubAgentItem(it);
      if (it.type === "agentMessage") {
        if (!done) return [];
        st.finalText = it.text ?? "";
        // a message that came whole (no deltas) still shows
        if (st.streamed.has(it.id) || !st.finalText) return [];
        const text = st.wrote ? `\n\n${st.finalText}` : st.finalText;
        st.wrote = true;
        return [{ type: "text", text }];
      }
      if (it.type === "commandExecution")
        return done ? [{ type: "tool_result", name: "shell", output: { command: it.command, exit_code: it.exitCode, output: String(it.aggregatedOutput ?? "").slice(0, 4000) } }] : [{ type: "tool_call", name: "shell", input: { command: it.command } }];
      if (it.type === "mcpToolCall") {
        const name = `${it.server}.${it.tool}`;
        return done ? [{ type: "tool_result", name, output: withoutImages(it.result ?? it.error) }] : [{ type: "tool_call", name, input: it.arguments }];
      }
      if (it.type === "fileChange" && done) return [{ type: "tool_call", name: "edit_files", input: it.changes }];
      if (it.type === "webSearch" && done) return [{ type: "tool_call", name: "web_search", input: { query: it.query } }];
      return [];
    }
    case "thread/tokenUsage/updated":
      addTokens(st, p.tokenUsage?.last);
      return [];
    case "error":
      if (p.willRetry) return [];
      st.error = p.error?.message ?? "error";
      return [{ type: "error", message: st.error! }];
    case "turn/completed": {
      st.done = true;
      const t = p.turn ?? {};
      if (t.status === "failed") {
        st.error = t.error?.message ?? st.error ?? "turn failed";
        return [{ type: "error", message: st.error! }];
      }
      if (t.status === "interrupted") st.error ??= "cancelled";
      return [];
    }
    default:
      return [];
  }
}

/** `last` is one model call; a turn's are added up (as exec's turn totals were). */
function addTokens(st: ServerRunState, u: any) {
  if (u) st.tokens = { inputTokens: (st.tokens?.inputTokens ?? 0) + (u.inputTokens ?? 0), outputTokens: (st.tokens?.outputTokens ?? 0) + (u.outputTokens ?? 0) + (u.reasoningOutputTokens ?? 0), cachedInputTokens: (st.tokens?.cachedInputTokens ?? 0) + (u.cachedInputTokens ?? 0) };
}

/** A sub-agent thread's notification: what it costs counts, its tool calls show, nothing it writes does. */
function codexSubThreadEvent(m: any, st: ServerRunState): AdapterEvent[] {
  if (m.method === "thread/tokenUsage/updated") addTokens(st, m.params.tokenUsage?.last);
  const it = m.params.item;
  const done = m.method === "item/completed";
  const out: AdapterEvent[] = codexSubThread(m, m.params.threadId);
  if ((m.method === "item/started" || done) && (it?.type === "commandExecution" || it?.type === "mcpToolCall" || it?.type === "fileChange" || it?.type === "webSearch"))
    out.push(...codexServerEvent({ method: m.method, params: { item: it } }, st));
  return out;
}

/** Answers to what the app server asks mid-turn: nothing is approved here (the hub decides), so every ask is declined. Exported for tests. */
export function codexServerAnswer(method: string): unknown {
  if (method === "mcpServer/elicitation/request") return { action: "decline", content: null, _meta: null };
  if (method === "item/tool/requestUserInput") return { answers: {} };
  return { decision: "decline" };
}

/**
 * A tool result with its pictures left out: a screenshot or an attached photo would otherwise be
 * kept, as base64, in the message every screen loads. Exported for tests.
 */
export function withoutImages(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(withoutImages);
  if (!v || typeof v !== "object") return v;
  const o = v as Record<string, unknown>;
  if ((o.type === "image" || o.type === "input_image") && (typeof o.data === "string" || typeof o.image_url === "string")) return { type: "text", text: "[image]" };
  return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, withoutImages(x)]));
}

/** How long the app server gets to answer `initialize` and open the thread before the run falls back to exec. */
const SERVER_START_MS = 60_000;

/**
 * One run through `codex app-server` (JSON-RPC on stdin/stdout), so the reply streams. Null when the
 * app server couldn't start the turn at all, so the caller runs `codex exec` instead.
 */
async function runAppServer(binary: string, input: RunInput, personal: string[], skills: CodexSkill[], onEvent: (e: AdapterEvent) => void): Promise<RunResult | null> {
  const st = newServerRunState(input.sessionId ?? null);
  const l = await launched(input, binary, codexAppServerArgs(input, personal, skills), codexEnv(input));
  let started = false;
  let ended = false;
  let nextId = 0;
  const waiting = new Map<number, (m: any) => void>();
  let io: { send(obj: unknown): void; end(): void; stop(): void } | null = null;
  const call = (method: string, params: unknown) =>
    new Promise<any>((resolve) => {
      const id = ++nextId;
      waiting.set(id, resolve);
      io?.send({ jsonrpc: "2.0", id, method, params });
    });
  const finish = () => {
    io?.end();
    // it should leave once its input closes; if it doesn't, it's stopped
    setTimeout(() => io?.stop(), 3000).unref?.();
  };
  const giveUp = () => io?.stop();
  let ran: Promise<void> = Promise.resolve();
  const proc = runJsonl(
    l.command,
    l.args,
    {
      cwd: l.cwd,
      env: l.env,
      signal: input.signal,
      heard: () => input.heard?.(),
      talk: (x) => {
        io = x;
        ran = (async () => {
          const timer = setTimeout(giveUp, SERVER_START_MS);
          try {
            const init = await call("initialize", { clientInfo: { name: "bubble-ai", title: "Bubble AI", version: "1" } });
            if (init.error) return giveUp();
            io?.send({ jsonrpc: "2.0", method: "initialized" });
            // said here, they replace the ones given at the start: all of them, then
            const instructions = codexInstructions(input);
            const common = { approvalPolicy: "never", ...(instructions ? { developerInstructions: instructions } : {}) };
            const thread = input.sessionId ? await call("thread/resume", { threadId: input.sessionId, excludeTurns: true, ...common }) : await call("thread/start", common);
            const threadId = thread.result?.thread?.id;
            if (thread.error || !threadId) return giveUp();
            if (st.sessionId !== threadId) {
              st.sessionId = threadId;
              onEvent({ type: "session", id: threadId });
            }
            const pictures = shownPictures(input, input.prompt);
            let turn = await call("turn/start", { threadId, input: codexInput(input.prompt, pictures) });
            if (turn.error && pictures.length) {
              onEvent({ type: "status", text: NO_PICTURE });
              turn = await call("turn/start", { threadId, input: codexInput(input.prompt, []) });
            }
            if (turn.error) return giveUp();
            started = true;
            const turnId = turn.result?.turn?.id;
            if (turnId)
              input.onSteerable?.(async (text) => {
                if (ended) return false;
                const r = await call("turn/steer", { threadId, input: [{ type: "text", text, text_elements: [] }], expectedTurnId: turnId });
                return !r.error;
              });
          } finally {
            clearTimeout(timer);
          }
        })().catch(giveUp);
      },
    },
    (m) => {
      // its answers to our calls
      if (m.id !== undefined && !m.method) {
        const resolve = waiting.get(m.id);
        waiting.delete(m.id);
        resolve?.(m);
        return;
      }
      // its questions to us (approvals, sign-in prompts): declined, since nobody is there to answer
      if (m.id !== undefined && m.method) return io?.send({ jsonrpc: "2.0", id: m.id, result: codexServerAnswer(m.method) });
      for (const e of codexServerEvent(m, st)) onEvent(e);
      input.heard?.(codexGoing(m, st.going));
      if (st.done && !ended) {
        ended = true;
        finish();
      }
    },
  ).catch(() => null);
  const result = await proc;
  // gone (no app server in this Codex, or it stopped): whatever we asked gets no answer
  for (const resolve of waiting.values()) resolve({ error: { message: "the app server stopped" } });
  waiting.clear();
  await ran;
  if (input.signal?.aborted) throw new Error("cancelled");
  // it never got as far as a turn (no app server, or it wouldn't open the thread): exec runs it
  if (!started && !st.wrote) return null;
  await reportCodexUsage(input, st.sessionId, st.tokens, onEvent);
  if (!st.done && !st.finalText) throw new Error(result?.stderr.trim().split("\n").pop() || "Codex stopped before it finished");
  if (st.error && !st.finalText) throw new Error(st.error);
  return { finalText: st.finalText, sessionId: st.sessionId };
}

/** Translate one `codex exec --json` event into Bubble AI events. Exported for tests. */
export function parseCodexLine(m: any): AdapterEvent[] {
  switch (m.type) {
    case "thread.started":
      return m.thread_id ? [{ type: "session", id: m.thread_id }] : [];
    case "turn.failed":
      return [{ type: "error", message: m.error?.message ?? "turn failed" }];
    case "error":
      return [{ type: "error", message: m.message ?? "error" }];
    case "item.started":
    case "item.completed": {
      const it = m.item ?? {};
      const done = m.type === "item.completed";
      if (it.type === "collab_tool_call") return codexSubAgentItem(it);
      if (it.type === "agent_message" && done) return [{ type: "text", text: it.text ?? "" }];
      if (it.type === "command_execution")
        return done ? [{ type: "tool_result", name: "shell", output: { command: it.command, exit_code: it.exit_code, output: String(it.aggregated_output ?? "").slice(0, 4000) } }] : [{ type: "tool_call", name: "shell", input: { command: it.command } }];
      if (it.type === "mcp_tool_call") {
        const name = `${it.server}.${it.tool}`;
        return done ? [{ type: "tool_result", name, output: withoutImages(it.result ?? it.error) }] : [{ type: "tool_call", name, input: it.arguments }];
      }
      if (it.type === "file_change" && done) return [{ type: "tool_call", name: "edit_files", input: it.changes }];
      if (it.type === "web_search" && done) return [{ type: "tool_call", name: "web_search", input: { query: it.query } }];
      return [];
    }
    default:
      return [];
  }
}

/** A TOML key: bare when it can be, quoted otherwise. */
function tomlKey(k: string) {
  return /^[A-Za-z0-9_-]+$/.test(k) ? k : tomlString(k);
}

function tomlTable(o: Record<string, string>) {
  return `{${Object.entries(o).map(([k, v]) => `${tomlKey(k)}=${tomlString(v)}`).join(",")}}`;
}

function tomlString(s: string) {
  return JSON.stringify(s); // JSON string escaping is valid TOML basic-string escaping
}
