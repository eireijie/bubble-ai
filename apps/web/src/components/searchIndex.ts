import { Activity, Bell, BookOpen, Brain, Folder, LifeBuoy, ListChecks, ListTodo, Monitor, Settings, SlidersHorizontal, SquareTerminal, Store, type LucideIcon, LayoutTemplate } from "lucide-react";
import { BubbleIcon } from "./icons.tsx";
import { FEATURE_INFO, FEATURE_KEYS, type FeatureKey } from "@bubble-ai/core";
import type { Route, SettingsPage } from "../router.ts";
import { useStore } from "../store.ts";
import { FIVE, FIVE_LABEL, FIVE_OLD_LABEL, FIVE_ROUTE, ROWS, inDesktopApp, rowTarget, type Five } from "../views/settings/map.ts";

/**
 * What search (⌘K) can find besides agents, teams, messages and notes: every place in the app,
 * by its name and by the plain words a person would type for it. Search is the way to anything
 * that left the screen, so a page that loses its button gets a row here.
 */

/** Open search from anywhere: the sidebar's Search button, the phone's search field. `text` starts it with something typed. */
export function openSearch(text = ""): void {
  useStore.setState({ paletteSeed: text });
  useStore.getState().setPalette(true);
}

export interface Place {
  key: string;
  label: string;
  /** other words that find it ("password" finds Security) */
  words: string;
  /** a name it had, or people use for it: it ranks like the label ("memory" is the Vault) */
  aka?: string;
  icon: LucideIcon;
  to: Route;
  /** where it lives, shown on the right ("Settings") */
  where?: string;
  noGuests?: boolean;
  /** only while this Marketplace item is added */
  feature?: FeatureKey;
  /** only in the desktop app: this computer's own switches */
  desktop?: boolean;
}

/** A place in Settings: one of its five pages (by the route that opens it), or one row. */
const settings = (to: { page: SettingsPage; item?: string }, label: string, words: string, more: Pick<Place, "noGuests" | "feature" | "desktop"> = {}): Place => ({ key: `settings:${to.page}${to.item ? `/${to.item}` : ""}`, label, words, icon: SlidersHorizontal, to: { view: "settings", ...to }, where: "Settings", ...more });

const PAGE_WORDS: Record<Five, string> = { you: "profile account me preferences look notifications", agents: "agent settings permissions defaults passwords", computers: "devices settings phone", privacy: "security data memory backup", about: "version updates", learn: "tour show me around guide getting started finish setup" };

/** Settings' five pages, then every row on them by its name (settings/map.ts), so search reaches a setting wherever it sits. */
const SETTINGS_PLACES: Place[] = [
  // a page is also found by what it was called before (FIVE_OLD_LABEL)
  ...FIVE.map((p) => settings({ page: FIVE_ROUTE[p] }, FIVE_LABEL[p], [PAGE_WORDS[p], FIVE_OLD_LABEL[p]].filter(Boolean).join(" "), { noGuests: p === "agents" || p === "computers" })),
  // a row that is a screen of its own (Passwords) is found under Settings and opens that screen
  ...ROWS.map((r) => ({ ...settings(rowTarget(r), r.label, r.words, { noGuests: r.noGuests, feature: r.feature, desktop: r.desktop }), ...(r.opens ? { to: { view: r.opens, itemId: null } as Route } : {}), ...(r.away === "explore" ? { where: undefined } : {}) })),
];

/** Each Marketplace item that was a mod (Apple, Storage, Tasks board…), by its name and words: its page in the Marketplace. Code has its own place. */
const ITEM_PLACES: Place[] = FEATURE_KEYS.filter((k) => k !== "code").map((k) => ({ key: `item:${k}`, label: FEATURE_INFO[k].name, words: `${FEATURE_INFO[k].words} ${k === "apple" ? "imessage sms texts messages contacts calendar reminders location iphone mac" : ""}`.trim(), icon: Store, to: { view: "marketplace", app: `m:${k}` }, where: "Marketplace", noGuests: true }));

