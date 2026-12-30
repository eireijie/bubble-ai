/**
 * Calls hear the person on them, not the room. A microphone picks up a television and people talking
 * across the room as well, and the browser's own volume control makes them as loud as whoever sits in
 * front of it. So that is off, and what comes in goes through a gate that learns how loud the caller is
 * and lets nothing through that is far quieter. It also evens out their volume for the recogniser.
 *
 * Missing the caller is worse than hearing the room. The same person is easily three times (10 dB) as loud
 * from one minute to the next, and half of what they say is 8 dB under their loudest: at half their
 * loudness, where this once began, it cut out most of what they said after a lively moment.
 *
 * So the gate only opens for them, and a whole phrase is judged afterwards (`faint`): a soft sentence of the
 * caller's has many moments that would open it, someone's across the room has one or two.
 */

/** Of the sound let through, in frames: voices, those loud enough to open the gate, and those as loud as only the caller is. */
export interface Heard { voiced: number; strong: number; clear: number }
/** Given how loud the moment is, says how much to turn it up (0: shut). `near`: how loud the caller is, 0 until that's known. */
export interface NearGate extends Heard { (rms: number): number; near: number }

/** Someone across the room, not the caller. Too short to tell counts as the caller, and so does a "yes" over a television. */
export const faint = ({ voiced, strong, clear }: Heard) => voiced >= 12 && clear < 3 && strong < voiced * 0.1;

/** Its input is measured this often. */
export const FRAME_MS = 20;

/**
 * One gate; `known` is how loud the caller was on the call before. Runs in the audio thread from its
 * own source text, so it uses nothing from outside itself.
 */
export function nearGate(known = 0): NearGate {
  /** of the caller's loudness: to be let in, and to stay in once they are */
  const ENTER = 0.2, STAY = 0.08;
  /** and to be them beyond doubt */
  const CLEAR = 0.5;
  /** open this long after the last sound that counts (in frames of 20 ms), so soft word endings pass */
  const HOLD = 25;
  /** sound too quiet to be let in keeps it open this long at most, or a television would hold it open for good */
  const LAST = 50;
  /** the caller is the loudest there is: what the latest speech (8 s of it) went over for half a second, which a slam or a cough doesn't */
  const KEEP = 400, HALF_SECOND = 25;
  /** heard, but shut out: this much of it halves what's asked for, in case it's the caller who moved away */
  const HALVES = 1500;
  /** the loudness the recogniser gets, and the most it's turned up for that */
  const EVEN = 0.16, MOST = 10;
  const last = [0, 0, 0], heard: number[] = [];
  let at = 0, near = known * 0.7, floor = 0.002, open = 0, since = LAST, lately: number[] = [];
  const gate = ((rms: number) => {
    last[at++ % 3] = rms;
    const level = Math.sqrt((last[0] ** 2 + last[1] ** 2 + last[2] ** 2) / 3);
    floor = rms < floor ? Math.max(0.0003, rms) : floor + (rms - floor) * (open ? 0.0005 : 0.001);
    const voice = level > Math.max(0.0025, floor * 2.5);
    if (voice && level > near * ENTER) since = 0;
    else since++;
    if (voice && (open || !since)) {
      gate.voiced++;
      if (!since) gate.strong++;
      if (level > near * CLEAR) gate.clear++;
    }
    if (voice && since < LAST && level > near * (open ? STAY : ENTER)) {
      open = HOLD;
      // how loud the caller is isn't learned from someone across the room, who may go on right after them: the last second tells
      lately.push(since ? 0 : 1);
      if (lately.length > 50) lately.shift();
      if (lately.length < 12 || lately.reduce((a, b) => a + b) >= lately.length * 0.15) heard.push(level);
      if (heard.length > KEEP) heard.shift();
      if (heard.length > HALF_SECOND) near = Math.max(heard.slice().sort((a, b) => b - a)[HALF_SECOND], heard.length < KEEP / 2 ? near : 0);
    } else {
      if (open && !--open) lately = [];
      if (voice && !open) {
        const less = 0.5 ** (1 / HALVES);
        near *= less;
        // what it remembers of them too, or the first word let in would shut it again
        for (let i = 0; i < heard.length; i++) heard[i] *= less;
      }
    }
    gate.near = near;
    return open ? (near ? Math.min(MOST, EVEN / near) : 2) : 0;
  }) as NearGate;
  gate.near = near;
  gate.voiced = gate.strong = gate.clear = 0;
  return gate;
}

/** Sound is held back this long, so the first syllable is already let through when the gate opens. */
const AHEAD_MS = 60;
const WORKLET = `const nearGate = (${nearGate.toString()});
registerProcessor("bubble-near", class extends AudioWorkletProcessor {
  constructor(o) { super(); this.gate = nearGate(o.processorOptions.known); this.told = 0; this.size = Math.round(sampleRate * ${FRAME_MS / 1000}); this.sum = 0; this.n = 0; this.want = 0; this.gain = 0; this.late = new Float32Array(Math.round(sampleRate * ${AHEAD_MS / 1000})); this.at = 0; }
  process(inputs, outputs) {
    const from = inputs[0]?.[0], to = outputs[0][0];
    for (let i = 0; i < to.length; i++) {
      const x = from ? from[i] : 0;
      this.sum += x * x;
      if (++this.n === this.size) { this.want = this.gate(Math.sqrt(this.sum / this.n)); this.sum = this.n = 0; if (++this.told === 5) { this.told = 0; const { near, voiced, strong, clear } = this.gate; this.port.postMessage({ near, voiced, strong, clear }); } }
      this.gain += (this.want - this.gain) * 0.004;
      to[i] = Math.max(-1, Math.min(1, this.late[this.at] * this.gain));
      this.late[this.at] = x;
      this.at = (this.at + 1) % this.late.length;
    }
    return true;
  }
});`;

const KNOWN = "bubble.near";
/** How loud the caller was last time on this device, so a call that starts in a noisy room knows whom to hear. */
function known(): number {
  try { return Math.min(1, Math.max(0, Number(localStorage.getItem(KNOWN)) || 0)); } catch { return 0; }
}

/** The microphone with only the caller in it. `turn`: what was let through since the turn before; `next` begins another. */
export interface NearMicrophone { stream: MediaStream; turn(): Heard; next(): void }
export async function onlyNear(context: AudioContext, stream: MediaStream): Promise<NearMicrophone> {
  const url = URL.createObjectURL(new Blob([WORKLET], { type: "text/javascript" }));
  try {
    await context.audioWorklet.addModule(url);
  } finally {
    URL.revokeObjectURL(url);
  }
  const gate = new AudioWorkletNode(context, "bubble-near", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], processorOptions: { known: known() }, channelCount: 1, channelCountMode: "explicit" });
  let now: Heard = { voiced: 0, strong: 0, clear: 0 }, before = now, saved = "", still = 0;
  gate.port.onmessage = ({ data }) => {
    // after a second of nothing it's another turn, even when what came before never became words
    if (data.voiced === now.voiced) still++;
    else { if (still >= 10) before = now; still = 0; }
    now = { voiced: data.voiced, strong: data.strong, clear: data.clear };
    const near = data.near ? Number(data.near).toFixed(4) : "";
    if (near && near !== saved) try { localStorage.setItem(KNOWN, saved = near); } catch { /* it learns it again next time */ }
  };
  const out = context.createMediaStreamDestination();
  context.createMediaStreamSource(stream).connect(gate).connect(out);
  return { stream: out.stream, turn: () => ({ voiced: now.voiced - before.voiced, strong: now.strong - before.strong, clear: now.clear - before.clear }), next: () => { before = now; } };
}
