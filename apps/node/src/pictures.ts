import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { RunImage } from "@bubble-ai/core";
import { modelIsBlind, pictureRefused, type RunPicture } from "@bubble-ai/adapters";
import { jpegSize, must, type Size } from "./computers/driver.ts";

/** The long side models read a picture at: a bigger one only takes longer to send, and is scaled down there. */
export const PICTURE_SIDE = 1568;
/** The most one picture may weigh: 5 MB once it's written as base64, the smallest limit among the model services. */
export const PICTURE_BYTES = 3_750_000;
/** The longest side a service takes at all, for a computer that can't scale pictures. */
const LONGEST_SIDE = 8000;
/** How long a picture may take to arrive before the message goes without it. */
const FETCH_MS = 20_000;

type Kind = "png" | "jpeg" | "gif" | "webp" | "heic";

/** What a picture really is, from its first bytes: a service turns down one whose stated type is wrong, and an uploader states it. */
function kindOf(b: Buffer): Kind | null {
  if (b.length < 16) return null;
  if (b.readUInt32BE(0) === 0x89504e47) return "png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpeg";
  if (b.toString("latin1", 0, 4) === "GIF8") return "gif";
  if (b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") return "webp";
  if (b.toString("latin1", 4, 8) === "ftyp" && /^(hei[cfxms]|hev[cx]|mif1|msf1)$/.test(b.toString("latin1", 8, 12))) return "heic";
  return null;
}

/** Its width and height from its header; null when they can't be read. Exported for tests. */
export function pictureSize(b: Buffer, kind = kindOf(b)): Size | null {
  if (kind === "png" && b.length >= 24) return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  if (kind === "gif") return { width: b.readUInt16LE(6), height: b.readUInt16LE(8) };
  if (kind === "jpeg") return jpegSize(b);
  if (kind === "webp" && b.length >= 30) {
    const chunk = b.toString("latin1", 12, 16);
    if (chunk === "VP8X") return { width: b.readUIntLE(24, 3) + 1, height: b.readUIntLE(27, 3) + 1 };
    if (chunk === "VP8L") return { width: (b.readUInt32LE(21) & 0x3fff) + 1, height: ((b.readUInt32LE(21) >>> 14) & 0x3fff) + 1 };
    if (chunk === "VP8 ") return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
  }
  return null;
}

export type Scale = (data: Buffer, to: { side: number; format: "png" | "jpeg" }) => Promise<Buffer>;

/** `sips` comes with every Mac. Nothing here scales pictures on Windows or Linux, so there they go as they are, or stay files. */
export const scaleOnMac: Scale = async (data, to) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-picture-"));
  const raw = path.join(dir, "raw");
  const out = path.join(dir, "out");
  try {
    await fs.writeFile(raw, data, { mode: 0o600 });
    await must("sips", ["-Z", String(to.side), "-s", "format", to.format, ...(to.format === "jpeg" ? ["-s", "formatOptions", "85"] : []), raw, "--out", out], { timeoutMs: 15_000 });
    return await fs.readFile(out);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
};

/** One picture made ready to send, or null when it can't be (it stays a file the agent opens). */
async function ready(data: Buffer, scale: Scale | null): Promise<{ mime: string; data: Buffer } | null> {
  const kind = kindOf(data);
  if (!kind) return null;
  const size = pictureSize(data, kind);
  const long = size ? Math.max(size.width, size.height) : 0;
  const fits = kind !== "heic" && long > 0 && data.length <= PICTURE_BYTES;
  if (fits && long <= PICTURE_SIDE) return { mime: `image/${kind}`, data };
  if (scale) {
    const side = long > 0 ? Math.min(long, PICTURE_SIDE) : PICTURE_SIDE;
    // a screenshot keeps its sharp edges as a PNG, unless it's too heavy that way
    const formats = kind === "png" || kind === "gif" ? (["png", "jpeg"] as const) : (["jpeg"] as const);
    for (const format of formats) {
      const small = await scale(data, { side, format }).catch(() => null);
      if (small?.length && small.length <= PICTURE_BYTES && kindOf(small) === format) return { mime: `image/${format}`, data: small };
    }
  }
  return fits && long <= LONGEST_SIDE ? { mime: `image/${kind}`, data } : null;
}

/**
 * The pictures of a run, fetched as its agent and made small enough to go with the message. One that
 * can't be had is left out and never holds up the answer: the prompt still names its file.
 */
export async function loadPictures(images: RunImage[], fetchFile: (id: string) => Promise<{ data: Uint8Array }>, opts: { scale?: Scale | null; fetchMs?: number; signal?: AbortSignal; log?: (msg: string) => void } = {}): Promise<RunPicture[]> {
  const scale = opts.scale === undefined ? (process.platform === "darwin" ? scaleOnMac : null) : opts.scale;
  const got = await Promise.all(
    images.map(async (i) => {
      let timer: NodeJS.Timeout | undefined;
      try {
        const late = new Promise<never>((_, no) => {
          timer = setTimeout(() => no(new Error("it took too long")), opts.fetchMs ?? FETCH_MS);
          if (opts.signal?.aborted) no(new Error("the run was stopped"));
          opts.signal?.addEventListener("abort", () => no(new Error("the run was stopped")), { once: true });
        });
        const file = await Promise.race([fetchFile(i.fileId), late]);
        const p = await ready(Buffer.from(file.data), scale);
        if (!p) opts.log?.(`picture ${i.fileId} is too big or of a kind that can't be shown; it stays a file`);
        return p && { fileId: i.fileId, name: i.name, mime: p.mime, data: p.data.toString("base64") };
      } catch (err) {
        opts.log?.(`couldn't get picture ${i.fileId}: ${(err as Error).message}`);
        return null;
      } finally {
        clearTimeout(timer);
      }
    }),
  );
  return got.filter((p): p is RunPicture => !!p);
}

/** How long a model that said it can't see pictures isn't sent any: its service may change what it serves. */
const BLIND_MS = 24 * 60 * 60_000;

/** Models on this device that turned a picture down because they can't see any, so only the first message finds out the hard way. */
export class BlindModels {
  private until = new Map<string, number>();
  constructor(private now: () => number = Date.now) {}

  has(model: string): boolean {
    return (this.until.get(model) ?? 0) > this.now();
  }

  /** A run with pictures failed before it got going. True when it's worth one more try without them. */
  refused(model: string, message: string): boolean {
    if (!pictureRefused(message)) return false;
    if (modelIsBlind(message)) this.until.set(model, this.now() + BLIND_MS);
    return true;
  }
}
