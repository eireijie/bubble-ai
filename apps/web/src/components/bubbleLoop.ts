import { onSeen, windowVisible } from "../seen.ts";
import { motionReduced } from "../theme.ts";
import {
  FRONT,
  GAZE_EASE,
  POKE_D,
  POKES,
  POSE_EASE,
  REST,
  TAU,
  TYPING_MS,
  blinkS,
  bounce,
  clamp1,
  easeK,
  nodPitch,
  glassFor,
  spinYaw,
  type Poke,
  type Pose,
} from "./bubbleMath.ts";
import { blinkClosed, faceMoving, faceStep, freshFace, gaze, goHome, midClip, over as overBox, quietNext, setHome, tapFace, COMPACT_BELOW, QUIET_MS, REACH, REST_POSE, THERE_MS, type Face } from "./bubbleFace.ts";
import { eyePath, type EyeMode, type Pose as FacePose } from "./bubbleEyes.ts";
import { eyeClip, placedEyes } from "./bubbleRim.ts";
import type { BubbleShape } from "@bubble-ai/core/src/appearance.ts";
import { seqLookAt, type SeqLook } from "./bubbleSequence.ts";
import { dotPx, pop as popAt } from "./bubbleFx.ts";
import { FaceMotion, still as stillFace, type Face as FaceName, type Mix } from "./bubbleExpr.ts";
import { Rig, type RigOut } from "./bubbleRig.ts";
import { hashSeed } from "./bubbleMoves.ts";
import { toRadii, type Core, type Part } from "./bubbleLooks.ts";
import { WAKING_FOR, type BubbleState } from "./bubbleWork.ts";
import { anySequence, hookDirector, onSequence, seqFor, stateToShow, tick as tickSequences } from "./bubbleDirector.ts";

/*
 * One loop for every bubble on the page (2026-11-30, canvas "Agents that follow you and react").
 * Bubbles register their parts; one requestAnimationFrame moves them all and stops when nothing is
 * moving. It skips bubbles off screen (IntersectionObserver), stops while nobody can see the window (seen.ts), and
 * works a frame out and writes a style only when something changed. The sidebar can hold dozens of bubbles; at rest none of them
 * costs anything.
 *
 * A bubble rests still in the reference app's rest pose (bubbleFace.ts) and plays only when it is *playing*: the pointer is over it
 * (anywhere on the row or tile it stands in, [data-bub-host]; else its box plus 4 px), it is big, or it was tapped. Playing
 * it bridges to the idle clips (small turns and blinks); the pointer over it leads, and it turns all the way toward it by
 * the bubble's own edge. A big one also looks at the box you're typing in.
 * A click spins, bounces or nods. An agent's sequences (bubbleDirector.ts) play on every bubble of it in that chat.
 * A bubble given a pose turns to it and holds it. With nothing moving the loop sleeps.
 *
 * A calm one (an empty chat's, a profile's) plays by itself only while somebody is there: within 10 s of the pointer
 * moving, a press, a key, a scroll, something typed, the window coming back or a calm bubble being put on the page. Left
 * alone it plays out the clip it's in and rests, eyes open, with one quiet turn every 15 to 25 s (2026-12-26, the owner's
 * choice: turning all the time it took about 6 % of a processor core for as long as an empty chat was on screen).
 */

export interface BubbleOpts {
  size: number;
  /** big (96px and up, or a hero): also looks at the box you're typing in */
  big: boolean;
  /** a big one that rests while nobody is there (an empty chat's, a profile's) */
  calm?: boolean;
  /** a photo instead of a drawn bubble: it leans, no face */
  photo: boolean;
  /** the whole body turns with roll (a round bubble with nothing worn); otherwise only the face tips */
  bodyRoll: boolean;
  /** the shape: which surface the eyes sit on (bubbleEyes.ts), and the eye style (plain, happy arches, a wink) */
  shape: BubbleShape;
  eyes: EyeMode;
  /** animate at all (off: painted once in the rest pose) */
  moving: boolean;
  /** turns toward the pointer while hovered */
  follow: boolean;
  /** with follow: turns toward the pointer anywhere on the page, not only over it (the onboarding bubble) */
  chase?: boolean;
  /** a click pokes it ("spin": every click is a full turn) */
  interactive: boolean | "spin";
  /** the agent's sequences in a chat ("agentId|channelId") */
  seq: string | null;
  /** working with no sequence of its own: it shows the look for this state (bubbleWork.ts) */
  working: boolean;
  work?: BubbleState;
  /** whose bubble it is (the agent's handle): its own order of working moves, the same wherever it is shown (bubbleMoves.ts) */
  who?: string;
  /** a face it holds while it is not working (listening: calm, asleep: sleepy, …) */
  face?: FaceName | null;
  /** can't be reached: its still picture faces you, head a little down, so the sad eyes sit level */
  away?: boolean;
  /** the active avatar under a message: it pops in when it appears (bubbleFx.ts) */
  pop?: boolean;
  /** talking on a call: little nods */
  talking: boolean;
  /** the pose it rests in instead of the usual one (the floating bubble's states); it turns there on its own */
  pose?: FacePose;
}

interface Parts {
  root: HTMLElement;
  body: HTMLElement | null;
  eyes: SVGPathElement[];
  /** each ball's glass and rim: the bright centre and the rainbow turn with the face */
  glass: HTMLElement[];
  rims: HTMLElement[];
  dots: HTMLElement | null;
  dot: HTMLElement[];
  /** the ink and pencil of the looks (an svg over the bubble) */
  fx: SVGElement | null;
  ink: SVGPathElement | null;
  pencil: SVGGElement | null;
}

