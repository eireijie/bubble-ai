import { afterEach, describe, expect, it, vi } from "vitest";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Fastify from "fastify";
import { VOICE_FILES, VOICE_MODEL, BUBBLE_VOICES, type VoiceFile } from "@bubble-ai/core";
import { VoiceModel, serveVoiceModel } from "../src/voice-model.ts";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
const file = (name: string, body: string): VoiceFile => ({ name, url: `https://voices.example/${name}`, bytes: Buffer.byteLength(body), sha256: crypto.createHash("sha256").update(body).digest("hex") });
const FILES = [file("model.q8.gguf", "the model itself"), file("config.json", "{}")];
const BODY: Record<string, string> = { "model.q8.gguf": "the model itself", "config.json": "{}" };

function fixture(serve: (name: string, n: number) => string | number = (name) => BODY[name]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "voice-model-"));
  dirs.push(dir);
  let n = 0;
  const fetcher = vi.fn(async (url: any) => { const r = serve(String(url).split("/").pop()!, ++n); return typeof r === "number" ? new Response("no", { status: r }) : new Response(r); });
  return { dir, fetcher, make: () => new VoiceModel(dir, FILES, fetcher as never) };
}

describe("Bubble's own voice, kept by the hub", () => {
  it("is downloaded once, however often it's asked for, and is there after a restart", async () => {
    const f = fixture(), m = f.make();
    expect(m.status()).toMatchObject({ state: "none", got: 0, total: 18 });
    m.get();
    expect(m.get().state).toBe("getting");
    expect(await m.settled()).toEqual({ state: "ready", got: 18, total: 18 });
    m.get();
    expect(f.fetcher).toHaveBeenCalledTimes(2);
    expect(f.make().status().state).toBe("ready");
    expect(fs.readdirSync(m.dir).sort()).toEqual(["config.json", "model.q8.gguf"]);
  });

  it("never keeps a file that isn't the one expected", async () => {
    for (const wrong of ["another model..", "the model itself, and more", "short"]) {
      const f = fixture((name) => (name === "model.q8.gguf" ? wrong : BODY[name])), m = f.make();
      m.get();
      expect(await m.settled()).toMatchObject({ state: "failed", error: "Bubble's voice didn't arrive as expected" });
      expect(m.file(VOICE_MODEL, "model.q8.gguf")).toBeNull();
      expect(fs.readdirSync(m.dir)).toEqual(["config.json"]);
    }
  });

  it("says when it couldn't, waits before trying again, and then carries on with what's missing", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const f = fixture((name, n) => (n === 2 ? 503 : BODY[name])), m = f.make();
      m.get();
      expect((await m.settled()).error).toBe("Couldn't download Bubble's voice (503)");
      expect(m.get().state).toBe("failed");
      expect(f.fetcher).toHaveBeenCalledTimes(2);
      vi.setSystemTime(Date.now() + 61_000);
      m.get();
      expect((await m.settled()).state).toBe("ready");
      expect(f.fetcher).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("hands out only its own files, and only of this version", async () => {
    const f = fixture(), m = f.make(), app = Fastify();
    serveVoiceModel(app, m);
    const get = (at: string) => app.inject({ method: "GET", url: at });
    expect((await get(`/voice-model/${VOICE_MODEL}/config.json`)).statusCode).toBe(404);
    m.get();
    await m.settled();
    fs.writeFileSync(path.join(m.dir, "secret.txt"), "x");
    const ok = await get(`/voice-model/${VOICE_MODEL}/model.q8.gguf`);
    expect([ok.statusCode, ok.body, ok.headers["cache-control"]]).toEqual([200, "the model itself", "public, max-age=31536000, immutable"]);
    for (const at of [`/voice-model/other/config.json`, `/voice-model/${VOICE_MODEL}/secret.txt`, `/voice-model/${VOICE_MODEL}/..%2F..%2Fsecret.txt`]) expect((await get(at)).statusCode, at).toBe(404);
    await app.close();
  });

  it("is pinned: every file has one fixed version, a size and a fingerprint", () => {
    expect(VOICE_FILES).toHaveLength(4 + BUBBLE_VOICES.length);
    for (const f of VOICE_FILES) {
      expect(f.url).toMatch(/^https:\/\/huggingface\.co\/(?:gradium\/phonon-(?:31m-en|voices)|pipecat-ai\/smart-turn-v3)\/resolve\/[0-9a-f]{40}\//);
      expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(new Set(VOICE_FILES.map((f) => f.name)).size).toBe(VOICE_FILES.length);
  });
});
