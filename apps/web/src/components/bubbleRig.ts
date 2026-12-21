/*
 * What a bubble does while its agent works (2026-12-20): one rig per bubble that plays the authored body moves of the
 * state it is in (bubbleWork.ts: busy, writing the reply, done, stopped, …), holds or plays the faces, and morphs the body
 * into a look (bubbleLooks.ts) with the reference app's springs. Pure: no DOM, no clock (time is passed in, in seconds).
 * The iPhone has the same rig (BubbleRig.swift).
 *
 * Moves: a clip is a few tracks (bubbleClips.ts). Clips of a state play one after another (the busy ones in a shuffled
 * order that never repeats the one before), and a move into another clip, or another state, blends over 0.35 s on the ease
 * (0.4, 0, 0.2, 1). A state with a `next` (done, stopped, waking) goes there when its clips (or its hold) are over, and
 * back at rest the rig says so (`resting`) and the bubble's own face takes over.
 * Morph: the body shrinks into the dot of a look with a half turn (amount and turn: springs at 14 per s, which look
 * changes: 11 per s, all critically damped); the face is shown while it is less than half in.
 */

import { CLIP_DATA, type ClipKeys, type ClipName } from "./bubbleClips.ts";
import { CLIPS as IDLE_CLIPS, REST_POSE, clipTurn } from "./bubbleFace.ts";
import { FaceMotion, cubic, type Face, type FaceNow, FACES } from "./bubbleExpr.ts";
import { OMEGA, Spring, core, type Core, type Morph } from "./bubbleLooks.ts";
import { CLIP_CAP, CYCLE_HOLD, STATES, isFamily, isWorking, lookOf, nextLook, type BubbleState, type IdleClip } from "./bubbleWork.ts";
import { blinkS } from "./bubbleMath.ts";

/** how long a move into another clip or state takes (s), and its ease */
export const BLEND_S = 0.35;
export const BLEND_EASE = [0.4, 0, 0.2, 1] as const;
/** the usual body size in a clip's zoom track: a clip's zoom is against this */
const BODY_ZOOM = 0.6;

const D2R = Math.PI / 180;

/** a track's value at `t`: before the first key the first, after the last the last, between them eased by the key's own ease */
function sample(track: number[][], t: number, n: number): number[] | null {
  if (!track.length) return null;
  const first = track[0];
  if (t <= first[0]) return first.slice(1, 1 + n);
  const last = track[track.length - 1];
  if (t >= last[0]) return last.slice(1, 1 + n);
  let i = 0;
  while (i < track.length - 2 && track[i + 1][0] <= t) i++;
  const a = track[i];
  const b = track[i + 1];
  const e = cubic((t - a[0]) / Math.max(b[0] - a[0], 1e-9), a.slice(1 + n, 5 + n));
  return a.slice(1, 1 + n).map((v, k) => v + (b[1 + k] - v) * e);
}

/** names a clip may call a face by, and the faces they are */
const ALIAS: Record<string, Face> = { thinking: "sad", strange: "inspecting", angry: "neutral", inspect: "inspecting", squint: "squinted", idle: "neutral", smile: "happy", sleep: "sleepy" };
export function faceNamed(name: string): Face {
  const n = name.trim().toLowerCase();
  const f = ALIAS[n] ?? n;
  return (FACES as readonly string[]).includes(f) ? (f as Face) : "neutral";
}

interface Move {
  pose: [number, number, number];
  pos: [number, number];
  squash: [number, number];
  zoom: number;
}
const REST_MOVE: Move = { pose: [...REST_POSE] as [number, number, number], pos: [0, 0], squash: [1, 1], zoom: 1 };
const mixMove = (a: Move, b: Move, e: number): Move => ({
  pose: [a.pose[0] + (b.pose[0] - a.pose[0]) * e, a.pose[1] + (b.pose[1] - a.pose[1]) * e, a.pose[2] + (b.pose[2] - a.pose[2]) * e],
  pos: [a.pos[0] + (b.pos[0] - a.pos[0]) * e, a.pos[1] + (b.pos[1] - a.pos[1]) * e],
  squash: [a.squash[0] + (b.squash[0] - a.squash[0]) * e, a.squash[1] + (b.squash[1] - a.squash[1]) * e],
  zoom: a.zoom + (b.zoom - a.zoom) * e,
});

