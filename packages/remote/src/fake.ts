/**
 * A stand-in for the box, for tests and for trying the server without hardware. It checks each frame
 * the way WCH's manual says the chip does (its own code, not ours, so a framing mistake shows up),
 * keeps track of what is held down on the pretend computer, and answers like the chip.
 */
import type { Port } from "./ch9329.ts";
import type { PictureSource } from "./video.ts";

export class FakeBox implements Port {
  /** every good command, as hex */
  readonly frames: string[] = [];
  /** frames the chip would have refused */
  readonly bad: string[] = [];
  /** the other computer sees the keyboard (false: hands-off switch on) */
  seen = true;
  capsLock = false;
  numLock = true;
  /** answer nothing */
  silent = false;
  /** answer the next command(s) with an error */
  failNext = 0;
  /** send replies a byte at a time, after some noise */
  messy = false;
  closed = false;

  modifiers = 0;
  keys: number[] = [];
  absButtons = 0;
  relButtons = 0;
  x = -1;
  y = -1;
  /** keys as they went down, with the modifiers held then */
  readonly presses: { modifiers: number; usage: number }[] = [];
  readonly clicks: { button: number; x: number; y: number }[] = [];
  wheel = 0;

  private data: (b: Uint8Array) => void = () => {};
  private gone: () => void = () => {};

  onData(cb: (b: Uint8Array) => void) {
    this.data = cb;
  }
  onClose(cb: () => void) {
    this.gone = cb;
  }
  close() {
    this.closed = true;
  }
  /** pull the cable */
  unplug() {
    this.closed = true;
    this.gone();
  }
  /** the port reports it's gone while writes still get through */
  loseReading() {
    this.gone();
  }

  anythingDown() {
    return !!(this.modifiers || this.keys.length || this.absButtons || this.relButtons);
  }

  write(bytes: Uint8Array) {
    if (this.closed) throw new Error("port closed");
    const b = [...bytes];
    const hex = b.map((v) => v.toString(16).padStart(2, "0")).join(" ");
    const sum = b.slice(0, -1).reduce((a, v) => a + v, 0) % 256;
    if (b[0] !== 0x57 || b[1] !== 0xab || b[2] !== 0x00 || b.length !== b[4] + 6 || sum !== b[b.length - 1]) {
      this.bad.push(hex);
      return;
    }
    this.frames.push(hex);
    if (this.silent) return;
    const cmd = b[3];
    const d = b.slice(5, -1);
    if (cmd === 0x01) return this.reply(0x81, [0x31, this.seen ? 1 : 0, (this.numLock ? 1 : 0) | (this.capsLock ? 2 : 0), 0, 0, 0, 0, 0]);
    if (this.failNext > 0 || !this.seen) {
      this.failNext = Math.max(0, this.failNext - 1);
      return this.reply(cmd | 0xc0, [0xe6]);
    }
    if (cmd === 0x02 && d.length === 8 && d[1] === 0) this.keyboard(d[0], d.slice(2).filter(Boolean));
    else if (cmd === 0x04 && d.length === 7 && d[0] === 0x02) {
      this.x = d[2] | (d[3] << 8);
      this.y = d[4] | (d[5] << 8);
      this.mouse("absButtons", d[1], d[6]);
    } else if (cmd === 0x05 && d.length === 5 && d[0] === 0x01) this.mouse("relButtons", d[1], d[4]);
    else return this.reply(cmd | 0xc0, [0xe5]);
    this.reply(cmd | 0x80, [0x00]);
  }

  private keyboard(modifiers: number, keys: number[]) {
    for (const usage of keys) if (!this.keys.includes(usage)) this.presses.push({ modifiers, usage });
    this.modifiers = modifiers;
    this.keys = keys;
  }

  private mouse(which: "absButtons" | "relButtons", buttons: number, wheel: number) {
    for (const button of [1, 2, 4]) if (buttons & button && !(this[which] & button)) this.clicks.push({ button, x: this.x, y: this.y });
    this[which] = buttons;
    this.wheel += wheel > 127 ? wheel - 256 : wheel;
  }

  private reply(cmd: number, data: number[]) {
    const f = [0x57, 0xab, 0x00, cmd, data.length, ...data];
    f.push(f.reduce((a, v) => a + v, 0) % 256);
    setTimeout(() => {
      if (this.closed) return;
      if (!this.messy) return this.data(Uint8Array.from(f));
      for (const byte of [0x00, 0x57, 0x13, ...f]) this.data(Uint8Array.of(byte));
    }, 0);
  }
}

