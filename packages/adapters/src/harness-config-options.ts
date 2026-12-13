import yaml from "js-yaml";
import type { HarnessOption, HarnessSettingValue } from "@bubble-ai/core";
import { asObject, editJson, editYaml, isPlainJson, parseToml, sameKey, setPath, tomlSet, type TomlDoc } from "./harness-formats.ts";

/**
 * The rest of each harness's own settings that people change in its config file, beyond the model,
 * provider, apps, plugins and skills harness-config.ts already handles: approvals, sandbox, memory,
 * timeouts and the like. Only these keys can be changed from Bubble AI (a value of the type each
 * takes), so nothing that runs a command (hooks, helpers) can be set this way. Dotted ids are paths
 * into the file ("approvals.timeout").
 */

const onOff = (id: string, label: string, description: string, def?: boolean): HarnessOption => ({ id, label, description, type: "bool", ...(def !== undefined ? { default: def } : {}) });
const num = (id: string, label: string, description: string, def?: number): HarnessOption => ({ id, label, description, type: "number", ...(def !== undefined ? { default: def } : {}) });
const pick = (id: string, label: string, description: string, values: [string, string][], def?: string): HarnessOption => ({ id, label, description, type: "enum", choices: values.map(([value, l]) => ({ value, label: l })), ...(def !== undefined ? { default: def } : {}) });

export const CONFIG_OPTIONS: Record<string, HarnessOption[]> = {
  "claude-code": [
    pick("permissions.defaultMode", "Permission mode", "How it starts when you use it yourself", [["manual", "Ask first"], ["acceptEdits", "Accept edits"], ["plan", "Plan"], ["auto", "Auto"], ["dontAsk", "Don't ask"], ["bypassPermissions", "Bypass permissions"]], "manual"),
    pick("effortLevel", "Effort", "How hard it thinks by default", [["low", "Low"], ["medium", "Medium"], ["high", "High"], ["xhigh", "Extra high"], ["max", "Max"]]),
    onOff("alwaysThinkingEnabled", "Always think", "Think before every answer", false),
    pick("outputStyle", "Output style", "How it writes its answers", [["default", "Default"], ["Explanatory", "Explanatory"], ["Learning", "Learning"]], "default"),
    onOff("autoCompactEnabled", "Auto-compact", "Shrink the conversation when it gets full", true),
    onOff("includeCoAuthoredBy", "Co-author commits", "Add Claude as co-author on commits", true),
    num("cleanupPeriodDays", "Keep chats for (days)", "How long it keeps old conversations", 30),
  ],
  codex: [
    pick("approval_policy", "Approvals", "When it stops to ask you", [["untrusted", "Ask for anything risky"], ["on-request", "When it decides to"], ["never", "Never"]], "on-request"),
    pick("sandbox_mode", "Sandbox", "What its commands may touch", [["read-only", "Read only"], ["workspace-write", "Working folder"], ["danger-full-access", "Everything"]], "read-only"),
    pick("model_verbosity", "Answer length", "How much it writes", [["low", "Short"], ["medium", "Medium"], ["high", "Long"]]),
    pick("model_reasoning_summary", "Reasoning summary", "How much of its thinking it sums up", [["auto", "Auto"], ["concise", "Concise"], ["detailed", "Detailed"], ["none", "None"]], "auto"),
    pick("web_search", "Web search", "Whether it searches the web, and how fresh", [["disabled", "Off"], ["cached", "Cached"], ["indexed", "Indexed"], ["live", "Live"]]),
    onOff("sandbox_workspace_write.network_access", "Network in sandbox", "Let commands reach the internet in the working-folder sandbox", false),
    onOff("hide_agent_reasoning", "Hide reasoning", "Leave its thinking out of what it shows", false),
    pick("shell_environment_policy.inherit", "Command environment", "Which environment variables its commands get", [["all", "All"], ["core", "Core only"], ["none", "None"]], "all"),
  ],
  hermes: [
    pick("agent.reasoning_effort", "Effort", "How hard it thinks", [["none", "None"], ["minimal", "Minimal"], ["low", "Low"], ["medium", "Medium"], ["high", "High"], ["xhigh", "Extra high"]]),
    num("agent.max_turns", "Max steps", "Most tool steps in one answer", 500),
    num("approvals.timeout", "Approval wait (seconds)", "How long it waits for a yes", 300),
    num("terminal.timeout", "Command timeout (seconds)", "How long a command may run", 180),
    onOff("checkpoints.enabled", "Checkpoints", "Snapshot files before it changes them", false),
    onOff("compression.enabled", "Auto-compress", "Shrink long conversations", true),
    num("compression.threshold", "Compress at", "How full (0 to 1) before it shrinks", 0.5),
    onOff("memory.memory_enabled", "Memory", "Remember things between conversations", true),
    onOff("memory.user_profile_enabled", "Profile of you", "Keep notes about you", true),
    onOff("memory.write_approval", "Ask before remembering", "Ask before saving a memory", false),
    onOff("skills.write_approval", "Ask before learning skills", "Ask before saving a skill", false),
    num("delegation.max_concurrent_children", "Helpers at once", "Most sub-agents running together", 3),
    onOff("delegation.subagent_auto_approve", "Helpers skip approvals", "Let its sub-agents act without asking", false),
    onOff("display.show_reasoning", "Show reasoning", "Show its thinking", true),
    onOff("security.redact_secrets", "Hide secrets", "Hide keys and passwords in its output", true),
    onOff("security.allow_private_urls", "Local network", "Let it open addresses on your own network", false),
    onOff("privacy.redact_pii", "Hide personal details", "Hide personal data in what it sends", false),
    onOff("browser.headed", "Visible browser", "Show the browser it uses", false),
  ],
  gemini: [
    pick("general.defaultApprovalMode", "Approval mode", "How it starts when you use it yourself", [["default", "Ask first"], ["auto_edit", "Auto edit"], ["plan", "Plan"]], "default"),
    onOff("general.checkpointing.enabled", "Checkpoints", "Save a checkpoint before it changes files", false),
    num("general.maxAttempts", "Retries", "How many times it retries the model", 10),
    num("model.maxSessionTurns", "Max turns", "Most turns in one conversation (-1: no limit)", -1),
    num("model.compressionThreshold", "Compress at", "How full (0 to 1) before it shrinks", 0.5),
    onOff("model.disableLoopDetection", "No loop detection", "Don't stop it when it seems stuck in a loop", false),
    pick("ui.inlineThinkingMode", "Show thinking", "Show its thinking as it works", [["off", "Off"], ["full", "Full"]], "off"),
    onOff("security.disableYoloMode", "Forbid YOLO", "Never let it skip approvals", false),
    onOff("general.enableAutoUpdate", "Auto-update", "Update itself", true),
  ],
};