interface Live {
  p: Parts;
  o: BubbleOpts;
  visible: boolean;
  hover: boolean;
  /** where it looks (−1…1) and how much it's holding that look */
  cx: number;
  cy: number;
  hold: number;
  /** how much the pointer leads the face (0…1), eased away when a script or the working look takes over */
  lean: number;
  /** its own face: where it looks, glances and blinks (null while a sequence or the dots drive the pose) */
  face: Face;
  engine: boolean;
  /** painted at least once since the last change, so an idle frame can be skipped */
  painted: boolean;
  pose: Pose;
  eyeMode: "open" | "happy";
  modeWant: "open" | "happy";
  swapAt: number;
  /** when its last sequence blink started */
  rb: number;
  /** a sequence step whose blink already happened */
  blinked: number;
  poke: { kind: Poke; at: number } | null;
  pk: number;
  /** the working rig (made when it first works), and the held face of the bubble's own engine */
  rig: Rig | null;
  fm: FaceMotion;
  /** until when the surprise of waking up lasts (s) */
  wakeUntil: number;
  /** a photo's lean */
  lx: number;
  ly: number;
  lr: number;
  /** where it is on screen this frame, read before anything is written (null: not needed) */
  rect: DOMRect | null;
  /** what the last frame of a plain bubble was made of: the same again draws the same */
  drawn: number[] | null;
  /** a calm one left alone and at rest: when its next quiet turn is due (ms), else 0 */
  quiet: number;
  styles: Map<Element, Map<string, string>>;
}

const bubbles = new Map<HTMLElement, Live>();
let raf = 0;
let last = 0;
let hooked = false;
let observer: IntersectionObserver | null = null;
const pointer = { x: 0, y: 0, t: -1e9 };
/** the box being typed in, and when */
let typing: { el: HTMLElement; t: number } | null = null;
/** the pointer moved since the bubbles were last measured; it left the page */
let pointerDirty = false;
let pointerGone = false;
/** the row or tile the pointer is on (null: none) */
let pointerHost: Element | null = null;
/** where the box being typed in is this frame (px), for big bubbles to look at */
let typedPoint: { x: number; y: number } | null = null;
let wakeTimer: ReturnType<typeof setTimeout> | 0 = 0;
/** false on a page whose bubbles follow no chat's reactions */
let reactions = true;
/** when there was last a sign of somebody, for the calm bubbles (ms) */
let lastSign = -1e9;
/** where on the screen the pointer last moved to */
const movedTo = { x: NaN, y: NaN };

/** Somebody is there: a calm bubble that was left alone plays again at once. */
function arrived() {
  const now = performance.now();
  const back = now - lastSign >= THERE_MS;
  lastSign = now;
  if (back) wakeLoop();
}

/** For a page whose bubbles follow no chat's reactions (the floating bubble's): the loop then sleeps while agents work elsewhere. */
export function withoutReactions() {
  reactions = false;
}

const sec = (ms: number) => ms / 1000;

function write(l: Live, el: HTMLElement | SVGElement | null, prop: string, value: string) {
  if (!el) return;
  let m = l.styles.get(el);
  if (!m) l.styles.set(el, (m = new Map()));
  if (m.get(prop) === value) return;
  m.set(prop, value);
  el.style.setProperty(prop, value);
}
function toggle(el: HTMLElement, cls: string, on: boolean) {
  if (el.classList.contains(cls) !== on) el.classList.toggle(cls, on);
}

const f2 = (n: number) => (Math.abs(n) < 0.005 ? "0" : n.toFixed(2));
const f3 = (n: number) => n.toFixed(3);

/** Everything a frame draws for one bubble. */
interface Frame {
  yaw: number;
  pitch: number;
  roll: number;
  /** a poke's extra spin (degrees), on top of the limited pose: an eye going round the edge is clipped at the rim */
  spin?: number;
  /** how much the pointer leads the face (0…1): a flat face leans out toward it (bubbleRim.ts) */
  lean?: number;
  sx: number;
  sy: number;
  /** up, px */
  lift: number;
  blink: number;
  /** the face (or one turning into another); without it the worn eyes */
  expr?: Mix;
  /** the working look: the rig's frame (null: the bubble as it is) */
  work: RigOut | null;
  /** the active avatar's pop (scale and opacity) */
  pop?: { s: number; op: number } | null;
}

const isPlain = (m: Mix) => m.from === "neutral" && m.to === "neutral";

/** True when a frame would draw just what the last one did (a turn that holds for a moment): remembers it otherwise. */
function sameAgain(l: Live, f: Frame): boolean {
  if (l.o.photo || f.work || f.pop || (f.expr && !isPlain(f.expr))) {
    l.drawn = null;
    return false;
  }
  const now = [f.yaw, f.pitch, f.roll, f.spin ?? 0, f.lean ?? 0, f.sx, f.sy, f.lift, f.blink, l.cx * l.hold, l.cy * l.hold, l.eyeMode === "happy" ? 1 : 0, f.expr ? 1 : 0];
  const was = l.drawn;
  l.drawn = now;
  return !!was && now.every((v, i) => v === was[i]);
}

