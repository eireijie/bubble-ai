import os from "node:os";
import { friendlyModel, type ModelOption } from "@bubble-ai/core";
import type { CatalogPlace } from "./types.ts";
import { runJsonl } from "./process.ts";

/**
 * Which models Claude Code has, with their versions. Its start-up answer to a program that talks to
 * it (the same one its own SDK asks for) lists them: no message is sent, nothing is billed, and it
 * answers signed out too. How long the list is depends on the sign-in: sometimes every version,
 * sometimes only the newest of each line, so the older ones it takes by name are added.
 */
const ASK = { type: "control_request", request_id: "models", request: { subtype: "initialize" } };
/** none of the person's own settings, hooks or connectors start for a question like this */
const ARGS = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--strict-mcp-config", "--setting-sources", ""];

/** A few words on the newest of each line, and what's said when Claude Code can't be asked. */
const LINES: Record<string, { label: string; description: string; fast?: true }> = {
  fable: { label: "Fable", description: "Most capable, for the hardest work." },
  opus: { label: "Opus", description: "Deep reasoning for complex, multi-step tasks.", fast: true },
  sonnet: { label: "Sonnet", description: "Fast and strong; a great everyday default." },
  haiku: { label: "Haiku", description: "Quickest and cheapest, for simple tasks." },
};
const FAST = { description: "Faster output, higher usage" };

/** Versions Claude Code still takes by their full name (its own list to a signed-in person, 2026-12-23), newest first. */
const KNOWN: { id: string; efforts?: string[]; fast?: true }[] = [
  { id: "claude-fable-5-2", fast: true },
  { id: "claude-fable-5-1" },
  { id: "claude-fable-5" },
  { id: "claude-opus-5-6", fast: true },
  { id: "claude-opus-5-5", fast: true },
  { id: "claude-opus-5", fast: true },
  { id: "claude-opus-4-8", fast: true },
  { id: "claude-opus-4-7" },
  { id: "claude-opus-4-6", efforts: ["low", "medium", "high", "max"] },
  { id: "claude-sonnet-5-6" },
  { id: "claude-sonnet-5-5" },
  { id: "claude-sonnet-5" },
  { id: "claude-haiku-5-5" },
  { id: "claude-haiku-4-5-20251001", efforts: [] },
];

interface Reported {
  value?: unknown;
  resolvedModel?: unknown;
  supportsEffort?: unknown;
  supportedEffortLevels?: unknown;
  supportsFastMode?: unknown;
}

/** "claude-opus-4-8" → the line and its version; a trailing date isn't part of it. */
function lineOf(id: string): { line: string; version: number[] } | null {
  const m = /^claude-([a-z]+)-(\d+(?:-\d{1,2})*)(?:-\d{8})?$/.exec(id.replace(/\[.*\]$/, ""));
  return m ? { line: m[1]!, version: m[2]!.split("-").map(Number) } : null;
}
const newer = (a: number[], b: number[]) => {
  for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  return false;
};
const named = (id: string) => friendlyModel(id.replace(/-\d{8}$/, ""));

/**
 * The list to show from what Claude Code reported: the newest of a line keeps its short name as its
 * id ("opus"), as Claude Code has it, so an agent on it moves along when a newer one comes out; the
 * rest are there by version. `resolved` says which exact model a short name stands for today.
 */
export function claudeModels(reported: unknown): { models: ModelOption[]; default?: string; resolved: Record<string, string> } {
  const list = (Array.isArray(reported) ? reported : []) as Reported[];
  const resolved: Record<string, string> = {};
  const models: ModelOption[] = [];
  let fallback: string | undefined;
  for (const r of list) {
    if (typeof r?.value !== "string" || typeof r.resolvedModel !== "string") continue;
    if (r.value === "default") {
      fallback = r.resolvedModel;
      continue;
    }
    if (Object.values(resolved).includes(r.resolvedModel)) continue;
    resolved[r.value] = r.resolvedModel;
    models.push({
      id: r.value,
      label: named(r.resolvedModel),
      ...(LINES[r.value] ? { description: LINES[r.value]!.description } : {}),
      efforts: r.supportsEffort && Array.isArray(r.supportedEffortLevels) ? r.supportedEffortLevels.filter((e): e is string => typeof e === "string") : [],
      ...(r.supportsFastMode ? { fast: FAST } : {}),
    });
  }
  // it couldn't be asked: each line by its short name, which always means the newest
  if (!models.length) for (const [id, l] of Object.entries(LINES)) models.push({ id, label: l.label, description: l.description, ...(l.fast ? { fast: FAST } : {}) });
  const top = new Map<string, number[]>();
  for (const id of Object.values(resolved)) {
    const v = lineOf(id);
    if (v && (!top.has(v.line) || newer(v.version, top.get(v.line)!))) top.set(v.line, v.version);
  }
  for (const k of KNOWN) {
    const v = lineOf(k.id)!;
    // one newer than what this Claude Code reports needs a newer Claude Code
    if (Object.values(resolved).includes(k.id) || !top.has(v.line) || !newer(top.get(v.line)!, v.version)) continue;
    models.push({ id: k.id, label: named(k.id), ...(k.efforts ? { efforts: k.efforts } : {}), ...(k.fast ? { fast: FAST } : {}) });
  }
  const order = Object.keys(LINES);
  const at = (m: ModelOption) => {
    const v = lineOf(resolved[m.id] ?? m.id);
    return { line: v ? order.indexOf(v.line) : -1, version: v?.version ?? [] };
  };
  const place = new Map(models.map((m, i) => [m, { ...at(m), i }]));
  models.sort((a, b) => {
    const [x, y] = [place.get(a)!, place.get(b)!];
    if (x.line !== y.line) return (x.line < 0 ? 99 : x.line) - (y.line < 0 ? 99 : y.line);
    return newer(x.version, y.version) ? -1 : newer(y.version, x.version) ? 1 : x.i - y.i;
  });
  const usual = fallback && Object.keys(resolved).find((id) => resolved[id] === fallback);
  return { models, ...(usual ? { default: usual } : {}), resolved };
}

/** Ask the Claude Code here, or in a VM (`place`). Whatever goes wrong, there's still a list. */
export async function askClaudeModels(binary: string, place?: CatalogPlace): Promise<ReturnType<typeof claudeModels>> {
  let reported: unknown;
  const heard = (line: unknown) => {
    const models = (line as { response?: { response?: { models?: unknown } } } | null)?.response?.response?.models;
    if (Array.isArray(models)) reported = models;
  };
  try {
    if (place) {
      const quoted = [binary, ...ARGS].map((a) => `'${a}'`).join(" ");
      const out = await place.exec("sh", ["-c", `printf '%s\\n' '${JSON.stringify(ASK)}' | ${quoted}`], { timeout: 20_000 });
      for (const l of out.split("\n")) if (l.startsWith("{")) heard(JSON.parse(l));
    } else await runJsonl(binary, ARGS, { cwd: os.tmpdir(), stdin: JSON.stringify(ASK) + "\n", signal: AbortSignal.timeout(15_000) }, heard);
  } catch {}
  return claudeModels(reported);
}
