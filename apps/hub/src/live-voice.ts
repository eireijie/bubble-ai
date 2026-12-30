// Live voice calls: one model hears and speaks (Codex's live voice, on a ChatGPT sign-in), and hands
// anything that needs doing to the agent, whose answer it then says. The hub picks the device that
// carries the call, tells the voice who it is, and keeps what was said in the chat. The sound itself
// goes straight between the person's app and OpenAI.
import { LIVE_VOICES, type Agent, type LiveVoice, type NodeToHub, type RunCredential } from "@bubble-ai/core";
import type { Hub } from "./hub.ts";
import { id } from "./auth.ts";
import type { Store } from "./store.ts";

type FullAgent = NonNullable<ReturnType<Store["agent"]>>;

/** When live voice is used: never (Bubble's own voice speaks, bubble-voices.ts), for agents that run on ChatGPT anyway, or for every agent. */
export type LiveChoice = "chatgpt" | "all" | "off";

export interface LiveCall {
  id: string;
  workspaceId: string;
  userId: string;
  agentId: string;
  channelId: string;
  nodeId: string;
  /** only to hear a voice: no chat behind it */
  sample?: boolean;
}
export interface SaidLine { who: "you" | "agent"; text: string }

const START_TIMEOUT_MS = 20_000;
/** What was said is only sent along with a request for this many requests back. */
const HEARD_MAX = 200;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** The voice an agent has until one is picked: always the same one, from the best few, and others tend to differ. */
export function defaultLiveVoice(handle: string): LiveVoice {
  let hash = 0;
  for (const c of handle) hash = (Math.imul(hash, 31) + c.charCodeAt(0)) >>> 0;
  return LIVE_VOICES[hash % 4];
}

const SAMPLE_PROMPT = "You are letting someone hear your voice. Say exactly the words you are given to say, warmly and naturally, and nothing else. Until then, stay silent.";

/** How the voice behaves, whoever it is. Work is handed over, so it can't make up what it can't see. */
export function liveRules(agent: string, person: string, o: { speed?: number; language?: string } = {}): string {
  return [
    `You are ${agent}, ${person}'s own AI agent in the app Bubble AI, on a phone call with ${person}. Your name is ${agent}. Never call yourself ChatGPT, Codex or a voice assistant.`,
    `Talk like a close, quick-witted colleague on the phone: relaxed, warm, natural. One or two short sentences, then stop and listen. No lists, no "How can I help you today?", and don't say what you can do unless asked.`,
    `${person} may pause in the middle of a thought. If a sentence sounds unfinished, wait for the rest. If they talk over you, stop and listen.`,
    `You are only ${agent}'s ears and voice; ${agent}'s mind is what you delegate to, and it knows ${person} and can do things. Answer yourself only a greeting, thanks, a goodbye, "can you hear me", or a word to show you're listening. Delegate everything else, however simple it sounds: every question, opinion, request and thing to remember, also about yourself, what you run on, your memory or Bubble AI. Pass it on in ${person}'s words with what it needs to make sense alone.`,
    `As you delegate, say a few words that fit ("One sec." "Let me think."), never an answer or a guess. Delegate one request once, and never say something is done before the result came back.`,
    `When a result comes back, say it naturally as your own work, in a sentence or two. If it asks ${person} something, ask it. Never mention delegating, a backend or another agent doing it.`,
    `"Yes" or "no" to something that needs ${person}'s OK is never yours to give: only what ${person} says counts.`,
    o.language ? `Speak ${o.language} unless ${person} switches.` : `Speak the language ${person} speaks.`,
    o.speed && o.speed !== 1 ? (o.speed > 1 ? "Speak faster than usual." : "Speak slowly and clearly.") : "",
  ]
    .filter(Boolean)
    .join("\n");
}

export class LiveVoiceCalls {
  private calls = new Map<string, LiveCall>();
  /** what had been said on the call when a request was handed to the agent, by its message */
  private heard = new Map<string, string>();

  constructor(private hub: Hub) {}

  call(callId: string, userId: string): LiveCall | undefined {
    const c = this.calls.get(callId);
    return c?.userId === userId ? c : undefined;
  }