/** A still picture of a pretend desktop, 320×180. */
export const STILL_JPEG = Buffer.from(
  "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PUKKKKxNwooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACvmKvp2vmKtqXUwrdAooorUwNvw7/AMhiD/gX/oJr0+vMPDv/ACGIP+Bf+gmvT6+Zzj+MvT9WezgP4b9QoooryDuCsXxF/wAgef8A4D/6EK2qxfEX/IHn/wCA/wDoQrfC/wAaHqvzM638OXozy+iiivtj5wKKKKACiiigD//U4Siiiuw4QooooAK+na+Yq+nayq9Dej1CiiisTcKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAr5ir6dr5iral1MK3QKKKK1MAooooAKKKKACiiigAooooAKKKKACiiigD//V4Siiiuw4QooooAK+na+Yq+nayq9Dej1CiiisTcKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAr5ir6dr5iral1MK3QKKKK1MAooooAKKKKACiiigAooooAKKKKACiiigD//W4Siiiuw4QooooAK+na+Yq+nayq9Dej1CiiisTcKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAr5ir6dr5iral1MK3QKKKK1MAooooAKKKKACiiigAooooAKKKKACiiigD//X4Siiiuw4QooooAK6f/hMvEn/AD9f+OR//E1zFFDSe402tjp/+Ey8Sf8AP1/45H/8TR/wmXiT/n6/8cj/APia5iilyrsPmfc6f/hMvEn/AD9f+OR//E0f8Jl4k/5+v/HI/wD4muYoo5V2Dmfc6f8A4TLxJ/z9f+OR/wDxNH/CZeJP+fr/AMcj/wDia5iijlXYOZ9zp/8AhMvEn/P1/wCOR/8AxNH/AAmXiT/n6/8AHI//AImuYoo5V2Dmfc6f/hMvEn/P1/45H/8AE0f8Jl4k/wCfr/xyP/4muYoo5V2Dmfc6f/hMvEn/AD9f+OR//E0f8Jl4k/5+v/HI/wD4muYoo5V2Dmfc6f8A4TLxJ/z9f+OR/wDxNH/CZeJP+fr/AMcj/wDia5iijlXYOZ9zp/8AhMvEn/P1/wCOR/8AxNH/AAmXiT/n6/8AHI//AImuYoo5V2Dmfc6f/hMvEn/P1/45H/8AE0f8Jl4k/wCfr/xyP/4muYoo5V2Dmfc6f/hMvEn/AD9f+OR//E1zFFFNJLYTbe4UUUUCCiiigAooooAKKKKACiiigAooooAKKKKAP//Q4Siiiuw4QooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooA//0fMftE3979BR9om/vfoKgorW7M+Vdif7RN/e/QUfaJv736CoKKLsOVdif7RN/e/QUfaJv736CoKKLsOVdif7RN/e/QUfaJv736CoKKLsOVdif7RN/e/QUfaJv736CoKKLsOVdif7RN/e/QUfaJv736CoKKLsOVdif7RN/e/QUfaJv736CoKKLsOVdif7RN/e/QUfaJv736CoKKLsOVdif7RN/e/QUfaJv736CoKKLsOVdif7RN/e/QUfaJv736CoKKLsOVdif7RN/e/QUfaJv736CoKKLsOVdif7RN/e/QUfaJv736CoKKLsOVdif7RN/e/QUfaJv736CoKKLsOVdif7RN/e/QUfaJv736CoKKLsOVdif7RN/e/QUfaJv736CoKKLsOVdif7RN/e/QUfaJv736CoKKLsOVdif7RN/e/QUfaJv736CoKKLsOVdif7RN/e/QUfaJv736CoKKLsOVdif7RN/e/QUfaJv736CoKKLsOVdif7RN/e/QUfaJv736CoKKLsOVdj/9LyqiiitCQooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooA/9k=",
  "base64",
);

export function stillPicture(width = 320, height = 180): PictureSource {
  return { grab: async () => ({ jpeg: new Uint8Array(STILL_JPEG), width, height }), size: () => ({ width, height }) };
}
