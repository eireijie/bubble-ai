import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { NEURAL_VOICES, defaultNeuralVoice, isNeuralVoice, neuralVoiceLang, neuralVoicesFor } from "@bubble-ai/core";
import { buildHub } from "../src/app.ts";
import { buildSsml, prosodyRate, secMsGec, synthesizeNeural, type SocketLike } from "../src/neural-tts.ts";

// The route calls this module's synthesizer; tests swap what it does without touching the real service.
const impl = vi.hoisted(() => ({ fn: undefined as undefined | ((o: unknown) => Promise<Buffer>) }));
vi.mock("../src/neural-tts.ts", async (orig) => {
  const real = await orig<typeof import("../src/neural-tts.ts")>();
  return { ...real, synthesizeNeural: (o: Parameters<typeof real.synthesizeNeural>[0]) => (impl.fn ?? real.synthesizeNeural as never)(o) };
});

describe("neural voice catalog", () => {
  it("has at least two unique voices per language", () => {
    const ids = NEURAL_VOICES.map((v) => v.id);
    expect(new Set(ids).size).toBe(ids.length);
    const langs = [...new Set(NEURAL_VOICES.map((v) => v.lang))];
    for (const l of langs) expect(neuralVoicesFor(l).length).toBeGreaterThanOrEqual(2);
    for (const l of ["en-US", "en-GB", "es-ES", "hi-IN", "gu-IN", "fr-FR", "de-DE", "pt-BR", "ja-JP", "ko-KR", "zh-CN", "ar-SA", "it-IT"]) expect(langs).toContain(l);
    expect(NEURAL_VOICES.find((v) => v.id === "en-US-AriaNeural")).toEqual({ id: "en-US-AriaNeural", name: "Aria", lang: "en-US", gender: "female" });
    expect(isNeuralVoice("en-US-AriaNeural")).toBe(true);
    expect(isNeuralVoice("en-US-Nope")).toBe(false);
    expect(neuralVoiceLang("gu-IN-DhwaniNeural")).toBe("gu-IN");
    expect(neuralVoiceLang("x")).toBeUndefined();
  });
  it("finds voices by exact tag, base language, or falls back", () => {
    expect(neuralVoicesFor("en-GB").every((v) => v.lang === "en-GB")).toBe(true);
    expect(neuralVoicesFor("EN_gb")).toHaveLength(3);
    expect(new Set(neuralVoicesFor("en-AU").map((v) => v.lang))).toEqual(new Set(["en-US", "en-GB"]));
    expect(neuralVoicesFor("es-MX").map((v) => v.lang)).toEqual(["es-ES", "es-ES"]);
    expect(neuralVoicesFor("")).toEqual(neuralVoicesFor("en-US"));
    expect(neuralVoicesFor("xx-YY")).toEqual([]);
  });
  it("picks a stable default inside the language", () => {
    expect(defaultNeuralVoice("hi-IN", "agent-1")).toEqual(defaultNeuralVoice("hi-IN", "agent-1"));
    for (const seed of ["", "a", "b", "agent-7", "zzz"]) expect(defaultNeuralVoice("fr-FR", seed).lang).toBe("fr-FR");
    expect(defaultNeuralVoice("xx", "s").lang).toBe("en-US");
    const picks = new Set(Array.from({ length: 40 }, (_, i) => defaultNeuralVoice("en-US", `seed${i}`).id));
    expect(picks.size).toBeGreaterThan(1);
  });
});

