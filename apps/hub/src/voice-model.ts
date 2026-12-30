// Bubble's own voice (packages/core/src/bubble-voices.ts): the hub gets its files once, checks each
// against its fingerprint, and hands them to the apps, which speak with them on the person's own device.
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import type { ReadableStream as WebStream } from "node:stream/web";
import type { FastifyInstance } from "fastify";
import { VOICE_FILES, VOICE_MODEL, type VoiceFile } from "@bubble-ai/core";

export interface VoiceModelStatus {
  state: "none" | "getting" | "ready" | "failed";
  got: number;
  total: number;
  error?: string;
}
/** One file with nothing arriving for this long is given up on; trying again carries on with the next file. */
const STALL_MS = 60_000;
/** After it failed, a call doesn't try again at once. */
const RETRY_MS = 60_000;

export class VoiceModel {
  readonly dir: string;
  private going: Promise<void> | null = null;
  private got = 0;
  private error = "";
  private failedAt = 0;
  private complete = false;

  constructor(dataDir: string, private files: readonly VoiceFile[] = VOICE_FILES, private fetcher: typeof fetch = (...a) => fetch(...a)) {
    this.dir = path.join(dataDir, "voice-model", VOICE_MODEL);
  }

  private at(f: VoiceFile) {
    return path.join(this.dir, f.name);
  }
  /** Files are only given their name once checked, so one that's there with its size is whole. */
  private has(f: VoiceFile) {
    try {
      return fs.statSync(this.at(f)).size === f.bytes;
    } catch {
      return false;
    }
  }

  status(): VoiceModelStatus {
    const total = this.files.reduce((n, f) => n + f.bytes, 0);
    this.complete ||= this.files.every((f) => this.has(f));
    if (this.complete) return { state: "ready", got: total, total };
    return { state: this.going ? "getting" : this.error ? "failed" : "none", got: this.got, total, ...(this.error && !this.going ? { error: this.error } : {}) };
  }

  /** Get what's missing. One at a time however often it's asked; never throws, see status(). */
  get(): VoiceModelStatus {
    const now = this.status();
    if (now.state === "ready" || now.state === "getting" || (this.error && Date.now() - this.failedAt < RETRY_MS)) return now;
    this.error = "";
    this.going = this.download()
      .catch((err) => {
        this.error = (err as Error).message.slice(0, 300);
        this.failedAt = Date.now();
      })
      .finally(() => (this.going = null));
    return this.status();
  }
  /** Resolves when what is being got is there, or isn't coming. */
  async settled() {
    await this.going;
    return this.status();
  }

  private async download() {
    await fsp.mkdir(this.dir, { recursive: true, mode: 0o700 });
    this.got = 0;
    // the small ones first: a voice that's picked doesn't wait for another try at the model
    for (const f of [...this.files].sort((a, b) => a.bytes - b.bytes)) {
      if (!this.has(f)) await this.one(f);
      else this.got += f.bytes;
    }
  }

  private async one(f: VoiceFile) {
    const part = `${this.at(f)}.${process.pid}.part`;
    const stop = new AbortController();
    let timer = setTimeout(() => stop.abort(), STALL_MS);
    const before = this.got;
    try {
      const res = await this.fetcher(f.url, { signal: stop.signal });
      if (!res.ok || !res.body) throw new Error(`Couldn't download Bubble's voice (${res.status})`);
      const hash = crypto.createHash("sha256");
      const out = await fsp.open(part, "w", 0o600);
      try {
        let size = 0;
        for await (const chunk of Readable.fromWeb(res.body as WebStream<Uint8Array>)) {
          clearTimeout(timer);
          timer = setTimeout(() => stop.abort(), STALL_MS);
          size += chunk.length;
          if (size > f.bytes) throw new Error("Bubble's voice didn't arrive as expected");
          hash.update(chunk);
          await out.write(chunk);
          this.got = before + size;
        }
        if (size !== f.bytes || hash.digest("hex") !== f.sha256) throw new Error("Bubble's voice didn't arrive as expected");
      } finally {
        await out.close();
      }
      await fsp.rename(part, this.at(f));
    } catch (err) {
      this.got = before;
      await fsp.rm(part, { force: true });
      throw stop.signal.aborted ? new Error("Downloading Bubble's voice stalled") : err;
    } finally {
      clearTimeout(timer);
    }
  }

  /** The path of a file an app asked for: only ones on the list, once checked. */
  file(model: string, name: string): string | null {
    const f = model === VOICE_MODEL ? this.files.find((x) => x.name === name) : undefined;
    return f && this.has(f) ? this.at(f) : null;
  }
}

/**
 * The files themselves, open like the app's own scripts (they're public, the same for everyone, and
 * the voice's loader sends no sign-in). Getting them in the first place takes one: api-voice.ts.
 */
export function serveVoiceModel(app: FastifyInstance, model: VoiceModel) {
  app.get("/voice-model/:model/:name", async (req, reply) => {
    const { model: version, name } = req.params as { model: string; name: string };
    const file = model.file(version, name);
    if (!file) return reply.code(404).send({ error: "not found" });
    reply.header("cache-control", "public, max-age=31536000, immutable").header("content-length", fs.statSync(file).size);
    return reply.type(name.endsWith(".json") ? "application/json" : "application/octet-stream").send(fs.createReadStream(file));
  });
}
