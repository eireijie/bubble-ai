import type { FeatureKey } from "@bubble-ai/core";
import type { SettingsPage } from "../../router.ts";

/**
 * Settings is five pages, and Learn Bubble AI, listed on the Profile (settings/home.tsx). Every
 * setting is one row on one of them, in small titled groups, all shown: two clicks (the Profile,
 * then the page) reach any of them, and search finds them by name. A few sheets are opened from
 * outside their page (`away`): from your settings' first page, Memory's View menu or Explore. The old routes
 * (SETTINGS_PAGES) still open: each lands on the row that holds its content now. This file is the
 * whole map, with no React in it, so it can be tested.
 */
export const FIVE = ["you", "agents", "computers", "privacy", "about", "learn"] as const;
export type Five = (typeof FIVE)[number];
export const FIVE_LABEL: Record<Five, string> = { you: "You", agents: "Agents", computers: "Devices", privacy: "Privacy", about: "About", learn: "Learn Bubble AI" };
/** What the pages were called before (2026-11-30 "less text"): settings search still finds them by these. */
export const FIVE_OLD_LABEL: Partial<Record<Five, string>> = { you: "Profile and preferences", computers: "Computers and devices", privacy: "Privacy and data" };
/** The route that opens each page at its top. */
export const FIVE_ROUTE: Record<Five, SettingsPage> = { you: "profile", agents: "agents", computers: "devices", privacy: "security", about: "updates", learn: "learn" };

export interface SettingRow {
  id: string;
  page: Five;
  label: string;
  /** other words the settings search finds it by */
  words: string;
  /** the old route it hangs under: its address is #/settings/<route>, or #/settings/<route>/<id> */
  route: SettingsPage;
  /** opens its own sheet inside the page, instead of holding its control on the row */
  sheet?: boolean;
  /** opens a screen of its own, outside Settings (the router sends the row's old address there too) */
  opens?: "passwords";
  noGuests?: boolean;
  /** only while this mod is on */
  feature?: FeatureKey;
  /** the mod this row is (or holds the settings of): always listed; its sheet offers to turn it on while it's off */
  mod?: FeatureKey;
  /** a sheet opened from outside its page: beside the pages in your settings, from Memory's View menu, or from Explore. Its Back goes there */
  away?: "profile" | "memory" | "explore";
  /** only in the desktop app: this computer's own switches (they lived in its menu bar icon) */
  desktop?: boolean;
}

type Opts = Pick<SettingRow, "sheet" | "opens" | "noGuests" | "feature" | "mod" | "away" | "desktop">;
const row = (page: Five, id: string, label: string, route: SettingsPage, words: string, opts: Opts = {}): SettingRow => ({ id, page, label, route, words, ...opts });
const A: Opts = { noGuests: true };
const D: Opts = { desktop: true };

// the desktop app says what it runs on before any of this is read
const onMac = typeof window !== "undefined" && window.wispDesktop?.platform === "darwin";
/** The name of this computer's own page: "Bubble on this Mac", elsewhere "Bubble on this computer". */
const THIS_BUBBLE = `Bubble on this ${onMac ? "Mac" : "computer"}`;
const BUBBLE_WORDS = `floating bubble desk companion show hide desktop launcher size agent see-through tuck away shortcut shortcuts keys point and chat open chat${onMac ? " live session" : ""} hey bubble wake word voice listen listening microphone music sound playing stop never seen private apps always allowed pictures words only screen content what bubble saw and did history${onMac ? " over full-screen fullscreen full screen apps spaces" : ""}`;

