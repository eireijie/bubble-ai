/**
 * A viewer's bytes on their way to a computer's VNC server, kept to what that person may do now.
 * Watching a computer means holding a live connection to its screen, so whether they have control
 * can't be left to the page (noVNC's viewOnly is only the page's word). This reads the client side
 * of RFB (RFC 6143, with what noVNC 1.7 adds): what only looks passes, and keys, the pointer, the
 * clipboard and screen size pass only while `mayInput` says so.
 *
 * Bytes arrive in any chunking. A message is decided once, when enough of its start is here; its
 * body then passes (or is dropped) as it comes, so nothing waits and no big clipboard is held. A
 * dropped message never leaves a byte behind.
 */

/** Turned away: the message is a plain reason for the page; `before` is what was fine ahead of it. */
export class RfbRefused extends Error {
  constructor(
    message: string,
    readonly before: Uint8Array = NOTHING,
  ) {
    super(message);
  }
}

export interface RfbFilterOptions {
  /** "hello": the viewer's own handshake comes first (through a device). "init": the hub made the handshake (Orgo), so only ClientInit is ahead. */
  start: "hello" | "init";
  /** may this viewer act on the computer now? Asked as each key, pointer, clipboard, size or power message starts */
  mayInput: () => boolean;
  /** a key or the pointer went through: someone is using the computer */
  used?: () => void;
}

/** A message once enough of its start is here: how long that start and the whole are, and whether it acts on the computer. */
interface Start {
  head: number;
  total: number;
  input: boolean;
  /** the RFB message type; -1 for the handshake */
  type: number;
}

const NOTHING = Buffer.alloc(0);
/** The longest start any message needs before it can be decided (a whole clipboard capabilities message). */
const MAX_HEAD = 8 + 4 + 16 * 4;
/** x11vnc takes no clipboard bigger than this, so a message left half sent is never filled out beyond it. */
const MAX_PAD = 1 << 20;
/** The capabilities bit in the extended clipboard's flags. */
const CAPS = 1 << 24;

export class RfbFilter {
  private phase: "version" | "security" | "init" | "messages";
  /** the start of a message, while the rest of that start is still to come */
  private head: Buffer = NOTHING;
  /** what's left of a message already decided, and whether it's passing */
  private body = 0;
  private passing = false;
  /** releases to send as soon as the message passing now is complete */
  private due = false;
  private refused: string | null = null;
  /** keys held down, each as the message that lets it go, in the order pressed */
  private keys = new Map<string, Buffer>();
  private pointer = { buttons: 0, x: 0, y: 0 };

  constructor(private o: RfbFilterOptions) {
    this.phase = o.start === "hello" ? "version" : "init";
  }

  /**
   * What to pass on for these bytes: `data` itself when all of it passes. Throws RfbRefused on what it
   * won't relay, or if it can't tell whether the viewer may act: nothing unchecked goes on.
   */
  filter(data: Uint8Array): Uint8Array {
    if (this.refused) throw new RfbRefused(this.refused);
    const input = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    const out: Buffer[] = [];
    let at = 0;
    while (at < input.length) {
      if (this.body) {
        const n = Math.min(this.body, input.length - at);
        if (this.passing) add(out, input.subarray(at, at + n));
        this.body -= n;
        at += n;
        if (!this.body && this.due) add(out, this.releases());
        continue;
      }
      const held = this.head.length;
      // a start that began in an earlier chunk is put together with the little of this one it needs
      const view = held ? Buffer.concat([this.head, input.subarray(at, at + MAX_HEAD)]) : input.subarray(at);
      try {
        const next = this.read(view);
        if (!next) {
          // not all of it yet: kept (copied, as the chunk it came in may be used again)
          this.head = held ? view : Buffer.from(view);
          break;
        }
        this.head = NOTHING;
        this.passing = !next.input || this.o.mayInput();
        // may no longer act, however that came about: what was held comes up, as its own release won't pass
        if (!this.passing && this.holding()) add(out, this.releases());
        if (this.passing) add(out, this.sent(next.type, view.subarray(0, next.head)));
        this.body = next.total - next.head;
        at += next.head - held;
      } catch (err) {
        if (!(err instanceof RfbRefused)) console.warn(`[bubble] live view: ${(err as Error).message}`);
        this.refused = err instanceof RfbRefused ? err.message : "Bubble AI couldn't check who has control.";
        throw new RfbRefused(this.refused, joined(out, data, input));
      }
    }
    return joined(out, data, input);
  }

