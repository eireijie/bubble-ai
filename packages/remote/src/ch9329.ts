/**
 * The CH9329 serial protocol, which the USB KVM box (NanoKVM-USB, Bubble Pocket) speaks at 57600 baud:
 * `57 AB | addr | cmd | len | data | sum`, one reply per command (cmd|0x80, or cmd|0xC0 with an error
 * byte). From WCH's manual: https://www.wch.cn/uploads/file/20190508/1557278355473027.pdf
 *
 * The rule that matters most here: never leave a key or button held on the other computer. The chip
 * keeps the last report until it gets another, so every failure path ends in releaseAll().
 *
 * No Node or DOM imports: this runs in a window or in a process.
 */

export const BAUD_RATE = 57600;
export const ABS_MAX = 4095;
const MAX_DATA = 64;

export const CMD = { info: 0x01, keyboard: 0x02, mouseAbsolute: 0x04, mouseRelative: 0x05 } as const;

const ERRORS: Record<number, string> = {
  0xe1: "the box gave up waiting for the rest of a command",
  0xe2: "the box got a bad header",
  0xe3: "the box doesn't know this command",
  0xe4: "the box got a bad checksum",
  0xe5: "the box got a bad value",
  0xe6: "the box couldn't do it",
};

export type Button = "left" | "right" | "middle";
const BUTTON_BIT: Record<Button, number> = { left: 1, right: 2, middle: 4 };

export interface Frame {
  addr: number;
  cmd: number;
  data: Uint8Array;
}

export function encodeFrame(cmd: number, data: ArrayLike<number> = [], addr = 0): Uint8Array {
  if (data.length > MAX_DATA) throw new RangeError("a CH9329 frame holds at most 64 bytes");
  const out = new Uint8Array(6 + data.length);
  out.set([0x57, 0xab, addr, cmd, data.length]);
  out.set(data, 5);
  out[out.length - 1] = out.reduce((a, b) => a + b, 0) & 0xff;
  return out;
}

/** Turns a byte stream into frames, however it was split, joined or damaged. */
export class FrameParser {
  private buf: number[] = [];

  reset() {
    this.buf = [];
  }

  push(bytes: Uint8Array): Frame[] {
    for (const b of bytes) this.buf.push(b);
    const frames: Frame[] = [];
    for (;;) {
      const start = this.buf.findIndex((b, i) => b === 0x57 && (i + 1 === this.buf.length || this.buf[i + 1] === 0xab));
      if (start < 0) {
        this.buf = [];
        break;
      }
      if (start > 0) this.buf.splice(0, start);
      if (this.buf.length < 5) break;
      const len = this.buf[4];
      const total = len + 6;
      // a damaged header or length: step past this 57 and look for the next one
      if (len > MAX_DATA) {
        this.buf.shift();
        continue;
      }
      if (this.buf.length < total) break;
      let sum = 0;
      for (let i = 0; i < total - 1; i++) sum += this.buf[i];
      if ((sum & 0xff) !== this.buf[total - 1]) {
        this.buf.shift();
        continue;
      }
      frames.push({ addr: this.buf[2], cmd: this.buf[3], data: Uint8Array.from(this.buf.slice(5, total - 1)) });
      this.buf.splice(0, total);
    }
    return frames;
  }
}

/** The USB boot keyboard report: modifier bits, a zero, then up to six keys. */
export function keyboardReport(modifiers: number, keys: readonly number[] = []): Uint8Array {
  if (keys.length > 6) throw new RangeError("a keyboard report holds at most 6 keys");
  const out = new Uint8Array(8);
  out[0] = modifiers & 0xff;
  out.set(keys, 2);
  return out;
}

const clampInt = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(Number.isFinite(v) ? v : 0)));
const signed = (v: number) => clampInt(v, -127, 127) & 0xff;

/** x and y are 0..4095 across the whole screen; wheel is notches, positive is up. */
export function absoluteMouseReport(buttons: number, x: number, y: number, wheel = 0): Uint8Array {
  const px = clampInt(x, 0, ABS_MAX);
  const py = clampInt(y, 0, ABS_MAX);
  return Uint8Array.of(0x02, buttons & 7, px & 0xff, px >> 8, py & 0xff, py >> 8, signed(wheel));
}