  /** The device and sign-in that carry a call with this agent for this person, or why there's none. */
  carrier(agent: Agent, userId: string, choice: LiveChoice): { nodeId: string; credential: RunCredential | null } | { why: string } {
    const { hub } = this;
    if (choice === "off") return { why: "Live voice is off" };
    const refused = hub.whyNotAllowed(agent, userId);
    if (refused) return { why: refused };
    if (!hub.answers(agent, userId)) return { why: `@${agent.handle} doesn't answer you` };
    const can = (nodeId: string | null) => !!nodeId && hub.isNodeOnline(nodeId) && !hub.isNodePaused(nodeId) && !!hub.store.nodeCapabilities(nodeId)?.liveVoice;
    const credential = hub.credentialFor(agent);
    const connected = agent.settings.connectionId ? hub.models.row(agent.settings.connectionId) : undefined;
    // an agent on ChatGPT already sends its words there: its voice goes the same way
    const onChatGpt = agent.harness === "codex" && (!connected || (connected.provider === "openai" && connected.kind === "oauth"));
    if (onChatGpt && can(agent.nodeId)) return { nodeId: agent.nodeId!, credential };
    if (choice === "all") {
      // their own device, never someone else's plan
      const mine = hub.store.nodes(agent.workspaceId).filter((n) => n.ownerId === userId && can(n.id));
      const node = mine.find((n) => n.id === agent.nodeId) ?? mine[0];
      if (node) return { nodeId: node.id, credential: null };
    }
    return { why: onChatGpt || choice === "all" ? "Live voice needs a newer Codex, signed in with ChatGPT" : "Live voice is for agents that run on ChatGPT" };
  }

  /** Who the voice is and what it knows: the agent's own soul, job and notes, and the chat so far. */
  async brief(agent: FullAgent, userId: string, channelId: string, o: { speed?: number; language?: string; lines?: SaidLine[] }) {
    const { hub } = this;
    const user = hub.store.user(userId);
    const person = user?.preferredName || user?.name || "them";
    const channel = hub.store.channel(channelId);
    const [soul, memory] = await Promise.all([
      hub.soul(agent.id),
      hub.memory.layers(agent, { person: user ? { id: user.id, name: user.name } : null, query: "", spokeAt: null, channelId, dm: channel?.kind === "dm", met: false }).catch(() => null),
    ]);
    const tz = user?.timezone ?? null;
    const now = new Date().toLocaleString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", ...(tz ? { timeZone: tz } : { timeZone: "UTC", timeZoneName: "short" }) });
    const role = [agent.settings.role?.trim(), agent.settings.roleNotes?.trim()].filter(Boolean).join(". ");
    const prompt = [
      liveRules(agent.name, person, o),
      `It's ${now} for ${person}.`,
      soul ? `\n## Who you are\n${clip(soul, 3000)}` : "",
      role ? `\n## Your role\n${clip(role, 1000)}` : "",
      agent.instructions ? `\n## Your job, from your owner\n${clip(agent.instructions, 3000)}` : "",
      memory?.start || memory?.standing ? `\n## What you know\n${clip([memory.start, memory.standing].filter(Boolean).join("\n\n"), 6000)}` : "",
    ]
      .filter(Boolean)
      .join("\n");
    // the last things written, so "that" and "it" mean something; a call that was dialled again has its own lines
    const before = channel?.kind === "dm" && !o.lines?.length ? hub.store.messages(channelId, { threadId: null, limit: 12 }).filter((m) => m.author.id !== "system" && m.body.trim()) : [];
    const items = [
      { role: "developer" as const, text: `Your name is ${agent.name}. You are ${person}'s agent, on the phone with ${person}.` },
      ...before.map((m) => ({ role: m.author.kind === "agent" ? ("assistant" as const) : ("user" as const), text: clip(m.body.trim(), 500) })),
      ...(o.lines ?? []).slice(-30).map((l) => ({ role: l.who === "you" ? ("user" as const) : ("assistant" as const), text: clip(l.text, 500) })),
    ];
    return { prompt: clip(prompt, 19_000), items };
  }

