import { harnessLabel, parseSettingValue, showSettingValue, type AccessLevel, type AgentSettings, type HarnessCatalog, type HarnessMode, type HarnessOption, type HarnessSettingValue } from "@bubble-ai/core";

/**
 * An agent's picks among its harness's own permission modes and settings (HarnessCatalog.modes and
 * .options), as people change them from its settings, /mode and /config. The device applies them;
 * this keeps what's stored consistent: a mode sets the access it counts as, a new access level drops
 * a mode that no longer fits, and another harness starts from its own defaults.
 */

export interface HarnessChoicePatch {
  access?: AccessLevel;
  mode?: string | null;
  /** values to set; null clears one. Null for the whole thing clears them all. */
  harnessSettings?: Record<string, HarnessSettingValue | null> | null;
}

/**
 * The settings to store for a change, or why it can't be made. `harnessChanged`: the agent moves
 * to another harness, whose modes and settings are its own. Without a catalog (its device is
 * offline) picks are taken as given: each adapter only applies what it knows.
 */
export function settleHarnessChoices(
  current: AgentSettings,
  patch: HarnessChoicePatch,
  catalog: HarnessCatalog | undefined,
  harnessChanged = false,
): { settings: Partial<AgentSettings> } | { error: string } {
  const out: Partial<AgentSettings> = {};
  const harness = catalog ? harnessLabel(catalog.harness) : "Its harness";
  let mode = harnessChanged ? null : (current.mode ?? null);
  if (harnessChanged && (current.mode || current.harnessSettings)) Object.assign(out, { mode: null, harnessSettings: null });

  if (patch.mode !== undefined) {
    if (patch.mode === null) mode = null;
    else {
      const m = catalog?.modes?.find((x) => x.id === patch.mode);
      if (catalog && !m) return { error: catalog.modes?.length ? `${harness} has no "${patch.mode}" mode. It has ${catalog.modes.map((x) => x.id).join(", ")}.` : `${harness} has no modes to pick from.` };
      mode = patch.mode;
      // the mode decides what the agent may do, so its access follows
      if (m) out.access = m.access;
    }
    out.mode = mode;
  }
  if (patch.access !== undefined && patch.mode === undefined) {
    out.access = patch.access;
    // a mode that counts as another access level would no longer match it
    const m = mode ? catalog?.modes?.find((x) => x.id === mode) : undefined;
    if (mode && (!catalog || !m || m.access !== patch.access)) out.mode = null;
  }

  if (patch.harnessSettings !== undefined) {
    if (patch.harnessSettings === null) out.harnessSettings = null;
    else {
      const next: Record<string, HarnessSettingValue> = { ...(harnessChanged ? {} : (current.harnessSettings ?? {})) };
      for (const [id, value] of Object.entries(patch.harnessSettings)) {
        if (value === null) {
          delete next[id];
          continue;
        }
        const opt = catalog?.options?.find((o) => o.id === id);
        if (catalog && !opt) return { error: `${harness} has no setting "${id}" Bubble AI can change.` };
        if (opt) {
          const why = valueProblem(opt, value);
          if (why) return { error: why };
        }
        next[id] = value;
      }
      out.harnessSettings = Object.keys(next).length ? next : null;
    }
  }
  return { settings: out };
}

/** Why `value` doesn't fit `opt`, or null. */
export function valueProblem(opt: HarnessOption, value: HarnessSettingValue): string | null {
  if (opt.type === "bool") return typeof value === "boolean" ? null : `${opt.label} is on or off.`;
  if (opt.type === "number") return typeof value === "number" ? null : `${opt.label} takes a number.`;
  if (opt.type === "enum") return opt.choices?.some((c) => c.value === value) ? null : `${opt.label} is one of ${(opt.choices ?? []).map((c) => c.value).join(", ")}.`;
  return typeof value === "string" ? null : `${opt.label} takes text.`;
}

/** The mode an agent runs in: its pick, else the one its access level picks (the harness's default at "edit"). */
export function currentMode(settings: AgentSettings, catalog: HarnessCatalog | undefined): HarnessMode | undefined {
  const modes = catalog?.modes ?? [];
  if (settings.mode) return modes.find((m) => m.id === settings.mode);
  const access = settings.access ?? "edit";
  const byDefault = modes.find((m) => m.id === catalog?.defaultMode);
  return byDefault?.access === access ? byDefault : modes.find((m) => m.access === access);
}

/** "/mode plan" → the mode it names: an id or a label, in any case and spacing ("accept edits"). */
export function findMode(catalog: HarnessCatalog | undefined, ask: string): HarnessMode | undefined {
  const norm = (s: string) => s.toLowerCase().replace(/[\s_-]+/g, "");
  const want = norm(ask);
  return catalog?.modes?.find((m) => norm(m.id) === want || norm(m.label) === want);
}

/** "/config web search live" → the setting and value: the longest setting name (id or label) the words start with. */
export function findSetting(catalog: HarnessCatalog | undefined, ask: string): { option: HarnessOption; rest: string } | undefined {
  const text = ask.trim();
  const lower = text.toLowerCase();
  let best: { option: HarnessOption; rest: string; len: number } | undefined;
  for (const option of catalog?.options ?? []) {
    for (const name of [option.id, option.label]) {
      const n = name.toLowerCase();
      if ((lower === n || lower.startsWith(`${n} `) || lower.startsWith(`${n}=`)) && (!best || n.length > best.len)) best = { option, rest: text.slice(n.length).replace(/^[\s=]+/, ""), len: n.length };
    }
  }
  return best && { option: best.option, rest: best.rest };
}

/** One line per setting for /config: its name, its value here, and what it takes. */
export function describeSettings(catalog: HarnessCatalog, settings: AgentSettings): string {
  return (catalog.options ?? [])
    .map((o) => {
      const mine = settings.harnessSettings?.[o.id];
      const value = mine !== undefined ? showSettingValue(mine) : o.default !== undefined ? `${showSettingValue(o.default)} (default)` : "default";
      const takes = o.type === "bool" ? "on/off" : o.type === "enum" ? (o.choices ?? []).map((c) => c.value).join("/") : o.type;
      return `• ${o.label} (${o.id}): ${value} — ${takes}`;
    })
    .join("\n");
}

export { parseSettingValue };
