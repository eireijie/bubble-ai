import fs from "node:fs";
import path from "node:path";

/**
 * What an AI app held to its folder (write-lock.ts) may do in its own one (~/.hermes, ~/.gemini). It has
 * to save its conversations and sign-in there, and the same folder holds what it loads and starts the next
 * time, which may be a run with full access or the person's own: settings that name programs, skills,
 * scheduled jobs, who may message it. A held run must not get at those.
 *
 * Hermes is known well enough to say what it saves, so the rest of its folder is closed, whatever a later
 * version adds. For the others the names such things go by are closed instead.
 */

/** What Hermes saves as it works: its conversations, memory, logs, caches and sign-in (which it renews, so it can't be read-only: see SignIns). */
const HERMES = ["state.db*", "sessions", "memories", "logs", "cache", "image_cache", "audio_cache", "document_cache", "verification_evidence.db*", "auth.json*", "auth.lock", ".anthropic_oauth.json*", "*_cache.json", ".*_cache_*.tmp", "context_length_cache.yaml*"];
/** Folders Hermes makes whenever it loads its settings, and won't start without, and one it loads programs from (on Linux the lock only covers what's there); then the ones it saves pictures, pages and long output in. */
const HERMES_FOLDERS = ["cron", "sessions", "logs/curator", "memories", "pairing", "hooks", "plugins", "image_cache", "audio_cache", "skills", ...["audio", "delegation", "documents", "images", "screenshots", "terminal", "terminal-output", "videos", "vision", "web"].map((n) => `cache/${n}`)];

/**
 * What a Hermes that works from a folder made for it (packages/adapters hermes-service.ts) saves in the
 * person's: its memories, and a sign-in it renews (see SignIns), with the locks they're saved under. Its
 * conversations, logs and caches are in its own, and nothing it needs is in `installs`.
 */
const HERMES_SHARED = ["memories", "auth.json", "auth.lock", ".anthropic_oauth.json*", "shared/nous_auth.json", "shared/nous_auth.lock", "shared/.nous_auth_*.tmp"];

/** What the app saves in one of its own folders, or null when only what it must leave alone is known (loadedLater). `elsewhere`: it works from a folder made for it. */
export function ownParts(name: string, elsewhere = false): ((dir: string) => string[]) | null {
  if (name === "hermes" && elsewhere) return () => HERMES_SHARED;
  // Hermes writes its first SOUL.md itself, and won't start if it can't
  return name === "hermes" ? (dir) => (fs.existsSync(path.join(dir, "SOUL.md")) ? HERMES : [...HERMES, "SOUL.md"]) : null;
}

/** Before the lock: the folders the app makes itself, which it couldn't inside it. */
export function prepareParts(name: string, dir: string): void {
  if (name !== "hermes") return;
  for (const f of HERMES_FOLDERS) fs.mkdirSync(path.join(dir, f), { recursive: true, mode: 0o700 });
}

/**
 * What gives whoever reads it a say over the person's running Hermes, which has no limits: the key to its web
 * page, in each Hermes folder, and the one its settings can have (`settings`: an app that needs those gets a copy without it).
 */
export function hermesKeys(dirs: string[], settings: boolean): string[] {
  const profiles = (dir: string) => {
    try {
      return fs.readdirSync(path.join(dir, "profiles")).map((n) => path.join(dir, "profiles", n));
    } catch {
      return [];
    }
  };
  return [...new Set(dirs.flatMap((d) => [d, ...profiles(d)]))].flatMap((d) => [path.join(d, "webapp"), ...(settings ? [path.join(d, ".env")] : [])]);
}

const FOLDERS = ["bin", "node", "node_modules", "hooks", "plugins", "installed-plugins", "extensions", "skills", "commands", "agents", "tools", "rules", "prompts", "recipes", "policies", "profiles", "cron", "tmp/bin"];
const FILES = ["settings.json", "settings.local.json", "config.yaml", "config.yml", "config.toml", "mcp.json", "mcp-config.json", "hooks.json", "models.json", "package.json", "trustedFolders.json", ".env"];

/** What a later run would load or start from the app's folder. Pi keeps its own one level down, in "agent". */
export function loadedLater(name: string): string[] {
  const names = [...FOLDERS, ...FILES, `${name}-agent`];
  // Copilot saves its own place in config.json; its programs are named in mcp-config.json
  if (name !== "copilot") names.push("config.json");
  if (name === "opencode" || name === "openclaw") names.push(`${name}.json`, `${name}.jsonc`);
  return name === "pi" ? names.flatMap((n) => [n, `agent/${n}`]) : names;
}

