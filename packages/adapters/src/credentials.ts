import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { credentialSupport, harnessLabel, hermesProvider, providerLabel, withArticle, type ConnectionSecret, type RunCredential } from "@bubble-ai/core";
import yaml from "js-yaml";
import { yamlSetScalar } from "./harness-formats.ts";

/**
 * Putting a model connection (models.ts) where a harness reads it, for one run, on the device or
 * inside a VM. Keys and long-lived tokens go in the run's environment, so the harness keeps its own
 * folder (sessions, settings) as always. Sign-ins that only live in a file (a ChatGPT sign-in in
 * Codex's auth.json) and Hermes (whose config.yaml picks the provider, over any variable) get a
 * folder of their own per connection: the agent's settings are copied in, never its logins, and
 * the folder stays, so sessions in it can be resumed next time.
 *
 * Harnesses renew some sign-ins as they go and the old refresh token stops working (OpenAI rotates
 * it). After a run, `refreshed()` says whether that happened, so the device can send the new one
 * back to the hub and the next run anywhere uses it. A harness may be renewing in this folder while
 * another run is being set up, so a sign-in file is only written when it has to change (the hub's
 * copy is newer), and every file is swapped in whole, so nobody reads half of one.
 */

/** The filesystem the harness runs on: this device's, or a VM's (through its engine). */
export interface CredentialFs {
  join(...parts: string[]): string;
  read(file: string): Promise<string | null>;
  /** write a file (its folder made first), readable only by its owner when `mode` says so */
  write(file: string, content: string, mode?: number): Promise<void>;
  /** make `link` point at `target`, when `target` exists and nothing is at `link` yet */
  link(target: string, link: string): Promise<void>;
}

