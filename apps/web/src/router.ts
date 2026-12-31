import { useMemo, useSyncExternalStore } from "react";
import { isLeaving } from "./leaving.ts";

/**
 * Hash routes:
 *   #/buddy                          desktop ghost (no workspace chrome)
 *   #/c/<channelId>[/t/<threadId>][/m/<messageId>]   chat (in your chat with an agent a thread is a session, shown as the chat)
 *   #/c/<dm>/new                     a new session, before its first message
 *   #/c/<dm>[/t/<threadId>|/new]/sessions   the same, with the agent's sessions open beside it (phones: the list)
 *   #/dashboard (or #/inbox)         the Inbox: what's waiting on you, what agents are doing, new replies
 *   #/vault[/<path>]                 the Vault's notes: the graph, a note, or a folder to show in the tree
 *   #/agents[/<agentId>[/<tab>]]     agents; one agent's profile, open on a tab or a page inside one (agentPages.ts)
 *   #/about                          what agents remember about you
 *   #/c/<chat>/call                  on a call with the chat's agent (it goes on after you leave the page)
 *   #/c/<chat>/screen                on a call while watching the agent work on a screen, and steering it
 *   #/tasks                          work handed to agents, by status
 *   #/files[/<path>]                 the Vault's files: folders, docs and PDFs people and agents share ("recent", "trash")
 *   #/passwords[/<itemId>]           the Vault's sign-ins, keys and private notes, and which agents may use them
 *   #/working                        what every agent is doing right now, with Stop
 *   #/shared/<code>                  adding an agent someone shared
 *   #/computers[/<id>[/teach/<agentId>]]  devices and their agents' computers, live view, teaching a task
 *   #/computers/d/<nodeId>           one device's page (#/nodes[/<nodeId>] still lands here)
 *   #/taught/<id>                    a task someone showed an agent: what Bubble understood, to change, try, save and schedule (taught/new while it's sent)
 *   #/marketplace[/<section>][/for/<agentId>]  apps and skills to get, and what devices already have (MARKET_SECTIONS); "for" adds to one agent
 *   #/marketplace/devices/<nodeId>   This computer, showing only what one device's AI tools have
 *   #/marketplace/app/<key>[/for/<agentId>]  one item's page (b:<catalog id>, r:<registry name>, c:<added app id>, m:<feature key>)
 *   #/connectors, #/skills           older addresses of the marketplace (installed apps, skills)
 *   #/settings[/<page>[/<item>]]     the Profile (no page), and your settings and the organization's (see SETTINGS_PAGES); a pop-up on desktops; <item> opens one thing in a page (a skill)
 *   #/join/<code>                    accept an invite (signed out)
 *   #/signin/<id>/<scan>             on a signed-in phone: allow another screen to sign in (its QR code opens this)
 *   #/forgot                         forgot password: the ways to show it's you (signed in or not)
 *   #/reset/<code>                   choose a new password with a code from one of them, or an owner's link
 *   #/authorize/<requestId>          let an app (Grok, ChatGPT, Claude…) connect as an agent (the hub's /oauth/authorize sends people here)
 *   #/welcome[/intro]                first-run onboarding; /intro opens on "what Bubble AI is"
 *   #/help                           help: finish setup, why a helper isn't answering, words you'll see
 *   #/mods, #/marketplace/mods       older addresses: the Marketplace (everything that was a mod is an item there)
 *   #/here[/<agentId>]               "Here's your Bubble AI": what setup turned on, each undoable (onboarding's last page)
 *   #/code                           Code (a Marketplace item): terminals on your computers
 *   #/                               the chat you were last in on desktops, the chats list on phones (App.tsx)
 *   #/chats                          channel list (phones; desktops show every chat)
 *
 * Desktops open most places as a pop-up over the chat (isDialogRoute): the address is the pop-up,
 * and the page under it is the last address that wasn't one.
 *   #/you, #/more                    the Profile (phones; desktops land on #/settings)
 *   #/explore                        every page that isn't a tab (phones; on desktops it's the menu under the compass)
 */