function paint(l: Live, f: Frame) {
  if (sameAgain(l, f)) return;
  const { p, o } = l;
  const S = o.size;
  const R = S / 2;
  const w = f.work;
  const m = w?.morph ?? null;
  const pop = f.pop ?? null;
  // the body: where the clip puts it, how small the morph makes it; the whole group zooms about the middle
  const k = (m ? m.scale * m.zoom : 1) * (w ? w.zoom : 1) * (pop ? pop.s : 1);
  const sx = f.sx * (w ? w.squash[0] : 1) * k;
  const sy = f.sy * (w ? w.squash[1] : 1) * k;
  const px = (w ? w.pos[0] * R : 0) + (m ? m.dx * m.zoom * R : 0);
  const py = (w ? -w.pos[1] * R : 0) + (m ? m.dy * m.zoom * R : 0);
  const bodyOp = (pop ? pop.op : 1) * (m ? m.opacity : 1);
  const origin = w && !m && w.anchor ? `50% ${50 - w.anchor * 50}%` : "50% 50%";
  const rot = (o.bodyRoll && !o.photo ? f.roll : 0) + (m ? m.rot : 0);
  // a body that is not a ball turns into a plain dot as it shrinks: the shaped one fades out and the dot takes over
  const ball = o.shape === "round" || o.photo;
  const shaped = m && !ball ? 1 - m.round : 1;
  if (o.photo) {
    write(l, p.body, "transform-origin", origin);
    write(l, p.body, "transform", `translate(${f2(l.lx + px)}px,${f2(l.ly - f.lift + py)}px) rotate(${f2(l.lr + rot)}deg) scale(${f3(sx)},${f3(sy)})`);
    write(l, p.body, "opacity", f3(bodyOp));
    paintParts(l, m, S);
    return;
  }
  const shift = 0.04 * R;
  write(l, p.body, "transform-origin", origin);
  write(l, p.body, "transform", `translate(${f2(l.cx * l.hold * shift + px)}px,${f2(-l.cy * l.hold * shift - f.lift + py)}px) rotate(${f2(rot)}deg) scale(${f3(sx)},${f3(sy)})`);
  write(l, p.body, "opacity", f3(bodyOp * shaped));
  const roll = o.bodyRoll ? 0 : f.roll;
  const face = glassFor(f.yaw + (f.spin ?? 0), f.pitch);
  // on the layers that use them, not on the bubble: everything inside it would be styled again for them, every frame
  const gx = `${face.glassX.toFixed(1)}%`, gy = `${face.glassY.toFixed(1)}%`, ry = `${face.rimTurn.toFixed(1)}deg`;
  for (const el of p.glass) {
    write(l, el, "--bub-gx", gx);
    write(l, el, "--bub-gy", gy);
  }
  for (const el of p.rims) write(l, el, "--bub-ry", ry);
  const happy = l.eyeMode === "happy";
  toggle(p.root, "bub-joy", happy);
  // the eyes: each shape's own seat, turned with the body and projected (bubbleEyes.ts); the sequences' happy eyes are arches
  const mode: EyeMode = happy ? "happy" : o.eyes;
  const expr = f.expr && !(isPlain(f.expr) && mode !== "open") ? f.expr : undefined;
  // slid off the rim if the turn would put an eye on it (bubbleRim.ts); a spin goes on after, the clip at the rim catches it
  const outlines = placedEyes(o.shape, S, [f.yaw, f.pitch, roll], f.spin ?? 0, f.blink, mode, expr, f.lean);
  const seen = !m || m.face;
  // resting and small poses are cut at the rim's inner edge; in a full turn the eyes go right out to the body's outline
  write(l, p.eyes[0]?.parentElement as SVGElement | null, "clip-path", eyeClip(o.shape, S, f.spin ?? 0));
  for (let i = 0; i < p.eyes.length && i < 2; i++) {
    const d = seen ? eyePath(outlines[i]) : "";
    if (p.eyes[i].getAttribute("d") !== d) p.eyes[i].setAttribute("d", d);
    write(l, p.eyes[i], "opacity", f3(m ? m.faceOp : 1));
  }
  paintParts(l, m, S, m && !ball ? m.opacity * m.round * (pop ? pop.op : 1) : 0, k);
}

