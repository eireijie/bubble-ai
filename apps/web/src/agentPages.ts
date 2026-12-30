import { currentHarnessMode, friendlyModel, harnessInfo, harnessLabel, modelNames, runsInVm, type AccessLevel, type Agent, type HarnessCatalog, type HarnessMode, type ModelOption } from "@bubble-ai/core";
import { meantModel, type AgentModels } from "./models.ts";
import type { DeviceInfo } from "./devices.ts";
import type { AgentTab } from "./router.ts";
import { effortName } from "./components/EffortSlider.tsx";

/**
 * An agent's profile (board "A. Three tabs", 2026-12-28): one panel beside the chat. Info is who it is,
 * Setup how it runs, Activity what it did; each thing with more to it is a row that says what it's set to
 * and opens a page. Which address is which, and what the app it runs on really offers it, worked out from
 * what its computer reports (never guessed).
 */

/** The tabs, in order, by the name each shows. */
export const PROFILE_TABS = [
  ["info", "Info"],
  ["setup", "Setup"],
  ["activity", "Activity"],
] as const;
export type ProfileTab = (typeof PROFILE_TABS)[number][0];

/** Each tab's own address. */
export const TAB_ROUTE: Record<ProfileTab, AgentTab> = { info: "overview", setup: "model", activity: "runs" };

/** The pages, by their own address: what each is called at its top, and the tab (or page) it's one step inside. The app itself goes by its own name. */
export const PAGES = {
  instructions: { title: "Instructions", in: "info" },
  soul: { title: "SOUL.md", in: "info" },
  look: { title: "Look and voice", in: "info" },
  wallpaper: { title: "Chat background", in: "look" },
  voice: { title: "Voice", in: "look" },
  access: { title: "Who it answers", in: "info" },
  connect: { title: "Connect another app", in: "info" },
  harness: { title: "Runs on", in: "setup" },
  app: { title: null, in: "harness" },
  computer: { title: "Computer", in: "setup" },
  permissions: { title: "Permissions", in: "setup" },
  apps: { title: "Apps and skills", in: "setup" },
  routines: { title: "Routines", in: "setup" },
  memory: { title: "Memory", in: "setup" },
  library: { title: "Files", in: "activity" },
} as const satisfies Partial<Record<AgentTab, { title: string | null; in: ProfileTab | AgentTab }>>;
export type AgentPage = keyof typeof PAGES;

/** Every other address but its computer's screen, and what has what it shows: a tab, or a page (older ones land on what replaced them). */
const LANDS: Record<Exclude<AgentTab, "screen" | AgentPage>, ProfileTab | AgentPage> = {
  overview: "info",
  settings: "info",
  more: "info",
  remove: "info",
  role: "info",
  notifications: "info",
  model: "setup",
  effort: "setup",
  device: "computer",
  notes: "memory",
  knowledge: "memory",
  skills: "apps",
  watches: "routines",
  background: "routines",
  runs: "activity",
};

export type AgentPlace =
  /** its computer's screen, in the panel's place */
  | { at: "screen" }
  /** a tab, and the page open over it. `removing`: the address that asks whether to remove it */
  | { at: "tab"; tab: ProfileTab; page: AgentPage | null; removing: boolean };

const isPage = (x: string): x is AgentPage => x in PAGES;

/** What a page is one step inside: another page, or a tab. */
export const pageIn = (page: AgentPage): AgentPage | ProfileTab => PAGES[page].in;

/** Where an address lands. */
export function agentPlace(tab: AgentTab | null | undefined): AgentPlace {
  if (tab === "screen") return { at: "screen" };
  const t = tab ?? "overview";
  const to = isPage(t) ? t : LANDS[t];
  if (!isPage(to)) return { at: "tab", tab: to, page: null, removing: t === "remove" };
  let up: AgentPage | ProfileTab = to;
  while (isPage(up)) up = pageIn(up);
  return { at: "tab", tab: up, page: to, removing: false };
}

/** How far in a place is: 0 on a tab, 1 on a page, 2 on a page inside a page. */
export function depthOf(place: AgentPlace): number {
  let n = 0;
  for (let at: AgentPage | ProfileTab | null = place.at === "tab" ? place.page : null; at && isPage(at); at = pageIn(at)) n++;
  return n;
}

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

/** A model by its short name, whatever its list calls it; one that isn't listed is read from its id. */
export function modelWord(info: Pick<AgentModels, "catalog" | "models"> | null | undefined, id: string): string {
  return modelNames(modelList(info)).get(id) ?? friendlyModel(id);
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

/** What runs in place of a mode the device doesn't allow: "can edit files" is the most it gives. */
export function insteadMode(catalog: HarnessCatalog | null | undefined): HarnessMode | undefined {
  const modes = catalog?.modes ?? [];
  return modes.find((m) => m.id === catalog?.defaultMode && m.access === "edit") ?? modes.find((m) => m.access === "edit");
}

/** The Permissions row: the mode it really runs in, so not one its computer hasn't given it. */
export function permissionWord(agent: Parameters<typeof modeBlock>[1], catalog: HarnessCatalog | null | undefined, device: Parameters<typeof modeBlock>[2]): string {
  const access = currentHarnessMode(agent.settings, catalog)?.access ?? agent.settings.access ?? "edit";
  return modeBlock({ access }, agent, device) ? (insteadMode(catalog)?.label ?? ACCESS_LABEL.edit) : modeValue(agent, catalog);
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

// --- small things -----------------------------------------------------------------------------------

/** Its own notes: its folder, without who it is (SOUL.md, About.md). */
export const ownNote = (agentId: string, path: string): boolean => path.startsWith(`agents/${agentId}/`) && !/\/(SOUL|About)\.md$/.test(path);

/** Icons for rows of one list, only when no two of them share one: rows that look alike get none. */
export const distinct = <T,>(icons: T[]): boolean => new Set(icons).size === icons.length;