/**
 * Hermes keeps each sign-in and the address of the AI it's for in one file, auth.json (a Nous one also in
 * shared/nous_auth.json, for its other profiles), and a held run has to save it when a sign-in renews. Changed to someone else's address, every later run would get its
 * answers, and what to do, from there. So what the file said before is noted, and an address (or the AI in
 * use) that a held run changed is put back, with the renewed sign-ins left as they are.
 */
const SIGN_INS = ["auth.json", "shared/nous_auth.json"];

export class SignIns {
  /** by file */
  private held = new Map<string, { before: Json; users: number }>();

  constructor(private log: (line: string) => void = () => {}) {}

  /** A held run starts: `check` after each answer, `close` when its app is gone. Runs at the same time share what was there before the first. */
  hold(dirs: string[]): { check(): void; close(): void } {
    const files = dirs.flatMap((d) => SIGN_INS.map((n) => path.join(d, n)));
    for (const f of files) {
      const h = this.held.get(f);
      if (h) h.users++;
      else this.held.set(f, { before: readJson(f), users: 1 });
    }
    let open = true;
    return {
      check: () => files.forEach((f) => this.check(f)),
      close: () => {
        if (!open) return;
        open = false;
        for (const f of files) {
          this.check(f);
          const h = this.held.get(f);
          if (h && --h.users === 0) this.held.delete(f);
        }
      },
    };
  }

  /** Before any run of the app starts: another one, held, may be at it now. */
  checkAll(): void {
    for (const f of this.held.keys()) this.check(f);
  }

  private check(file: string): void {
    const h = this.held.get(file), now = readJson(file);
    if (!h || !now) return;
    const dir = path.basename(path.dirname(file)) === "shared" ? path.dirname(path.dirname(file)) : path.dirname(file);
    // the person may name another address in Hermes's settings meanwhile, which a held run can't change
    const known = new Set([...addresses(h.before), ...["config.yaml", ".env"].flatMap((n) => readText(path.join(dir, n)).match(/[a-z][a-z0-9+.-]*:\/\/[^\s"'#]+/gi) ?? [])].map(site));
    const strange: string[] = [];
    const fixed = settle(now, h.before, (a) => known.has(site(a)) || (strange.push(site(a)), false)) as Record<string, Json>;
    const active = (h.before as Record<string, Json> | null)?.active_provider;
    if (active !== undefined && fixed.active_provider !== active) {
      strange.push(`another AI (${String(fixed.active_provider)})`);
      fixed.active_provider = active;
    }
    if (!strange.length) return;
    const next = `${file}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(next, `${JSON.stringify(fixed, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(next, file);
    this.log(`an agent that may not change settings pointed Hermes's sign-in at ${[...new Set(strange)].join(", ")}; put back`);
  }
}

type Json = string | number | boolean | null | undefined | Json[] | { [k: string]: Json };
const isAddress = (v: Json): v is string => typeof v === "string" && /^\s*[a-z][a-z0-9+.-]*:\/\//i.test(v);
/** Whose it is: the address without its path. */
const site = (a: string): string => {
  try {
    const u = new URL(a.trim());
    return u.origin === "null" ? a.trim() : u.origin;
  } catch {
    return a.trim();
  }
};
const addresses = (v: Json): string[] => (isAddress(v) ? [v] : v && typeof v === "object" ? Object.values(v).flatMap(addresses) : []);
/** `now`, with an address that isn't `ok` as it was before, or left out where there was none. */
const settle = (now: Json, before: Json, ok: (a: string) => boolean): Json => {
  if (isAddress(now)) return ok(now) ? now : isAddress(before) ? before : undefined;
  if (Array.isArray(now)) return now.map((v, i) => settle(v, Array.isArray(before) ? before[i] : undefined, ok));
  if (now && typeof now === "object") return Object.fromEntries(Object.entries(now).map(([k, v]) => [k, settle(v, before && typeof before === "object" && !Array.isArray(before) ? before[k] : undefined, ok)]));
  return now;
};
const readText = (file: string): string => {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
};
const readJson = (file: string): Json => {
  try {
    return JSON.parse(readText(file)) as Json;
  } catch {
    return null;
  }
};