/** the parts of a look: small glass dots (the side two, and the body's own dot as the third), a pencil and its ink */
function paintParts(l: Live, core: Core | null, S: number, bodyDot = 0, bodyScale = 1) {
  const { p } = l;
  const R = S / 2;
  const list: Part[] = core?.parts ?? [];
  const zoom = core?.zoom ?? 1;
  const discs = list.filter((q): q is Extract<Part, { type: "disc" }> => q.type === "disc");
  const pencil = list.find((q): q is Extract<Part, { type: "pencil" }> => q.type === "pencil");
  const ink = list.find((q): q is Extract<Part, { type: "ink" }> => q.type === "ink");
  const on = !!core && (list.length > 0 || bodyDot > 0.01);
  if (p.dots) {
    write(l, p.dots, "opacity", on ? "1" : "0");
    write(l, p.dots, "visibility", on ? "visible" : "hidden");
    const sprites = p.dot;
    for (let i = 0; i < sprites.length; i++) {
      const el = sprites[i];
      const body = i === sprites.length - 1;
      if (body) {
        // the plain dot the shaped body becomes: as big as the body is now
        const d = bodyDot > 0.01 ? S * bodyScale : 0;
        write(l, el, "transform", `translate(${f2(core ? core.dx * zoom * R : 0)}px,${f2(core ? core.dy * zoom * R : 0)}px) scale(${f3(d / dotPx(S))})`);
        write(l, el, "opacity", f3(bodyDot));
        continue;
      }
      const q = discs[i];
      if (!q) {
        write(l, el, "opacity", "0");
        continue;
      }
      const dia = 2 * toRadii(q.r) * zoom * R;
      write(l, el, "transform", `translate(${f2(toRadii(q.x) * zoom * R)}px,${f2(toRadii(q.y) * zoom * R)}px) scale(${f3(dia / dotPx(S))})`);
      write(l, el, "opacity", f3(q.op));
    }
  }
  if (p.fx) {
    const set = (el: Element | null | undefined, name: string, v: string) => {
      if (!el) return;
      let mm = l.styles.get(el);
      if (!mm) l.styles.set(el, (mm = new Map()));
      if (mm.get("@" + name) === v) return;
      mm.set("@" + name, v);
      el.setAttribute(name, v);
    };
    if (p.ink) {
      const q = ink;
      set(p.ink, "d", q ? smoothPath(q.pts.map(([x, y]) => [R + toRadii(x) * zoom * R, R + toRadii(y) * zoom * R])) : "");
      set(p.ink, "stroke-width", q ? Math.max(1.1, toRadii(q.w) * zoom * R).toFixed(2) : "0");
      set(p.ink, "opacity", f3(q?.op ?? 0));
    }
    if (p.pencil) {
      if (pencil) {
        const wd = toRadii(30) * zoom * R;
        const ht = toRadii(88) * zoom * R;
        set(p.pencil, "transform", `translate(${(R + toRadii(pencil.x) * zoom * R).toFixed(2)} ${(R + toRadii(pencil.y) * zoom * R).toFixed(2)}) rotate(${pencil.rot.toFixed(1)})`);
        set(p.pencil, "opacity", f3(pencil.op));
        const body = p.pencil.querySelector("rect");
        set(body, "x", (-wd / 2).toFixed(2));
        set(body, "y", (-ht / 2).toFixed(2));
        set(body, "width", wd.toFixed(2));
        set(body, "height", ht.toFixed(2));
        set(body, "rx", (wd / 2).toFixed(2));
        const nib = p.pencil.querySelector("line");
        set(nib, "x1", (-wd / 2).toFixed(2));
        set(nib, "x2", (wd / 2).toFixed(2));
        set(nib, "y1", (ht / 2 - wd * 0.9).toFixed(2));
        set(nib, "y2", (ht / 2 - wd * 0.9).toFixed(2));
        set(p.pencil, "stroke-width", Math.max(1.1, wd * 0.14).toFixed(2));
      } else set(p.pencil, "opacity", "0");
    }
  }
}

/** a smooth line through points (Catmull-Rom as cubic segments) */
function smoothPath(e: number[][]): string {
  const n = e.length;
  if (n < 2) return "";
  let d = `M${e[0][0].toFixed(1)} ${e[0][1].toFixed(1)}`;
  if (n === 2) return d + `L${e[1][0].toFixed(1)} ${e[1][1].toFixed(1)}`;
  for (let r = 0; r < n - 1; r++) {
    const i = e[Math.max(r - 1, 0)];
    const a = e[r];
    const o = e[r + 1];
    const s = e[Math.min(r + 2, n - 1)];
    d += `C${(a[0] + (o[0] - i[0]) / 6).toFixed(1)} ${(a[1] + (o[1] - i[1]) / 6).toFixed(1)} ${(o[0] - (s[0] - a[0]) / 6).toFixed(1)} ${(o[1] - (s[1] - a[1]) / 6).toFixed(1)} ${o[0].toFixed(1)} ${o[1].toFixed(1)}`;
  }
  return d;
}

const AWAY_POSE = [0, -8, 0] as const;

/** The still picture: the rest pose, or the one it holds (also with reduced motion), the end state of a look if it is working. */
function still(l: Live) {
  const rest = l.o.pose ?? (l.o.away ? AWAY_POSE : REST);
  l.pose = [rest[0], rest[1], rest[2], 1];
  l.drawn = null;
  l.quiet = 0;
  l.cx = l.cy = l.hold = l.lean = 0;
  l.lx = l.ly = l.lr = 0;
  l.eyeMode = l.modeWant = "open";
  l.face = freshFace(performance.now(), Math.random, l.o.pose);
  l.engine = true;
  l.hover = false;
  const held = l.o.face ?? "neutral";
  l.fm = new FaceMotion(held);
  l.rig = null;
  if (l.o.working) {
    // working: the end of its look, without the morph (reduced motion keeps it too)
    const rig = new Rig({ size: l.o.size, still: true, seed: 1 });
    rig.begin([REST[0], REST[1], REST[2]]);
    rig.setState(l.o.work ?? "thinking");
    const out = rig.settle();
    paint(l, { yaw: out.pose[0], pitch: out.pose[1], roll: out.pose[2], spin: out.spin, sx: 1, sy: 1, lift: 0, blink: 0, expr: out.face.mix, work: out });
  } else paint(l, { yaw: rest[0], pitch: rest[1], roll: rest[2], sx: 1, sy: 1, lift: 0, blink: 0, expr: stillFace(held), work: null });
  l.painted = true;
}

function startPoke(l: Live, t: number) {
  if (!l.o.moving || motionReduced() || seqFor(l.o.seq)) return;
  l.pk = (l.pk + 1) % POKES.length;
  l.poke = { kind: l.o.interactive === "spin" ? "spin" : POKES[l.pk], at: t };
  wakeLoop();
}

/** What a poke adds this frame; clears it when done. */
function poked(l: Live, t: number, f: Frame) {
  if (!l.poke) return;
  const u = (t - l.poke.at) / POKE_D[l.poke.kind];
  if (u >= 1) {
    l.poke = null;
    return;
  }
  if (l.poke.kind === "spin") f.spin = (f.spin ?? 0) + spinYaw(u);
  else if (l.poke.kind === "nod") f.pitch += nodPitch(u);
  else hop(l, f, u);
}

