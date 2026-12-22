import { z } from "zod";

/**
 * A harness's own settings on a device (its model, provider, MCP servers, plugins and skills), read
 * from the harness's config file by the device and changed from Bubble AI: Settings → Harnesses, or an
 * agent asked in chat. Only the device's owner changes them; the device writes the file itself.
 */

/** Harnesses whose config Bubble AI can read and change. */
export const SETTINGS_HARNESSES = ["hermes", "claude-code", "codex", "gemini", "qwen", "opencode", "goose", "kimi", "cursor", "openclaw", "pi", "copilot", "droid", "vibe"] as const;

/** Model and provider names go into config files as they are, so nothing that could break out of a value. */
export const SETTING_NAME = z.string().min(1).max(200).regex(/^[\w.:/@+-]+$/, "letters, digits and . : / @ + - _ only");

export const HarnessSettingItem = z.object({
  id: z.string().max(300),
  name: z.string().max(200),
  description: z.string().max(300).optional(),
  enabled: z.boolean(),
  /** false when the harness has no off switch for it in its config */
  canToggle: z.boolean(),
  /** an app (MCP server): what it runs or where it connects */
  detail: z.string().max(500).optional(),
});
export type HarnessSettingItem = z.infer<typeof HarnessSettingItem>;

/** One login of a harness on a device; each has its own config folder there, and agents pick one. */
export const HarnessAccount = z.object({
  id: z.string().max(64),
  label: z.string().max(80),
  /** the harness's own folder (~/.codex, ~/.claude, ~/.hermes): the account people had before Bubble AI */
  isDefault: z.boolean(),
  /** null when the device can't tell */
  signedIn: z.boolean().nullable(),
  /** who it's signed in as, when the harness says (an email or plan name) */
  who: z.string().max(200).optional(),
});
export type HarnessAccount = z.infer<typeof HarnessAccount>;

/** Account ids people pick: lower case, digits and dashes (they name folders on the device). */
export const ACCOUNT_ID = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);

/** One of a harness's own settings (types.ts HarnessOption), as devices report it. */
export const HarnessOptionSchema = z.object({
  id: z.string().max(120),
  label: z.string().max(120),
  description: z.string().max(300).optional(),
  type: z.enum(["bool", "enum", "string", "number"]),
  choices: z.array(z.object({ value: z.string().max(200), label: z.string().max(120).optional() })).max(100).optional(),
  default: z.union([z.string().max(500), z.number(), z.boolean()]).optional(),
});

export const HarnessSettings = z.object({
  harness: z.string().max(60),
  /** which account these settings are for */
  account: z.string().max(64).default("default"),
  accounts: z.array(HarnessAccount).max(50).default([]),
  /** its logins live in its folder, so it can have more than one account here */
  multiAccount: z.boolean().default(false),
  /** agents on this device using each account (agent id → account id); the device keeps this */
  agentAccounts: z.record(z.string().max(64)).default({}),
  /** the file Bubble AI reads and changes */
  configPath: z.string().max(1000),
  model: z.string().max(200).nullable(),
  provider: z.string().max(200).nullable(),
  /** providers to pick from (signed in ones first); null when the harness has no provider setting */
  providers: z.array(z.object({ id: z.string().max(200), signedIn: z.boolean() })).max(100).nullable(),
  /** MCP servers set up in the harness itself */
  apps: z.array(HarnessSettingItem).max(200),
  plugins: z.array(HarnessSettingItem).max(500),
  skills: z.array(HarnessSettingItem).max(500),
  /** what's shown but changed only on the device: the model, the provider, or the whole file (it has comments) */
  fixed: z.array(z.enum(["model", "provider", "file"])).optional(),
  /** models the config itself lists to pick from (Kimi's [models.*]) */
  modelChoices: z.array(z.string().max(200)).max(200).optional(),
  /**
   * The reasoning effort it thinks with by default ("low", "medium", "high"…), null when unset. Only
   * there for harnesses whose config has one Bubble AI can change (Codex); absent for the rest.
   */
  effort: z.string().max(40).nullable().optional(),
  /**
   * The rest of its settings Bubble AI can change in its config file (approvals, sandbox, memory,
   * timeouts…), each with what the file has now (null: not in the file, so the harness's default).
   */
  config: z.array(HarnessOptionSchema.extend({ value: z.union([z.string().max(500), z.number(), z.boolean()]).nullable() })).max(100).optional(),
  /** the config couldn't be read (shown instead of the settings) */
  error: z.string().max(1000).optional(),
});
export type HarnessSettings = z.infer<typeof HarnessSettings>;

export const HarnessSettingsChange = z.discriminatedUnion("op", [
  z.object({ op: z.literal("model"), model: SETTING_NAME }),
  z.object({ op: z.literal("provider"), provider: SETTING_NAME }),
  z.object({ op: z.literal("toggle"), kind: z.enum(["app", "plugin", "skill"]), id: z.string().min(1).max(300), enabled: z.boolean() }),
  z.object({ op: z.literal("effort"), effort: z.string().regex(/^[a-z]{2,16}$/, "a level like low, medium or high") }),
  /** one of the settings in HarnessSettings.config, by its id; the device checks the value fits */
  z.object({ op: z.literal("set"), key: z.string().regex(/^[A-Za-z_][\w.-]{0,119}$/), value: z.union([z.string().max(500).regex(/^[^\u0000-\u001f\u007f]*$/), z.number().finite(), z.boolean()]) }),
]);
export type HarnessSettingsChange = z.infer<typeof HarnessSettingsChange>;
/** The changes a harness's own editor applies (the reasoning effort and other settings are applied on top). */
export type HarnessConfigChange = Exclude<HarnessSettingsChange, { op: "effort" } | { op: "set" }>;

