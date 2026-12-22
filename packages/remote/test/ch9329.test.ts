import { describe, expect, it } from "vitest";
import { absoluteMouseReport, CMD, encodeFrame, FrameParser, keyboardReport, Kvm, relativeMouseReport } from "../src/ch9329.ts";
import { FakeBox } from "../src/fake.ts";
import { hex, RELEASE_KEYS, started } from "./util.ts";

// the worked examples in WCH's manual (CH9329 串口通信协议 V1.0, sections 2.2.1 to 2.2.5)
describe("frames as the manual writes them", () => {
  it("keyboard", () => {
    expect(hex(encodeFrame(CMD.keyboard, keyboardReport(0, [0x04])))).toBe("57 ab 00 02 08 00 00 04 00 00 00 00 00 10");
    expect(hex(encodeFrame(CMD.keyboard, keyboardReport(0x02, [0x04])))).toBe("57 ab 00 02 08 02 00 04 00 00 00 00 00 12");
    expect(hex(encodeFrame(CMD.keyboard, keyboardReport(0)))).toBe(RELEASE_KEYS);
    expect(() => keyboardReport(0, [1, 2, 3, 4, 5, 6, 7])).toThrow();
  });

  it("get info", () => {
    expect(hex(encodeFrame(CMD.info))).toBe("57 ab 00 01 00 03");
  });

  it("absolute mouse", () => {
    expect(hex(encodeFrame(CMD.mouseAbsolute, absoluteMouseReport(1, 0, 0)))).toBe("57 ab 00 04 07 02 01 00 00 00 00 00 10");
    expect(hex(encodeFrame(CMD.mouseAbsolute, absoluteMouseReport(0, 320, 533)))).toBe("57 ab 00 04 07 02 00 40 01 15 02 00 67");
    expect(hex(encodeFrame(CMD.mouseAbsolute, absoluteMouseReport(0, 3097, 2667)))).toBe("57 ab 00 04 07 02 00 19 0c 6b 0a 00 a9");
    expect([...absoluteMouseReport(0, -5, 99999, -1)]).toEqual([2, 0, 0, 0, 0xff, 0x0f, 0xff]);
  });

  it("relative mouse", () => {
    expect(hex(encodeFrame(CMD.mouseRelative, relativeMouseReport(0, -3, 0)))).toBe("57 ab 00 05 05 01 00 fd 00 00 0a");
    expect(hex(encodeFrame(CMD.mouseRelative, relativeMouseReport(0, 0, 5)))).toBe("57 ab 00 05 05 01 00 00 05 00 12");
    expect([...relativeMouseReport(7, 1000, -1000, 1)]).toEqual([1, 7, 127, 0x81, 1]);
  });
});

describe("reading replies", () => {
  const a = encodeFrame(0x81, [0x31, 1, 0, 0, 0, 0, 0, 0]);
  const b = encodeFrame(0x82, [0]);
  const cmds = (p: FrameParser, bytes: number[] | Uint8Array) => p.push(Uint8Array.from(bytes)).map((f) => f.cmd);

  it("copes with split and joined bytes", () => {
    for (let cut = 1; cut < a.length; cut++) {
      const p = new FrameParser();
      expect(cmds(p, a.slice(0, cut))).toEqual([]);
      expect(cmds(p, [...a.slice(cut), ...b])).toEqual([0x81, 0x82]);
    }
  });

  it("skips noise, a bad checksum and an impossible length, and finds the next frame", () => {
    const badSum = [...b.slice(0, -1), (b[b.length - 1] + 1) & 0xff];
    const badLength = [0x57, 0xab, 0x00, 0x82, 0xff, 0x00];
    const truncated = a.slice(0, 7);
    const p = new FrameParser();
    expect(cmds(p, [0, 1, 0x57, 0x57, ...badSum, ...badLength, ...b])).toEqual([0x82]);
    // a cut-off frame swallows bytes until its checksum fails, then gives them back
    expect(cmds(p, [...truncated, ...b, ...b, ...b])).toEqual([0x82, 0x82, 0x82]);
  });

  it("never throws on random bytes", () => {
    const p = new FrameParser();
    let seed = 7;
    for (let i = 0; i < 2000; i++) {
      const bytes = Array.from({ length: (seed % 9) + 1 }, () => ((seed = (seed * 48271) % 2147483647), seed % 3 ? seed % 256 : 0x57));
      p.push(Uint8Array.from(bytes));
    }
    p.reset();
    expect(cmds(p, b)).toEqual([0x82]);
  });
});