interface Clip {
  name: ClipName | IdleClip;
  d: number;
  at(t: number): { move: Move; spin: number };
  /** the face it plays at `t` (null: none of its own) */
  face(t: number): Face | null;
  lids(t: number): number;
  blinks: number[];
}

const clipCache = new Map<string, Clip>();
function clipOf(name: ClipName | IdleClip): Clip {
  let c = clipCache.get(name);
  if (c) return c;
  if (name === "B" || name === "D") {
    const k = IDLE_CLIPS[name];
    c = {
      name,
      d: k.d,
      at: (t) => {
        const r = clipTurn(k, t);
        return { move: { pose: [r.pose[0], r.pose[1], r.pose[2]], pos: [0, 0], squash: [1, 1], zoom: 1 }, spin: r.spin };
      },
      face: () => null,
      lids: () => 0,
      blinks: k.blinks,
    };
  } else {
    const k: ClipKeys = CLIP_DATA[name];
    const faces = k.expr.filter(([, v]) => v !== "blink");
    const blinks = k.expr.filter(([, v]) => v === "blink").map(([t]) => t);
    c = {
      name,
      d: k.d,
      at: (t) => {
        const r = sample(k.rot, t, 3);
        const p = sample(k.pos, t, 2);
        const s = sample(k.squash, t, 2);
        const z = sample(k.zoom, t, 1);
        // a clip writes its turn as pitch down, yaw right, roll anticlockwise
        return { move: { pose: r ? [r[1], -r[0], -r[2]] : [0, 0, 0], pos: p ? [p[0], p[1]] : [0, 0], squash: s ? [s[0], s[1]] : [1, 1], zoom: z ? z[0] / BODY_ZOOM : 1 }, spin: 0 };
      },
      face: (t) => {
        let f: Face | null = null;
        for (const [at, v] of faces) {
          if (at <= t + 1e-9) f = faceNamed(v);
          else break;
        }
        return f;
      },
      lids: (t) => sample(k.lids, t, 1)?.[0] ?? 0,
      blinks,
    };
  }
  clipCache.set(name, c);
  return c;
}
/** the anchor a clip squashes about: 0 the middle, -1 the bottom edge */
const anchorOf = (name: ClipName | IdleClip) => (name === "B" || name === "D" ? 0 : CLIP_DATA[name].anchor);

/** a small seeded random (the busy clips' order) */
function seeded(seed: number) {
  let t = seed | 0;
  return () => {
    t = (t + 1831565813) | 0;
    let e = Math.imul(t ^ (t >>> 15), t | 1);
    e ^= e + Math.imul(e ^ (e >>> 7), e | 61);
    return ((e ^ (e >>> 14)) >>> 0) / 4294967296;
  };
}

export interface RigOut {
  /** the look shown, and what the agent is doing (they differ while it cycles) */
  state: BubbleState;
  primary: BubbleState;
  /** the clip it plays now */
  clip: string | null;
  /** yaw, pitch, roll (degrees) of the body's turn, and the half turn on top (degrees) */
  pose: [number, number, number];
  spin: number;
  /** the body's place (body radii, y up), its squash about `anchor`, and its size against the usual */
  pos: [number, number];
  squash: [number, number];
  anchor: number;
  zoom: number;
  face: FaceNow;
  /** how shut the eyes are (blinks and lids) */
  blink: number;
  /** the morph: null when the body is a body */
  morph: Core | null;
  /** back at rest: the bubble's own face may take over */
  resting: boolean;
}

