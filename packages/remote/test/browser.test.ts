import { describe, expect, it, vi } from "vitest";
import { chooseCaptureDevice, fitSize, looksLikeCaptureBox, PictureMeter, screenshot, watchPicture, type CanvasLike, type FrameMeta } from "../src/video.ts";
import { chooseSerialPort, releaseOnLostFocus, webSerialPort, type SerialPortLike } from "../src/web-serial.ts";

function fakeSerial() {
  const written: number[][] = [];
  let push!: (b: Uint8Array) => void;
  let end!: () => void;
  const log: string[] = [];
  const port: SerialPortLike = {
    open: async (o) => void log.push(`open ${o.baudRate}`),
    close: async () => void log.push("close"),
    readable: new ReadableStream<Uint8Array>({
      start(c) {
        push = (b) => c.enqueue(b);
        end = () => c.error(new Error("device lost"));
      },
    }),
    writable: new WritableStream<Uint8Array>({ write: (b) => void written.push([...b]) }),
  };
  return { port, written, log, push: (b: number[]) => push(Uint8Array.from(b)), unplug: () => end() };
}

describe("web serial", () => {
  it("opens at 57600 and moves bytes both ways", async () => {
    const f = fakeSerial();
    const port = await webSerialPort(f.port);
    const got: number[] = [];
    let gone = 0;
    port.onData((b) => got.push(...b));
    port.onClose!(() => gone++);
    await port.write(Uint8Array.of(1, 2));
    f.push([9, 8]);
    await new Promise((r) => setTimeout(r, 5));
    await port.close();
    await port.close();
    expect([f.log, f.written, got, gone]).toEqual([["open 57600", "close"], [[1, 2]], [9, 8], 0]);
  });

  it("says when the box is unplugged", async () => {
    const f = fakeSerial();
    const port = await webSerialPort(f.port);
    const gone = vi.fn();
    port.onClose!(gone);
    f.unplug();
    await new Promise((r) => setTimeout(r, 5));
    expect(gone).toHaveBeenCalledOnce();
  });

  it("uses an allowed box, else asks for one", async () => {
    const box = { getInfo: () => ({ usbVendorId: 0x1a86, usbProductId: 0x7523 }) };
    const other = { getInfo: () => ({ usbVendorId: 1 }) };
    const requestPort = vi.fn(async () => other);
    expect(await chooseSerialPort({ getPorts: async () => [other, box], requestPort })).toBe(box);
    expect(requestPort).not.toHaveBeenCalled();
    await chooseSerialPort({ getPorts: async () => [other], requestPort });
    expect(requestPort).toHaveBeenLastCalledWith({ filters: [{ usbVendorId: 0x1a86, usbProductId: 0x7523 }] });
    await chooseSerialPort({ getPorts: async () => [], requestPort }, { anyDevice: true });
    expect(requestPort).toHaveBeenLastCalledWith(undefined);
  });

  it("releases on blur, page hide and a hidden document", () => {
    const win = new EventTarget();
    const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
    const release = vi.fn();
    const stop = releaseOnLostFocus(release, win, doc);
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(release).not.toHaveBeenCalled();
    doc.visibilityState = "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));
    win.dispatchEvent(new Event("blur"));
    win.dispatchEvent(new Event("pagehide"));
    expect(release).toHaveBeenCalledTimes(3);
    stop();
    win.dispatchEvent(new Event("blur"));
    expect(release).toHaveBeenCalledTimes(3);
  });
});

describe("the picture", () => {
  const cam = (deviceId: string, label: string, kind = "videoinput") => ({ deviceId, label, kind });
  const webcam = cam("w", "FaceTime HD Camera (05ac:8514)");
  const box = cam("b", "USB3 Video (345f:2130)");

  it("picks the box, and never the person's own camera by guessing", () => {
    expect(chooseCaptureDevice([webcam, box]).chosen).toBe(box);
    expect(chooseCaptureDevice([webcam, cam("u", "USB Video (046d:082d)"), cam("m", "Microphone", "audioinput")])).toEqual({ chosen: null, choices: [webcam, expect.anything()] });
    expect(chooseCaptureDevice([webcam, box], "w").chosen).toBe(webcam);
    expect(looksLikeCaptureBox("USB2.0 Video")).toBe(true);
    expect(looksLikeCaptureBox("")).toBe(false);
  });

  it("measures frames per second and this computer's share of the delay", () => {
    const meter = new PictureMeter();
    const meta = (i: number): FrameMeta => ({ width: 1920, height: 1080, presentedFrames: i, expectedDisplayTime: (i * 1000) / 30, captureTime: (i * 1000) / 30 - 45 });
    expect(meter.add(meta(0)).fps).toBeNull();
    let last;
    for (let i = 1; i <= 90; i++) last = meter.add(meta(i));
    expect(last).toEqual({ width: 1920, height: 1080, fps: 30, delayMs: 45 });
    expect(new PictureMeter().add({ width: 1, height: 1, presentedFrames: 1, expectedDisplayTime: 1 }).delayMs).toBeNull();
  });

  it("watches frames until told to stop", () => {
    let next: ((now: number, meta: FrameMeta) => void) | null = null;
    const cancel = vi.fn();
    const stats = vi.fn();
    const stop = watchPicture({ videoWidth: 4, videoHeight: 3, requestVideoFrameCallback: (cb) => ((next = cb), 5), cancelVideoFrameCallback: cancel }, stats);
    next!(0, { width: 4, height: 3, presentedFrames: 1, expectedDisplayTime: 1 });
    stop();
    expect(stats).toHaveBeenCalledOnce();
    expect(cancel).toHaveBeenCalledWith(5);
  });

  it("takes a JPEG, scaled down if asked", async () => {
    expect(fitSize(3840, 2160, 1280)).toEqual({ width: 1280, height: 720 });
    expect(fitSize(800, 600, 1280)).toEqual({ width: 800, height: 600 });
    const drawn: number[][] = [];
    const canvas: CanvasLike = {
      width: 0,
      height: 0,
      getContext: () => ({ drawImage: (_i, x, y, w, h) => void drawn.push([x, y, w, h]) }),
      toBlob: (cb, type) => cb(new Blob([Uint8Array.of(0xff, 0xd8)], { type })),
    };
    const shot = await screenshot({ videoWidth: 1920, videoHeight: 1200 }, { maxEdge: 960, canvas: () => canvas });
    expect([shot.width, shot.height, [...shot.jpeg], drawn]).toEqual([960, 600, [0xff, 0xd8], [[0, 0, 960, 600]]]);
    await expect(screenshot({ videoWidth: 0, videoHeight: 0 }, { canvas: () => canvas })).rejects.toThrow(/no picture/);
  });
});