/** What can be done to a harness's accounts on a device. */
export const HarnessAccountOp = z.discriminatedUnion("op", [
  z.object({ op: z.literal("add"), label: z.string().trim().min(1).max(80) }),
  z.object({ op: z.literal("rename"), account: ACCOUNT_ID, label: z.string().trim().min(1).max(80) }),
  z.object({ op: z.literal("remove"), account: ACCOUNT_ID }),
  /** which account an agent on this device uses (null: the default one) */
  z.object({ op: z.literal("assign"), agentId: z.string().max(64), account: ACCOUNT_ID.nullable() }),
  /** start signing an account in; `provider` for harnesses that sign in per provider (Hermes) */
  z.object({ op: z.literal("login"), account: ACCOUNT_ID, provider: z.string().max(100).regex(/^[\w.-]+$/).optional() }),
  /** type into the sign-in (a code the page showed after you approved) */
  z.object({ op: z.literal("login_input"), loginId: z.string().max(64), text: z.string().max(2000) }),
  z.object({ op: z.literal("login_status"), loginId: z.string().max(64) }),
  z.object({ op: z.literal("login_cancel"), loginId: z.string().max(64) }),
]);
export type HarnessAccountOp = z.infer<typeof HarnessAccountOp>;

/** A sign-in running on the device: the link to open and the code to enter, as the harness printed them. */
export const HarnessLogin = z.object({
  id: z.string().max(64),
  harness: z.string().max(60),
  account: z.string().max(64),
  status: z.enum(["running", "done", "failed"]),
  url: z.string().max(2000).optional(),
  code: z.string().max(100).optional(),
  /** the last lines the sign-in printed (links and codes only matter; nothing secret is printed) */
  output: z.string().max(4000),
  error: z.string().max(1000).optional(),
});
export type HarnessLogin = z.infer<typeof HarnessLogin>;

/** A skill's file, read from a harness to share it with other agents as a Bubble AI skill. */
export const HarnessSkillFile = z.object({ name: z.string().max(200), description: z.string().max(2000), content: z.string().max(100_000) });
export type HarnessSkillFile = z.infer<typeof HarnessSkillFile>;

/** One line for what a change does, for chat and the activity log ("model → gpt-5", "turned off GitHub"). */
export function describeChange(c: HarnessSettingsChange): string {
  if (c.op === "model") return `model → ${c.model}`;
  if (c.op === "provider") return `provider → ${c.provider}`;
  if (c.op === "effort") return `reasoning effort → ${c.effort}`;
  if (c.op === "set") return `${c.key} → ${typeof c.value === "boolean" ? (c.value ? "on" : "off") : c.value}`;
  return `turned ${c.enabled ? "on" : "off"} ${c.kind} ${c.id}`;
}

/** A harness setting's key, as an agent's own value names it ("outputStyle", "model_verbosity", "tools.web_search"). */
export const HARNESS_SETTING_KEY = z.string().regex(/^[A-Za-z_][\w.-]{0,119}$/, "a setting name");

/** A value for one: text on one line (it goes into a flag or config value), a number, or on/off. */
export const HARNESS_SETTING_VALUE = z.union([
  z.string().max(500).regex(/^[^\u0000-\u001f\u007f]*$/, "one line of text"),
  z.number().finite(),
  z.boolean(),
]);

/** An agent's own values for its harness's settings (AgentSettings.harnessSettings). */
export const HARNESS_SETTINGS_PATCH = z.record(HARNESS_SETTING_KEY, HARNESS_SETTING_VALUE.nullable()).refine((r) => Object.keys(r).length <= 100, "too many settings");

/**
 * What a person typed for a setting ("on", "3", "concise"), as the value the setting takes, or why
 * it can't be. An enum takes one of its values (or labels), in any case.
 */
export function parseSettingValue(option: import("./types.ts").HarnessOption, raw: string): { value: import("./types.ts").HarnessSettingValue } | { error: string } {
  const text = raw.trim();
  if (option.type === "bool") {
    if (/^(on|true|yes|1|enable|enabled)$/i.test(text)) return { value: true };
    if (/^(off|false|no|0|disable|disabled)$/i.test(text)) return { value: false };
    return { error: `${option.label} is on or off.` };
  }
  if (option.type === "number") {
    const n = Number(text);
    return text && Number.isFinite(n) ? { value: n } : { error: `${option.label} takes a number.` };
  }
  if (option.type === "enum") {
    const hit = option.choices?.find((c) => c.value.toLowerCase() === text.toLowerCase() || c.label?.toLowerCase() === text.toLowerCase());
    return hit ? { value: hit.value } : { error: `${option.label} is one of ${(option.choices ?? []).map((c) => c.value).join(", ")}.` };
  }
  const ok = HARNESS_SETTING_VALUE.safeParse(text);
  return text && ok.success ? { value: text } : { error: `${option.label} takes one line of text.` };
}

/** A setting's value as people read it ("on", "off", "concise"). */
export function showSettingValue(v: import("./types.ts").HarnessSettingValue | undefined | null): string {
  if (v === undefined || v === null) return "unset";
  if (typeof v === "boolean") return v ? "on" : "off";
  return String(v);
}

/** The harness mode an agent runs in: its pick, else the one its access level picks (the harness's default at "edit"). */
export function currentHarnessMode(settings: import("./types.ts").AgentSettings, catalog: import("./types.ts").HarnessCatalog | null | undefined): import("./types.ts").HarnessMode | undefined {
  const modes = catalog?.modes ?? [];
  if (settings.mode) return modes.find((m) => m.id === settings.mode);
  const access = settings.access ?? "edit";
  const byDefault = modes.find((m) => m.id === catalog?.defaultMode);
  return byDefault?.access === access ? byDefault : modes.find((m) => m.access === access);
}