export interface RigOpts {
  seed?: number;
  /** the bubble's size in px (it shapes the zoom) */
  size: number;
  /** reduced motion: end states, no morph */
  still?: boolean;
}

/** how far into a clip the still picture (reduced motion) is taken, of its length */
const STILL_AT = 0.8;

export class Rig {
  state: BubbleState = "idle";
  private rnd: () => number;
  private o: RigOpts;
  /** time in the state and in its clip (s), the clip, and the clips still to play */
  private stateT = 0;
  private clip: Clip | null = null;
  private clipT = 0;
  /** the clips still to play of each state, and the one it played last: a look that comes round again plays another clip */
  private bags = new Map<BubbleState, (ClipName | IdleClip)[]>();
  private lasts = new Map<BubbleState, ClipName | IdleClip | null>();
  /** what the agent is doing (the state asked for); `state` is the look shown, which cycles while it works */
  private primary: BubbleState = "idle";
  private holdT = 0;
  private order = 0;
  /** the move the clip started blending from, and how far along the blend is (s) */
  private from: Move = REST_MOVE;
  private blendT = BLEND_S;
  private move: Move = REST_MOVE;
  private anchor = 0;
  private clipSpin = 0;
  private face = new FaceMotion();
  private held: Face | null = null;
  private blinkAt = -1e9;
  private blinked = 0;
  private time = 0;
  // the morph
  private amount = new Spring(OMEGA.amount, 0);
  private swap = new Spring(OMEGA.swap, 1);
  private spin = new Spring(OMEGA.spin, 0);
  private kind: Morph | null = null;
  private outgoing: Morph | null = null;
  private kindAt = 0;
  private outAt = 0;
  private turned = false;
  private half = 0;
  private dir = 1;
  /** the body's turn when the morph began (to the nearest whole turn) */
  private capture: [number, number, number] | null = null;
  resting = true;

  constructor(o: RigOpts) {
    this.o = o;
    this.rnd = seeded(o.seed ?? 1);
  }

  /** the pose it starts from (where the bubble's own face is) */
  begin(pose: [number, number, number]) {
    this.move = { pose, pos: [0, 0], squash: [1, 1], zoom: 1 };
    this.from = this.move;
    this.blendT = BLEND_S;
  }

  /**
   * What the agent is doing. A working state leads: it shows that look now (unless it is already on it) and, as long as the work
   * goes on, goes round the other looks every CYCLE_HOLD s, with the springy morph between. Anything else is shown as it is.
   */
  setState(s: BubbleState) {
    if (s === this.primary) return;
    this.primary = s;
    if (isWorking(s)) {
      // already on that look: the hold goes on
      if (lookOf(s) !== this.state) this.enter(lookOf(s));
      return;
    }
    this.enter(s);
  }

  private enter(s: BubbleState) {
    this.state = s;
    this.stateT = 0;
    this.holdT = 0;
    this.resting = false;
    this.order = 0;
    const look = STATES[s];
    this.held = look.face ?? null;
    this.startClip(true);
    this.morphTo(look.morph ?? null);
    if (this.o.still) this.settle();
  }

  /** the work goes on and the reduced-motion end state is not asked for */
  private cycling() {
    return isWorking(this.primary) && !this.o.still;
  }

  private morphTo(k: Morph | null) {
    const was = this.kind;
    if (k && k !== was) {
      if (was && this.amount.x > 0.02) {
        this.outgoing = was;
        this.outAt = this.kindAt;
        this.swap.x = this.o.still ? 1 : 0;
      } else {
        this.outgoing = null;
        this.swap.x = 1;
      }
      this.swap.v = 0;
      this.swap.t = 1;
      this.kind = k;
      this.kindAt = this.time;
    }
    this.target = k;
    const on = k != null;
    this.amount.t = on ? 1 : 0;
    if (on !== this.turned) {
      if (on && !this.o.still) this.dir = this.rnd() < 0.5 ? 1 : -1;
      if (!this.o.still) {
        this.half += Math.PI * this.dir;
        this.spin.t = this.half;
      }
      this.turned = on;
    }
  }
  private target: Morph | null = null;

