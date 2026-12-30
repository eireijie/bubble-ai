import { execFileSync } from "node:child_process";
import { crc32, deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import type { RunImage } from "@bubble-ai/core";
import { BlindModels, PICTURE_BYTES, PICTURE_SIDE, loadPictures, pictureSize, type Scale } from "../src/pictures.ts";

const chunk = (type: string, data: Buffer) => {
  const body = Buffer.concat([Buffer.from(type), data]);
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(body));
  return Buffer.concat([head, body, tail]);
};
/** A plain grey PNG of a size. */
function png(width: number, height: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 0, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.alloc((width + 1) * height, 0x80))), chunk("IEND", Buffer.alloc(0))]);
}
/** Only as much of a JPEG as says how big it is, padded to a weight. */
const jpeg = (width: number, height: number, bytes = 0) => {
  const b = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]);
  return Buffer.concat([b, Buffer.alloc(Math.max(0, bytes - b.length))]);
};
const heic = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypheic"), Buffer.alloc(20)]);

const image = (fileId: string, mime = "image/png"): RunImage => ({ fileId, name: `${fileId}.png`, mime, size: 1 });
const from = (files: Record<string, Buffer>) => async (id: string) => {
  if (!files[id]) throw new Error("file not found");
  return { data: files[id] };
};
const load = (files: Record<string, Buffer>, scale: Scale | null) => loadPictures(Object.keys(files).map((id) => image(id)), from(files), { scale });

describe("a run's pictures on the device", () => {
  it("reads how big a picture is from the file, not from what its uploader said", () => {
    expect(pictureSize(png(120, 40))).toEqual({ width: 120, height: 40 });
    expect(pictureSize(jpeg(4032, 3024))).toEqual({ width: 4032, height: 3024 });
    expect(pictureSize(Buffer.concat([Buffer.from("GIF89a"), Buffer.from([10, 0, 5, 0]), Buffer.alloc(10)]))).toEqual({ width: 10, height: 5 });
    expect(pictureSize(Buffer.from("<svg onload=alert(1)>, not a picture"))).toBeNull();
  });

  it("sends a small one untouched, under its real type", async () => {
    const small = jpeg(800, 600);
    const [p] = await load({ a: small }, async () => Promise.reject(new Error("shouldn't be scaled")));
    expect(p).toEqual({ fileId: "a", name: "a.png", mime: "image/jpeg", data: small.toString("base64") });
  });

  it("scales a big one down, keeping a screenshot a PNG unless it's too heavy", async () => {
    const asked: unknown[] = [];
    const scale: Scale = async (_, to) => {
      asked.push(to);
      return to.format === "png" ? Buffer.concat([png(10, 10), Buffer.alloc(PICTURE_BYTES)]) : jpeg(1568, 900);
    };
    const got = await load({ shot: png(3000, 1700), photo: jpeg(4032, 3024), phone: heic }, scale);
    expect(got.map((p) => [p.fileId, p.mime])).toEqual([["shot", "image/jpeg"], ["photo", "image/jpeg"], ["phone", "image/jpeg"]]);
    expect(asked).toHaveLength(4);
    expect(asked).toEqual(expect.arrayContaining([{ side: PICTURE_SIDE, format: "png" }, { side: PICTURE_SIDE, format: "jpeg" }]));
  });

  it("where nothing scales pictures, one goes as it is if services take it, and stays a file if not", async () => {
    const got = await load({ photo: jpeg(4032, 3024), heavy: jpeg(4032, 3024, PICTURE_BYTES + 1), huge: jpeg(9000, 200), phone: heic, svg: Buffer.from("<svg>not a picture at all</svg>") }, null);
    expect(got.map((p) => p.fileId)).toEqual(["photo"]);
  });

  it("one that can't be had, or is slow, never holds up the rest", async () => {
    const logged: string[] = [];
    const got = await loadPictures([image("gone"), image("slow"), image("here")], (id) => (id === "slow" ? new Promise(() => {}) : from({ here: png(5, 5) })(id)), { scale: null, fetchMs: 50, log: (l) => logged.push(l) });
    expect(got.map((p) => p.fileId)).toEqual(["here"]);
    expect(logged).toEqual(["couldn't get picture gone: file not found", "couldn't get picture slow: it took too long"]);
    const stop = new AbortController();
    const waiting = loadPictures([image("slow")], () => new Promise(() => {}), { signal: stop.signal });
    stop.abort();
    expect(await waiting).toEqual([]);
  });

  it.runIf(process.platform === "darwin")("a Mac scales with what it comes with", async () => {
    expect(execFileSync("which", ["sips"]).toString()).toContain("sips");
    const [p] = await loadPictures([image("big")], from({ big: png(3200, 1000) }));
    expect(p.mime).toBe("image/png");
    expect(pictureSize(Buffer.from(p.data, "base64"))).toEqual({ width: 1568, height: 490 });
  });

  it("remembers a model that can't see, for a day, but not one bad picture", () => {
    let now = 0;
    const b = new BlindModels(() => now);
    expect(b.refused("m", "overloaded")).toBe(false);
    expect(b.refused("m", "Could not process image")).toBe(true);
    expect(b.has("m")).toBe(false);
    expect(b.refused("m", "400: this model does not support image input")).toBe(true);
    expect([b.has("m"), b.has("other")]).toEqual([true, false]);
    now = 25 * 60 * 60_000;
    expect(b.has("m")).toBe(false);
  });
});