describe("protocol helpers", () => {
  it("makes the Sec-MS-GEC token", () => {
    const t = Date.UTC(2026, 0, 1, 0, 1, 0);
    expect(secMsGec(t)).toMatch(/^[0-9A-F]{64}$/);
    expect(secMsGec(t + 60_000)).toBe(secMsGec(t));
    expect(secMsGec(t + 5 * 60_000)).not.toBe(secMsGec(t));
  });
  it("maps speed to a prosody rate", () => {
    expect(prosodyRate(0.75)).toBe("-25%"); expect(prosodyRate(1)).toBe("+0%");
    expect(prosodyRate(1.15)).toBe("+15%"); expect(prosodyRate(2)).toBe("+100%");
  });
  it("builds escaped SSML with voice and language", () => {
    const ssml = buildSsml(`<script>&"'\u0007x`, "gu-IN-DhwaniNeural", 1.15);
    expect(ssml).toContain("xml:lang='gu-IN'");
    expect(ssml).toContain("<voice name='gu-IN-DhwaniNeural'>");
    expect(ssml).toContain("rate='+15%'");
    expect(ssml).toContain("&lt;script&gt;&amp;&quot;&apos; x");
    expect(ssml).not.toContain("<script>");
    expect(ssml).not.toContain("\u0007");
  });
});

/** A fake socket that records what was sent and lets a test play the service's side. */
function fakeSocket() {
  const h: Record<string, (...a: never[]) => void> = {};
  const sent: string[] = [];
  const s = {
    sent, terminated: 0, closed: 0,
    on(e: string, cb: (...a: never[]) => void) { h[e] = cb; return s; },
    send(d: string) { sent.push(d); },
    close() { s.closed++; },
    terminate() { s.terminated++; },
    emit(e: string, ...a: unknown[]) { (h[e] as (...x: unknown[]) => void)?.(...a); },
    audio(bytes: number[], path = "audio") {
      const head = Buffer.from(`X-RequestId:1\r\nContent-Type:audio/mpeg\r\nPath:${path}\r\n`);
      const len = Buffer.alloc(2); len.writeUInt16BE(head.length);
      s.emit("message", Buffer.concat([len, head, Buffer.from(bytes)]), true);
    },
    text(t: string) { s.emit("message", Buffer.from(t), false); },
    end() { s.text("X-RequestId:1\r\nPath:turn.end\r\n\r\n{}"); },
  };
  return s;
}
const run = (o: Partial<Parameters<typeof synthesizeNeural>[0]> = {}) => {
  const sock = fakeSocket();
  let url = "", headers: Record<string, string> = {};
  const p = synthesizeNeural({ text: "Hello there", voice: "en-US-AriaNeural", speed: 1, connect: (u, hd) => { url = u; headers = hd; return sock as unknown as SocketLike; }, ...o });
  return { sock, p, info: () => ({ url, headers }) };
};