  /**
   * The bytes that release whatever went through and is still held down, forgotten once given.
   * While a message is partway through passing they follow it instead, as they can't cut into it.
   */
  letGo(): Uint8Array {
    if (this.body && this.passing) {
      this.due = true;
      return NOTHING;
    }
    return this.releases();
  }

  /**
   * The viewer went: releases for what it left held, first filling out a message it left half
   * sent, which would otherwise swallow them.
   */
  finish(): Uint8Array {
    const pad = this.holding() && this.passing && this.body <= MAX_PAD ? Buffer.alloc(this.body) : NOTHING;
    this.body = 0;
    this.head = NOTHING;
    const up = this.releases();
    return pad.length ? Buffer.concat([pad, up]) : up;
  }

  private holding(): boolean {
    return this.keys.size > 0 || this.pointer.buttons !== 0;
  }

  private releases(): Buffer {
    this.due = false;
    const out: Buffer[] = [];
    if (this.pointer.buttons) {
      const up = Buffer.alloc(6);
      up[0] = 5;
      up.writeUInt16BE(this.pointer.x, 2);
      up.writeUInt16BE(this.pointer.y, 4);
      out.push(up);
    }
    out.push(...[...this.keys.values()].reverse());
    this.keys.clear();
    this.pointer.buttons = 0;
    return out.length ? Buffer.concat(out) : NOTHING;
  }

  /** What goes on to the computer for the start of a message let through, noting what it holds down. */
  private sent(type: number, m: Buffer): Buffer {
    if (type === 4 || type === 255) {
      const up = Buffer.from(m);
      const down = type === 4 ? up[1] !== 0 : up.readUInt16BE(2) !== 0;
      // noVNC's second kind of key event names a key by its keycode: its keysym can differ between down and up
      const key = type === 4 ? `k${up.readUInt32BE(4)}` : `q${up.readUInt32BE(8) || -up.readUInt32BE(4)}`;
      this.keys.delete(key);
      if (down) {
        if (type === 4) up[1] = 0;
        else up.writeUInt16BE(0, 2);
        this.keys.set(key, up);
      }
      this.o.used?.();
    } else if (type === 5) {
      // noVNC's longer pointer event (marker bit set, one more byte of buttons) goes on as the plain
      // one. A server that doesn't know the longer one would read that byte as the start of the next
      // message, and someone who once had control could use the slip to hide keys in what they send
      // after. Only the back and forward buttons are lost.
      if (m[1] & 0x80) {
        m = Buffer.from(m.subarray(0, 6));
        m[1] &= 0x7f;
      }
      this.pointer = { buttons: m[1], x: m.readUInt16BE(2), y: m.readUInt16BE(4) };
      this.o.used?.();
    }
    return m;
  }

