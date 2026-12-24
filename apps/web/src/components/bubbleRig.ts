/*
 * What a bubble does while its agent works (2026-12-20): one rig per bubble that plays the authored body moves of the
 * state it is in (bubbleWork.ts: busy, writing the reply, done, stopped, …), holds or plays the faces, and morphs the body
 * into a look (bubbleLooks.ts) with the reference app's springs. Pure: no DOM, no clock (time is passed in, in seconds).
 * The iPhone has the same rig (BubbleRig.swift).
 *
 * Moves: a clip is a few tracks (bubbleClips.ts) or keys (bubbleMoves.ts). While the agent works, the rig follows its own
 * plan for that kind of work (bubbleMoves.ts makePlan), read against the clock it is given, so two bubbles of one agent match
 * and two agents do not. Other states play their clips in order. A move into another blends over 0.35 s on the ease
 * (0.4, 0, 0.2, 1). A state with a `next` (done, stopped, waking) goes there when its clips (or its hold) are over, and
 * back at rest the rig says so (`resting`) and the bubble's own face takes over.
 * Morph: the body shrinks into the dot of a look, no turning (how far in: a spring at 14 per s; which look: 11 per s; both critically
 * damped); the face fades out over the last of the first half.
 */

import { CLIP_DATA, type ClipKeys, type ClipName } from "./bubbleClips.ts";
import { CLIPS as IDLE_CLIPS, REST_POSE, clipTurn } from "./bubbleFace.ts";
import { FaceMotion, cubic, type Face, type FaceNow, FACES } from "./bubbleExpr.ts";
import { OMEGA, Spring, core, type Core, type Morph } from "./bubbleLooks.ts";
import { MOVES, hashSeed, claim, makePlan, pieceAt, pieceSince, seeded, type MoveDef, type MoveName, type Plan, type Segment } from "./bubbleMoves.ts";
import { STATES, isWorking, type BubbleState, type IdleClip } from "./bubbleWork.ts";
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

type AnyClip = ClipName | IdleClip | MoveName;

interface Clip {
  name: AnyClip;
  d: number;
  at(t: number): { move: Move; spin: number };
  /** the face it plays at `t` (null: none of its own) */
  face(t: number): Face | null;
  lids(t: number): number;
  blinks: number[];
}

const clipCache = new Map<string, Clip>();
const isMove = (name: AnyClip): name is MoveName => name in MOVES;
const smooth = (e: number) => e * e * (3 - 2 * e);

/** a move's keys as a clip: eased from key to key */
function moveClip(name: MoveName): Clip {
  const m: MoveDef = MOVES[name];
  const full = m.keys.map((q) => [q.t, q.yaw ?? 0, q.pitch ?? 0, q.roll ?? 0, q.x ?? 0, q.y ?? 0, q.sx ?? 1, q.sy ?? 1, q.zoom ?? 1]);
  return {
    name,
    d: m.d,
    at: (t) => {
      let i = 0;
      while (i < full.length - 2 && full[i + 1][0] <= t) i++;
      const a = full[i];
      const b = full[i + 1] ?? a;
      const e = smooth(Math.min(1, Math.max(0, (t - a[0]) / Math.max(b[0] - a[0], 1e-9))));
      const v = (j: number) => a[j] + (b[j] - a[j]) * e;
      return { move: { pose: [v(1), v(2), v(3)], pos: [v(4), v(5)], squash: [v(6), v(7)], zoom: v(8) }, spin: 0 };
    },
    face: (t) => {
      let f: Face | null = null;
      for (const [at, v] of m.faces ?? []) if (at <= t + 1e-9) f = v;
      return f;
    },
    lids: () => 0,
    blinks: m.blinks ?? [],
  };
}

