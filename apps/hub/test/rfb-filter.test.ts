import { beforeAll, describe, expect, it } from "vitest";
import { RfbFilter, RfbRefused } from "../src/rfb-filter.ts";

/** noVNC's own message builders and encodings list, so the stream here is exactly what a viewer sends. */
let RFB: any;

beforeAll(async () => {
  // what noVNC looks for in a browser as it loads; nothing here draws
  const g = globalThis as Record<string, any>;
  g.window ??= { console, addEventListener() {}, removeEventListener() {} };
  g.document ??= { documentElement: { style: {} }, createElement: () => ({ style: {}, getContext: () => ({}), addEventListener() {} }), addEventListener() {}, removeEventListener() {} };
  g.MutationObserver ??= class {
    observe() {}
    disconnect() {}
  };
  const spec = "@novnc/novnc"; // named, not imported: it has no types
  RFB = (await import(/* @vite-ignore */ spec)).default;
});

const EMPTY = Buffer.alloc(0);
/** Equal bytes, checked cheaply: these loops compare tens of thousands of streams. */
const same = (got: Buffer, want: Buffer, why: string) => {
  if (!got.equals(want)) expect({ why, got: got.toString("hex") }).toEqual({ why, got: want.toString("hex") });
};
const u8 = (b: Uint8Array) => Buffer.from(b.buffer, b.byteOffset, b.byteLength);

