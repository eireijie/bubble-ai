import { harnessLabel, providerLabel, type Agent, type ModelConnection, type ModelProvider, type PlanUsage, type PlanUse, type PlanWindow } from "@bubble-ai/core";
import { ESTIMATED_CHECK_TOKENS, ESTIMATED_SORT_TOKENS, startOfDay, type UsageRange } from "./background.ts";
import type { Hub } from "./hub.ts";
import { localAddress } from "./model-connections.ts";

/** Apps on their own sign-in whose AI is known, for its name and logo, and whether they say how much is left after a message. */
const APP_AI: Record<string, ModelProvider> = { "claude-code": "anthropic", codex: "openai", gemini: "google", grok: "xai", vibe: "mistral", cursor: "cursor", droid: "factory" };
const REPORTS = new Set<string>(["claude-code", "codex"]);
/** Ollama runs a model named like this on its own servers, though it's asked at the same local address. */
const ELSEWHERE = /[:-]cloud$/i;

/** The windows as they stand now, the soonest to reset first: one whose reset has passed is empty again. */
export function windowsNow(plan: PlanUsage | null | undefined, at: Date): PlanWindow[] {
  const all = plan?.windows?.length ? plan.windows : plan ? [{ window: plan.window, usedFraction: plan.usedFraction, resetsAt: plan.resetsAt }] : [];
  const hours = (w: PlanWindow) => (/week/i.test(w.window) ? 168 : /^(\d+)-hour/.exec(w.window) ? Number(/^(\d+)/.exec(w.window)![1]) : /^(\d+)-day/.exec(w.window) ? Number(/^(\d+)/.exec(w.window)![1]) * 24 : 1000);
  return all.map((w) => (w.resetsAt && Date.parse(w.resetsAt) <= at.getTime() ? { ...w, usedFraction: 0, resetsAt: null } : w)).sort((a, b) => hours(a) - hours(b));
}

/**
 * Every AI this person's agents run on, for the Usage page: their connections, whoever's asking used
 * them, then the sign-ins apps keep on this person's own devices. A connection that shares a device's
 * sign-in and the runs on that sign-in are one plan, so they're one entry. Someone else's connection
 * or device is never in it.
 */
export function planUse(hub: Hub, workspaceId: string, userId: string, range: UsageRange, at = new Date()): PlanUse[] {
  const { store, models, limits } = hub;
  const tz = store.user(userId)?.timezone || "UTC";
  const from = startOfDay(at, tz, range === "30d" ? -29 : range === "7d" ? -6 : 0).toISOString();
  const rows = store.planRows(workspaceId, from, startOfDay(at, tz, 1).toISOString(), ESTIMATED_CHECK_TOKENS, ESTIMATED_SORT_TOKENS);
  const agents = new Map(store.agents(workspaceId).map((a) => [a.id, a]));
  const mine = models.mine(workspaceId, userId).map((r) => models.view(r, userId, []));

  const out = new Map<string, PlanUse>();
  for (const c of mine) out.set(c.id, ofConnection(c, mine, at));

  /** The entry for an app's own sign-in where this agent runs, or null when that isn't this person's to see. */
  const signIn = (agent: Agent, harness: string): PlanUse | null => {
    // an agent that joins from outside runs on an AI Bubble AI knows nothing about
    if (harness === "custom") return null;
    const node = agent.nodeId ? store.node(agent.nodeId) : null;
    if (node?.ownerId !== userId) return null;
    const provider = APP_AI[harness] ?? null;
    const key = limits.key({ ...agent, harness, settings: { ...agent.settings, connectionId: undefined } });
    const said = limits.reported(workspaceId, key);
    const shared = provider && mine.find((c) => c.sharedWith?.nodeId === node.id && c.provider === provider);
    const known = shared ? out.get(shared.id)! : out.get(key);
    const entry: PlanUse = known ?? { id: key, kind: "plan", provider, harness, name: provider ? providerLabel(provider) : harnessLabel(harness), detail: null, windows: [], reports: REPORTS.has(harness), capturedAt: null, tokens: 0, agents: [] };
    if (!known) {
      const computer = agent.settings.runIn === "computer" && agent.computerId ? store.computer(agent.computerId) : null;
      entry.detail = [planName(said?.plan.planType), `On ${computer?.name ?? node.name}`].filter(Boolean).join(" · ");
      out.set(key, entry);
    }
    // two reports of one plan: the newer one stands
    if (said && (!entry.capturedAt || said.at > entry.capturedAt)) Object.assign(entry, { windows: windowsNow(said.plan, at), capturedAt: said.at });
    return entry;
  };

  // sign-ins in use now show before they've used anything in the range, once they've said how much is left
  for (const a of agents.values()) if (!a.settings.connectionId && limits.reported(workspaceId, limits.key(a))) signIn(a, a.harness);
  for (const r of rows) {
    const agent = agents.get(r.agentId);
    if (!agent || !r.tokens) continue;
    // a run that didn't say what it ran on (it failed, or is from an older version) counts where its agent runs now
    const connection = r.connectionId ?? (r.own ? null : (agent.settings.connectionId ?? null));
    const entry = connection ? out.get(connection) : signIn(agent, r.harness ?? agent.harness);
    if (!entry) continue;
    entry.tokens += r.tokens;
    const used = entry.agents.find((x) => x.agentId === r.agentId);
    if (used) used.tokens += r.tokens;
    else entry.agents.push({ agentId: r.agentId, tokens: r.tokens });
  }

  // a model on their own computer says which one, when every agent on it runs on the same device
  for (const p of out.values()) {
    if (p.kind !== "local") continue;
    const places = new Set([...agents.values()].filter((a) => a.settings.connectionId === p.id).map((a) => a.nodeId && store.node(a.nodeId)?.name));
    const [place] = places;
    if (places.size === 1 && place) p.detail = `On ${place}`;
  }

  const order = { plan: 0, key: 1, local: 2 };
  for (const p of out.values()) p.agents.sort((a, b) => b.tokens - a.tokens);
  return [...out.values()].sort((a, b) => order[a.kind] - order[b.kind] || Number(b.windows.length > 0) - Number(a.windows.length > 0) || b.tokens - a.tokens);
}

function ofConnection(c: ModelConnection, all: ModelConnection[], at: Date): PlanUse {
  // Ollama's own cloud models are asked at this computer's address too, but run on Ollama's plan
  const local = c.provider === "custom" && !!c.address && localAddress(c.address);
  const elsewhere = local && ELSEWHERE.test(c.model ?? "");
  const kind = c.kind === "oauth" || elsewhere ? "plan" : local ? "local" : "key";
  const twins = all.some((o) => o.id !== c.id && o.provider === c.provider);
  return {
    id: c.id,
    kind,
    provider: c.provider,
    harness: null,
    name: c.provider === "custom" || twins ? c.label : providerLabel(c.provider),
    detail: c.kind === "oauth" ? (c.plan ?? "Signed in") : c.keyHint ? `Key ····${c.keyHint}` : c.model && c.model !== c.label ? c.model : null,
    windows: windowsNow(c.usage, at),
    reports: c.kind === "oauth" && (c.provider === "anthropic" || c.provider === "openai"),
    capturedAt: c.usage?.capturedAt ?? null,
    tokens: 0,
    agents: [],
  };
}

/** "max" → "Max" */
const planName = (type?: string) => (type ? type[0].toUpperCase() + type.slice(1) : null);