export function relativeMouseReport(buttons: number, dx = 0, dy = 0, wheel = 0): Uint8Array {
  return Uint8Array.of(0x01, buttons & 7, signed(dx), signed(dy), signed(wheel));
}

/** What the box is plugged into the app through: a serial port, or anything that moves bytes. */
export interface Port {
  write(bytes: Uint8Array): void | Promise<void>;
  onData(cb: (bytes: Uint8Array) => void): void;
  close(): void | Promise<void>;
  /** called if the port goes away by itself (the box was unplugged) */
  onClose?(cb: () => void): void;
}

export interface KvmStatus {
  /** the box answers */
  connected: boolean;
  /** the other computer sees the box's keyboard; false also means the hands-off switch is on */
  keyboardSeen: boolean;
  capsLock: boolean;
  numLock: boolean;
}

export type KvmErrorCode = "timeout" | "device" | "closed" | "cancelled";
export class KvmError extends Error {
  readonly code: KvmErrorCode;
  constructor(code: KvmErrorCode, message: string) {
    super(message);
    this.name = "KvmError";
    this.code = code;
  }
}

export interface KvmInput {
  keyDown(usage: number): Promise<void>;
  keyUp(usage: number): Promise<void>;
  /** press these together and let go, as one step nothing can get in between */
  tap(modifiers: number, usages?: readonly number[]): Promise<void>;
  move(x: number, y: number): Promise<void>;
  moveBy(dx: number, dy: number): Promise<void>;
  buttonDown(button: Button): Promise<void>;
  buttonUp(button: Button): Promise<void>;
  click(button?: Button): Promise<void>;
  wheel(notches: number): Promise<void>;
}

interface Job {
  run: () => Promise<unknown>;
  /** input jobs are dropped by releaseAll; status and release aren't */
  input: boolean;
  epoch: number;
  coalesce?: "move" | "moveBy";
  a: number;
  b: number;
  done: Promise<unknown>;
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
}

const OFFLINE: KvmStatus = { connected: false, keyboardSeen: false, capsLock: false, numLock: false };

/**
 * One box. Commands go one at a time, each waiting for its reply. Modifier keys are HID usages
 * 0xE0..0xE7, other keys their usual usages (see layout.ts).
 */
export class Kvm implements KvmInput {
  private readonly port: Port;
  private readonly timeoutMs: number;
  private readonly maxHoldMs: number;
  private readonly parser = new FrameParser();
  private queue: Job[] = [];
  private running = false;
  private waiter: { cmd: number; resolve: (f: Frame) => void; reject: (e: Error) => void } | null = null;
  private epoch = 0;
  private closed = false;
  private closing: Promise<void> | null = null;
  private needsRelease = false;
  private holdTimer: ReturnType<typeof setTimeout> | null = null;

  // what we've told the other computer is down
  private modifiers = 0;
  private keys: number[] = [];
  private buttons = 0;
  private x = 2048;
  private y = 2048;
  private relative = false;
  private sentAbsolute = false;

  private current: Job | null = null;
  private last: KvmStatus = OFFLINE;
  private readonly statusListeners = new Set<(s: KvmStatus) => void>();
  private readonly closeListeners = new Set<() => void>();

  constructor(port: Port, opts: { timeoutMs?: number; maxHoldMs?: number } = {}) {
    this.port = port;
    // WCH: no reply within 500 ms means the command failed
    this.timeoutMs = opts.timeoutMs ?? 500;
    this.maxHoldMs = opts.maxHoldMs ?? 30_000;
    port.onData((bytes) => this.receive(bytes));
    port.onClose?.(() => this.disconnected());
  }

  /**
   * Call once after opening the port. Releases anything a previous session left held, which includes
   * putting the pointer in the middle of the screen (a held button can't be let go without a position).
   */
  async start(): Promise<KvmStatus> {
    this.sentAbsolute = true;
    await this.releaseAll();
    return this.status();
  }

  get lastStatus(): KvmStatus {
    return this.last;
  }

  onStatus(cb: (s: KvmStatus) => void) {
    this.statusListeners.add(cb);
    return () => this.statusListeners.delete(cb);
  }

  /** The box was closed or unplugged. This object is finished; make a new one for the next port. */
  onClose(cb: () => void) {
    this.closeListeners.add(cb);
    return () => this.closeListeners.delete(cb);
  }

  held(): boolean {
    return !!(this.modifiers || this.keys.length || this.buttons);
  }