/** In the order they show. Settings' pages and rows carry the names Settings gives them. */
export const PLACES: Place[] = [
  { key: "computers", label: "Computers", words: "screens screen vm devices machines desktop watch take over control", icon: Monitor, to: { view: "computers", computerId: null }, noGuests: true },
  { key: "add", label: "Marketplace", words: "connect apps and skills store shop connectors connected integrations install gmail slack mcp", icon: Store, to: { view: "marketplace" } },
  { key: "memory", label: "Vault", aka: "Memory", words: "notes vault knows remember knowledge", icon: BookOpen, to: { view: "vault", path: null } },
  { key: "files", label: "Files", words: "documents docs folder pdf upload drive shared", icon: Folder, to: { view: "files", path: null } },
  { key: "activity", label: "Activity", words: "everything going on now", icon: Activity, to: { view: "activity" }, noGuests: true },
  { key: "needs", label: "Needs you", words: "inbox approvals waiting your turn dashboard", icon: Bell, to: { view: "dashboard" }, noGuests: true },
  { key: "working", label: "Working now", words: "running sessions stop busy active helpers subagents", icon: Activity, to: { view: "working" }, noGuests: true },
  { key: "tasks", label: "Tasks", words: "work board todo to do", icon: ListTodo, to: { view: "tasks" }, noGuests: true },
  { key: "code", label: "Code", words: "terminal terminals shell coding", icon: SquareTerminal, to: { view: "code" }, feature: "code", noGuests: true },
  ...ITEM_PLACES,
  { key: "help", label: "Help and fixes", words: "help support guide stuck not answering report a problem bug see the welcome again intro", icon: LifeBuoy, to: { view: "help" } },
  { key: "agents", label: "Agents", words: "all agents manage list every agent", icon: BubbleIcon as unknown as LucideIcon, to: { view: "agents", agentId: null } },
  { key: "templates", label: "Agent templates", words: "new agent start from template assistant coding research business", icon: LayoutTemplate, to: { view: "marketplace", section: "agents" }, noGuests: true },
  { key: "about", label: "About you", words: "profile what agents remember me", icon: Brain, to: { view: "about" } },
  { key: "setup", label: "Setup", words: "finish checklist get started turned on undo welcome", icon: ListChecks, to: { view: "here" }, noGuests: true },
  { key: "settings", label: "Settings", aka: "Profile", words: "preferences options account you me", icon: Settings, to: { view: "settings" } },
  ...SETTINGS_PLACES,
];

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/**
 * How well what was typed finds something, by whole words and their beginnings ("pass" finds
 * "password", "art" does not find "start"): 3 its name starts with it, 2 every word typed starts
 * a word of its name, 1 the other words were needed, 0 no match.
 */
export function wordMatch(typed: string, label: string, words = ""): 0 | 1 | 2 | 3 {
  const q = norm(typed);
  if (!q) return 0;
  const name = norm(label);
  if (name.startsWith(q)) return 3;
  const tokens = q.split(" ");
  const nameWords = name.split(" ");
  const starts = (list: string[], t: string) => list.some((w) => w.startsWith(t));
  if (tokens.every((t) => starts(nameWords, t))) return 2;
  const all = [...nameWords, ...norm(words).split(" ")];
  return tokens.every((t) => starts(all, t)) ? 1 : 0;
}

/** The rows that match, best first; rows that match equally keep their order. */
export function findByWords<T extends { label: string; words?: string; aka?: string }>(typed: string, rows: T[]): T[] {
  return rows
    .map((row, i) => ({ row, i, score: Math.max(wordMatch(typed, row.label, row.words), row.aka ? wordMatch(typed, row.aka) : 0) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .map((x) => x.row);
}

/** The places this person can open: guests and items not added leave some out. */
export function placesFor(guest: boolean, features: Partial<Record<FeatureKey, boolean>>): Place[] {
  return PLACES.filter((p) => !(guest && p.noGuests) && (!p.feature || !!features[p.feature]) && (!p.desktop || inDesktopApp()));
}