export type Route =
  | { view: "buddy" }
  | { view: "authorize"; requestId: string }
  | { view: "signin"; id: string; scan: string }
  | { view: "forgot" }
  | { view: "reset"; code: string }
  | { view: "chat"; channelId: string | null; threadId: string | null; messageId?: string; call?: boolean; /** the call's other page: working on a screen together (#/c/<chat>/screen) */ screen?: boolean; /** the agent's sessions, open beside the chat */ sessions?: boolean; /** a new session, not started yet */ fresh?: boolean }
  | { view: "dashboard" }
  | { view: "vault"; path: string | null }
  | { view: "agents"; agentId: string | null; tab?: AgentTab | null }
  | { view: "about" }
  | { view: "tasks" }
  | { view: "files"; path: string | null }
  | { view: "passwords"; itemId: string | null }
  | { view: "working" }
  /** what needs you, who is working and open tasks, on one page */
  | { view: "activity" }
  | { view: "teams" }
  | { view: "shared"; code: string | null }
  | { view: "computers"; computerId: string | null; teach?: string | null; deviceId?: string | null; /** its live screen (#/computers/<id>/watch, or /full with the full view opened over it) */ watch?: boolean }
  | { view: "marketplace"; section?: MarketSection | null; app?: string | null; /** adding for one agent: what is added goes to it alone */ forAgent?: string | null; /** This computer, showing one device's finds (#/marketplace/devices/<nodeId>) */ device?: string | null }
  | { view: "connectors" }
  | { view: "skills" }
  | { view: "settings"; page?: SettingsPage | null; item?: string | null }
  | { view: "welcome"; intro?: boolean }
  | { view: "help" }
  | { view: "here"; agentId?: string | null }
  | { view: "code" }
  | { view: "chats" }
  | { view: "taught"; taskId: string }
  | { view: "you" }
  | { view: "explore" }
  | { view: "more" }

export const AGENT_TABS = ["overview", "notes", "wallpaper", "settings", "more", "library", "screen", "voice", "role", "harness", "effort", "look", "soul", "instructions", "model", "device", "computer", "access", "background", "routines", "memory", "skills", "apps", "permissions", "connect", "runs", "watches", "knowledge", "notifications", "app", "remove"] as const;
export type AgentTab = (typeof AGENT_TABS)[number];
export const SETTINGS_PAGES = ["profile", "preferences", "notifications", "usage", "voice", "appearance", "security", "devices", "general", "access", "agent-defaults", "people", "agents", "harnesses", "memory", "logins", "apps", "skills", "connections", "data", "updates", "learn"] as const;
export type SettingsPage = (typeof SETTINGS_PAGES)[number];
/** Settings pages that were merged into another: an old link lands on the page that holds them now. */
export const SETTINGS_REDIRECTS: Record<string, SettingsPage> = { models: "harnesses", runtimes: "harnesses", computers: "devices", mobile: "devices" };
export const MARKET_SECTIONS = ["all", "apps", "skills", "agents", "teams", "devices", "installed", "mods"] as const;
export type MarketSection = (typeof MARKET_SECTIONS)[number];

/** Sent just before Settings (popped over a page) closes back to that page, so the page can tell a close from a visit. */
export const SETTINGS_CLOSING = "wisp:settings-closing";

export function routeForRole(route: Route, role?: "owner" | "member" | "guest"): Route {
  // computers and terminals (Code) are for people who can change devices: not guests
  return role === "guest" && (route.view === "computers" || route.view === "code" || route.view === "passwords" || route.view === "working" || route.view === "activity" || route.view === "shared") ? { view: "dashboard" } : route;
}

