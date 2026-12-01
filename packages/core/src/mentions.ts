/** Extract unique, lowercased @handles from a message body. Ignores emails and code spans. */
export function parseMentions(body: string): string[] {
  const withoutCode = body.replace(/```[\s\S]*?```/g, "").replace(/`[^`]*`/g, "");
  const found = new Set<string>();
  for (const m of withoutCode.matchAll(/(^|[^\w@.])@([a-zA-Z][\w-]{0,31})/g)) {
    found.add(m[2].toLowerCase());
  }
  return [...found];
}

/**
 * The @handles a message is addressed to: the ones it opens with ("@kai what's the plan…",
 * "@ana @ben, can you…", "@ana and @ben: …"). A name later in the sentence ("@ana and @ben are
 * here too", "it's gone to @luna") is talk about them, not to them. Lowercased, in order.
 */
export function addressedMentions(body: string): string[] {
  const out: string[] = [];
  let rest = body.replace(/^\s+/, "");
  for (;;) {
    const m = /^@([a-zA-Z][\w-]{0,31})(?![\w@.])[\s,:;]*(?:(?:and|&)\s+(?=@))?/.exec(rest);
    if (!m) break;
    if (!out.includes(m[1].toLowerCase())) out.push(m[1].toLowerCase());
    rest = rest.slice(m[0].length);
  }
  return out;
}

/**
 * Does an agent's message to another agent ask it for something (a question, a request), rather
 * than tell it something ("thanks", "understood", "it's done", "I haven't given a number")?
 * Telling needs no answer, so it wakes nobody: that's what keeps agents from thanking each other in a loop.
 */
export function asksSomething(body: string): boolean {
  const text = body
    .replace(/```[\s\S]*?```/g, "")
    .replace(/`[^`]*`/g, "")
    .replace(/^(\s*@[a-zA-Z][\w-]{0,31}[\s,:;]*(?:(?:and|&)\s+(?=@))?)+/, "");
  if (/\?/.test(text)) return true;
  if (/\b(please|pls|can you|could you|would you|will you|i need you|need you to|let me know|tell me|send me|give me)\b/i.test(text)) return true;
  // an order at the start of a sentence: "Check the dates.", "Review this draft."
  return /(^|[.!;:\n]\s*)(check|review|look at|look into|confirm|verify|find|draft|write|fix|make|run|try|update|answer|send|give|share|add|remove|explain|summarize|go ahead|ping)\b/i.test(text.trim());
}

/**
 * Does an agent's message ask the agent `handle` something directly? It speaks to it (the message
 * or one of its sentences opens with "@handle", or calls it "@handle, …") and asks for something
 * from there on. "It's gone to @luna", "Thanks, @luna." and "@luna Understood." don't.
 */
export function asksAgent(body: string, handle: string): boolean {
  const text = body.replace(/```[\s\S]*?```/g, "").replace(/`[^`]*`/g, "");
  const h = handle.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const vocative = new RegExp(`(^|[.!?;\\n]\\s*|^\\s*(?:hey|hi|ok|okay|so|and)\\s+)@${h}(?![\\w-])|@${h}(?![\\w-])\\s*[,:]`, "i");
  const m = vocative.exec(text);
  if (!m) return false;
  return asksSomething(text.slice(m.index + m[0].length));
}

export interface LoopGuardOptions {
  maxHops: number;
  /** max agent runs triggered per channel per window */
  maxRunsPerWindow: number;
  windowMs: number;
}

export const DEFAULT_LOOP_GUARD: LoopGuardOptions = { maxHops: 6, maxRunsPerWindow: 20, windowMs: 60_000 };

/** Prevents agents from pinging each other forever. */
export class LoopGuard {
  private runs = new Map<string, number[]>();
  constructor(private opts: LoopGuardOptions = DEFAULT_LOOP_GUARD) {}

  /** `limits` overrides the guard's own for this check (a workspace's settings). */
  allow(channelId: string, hop: number, now = Date.now(), limits: Partial<LoopGuardOptions> = {}): { ok: true } | { ok: false; reason: string } {
    const o = { ...this.opts, ...limits };
    if (hop >= o.maxHops) return { ok: false, reason: `hop limit ${o.maxHops} reached` };
    const recent = (this.runs.get(channelId) ?? []).filter((t) => now - t < o.windowMs);
    if (recent.length >= o.maxRunsPerWindow) {
      this.runs.set(channelId, recent);
      return { ok: false, reason: "channel rate limit reached" };
    }
    recent.push(now);
    this.runs.set(channelId, recent);
    return { ok: true };
  }
}