  /** The message starting at the front of `v`, or null until enough of it is here to say. */
  private read(v: Buffer): Start | null {
    const start = (total: number, input: boolean, type: number, head = total): Start | null => (v.length < head ? null : { head, total, input, type });
    if (this.phase === "version") {
      if (v.length < 12) return null;
      const version = /^RFB 003\.00([378])\n$/.exec(v.toString("latin1", 0, 12));
      if (!version) throw new RfbRefused("The viewer's VNC version isn't one Bubble AI relays.");
      // in 3.3 the server names the security type, so none is sent
      this.phase = version[1] === "3" ? "init" : "security";
      return start(12, false, -1);
    }
    if (this.phase === "security") {
      // these computers have no VNC password: None (1) is the only sign-in they take
      if (v[0] !== 1) throw new RfbRefused("The viewer asked for a sign-in these computers don't use.");
      this.phase = "init";
      return start(1, false, -1);
    }
    if (this.phase === "init") {
      this.phase = "messages";
      return start(1, false, -1);
    }
    switch (v[0]) {
      case 0: // SetPixelFormat
        return start(20, false, 0);
      case 2: // SetEncodings, its list passed as it comes
        return v.length < 4 ? null : start(4 + 4 * v.readUInt16BE(2), false, 2, 4);
      case 3: // FramebufferUpdateRequest
      case 150: // EnableContinuousUpdates
        return start(10, false, v[0]);
      case 248: // ClientFence
        if (v.length < 9) return null;
        if (v[8] > 64) throw new RfbRefused("The viewer sent a message too long to relay.");
        return start(9 + v[8], false, 248);
      case 4: // KeyEvent
        return start(8, true, 4);
      case 5: // PointerEvent, or noVNC's longer one (marker bit)
        return v.length < 2 ? null : start(v[1] & 0x80 ? 7 : 6, true, 5);
      case 6: // ClientCutText
        return cutText(v);
      case 250: // xvp: shut down, reboot, reset
        return start(4, true, 250);
      case 251: // SetDesktopSize
        return v.length < 8 ? null : start(8 + 16 * v[6], true, 251, 8);
      case 255: // QEMU's extended key event (sub-type 0)
        if (v.length < 2) return null;
        if (v[1] !== 0) throw new RfbRefused(`The viewer sent a message Bubble AI doesn't relay (type 255.${v[1]}).`);
        return start(12, true, 255);
      default:
        throw new RfbRefused(`The viewer sent a message Bubble AI doesn't relay (type ${v[0]}).`);
    }
  }
}

/**
 * ClientCutText: a length, then that many bytes of text, or (a negative length) that many of the
 * extended clipboard. Only the extended clipboard's capabilities aren't input: noVNC sends them by
 * itself when the computer offers its clipboard, and without them the clipboard would stay broken
 * after the person takes control.
 */
function cutText(v: Buffer): Start | null {
  if (v.length < 8) return null;
  const length = v.readInt32BE(4);
  const total = 8 + Math.abs(length);
  if (length > -4) return { head: 8, total, input: true, type: 6 };
  if (v.length < 12) return null;
  if (!(v.readUInt32BE(8) & CAPS) || total > MAX_HEAD) return { head: 12, total, input: true, type: 6 };
  return v.length < total ? null : { head: total, total, input: !onlyCaps(v.subarray(8, total)), type: 6 };
}

/**
 * Capabilities and nothing else: the flags, then one size for each format they name. noVNC sets
 * every action bit in them, to say what it can do, so it's their shape that tells them apart, not
 * those bits. Each size is small (its first byte zero), so no server could read it as the
 * compressed text a paste carries.
 */
function onlyCaps(body: Buffer): boolean {
  let formats = 0;
  for (let bits = body.readUInt32BE(0) & 0xffff; bits; bits &= bits - 1) formats++;
  if (body.length !== 4 + 4 * formats) return false;
  for (let at = 4; at < body.length; at += 4) if (body[at] !== 0) return false;
  return true;
}

/** Add a piece to what's going on, as one with the piece before it when they're neighbours in memory. */
function add(out: Buffer[], piece: Buffer) {
  const last = out.at(-1);
  if (last && last.buffer === piece.buffer && last.byteOffset + last.length === piece.byteOffset) out[out.length - 1] = Buffer.from(last.buffer, last.byteOffset, last.length + piece.length);
  else if (piece.length) out.push(piece);
}

/** The pieces as one, handing back `data` itself (no copy) when that's all of it. */
function joined(out: Buffer[], data: Uint8Array, input: Buffer): Uint8Array {
  if (out.length !== 1) return out.length ? Buffer.concat(out) : NOTHING;
  const [one] = out;
  return one.buffer === input.buffer && one.byteOffset === input.byteOffset && one.length === input.length ? data : one;
}