/** One message as noVNC writes it. */
function msg(build: (sock: any) => void): Buffer {
  const out: number[] = [];
  const sock = {
    sQpush8: (v: number) => void out.push(v & 0xff),
    sQpush16: (v: number) => void out.push((v >> 8) & 0xff, v & 0xff),
    sQpush32: (v: number) => void out.push((v >>> 24) & 0xff, (v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff),
    sQpushBytes: (b: Uint8Array) => b.forEach((v) => out.push(v)),
    sQpushString: (s: string) => Buffer.from(s, "latin1").forEach((v) => out.push(v)),
    flush() {},
  };
  build(sock);
  return Buffer.from(out);
}

const M = () => RFB.messages;
const keyEvent = (keysym: number, down: boolean) => msg((s) => M().keyEvent(s, keysym, down ? 1 : 0));
const qemuKey = (keysym: number, down: boolean, keycode: number) => msg((s) => M().QEMUExtendedKeyEvent(s, keysym, down, keycode));
const pointer = (x: number, y: number, mask: number) => msg((s) => M().pointerEvent(s, x, y, mask));
const extPointer = (x: number, y: number, mask: number) => msg((s) => M().extendedPointerEvent(s, x, y, mask));
const fbur = (incremental: boolean, x = 0, y = 0, w = 1280, h = 800) => msg((s) => M().fbUpdateRequest(s, incremental, x, y, w, h));
const encodingsList = () => msg((s) => RFB.prototype._sendEncodings.call({ _fbDepth: 24, _qualityLevel: 6, _compressionLevel: 2, _sock: s }));
const cut = (text: string) => msg((s) => M().clientCutText(s, Buffer.from(text, "latin1")));

/** A message of the stream: what it is, what it acts on, and how much of it has to arrive before its fate is known. */
interface Part {
  name: string;
  bytes: Buffer;
  /** acts on the computer: only let through while the viewer may */
  input?: boolean;
  /** bytes of it that decide its fate (all of it, unless its body is streamed) */
  decides: number;
  key?: { id: string; down: boolean; up: Buffer };
  mouse?: { buttons: number; x: number; y: number };
}

const part = (name: string, bytes: Buffer, extra: Partial<Part> = {}): Part => ({ name, bytes, decides: bytes.length, ...extra });
const release = (bytes: Buffer, at: number, value: number) => {
  const up = Buffer.from(bytes);
  up[at] = value;
  return up;
};
const plainKey = (keysym: number, down: boolean) => part(`key ${keysym.toString(16)} ${down ? "down" : "up"}`, keyEvent(keysym, down), { input: true, key: { id: `k${keysym}`, down, up: keyEvent(keysym, false) } });
const extKey = (keysym: number, down: boolean, code: number) => part(`qemu ${code} ${down ? "down" : "up"}`, qemuKey(keysym, down, code), { input: true, key: { id: `q${code}`, down, up: qemuKey(keysym, false, code) } });
const move = (x: number, y: number, mask: number) => part(`pointer ${x},${y} ${mask}`, pointer(x, y, mask), { input: true, mouse: { buttons: mask, x, y } });

/** noVNC's side of a connection: the handshake, then what it sends while someone uses the screen. */
function session(): Part[] {
  const desktop = msg((s) => M().setDesktopSize(s, 1280, 800, 0, 0));
  const ctrl = 0xffe3;
  return [
    part("version", Buffer.from("RFB 003.008\n", "latin1")),
    part("security", Buffer.from([1])),
    part("client init", Buffer.from([1])),
    part("pixel format", msg((s) => M().pixelFormat(s, 24, true))),
    part("encodings", encodingsList(), { decides: 4 }),
    part("update request", fbur(false)),
    part("continuous updates", msg((s) => M().enableContinuousUpdates(s, true, 0, 0, 1280, 800))),
    part("fence", msg((s) => M().clientFence(s, 0x80000000 | 1, "sync"))),
    part("clipboard caps", msg((s) => M().extendedClipboardCaps(s, [1 << 24, 1 << 25, 1 << 26, 1 << 27, 1 << 28], { extendedClipboardFormatText: 0 }))),
    plainKey(ctrl, true),
    plainKey(0x63, true),
    plainKey(0x63, false),
    extKey(0x61, true, 0x1e),
    extKey(0x61, false, 0x1e),
    move(10, 20, 0),
    move(10, 20, 1),
    part("update request", fbur(true)),
    move(12, 22, 0),
    part("back button", extPointer(30, 40, 0x80), { input: true, mouse: { buttons: 0, x: 30, y: 40 } }),
    part("back button up", extPointer(30, 40, 0), { input: true, mouse: { buttons: 0, x: 30, y: 40 } }),
    part("clipboard", cut("hello"), { input: true, decides: 8 }),
    part("clipboard notify", msg((s) => M().extendedClipboardNotify(s, [1])), { input: true, decides: 12 }),
    part("clipboard request", msg((s) => M().extendedClipboardRequest(s, [1])), { input: true, decides: 12 }),
    part("clipboard provide", msg((s) => M().extendedClipboardProvide(s, [1], ["secret words"])), { input: true, decides: 12 }),
    part("desktop size", desktop, { input: true, decides: 8 }),
    move(50, 60, 1),
    plainKey(0x61, true),
    plainKey(ctrl, false),
  ];
}

/** What the computer should be sent for a part: an extended pointer event as the plain one. */
const relayed = (p: Part) => {
  if (p.bytes[0] !== 5 || !(p.bytes[1] & 0x80)) return p.bytes;
  const plain = Buffer.from(p.bytes.subarray(0, 6));
  plain[1] &= 0x7f;
  return plain;
};

/** The releases for what's held after `parts`: the pointer first, then keys, the last pressed first. */
function releasesAfter(parts: Part[]): Buffer {
  const keys = new Map<string, Buffer>();
  let mouse = { buttons: 0, x: 0, y: 0 };
  for (const p of parts) {
    if (p.key) p.key.down ? keys.set(p.key.id, p.key.up) : keys.delete(p.key.id);
    if (p.mouse) mouse = p.mouse;
  }
  return Buffer.concat([...(mouse.buttons ? [pointer(mouse.x, mouse.y, 0)] : []), ...[...keys.values()].reverse()]);
}

/** Feed `chunks` through a filter whose answer flips when `toggleAt` bytes have gone in (and letGo is called, as the hub does). */
function run(chunks: Buffer[], control: boolean, toggleAt?: number): Buffer {
  let may = control;
  const f = new RfbFilter({ start: "hello", mayInput: () => may });
  const out: Uint8Array[] = [];
  let fed = 0;
  const toggle = () => {
    may = !control;
    if (!may) out.push(f.letGo());
  };
  for (const c of chunks) {
    if (toggleAt === fed) toggle();
    out.push(f.filter(c));
    fed += c.length;
  }
  if (toggleAt === fed) toggle();
  return Buffer.concat(out);
}

/** The stream cut at `at` positions. */
function cutAt(stream: Buffer, ...at: number[]): Buffer[] {
  const points = [0, ...[...new Set(at)].sort((a, b) => a - b), stream.length];
  return points.slice(1).map((end, i) => stream.subarray(points[i], end)).filter((c) => c.length);
}
const bytewise = (stream: Buffer) => Array.from({ length: stream.length }, (_, i) => stream.subarray(i, i + 1));

/** What x11vnc makes of the bytes it's given (it has no extended pointer events): the input it would act on. */
function serverSees(bytes: Buffer, start: "hello" | "init" = "hello"): string[] {
  const seen: string[] = [];
  let at = start === "hello" ? 14 : 1;
  while (at < bytes.length) {
    const b = bytes.subarray(at);
    const sizes: Record<number, () => number> = { 0: () => 20, 2: () => 4 + 4 * b.readUInt16BE(2), 3: () => 10, 4: () => 8, 5: () => 6, 6: () => 8 + Math.abs(b.readInt32BE(4)), 150: () => 10, 248: () => 9 + b[8], 250: () => 4, 251: () => 8 + 16 * b[6], 255: () => 12 };
    const size = sizes[b[0]];
    if (!size) return [...seen, `closed (type ${b[0]})`];
    if (b[0] === 4 || b[0] === 255) seen.push("key");
    if (b[0] === 5) seen.push("pointer");
    if (b[0] === 6 && b.readInt32BE(4) >= 0) seen.push("clipboard");
    if (b[0] === 6 && b.readInt32BE(4) < 0 && !(b.readUInt32BE(8) & 0x01000000)) seen.push("clipboard");
    if (b[0] === 250 || b[0] === 251) seen.push("power or size");
    at += size();
  }
  return seen;
}

describe("a viewer's bytes through the filter", () => {
  it("passes everything while the viewer has control, the extended pointer as the plain one", () => {
    const parts = session();
    const stream = Buffer.concat(parts.map((p) => p.bytes));
    const want = Buffer.concat(parts.map(relayed));
    same(run([stream], true), want, "whole");
    for (let k = 1; k < stream.length; k++) same(run(cutAt(stream, k), true), want, `split at ${k}`);
    same(run(bytewise(stream), true), want, "one byte at a time");
  });

  it("without control passes only what looks: no key, pointer, clipboard or size message, whole or in part", () => {
    const parts = session();
    const stream = Buffer.concat(parts.map((p) => p.bytes));
    const want = Buffer.concat(parts.filter((p) => !p.input).map(relayed));
    same(run([stream], false), want, "whole");
    for (let k = 1; k < stream.length; k++) same(run(cutAt(stream, k), false), want, `split at ${k}`);
    same(run(bytewise(stream), false), want, "one byte at a time");
    expect(serverSees(want)).toEqual([]);
  });

  /** A message's fate is decided by who has control once enough of it is here; releases never cut into one. */
  function changingAt(parts: Part[], control: boolean, at: number): Buffer {
    const out: Buffer[] = [];
    const before: Part[] = [];
    let start = 0;
    let released = false;
    const letGo = () => {
      if (released || !control) return;
      released = true;
      out.push(releasesAfter(before));
    };
    for (const p of parts) {
      const decidedEarly = start + p.decides <= at;
      const may = decidedEarly ? control : !control;
      // control is lost between two messages: what was held goes up there
      if (!decidedEarly) letGo();
      if (!p.input || may) out.push(relayed(p));
      if (decidedEarly && (!p.input || control)) before.push(p);
      // lost midway through a message on its way: they follow it
      if (decidedEarly && at < start + p.bytes.length) letGo();
      start += p.bytes.length;
    }
    letGo();
    return Buffer.concat(out);
  }

  it("keeps to it when control is lost or taken midway, at every position", () => {
    const parts = session();
    const stream = Buffer.concat(parts.map((p) => p.bytes));
    for (const control of [true, false]) {
      for (let p = 0; p <= stream.length; p++) {
        const want = changingAt(parts, control, p);
        same(run(cutAt(stream, p), control, p), want, `control ${control} flips at ${p}`);
        same(run(bytewise(stream), control, p), want, `control ${control} flips at ${p}, one byte at a time`);
      }
    }
  }, 60_000);

  it("keeps to it however the stream is cut while control flips", () => {
    const parts = session();
    const stream = Buffer.concat(parts.map((p) => p.bytes));
    // a flip at each message boundary and in the middle of each message, split at every other byte too
    let start = 0;
    const flips = parts.flatMap((p) => {
      const here = [start, start + Math.floor(p.bytes.length / 2)];
      start += p.bytes.length;
      return here;
    });
    for (const control of [true, false])
      for (const p of flips) {
        const want = changingAt(parts, control, p);
        for (let k = 1; k < stream.length; k++) same(run(cutAt(stream, p, k), control, p), want, `control ${control} flips at ${p}, split at ${k}`);
      }
  }, 60_000);

  it("gives back the same bytes, not a copy, when a whole chunk is allowed", () => {
    const f = new RfbFilter({ start: "init", mayInput: () => true });
    f.filter(Buffer.from([1]));
    const chunk = Buffer.concat([fbur(true), pointer(1, 2, 0), keyEvent(0x61, true), keyEvent(0x61, false)]);
    expect(f.filter(chunk)).toBe(chunk);
  });

  it("streams a big clipboard as it arrives, instead of holding it", () => {
    const f = new RfbFilter({ start: "init", mayInput: () => true });
    f.filter(Buffer.from([1]));
    const text = Buffer.alloc(3 * 1024 * 1024, 0x61);
    const stream = Buffer.concat([msg((s) => M().clientCutText(s, text)), fbur(true)]);
    // each piece comes straight back, the very same bytes: nothing is held
    for (let at = 0; at < stream.length; at += 65_536) {
      const chunk = stream.subarray(at, at + 65_536);
      expect(f.filter(chunk)).toBe(chunk);
    }
  });

  it("says when the computer is being used: a key or the pointer let through, nothing else", () => {
    let may = true;
    let used = 0;
    const f = new RfbFilter({ start: "init", mayInput: () => may, used: () => void used++ });
    f.filter(Buffer.concat([Buffer.from([1]), fbur(true), cut("x")]));
    expect(used).toBe(0);
    f.filter(keyEvent(0x61, true));
    f.filter(pointer(1, 1, 0));
    f.filter(qemuKey(0x61, false, 0x1e));
    expect(used).toBe(3);
    may = false;
    f.filter(keyEvent(0x61, true));
    expect(used).toBe(3);
  });
});

describe("smuggling input past the filter", () => {
  const start = () => [Buffer.from("RFB 003.008\n", "latin1"), Buffer.from([1]), Buffer.from([1])];
  const through = (may: () => boolean, ...chunks: Buffer[]) => {
    const f = new RfbFilter({ start: "hello", mayInput: may });
    const out: Uint8Array[] = [];
    try {
      for (const c of chunks) out.push(f.filter(c));
    } catch (e) {
      if (!(e instanceof RfbRefused)) throw e;
      out.push(e.before);
    }
    return Buffer.concat(out);
  };

  it("never leaves a byte of an extended pointer event for the next message to start in", () => {
    // once in control: an extended event whose extra byte is a KeyEvent's type, if a server read only six
    let may = true;
    const trap = Buffer.from([5, 0x80, 0, 1, 0, 2, 4]);
    // and afterwards an innocent update request, whose numbers would then spell Return (keysym 0xff0d)
    const bait = fbur(true, 0, 0x00ff, 0x0d00, 0);
    const f = new RfbFilter({ start: "init", mayInput: () => may });
    const out = [f.filter(Buffer.from([1])), f.filter(trap)];
    may = false;
    out.push(f.filter(bait));
    expect(Buffer.concat(out)).toEqual(Buffer.concat([Buffer.from([1]), Buffer.from([5, 0, 0, 1, 0, 2]), bait]));
    expect(serverSees(Buffer.concat(out), "init")).toEqual(["pointer"]);
  });

  it("reads a clipboard's body as text, however much it looks like key events", () => {
    const keys = Buffer.concat([keyEvent(0xff0d, true), keyEvent(0xff0d, false)]);
    for (const body of [msg((s) => M().clientCutText(s, keys)), msg((s) => M().clientCutText(s, keys, true)), Buffer.concat([Buffer.from([6, 0, 0, 0, 0x7f, 0xff, 0xff, 0xff]), keys])]) {
      const out = through(() => false, ...start(), body, fbur(true), keyEvent(0x61, true));
      expect(serverSees(out)).toEqual([]);
      const bytewiseOut = through(() => false, ...start(), ...bytewise(Buffer.concat([body, fbur(true)])));
      expect(serverSees(bytewiseOut)).toEqual([]);
    }
  });

  it("passes encodings and fences whose bytes look like key events as what they are", () => {
    // 2 key events' worth of bytes as 4 encodings, and as a fence's payload
    const keys = Buffer.concat([keyEvent(0xff0d, true), keyEvent(0xff0d, false)]);
    const encodings = Buffer.concat([Buffer.from([2, 0, 0, 4]), keys]);
    const fence = Buffer.concat([Buffer.from([248, 0, 0, 0, 0x80, 0, 0, 1, keys.length]), keys]);
    const out = through(() => false, ...start(), encodings, fence);
    expect(out).toEqual(Buffer.concat([...start(), encodings, fence]));
    expect(serverSees(out)).toEqual([]);
  });

  it("isn't fooled by a clipboard that calls itself capabilities but carries text", () => {
    // a provide (compressed text) with the caps bit on: only a bare list of sizes is caps
    const provide = msg((s) => M().extendedClipboardProvide(s, [1], ["rm -rf ~"]));
    const sneaky = Buffer.from(provide);
    sneaky[8] |= 0x01; // the flags' action byte: provide and caps
    expect(through(() => false, ...start(), sneaky)).toEqual(Buffer.concat(start()));
    // a size list that could be read as compressed data (no leading zero) isn't taken either
    const fake = Buffer.from([6, 0, 0, 0, 0xff, 0xff, 0xff, 0xf8, 0x11, 0, 0, 1, 0x78, 0x9c, 0x03, 0x00]);
    expect(through(() => false, ...start(), fake)).toEqual(Buffer.concat(start()));
  });
});

describe("what the filter refuses", () => {
  const refusal = (start: "hello" | "init", ...chunks: (Buffer | number[])[]) => {
    const f = new RfbFilter({ start, mayInput: () => true });
    try {
      for (const c of chunks) f.filter(Buffer.from(c as number[]));
    } catch (e) {
      expect(e).toBeInstanceOf(RfbRefused);
      return { reason: (e as RfbRefused).message, before: (e as RfbRefused).before, again: () => f.filter(fbur(true)) };
    }
    throw new Error("it wasn't refused");
  };

  it("a message type it doesn't relay, with a plain reason and what was fine before it", () => {
    for (const type of [1, 7, 9, 10, 149, 151, 249, 252, 253, 254]) expect(refusal("init", [1], [type, 0, 0, 0]).reason).toContain(`type ${type}`);
    expect(refusal("init", [1], [255, 1, 0, 0]).reason).toContain("255");
    const r = refusal("init", [1], Buffer.concat([fbur(true), Buffer.from([42])]));
    expect(u8(r.before)).toEqual(fbur(true));
    expect(Buffer.byteLength(r.reason)).toBeLessThanOrEqual(120);
    // it stays refused
    expect(r.again).toThrow(RfbRefused);
  });

  it("everything from the moment it can't tell whether the viewer may act, saying so plainly", () => {
    const f = new RfbFilter({
      start: "init",
      mayInput: () => {
        throw new Error(`the database connection is not open${" and on".repeat(40)}`);
      },
    });
    try {
      f.filter(Buffer.concat([Buffer.from([1]), fbur(true), keyEvent(0x61, true)]));
      throw new Error("it passed");
    } catch (e) {
      expect(e).toBeInstanceOf(RfbRefused);
      expect((e as Error).message).toBe("Bubble AI couldn't check who has control.");
      expect(u8((e as RfbRefused).before)).toEqual(Buffer.concat([Buffer.from([1]), fbur(true)]));
    }
    expect(() => f.filter(fbur(true))).toThrow(RfbRefused);
  });

  it("another version of the handshake, a sign-in these computers don't use, a fence too long", () => {
    for (const line of ["RFB 003.006\n", "RFB 004.000\n", "RFB 003.008 ", "GET / HTTP/1"]) expect(refusal("hello", Buffer.from(line, "latin1")).reason).toMatch(/VNC/);
    expect(refusal("hello", Buffer.from("RFB 003.008\n"), [2]).reason).toMatch(/sign-in/);
    expect(refusal("init", [1], [248, 0, 0, 0, 0, 0, 0, 1, 65]).reason).toMatch(/long/);
  });

  it("takes 3.3, which has no security byte, and 3.7", () => {
    for (const [version, security] of [["003.003", []], ["003.007", [1]]] as const) {
      const f = new RfbFilter({ start: "hello", mayInput: () => true });
      const chunk = Buffer.concat([Buffer.from(`RFB ${version}\n`), Buffer.from(security), Buffer.from([0]), fbur(true)]);
      expect(u8(f.filter(chunk))).toEqual(chunk);
    }
  });
});

describe("letting go", () => {
  it("releases what was let through and is still held, once, at the pointer's last place", () => {
    let may = true;
    const f = new RfbFilter({ start: "init", mayInput: () => may });
    expect(f.letGo()).toEqual(EMPTY);
    f.filter(Buffer.concat([Buffer.from([1]), keyEvent(0xffe3, true), keyEvent(0x61, true), keyEvent(0x61, false), qemuKey(0x62, true, 0x30), pointer(100, 200, 1), pointer(101, 201, 1)]));
    may = false;
    expect(u8(f.letGo())).toEqual(Buffer.concat([pointer(101, 201, 0), qemuKey(0x62, false, 0x30), keyEvent(0xffe3, false)]));
    expect(f.letGo()).toEqual(EMPTY);
  });

  it("forgets what was dropped, and what was let go of", () => {
    let may = false;
    const f = new RfbFilter({ start: "init", mayInput: () => may });
    f.filter(Buffer.concat([Buffer.from([1]), keyEvent(0x61, true), pointer(1, 1, 1)]));
    expect(f.letGo()).toEqual(EMPTY);
    may = true;
    // a QEMU key is the same key by its keycode, whatever its keysym said when it went up
    f.filter(Buffer.concat([qemuKey(0x41, true, 0x1e), qemuKey(0x61, false, 0x1e), pointer(1, 1, 1), pointer(1, 1, 0)]));
    expect(f.letGo()).toEqual(EMPTY);
  });

  it("lets go when it finds the person may no longer act, however that happened", () => {
    let may = true;
    const f = new RfbFilter({ start: "init", mayInput: () => may });
    f.filter(Buffer.concat([Buffer.from([1]), keyEvent(0xffe3, true)]));
    may = false;
    // nobody said so (no letGo): the next input is dropped, and what was held comes up in its place
    expect(u8(f.filter(Buffer.concat([pointer(1, 1, 0), fbur(true)])))).toEqual(Buffer.concat([keyEvent(0xffe3, false), fbur(true)]));
    expect(f.letGo()).toEqual(EMPTY);
  });

  it("waits for a message it's passing to end, so it never cuts into it", () => {
    const f = new RfbFilter({ start: "init", mayInput: () => true });
    f.filter(Buffer.concat([Buffer.from([1]), keyEvent(0xffe3, true)]));
    const clip = cut("a long paste");
    f.filter(clip.subarray(0, 12));
    expect(f.letGo()).toEqual(EMPTY);
    expect(u8(f.filter(Buffer.concat([clip.subarray(12), fbur(true)])))).toEqual(Buffer.concat([clip.subarray(12), keyEvent(0xffe3, false), fbur(true)]));
  });

  it("completes a half-sent message when the viewer goes, so the releases are read as releases", () => {
    const f = new RfbFilter({ start: "init", mayInput: () => true });
    f.filter(Buffer.concat([Buffer.from([1]), keyEvent(0xffe3, true)]));
    const clip = cut("0123456789");
    f.filter(clip.subarray(0, 12));
    expect(u8(f.finish())).toEqual(Buffer.concat([Buffer.alloc(6), keyEvent(0xffe3, false)]));
    expect(f.finish()).toEqual(EMPTY);
    // nothing held: nothing to say
    const idle = new RfbFilter({ start: "init", mayInput: () => true });
    idle.filter(Buffer.concat([Buffer.from([1]), clip.subarray(0, 12)]));
    expect(idle.finish()).toEqual(EMPTY);
  });
});