function hop(l: Live, f: Frame, u: number) {
  const b = bounce(u);
  f.lift = b.lift * (l.o.size / 2);
  f.sx *= b.sx;
  f.sy *= b.sy;
}

/** Turn toward a point, −1…1 each way within `reach` px, from the bubble's middle. */
function aim(l: Live, x: number, y: number, reach: number): [number, number] {
  const r = l.rect ?? l.p.root.getBoundingClientRect();
  const mx = r.left + (r.width || l.o.size) / 2;
  const my = r.top + (r.height || l.o.size) / 2;
  return [clamp1((x - mx) / reach), clamp1(-(y - my) / reach)];
}

/** One bubble's frame. Returns whether it is still moving. */
function frame(l: Live, t: number, dt: number, now: number): boolean {
  const o = l.o;
  const k = easeK(GAZE_EASE, dt);
  const kp = easeK(POSE_EASE, dt);
  const seq = seqFor(o.seq);
  const look: SeqLook | null = seq ? seqLookAt(seq, t) : null;

  // working: what the agent's sequence says (bubbleSequence.ts), or with none, what its agent is doing (bubbleDirector.ts)
  const want: BubbleState = stateToShow(o, t);
  if (want !== "idle" || (l.rig && !l.rig.resting)) return rigFrame(l, t, dt, now, want, look);

  if (o.photo) return photoFrame(l, t, dt, now, look);

  // an agent messaging you, or talking on a call: the pose is scripted
  const scripted = !!look || (o.talking && !look);
  if (scripted) return scriptedFrame(l, t, dt, kp, look);
  // done talking or reacting: it turns back to where it rests from where that left it, rather than jumping, and what it
  // looked at before then is forgotten
  if (!l.engine) {
    l.engine = true;
    l.fm = new FaceMotion("neutral");
    l.face.hold = 0;
    setHome(l.face, o.pose ?? REST_POSE, now);
    goHome(l.face, now, [l.pose[0], l.pose[1], l.pose[2]]);
  }

  // its own face: still at rest; playing (the pointer over it, big, tapped) it plays the idle clips and gazes at the pointer.
  // A calm one left alone plays out the clip it's in and rests, but for a quiet turn now and then
  const compact = o.size < COMPACT_BELOW;
  const alone = !!o.calm && now - lastSign >= THERE_MS;
  let target: [number, number] | null = null;
  // a pointer that only lies on it holds nothing: it takes a move
  if (o.follow && !alone) {
    if (l.hover) target = aimAt(l, pointer.x, pointer.y, o.chase ? REACH.far : REACH.hover);
    else if (o.big && typedPoint) target = aimAt(l, typedPoint.x, typedPoint.y);
  }
  let playing = alone ? midClip(l.face, now, compact) : l.hover || o.big || !!target;
  if (l.quiet && (!alone || now >= l.quiet)) {
    // its rest is over
    l.quiet = 0;
    if (alone) {
      quietNext(l.face);
      playing = true;
    }
  }
  const hasPoke = !!l.poke;
  // the face it holds (listening: calm, asleep: sleepy, …), and the surprise of waking
  const held: FaceName = o.face ?? (t < l.wakeUntil ? "surprised" : "neutral");
  l.fm.set(held, false, t - l.rb < 0.26);
  if (t - l.rb >= 0.26) l.fm.release();
  // its face isn't done: the surprise of waking hasn't passed, or it was still turning before this step (the step
  // that ends the change has to be drawn too, or it stops just short)
  const waking = t < l.wakeUntil;
  const turning = l.fm.moving;
  l.fm.step(dt);
  // (a calm one left alone goes on until its next quiet turn has a time)
  if (l.painted && !playing && !hasPoke && now >= l.face.playUntil && !faceMoving(l.face, now) && !l.swapAt && t - l.rb >= 0.3 && !waking && !turning && (!alone || l.quiet)) return false;
  // the gaze eases by this frame's time: by all the time a resting bubble slept, it would snap to the pointer
  l.face.last = now - dt * 1000;
  faceStep(l.face, now, playing, target, o.shape, compact, o.chase || l.hover);
  // come to rest: its next quiet turn gets a time of its own
  if (alone && l.face.mode === "rest") l.quiet ||= now + QUIET_MS[0] + Math.random() * (QUIET_MS[1] - QUIET_MS[0]);
  l.pose = [l.face.out[0], l.face.out[1], l.face.out[2], 1];
  l.cx += ((target ? target[0] * 2 : 0) - l.cx) * k;
  l.cy += ((target ? target[1] * 2 : 0) - l.cy) * k;
  l.hold += ((target ? 1 : 0) - l.hold) * k;
  if (l.modeWant !== "open") {
    l.modeWant = "open";
    l.swapAt = t + 0.11;
    l.rb = t;
  }
  if (l.swapAt && t >= l.swapAt) {
    l.eyeMode = "open";
    l.swapAt = 0;
  }
  const fn = l.fm.now();
  l.lean = l.face.led * l.face.hold;
  const f: Frame = { yaw: l.pose[0], pitch: l.pose[1], roll: l.pose[2], spin: l.face.spin, lean: l.lean, sx: 1, sy: 1, lift: 0, blink: Math.max(blinkClosed(l.face, now), blinkS(t - l.rb), fn.lids), expr: fn.mix, work: null };
  poked(l, t, f);
  paint(l, f);
  l.painted = true;
  return playing || !!l.poke || l.hold > 0.002 || !!l.swapAt || faceMoving(l.face, now) || t - l.rb < 0.3 || waking || l.fm.moving;
}

