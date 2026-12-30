import { Readable } from "node:stream";
import type { ReadableStream as WebStream } from "node:stream/web";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { LIVE_VOICES, isMasked, maskSecret } from "@bubble-ai/core";
import type { Caller } from "./api.ts";
import type { Hub } from "./hub.ts";
import type { LiveChoice } from "./live-voice.ts";
import { stopVoiceWork } from "./voice-stop.ts";

const settingsSchema = z.object({
  listen: z.enum(["device", "openai"]),
  speak: z.enum(["device", "openai", "elevenlabs"]),
  /** Bubble's own voice (voice-model.ts) in place of the device's. A field of its own, as apps from
   * before it only know the words above; they don't send it, and what's saved stays. */
  own: z.boolean().optional(),
  openaiKey: z.string().trim().max(8000),
  elevenlabsKey: z.string().trim().max(8000),
  /** who gets live voice (live-voice.ts); apps from before it don't send it, and what's saved stays */
  live: z.enum(["chatgpt", "all", "off"]).optional(),
}).strict();
const saidLine = z.object({ who: z.enum(["you", "agent"]), text: z.string().trim().min(1).max(4000) }).strict();
const defaults = { listen: "device", speak: "device", own: true, openaiKey: "", elevenlabsKey: "" } as const;
type Settings = z.infer<typeof settingsSchema>;

/** Personal credentials use the hub settings store and the same masking rules as connectors.
 * They never enter agent prompts, browser storage, or a provider URL supplied by a client. */