/** Each harness's config format, by the file's name. */
const formatOf = (file: string): "json" | "toml" | "yaml" | null => (/\.json$/.test(file) ? "json" : /\.toml$/.test(file) ? "toml" : /\.ya?ml$/.test(file) ? "yaml" : null);

const keyPath = (id: string) => id.split(".");

/** What the file has for each of the harness's CONFIG_OPTIONS (null: not set there). */
export function readConfigOptions(harness: string, file: string, text: string): (HarnessOption & { value: HarnessSettingValue | null })[] | undefined {
  const options = CONFIG_OPTIONS[harness];
  const format = formatOf(file);
  if (!options || !format) return undefined;
  let get: (id: string) => unknown;
  if (format === "toml") {
    const doc = parseToml(text);
    get = (id) => {
      const p = keyPath(id);
      return doc.entries.find((e) => sameKey(e.table, p.slice(0, -1)) && e.key === p.at(-1) && e.arrayIndex === 0)?.value;
    };
  } else {
    const root = asObject(text.trim() ? (format === "json" ? JSON.parse(text) : yaml.load(text)) : {});
    get = (id) => keyPath(id).reduce<unknown>((o, k) => (o && typeof o === "object" && !Array.isArray(o) ? (o as Record<string, unknown>)[k] : undefined), root);
  }
  return options.map((o) => {
    const v = get(o.id);
    return { ...o, value: typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? v : null };
  });
}

/** Why `value` can't go in `opt`, or null. */
function problem(opt: HarnessOption, value: HarnessSettingValue): string | null {
  if (opt.type === "bool") return typeof value === "boolean" ? null : `${opt.label} is on or off`;
  if (opt.type === "number") return typeof value === "number" && Number.isFinite(value) ? null : `${opt.label} takes a number`;
  if (opt.type === "enum") return opt.choices?.some((c) => c.value === value) ? null : `${opt.label} is one of ${(opt.choices ?? []).map((c) => c.value).join(", ")}`;
  return typeof value === "string" ? null : `${opt.label} takes text`;
}

/** The checks a change must pass before anything is written: a setting this harness has here, and a value it takes. */
export function checkConfigSets(harness: string, sets: { key: string; value: HarnessSettingValue }[]): void {
  for (const s of sets) {
    const opt = CONFIG_OPTIONS[harness]?.find((o) => o.id === s.key);
    if (!opt) throw new Error(`Bubble AI can't change ${harness}'s "${s.key}"`);
    const why = problem(opt, s.value);
    if (why) throw new Error(why);
  }
}

/**
 * Write `sets` into the config text, changing only those lines (JSON is rewritten with its indent
 * kept). Each format checks the result reads back as the old file plus exactly these values.
 */
export function applyConfigSets(file: string, text: string, sets: { key: string; value: HarnessSettingValue }[]): string {
  if (!sets.length) return text;
  const name = file.split(/[\\/]/).pop() ?? file;
  const format = formatOf(file);
  if (format === "json") {
    if (!isPlainJson(text)) throw new Error(`${name} has comments in it, so Bubble AI leaves it as it is; change it on the device`);
    return editJson(text, name, (o) => {
      for (const s of sets) setPath(o, keyPath(s.key), s.value);
    });
  }
  if (format === "yaml") return editYaml(text, name, sets.map((s) => ({ path: keyPath(s.key), value: s.value })), (t) => (t.trim() ? yaml.load(t) : {}));
  if (format === "toml") {
    let out = text;
    for (const s of sets) {
      const p = keyPath(s.key);
      out = tomlSet(out, p.slice(0, -1), p.at(-1)!, s.value);
    }
    const changed = new Set(sets.map((s) => s.key));
    const rest = (d: TomlDoc) => d.entries.filter((e) => !(e.arrayIndex === 0 && changed.has([...e.table, e.key].join(".")))).map((e) => `${e.table.join("\0")}\0${e.key}\0${e.raw}`);
    const a = rest(parseToml(text));
    const after = parseToml(out);
    const b = rest(after);
    const landed = sets.every((s) => after.entries.some((e) => e.arrayIndex === 0 && [...e.table, e.key].join(".") === s.key && e.value === s.value));
    if (a.length !== b.length || a.some((x, i) => x !== b[i]) || !landed) throw new Error(`the change didn't come out as expected, so ${name} was left as it was`);
    return out;
  }
  throw new Error(`Bubble AI can't change ${name}`);
}