/** Working: the rig plays the state's moves, faces and morph; when it is back at rest the bubble's own face takes over. */
function rigFrame(l: Live, t: number, dt: number, now: number, want: BubbleState, look: SeqLook | null): boolean {
  const o = l.o;
  if (!l.rig) l.rig = new Rig({ size: o.size, seed: hashSeed(o.who ?? "") });
  const rig = l.rig;
  if (rig.state === "idle" && rig.resting) rig.begin([l.pose[0], l.pose[1], l.pose[2]]);
  rig.setState(want);
  l.engine = false;
  // a calm one's rest starts over after it
  l.quiet = 0;
  l.hover = l.hover && o.follow;
  l.cx += (0 - l.cx) * easeK(GAZE_EASE, dt);
  l.cy += (0 - l.cy) * easeK(GAZE_EASE, dt);
  l.hold += (0 - l.hold) * easeK(GAZE_EASE, dt);
  l.lean += (0 - l.lean) * easeK(GAZE_EASE, dt);
  // the time is passed so every bubble of one agent is at the same place in its plan
  const out = rig.step(dt, t);
  const f: Frame = { yaw: out.pose[0], pitch: out.pose[1], roll: out.pose[2], spin: out.spin, lean: l.lean, sx: 1, sy: 1, lift: 0, blink: out.blink, expr: out.face.mix, work: out, pop: look?.appear != null && o.pop ? popAt(look.appear) : null };
  if (o.photo) {
    // a photo has no face: it leans where the pointer is, and the look is its body
    paintPhoto(l, f);
  } else paint(l, f);
  l.painted = true;
  if (rig.resting && want === "idle") {
    // back at rest: hand over to the bubble's own face
    l.rig = null;
    l.face = freshFace(now);
    // one holding a pose turns to it from the rig's rest
    if (o.pose) setHome(l.face, o.pose, now);
    l.pose = [...REST] as Pose;
    l.engine = true;
    l.fm = new FaceMotion("neutral");
  }
  return true;
}

function paintPhoto(l: Live, f: Frame) {
  paint(l, f);
}

/** A sequence (or talking) drives the pose: eased toward the target as before. */
function scriptedFrame(l: Live, t: number, dt: number, kp: number, look: SeqLook | null): boolean {
  const o = l.o;
  const k = easeK(GAZE_EASE, dt);
  l.engine = false;
  // a calm one's rest starts over after it
  l.quiet = 0;
  l.hover = l.hover && o.follow;
  l.cx += (0 - l.cx) * k;
  l.cy += (0 - l.cy) * k;
  l.hold += (0 - l.hold) * k;
  l.lean += (0 - l.lean) * k;
  let target: Pose = look ? look.pose : REST;
  if (o.talking && !look) target = [0, 5 * Math.sin((TAU * t) / 0.6), 0, 1];
  for (let j = 0; j < 4; j++) l.pose[j] += (target[j] - l.pose[j]) * kp;
  const want = look?.eyes ?? "open";
  if (want !== l.modeWant) {
    l.modeWant = want;
    l.rb = t;
    l.swapAt = t + 0.11;
  }
  if (l.swapAt && t >= l.swapAt) {
    l.eyeMode = l.modeWant;
    l.swapAt = 0;
  }
  const seq = seqFor(o.seq);
  if (seq && look?.blinkAt != null && l.blinked !== seq.at && t - seq.at >= look.blinkAt) {
    l.rb = t;
    l.blinked = seq.at;
  }
  const f: Frame = { yaw: l.pose[0], pitch: l.pose[1], roll: l.pose[2], lean: l.lean, sx: 1, sy: 1, lift: 0, blink: blinkS(t - l.rb), work: null };
  if (look?.bob) {
    f.lift = 0.07 * (o.size / 2) * look.bob;
    f.sx *= 1 + 0.03 * look.bob;
    f.sy *= 1 + 0.03 * look.bob;
  }
  if (look?.bounce != null) hop(l, f, look.bounce);
  poked(l, t, f);
  paint(l, f);
  l.painted = true;
  return true;
}

/** Where a bubble should look for a point (px): each way −1…1 over `reach` bubble-widths from its own middle (bubbleFace.ts gaze). */
function aimAt(l: Live, x: number, y: number, reach?: number): [number, number] {
  const r = l.rect ?? l.p.root.getBoundingClientRect();
  const s = r.width || l.o.size;
  return gaze(x - (r.left + s / 2), y - (r.top + s / 2), s, reach);
}

function photoFrame(l: Live, t: number, dt: number, now: number, look: SeqLook | null): boolean {
  const o = l.o;
  const fresh = now - pointer.t < 2000;
  let ax = 0;
  let ay = 0;
  if (o.follow && fresh && pointer.t > 0) [ax, ay] = aim(l, pointer.x, pointer.y, Math.max(2 * o.size, 260));
  const k = 1 - Math.exp(-dt / 0.14);
  l.lx += (ax * 1.5 - l.lx) * k;
  l.ly += (-ay * 1.5 - l.ly) * k;
  l.lr += (ax * 6 - l.lr) * k;
  const f: Frame = { yaw: 0, pitch: 0, roll: 0, sx: 1, sy: 1, lift: 0, blink: 0, work: null };
  if (look?.bounce != null) hop(l, f, look.bounce);
  if (look?.bob) f.lift = 0.07 * (o.size / 2) * look.bob;
  if (l.poke?.kind === "bounce") poked(l, t, f);
  else l.poke = null;
  paint(l, f);
  return fresh || !!look || !!l.poke || Math.abs(l.lx) + Math.abs(l.ly) + Math.abs(l.lr) > 0.01;
}

