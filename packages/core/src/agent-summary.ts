import { harnessLabel } from "./harnesses.ts";

export interface AgentAiSummary {
  /** the AI app's label ("Claude Code") */
  app: string;
  /** a friendly model name, or "Default model" */
  model: string;
  /** device name (+ " · " computer name), or "Not placed yet" */
  where: string;
  /** "Claude Code · Sonnet 5.5 · Mac mini" */
  line: string;
}

/** A readable name for a model id: "claude-sonnet-5-5" -> "Sonnet 5.5", "gpt-6.1-sol" -> "GPT 6.1 Sol". */
export function friendlyModel(id: string, known?: { id: string; label: string }[]): string {
  const hit = known?.find((m) => m.id === id);
  if (hit?.label) return hit.label;
  const parts = id.replace(/^claude-/, "").split("-").filter(Boolean);
  const out: string[] = [];
  for (const p of parts) {
    if (/^\d+$/.test(p) && out.length && /^\d+(\.\d+)*$/.test(out[out.length - 1])) out[out.length - 1] += `.${p}`;
    else if (/^[0-9.]+$/.test(p)) out.push(p);
    else out.push(p.toLowerCase() === "gpt" ? "GPT" : p[0]!.toUpperCase() + p.slice(1));
  }
  return out.join(" ") || id;
}

/** One line for an agent's AI: app, model and where it runs. */
export function agentAiSummary(
  agent: { harness: string; model?: string | null; nodeId?: string | null; computerId?: string | null },
  ctx: { devices?: { id: string; name: string; effectiveKind?: string }[]; computers?: { id: string; name: string }[]; models?: { id: string; label: string }[] } = {},
): AgentAiSummary {
  const app = harnessLabel(agent.harness);
  const model = agent.model ? friendlyModel(agent.model, ctx.models) : "Default model";
  const device = agent.nodeId ? ctx.devices?.find((d) => d.id === agent.nodeId)?.name : undefined;
  const computer = agent.computerId ? ctx.computers?.find((c) => c.id === agent.computerId)?.name : undefined;
  const where = device ? (computer ? `${device} · ${computer}` : device) : (computer ?? "Not placed yet");
  return { app, model, where, line: [app, model, where].join(" · ") };
}