describe("synthesizeNeural", () => {
  afterEach(() => vi.useRealTimers());
  it("sends config then SSML and assembles only audio frames", async () => {
    const { sock, p, info } = run({ speed: 1.5 });
    sock.emit("open");
    expect(sock.sent).toHaveLength(2);
    expect(sock.sent[0]).toContain("Path:speech.config");
    expect(sock.sent[0]).toContain("audio-24khz-48kbitrate-mono-mp3");
    expect(sock.sent[1]).toContain("Path:ssml");
    expect(sock.sent[1]).toContain("rate='+50%'");
    expect(sock.sent[1]).toContain("Hello there");
    sock.audio([1, 2]); sock.audio([9, 9], "response"); sock.text("Path:turn.start"); sock.audio([3]);
    sock.end();
    expect([...await p]).toEqual([1, 2, 3]);
    expect(sock.closed).toBe(1);
    expect(info().url).toMatch(/^wss:\/\/speech\.platform\.bing\.com\/consumer\/speech\/synthesize\/readaloud\/edge\/v1\?TrustedClientToken=6A5AA1D4EAFF4E9FB37E23D68491D6F4&Sec-MS-GEC=[0-9A-F]{64}&Sec-MS-GEC-Version=1-130\.0\.2849\.68&ConnectionId=[0-9a-f]{32}$/);
    expect(info().headers.Origin).toBe("chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold");
  });
  it("rejects when no audio arrives", async () => {
    const { sock, p } = run(); sock.emit("open"); sock.end();
    await expect(p).rejects.toThrow();
  });
  it("rejects and terminates on early close, error, abort, size and timeout without leaking text", async () => {
    let r = run(); r.sock.emit("open"); r.sock.audio([1]); r.sock.emit("close");
    await expect(r.p).rejects.toThrow(/closed/); expect(r.sock.terminated).toBe(1);

    r = run(); r.sock.emit("error", new Error("boom Hello there"));
    const err = await r.p.catch((e: Error) => e);
    expect((err as Error).message).not.toContain("Hello"); expect(r.sock.terminated).toBe(1);

    const ctl = new AbortController();
    r = run({ signal: ctl.signal }); r.sock.emit("open"); ctl.abort();
    await expect(r.p).rejects.toThrow(/Aborted/); expect(r.sock.terminated).toBe(1);

    r = run({ maxBytes: 3 }); r.sock.emit("open"); r.sock.audio([1, 2]); r.sock.audio([3, 4]);
    await expect(r.p).rejects.toThrow(/large/); expect(r.sock.terminated).toBe(1);

    vi.useFakeTimers();
    r = run({ timeoutMs: 1000 }); r.sock.emit("open");
    const done = expect(r.p).rejects.toThrow(/Timed out/);
    await vi.advanceTimersByTimeAsync(1001); await done;
    expect(r.sock.terminated).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("clears its timer after success and rejects an already-aborted signal before connecting", async () => {
    vi.useFakeTimers();
    const { sock, p } = run(); sock.emit("open"); sock.audio([1]); sock.end(); await p;
    expect(vi.getTimerCount()).toBe(0);
    const connect = vi.fn();
    const ctl = new AbortController(); ctl.abort();
    await expect(synthesizeNeural({ text: "Hi", voice: "en-US-AriaNeural", speed: 1, signal: ctl.signal, connect })).rejects.toThrow();
    expect(connect).not.toHaveBeenCalled();
  });
  it("validates before connecting", async () => {
    const connect = vi.fn();
    const base = { text: "Hi", voice: "en-US-AriaNeural", speed: 1, connect };
    await expect(synthesizeNeural({ ...base, voice: "en-US-Evil" })).rejects.toThrow();
    await expect(synthesizeNeural({ ...base, speed: 3 })).rejects.toThrow();
    await expect(synthesizeNeural({ ...base, speed: 0.5 })).rejects.toThrow();
    await expect(synthesizeNeural({ ...base, text: "   " })).rejects.toThrow();
    await expect(synthesizeNeural({ ...base, text: "x".repeat(1501) })).rejects.toThrow();
    expect(connect).not.toHaveBeenCalled();
  });
});

let built: Awaited<ReturnType<typeof buildHub>>, dir: string, owner: string;
async function api(method: "GET" | "POST" | "PUT" | "PATCH", url: string, body?: object, token = owner) {
  return built.app.inject({ method, url, headers: token ? { authorization: `Bearer ${token}` } : {}, payload: body });
}
describe("natural voices over the API", () => {
  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "wisp-neural-"));
    built = await buildHub({ dataDir: dir, setupCode: false });
    owner = (await api("POST", "/api/setup", { email: "me@example.com", name: "Me", password: "password123", features: "everything", workspaceName: "Lab" }, "")).json().token;
  });
  beforeEach(() => { impl.fn = undefined; });
  afterEach(() => { vi.unstubAllGlobals(); impl.fn = undefined; });
  afterAll(async () => { await built.app.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const speak = { kind: "speak", provider: "neural", text: "Hello", voice: "en-US-AriaNeural" };

  it("needs sign-in", async () => {
    expect((await api("POST", "/api/voice/audio", speak, "")).statusCode).toBe(401);
  });
  it("speaks with no saved keys and passes voice, speed and text on", async () => {
    const fn = vi.fn(async (_o: unknown) => Buffer.from([7, 8, 9]));
    impl.fn = fn;
    const res = await api("POST", "/api/voice/audio", { ...speak, speed: 1.25 });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("audio/mpeg");
    expect(res.headers["cache-control"]).toBe("no-store");
    expect([...res.rawPayload]).toEqual([7, 8, 9]);
    expect(fn.mock.calls[0][0]).toMatchObject({ text: "Hello", voice: "en-US-AriaNeural", speed: 1.25 });
    await api("POST", "/api/voice/audio", speak);
    expect(fn.mock.calls[1][0]).toMatchObject({ speed: 1 });
  });
  it("rejects bad requests", async () => {
    const fn = vi.fn(async (_o: unknown) => Buffer.from([1]));
    impl.fn = fn;
    for (const bad of [
      { ...speak, voice: "en-US-HackerNeural" }, { ...speak, speed: 2.5 }, { ...speak, speed: 0.5 },
      { ...speak, text: "x".repeat(1501) }, { ...speak, extra: 1 },
    ]) expect((await api("POST", "/api/voice/audio", bad)).statusCode).toBe(400);
    expect(fn).not.toHaveBeenCalled();
  });
  it("falls back cleanly when the service fails, without echoing the text", async () => {
    impl.fn = async () => { throw new Error("upstream said: secret words"); };
    const res = await api("POST", "/api/voice/audio", { ...speak, text: "secret words" });
    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({ error: "Natural voices couldn't be reached. Using this device's voice." });
    expect(res.body).not.toContain("secret words");
  });
  it("aborts the synthesis when the caller goes away", async () => {
    let signal: AbortSignal | undefined;
    impl.fn = async (o) => { signal = (o as { signal: AbortSignal }).signal; return Buffer.from([1]); };
    await api("POST", "/api/voice/audio", speak);
    expect(signal).toBeInstanceOf(AbortSignal);
  });
  it("sends OpenAI speed only when it isn't 1, and passes the listen language", async () => {
    await api("PUT", "/api/voice/settings", { listen: "device", speak: "device", openaiKey: "sk-test-1234", elevenlabsKey: "" });
    const fetcher = vi.fn(async (_url: string, init: RequestInit) =>
      new Response(typeof init.body === "string" ? new Uint8Array([1]) : JSON.stringify({ text: "ok" })));
    vi.stubGlobal("fetch", fetcher);
    const oa = { kind: "speak", provider: "openai", text: "Hello", voice: "coral" };
    await api("POST", "/api/voice/audio", oa);
    await api("POST", "/api/voice/audio", { ...oa, speed: 1.5 });
    expect(JSON.parse(fetcher.mock.calls[0][1].body as string)).not.toHaveProperty("speed");
    expect(JSON.parse(fetcher.mock.calls[1][1].body as string).speed).toBe(1.5);

    const listen = { kind: "listen", audio: "YXVkaW8=", mime: "audio/webm" };
    await api("POST", "/api/voice/audio", { ...listen, language: "gu" });
    expect((fetcher.mock.calls[2][1].body as FormData).get("language")).toBe("gu");
    await api("POST", "/api/voice/audio", listen);
    expect((fetcher.mock.calls[3][1].body as FormData).has("language")).toBe(false);
    expect((await api("POST", "/api/voice/audio", { ...listen, language: "en-US" })).statusCode).toBe(400);
    expect((await api("POST", "/api/voice/audio", { ...listen, language: "../x" })).statusCode).toBe(400);
    expect(fetcher).toHaveBeenCalledTimes(4);
  });
  it("saves speak=neural without keys and keeps a per-agent natural voice", async () => {
    const res = await api("PUT", "/api/voice/settings", { listen: "device", speak: "neural", openaiKey: "", elevenlabsKey: "" });
    expect(res.statusCode).toBe(200);
    expect(res.json().speak).toBe("neural");
    const agent = (await api("POST", "/api/agents", { handle: "natural", name: "Natural", harness: "custom" })).json();
    const voice = { neural: "hi-IN-SwaraNeural" };
    expect((await api("PATCH", `/api/agents/${agent.id}`, { settings: { voice } })).statusCode).toBe(200);
    const agents = (await api("GET", "/api/agents")).json();
    expect(agents.find((a: { id: string }) => a.id === agent.id).settings.voice).toEqual(voice);
  });
});