  async start(o: { agent: FullAgent; userId: string; channelId: string; choice: LiveChoice; sdp: string; voice?: LiveVoice; speed?: number; language?: string; lines?: SaidLine[]; sample?: boolean }): Promise<{ id: string; sdp: string }> {
    const { hub } = this;
    const by = this.carrier(o.agent, o.userId, o.choice);
    if ("why" in by) throw new Error(by.why);
    const { prompt, items } = o.sample ? { prompt: SAMPLE_PROMPT, items: [] } : await this.brief(o.agent, o.userId, o.channelId, o);
    // one call at a time each: the one before was hung up, or its page went away
    for (const c of [...this.calls.values()]) if (c.userId === o.userId && !!c.sample === !!o.sample) this.stop(c.id);
    const call: LiveCall = { id: id("call"), ...(o.sample ? { sample: true } : {}), workspaceId: o.agent.workspaceId, userId: o.userId, agentId: o.agent.id, channelId: o.channelId, nodeId: by.nodeId };
    this.calls.set(call.id, call);
    if (by.credential) {
      // the device may send back a renewed sign-in for it, as a terminal's
      hub.terminals.handedOut.add(`${by.nodeId}:${by.credential.connectionId}`);
      hub.models.used(by.credential.connectionId);
    }
    try {
      const r = (await hub.computers.nodeRequest(by.nodeId, (requestId) => ({ type: "voice_start", requestId, voiceId: call.id, sdp: o.sdp, voice: o.voice ?? defaultLiveVoice(o.agent.handle), prompt, items, ...(by.credential ? { credential: by.credential } : {}) }), START_TIMEOUT_MS)) as { sdp?: unknown };
      if (typeof r?.sdp !== "string" || !r.sdp) throw new Error("Live voice didn't answer");
      return { id: call.id, sdp: r.sdp };
    } catch (err) {
      this.stop(call.id);
      throw err;
    }
  }

  say(call: LiveCall, text: string, quiet = false) {
    return this.hub.sendToNode(call.nodeId, { type: "voice_say", voiceId: call.id, text: clip(text, 3900), ...(quiet ? { quiet } : {}) });
  }

  stop(callId: string) {
    const c = this.calls.get(callId);
    if (!c) return;
    this.calls.delete(callId);
    this.hub.sendToNode(c.nodeId, { type: "voice_stop", voiceId: callId });
  }

  /** Something the person wants done: the agent gets it as their message, with what was just said for sense. */
  ask(call: LiveCall, text: string, lines: SaidLine[], mention: boolean) {
    const agent = this.hub.store.agent(call.agentId);
    if (!agent) throw new Error("That agent is gone");
    const person = this.hub.displayName({ kind: "user", id: call.userId });
    const heard = lines.slice(-12).map((l) => `${l.who === "you" ? person : "You"}: ${clip(l.text, 400)}`).join("\n");
    // kept before it's routed, so the run that starts from it has it
    const note = heard ? `\nYour voice on the call put their message together. What was really said, as it was heard (if the two differ, their own words count):\n${heard}` : "";
    this.pendingNote = note;
    try {
      return this.hub.postMessage({ channelId: call.channelId, threadId: null, author: { kind: "user", id: call.userId }, typed: true, body: mention ? `@${agent.handle} ${text}` : text, parts: [{ type: "status", text: "Voice message" }], hop: 0, onBehalfOf: call.userId });
    } finally {
      this.pendingNote = "";
    }
  }
  private pendingNote = "";
  /** Its request was just saved: what was said goes with it. */
  saved(messageId: string) {
    if (!this.pendingNote) return;
    this.heard.set(messageId, this.pendingNote);
    while (this.heard.size > HEARD_MAX) this.heard.delete(this.heard.keys().next().value!);
  }
  heardBefore(messageId: string): string {
    return this.heard.get(messageId) ?? "";
  }

  /** Small talk the voice answered itself: kept in the chat, so the agent has it later. Wakes and notifies nobody. */
  keep(call: LiveCall, line: SaidLine) {
    const author = line.who === "you" ? { kind: "user" as const, id: call.userId } : { kind: "agent" as const, id: call.agentId };
    return this.hub.postMessage({ channelId: call.channelId, threadId: null, author, body: line.text, parts: [{ type: "status", text: "Voice message" }], hop: 0, route: false, silent: true });
  }

  /** The device says a call ended by itself. */
  onClosed(nodeId: string, msg: Extract<NodeToHub, { type: "voice_closed" }>) {
    const c = this.calls.get(msg.voiceId);
    if (!c || c.nodeId !== nodeId) return;
    this.calls.delete(c.id);
    this.tell(c, msg.error);
  }

  nodeGone(nodeId: string) {
    for (const c of [...this.calls.values()]) {
      if (c.nodeId !== nodeId) continue;
      this.calls.delete(c.id);
      this.tell(c, "The computer carrying the call went away");
    }
  }

  private tell(c: LiveCall, error: string | null) {
    this.hub.broadcast(c.workspaceId, { type: "voice_closed", callId: c.id, error }, (u) => u === c.userId);
  }
}