  /** the next clip of the state: in order for the ones that end (done), shuffled for the ones that go round */
  private nextClip(): ClipName | IdleClip | null {
    const look = STATES[this.state];
    if (!look.clips.length) return null;
    if (look.next && look.hold == null) return look.clips[this.order] ?? null;
    let bag = this.bags.get(this.state) ?? [];
    if (!bag.length) {
      bag = [...look.clips];
      for (let i = bag.length - 1; i > 0; i--) {
        const j = Math.floor(this.rnd() * (i + 1));
        [bag[i], bag[j]] = [bag[j], bag[i]];
      }
      const k = bag.findIndex((c) => c !== this.lasts.get(this.state));
      if (k > 0) [bag[0], bag[k]] = [bag[k], bag[0]];
    }
    const next = bag.shift() ?? null;
    this.bags.set(this.state, bag);
    return next;
  }

  private startClip(blend: boolean) {
    const name = this.nextClip();
    this.lasts.set(this.state, name);
    this.clip = name ? clipOf(name) : null;
    this.clipT = 0;
    this.blinked = 0;
    this.anchor = name ? anchorOf(name) : 0;
    if (blend) {
      this.from = this.move;
      this.blendT = 0;
    }
  }

  private blinkOn() {
    return this.time - this.blinkAt < 0.26;
  }

  /** where its clip is (the body at the clip's own time), blended in from where the last one ended */
  private pose(): { move: Move; spin: number } {
    const target = this.clip ? this.clip.at(this.clipT) : { move: REST_MOVE, spin: 0 };
    this.clipSpin = target.spin;
    if (this.blendT >= BLEND_S) return target;
    return { move: mixMove(this.from, target.move, cubic(this.blendT / BLEND_S, BLEND_EASE)), spin: target.spin };
  }