  /** Ask the box now. Never throws: a silent box is `connected: false`. */
  status(): Promise<KvmStatus> {
    if (this.closed) return Promise.resolve(OFFLINE);
    return this.enqueue(false, async () => {
      let next = OFFLINE;
      try {
        const data = await this.send(CMD.info, []);
        if (data.length < 3) throw new KvmError("device", "the box sent a short status reply");
        next = { connected: true, keyboardSeen: data[1] === 1, numLock: !!(data[2] & 1), capsLock: !!(data[2] & 2) };
      } catch {}
      const before = this.last;
      this.setStatus(next);
      // the keyboard is back (switch or cable): whatever was down when it left must not stay down
      if (next.keyboardSeen && (this.needsRelease || (before.connected && !before.keyboardSeen))) await this.doRelease();
      return next;
    }).catch(() => OFFLINE) as Promise<KvmStatus>;
  }

  /**
   * Let go of every key and button, ahead of anything still waiting. Also call it when the window
   * loses focus. Resolves false if the box didn't confirm.
   */
  releaseAll(): Promise<boolean> {
    if (this.closed) return Promise.resolve(!this.needsRelease);
    this.cancelInput("released");
    return this.enqueue(false, () => this.doRelease(), { first: true }).catch(() => false) as Promise<boolean>;
  }

  close(): Promise<void> {
    if (this.closing) return this.closing;
    const released = this.releaseAll();
    this.closing = (async () => {
      await released;
      this.finish("the box was closed");
      await Promise.resolve(this.port.close()).catch(() => {});
    })();
    return this.closing;
  }

  /**
   * A handle for one run of input (an agent's action, a paste). Once anything releases all keys, every
   * later step on the handle fails, so a half-done drag can't carry on after Stop.
   */
  session(): KvmInput {
    const epoch = this.epoch;
    return this.inputs(() => epoch);
  }

  keyDown(usage: number) {
    return this.inputs().keyDown(usage);
  }
  keyUp(usage: number) {
    return this.inputs().keyUp(usage);
  }
  tap(modifiers: number, usages: readonly number[] = []) {
    return this.inputs().tap(modifiers, usages);
  }
  move(x: number, y: number) {
    return this.inputs().move(x, y);
  }
  moveBy(dx: number, dy: number) {
    return this.inputs().moveBy(dx, dy);
  }
  buttonDown(button: Button) {
    return this.inputs().buttonDown(button);
  }
  buttonUp(button: Button) {
    return this.inputs().buttonUp(button);
  }
  click(button: Button = "left") {
    return this.inputs().click(button);
  }
  wheel(notches: number) {
    return this.inputs().wheel(notches);
  }