/** Does this bubble look at something on screen this frame (so it needs to know where it is)? */
function aims(l: Live, now: number): boolean {
  if (!l.o.follow) return false;
  if (l.hover) return true;
  if (l.o.photo) return now - pointer.t < 2000;
  return l.o.big && !!(typing && now - typing.t < TYPING_MS);
}

function loop(ms: number) {
  raf = 0;
  if (!windowVisible()) return;
  const dt = Math.min(0.1, Math.max(0, (ms - last) / 1000));
  last = ms;
  const t = sec(ms);
  let busy = reactions && tickSequences(t);
  const reduced = motionReduced();
  // every read first, then every write: measuring after a write would make the browser lay out again, bubble by bubble
  const typedEl = typing && ms - typing.t < TYPING_MS && typing.el.isConnected ? typing.el : null;
  if (typedEl) {
    const r = typedEl.getBoundingClientRect();
    typedPoint = { x: r.left + r.width * 0.3, y: r.top + r.height / 2 };
  } else typedPoint = null;
  const dirty = pointerDirty;
  pointerDirty = false;
  for (const l of bubbles.values()) {
    if (!l.visible || !l.o.moving || reduced) {
      l.rect = null;
      if (l.hover) l.hover = false;
      continue;
    }
    // only the bubble under the pointer follows it: the one in the row or tile it is on, else its box plus 4 px; a chasing one follows it anywhere
    if (dirty) {
      const r = l.p.root.getBoundingClientRect();
      l.rect = r;
      l.hover = l.o.follow && !pointerGone && (l.o.chase || (pointerHost ? pointerHost.contains(l.p.root) : overBox(pointer.x, pointer.y, r.left, r.top, r.width || l.o.size)));
    } else l.rect = aims(l, ms) ? l.p.root.getBoundingClientRect() : null;
  }
  for (const l of bubbles.values()) {
    if (!l.visible || !l.o.moving || reduced) continue;
    if (frame(l, t, dt, ms)) busy = true;
  }
  if (busy || (reactions && anySequence())) raf = requestAnimationFrame(loop);
  else sleepUntilNext(ms, reduced);
}

/** Nothing is moving: one timer wakes the loop for the next glance, blink or end of a tap. */
function sleepUntilNext(ms: number, reduced: boolean) {
  if (wakeTimer) clearTimeout(wakeTimer);
  wakeTimer = 0;
  if (reduced) return;
  let next = Infinity;
  for (const l of bubbles.values()) {
    if (!l.visible || !l.o.moving || l.o.photo) continue;
    // a calm one's next quiet turn
    if (l.quiet) next = Math.min(next, l.quiet);
    // a resting face has nothing else to wake for: only a pointer, a tap or a sequence does
    if (l.engine && faceMoving(l.face, ms)) next = Math.min(next, ms + 16);
  }
  if (next === Infinity) return;
  wakeTimer = setTimeout(() => {
    wakeTimer = 0;
    wakeLoop();
  }, Math.max(16, next - ms));
}

export function wakeLoop() {
  if (raf || typeof requestAnimationFrame === "undefined") return;
  if (!windowVisible()) return;
  last = performance.now();
  raf = requestAnimationFrame(loop);
}

function liveOf(el: Element | null): Live | undefined {
  return el ? bubbles.get(el as HTMLElement) : undefined;
}

/** The bubbles a pointer press on `t` pokes: the bubble itself, or every one in the row it's on. */
function under(t: Element | null): Live[] {
  const host = t?.closest?.("[data-bub-host]");
  if (host) return [...host.querySelectorAll(".bub")].map((b) => liveOf(b)).filter((l): l is Live => !!l);
  const b = liveOf(t?.closest?.(".bub") ?? null);
  return b ? [b] : [];
}

function pointerOff() {
  pointer.t = -1e9;
  pointerGone = true;
  pointerDirty = true;
  wakeLoop();
}

