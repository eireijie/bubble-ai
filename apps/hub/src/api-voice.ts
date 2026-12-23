import { Readable } from "node:stream";
import type { ReadableStream as WebStream } from "node:stream/web";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { isMasked, isNeuralVoice, maskSecret } from "@bubble-ai/core";
import type { Caller } from "./api.ts";
import type { Hub } from "./hub.ts";
import { stopVoiceWork } from "./voice-stop.ts";
import { synthesizeNeural } from "./neural-tts.ts";

const settingsSchema = z.object({
  listen: z.enum(["device", "openai"]),
  speak: z.enum(["device", "openai", "elevenlabs", "neural"]),
  openaiKey: z.string().trim().max(8000),
  elevenlabsKey: z.string().trim().max(8000),
}).strict();
const defaults = { listen: "device", speak: "device", openaiKey: "", elevenlabsKey: "" } as const;
type Settings = z.infer<typeof settingsSchema>;

/** Personal credentials use the hub settings store and the same masking rules as connectors.
 * They never enter agent prompts, browser storage, or a provider URL supplied by a client. */
export function registerVoiceApi(app: FastifyInstance, hub: Hub, h: {
  need(req: FastifyRequest, reply: FastifyReply, opts: { user: boolean }): Caller | null;
  channelVisible(c: Caller, channelId: string): { id: string } | undefined;
}, deps: { neural?: typeof synthesizeNeural } = {}) {
  const neural = deps.neural ?? synthesizeNeural;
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
    const saved = read(c), next = parsed.data;
    for (const field of ["openaiKey", "elevenlabsKey"] as const) if (isMasked(next[field])) next[field] = saved[field];
    if ((next.listen === "openai" || next.speak === "openai") && !next.openaiKey) return reply.code(400).send({ error: "Add your OpenAI key first" });
    if (next.speak === "elevenlabs" && !next.elevenlabsKey) return reply.code(400).send({ error: "Add your ElevenLabs key first" });
    hub.store.setSetting(c.workspaceId, key(c), JSON.stringify(next));
    return view(next);
  });

  // "Stop" on a call, or new words over an agent still working: its replies to this person here end.
  // People stop only their own, so a guest on a call can too and can't stop anyone else's work.
  app.post("/api/voice/stop", async (req, reply) => {
    const c = h.need(req, reply, { user: true });
    if (!c) return;
    const body = z.object({ agentId: z.string().min(1).max(100), channelId: z.string().min(1).max(100), messageIds: z.array(z.string().max(100)).max(50).default([]), keep: z.array(z.string().max(100)).max(20).default([]) }).strict().safeParse(req.body);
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
      z.object({ kind: z.literal("speak"), provider: z.enum(["openai", "elevenlabs", "neural"]), text: z.string().trim().min(1).max(1500), voice: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/), speed: z.number().min(0.75).max(2).default(1) }).strict(),
      z.object({ kind: z.literal("listen"), audio: z.string().min(1).max(7_500_000).regex(/^[A-Za-z0-9+/]+={0,2}$/), mime: z.enum(["audio/webm", "audio/mp4", "audio/wav"]), language: z.string().regex(/^[a-z]{2,3}$/).optional() }).strict(),
    ]).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid voice request" });
    const s = read(c), b = parsed.data;
    if (b.kind === "speak" && b.provider === "neural" && !isNeuralVoice(b.voice)) return reply.code(400).send({ error: "Unknown natural voice" });
    const provider = b.kind === "listen" ? "openai" : b.provider;
    const secret = provider === "openai" ? s.openaiKey : provider === "elevenlabs" ? s.elevenlabsKey : "";
    if (provider !== "neural" && !secret) return reply.code(400).send({ error: `Add your ${provider === "openai" ? "OpenAI" : "ElevenLabs"} key in Settings → Voice` });
    const id = `${c.workspaceId}:${c.actor.id}`;
    if ((active.get(id) ?? 0) >= 6) return reply.code(429).send({ error: "Voice is busy. Try again in a moment." });
    active.set(id, (active.get(id) ?? 0) + 1);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45_000);
    const abort = () => { if (!reply.raw.writableEnded) controller.abort(); };
    reply.raw.on("close", abort);
    try {
      if (b.kind === "speak" && b.provider === "neural") {
        // no key and no provider URL from the client: the hub speaks to the fixed service itself
        let mp3: Buffer;
        try { mp3 = await neural({ text: b.text, voice: b.voice, speed: b.speed, signal: controller.signal }); }
        catch { return reply.code(502).send({ error: "Natural voices couldn't be reached. Using this device's voice." }); }
        reply.header("cache-control", "no-store");
        return reply.type("audio/mpeg").send(mp3);
      }
      let url: string, body: BodyInit;
      const headers: Record<string, string> = provider === "openai" ? { authorization: `Bearer ${secret}` } : { "xi-api-key": secret };
      if (b.kind === "listen") {
        url = "https://api.openai.com/v1/audio/transcriptions";
        const form = new FormData();
        const ext = b.mime.split("/")[1];
        form.set("file", new Blob([Buffer.from(b.audio, "base64")], { type: b.mime }), `turn.${ext}`);
        form.set("model", "gpt-4o-mini-transcribe");
        if (b.language) form.set("language", b.language);
        body = form;
      } else {
        headers["content-type"] = "application/json";
        url = provider === "openai" ? "https://api.openai.com/v1/audio/speech" : `https://api.elevenlabs.io/v1/text-to-speech/${b.voice}`;
        body = JSON.stringify(provider === "openai" ? { model: "gpt-4o-mini-tts", input: b.text, voice: b.voice, response_format: "mp3", ...(b.speed !== 1 ? { speed: b.speed } : {}) } : { model_id: "eleven_flash_v2_5", text: b.text });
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