/** Every row, in the order its page shows it. */
export const ROWS: SettingRow[] = [
  row("you", "name", "Name", "profile", "full name profile account you"),
  row("you", "preferred", "Agents call you", "profile", "preferred name nickname"),
  row("you", "email", "Email", "profile", "address account"),
  row("you", "timezone", "Time zone", "profile", "timezone region utc"),
  row("you", "appearance", "Appearance", "appearance", "dark light mode system look"),
  row("you", "notifications", "Notifications", "notifications", "alerts sound sounds push notify test direct messages replies approvals away", { sheet: true }),
  row("you", "enter", "Enter sends", "preferences", "send sending message cmd ctrl return new line app behavior preferences"),
  row("you", "clock", "Clock", "preferences", "time 12 24 hour"),
  row("you", "tool-calls", "Tool calls", "preferences", "tools agents used collapsed open hidden"),
  row("you", "theme", "Color", "appearance", "theme colour color accent themes mono mint iris lilac sky"),
  row("you", "background", "Chat background", "appearance", "wallpaper chat background photo picture colour color none"),
  row("you", "text-size", "Text size", "appearance", "font small large accessibility"),
  row("you", "motion", "Reduce motion", "appearance", "animation accessibility"),
  row("you", "voice", "Voice", "voice", "speech speak talk call calls microphone mic dictation engine openai elevenlabs key speaker test", { sheet: true, noGuests: true }),

  // every rule for new agents in one group: what they think with, what they may do, where they work
  row("agents", "thinks", "New agents think with", "agent-defaults", "default model harness tool ai agent defaults models per tool", { ...A, sheet: true }),
  row("agents", "access", "New agents can", "agents", "files read only edit full access permissions", A),
  row("agents", "works-on", "New agents work on", "agent-defaults", "default computer shared own none", A),
  row("agents", "works-device", "Device for new agents", "agent-defaults", "default device where agents run", A),
  row("agents", "asks", "Ask me before", "agents", "approvals asks first permissions allow rules sending paying deleting posting sign up sharing", { ...A, sheet: true }),
  row("agents", "learn", "Learn skills on their own", "agents", "learned skill teach", A),
  // chats, follow-ups and check-backs use tokens whatever is added, and Bubble AI's own usage warnings link here
  // it's a page of its own in Explore, not a row on this one
  row("agents", "usage", "Usage", "usage", "daily limit limits cost spend tokens budget allowance plan subscription claude chatgpt left resets", { ...A, sheet: true, away: "explore" }),
  row("agents", "accounts", "AI accounts and keys", "harnesses", "api key keys model models provider subscription plan sign in claude chatgpt openai anthropic", { ...A, sheet: true }),
  row("agents", "tools", "AI on each computer", "harnesses", "harness harnesses install claude code codex hermes gemini kimi config setup acp", { ...A, sheet: true }),
  row("agents", "skills", "Skills", "skills", "learned teach built in import", { ...A, sheet: true }),
  row("agents", "apps", "Apps", "apps", "connected apps connectors integrations gmail slack", { ...A, sheet: true }),
  row("agents", "logins", "Passwords", "logins", "logins password manager 1password credentials accounts sign in keys notes vault", { ...A, opens: "passwords" }),
  row("agents", "outside", "Outside apps", "connections", "mcp token tokens chatgpt grok claude connect another app outside agents public address", { ...A, sheet: true }),
  row("agents", "lead", "Lead agent", "agents", "default nobody assigned", A),
  row("agents", "makers", "Agents making agents", "agents", "leads create agents sub-agents", A),
  row("agents", "made-max", "Most agents made by agents", "agents", "limit cap", A),
  row("agents", "hops", "Hand-offs in a row", "agents", "loop protection limits", A),
  row("agents", "runs", "Runs per team a minute", "agents", "loop protection limits rate", A),

  row("computers", "devices", "Your devices", "devices", "computers phones machines add a device connected offline", A),
  row("computers", "away", "Away from home", "access", "tailscale cloudflare remote outside anywhere network vpn reach", A),
  row("computers", "phone", "Phone", "devices", "pair pairing qr mobile iphone android", { ...A, sheet: true }),
  row("computers", "control", "Give control back after", "devices", "idle take over minutes", A),
  row("computers", "vm-size", "New computers", "devices", "size vm small medium large", A),
  row("computers", "pick", "Pick each agent's computer", "devices", "choose where agents run myself", A),
  row("computers", "cloud", "Orgo cloud", "devices", "api key cloud computers", { ...A, sheet: true }),
  // this computer, in the desktop app: what its menu bar icon used to hold. They're this computer's, not
  // the workspace's, so a guest has them too (signed out or offline, the app's own This computer window has them)
  row("computers", "this-server", "Server", "devices", "hub running joined copy address share other computers", D),
  row("computers", "this-switch", "Create or join another server", "devices", "switch server hub cloud new join another unfinished", D),
  row("computers", "this-device", "Agents can use this computer", "devices", "connect disconnect this computer device mac pc agents run here", D),
  row("computers", "this-pause", "Pause agents on this computer", "devices", "pause stop resume agents here", D),
  row("computers", "this-bubble", THIS_BUBBLE, "devices", BUBBLE_WORDS, { ...D, sheet: true }),

  row("privacy", "password", "Password", "security", "change password security", { sheet: true }),
  row("privacy", "passkeys", "Passkeys", "security", "passkey touch id face id windows hello security key sign in", { sheet: true }),
  row("privacy", "sessions", "Signed in", "security", "sessions devices sign out everywhere", { sheet: true }),
  row("privacy", "people", "People", "people", "invite members guests roles temporary password", { ...A, sheet: true, feature: "invite" }),
  // the Memory group: who sees what, where it's kept, Obsidian and backups (Memory's View › Settings opens it)
  row("privacy", "memory-access", "Memory access", "memory", "rules who can see edit notes folders load at startup sharing", { ...A, sheet: true }),
  row("privacy", "memory-folder", "Memory folder", "memory", "where memory is kept vault path location storage", { ...A, sheet: true }),
  row("privacy", "obsidian", "Sync to Obsidian", "memory", "git token notes app", { ...A, sheet: true }),
  row("privacy", "backup", "Back up", "data", "backup export download restore notes conversations data", { ...A, sheet: true }),
  row("privacy", "changes", "Recent changes", "general", "undo changed ask agent", { ...A, sheet: true }),
  // one Workspace page, opened from the Profile: switch at the top, rename and delete under it
  row("privacy", "workspace", "Workspace", "general", "organization org name rename delete workspace switch another new join invite", { sheet: true, away: "profile" }),
  // Memory's View menu opens it, next to About you
  row("privacy", "import", "Import memory", "memory", "import from another ai chatgpt claude gemini bring memory", { ...A, sheet: true, away: "memory" }),

  row("about", "version", "Version", "updates", "update updates release check now"),
  row("about", "auto-update", "Update automatically", "updates", "auto update automatic download install desktop app", D),
  row("about", "logs", "Logs", "updates", "show logs log folder troubleshoot debug", D),
  row("about", "news", "What's new", "updates", "changes changelog", { sheet: true }),
  row("about", "source", "Open source, Apache-2.0", "updates", "source code github license"),
  row("about", "hub", "Hub address", "updates", "url server", A),
  row("about", "remove", "Remove Bubble AI from this computer", "updates", "uninstall delete app", A),

  // what setup left to do (Explore's Finish setup); Show me around itself starts from Help
  row("learn", "tour", "Finish setup", "learn", "tour learn bubble ai wisp guide how does it work finish setup getting started show me around"),
];