function clipOf(name: AnyClip): Clip {
  let c = clipCache.get(name);
  if (c) return c;
  if (isMove(name)) c = moveClip(name);
  else if (name === "B" || name === "D") {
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
const anchorOf = (name: AnyClip) => (isMove(name) ? ((MOVES[name] as MoveDef).anchor ?? 0) : name === "B" || name === "D" ? 0 : CLIP_DATA[name].anchor);

/** how long a clip is (s) */
export const clipLength = (name: AnyClip) => clipOf(name).d;

/** each agent's plan for each kind of work, made once */
const plans = new Map<string, Plan<AnyClip>>();
export function planFor(seed: number, s: BubbleState): Plan<AnyClip> {
  const key = `${seed}:${s}`;
  let p = plans.get(key);
  if (!p) {
    if (plans.size > 300) plans.clear();
    plans.set(key, (p = makePlan<AnyClip>(hashSeed(key), STATES[s].clips, !!STATES[s].morph, clipLength)));
  }
  return p;
}

/** a move as a segment plays it: bigger or smaller, and perhaps the other way round (a full roll is never scaled) */
function styled(m: Move, amp: number, mirror: boolean, full: boolean): Move {
  const a = full ? 1 : amp;
  const side = mirror ? -a : a;
  return { pose: [m.pose[0] * side, m.pose[1] * a, m.pose[2] * side], pos: [m.pos[0] * side, m.pos[1] * a], squash: [1 + (m.squash[0] - 1) * a, 1 + (m.squash[1] - 1) * a], zoom: 1 + (m.zoom - 1) * a };
}
/** the same turn, the short way round from here */
const wrap = (deg: number) => ((((deg + 180) % 360) + 360) % 360) - 180;

export interface RigOut {
  /** what the agent is doing */
  state: BubbleState;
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
  /** while it works: the move it is on (or its kind's look), which way round, and whether this opens the piece of work */
  move: string | null;
  mirror: boolean;
  opening: boolean;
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
  private o: RigOpts;
  /** time in the state and in its clip (s), and the clip */
  private stateT = 0;
  private clip: Clip | null = null;
  private clipT = 0;
  /** which of the state's clips plays (states that do not work) */
  private order = 0;
  /** while it works: the plan's segment, and its key */
  private seg: Segment<AnyClip> | null = null;
  private segKey = "";
  private playing: { move: string | null; mirror: boolean; opening: boolean } = { move: null, mirror: false, opening: false };
  /** the move the clip started blending from, and how far along the blend is (s) */
  private from: Move = REST_MOVE;
  private blendT = BLEND_S;
  private move: Move = REST_MOVE;
  private anchor = 0;
  private face = new FaceMotion();
  private held: Face | null = null;
  private blinkAt = -1e9;
  private blinked = 0;
  private time = 0;
  // the morph
  private amount = new Spring(OMEGA.amount, 0);
  private swap = new Spring(OMEGA.swap, 1);
  private kind: Morph | null = null;
  private outgoing: Morph | null = null;
  private kindAt = 0;
  /** this agent's own pace and place in the dots' wave, so two that start thinking together do not pulse alike */
  private dots: { rate: number; phase: number };
  private outAt = 0;
  /** the body's turn when the morph began (to the nearest whole turn) */
  private capture: [number, number, number] | null = null;
  resting = true;

  constructor(o: RigOpts) {
    this.o = o;
    const rnd = seeded(hashSeed(`dots:${o.seed ?? 1}`));
    this.dots = { rate: 0.75 + rnd() * 0.55, phase: rnd() * 1.4 };
  }

  /** the pose it starts from (where the bubble's own face is) */
  begin(pose: [number, number, number]) {
    this.move = { pose, pos: [0, 0], squash: [1, 1], zoom: 1 };
    this.from = this.move;
    this.blendT = BLEND_S;
  }

  /** What the agent is doing. A working state follows the agent's plan for it from the next step; anything else is shown as it is. */
  setState(s: BubbleState) {
    if (s === this.state) return;
    this.enter(s);
  }

  private enter(s: BubbleState) {
    this.state = s;
    this.stateT = 0;
    this.resting = false;
    this.order = 0;
    this.seg = null;
    this.segKey = "";
    this.playing = { move: null, mirror: false, opening: false };
    const look = STATES[s];
    this.held = look.face ?? null;
    if (!isWorking(s) || this.o.still) {
      this.startClip(look.clips[0] ?? null, 0);
      this.morphTo(look.morph ?? null);
    }
    if (this.o.still) this.settle();
  }

  /** Where its piece of work is at `clock`: into the plan's segment, its clip, look and blinks. */
  private follow(clock: number, dt: number) {
    const seed = this.o.seed ?? 1;
    const work = `${seed}:${this.state}`;
    const since = pieceSince(work, clock);
    const plan = planFor(seed, this.state);
    const at = pieceAt(plan, clock - since, hashSeed(`${work}:${since.toFixed(2)}`));
    const { local } = at;
    // what it plays is the agent's choice, the same for every bubble of it, and never a move another agent is on
    const choice = claim<AnyClip>({ agent: work, id: `${since.toFixed(2)}:${at.key}`, now: clock, left: at.seg.dur - local, seg: at.seg, index: at.index, plan, opening: at.opening, state: this.state, lengthOf: clipLength });
    const seg: Segment<AnyClip> = { ...at.seg, clip: choice.clip, mirror: choice.mirror, morph: choice.morph, speed: choice.speed };
    const key = `${at.key}:${seg.clip}:${seg.mirror}`;
    this.playing = { move: choice.move, mirror: seg.mirror, opening: at.opening };
    const t = local * seg.speed;
    if (key !== this.segKey) {
      // a new state blends from where the body is; the next segment of the same one is already `local` into its blend
      this.startClip(seg.clip, this.seg ? Math.min(local, dt) : 0);
      this.seg = seg;
      this.segKey = key;
      while (this.blinked < this.clip!.blinks.length && this.clip!.blinks[this.blinked] < t - dt * seg.speed) this.blinked++;
      this.morphTo(seg.morph ? (STATES[this.state].morph ?? null) : null, local);
    }
    this.clipT = t;
  }

  private morphTo(k: Morph | null, age = 0) {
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
      this.kindAt = this.time - age;
    }
    this.target = k;
    this.amount.t = k != null ? 1 : 0;
  }
  private target: Morph | null = null;

  private startClip(name: AnyClip | null, blended: number) {
    this.clip = name ? clipOf(name) : null;
    this.clipT = 0;
    this.blinked = 0;
    this.anchor = name ? anchorOf(name) : 0;
    this.from = { ...this.move, pose: [wrap(this.move.pose[0]), this.move.pose[1], wrap(this.move.pose[2])] };
    this.blendT = blended;
  }

  private blinkOn() {
    return this.time - this.blinkAt < 0.26;
  }

  /** where its clip is (the body at the clip's own time), blended in from where the last one ended */
  private pose(): { move: Move; spin: number } {
    const raw = this.clip ? this.clip.at(this.clipT) : { move: REST_MOVE, spin: 0 };
    const g = this.seg;
    const target = g ? { move: styled(raw.move, isMove(g.clip) ? g.amp : Math.min(1, g.amp), g.mirror, g.clip === "roll"), spin: raw.spin } : raw;
    if (this.blendT >= BLEND_S) return target;
    return { move: mixMove(this.from, target.move, cubic(this.blendT / BLEND_S, BLEND_EASE)), spin: target.spin };
  }

  /** Move on `dt` s. `now` is the clock the plan is read against (s); left out, the rig's own time. */
  step(dt: number, now?: number): RigOut {
    const d = Math.min(0.1, Math.max(0, dt));
    this.time += d;
    this.stateT += d;
    if (this.blendT < BLEND_S) this.blendT = Math.min(BLEND_S, this.blendT + d);
    const look = STATES[this.state];
    if (isWorking(this.state) && !this.o.still) this.follow(now ?? this.time, d);
    else if (this.clip) {
      this.clipT += d;
      while (this.clip && this.clipT >= this.clip.d) {
        const left = this.clipT - this.clip.d;
        this.order++;
        if (look.next && look.hold == null && this.order >= look.clips.length) {
          this.enter(look.next);
          break;
        }
        this.startClip(look.clips[this.order % look.clips.length], 0);
        this.clipT = left;
      }
    }
    if (look.next && look.hold != null && this.stateT >= look.hold) this.enter(look.next);
    const cur = this.clip;
    // blinks of the clip as it crosses them, and the face it wants (the one it holds, else the clip's own, else the plain one)
    if (cur) {
      while (this.blinked < cur.blinks.length && this.clipT >= cur.blinks[this.blinked]) {
        this.blinkAt = this.time;
        this.blinked++;
      }
    }
    const want: Face = this.held ?? (cur ? cur.face(this.clipT) : null) ?? "neutral";
    if (want !== this.face.face) this.face.set(want, want === "narrow" || this.face.face === "narrow", this.blinkOn());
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
    const m = this.morphFrame();
    const lids = Math.max(cur ? cur.lids(this.clipT) : 0, blinkS(this.time - this.blinkAt));
    const faceNow = this.face.now();
    const blink = Math.max(lids, faceNow.lids);
    const quiet = this.state === "idle" && !this.morphing() && this.blendT >= BLEND_S && !this.face.moving;
    this.resting = quiet;
    return {
      state: this.state,
      clip: this.clip ? (this.clip.name as string) : null,
      pose,
      spin: spin + (yaw - lim),
      pos: [move.pos[0] * v, move.pos[1] * v],
      squash: [1 + (move.squash[0] - 1) * v, 1 + (move.squash[1] - 1) * v],
      anchor: this.anchor,
      zoom: move.zoom,
      face: faceNow,
      blink,
      morph: m,
      resting: quiet,
      ...this.playing,
    };
  }

  private morphing() {
    return this.amount.x > 0.001 || this.amount.t > 0;
  }
  private settled() {
    return Math.abs(this.amount.x - this.amount.t) < 0.001 && this.swap.x > 0.996;
  }

  private drive(dt: number) {
    if (this.target == null && this.amount.x < 0.004) {
      this.kind = null;
      this.outgoing = null;
    }
    if (this.swap.x > 0.996) this.outgoing = null;
    if (this.o.still) {
      this.swap.x = 1;
        this.amount.x = this.amount.t;
      return;
    }
    for (const s of [this.amount, this.swap]) s.step(dt);
  }

  private morphFrame(): Core | null {
    if (!this.kind && this.amount.x < 0.001) return null;
    const at = (k: Morph | null, since: number) => {
      const t = this.time - since;
      return k === "thinking" && !this.o.still ? t * this.dots.rate + this.dots.phase : t;
    };
    return core({ amount: this.amount.x, kind: this.kind, outgoing: this.outgoing, swap: this.swap.x, clock: at(this.kind, this.kindAt), outClock: at(this.outgoing, this.outAt), still: !!this.o.still }, this.o.size);
  }

  /** the end state without any motion (reduced motion): every spring where it is going, the clip taken late in its length */
  settle(): RigOut {
    this.amount.snap();
    this.swap.snap();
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