describe("the box", () => {
  it("releases everything on start, then reads the status", async () => {
    const box = new FakeBox();
    box.modifiers = 1;
    box.relButtons = 1;
    box.absButtons = 1;
    const kvm = new Kvm(box);
    expect(await kvm.start()).toEqual({ connected: true, keyboardSeen: true, capsLock: false, numLock: true });
    expect(box.anythingDown()).toBe(false);
    expect(box.frames).toHaveLength(4);
    expect(box.bad).toEqual([]);
  });

  it("reads replies that arrive in pieces", async () => {
    const box = new FakeBox();
    box.messy = true;
    box.capsLock = true;
    const kvm = new Kvm(box);
    expect((await kvm.start()).capsLock).toBe(true);
    await kvm.tap(0, [0x04]);
    expect(box.presses).toEqual([{ modifiers: 0, usage: 4 }]);
  });

  it("sends one command at a time", async () => {
    let open = 0;
    let most = 0;
    const box = new FakeBox();
    const write = box.write.bind(box);
    let reply: (b: Uint8Array) => void = () => {};
    box.onData = (cb) => (reply = cb);
    box.write = (bytes) => {
      most = Math.max(most, ++open);
      setTimeout(() => {
        open--;
        reply(bytes[3] === 1 ? encodeFrame(0x81, [0x31, 1, 0, 0, 0, 0, 0, 0]) : encodeFrame(bytes[3] | 0x80, [0]));
      }, 2);
      write(bytes);
    };
    const kvm = new Kvm(box);
    await Promise.all([kvm.tap(0, [4]), kvm.tap(0, [5]), kvm.click(), kvm.status()]);
    expect(most).toBe(1);
  });

  it("keeps only the newest move while one is waiting, without moving past a press", async () => {
    const { box, kvm } = await started();
    const moves = [1, 2, 3, 4, 5].map((i) => kvm.move(i * 10, i * 10));
    const down = kvm.buttonDown("left");
    const after = [kvm.move(100, 100), kvm.move(200, 200)];
    await Promise.all([...moves, down, ...after]);
    expect(box.frames).toHaveLength(3);
    expect(box.clicks).toEqual([{ button: 1, x: 50, y: 50 }]);
    expect([box.x, box.y, box.absButtons]).toEqual([200, 200, 1]);
    await kvm.releaseAll();
    expect(box.anythingDown()).toBe(false);
  });

  it("adds up relative moves and splits ones too big for a report", async () => {
    const { box, kvm } = await started();
    await Promise.all([kvm.moveBy(100, 0), kvm.moveBy(100, -10), kvm.moveBy(100, -10)]);
    expect(box.frames.map((f) => f.split(" ").slice(7, 9).join(" "))).toEqual(["7f ec", "7f 00", "2e 00"]);
  });

  it("releases every key on close", async () => {
    const { box, kvm } = await started();
    await kvm.keyDown(0xe0);
    await kvm.keyDown(0x04);
    await kvm.buttonDown("left");
    expect(box.anythingDown()).toBe(true);
    await kvm.close();
    expect(box.anythingDown()).toBe(false);
    expect(box.closed).toBe(true);
    await expect(kvm.tap(0, [4])).rejects.toThrow(/closed/);
    expect((await kvm.status()).connected).toBe(false);
  });

  it("releases every key when a command fails or goes unanswered, and drops what was waiting", async () => {
    for (const mode of ["error", "silent"] as const) {
      const { box, kvm } = await started();
      await kvm.keyDown(0xe0);
      if (mode === "error") box.failNext = 1;
      else box.silent = true;
      const failed = kvm.keyDown(0x04);
      const queued = kvm.keyDown(0x05);
      await expect(failed).rejects.toThrow(mode === "error" ? /couldn't do it/ : /didn't answer/);
      await expect(queued).rejects.toThrow(/stopped/);
      expect(box.frames.filter((f) => f === RELEASE_KEYS)).toHaveLength(1);
      if (mode === "error") expect(box.anythingDown()).toBe(false);
    }
  });

  it("releases later when the release itself couldn't be confirmed", async () => {
    const { box, kvm } = await started();
    await kvm.keyDown(0xe0);
    box.silent = true;
    expect(await kvm.releaseAll()).toBe(false);
    box.silent = false;
    box.frames.length = 0;
    await kvm.tap(0, [4]);
    expect(box.frames[0]).toBe(RELEASE_KEYS);
    expect(box.anythingDown()).toBe(false);
  });

  it("sees the hands-off switch, and releases when the keyboard comes back", async () => {
    const { box, kvm } = await started();
    const seen: boolean[] = [];
    kvm.onStatus((s) => seen.push(s.keyboardSeen));
    await kvm.keyDown(0xe0);
    box.seen = false;
    expect((await kvm.status()).keyboardSeen).toBe(false);
    box.seen = true;
    box.frames.length = 0;
    await kvm.status();
    expect(box.frames).toContain(RELEASE_KEYS);
    expect(box.anythingDown()).toBe(false);
    expect(seen).toEqual([false, true]);
  });

  it("releaseAll goes ahead of waiting input, and ends the session that was typing", async () => {
    const { box, kvm } = await started();
    const session = kvm.session();
    const first = session.keyDown(0xe0);
    await first;
    const waiting = session.keyDown(0x04);
    const released = kvm.releaseAll();
    await expect(waiting).rejects.toThrow(/released/);
    expect(await released).toBe(true);
    await expect(session.tap(0, [4])).rejects.toThrow(/stopped/);
    expect(box.presses).toEqual([]);
    expect(box.anythingDown()).toBe(false);
    await kvm.tap(0, [4]);
    expect(box.presses).toHaveLength(1);
  });

  it("releases and finishes when the box is unplugged or the port stops writing", async () => {
    for (const how of ["unplug", "write"] as const) {
      const { box, kvm } = await started();
      let closed = 0;
      kvm.onClose(() => closed++);
      await kvm.keyDown(0xe0);
      if (how === "unplug") {
        // the port reports it's gone while writes still get through: the release is still sent
        box.frames.length = 0;
        box.loseReading();
        expect(box.frames[0]).toBe(RELEASE_KEYS);
        expect(box.anythingDown()).toBe(false);
      } else {
        box.closed = true;
        await expect(kvm.tap(0, [4])).rejects.toThrow(/unplugged/);
      }
      expect(closed).toBe(1);
      expect(kvm.held()).toBe(false);
      expect(kvm.lastStatus.connected).toBe(false);
      await expect(kvm.keyDown(4)).rejects.toThrow(/closed/);
    }
  });

  it("lets go of anything held too long with no input (a lost key-up)", async () => {
    const { box, kvm } = await started({ maxHoldMs: 40 });
    await kvm.keyDown(0xe0);
    // a screen asking for the status doesn't keep it alive
    const polling = setInterval(() => void kvm.status(), 10);
    await new Promise((r) => setTimeout(r, 150));
    clearInterval(polling);
    expect(box.anythingDown()).toBe(false);
  });

  it("does not crash on input nobody awaits", async () => {
    const { box, kvm } = await started();
    box.silent = true;
    void kvm.move(1, 1);
    void kvm.keyDown(4);
    await kvm.close();
    void kvm.tap(0, [4]);
    await new Promise((r) => setTimeout(r, 10));
  });
});