/** Where each route lands: the row that holds what its page used to show. */
export const ROUTE_ROW: Record<SettingsPage, string> = {
  profile: "name",
  preferences: "enter",
  notifications: "notifications",
  usage: "usage",
  voice: "voice",
  appearance: "appearance",
  security: "password",
  devices: "devices",
  general: "workspace",
  access: "away",
  "agent-defaults": "thinks",
  people: "people",
  agents: "access",
  harnesses: "tools",
  memory: "memory-access",
  logins: "logins",
  apps: "apps",
  skills: "skills",
  connections: "outside",
  data: "backup",
  updates: "version",
  learn: "tour",
};

const BY_ID = new Map(ROWS.map((r) => [r.id, r]));
export const rowById = (id: string): SettingRow => BY_ID.get(id)!;

export interface Landing {
  page: Five;
  /** the row to show: scrolled to, or (a sheet) opened. null is the top of the page */
  row: string | null;
  /** the row opens as a sheet */
  sheet: boolean;
}

/**
 * Where a settings address lands. `item` names one row under the route (#/settings/agents/lead);
 * anything else there (a skill's id, a storage connection's) is left for the sheet to read. A page's
 * own route (FIVE_ROUTE) with no row named is the top of that page.
 */
export function settingsLanding(route: SettingsPage | null | undefined, item?: string | null): Landing {
  if (!route) return { page: "you", row: null, sheet: false };
  // Memory's View › Settings: the Privacy page, at its Memory group
  if (route === "security" && item === MEMORY_GROUP) return { page: "privacy", row: "memory-access", sheet: false };
  const named = item ? ROWS.find((r) => r.route === route && r.id === item) : undefined;
  const top = named ? undefined : FIVE.find((p) => FIVE_ROUTE[p] === route);
  if (top) return { page: top, row: null, sheet: false };
  const r = named ?? rowById(ROUTE_ROW[route]);
  return { page: r.page, row: r.id, sheet: !!r.sheet };
}

/** The Privacy page's Memory group, as an item of its route: #/settings/security/memory. */
export const MEMORY_GROUP = "memory";

/** The address of one row: its route alone when the route lands on it, else the route and its id. */
export function rowTarget(r: SettingRow): { page: SettingsPage; item?: string } {
  const landsHere = settingsLanding(r.route).row === r.id;
  return landsHere ? { page: r.route } : { page: r.route, item: r.id };
}

export type FeatureFlags = Partial<Record<FeatureKey, boolean>>;

/** In Bubble AI's desktop app, which can say what this computer is doing (older apps can't). */
export function inDesktopApp(): boolean {
  return typeof window !== "undefined" && !!window.wispDesktop?.settings;
}

/** Can this person use the row: guests, switched-off mods and (outside the desktop app) this computer's switches leave some out. */
export function rowAvailable(r: SettingRow, guest: boolean, features: FeatureFlags, desktop = inDesktopApp()): boolean {
  return !(guest && r.noGuests) && (!r.feature || !!features[r.feature]) && (!r.desktop || desktop);
}

/** The rows a page lists for this person, all of them. */
export function pageRows(page: Five, guest: boolean, features: FeatureFlags, desktop = inDesktopApp()): SettingRow[] {
  return ROWS.filter((r) => r.page === page && rowAvailable(r, guest, features, desktop));
}

/** The pages with anything on them for this person (a guest has no Agents, Mods or Computers page). */
export function fivePages(guest: boolean, features: FeatureFlags, desktop = inDesktopApp()): Five[] {
  return FIVE.filter((p) => pageRows(p, guest, features, desktop).length > 0);
}

/** What the settings search looks through: every row this person can use. */
export function searchableRows(guest: boolean, features: FeatureFlags, desktop = inDesktopApp()): SettingRow[] {
  return ROWS.filter((r) => rowAvailable(r, guest, features, desktop));
}
