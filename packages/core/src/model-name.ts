import { providerLabel } from "./models.ts";

/**
 * A model's name the way people say it, whatever the app calls it. Every app writes them differently:
 * Hermes says "ChatGPT or Codex Subscription · gpt-6.3-astra-900k", OpenRouter "Anthropic: Claude Opus
 * 5.6", Claude Code "Opus 5.6". Everywhere a model is named it's `shortModel`; whose it is comes from
 * `modelMaker`, for a heading over a list. The same rules are in the iPhone app (AgentModelList.swift).
 */

/** Words that aren't just a capital letter and the rest. */
const WORDS: Record<string, string> = { gpt: "GPT", glm: "GLM", oss: "OSS", vl: "VL", ai: "AI", deepseek: "DeepSeek", minimax: "MiniMax", mimo: "MiMo", qwq: "QwQ", o1: "o1", o3: "o3", o4: "o4", o5: "o5" };
/** What can follow a colon in an id and isn't a model: "deepseek-r1:free", "codellama:13b". */
const PROVIDER = /^[a-z][a-z-]*:(?=[a-z][^/]*\d|[^:]*\/)/;

/** An id without whose it is: "openai-codex:gpt-6-luna" and "openrouter/openai/gpt-6-luna" are both "gpt-6-luna". */
export function bareModel(id: string): string {
  const own = id.replace(/^custom:[^:]+:(?=.)/, "").replace(PROVIDER, "");
  return own.slice(own.lastIndexOf("/") + 1).replace(/^(?:[a-z]{2,6}\.)?anthropic\./, "") || id;
}

/** "Anthropic · claude-opus-5-5" → "Opus 5.5"; "gpt-6.3-astra-900k" → "GPT-6.3 Astra 900K"; "Opus 5.6" stays. */
export function shortModel(said: string): string {
  const dot = said.lastIndexOf(" · ");
  const own = (dot < 0 ? said : said.slice(dot + 3)).trim();
  // "Mixture of Agents · default": the part before it is the name
  if (dot >= 0 && /^default$/i.test(own)) return said.slice(0, dot).trim();
  // already in words: only its maker comes off ("Anthropic: Claude Opus 5.6" → "Opus 5.6")
  if (/\s/.test(own)) return own.replace(/^[^:]{2,30}: (?=\S)/, "").replace(/^Claude (?=(Fable|Opus|Sonnet|Haiku)\b)/, "");
  const out: string[] = [];
  const id = bareModel(own).replace(/-20\d\d-\d\d-\d\d$/, "").replace(/-v\d+(:\d+)?$/, (v) => (/^claude/i.test(bareModel(own)) ? "" : v));
  for (const w of id.replace(/^claude-(?=[a-z\d])/, "").split(/[-_:[\]]+/)) {
    const last = out[out.length - 1];
    if (!w || /^\d{8}$/.test(w)) continue; // a release date
    // "5-5" is a version in two halves, and GPT wears its version with a dash
    if (/^\d{1,2}$/.test(w) && last && /^(GPT-)?\d{1,2}$/.test(last)) out[out.length - 1] = `${last}.${w}`;
    else if (last === "GPT" && /^(\d|oss$)/i.test(w)) out[out.length - 1] = `GPT-${WORDS[w.toLowerCase()] ?? w}`;
    else out.push(WORDS[w.toLowerCase()] ?? (/^\d+(\.\d+)?[kmbt]$/.test(w) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)));
  }
  return out.join(" ") || said;
}

/** The names Hermes gives sign-ins, in the words Bubble AI uses for them everywhere. */
const MAKERS: Record<string, string> = { "openai-codex": "openai", "xai-oauth": "xai", "x-ai": "xai", gemini: "google" };

/** Whose a model is, when its list says so: "Claude", "ChatGPT", "OpenRouter". null when the app has one maker's models only. */
export function modelMaker(m: { id: string; label?: string }): string | null {
  const said = /^(.+?) · /.exec(m.label ?? "")?.[1] ?? null;
  const id = /^([a-z][a-z-]*):/.exec(m.id)?.[1] ?? /^(?:openrouter\/)?([^/:]+)\//.exec(m.id)?.[1] ?? null;
  if (!said && (!id || bareModel(m.id) === m.id)) return null;
  const known = id ? (MAKERS[id] ?? id) : "";
  const word = providerLabel(known);
  return word !== known ? word : (said ?? (id === "custom" ? null : shortModel(id!)));
}

/**
 * Every model of a list by name. Two that come out the same say whose each is ("Opus 5.6 (OpenRouter)"),
 * or keep their id when they're from the same place.
 */
export function modelNames(models: readonly { id: string; label?: string }[]): Map<string, string> {
  const all = models.map((m) => ({ id: m.id, name: shortModel(m.label || m.id), maker: modelMaker(m) }));
  const count = (key: (x: (typeof all)[number]) => string) => all.reduce((n, x) => n.set(key(x), (n.get(key(x)) ?? 0) + 1), new Map<string, number>());
  const named = count((x) => x.name);
  const made = count((x) => `${x.maker} ${x.name}`);
  return new Map(all.map((x) => [x.id, named.get(x.name) === 1 ? x.name : made.get(`${x.maker} ${x.name}`)! > 1 ? bareModel(x.id) : x.maker ? `${x.name} (${x.maker})` : x.name]));
}