export function registerVoiceApi(app: FastifyInstance, hub: Hub, h: {
  need(req: FastifyRequest, reply: FastifyReply, opts: { user: boolean }): Caller | null;
  channelVisible(c: Caller, channelId: string): { id: string } | undefined;
}) {
  const key = (c: Caller) => `voice.${c.actor.id}`;
  const read = (c: Caller): Settings => ({ ...defaults, ...JSON.parse(hub.store.setting(c.workspaceId, key(c)) ?? "{}") });
  const view = (s: Settings) => ({ ...s, openaiKey: maskSecret(s.openaiKey), elevenlabsKey: maskSecret(s.elevenlabsKey) });
  app.get("/api/voice/settings", async (req, reply) => {
    const c = h.need(req, reply, { user: true });
    if (c) { reply.header("cache-control", "no-store"); return view(read(c)); }
  });
  app.put("/api/voice/settings", async (req, reply) => {
    const c = h.need(req, reply, { user: true });
    if (!c) return;
    const parsed = settingsSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid voice settings" });
    const saved = read(c), next: Settings = { own: saved.own, ...(saved.live ? { live: saved.live } : {}), ...parsed.data };
    for (const field of ["openaiKey", "elevenlabsKey"] as const) if (isMasked(next[field])) next[field] = saved[field];
    if ((next.listen === "openai" || next.speak === "openai") && !next.openaiKey) return reply.code(400).send({ error: "Add your OpenAI key first" });
    if (next.speak === "elevenlabs" && !next.elevenlabsKey) return reply.code(400).send({ error: "Add your ElevenLabs key first" });
    hub.store.setSetting(c.workspaceId, key(c), JSON.stringify(next));
    return view(next);
  });

  /** A call was started: the agent's app gets up now, so its first answer doesn't wait for that. */
  app.post("/api/voice/ready", async (req, reply) => {
    const c = h.need(req, reply, { user: true });
    if (!c) return;
    const body = z.object({ agentId: z.string().min(1).max(100), channelId: z.string().min(1).max(100) }).strict().safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Say which agent and chat." });
    const channel = h.channelVisible(c, body.data.channelId);
    if (!channel || hub.store.agent(body.data.agentId)?.workspaceId !== c.workspaceId || !hub.store.isMember(channel.id, { kind: "agent", id: body.data.agentId })) return reply.code(404).send({ error: "That chat or agent isn't here." });
    return { ok: await hub.getReady(body.data.agentId, channel.id, c.actor.id).catch(() => false) };
  });

  /** What was said so far seems finished: the agent starts on it while the app makes sure. `early` goes with the message once it is. */
  app.post("/api/voice/early", async (req, reply) => {
    const c = h.need(req, reply, { user: true });
    if (!c) return;
    const body = z.object({ agentId: z.string().min(1).max(100), channelId: z.string().min(1).max(100), text: z.string().trim().min(1).max(4000) }).strict().safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Say which agent, chat and words." });
    const { agentId, text } = body.data, channel = h.channelVisible(c, body.data.channelId);
    if (!channel || hub.store.channel(channel.id)?.archivedAt || hub.store.agent(agentId)?.workspaceId !== c.workspaceId || !hub.store.isMember(channel.id, { kind: "agent", id: agentId })) return reply.code(404).send({ error: "That chat or agent isn't here." });
    return { early: await hub.startEarly(agentId, channel.id, c.actor.id, text).catch(() => null) };
  });
  app.delete("/api/voice/early/:id", async (req, reply) => {
    const c = h.need(req, reply, { user: true });
    if (!c) return;
    hub.dropEarly((req.params as { id: string }).id, c.actor.id);
    return { ok: true };
  });

  // --- Bubble's own voice (voice-model.ts): where its files are up to, getting them if they aren't here ---
  app.post("/api/voice/model", async (req, reply) => {
    const c = h.need(req, reply, { user: true });
    if (c) return hub.voiceModel.get();
  });

  // --- live voice: one model that hears and speaks (live-voice.ts) ---
  const choice = (c: Caller): LiveChoice => read(c).live ?? "off";
  const agentHere = (c: Caller, agentId: string) => { const a = hub.store.agent(agentId); return a?.workspaceId === c.workspaceId ? a : undefined; };
  /** Can a call with this agent use it, and with which voice types to pick from? */
  app.get("/api/voice/live", async (req, reply) => {
    const c = h.need(req, reply, { user: true });
    if (!c) return;
    const agent = agentHere(c, String((req.query as { agentId?: string }).agentId ?? ""));
    if (!agent) return reply.code(404).send({ error: "That agent isn't here." });
    const by = hub.liveVoice.carrier(agent, c.actor.id, choice(c));
    return "why" in by ? { ok: false, why: by.why } : { ok: true };
  });
  app.post("/api/voice/live", { bodyLimit: 200_000 }, async (req, reply) => {
    const c = h.need(req, reply, { user: true });
    if (!c) return;
    const body = z.object({
      agentId: z.string().min(1).max(100), channelId: z.string().min(1).max(100).optional(), sdp: z.string().min(1).max(40_000),
      voice: z.enum(LIVE_VOICES).optional(), speed: z.number().min(0.5).max(2).optional(), language: z.string().max(40).regex(/^[\p{L} ()-]*$/u).optional(),
      lines: z.array(saidLine).max(60).optional(),
      /** only to hear the voice: no chat, no agent, and a call that is on goes on */
      sample: z.boolean().optional(),
    }).strict().safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Invalid call" });
    const agent = agentHere(c, body.data.agentId);
    const channel = body.data.channelId ? h.channelVisible(c, body.data.channelId) : undefined;
    if (!agent || (!channel && !body.data.sample)) return reply.code(404).send({ error: "That chat or agent isn't here." });
    const { agentId: _agent, channelId: _channel, ...rest } = body.data;
    try {
      return await hub.liveVoice.start({ agent, userId: c.actor.id, channelId: channel?.id ?? "", choice: choice(c), ...rest });
    } catch (err) {
      return reply.code(409).send({ error: (err as Error).message.slice(0, 500) });
    }
  });
  const onCall = (req: FastifyRequest, reply: FastifyReply) => {
    const c = h.need(req, reply, { user: true });
    if (!c) return null;
    const call = hub.liveVoice.call((req.params as { id: string }).id, c.actor.id);
    // the chat may have been closed to them since the call began
    if (!call || (call.channelId && !h.channelVisible(c, call.channelId))) { reply.code(404).send({ error: "That call is over." }); return null; }
    return call;
  };
  /** Say the agent's answer on the call, or only let the voice know something. */
  app.post("/api/voice/live/:id/say", async (req, reply) => {
    const call = onCall(req, reply);
    if (!call) return;
    const body = z.object({ text: z.string().trim().min(1).max(4000), quiet: z.boolean().optional() }).strict().safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Nothing to say" });
    return { ok: hub.liveVoice.say(call, body.data.text, body.data.quiet) };
  });
  /** Hand the agent something the person asked for on the call; answers with the message it became. */
  app.post("/api/voice/live/:id/ask", async (req, reply) => {
    const call = onCall(req, reply);
    if (!call) return;
    const body = z.object({ text: z.string().trim().min(1).max(40_000), lines: z.array(saidLine).max(60).default([]), mention: z.boolean().default(false) }).strict().safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Nothing was asked" });
    if (!call.channelId) return reply.code(400).send({ error: "This is only a voice sample" });
    if (hub.store.channel(call.channelId)?.archivedAt) return reply.code(409).send({ error: "This chat is archived" });
    return hub.liveVoice.ask(call, body.data.text, body.data.lines, body.data.mention);
  });
  /** Keep a line of small talk in the chat (a DM: a team's chat only gets what it's asked). */
  app.post("/api/voice/live/:id/said", async (req, reply) => {
    const call = onCall(req, reply);
    if (!call) return;
    const body = saidLine.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Nothing was said" });
    if (hub.store.channel(call.channelId)?.kind !== "dm") return { ok: false };
    return hub.liveVoice.keep(call, body.data);
  });
  app.delete("/api/voice/live/:id", async (req, reply) => {
    const c = h.need(req, reply, { user: true });
    if (!c) return;
    const call = hub.liveVoice.call((req.params as { id: string }).id, c.actor.id);
    if (call) hub.liveVoice.stop(call.id);
    return { ok: true };
  });

  // "Stop" on a call, or new words over an agent still working: its replies to this person here end.
  // People stop only their own, so a guest on a call can too and can't stop anyone else's work.
  app.post("/api/voice/stop", async (req, reply) => {
    const c = h.need(req, reply, { user: true });
    if (!c) return;
    const body = z.object({ agentId: z.string().min(1).max(100), channelId: z.string().min(1).max(100), messageIds: z.array(z.string().max(100)).max(50).default([]) }).strict().safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Say which agent and chat to stop." });
    const channel = h.channelVisible(c, body.data.channelId);
    if (!channel || hub.store.agent(body.data.agentId)?.workspaceId !== c.workspaceId) return reply.code(404).send({ error: "That chat or agent isn't here." });
    return { stopped: stopVoiceWork(hub, { ...body.data, userId: c.actor.id }) };
  });

  // Bound concurrent paid requests, payload size and upstream time. Provider errors are redacted.
  const active = new Map<string, number>();
  app.post("/api/voice/audio", { bodyLimit: 8_000_000 }, async (req, reply) => {
    const c = h.need(req, reply, { user: true });
    if (!c) return;
    const parsed = z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("speak"), provider: z.enum(["openai", "elevenlabs"]), text: z.string().trim().min(1).max(1500), voice: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/) }).strict(),
      z.object({ kind: z.literal("listen"), audio: z.string().min(1).max(7_500_000).regex(/^[A-Za-z0-9+/]+={0,2}$/), mime: z.enum(["audio/webm", "audio/mp4", "audio/wav"]) }).strict(),
    ]).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid voice request" });
    const s = read(c), b = parsed.data;
    const provider = b.kind === "listen" ? "openai" : b.provider;
    const secret = provider === "openai" ? s.openaiKey : s.elevenlabsKey;
    if (!secret) return reply.code(400).send({ error: `Add your ${provider === "openai" ? "OpenAI" : "ElevenLabs"} key in Settings → Voice` });
    const id = `${c.workspaceId}:${c.actor.id}`;
    if ((active.get(id) ?? 0) >= 6) return reply.code(429).send({ error: "Voice is busy. Try again in a moment." });
    active.set(id, (active.get(id) ?? 0) + 1);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45_000);
    const abort = () => { if (!reply.raw.writableEnded) controller.abort(); };
    reply.raw.on("close", abort);
    try {
      let url: string, body: BodyInit;
      const headers: Record<string, string> = provider === "openai" ? { authorization: `Bearer ${secret}` } : { "xi-api-key": secret };
      if (b.kind === "listen") {
        url = "https://api.openai.com/v1/audio/transcriptions";
        const form = new FormData();
        const ext = b.mime.split("/")[1];
        form.set("file", new Blob([Buffer.from(b.audio, "base64")], { type: b.mime }), `turn.${ext}`);
        form.set("model", "gpt-4o-mini-transcribe");
        body = form;
      } else {
        headers["content-type"] = "application/json";
        url = provider === "openai" ? "https://api.openai.com/v1/audio/speech" : `https://api.elevenlabs.io/v1/text-to-speech/${b.voice}`;
        body = JSON.stringify(provider === "openai" ? { model: "gpt-4o-mini-tts", input: b.text, voice: b.voice, response_format: "mp3" } : { model_id: "eleven_flash_v2_5", text: b.text });
      }
      const res = await fetch(url, { method: "POST", headers, body, signal: controller.signal });
      if (!res.ok) {
        await res.body?.cancel();
        return reply.code(502).send({ error: `${provider === "openai" ? "OpenAI" : "ElevenLabs"} couldn't process the audio (${res.status}). Check your key, quota and voice.` });
      }
      reply.header("cache-control", "no-store");
      if (b.kind === "listen") {
        const data = await res.json() as { text?: string };
        return { text: typeof data.text === "string" ? data.text.slice(0, 40_000) : "" };
      }
      // pass audio through as it arrives instead of waiting for the whole file
      const audio = Readable.fromWeb(res.body as WebStream<Uint8Array>);
      await new Promise<void>((resolve) => { audio.once("end", resolve); audio.once("error", () => resolve()); reply.raw.once("close", () => resolve()); void reply.type("audio/mpeg").send(audio); });
      return reply;
    } catch {
      return reply.code(502).send({ error: "Voice provider couldn't be reached. Please try again." });
    } finally {
      clearTimeout(timer);
      reply.raw.off("close", abort);
      const n = (active.get(id) ?? 1) - 1;
      if (n) active.set(id, n); else active.delete(id);
    }
  });
}