function hook() {
  if (hooked || typeof document === "undefined") return;
  hooked = true;
  hookDirector();
  onSequence(wakeLoop);
  document.addEventListener(
    "pointermove",
    (ev) => {
      if (ev.pointerType === "touch") return;
      pointer.x = ev.clientX;
      pointer.y = ev.clientY;
      pointer.t = performance.now();
      pointerHost = (ev.target as Element | null)?.closest?.("[data-bub-host]") ?? null;
      pointerGone = false;
      pointerDirty = true;
      wakeLoop();
    },
    { passive: true },
  );
  document.addEventListener("pointerleave", pointerOff);
  window.addEventListener("blur", pointerOff);
  document.addEventListener(
    "pointerdown",
    (ev) => {
      const target = ev.target as Element | null;
      const host = target?.closest?.("[data-bub-host]");
      const t = sec(performance.now());
      // touch has no hover: a tap faces the screen, blinks, and goes back
      if (ev.pointerType === "touch") {
        const b = liveOf(target?.closest?.(".bub") ?? null);
        if (b && b.o.moving && b.engine && !b.o.photo && !motionReduced()) {
          tapFace(b.face, performance.now());
          wakeLoop();
        }
      }
      if (host) {
        for (const l of under(target)) startPoke(l, t);
        return;
      }
      const b = liveOf(target?.closest?.(".bub") ?? null);
      if (b?.o.interactive) startPoke(b, t);
    },
    { passive: true },
  );
  // a big bubble looks at the box you're typing in
  document.addEventListener(
    "input",
    (ev) => {
      const el = ev.target as HTMLElement | null;
      if (!el || !(el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement || el.isContentEditable)) return;
      typing = { el, t: performance.now() };
      wakeLoop();
    },
    { passive: true, capture: true },
  );
  onSeen(() => {
    // a window back in sight has somebody at it
    if (windowVisible()) arrived();
    wakeLoop();
  });
  // the signs of somebody, for calm bubbles: on capture, so an event stopped on its way still counts. The wheel, not
  // "scroll": a page scrolls by itself, too, as a reply comes in
  const capture = { passive: true, capture: true };
  for (const type of ["pointerdown", "keydown", "wheel", "input"]) document.addEventListener(type, arrived, capture);
  document.addEventListener(
    "pointermove",
    (ev) => {
      // browsers send a move by themselves when something moves under a resting pointer, and bubbles move
      if (ev.screenX === movedTo.x && ev.screenY === movedTo.y) return;
      movedTo.x = ev.screenX;
      movedTo.y = ev.screenY;
      arrived();
    },
    capture,
  );
  window.addEventListener("focus", arrived);
  if (typeof IntersectionObserver !== "undefined") {
    observer = new IntersectionObserver(
      (entries) => {
        let woke = false;
        for (const e of entries) {
          const l = liveOf(e.target);
          if (!l) continue;
          l.visible = e.isIntersecting;
          if (l.visible) woke = true;
        }
        if (woke) wakeLoop();
      },
      { rootMargin: "64px" },
    );
  }
}

function partsOf(root: HTMLElement): Parts {
  return {
    root,
    body: root.querySelector<HTMLElement>(":scope > .bub-w"),
    eyes: [...root.querySelectorAll<SVGPathElement>(":scope > .bub-w > .bub-eyes > .bub-e")],
    glass: [...root.querySelectorAll<HTMLElement>(":scope > .bub-w > .bub-p > .bub-f")],
    rims: [...root.querySelectorAll<HTMLElement>(":scope > .bub-w > .bub-p > .bub-r")],
    dots: root.querySelector<HTMLElement>(":scope > .bub-dots"),
    dot: [...root.querySelectorAll<HTMLElement>(":scope > .bub-dots > .bub-dot")],
    fx: root.querySelector<SVGElement>(":scope > .bub-fx"),
    ink: root.querySelector<SVGPathElement>(":scope > .bub-fx > .bub-ink"),
    pencil: root.querySelector<SVGGElement>(":scope > .bub-fx > .bub-pencil"),
  };
}

/**
 * Start moving a bubble. Paints it at once (before the browser does), so it never shows another pose
 * first. Returns how to change its options and how to stop.
 */
export function mountBubble(root: HTMLElement, opts: BubbleOpts): { update(o: BubbleOpts): void; unmount(): void } {
  hook();
  const l: Live = {
    p: partsOf(root),
    o: opts,
    visible: !observer,
    hover: false,
    cx: 0,
    cy: 0,
    hold: 0,
    lean: 0,
    face: freshFace(performance.now()),
    engine: true,
    painted: false,
    pose: [...REST] as Pose,
    eyeMode: "open",
    modeWant: "open",
    swapAt: 0,
    rb: -9,
    blinked: -1,
    poke: null,
    pk: -1,
    rig: null,
    fm: new FaceMotion(opts.face ?? "neutral"),
    wakeUntil: 0,
    lx: 0,
    ly: 0,
    lr: 0,
    rect: null,
    drawn: null,
    quiet: 0,
    styles: new Map(),
  };
  bubbles.set(root, l);
  observer?.observe(root);
  still(l);
  // a calm one just put on the page: somebody is there to see it
  if (opts.calm) arrived();
  // the loop paints nothing new for a resting bubble but sets the timer for its first glance and blink
  if (opts.moving) wakeLoop();
  return {
    update(o) {
      const before = l.o;
      l.o = o;
      // other eyes, say: the same turn no longer draws the same
      l.drawn = null;
      // waking up from asleep: a moment of surprise
      if (before.face === "sleepy" && !o.face) l.wakeUntil = sec(performance.now()) + WAKING_FOR;
      if (o.size !== before.size || o.shape !== before.shape || o.bodyRoll !== before.bodyRoll || o.photo !== before.photo) {
        l.p = partsOf(root);
        l.styles.clear();
        l.drawn = null;
        l.painted = false;
      }
      if (!o.moving || motionReduced()) still(l);
      else {
        if (o.pose || before.pose) setHome(l.face, o.pose ?? REST_POSE, performance.now());
        // the pointer no longer turns it: no need to wait for it to move again
        if (o.pose && !o.follow) l.hover = false;
        // it may turn it now, and is perhaps on it already
        if (o.follow && !before.follow) pointerDirty = true;
        wakeLoop();
      }
    },
    unmount() {
      observer?.unobserve(root);
      bubbles.delete(root);
    },
  };
}

/** One hop (the onboarding's "Great!"). */
export function hopBubble(root: HTMLElement) {
  const l = bubbles.get(root);
  if (!l || !l.o.moving || motionReduced() || seqFor(l.o.seq)) return;
  l.poke = { kind: "bounce", at: sec(performance.now()) };
  wakeLoop();
}

/** for tests */
export const loopState = () => ({ bubbles: bubbles.size, running: raf !== 0 });