export const localCredentialFs: CredentialFs = {
  join: (...p) => path.join(...p),
  read: (f) => fs.readFile(f, "utf8").catch(() => null),
  async write(f, content, mode) {
    await fs.mkdir(path.dirname(f), { recursive: true, mode: 0o700 });
    const tmp = `${f}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    try {
      await fs.writeFile(tmp, content, mode ? { mode } : undefined);
      if (mode) await fs.chmod(tmp, mode).catch(() => {});
      await fs.rename(tmp, f);
    } catch (err) {
      await fs.rm(tmp, { force: true }).catch(() => {});
      throw err;
    }
  },
  async link(target, link) {
    if (!(await fs.stat(target).catch(() => null)) || (await fs.lstat(link).catch(() => null))) return;
    await fs.symlink(target, link).catch(() => {});
  },
};

export interface PreparedCredential {
  /** variables for the run's environment */
  env: Record<string, string>;
  /** after the run: the renewed secret, when the harness renewed the sign-in; else null */
  refreshed(): Promise<ConnectionSecret | null>;
}

export interface CredentialPlaces {
  fs: CredentialFs;
  /** the harness folder the agent uses otherwise (~/.codex, an account's folder, ~/.hermes in a VM) */
  baseHome: string;
  /** the folder this connection gets for this harness, when it needs one (kept between runs) */
  connectionHome: string;
}

/** Variables that carry a model provider's key or token, which a connection's own must not lose to. */
const MODEL_VARS = ["ANTHROPIC_API_KEY", "ANTHROPIC_TOKEN", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "OPENAI_API_KEY", "CODEX_API_KEY", "OPENROUTER_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "XAI_API_KEY"];

/** Where Hermes keeps a ChatGPT sign-in's tokens (hermes_cli/auth.py DEFAULT_CODEX_BASE_URL). */
const HERMES_CODEX_URL = "https://chatgpt.com/backend-api/codex";

/**
 * Put a connection where `harness` reads it. Throws, in plain words, for a pairing the support
 * table (CREDENTIAL_SUPPORT) doesn't have, or a connection whose secret is missing what it needs.
 */
/**
 * An "Other AI" connection (any OpenAI-style address): where it is, the model, and its key. A local
 * one (Ollama, LM Studio) needs no key, but apps want one set, so it gets a stand-in.
 */
function otherAI(cred: RunCredential): { baseUrl: string; model: string; key: string } | null {
  if (cred.provider !== "custom") return null;
  const s = cred.secret;
  if (!s.baseUrl) throw new Error("the Other AI connection has no address; connect it again in Settings → Models");
  const model = cred.model ?? s.model;
  if (!model) throw new Error("the Other AI connection has no model; connect it again in Settings → Models");
  return { baseUrl: s.baseUrl.replace(/\/+$/, ""), model, key: s.key || "none" };
}

export async function prepareCredential(harness: string, cred: RunCredential, at: CredentialPlaces): Promise<PreparedCredential> {
  const support = credentialSupport(harness, cred.provider, cred.kind);
  if (!support) throw new Error(`${harnessLabel(harness)} can't use ${withArticle(providerLabel(cred.provider))} ${cred.kind === "oauth" ? "sign-in" : "key"}`);
  const s = cred.secret;
  const need = (v: string | undefined, what: string) => {
    if (!v) throw new Error(`the ${providerLabel(cred.provider)} connection has no ${what}; connect it again in Settings → Models`);
    return v;
  };
  const none = async () => null;

  if (harness === "claude-code") {
    // `claude -p` takes an API key over a token over its own login; the others are cleared so the connection wins
    if (cred.provider === "anthropic" && cred.kind === "key") return { env: { ANTHROPIC_API_KEY: need(s.key, "key"), CLAUDE_CODE_OAUTH_TOKEN: "", ANTHROPIC_AUTH_TOKEN: "" }, refreshed: none };
    if (cred.provider === "anthropic") return { env: { CLAUDE_CODE_OAUTH_TOKEN: need(s.token, "token"), ANTHROPIC_API_KEY: "", ANTHROPIC_AUTH_TOKEN: "" }, refreshed: none };
    // OpenRouter's Anthropic-compatible endpoint takes the key as a bearer token
    return { env: { ANTHROPIC_BASE_URL: "https://openrouter.ai/api", ANTHROPIC_AUTH_TOKEN: need(s.key, "key"), ANTHROPIC_API_KEY: "", CLAUDE_CODE_OAUTH_TOKEN: "" }, refreshed: none };
  }

  if (harness === "codex") {
    const custom = otherAI(cred);
    if (custom) {
      if (s.responses === false) throw new Error("Codex can't use this Other AI: its address has no Responses API (Codex needs one). Pick another app for it");
      return { env: { CUSTOM_API_KEY: custom.key, CUSTOM_BASE_URL: custom.baseUrl }, refreshed: none };
    }
    if (cred.kind === "key") return { env: cred.provider === "openrouter" ? { OPENROUTER_API_KEY: need(s.key, "key") } : { CODEX_API_KEY: need(s.key, "key") }, refreshed: none };
    // a ChatGPT sign-in: auth.json in a CODEX_HOME of its own, with the agent's config.toml and skills
    const home = at.connectionHome;
    const authFile = at.fs.join(home, "auth.json");
    const given = s.auth;
    if (!given || !tokensOf(given).refresh_token) throw new Error("the ChatGPT connection has no sign-in; connect it again in Settings → Models");
    const local = parseJson(await at.fs.read(authFile));
    // two runs on this device share the folder: a sign-in renewed here since is newer than the hub's copy, so it stays
    const auth = local && newer(local.last_refresh, given.last_refresh) ? local : given;
    // what's there already stands: writing it back could undo a renewal another run just made
    if (!local || (auth !== local && !sameTokens(tokensOf(local), tokensOf(auth)))) await at.fs.write(authFile, JSON.stringify(auth, null, 2), 0o600);
    await copyConfig(at, "config.toml");
    for (const name of ["skills", "AGENTS.md", "rules", "prompts"]) await at.fs.link(at.fs.join(at.baseHome, name), at.fs.join(home, name));
    const sent = tokensOf(auth);
    return {
      env: { CODEX_HOME: home },
      async refreshed() {
        const now = parseJson(await at.fs.read(authFile));
        const t = now ? tokensOf(now) : null;
        if (!now || !t?.refresh_token || sameTokens(t, sent)) return local && auth === local ? { auth } : null;
        return { auth: now };
      },
    };
  }

  if (harness === "hermes") {
    const provider = hermesProvider(cred.provider, cred.kind)!;
    const custom = otherAI(cred);
    const runModel = cred.model ?? custom?.model;
    const home = at.connectionHome;
    // config.yaml picks the provider (it wins over any variable), the agent's other settings as they are
    const config = (await at.fs.read(at.fs.join(at.baseHome, "config.yaml"))) ?? "";
    let edited: string;
    try {
      edited = yamlSetScalar(config, ["model", "provider"], provider);
      // and the model the run uses, so a default left from another provider isn't sent to this one
      if (runModel) edited = yamlSetScalar(edited, ["model", "default"], runModel);
      // Other AI: its address, and the .env variable its key is in
      if (custom) edited = yamlSetScalar(yamlSetScalar(edited, ["model", "base_url"], custom.baseUrl), ["model", "key_env"], "CUSTOM_API_KEY");
    } catch {
      edited = `model:\n  provider: ${provider}\n${runModel ? `  default: ${JSON.stringify(runModel)}\n` : ""}${custom ? `  base_url: ${JSON.stringify(custom.baseUrl)}\n  key_env: CUSTOM_API_KEY\n` : ""}`;
    }
    await at.fs.write(at.fs.join(home, "config.yaml"), edited, 0o600);
    // its .env, without any model key in it (Hermes prefers .env over the environment), plus the connection's
    const dotenv = ((await at.fs.read(at.fs.join(at.baseHome, ".env"))) ?? "")
      .split("\n")
      .filter((l) => !MODEL_VARS.includes(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=/.exec(l)?.[1] ?? ""))
      .join("\n")
      .trimEnd();
    const keyVar = support.env?.[0];
    const value = custom ? custom.key : cred.kind === "key" ? need(s.key, "key") : cred.provider === "anthropic" ? need(s.token, "token") : null;
    await at.fs.write(at.fs.join(home, ".env"), `${dotenv ? dotenv + "\n" : ""}${keyVar && value ? `${keyVar}=${value}\n` : ""}`, 0o600);
    // a sign-in Hermes renews itself goes in its credential pool (auth.json)
    const authFile = at.fs.join(home, "auth.json");
    let sent: Record<string, any> | null = null;
    let renewedHere = false;
    if (cred.kind === "oauth" && cred.provider !== "anthropic") {
      const entry = cred.provider === "openai" ? hermesEntryFromCodex(s.auth) : s.pool ? { id: "wisp", label: "Bubble AI", auth_type: "oauth", priority: 0, source: "manual:device_code", ...s.pool } : null;
      if (!entry?.refresh_token) throw new Error(`the ${providerLabel(cred.provider)} connection has no sign-in; connect it again in Settings → Models`);
      const onDisk = parseJson(await at.fs.read(authFile));
      const local = onDisk?.credential_pool?.[provider]?.[0];
      renewedHere = !!local && newer(local.last_refresh, entry.last_refresh);
      sent = renewedHere ? local : entry;
      // as with Codex: what's there already stands, or a renewal another run just made could be undone
      if (onDisk?.active_provider !== provider || !local || (!renewedHere && !sameTokens(local, entry))) await at.fs.write(authFile, JSON.stringify({ version: 1, providers: {}, active_provider: provider, credential_pool: { [provider]: [sent] } }, null, 2), 0o600);
    } else await at.fs.write(authFile, JSON.stringify({ version: 1, providers: {}, credential_pool: {} }, null, 2), 0o600);
    for (const name of ["skills", "memories", "SOUL.md"]) await at.fs.link(at.fs.join(at.baseHome, name), at.fs.join(home, name));
    return {
      env: { HERMES_HOME: home },
      async refreshed() {
        if (!sent) return null;
        const read = parseJson(await at.fs.read(authFile))?.credential_pool?.[provider]?.[0];
        const changed = read?.refresh_token && !sameTokens(read, sent);
        // renewed during this run, or before it without the hub hearing
        const now = changed ? read : renewedHere ? sent : null;
        if (!now) return null;
        return cred.provider === "openai" ? { auth: codexAuthFromHermes(s.auth ?? {}, now) } : { pool: { access_token: now.access_token, refresh_token: now.refresh_token, base_url: now.base_url, last_refresh: now.last_refresh } };
      },
    };
  }
  if (harness === "pi" && cred.provider === "custom") {
    // an Other AI: a provider of its own in models.json, in a PI_CODING_AGENT_DIR of its own; its models are "custom/<model>"
    const custom = otherAI(cred)!;
    const home = at.connectionHome;
    const id = (cred.model ?? custom.model).replace(/^custom\//, "");
    const models = { providers: { custom: { name: "Other AI", baseUrl: custom.baseUrl, api: "openai-completions", apiKey: "$CUSTOM_API_KEY", models: [{ id }] } } };
    await at.fs.write(at.fs.join(home, "models.json"), JSON.stringify(models, null, 2), 0o600);
    await copyConfig(at, "settings.json");
    for (const name of ["skills", "AGENTS.md", "extensions", "prompts"]) await at.fs.link(at.fs.join(at.baseHome, name), at.fs.join(home, name));
    return { env: { PI_CODING_AGENT_DIR: home, CUSTOM_API_KEY: custom.key }, refreshed: none };
  }

  if (harness === "qwen") {
    // a key only works with its auth type picked in settings.json: the agent's settings, with that set
    const home = at.connectionHome;
    const settings = parseJson(await at.fs.read(at.fs.join(at.baseHome, "settings.json"))) ?? {};
    settings.security = { ...settings.security, auth: { ...settings.security?.auth, selectedType: "openai" } };
    const custom = otherAI(cred);
    const model = cred.model ?? custom?.model;
    if (model) settings.model = { ...settings.model, name: model };
    await at.fs.write(at.fs.join(home, "settings.json"), JSON.stringify(settings, null, 2), 0o600);
    const base = custom ? custom.baseUrl : cred.provider === "openrouter" ? "https://openrouter.ai/api/v1" : null;
    return { env: { QWEN_HOME: home, OPENAI_API_KEY: custom ? custom.key : need(s.key, "key"), ...(base ? { OPENAI_BASE_URL: base } : {}), ...(model ? { OPENAI_MODEL: model } : {}) }, refreshed: none };
  }

  // the rest take a key from the run's environment (2026-12-08: checked over ACP for each harness and provider)
  if (cred.kind === "key" && support.how === "env") {
    const custom = otherAI(cred);
    if (custom && harness === "opencode") {
      // a provider of its own, through the AI SDK's OpenAI-compatible package; its models are "custom/<model>"
      const id = (cred.model ?? custom.model).replace(/^custom\//, "");
      const provider = { npm: "@ai-sdk/openai-compatible", name: "Other AI", options: { baseURL: custom.baseUrl, apiKey: "{env:CUSTOM_API_KEY}" }, models: { [id]: { name: id } } };
      return { env: { CUSTOM_API_KEY: custom.key, OPENCODE_CONFIG_CONTENT: JSON.stringify({ provider: { custom: provider }, model: `custom/${id}` }) }, refreshed: none };
    }
    if (custom && harness === "goose") {
      // Goose's OpenAI provider pointed at the address: host, then the path to chat completions
      const u = new URL(custom.baseUrl);
      const path = `${u.pathname.replace(/^\/+|\/+$/g, "")}/chat/completions`.replace(/^\//, "");
      return { env: { GOOSE_PROVIDER: "openai", OPENAI_HOST: u.origin, OPENAI_BASE_PATH: path, OPENAI_API_KEY: custom.key, GOOSE_MODEL: cred.model ?? custom.model }, refreshed: none };
    }
    const key = need(s.key, "key");
    if (harness === "opencode") {
      const keyVar = support.env![0];
      // without a model it runs OpenCode's own free one, not this key's (its models are "provider/model")
      return { env: { [keyVar]: key, ...(cred.model ? { OPENCODE_CONFIG_CONTENT: JSON.stringify({ model: cred.model }) } : {}) }, refreshed: none };
    }
    if (harness === "goose") {
      const keyVar = support.env![2];
      return { env: { GOOSE_PROVIDER: cred.provider, [keyVar]: key, ...(cred.model ? { GOOSE_MODEL: cred.model } : {}) }, refreshed: none };
    }
    return { env: Object.fromEntries((support.env ?? []).map((v) => [v, key])), refreshed: none };
  }
  throw new Error(`${harnessLabel(harness)} can't use model connections yet`);
}

/** The agent's own copy of a settings file, refreshed each run (so changes to it reach the connection's folder). */
async function copyConfig(at: CredentialPlaces, name: string) {
  const text = await at.fs.read(at.fs.join(at.baseHome, name));
  if (text !== null) await at.fs.write(at.fs.join(at.connectionHome, name), text, 0o600);
}

function tokensOf(auth: Record<string, unknown>): { access_token?: string; refresh_token?: string } {
  return (auth.tokens as { access_token?: string; refresh_token?: string }) ?? {};
}

function sameTokens(a: { access_token?: unknown; refresh_token?: unknown }, b: { access_token?: unknown; refresh_token?: unknown }): boolean {
  return a.refresh_token === b.refresh_token && a.access_token === b.access_token;
}

function parseJson(text: string | null): any {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Was `a` renewed after `b` (ISO times; a missing one is older)? */
function newer(a: unknown, b: unknown): boolean {
  const ta = typeof a === "string" ? Date.parse(a) : NaN;
  const tb = typeof b === "string" ? Date.parse(b) : NaN;
  return Number.isFinite(ta) && (!Number.isFinite(tb) || ta > tb);
}

/** A ChatGPT sign-in (Codex's auth.json) as an entry of Hermes's credential pool for openai-codex. Exported for tests. */
export function hermesEntryFromCodex(auth: Record<string, unknown> | undefined): Record<string, unknown> | null {
  const t = auth ? tokensOf(auth) : {};
  if (!t.access_token || !t.refresh_token) return null;
  return { id: "wisp", label: "Bubble AI", auth_type: "oauth", priority: 0, source: "manual:device_code", access_token: t.access_token, refresh_token: t.refresh_token, base_url: HERMES_CODEX_URL, last_refresh: auth?.last_refresh ?? null };
}

/** Hermes's renewed tokens back in Codex's auth.json shape, keeping what Hermes doesn't track (the id token, account). Exported for tests. */
export function codexAuthFromHermes(before: Record<string, unknown>, entry: Record<string, any>): Record<string, unknown> {
  return { auth_mode: "chatgpt", OPENAI_API_KEY: null, ...before, tokens: { ...((before.tokens as object) ?? {}), access_token: entry.access_token, refresh_token: entry.refresh_token }, last_refresh: entry.last_refresh ?? new Date().toISOString() };
}

/**
 * Whether Hermes in `home` (a HERMES_HOME) already has a model set up by its owner: a provider in
 * config.yaml other than "auto" (the installer's template), or a sign-in it made itself in auth.json.
 * Bubble AI only connects a model for Hermes where nobody has, so a person's own setup stays.
 */
export async function hermesHasModel(home: string): Promise<boolean> {
  const config = await fs.readFile(path.join(home, "config.yaml"), "utf8").catch(() => "");
  let provider: unknown;
  try {
    provider = ((yaml.load(config) as { model?: { provider?: unknown } } | undefined)?.model ?? {}).provider;
  } catch {
    return true; // a config.yaml Bubble AI can't read is someone's own
  }
  if (typeof provider === "string" && provider.trim() && provider.trim() !== "auto") return true;
  const auth = parseJson(await fs.readFile(path.join(home, "auth.json"), "utf8").catch(() => null));
  return !!auth?.active_provider;
}

/**
 * Make `cred` the model Hermes in `home` uses by itself (its config.yaml provider and model, the key
 * in its .env), so it's ready without `hermes setup`. Only for connections that don't rotate: a
 * renewed sign-in in ~/.hermes would never reach the hub, and the hub's copy would stop working.
 */
export async function connectHermesHome(home: string, cred: RunCredential): Promise<void> {
  const support = credentialSupport("hermes", cred.provider, cred.kind);
  if (!support) throw new Error(`Hermes can't use ${withArticle(providerLabel(cred.provider))} ${cred.kind === "oauth" ? "sign-in" : "key"}`);
  if (support.rotates) throw new Error(`Hermes renews ${providerLabel(cred.provider)} sign-ins itself, so Bubble AI hands it over for each run instead`);
  await prepareCredential("hermes", cred, { fs: localCredentialFs, baseHome: home, connectionHome: home });
  // the installer's template points model.base_url at OpenRouter; a connection to anyone else must not go there
  const file = path.join(home, "config.yaml");
  const text = await fs.readFile(file, "utf8");
  if (hermesProvider(cred.provider, cred.kind) !== "openrouter") {
    const without = text.replace(/^(model:[^\n]*\n(?:(?:[ \t]+[^\n]*|[ \t]*)\n)*?)[ \t]+base_url:[^\n]*\n/m, "$1");
    if (without !== text) await localCredentialFs.write(file, without, 0o600);
  }
}
