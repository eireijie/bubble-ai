import { currentHarnessMode, friendlyModel, harnessInfo, harnessLabel, runsInVm, type AccessLevel, type Agent, type AgentWatching, type HarnessCatalog, type HarnessMode, type ModelOption } from "@bubble-ai/core";
import { meantModel, type AgentModels } from "./models.ts";
import type { DeviceInfo } from "./devices.ts";
import type { AgentTab } from "./router.ts";
import { effortName, prettyModel } from "./components/EffortSlider.tsx";

/**
 * An agent's pages (boards Profile and Settings, 2026-12-23): its profile beside the chat, and its
 * settings, a pop-up with six places and the app it runs on. Which address is which, and what the
 * app it runs on really offers it, worked out from what its computer reports (never guessed).
 */

/** The places down the left of an agent's settings, by the address each one has. */
export const SECTIONS = ["settings", "model", "permissions", "knowledge", "computer", "notifications", "harness"] as const satisfies readonly AgentTab[];
export type AgentSection = (typeof SECTIONS)[number];

/** Pages one step inside a place, and the two that hang off the "…" by its name (null). */
const PAGE_OF: Partial<Record<AgentTab, AgentSection | null>> = {
  look: "settings",
  wallpaper: "settings",
  instructions: "settings",
  soul: "settings",
  voice: "settings",
  app: "model",
  access: "permissions",
  notes: "knowledge",
  library: "knowledge",
  apps: "knowledge",
  routines: "knowledge",
  watches: "knowledge",
  connect: null,
  runs: null,
};
/** Older addresses, and the place or page that has what they showed. */
const MOVED: Partial<Record<AgentTab, AgentTab>> = { role: "settings", effort: "model", device: "computer", background: "notifications", memory: "notes", skills: "apps" };

export type AgentPlace =
  /** the profile, or its computer's screen: beside the chat */
  | { at: "profile" }
  | { at: "screen" }
  /** the list of places: the first page of its settings on phones */
  | { at: "list"; removing: boolean }
  /** a place in its settings (null: off the "…"), and the page open in it */
  | { at: "settings"; section: AgentSection | null; page: AgentTab | null };

/** Where an address lands. `off`: pages for something that isn't added land on their place. */
export function agentPlace(tab: AgentTab | null | undefined, off: readonly AgentTab[] = []): AgentPlace {
  if (!tab || tab === "overview") return { at: "profile" };
  if (tab === "screen") return { at: "screen" };
  if (tab === "more" || tab === "remove") return { at: "list", removing: tab === "remove" };
  const t = MOVED[tab] ?? tab;
  const section = SECTIONS.find((s) => s === t);
  if (section) return { at: "settings", section, page: null };
  const parent = PAGE_OF[t] ?? null;
  return { at: "settings", section: parent, page: off.includes(t) ? null : t };
}

/** What a page is called over its content. A place's own name is on its row (AgentSettings NAV). */
export const PAGE_TITLE: Partial<Record<AgentTab, string>> = {
  look: "Bubble",
  wallpaper: "Chat background",
  instructions: "Instructions",
  soul: "SOUL.md",
  voice: "Voice",
  access: "Who it answers",
  notes: "Memory",
  library: "Files",
  apps: "Apps and skills",
  routines: "Routines",
  watches: "Watching",
  connect: "Connect another app",
  runs: "Recent work",
};

// --- the app it runs on ---------------------------------------------------------------------------

/** It joins from outside (Grok, your own agent): its model and settings are set there, not here. */
export const fromOutside = (harness: string): boolean => !harness.startsWith("acp:") && (harnessInfo(harness)?.protocol ?? "mcp") === "mcp";

/** Its AI runs inside its own computer (a VM), not straight on the device. */
export const inOwnComputer = (agent: Pick<Agent, "harness" | "computerId" | "settings">): boolean => runsInVm(agent.harness) && agent.settings.runIn === "computer" && !!agent.computerId;

/** Someone else's own device it runs straight on: only they can change it (the hub says no to anyone else). */
export function heldBy(agent: Pick<Agent, "harness" | "computerId" | "settings">, device: Pick<DeviceInfo, "mine" | "shared" | "ownerId" | "ownerName"> | undefined): string | null {
  if (!device || device.mine || device.shared || !device.ownerId || inOwnComputer(agent)) return null;
  return device.ownerName ?? "Its owner";
}

/** The models it can pick: its connection's when it runs on one, else the app's own. */
export function modelList(info: Pick<AgentModels, "catalog" | "models"> | null | undefined): ModelOption[] {
  const own = info?.catalog?.models ?? [];
  if (!info?.models) return own;
  // a connection doesn't say which of its models have a fast tier; the app does
  return info.models.map((m) => {
    const fast = own.find((o) => o.id === m.id)?.fast;
    return fast ? { ...m, fast } : m;
  });
}

/** What a model offers here: with none picked, the app's own default model when it says which that is. */
export function offered(info: Pick<AgentModels, "catalog" | "models"> | null | undefined, id: string | null): { model: ModelOption | undefined; efforts: string[]; effort: string | null } {
  const catalog = info?.catalog;
  const list = modelList(info);
  // "opus" is the newest Opus, when the list names the versions
  const want = id || catalog?.defaultModel;
  const model = list.find((m) => m.id === want) ?? (want ? list.find((m) => m.id === meantModel("claude-code", list, want)) : undefined);
  const efforts = model?.efforts ?? catalog?.efforts ?? [];
  // the device's configured effort wins over the model's own default, as in Codex
  return { model, efforts, effort: [catalog?.defaultEffort, model?.defaultEffort].find((e) => e && efforts.includes(e)) ?? null };
}