  private inputs(of: () => number = () => this.epoch): KvmInput {
    const run = (fn: () => Promise<unknown>, extra?: Partial<Job>) => this.enqueue(true, fn, { epoch: of(), ...extra }) as Promise<void>;
    const isModifier = (u: number) => u >= 0xe0 && u <= 0xe7;
    const bit = (u: number) => 1 << (u - 0xe0);
    const sendKeys = (modifiers: number, keys: readonly number[]) => this.send(CMD.keyboard, keyboardReport(modifiers, keys));
    return {
      keyDown: (u) =>
        run(async () => {
          if (isModifier(u)) this.modifiers |= bit(u);
          else if (!this.keys.includes(u)) {
            if (this.keys.length >= 6) return;
            this.keys.push(u);
          }
          await sendKeys(this.modifiers, this.keys);
        }),
      keyUp: (u) =>
        run(async () => {
          if (isModifier(u)) this.modifiers &= ~bit(u);
          else this.keys = this.keys.filter((k) => k !== u);
          await sendKeys(this.modifiers, this.keys);
        }),
      tap: (modifiers, usages = []) =>
        run(async () => {
          const keys = [...this.keys, ...usages.filter((u) => !this.keys.includes(u))];
          if (keys.length > 6) throw new RangeError("that's more than 6 keys at once");
          const [wasModifiers, wasKeys] = [this.modifiers, this.keys];
          [this.modifiers, this.keys] = [wasModifiers | modifiers, keys];
          await sendKeys(this.modifiers, this.keys);
          [this.modifiers, this.keys] = [wasModifiers, wasKeys];
          await sendKeys(this.modifiers, this.keys);
        }),
      move: (x, y) => {
        const tail = this.queue[this.queue.length - 1];
        // only the newest position matters, but never reorder a move past a press
        if (tail?.coalesce === "move" && tail.epoch === of()) {
          [tail.a, tail.b] = [x, y];
          return tail.done as Promise<void>;
        }
        const job: Partial<Job> = { coalesce: "move", a: x, b: y };
        return run(async () => {
          const j = this.current!;
          this.relative = false;
          this.x = clampInt(j.a, 0, ABS_MAX);
          this.y = clampInt(j.b, 0, ABS_MAX);
          await this.sendPointer(0);
        }, job);
      },
      moveBy: (dx, dy) => {
        const tail = this.queue[this.queue.length - 1];
        if (tail?.coalesce === "moveBy" && tail.epoch === of()) {
          tail.a += dx;
          tail.b += dy;
          return tail.done as Promise<void>;
        }
        return run(
          async () => {
            const j = this.current!;
            this.relative = true;
            let [restX, restY] = [Math.round(j.a), Math.round(j.b)];
            // a report moves at most 127 each way; a huge jump is cut off rather than queued for seconds
            for (let i = 0; i < 16 && (i === 0 || restX || restY); i++) {
              const [sx, sy] = [clampInt(restX, -127, 127), clampInt(restY, -127, 127)];
              await this.send(CMD.mouseRelative, relativeMouseReport(this.buttons, sx, sy));
              restX -= sx;
              restY -= sy;
            }
          },
          { coalesce: "moveBy", a: dx, b: dy },
        );
      },
      buttonDown: (b) =>
        run(async () => {
          this.buttons |= BUTTON_BIT[b];
          await this.sendPointer(0);
        }),
      buttonUp: (b) =>
        run(async () => {
          this.buttons &= ~BUTTON_BIT[b];
          await this.sendPointer(0);
        }),
      click: (b = "left") =>
        run(async () => {
          this.buttons |= BUTTON_BIT[b];
          await this.sendPointer(0);
          this.buttons &= ~BUTTON_BIT[b];
          await this.sendPointer(0);
        }),
      wheel: (notches) => run(async () => void (await this.sendPointer(clampInt(notches, -127, 127)))),
    };
  }

  /** A mouse report in whichever way the pointer last moved. */
  private sendPointer(wheel: number) {
    if (this.relative) return this.send(CMD.mouseRelative, relativeMouseReport(this.buttons, 0, 0, wheel));
    this.sentAbsolute = true;
    return this.send(CMD.mouseAbsolute, absoluteMouseReport(this.buttons, this.x, this.y, wheel));
  }

  private enqueue(input: boolean, fn: () => Promise<unknown>, extra: Partial<Job> & { first?: boolean } = {}): Promise<unknown> {
    if (this.closed || (input && this.closing)) {
      const refused = Promise.reject(new KvmError("closed", "the box is closed"));
      refused.catch(() => {});
      return refused;
    }
    const job = { run: fn, input, epoch: this.epoch, a: 0, b: 0, ...extra } as Job;
    job.done = new Promise((resolve, reject) => {
      job.resolve = resolve;
      job.reject = reject;
    });
    // nobody has to await a key or a move: a dropped one must not become an unhandled rejection
    job.done.catch(() => {});
    if (input && job.epoch !== this.epoch) job.reject(new KvmError("cancelled", "input was stopped"));
    else {
      if (extra.first) this.queue.unshift(job);
      else this.queue.push(job);
      void this.pump();
    }
    return job.done;
  }

  private cancelInput(why: string) {
    this.epoch++;
    const dropped = this.queue.filter((j) => j.input);
    this.queue = this.queue.filter((j) => !j.input);
    for (const j of dropped) j.reject(new KvmError("cancelled", `input was ${why}`));
  }

  private async pump() {
    if (this.running) return;
    this.running = true;
    // start on the next tick, so moves queued together can merge
    await null;
    while (this.queue.length) {
      const job = this.queue.shift()!;
      this.current = job;
      try {
        if (job.input && this.needsRelease) await this.doRelease();
        if (job.input && job.epoch !== this.epoch) throw new KvmError("cancelled", "input was stopped");
        job.resolve(await job.run());
      } catch (e) {
        // a press may have landed without its release: let go of everything before going on
        if (job.input && !(e instanceof RangeError) && !(e instanceof KvmError && e.code === "cancelled")) {
          this.cancelInput("stopped after an error");
          await this.doRelease();
        }
        job.reject(e as Error);
      }
      this.current = null;
      // only input restarts the clock: a screen polling the status must not keep a lost key down
      if (job.input || !this.held()) this.watchHold();
    }
    this.running = false;
  }

