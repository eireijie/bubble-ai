/**
 * What Smart Turn hears: the last 8 s of 16 kHz sound as Whisper sees it, 80 bands by 800 steps of 10 ms.
 * Checked against the model on 538 recordings of real people (docs/voice.md): a slip in here shows there.
 */
export const RATE = 16_000;
export const LENGTH = 8 * RATE;
export const BANDS = 80;
export const STEPS = 800;
const N = 400, HOP = 160, BINS = N / 2 + 1;

const window_ = Float64Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
const cos = Float64Array.from({ length: N }, (_, i) => Math.cos((2 * Math.PI * i) / N));
const sin = Float64Array.from({ length: N }, (_, i) => -Math.sin((2 * Math.PI * i) / N));

/** Slaney's mel scale: even steps up to 1 kHz, then even ratios. */
const toMel = (hz: number) => (hz < 1000 ? (3 * hz) / 200 : 15 + (Math.log(hz / 1000) * 27) / Math.log(6.4));
const toHz = (mel: number) => (mel < 15 ? (200 * mel) / 3 : 1000 * Math.exp((Math.log(6.4) / 27) * (mel - 15)));
/** Which frequencies count towards each band, and how much. */
const bands: [bin: number, weight: number][][] = (() => {
  const top = toMel(RATE / 2), edge = Array.from({ length: BANDS + 2 }, (_, i) => toHz((top * i) / (BANDS + 1)));
  return Array.from({ length: BANDS }, (_, b) => {
    const [low, mid, high] = [edge[b]!, edge[b + 1]!, edge[b + 2]!], scale = 2 / (high - low), out: [number, number][] = [];
    for (let i = 0; i < BINS; i++) {
      const hz = ((RATE / 2) * i) / (BINS - 1), w = Math.min((hz - low) / (mid - low), (high - hz) / (high - mid)) * scale;
      if (w > 0) out.push([i, w]);
    }
    return out;
  });
})();

/** Fourier transform of 400 = 2·2·2·2·5·5 real samples. */
function fourier(x: Float64Array, n: number, at: number, step: number, re: Float64Array, im: Float64Array, to: number) {
  if (n === 1) { re[to] = x[at]!; im[to] = 0; return; }
  const r = n % 5 === 0 ? 5 : 2, m = n / r, turn = N / n;
  for (let k = 0; k < r; k++) fourier(x, m, at + k * step, step * r, re, im, to + k * m);
  const a = new Float64Array(r), b = new Float64Array(r);
  for (let q = 0; q < m; q++) {
    for (let k = 0; k < r; k++) {
      const i = to + k * m + q, t = (k * q * turn) % N;
      a[k] = re[i]! * cos[t]! - im[i]! * sin[t]!;
      b[k] = re[i]! * sin[t]! + im[i]! * cos[t]!;
    }
    for (let j = 0; j < r; j++) {
      let x_ = 0, y = 0;
      for (let k = 0; k < r; k++) {
        const t = (k * j * (N / r)) % N;
        x_ += a[k]! * cos[t]! - b[k]! * sin[t]!;
        y += a[k]! * sin[t]! + b[k]! * cos[t]!;
      }
      re[to + j * m + q] = x_;
      im[to + j * m + q] = y;
    }
  }
}

/** `sound`: up to the moment asked about. Only its last 8 s count; less is filled up with silence before it. */
export function features(sound: Float32Array): Float32Array {
  const heard = sound.length > LENGTH ? sound.subarray(sound.length - LENGTH) : sound, before = LENGTH - heard.length, half = N / 2;
  let mean = 0, spread = 0;
  for (const v of heard) mean += v;
  mean /= LENGTH;
  for (const v of heard) spread += (v - mean) ** 2;
  const scale = 1 / Math.sqrt((spread + before * mean * mean) / LENGTH + 1e-7);
  const x = new Float64Array(LENGTH + N);
  x.fill(-mean * scale);
  for (let i = 0; i < heard.length; i++) x[half + before + i] = (heard[i]! - mean) * scale;
  // the ends are mirrored, so the first and last steps have a whole window
  for (let i = 0; i < half; i++) { x[i] = x[2 * half - i]!; x[half + LENGTH + i] = x[half + LENGTH - 2 - i]!; }

  const out = new Float32Array(BANDS * STEPS), w = new Float64Array(N), re = new Float64Array(N), im = new Float64Array(N), power = new Float64Array(BINS);
  // the silence before is the same at every step
  const same = Math.max(1, Math.floor((before - half) / HOP));
  let loudest = -Infinity;
  for (let t = 0; t < STEPS; t++) {
    if (t > 1 && t < same) { for (let b = 0; b < BANDS; b++) out[b * STEPS + t] = out[b * STEPS + 1]!; continue; }
    for (let i = 0; i < N; i++) w[i] = x[t * HOP + i]! * window_[i]!;
    fourier(w, N, 0, 1, re, im, 0);
    for (let i = 0; i < BINS; i++) power[i] = re[i]! ** 2 + im[i]! ** 2;
    for (let b = 0; b < BANDS; b++) {
      let sum = 0;
      for (const [i, weight] of bands[b]!) sum += power[i]! * weight;
      const level = Math.log10(Math.max(sum, 1e-10));
      out[b * STEPS + t] = level;
      if (level > loudest) loudest = level;
    }
  }
  for (let i = 0; i < out.length; i++) out[i] = (Math.max(out[i]!, loudest - 8) + 4) / 4;
  return out;
}