/** "Extra" for xhigh: the switch has room for a word. */
export const effortWord = (e: string) => (e === "xhigh" ? "Extra" : effortName(e));

/** The most effort levels a 440px panel shows side by side. */
export const EFFORTS_IN_PANEL = 5;

/** A model by name: as its list calls it, else read from its id. */
export function modelWord(info: Pick<AgentModels, "catalog" | "models"> | null | undefined, id: string): string {
  const m = modelList(info).find((x) => x.id === id);
  // Hermes says whose each model is before the name ("OpenAI Codex · gpt-6-luna")
  return m ? prettyModel(m.label) : friendlyModel(id);
}

/** The model row: what it thinks with, "Automatic" when that's the app's pick and it doesn't say which. */
export function modelValue(agent: Pick<Agent, "model" | "harness">, info: Pick<AgentModels, "catalog" | "models"> | null | undefined): string {
  if (fromOutside(agent.harness)) return `Set in ${harnessLabel(agent.harness)}`;
  if (agent.model) return modelWord(info, meantModel(agent.harness, modelList(info), agent.model));
  return info?.catalog?.defaultModel ? modelWord(info, info.catalog.defaultModel) : "Automatic";
}

// Claude Code's models have no list of their own to ask: these are Bubble AI's few words for each
const CLAUDE_WORDS: Record<string, string> = { fable: "Hardest work", opus: "Deep reasoning", sonnet: "Everyday", haiku: "Quick and cheap" };
/** A few words on a model: the app's own, without the full stop. */
export const modelWords = (harness: string, m: Pick<ModelOption, "id" | "description">): string =>
  (harness === "claude-code" && CLAUDE_WORDS[/^(?:claude-)?(fable|opus|sonnet|haiku)\b/.exec(m.id)?.[1] ?? ""]) || (m.description ?? "").replace(/\.\s*$/, "");

/** What its faster tier costs, in the app's words when it has a number. */
export function fastWords(fast: NonNullable<ModelOption["fast"]>): string {
  return fast.description && /\d/.test(fast.description) ? fast.description.charAt(0).toUpperCase() + fast.description.slice(1) : "Quicker answers, more usage";
}

// --- permissions ------------------------------------------------------------------------------------

export const ACCESS_LABEL: Record<AccessLevel, string> = { "read-only": "Read only", edit: "Can edit files", full: "Full access" };
/** The order the adapters cap a mode by (RANK in packages/adapters). */
const RANK: Record<AccessLevel, number> = { "read-only": 0, edit: 1, full: 2 };

/** Why a mode can't be used where the agent runs, or null: the device turns "full access" on itself, and runs it at "can edit files" until then. */
export function modeBlock(mode: Pick<HarnessMode, "access">, agent: Pick<Agent, "harness" | "computerId" | "settings"> & { id?: string }, device: Pick<DeviceInfo, "name" | "capabilities"> | undefined): string | null {
  const caps = device?.capabilities;
  const most: AccessLevel = caps?.fullAccess === false && !caps.fullAccessAgents?.some((g) => g.agentId === agent.id && g.until === "off") && !inOwnComputer(agent) ? "edit" : "full";
  return RANK[mode.access] <= RANK[most] ? null : `Full access is off on ${device!.name}`;
}

/** What it really works with: full access its computer hasn't given is "can edit files". */
export function runsWith(access: AccessLevel, agent: Parameters<typeof modeBlock>[1], device: Parameters<typeof modeBlock>[2]): AccessLevel {
  return modeBlock({ access }, agent, device) ? "edit" : access;
}

/** The mode it runs in, by the app's own name; its access level when the app has no modes (or hasn't said). */
export function modeValue(agent: Pick<Agent, "settings">, catalog: HarnessCatalog | null | undefined): string {
  return currentHarnessMode(agent.settings, catalog)?.label ?? ACCESS_LABEL[agent.settings.access ?? "edit"];
}

/** Where an agent's files are: the shared computer, its own, or a device's folder. */
export interface AccessPlace {
  /** the device its AI runs on */
  device?: string;
  /** the computer it works on: the shared one, its own, or none (it works in a folder on the device) */
  computer: "shared" | "own" | null;
  handle: string;
}

/** The files it can change, in a few words, and where that is. `edit` is the app's own sandbox: its folder. */
export function fileReach(access: AccessLevel, p: AccessPlace): { value: string; where?: string } {
  if (!p.device) return { value: "None yet" };
  if (access === "read-only") return { value: "Only reads" };
  if (access === "full") return { value: p.computer === "own" ? "Any file there" : `Any file on ${p.device}` };
  if (p.computer === "own") return { value: "Its computer's files", where: "~/files" };
  return { value: "Its own folder", where: p.computer === "shared" ? `~/files/${p.handle} on the shared computer` : `~/.bubble-ai/agents/${p.handle} on ${p.device}` };
}

// --- values -----------------------------------------------------------------------------------------

export const count = (n: number | null | undefined, one: string, many = `${one}s`): string | undefined => (n ? `${n} ${n === 1 ? one : many}` : undefined);

/** Its own notes: its folder, without who it is (SOUL.md, About.md). */
export const ownNote = (agentId: string, path: string): boolean => path.startsWith(`agents/${agentId}/`) && !/\/(SOUL|About)\.md$/.test(path);

/** "2 apps": the ones it keeps an eye on now. */
export const watchingCount = (w: AgentWatching | null): string | undefined => count(new Set((w?.watching ?? []).filter((x) => !x.paused).map((x) => x.app)).size, "app");

/** Icons for rows of one list, only when no two of them share one: rows that look alike get none. */
export const distinct = <T,>(icons: T[]): boolean => new Set(icons).size === icons.length;
