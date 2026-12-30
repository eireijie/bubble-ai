/**
 * The browser side of the box's serial port: a Web Serial port as a `Port`
 * (https://developer.mozilla.org/en-US/docs/Web/API/Web_Serial_API), and releasing keys when the
 * window loses focus. The types are the few members used, so tests can stand in for them.
 */
import { BAUD_RATE, type Port } from "./ch9329.ts";

/** The CH340 serial chip in NanoKVM-USB, the filter Sipeed's own web app uses. */
export const BOX_SERIAL_FILTER = { usbVendorId: 0x1a86, usbProductId: 0x7523 };

export interface SerialPortLike {
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
}

export interface SerialLike<P> {
  getPorts(): Promise<P[]>;
  requestPort(options?: { filters?: { usbVendorId: number; usbProductId?: number }[] }): Promise<P>;
}

/** The box's port: one already allowed, or the browser's chooser. `anyDevice` for other boards. */
export async function chooseSerialPort<P extends { getInfo(): { usbVendorId?: number; usbProductId?: number } }>(serial: SerialLike<P>, opts: { anyDevice?: boolean } = {}): Promise<P> {
  const known = (await serial.getPorts()).find((p) => {
    const i = p.getInfo();
    return i.usbVendorId === BOX_SERIAL_FILTER.usbVendorId && i.usbProductId === BOX_SERIAL_FILTER.usbProductId;
  });
  return known ?? serial.requestPort(opts.anyDevice ? undefined : { filters: [BOX_SERIAL_FILTER] });
}

export async function webSerialPort(serial: SerialPortLike): Promise<Port> {
  await serial.open({ baudRate: BAUD_RATE });
  if (!serial.readable || !serial.writable) {
    await serial.close().catch(() => {});
    throw new Error("The box's serial port opened without a way to read and write. Unplug it and plug it in again.");
  }
  const reader = serial.readable.getReader();
  const writer = serial.writable.getWriter();
  let data: (b: Uint8Array) => void = () => {};
  let gone: () => void = () => {};
  let closing = false;
  const reading = (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) data(value);
      }
    } catch {
      // unplugged
    } finally {
      reader.releaseLock();
    }
    if (!closing) gone();
  })();
  return {
    write: (bytes) => writer.write(bytes),
    onData: (cb) => void (data = cb),
    onClose: (cb) => void (gone = cb),
    async close() {
      if (closing) return;
      closing = true;
      await reader.cancel().catch(() => {});
      await reading;
      await writer.close().catch(() => {});
      writer.releaseLock();
      await serial.close().catch(() => {});
    },
  };
}

/** Call `release` whenever the person can no longer be typing here. Returns the way to stop. */
export function releaseOnLostFocus(release: () => void, win: EventTarget, doc: EventTarget & { visibilityState?: string }): () => void {
  const hidden = () => {
    if (doc.visibilityState === "hidden") release();
  };
  win.addEventListener("blur", release);
  win.addEventListener("pagehide", release);
  doc.addEventListener("visibilitychange", hidden);
  return () => {
    win.removeEventListener("blur", release);
    win.removeEventListener("pagehide", release);
    doc.removeEventListener("visibilitychange", hidden);
  };
}