  /** Move on `dt` s. */
  step(dt: number): RigOut {
    const d = Math.min(0.1, Math.max(0, dt));
    this.time += d;
    this.stateT += d;
    if (this.blendT < BLEND_S) this.blendT = Math.min(BLEND_S, this.blendT + d);
    const look = STATES[this.state];
    // the clip: on, and on to the next
    if (this.clip) {
      this.clipT += d;
      while (this.clip && this.clipT >= (isWorking(this.state) ? Math.min(this.clip.d, CLIP_CAP) : this.clip.d)) {
        const left = this.clipT - (isWorking(this.state) ? Math.min(this.clip.d, CLIP_CAP) : this.clip.d);
        // a busy or writing-the-reply look visited in the round (the work is another kind) plays one clip and goes on
        if (this.cycling() && isFamily(this.state) && !isFamily(this.primary)) {
          this.enter(nextLook(this.state));
          break;
        }
        if (look.next && look.hold == null) {
          this.order++;
          if (this.order >= look.clips.length) {
            this.primary = look.next;
            this.enter(look.next);
            break;
          }
        }
        this.startClip(false);
        this.clipT = left;
        this.from = this.move;
        this.blendT = 0;
      }
    }
    if (look.next && look.hold != null && this.stateT >= look.hold) {
      this.primary = look.next;
      this.enter(look.next);
    }
    // working: it goes on to the next look when this one has had its time
    if (this.cycling() && !isFamily(this.primary)) {
      this.holdT += d;
      if (this.holdT >= CYCLE_HOLD) this.enter(nextLook(this.state));
    }
    const cur = this.clip;
    // blinks of the clip as it crosses them, and the face it wants (the one it holds, else the clip's own, else the plain one)
    if (cur) {
      while (this.blinked < cur.blinks.length && this.clipT >= cur.blinks[this.blinked]) {
        this.blinkAt = this.time;
        this.blinked++;
      }
    }
    const want: Face = this.held ?? (cur ? cur.face(this.clipT) : null) ?? "neutral";
    if (want !== this.face.face) this.face.set(want, false, this.blinkOn());
    if (!this.blinkOn()) this.face.release();
    this.face.step(d);
    // the morph
    this.drive(d);
    const { move, spin } = this.pose();
    this.move = move;
    const v = 1 - Math.min(1, Math.max(0, this.amount.x));
    const morphing = this.amount.x > 0 || !this.settled();
    if (morphing && !this.capture) this.capture = [360 * Math.round(move.pose[0] / 360), 360 * Math.round(move.pose[1] / 360), 360 * Math.round(move.pose[2] / 360)];
    if (!morphing) this.capture = null;
    const S = this.capture ?? [0, 0, 0];
    const yaw = S[0] + (move.pose[0] - S[0]) * v;
    // a turn of more than half a circle (some clips go right round) is a spin on top of the turn the body can really make
    const lim = ((((yaw + 180) % 360) + 360) % 360) - 180;
    const pose: [number, number, number] = [lim, S[1] + (move.pose[1] - S[1]) * v, S[2] + (move.pose[2] - S[2]) * v];
    const half = ((((this.spin.x % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)) / D2R) || 0;
    const m = this.morphFrame();
    const lids = Math.max(cur ? cur.lids(this.clipT) : 0, blinkS(this.time - this.blinkAt));
    const faceNow = this.face.now();
    const blink = Math.max(lids, faceNow.lids);
    const quiet = this.state === "idle" && !this.morphing() && this.blendT >= BLEND_S && !this.face.moving;
    this.resting = quiet;
    return {
      state: this.state,
      primary: this.primary,
      clip: this.clip ? (this.clip.name as string) : null,
      pose,
      spin: spin + half + (yaw - lim),
      pos: [move.pos[0] * v, move.pos[1] * v],
      squash: [1 + (move.squash[0] - 1) * v, 1 + (move.squash[1] - 1) * v],
      anchor: this.anchor,
      zoom: move.zoom,
      face: faceNow,
      blink,
      morph: m,
      resting: quiet,
    };
  }

  private morphing() {
    return this.amount.x > 0.001 || this.amount.t > 0;
  }
  private settled() {
    return Math.abs(this.amount.x - this.amount.t) < 0.001 && Math.abs(this.spin.t - this.spin.x) < 0.01 && this.swap.x > 0.996;
  }

  private drive(dt: number) {
    if (this.target == null && this.amount.x < 0.004) {
      this.kind = null;
      this.outgoing = null;
    }
    if (this.swap.x > 0.996) this.outgoing = null;
    if (this.o.still) {
      this.swap.x = 1;
      this.spin.x = this.spin.t;
      this.amount.x = this.amount.t;
      return;
    }
    for (const s of [this.amount, this.swap, this.spin]) s.step(dt);
  }

  private morphFrame(): Core | null {
    if (!this.kind && this.amount.x < 0.001) return null;
    return core({ amount: this.amount.x, kind: this.kind, outgoing: this.outgoing, swap: this.swap.x, clock: this.time - this.kindAt, outClock: this.time - this.outAt, still: !!this.o.still }, this.o.size);
  }

  /** the end state without any motion (reduced motion): every spring where it is going, the clip taken late in its length */
  settle(): RigOut {
    this.amount.snap();
    this.swap.snap();
    this.spin.snap();
    if (this.clip) {
      this.clipT = Math.min(this.clip.d * STILL_AT, this.clip.d - 1e-3);
      this.blendT = BLEND_S;
    }
    this.o.still = true;
    this.drive(0);
    this.face.set(this.held ?? this.clip?.face(this.clipT) ?? "neutral");
    this.face.p = 1;
    this.face.from = this.face.to;
    return this.step(0);
  }
}