  /** Something held with no input for a long while is a lost key-up: let go. */
  private watchHold() {
    if (this.holdTimer) clearTimeout(this.holdTimer);
    this.holdTimer = null;
    if (!this.held() || this.closed) return;
    this.holdTimer = setTimeout(() => void this.releaseAll(), this.maxHoldMs);
    (this.holdTimer as { unref?: () => void }).unref?.();
  }

  private async doRelease(): Promise<boolean> {
    if (this.closed) return false;
    this.modifiers = 0;
    this.keys = [];
    this.buttons = 0;
    const reports: [number, Uint8Array][] = [[CMD.keyboard, keyboardReport(0)]];
    if (this.sentAbsolute) reports.push([CMD.mouseAbsolute, absoluteMouseReport(0, this.x, this.y)]);
    reports.push([CMD.mouseRelative, relativeMouseReport(0)]);
    let ok = true;
    // each one is tried even if another fails
    for (const [cmd, data] of reports) {
      try {
        await this.send(cmd, data);
      } catch {
        ok = false;
      }
    }
    this.needsRelease = !ok;
    return ok;
  }

  private async send(cmd: number, data: ArrayLike<number>): Promise<Uint8Array> {
    if (this.closed) throw new KvmError("closed", "the box is closed");
    this.parser.reset();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const reply = new Promise<Frame>((resolve, reject) => {
      this.waiter = { cmd, resolve, reject };
      timer = setTimeout(() => reject(new KvmError("timeout", "the box didn't answer")), this.timeoutMs);
    });
    reply.catch(() => {});
    try {
      // one write per frame: the chip ends a frame after a 3 ms gap
      const written = (async () => this.port.write(encodeFrame(cmd, data)))().catch(() => {
        this.disconnected();
        throw new KvmError("closed", "the box was unplugged");
      });
      // a write that never finishes must not block the release behind it
      const f = await Promise.race([written.then(() => reply), reply]);
      if (f.cmd === (cmd | 0xc0) || (cmd !== CMD.info && f.data[0] !== 0)) throw new KvmError("device", ERRORS[f.data[0]] ?? "the box reported an error");
      return f.data;
    } finally {
      clearTimeout(timer);
      this.waiter = null;
    }
  }

  private receive(bytes: Uint8Array) {
    for (const f of this.parser.push(bytes)) {
      const w = this.waiter;
      if (w && (f.cmd === (w.cmd | 0x80) || f.cmd === (w.cmd | 0xc0))) w.resolve(f);
    }
  }

  private disconnected() {
    if (this.closed) return;
    // best effort: if only the reading side broke, these still arrive
    for (const [cmd, data] of [
      [CMD.keyboard, keyboardReport(0)],
      [CMD.mouseAbsolute, absoluteMouseReport(0, this.x, this.y)],
      [CMD.mouseRelative, relativeMouseReport(0)],
    ] as const) {
      if (!this.held()) break;
      try {
        Promise.resolve(this.port.write(encodeFrame(cmd, data))).catch(() => {});
      } catch {}
    }
    this.finish("the box was unplugged");
    void Promise.resolve()
      .then(() => this.port.close())
      .catch(() => {});
  }

  private finish(why: string) {
    if (this.closed) return;
    this.closed = true;
    this.epoch++;
    if (this.held()) this.needsRelease = true;
    this.modifiers = 0;
    this.keys = [];
    this.buttons = 0;
    if (this.holdTimer) clearTimeout(this.holdTimer);
    const error = new KvmError("closed", why);
    this.waiter?.reject(error);
    for (const j of this.queue.splice(0)) j.reject(error);
    this.setStatus(OFFLINE);
    for (const cb of this.closeListeners) cb();
  }

  private setStatus(next: KvmStatus) {
    const changed = (Object.keys(next) as (keyof KvmStatus)[]).some((k) => next[k] !== this.last[k]);
    this.last = next;
    if (changed) for (const cb of this.statusListeners) cb(next);
  }
}