export function parseRoute(hash: string): Route {
  let parts: string[];
  try {
    parts = hash.replace(/^#\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
  } catch {
    return { view: "chat", channelId: null, threadId: null };
  }
  switch (parts[0]) {
    case "buddy":
      return { view: "buddy" };
    case "signin":
      return parts[1] && parts[2] ? { view: "signin", id: parts[1], scan: parts[2] } : { view: "dashboard" };
    case "forgot":
      return { view: "forgot" };
    case "reset":
      return parts[1] ? { view: "reset", code: parts[1] } : { view: "forgot" };
    case "authorize":
      return parts[1] ? { view: "authorize", requestId: parts[1] } : { view: "dashboard" };
    case "dashboard":
    case "inbox":
      return { view: "dashboard" };
    case "marketplace":
      // what were mods are Marketplace items now: the old address opens the Marketplace
      if (parts[1] === "mods") return { view: "marketplace", section: "mods" };
    {
      // "/for/<agentId>" at the end: adding for one agent (on the list and on an app's page)
      const forAt = parts.length >= 3 && parts[parts.length - 2] === "for" ? parts.length - 2 : -1;
      const forAgent = forAt > 0 ? parts[forAt + 1] : null;
      const rest = forAt > 0 ? parts.slice(0, forAt) : parts;
      const extra = forAgent ? { forAgent } : {};
      // one app's page; a registry name has slashes in it, so it's encoded as one part
      if (rest[1] === "app") return rest[2] ? { view: "marketplace", section: null, app: rest.slice(2).join("/"), ...extra } : { view: "marketplace", section: null, ...extra };
      // This computer for one device: #/marketplace/devices/<nodeId>
      if (rest[1] === "devices" && rest[2]) return { view: "marketplace", section: "devices", device: rest[2], ...extra };
      return { view: "marketplace", section: MARKET_SECTIONS.find((x) => x === rest[1]) ?? null, ...extra };
    }
    case "connectors":
      return { view: "connectors" };
    case "skills":
      return { view: "skills" };
    case "vault":
      return { view: "vault", path: parts.slice(1).join("/") || null };
    case "agents":
      return { view: "agents", agentId: parts[1] ?? null, tab: AGENT_TABS.find((t) => t === parts[2]) ?? null };
    case "teams":
      // teams are channels now; an old link lands on the channel (a team's id is its channel's)
      return parts[1] ? { view: "chat", channelId: parts[1], threadId: null } : { view: "teams" };
    case "about":
      return { view: "about" };
    case "tasks":
      return { view: "tasks" };
    case "files":
      return { view: "files", path: parts.slice(1).join("/") || null };
    case "passwords":
      return { view: "passwords", itemId: parts[1] ?? null };
    case "working":
      return { view: "working" };
    case "activity":
      return { view: "activity" };
    case "shared":
      return { view: "shared", code: parts[1] ?? null };
    case "computers":
      if (parts[1] === "d") return { view: "computers", computerId: null, deviceId: parts[2] ?? null };
      return { view: "computers", computerId: parts[1] ?? null, teach: parts[2] === "teach" ? (parts[3] ?? null) : null, ...(parts[1] && (parts[2] === "watch" || parts[2] === "full") ? { watch: true } : {}) };
    case "nodes":
      // devices live inside Computers now
      return { view: "computers", computerId: null, ...(parts[1] ? { deviceId: parts[1] } : {}) };
    case "settings": {
      // Passwords was a settings sheet (1Password only); it's a screen of its own now
      if (parts[1] === "logins") return { view: "passwords", itemId: null };
      // Mods, Apple, Storage and Desk buddy were settings pages; they are Marketplace items now
      if (parts[1] === "mods") return { view: "marketplace", section: "mods" };
      if (parts[1] === "apple" || parts[1] === "storage" || parts[1] === "buddy") return { view: "marketplace", section: null, app: `m:${parts[1]}` };
      const page = SETTINGS_PAGES.find((p) => p === parts[1]) ?? SETTINGS_REDIRECTS[parts[1] ?? ""] ?? null;
      // one thing inside a page, e.g. a skill: #/settings/skills/<id>
      return { view: "settings", page, ...(page && parts[2] ? { item: parts.slice(2).join("/") } : {}) };
    }
    case "welcome":
      return { view: "welcome", ...(parts[1] === "intro" ? { intro: true } : {}) };
    case "help":
      return { view: "help" };
    case "mods":
      return { view: "marketplace", section: null };
    case "here":
      return { view: "here", agentId: parts[1] ?? null };
    case "code":
      return { view: "code" };
    case "chats":
      return { view: "chats" };
    case "taught":
      return parts[1] ? { view: "taught", taskId: parts[1] } : { view: "dashboard" };
    case "you":
      return { view: "you" };
    case "explore":
      return { view: "explore" };
    case "more":
      return { view: "more" };
    case "templates":
      // the Templates page moved into the Marketplace (round 12): an old link lands on its Agents
      return { view: "marketplace", section: "agents" };
    case "c": {
      let at = parts[2] === "t" ? 4 : parts[2] === "call" || parts[2] === "new" ? 3 : 2;
      const sessions = parts[at] === "sessions";
      if (sessions) at++;
      const messageId = parts[at] === "m" ? parts[at + 1] : undefined;
      return { view: "chat", channelId: parts[1] ?? null, threadId: parts[2] === "t" ? (parts[3] ?? null) : null, ...(parts[2] === "call" ? { call: true } : parts[2] === "screen" ? { call: true, screen: true } : {}), ...(parts[2] === "new" ? { fresh: true } : {}), ...(sessions ? { sessions: true } : {}), ...(messageId ? { messageId } : {}) };
    }
    default:
      return { view: "chat", channelId: null, threadId: null };
  }
}

export function href(r: Route): string {
  switch (r.view) {
    case "buddy":
      return "#/buddy";
    case "signin":
      return `#/signin/${encodeURIComponent(r.id)}/${encodeURIComponent(r.scan)}`;
    case "forgot":
      return "#/forgot";
    case "reset":
      return `#/reset/${encodeURIComponent(r.code)}`;
    case "authorize":
      return `#/authorize/${encodeURIComponent(r.requestId)}`;
    case "dashboard":
      return "#/dashboard";
    case "marketplace":
      return (r.app ? `#/marketplace/app/${encodeURIComponent(r.app)}` : "#/marketplace" + (r.section && r.section !== "all" ? `/${r.section}` : "") + (r.section === "devices" && r.device ? `/${encodeURIComponent(r.device)}` : "")) + (r.forAgent ? `/for/${encodeURIComponent(r.forAgent)}` : "");
    case "connectors":
      return "#/connectors";
    case "skills":
      return "#/skills";
    case "vault":
      return "#/vault" + (r.path ? "/" + r.path.split("/").map(encodeURIComponent).join("/") : "");
    case "agents":
      return "#/agents" + (r.agentId ? `/${r.agentId}${r.tab ? `/${r.tab}` : ""}` : "");
    case "about":
      return "#/about";
    case "tasks":
      return "#/tasks";
    case "files":
      return "#/files" + (r.path ? "/" + r.path.split("/").map(encodeURIComponent).join("/") : "");
    case "passwords":
      return "#/passwords" + (r.itemId ? `/${encodeURIComponent(r.itemId)}` : "");
    case "working":
      return "#/working";
    case "activity":
      return "#/activity";
    case "teams":
      return "#/teams";
    case "shared":
      return "#/shared" + (r.code ? `/${encodeURIComponent(r.code)}` : "");
    case "computers":
      return "#/computers" + (r.deviceId ? `/d/${r.deviceId}` : r.computerId ? `/${r.computerId}${r.teach ? `/teach/${r.teach}` : r.watch ? "/watch" : ""}` : "");
    case "settings":
      return "#/settings" + (r.page ? `/${r.page}${r.item ? `/${encodeURIComponent(r.item)}` : ""}` : "");
    case "welcome":
      return r.intro ? "#/welcome/intro" : "#/welcome";
    case "help":
      return "#/help";
    case "here":
      return "#/here" + (r.agentId ? `/${r.agentId}` : "");
    case "code":
      return "#/code";
    case "chats":
      return "#/chats";
    case "taught":
      return `#/taught/${encodeURIComponent(r.taskId)}`;
    case "you":
      return "#/you";
    case "explore":
      return "#/explore";
    case "more":
      return "#/more";
    case "chat":
      return r.channelId ? `#/c/${r.channelId}${r.screen ? "/screen" : r.call ? "/call" : r.threadId ? `/t/${r.threadId}` : r.fresh ? "/new" : ""}${r.sessions ? "/sessions" : ""}${r.messageId ? `/m/${encodeURIComponent(r.messageId)}` : ""}` : "#/";
  }
}

/** Views with unsaved work register one of these; navigation asks before leaving. Returns the question, or null when it's fine to go (`to`: the address it's for, when it's known). */
type LeaveGuard = (to?: string) => string | null;
const guards = new Set<LeaveGuard>();

/** Ask before navigating away while `why()` returns a question (an unsaved note, say). Returns the unregister function. */
export function guardLeaving(why: LeaveGuard): () => void {
  guards.add(why);
  return () => void guards.delete(why);
}

/** Is it fine to leave the current view? Asks the person when something would be lost. */
export function mayLeave(to?: string): boolean {
  if (isLeaving()) return true;
  for (const why of guards) {
    const q = why(to);
    if (q && !confirm(q)) return false;
  }
  return true;
}

export function go(r: Route) {
  transition(href(r), true);
}

/** Show this in place of the page you're on: Back skips what it replaces (a new session once it has started). */
export function goReplace(r: Route) {
  replaceHash(href(r));
}

/** The same for an address with more in it than a Route holds (which agent's screen). */
export function flipTo(hash: string) {
  replaceHash(hash);
}

/**
 * Desktops open most places as a pop-up over the chat, not as a page (canvas "Calmer layout",
 * board B): these addresses are the pop-up, and the page under it is the last address that wasn't
 * one. What stays a page: chats, Code, the Vault (notes, files and passwords, one place with three pages),
 * a computer's live screen and Teach, onboarding, sign-in, join, authorize and the desk buddy.
 */
export function isDialogRoute(r: Route): boolean {
  switch (r.view) {
    case "settings":
    case "agents":
    case "dashboard":
    case "tasks":
    case "marketplace":
    case "connectors":
    case "skills":
    case "help":
    case "about":
    case "working":
    case "activity":
    case "teams":
    case "shared":
      return true;
    case "computers":
      // the list and one computer's or device's sheet; a computer's live screen and Teach need the whole window
      return !r.teach && !r.watch;
    default:
      return false;
  }
}

/**
 * The app an agent runs on (Claude Code, Codex…) in a terminal: the one page of an agent's that needs
 * more width than the panel beside the chat has. On desktops it's a pop-up, over the profile when that's open.
 */
export const isAgentApp = (r: Route): boolean => r.view === "agents" && !!r.agentId && r.tab === "app";

export type PopupSize = "large" | "medium" | "small" | "profile" | "apps" | "wide" | "account" | "roomy" | "sheet" | "agent";

/** Activity's pages: one place, with tabs (components/Places.tsx). */
const ACTIVITY = new Set<Route["view"]>(["activity", "dashboard", "working", "tasks"]);

/**
 * How big a pop-up is (both as tall as what they hold, up to min(680, window - 96)): large 960 wide for Settings, Computers
 * and Memory; medium 640 for Help, Templates and What agents know. One agent's profile is 760 wide.
 */
export function popupSize(r: Route): PopupSize {
  // the app an agent runs on, in a terminal: 880 × 820 (its profile is a panel beside the chat, not a pop-up)
  if (r.view === "agents" && r.agentId) return isAgentApp(r) ? "agent" : "profile";
  // a place's tabs share one size, so flipping them never moves the pop-up: Activity's and Community 940 wide
  // (as Apps is), Agents and Teams 860; one computer's page is 540
  if (ACTIVITY.has(r.view) || (r.view === "marketplace" && r.section === "mods" && !r.app)) return "wide";
  if (r.view === "agents" || r.view === "teams") return "roomy";
  if (r.view === "computers" && (r.computerId || r.deviceId)) return "sheet";
  // your Profile, the settings home: 460 wide, one column
  if (r.view === "settings" && !r.page) return "account";
  // Connect apps (round 8): its own 940 × 690 glass pop-up
  if (r.view === "marketplace" || r.view === "connectors" || r.view === "skills") return "apps";
  if (r.view === "help" || r.view === "about") return "medium";
  // one question, "Add <agent>?" (board Share): 520 wide
  if (r.view === "shared") return "small";
  return "large";
}

/** Which pop-up an address shows: moving inside one (a section, an app's page) isn't a swap. */
export function popupKey(r: Route): string {
  switch (r.view) {
    case "marketplace":
      // Community has its own pop-up, not a page of the Marketplace's
      if (r.section === "mods" && !r.app) return "community";
      return "marketplace";
    case "connectors":
    case "skills":
      return "marketplace";
    case "agents":
      return r.agentId ? `agent:${r.agentId}` : "agents";
    case "teams":
      return "agents";
    case "activity":
    case "dashboard":
    case "working":
    case "tasks":
      return "activity";
    default:
      return r.view;
  }
}

/** The last place in the app outside the Settings pop-up, for closing it (and Settings' "Back to app"). */
let lastAppHash: string | null = null;
let currentHash = typeof location === "undefined" ? "" : location.hash;
const listeners = new Set<() => void>();
const subscribe = (on: () => void) => {
  listeners.add(on);
  return () => void listeners.delete(on);
};

/**
 * In-app history. Every entry this app session creates carries an increasing index in
 * history.state (NAV_KEY, merged into whatever state is already there). The index tells where we
 * are, so Back only goes to entries of ours: never out of the app, into another site or a blank tab. An entry with no index is a new one the browser made (an
 * <a href="#/..."> click), so it is tagged one past the current.
 */
const NAV_KEY = "bubbleNav";
let navIdx = 0;
const stateIdx = (): number | null => {
  const s = typeof history === "undefined" ? null : (history.state as Record<string, unknown> | null);
  const n = s && typeof s === "object" ? s[NAV_KEY] : null;
  return typeof n === "number" ? n : null;
};
function tagEntry(idx: number) {
  navIdx = idx;
  if (typeof history === "undefined" || typeof history.replaceState !== "function") return;
  const s = history.state;
  history.replaceState({ ...(s && typeof s === "object" ? s : {}), [NAV_KEY]: idx }, "", location.pathname + location.search + location.hash);
}
/** The hash at each in-session history index, so closing a pop-up can find the page under it. */
const hashAt = new Map<number, string>();
// kept in sessionStorage (per tab, survives a refresh) so closePopup still finds the pop-up entries after one
const HASHES_KEY = "bubbleNavHashes";
function saveHashes() {
  try {
    sessionStorage.setItem(HASHES_KEY, JSON.stringify([...hashAt]));
  } catch {
    // storage unavailable: closing a pop-up after a refresh falls back to replacing the entry
  }
}
function loadHashes() {
  try {
    const raw = JSON.parse(sessionStorage.getItem(HASHES_KEY) ?? "[]") as unknown;
    if (Array.isArray(raw)) for (const e of raw) if (Array.isArray(e) && typeof e[0] === "number" && typeof e[1] === "string") hashAt.set(e[0], e[1]);
  } catch {
    // unreadable: start empty
  }
}
function syncNav() {
  const idx = stateIdx();
  if (idx !== null) navIdx = idx;
  else {
    tagEntry(navIdx + 1);
    // a new entry cuts off whatever was ahead of it
    for (const k of [...hashAt.keys()]) if (k >= navIdx) hashAt.delete(k);
  }
  hashAt.set(navIdx, currentHash);
  saveHashes();
}

/** Can Back go to the page before this one inside the app? False on a deep link opened fresh. */
export function canGoBack(): boolean {
  return navIdx > 0;
}

/** The address one step back (-1) or ahead (1) in this session, or null when there's none to go to. */
export function hashBeside(step: -1 | 1): string | null {
  return navIdx + step < 0 ? null : (hashAt.get(navIdx + step) ?? null);
}

/** Your last chat, or home when there's none: what "#/" opens. */
export const HOME: Route = { view: "chat", channelId: null, threadId: null };

/**
 * Back: to the page this one belongs to (`up`), when it was opened from there, else to the last chat or
 * home. Never through the pages somebody flipped through on the way here: a computer's screens, one
 * note after another, a detour to the Marketplace. In a chat, home is the list of chats. With nothing
 * to go back to (a deep link), it opens `up`.
 */
export function goBack(up: Route): void {
  const inChat = parseRoute(currentHash).view === "chat";
  const to = href(up);
  for (let i = navIdx - 1; i >= 0; i--) {
    const hash = hashAt.get(i);
    if (hash === undefined) continue;
    const r = parseRoute(hash);
    if (href(r) === to || r.view === "chats" || (r.view === "chat" && (!r.channelId || !inChat))) return void history.go(i - navIdx);
  }
  go(up);
}

/** Exactly one step back, for a page that knows what's there (hashBeside). */
export function stepBack(): void {
  history.back();
}

/** Was the page showing now reached with Back, Forward or a reload, rather than opened? */
let throughHistory = false;
export const cameThroughHistory = (): boolean => throughHistory;

function transition(hash: string, push = false) {
  if (hash === currentHash) return;
  throughHistory = !push && stateIdx() !== null;
  // moving through history: we are wherever the entry says
  const from = navIdx;
  if (!push && stateIdx() !== null) navIdx = stateIdx()!;
  if (!mayLeave(hash)) {
    if (!push && navIdx !== from) {
      // they stay: to where they were, so the page Back was going to is still there next time
      const by = from - navIdx;
      navIdx = from;
      history.go(by);
    } else if (!push) history.replaceState(history.state, "", location.pathname + location.search + currentHash);
    return;
  }
  if (push) location.hash = hash;
  currentHash = location.hash;
  syncNav();
  noteAppHash();
  listeners.forEach((on) => on());
}

function noteAppHash() {
  if (typeof location === "undefined") return;
  if (!isDialogRoute(parseRoute(currentHash))) lastAppHash = currentHash || "#/";
}
if (typeof window !== "undefined") {
  noteAppHash();
  // first entry of this session (a reload keeps its index)
  const idx = stateIdx();
  throughHistory = idx !== null;
  if (idx !== null) {
    navIdx = idx;
    loadHashes();
    // entries ahead of this one may belong to a page that has since gone
    for (const k of [...hashAt.keys()]) if (k > navIdx) hashAt.delete(k);
    // refreshed on a pop-up: the page under it is the nearest earlier entry that isn't one
    if (lastAppHash === null || lastAppHash === undefined) {
      for (let i = navIdx - 1; i >= 0; i--) {
        const h = hashAt.get(i);
        if (h !== undefined && !isDialogRoute(parseRoute(h))) {
          lastAppHash = h || "#/";
          break;
        }
      }
    }
  } else {
    tagEntry(0);
    hashAt.clear();
  }
  hashAt.set(navIdx, currentHash);
  saveHashes();
  const on = () => transition(location.hash);
  window.addEventListener("hashchange", on);
  window.addEventListener("popstate", on);
}
export function appHashBeforeSettings(): string {
  // opened straight from a link: the chat you were last in sits under it (App.tsx picks it)
  return lastAppHash ?? "#/";
}

/** The profile an agent's app was opened over: it stays beside the chat under it, and closing the app lands back on it. Null when it was opened from somewhere else. */
export function profileUnder(): string | null {
  const r = parseRoute(currentHash);
  if (r.view !== "agents" || !isAgentApp(r)) return null;
  for (let i = navIdx - 1; i >= 0; i--) {
    const hash = hashAt.get(i);
    const before = hash === undefined ? null : parseRoute(hash);
    if (hash === undefined || before?.view !== "agents" || before.agentId !== r.agentId) return null;
    if (!isAgentApp(before)) return hash;
  }
  return null;
}

/** Close the pop-up: back to the page under it (pages that care hear SETTINGS_CLOSING first). */
export function closePopup(): void {
  window.dispatchEvent(new Event(SETTINGS_CLOSING));
  const target = profileUnder() ?? appHashBeforeSettings();
  const norm = (h: string) => h || "#/";
  // the nearest earlier entry that isn't a pop-up: when it is the page under this one, pop the pop-up entries off the Back stack
  for (let i = navIdx - 1; i >= 0; i--) {
    const h = hashAt.get(i);
    if (h === undefined || (isDialogRoute(parseRoute(h)) && norm(h) !== norm(target))) continue;
    if (norm(h) === norm(target)) history.go(i - navIdx);
    else replaceHash(target);
    return;
  }
  replaceHash(target);
}

/** Show `hash` in place of the current entry (no new Back step), asking first when something would be lost. */
function replaceHash(hash: string) {
  if (hash === currentHash || !mayLeave(hash)) return;
  history.replaceState(history.state, "", location.pathname + location.search + hash);
  currentHash = location.hash;
  hashAt.set(navIdx, currentHash);
  saveHashes();
  noteAppHash();
  listeners.forEach((on) => on());
}

export function useRoute(): Route {
  const hash = useSyncExternalStore(subscribe, () => currentHash, () => currentHash);
  return useMemo(() => parseRoute(hash), [hash]);
}
