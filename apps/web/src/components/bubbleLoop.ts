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
  projectFace,
  spinYaw,
  type Poke,
  type Pose,
} from "./bubbleMath.ts";
import {
  FACE,
  aim as aimLook,
  blinkClosed,
  faceCur,
  faceFrom,
  faceMoving,
  faceStep,
  freshFace,
  gainPose,
  lookToPose,
  nextEventAt,
  openFactor,
  over as overBox,
  pillEyes,
  pillOpacity,
  poseToLook,
  reachClamp,
  tapFace,
  toRest,
  type Face,
} from "./bubbleFace.ts";
import { seqLookAt, type SeqLook } from "./bubbleSequence.ts";
import { dotPx, fxAt, splitFx, type Fx } from "./bubbleFx.ts";
import { anySequence, hookDirector, onSequence, seqFor, tick as tickSequences } from "./bubbleDirector.ts";

/*
 * One loop for every bubble on the page (2026-11-30, canvas "Agents that follow you and react").
 * Bubbles register their parts; one requestAnimationFrame moves them all and stops when nothing is
 * moving. It skips bubbles off screen (IntersectionObserver), pauses while the page is hidden, and
 * writes a style only when it changed. The sidebar can hold dozens of bubbles; at rest none of them
 * costs anything.
 *
 * Every bubble rests in the approved pose (bubbleFace.ts: face turned up and right, the pills on its
 * own sphere), glances a little every 3-6 s and blinks every 4-7 s. Only the bubble under the pointer
 * (its box plus 4 px) turns to face it, leaning toward it; the rest keep resting. A big one also looks
 * at the box you're typing in. A tap (touch) faces the screen and blinks. A click spins, bounces or
 * nods. An agent's sequences (bubbleDirector.ts) play on every bubble of it in that chat. With nothing
 * moving the loop sleeps and one timer wakes it for the next glance or blink.
 */

export interface BubbleOpts {
  size: number;
  /** big (96px and up, or a hero): also looks at the box you're typing in */
  big: boolean;
  /** a photo instead of a drawn bubble: it leans, no face */
  photo: boolean;
  /** the whole body turns with roll (a round bubble with nothing worn); otherwise only the face tips */
  bodyRoll: boolean;
  /** the face's box against the bubble's (a hat steps a big bubble's body down and in) */
  faceScale: number;
  /** where the face sits in the bubble's box (fractions) and the radius of its sphere */
  cx: number;
  cy: number;
  fr: number;
  /** this shape's own face (FACE_FIT): how far it leans and keeps its roll, and the furthest an eye's middle may go from the face's middle */
  lg: number;
  lr: number;
  reach: number;
  /** animate at all (off: painted once in the rest pose) */
  moving: boolean;
  /** turns toward the pointer while hovered */
  follow: boolean;
  /** a click pokes it */
  interactive: boolean;
  /** the agent's sequences in a chat ("agentId|channelId") */
  seq: string | null;
  /** working with no sequence of its own: the three dots */
  working: boolean;
  /** the active avatar under a message: it pops in when it appears (bubbleFx.ts) */
  pop?: boolean;
  /** talking on a call: little nods */
  talking: boolean;
}

interface Parts {
  root: HTMLElement;
  body: HTMLElement | null;
  eyes: HTMLElement[];
  wear: HTMLElement | null;
  dots: HTMLElement | null;
  dot: HTMLElement[];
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
  /** the dots without a sequence: how far in (0–1) and their float time */
  morph: number;
  wave: number;
  /** a photo's lean */
  lx: number;
  ly: number;
  lr: number;
  /** where it is on screen this frame, read before anything is written (null: not needed) */
  rect: DOMRect | null;
  styles: Map<HTMLElement, Map<string, string>>;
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
/** where the box being typed in is this frame (px), for big bubbles to look at */
let typedPoint: { x: number; y: number } | null = null;
let wakeTimer: ReturnType<typeof setTimeout> | 0 = 0;

const sec = (ms: number) => ms / 1000;

function write(l: Live, el: HTMLElement | null, prop: string, value: string) {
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
  sx: number;
  sy: number;
  /** up, px */
  lift: number;
  blink: number;
  /** the working look: pop, the dots, re-forming (null: the bubble as it is) */
  fx: Fx | null;
}

function paint(l: Live, f: Frame) {
  const { p, o } = l;
  const S = o.size;
  const R = S / 2;
  if (o.photo) {
    // a photo: it leans (no face), shrinks into the dots while it works, hops when it's glad
    const sx = f.sx * (f.fx?.sx ?? 1);
    const sy = f.sy * (f.fx?.sy ?? 1);
    write(l, p.body, "transform-origin", f.fx ? "50% 50%" : "");
    write(l, p.body, "transform", `translate(${f2(l.lx)}px,${f2(l.ly - f.lift)}px) rotate(${f2(l.lr)}deg) scale(${f3(sx)},${f3(sy)})`);
    write(l, p.body, "opacity", f3(f.fx?.body ?? 1));
    paintDots(l, f, S);
    return;
  }
  const shift = 0.04 * R;
  const sx = f.sx * (f.fx?.sx ?? 1);
  const sy = f.sy * (f.fx?.sy ?? 1);
  const bodyRoll = o.bodyRoll ? f.roll : 0;
  // the working look scales about the bubble's middle, where the dots are
  write(l, p.body, "transform-origin", f.fx ? "50% 50%" : "");
  write(l, p.body, "transform", `translate(${f2(l.cx * l.hold * shift)}px,${f2(-l.cy * l.hold * shift - f.lift)}px) rotate(${f2(bodyRoll)}deg) scale(${f3(sx)},${f3(sy)})`);
  write(l, p.body, "opacity", f3(f.fx?.body ?? 1));
  const roll = o.bodyRoll ? 0 : f.roll;
  const face = projectFace(f.yaw, f.pitch, roll);
  write(l, p.root, "--bub-gx", `${face.glassX.toFixed(1)}%`);
  write(l, p.root, "--bub-gy", `${face.glassY.toFixed(1)}%`);
  write(l, p.root, "--bub-ry", `${face.rimTurn.toFixed(1)}deg`);
  const happy = l.eyeMode === "happy";
  toggle(p.root, "bub-joy", happy);
  const F = S * o.faceScale;
  // the pills sit at the middle of the face's box (bubble.css); the loop only slides, squashes and tips them
  // this shape's own lean and roll (bubbleFace.ts FACE_FIT): the eyes and the wear follow the leaned pose, the glass the real one
  const [gyaw, gpitch, groll] = gainPose(o.lg, o.lr, f.yaw, f.pitch, roll);
  const lk = poseToLook(gyaw, gpitch, groll);
  const open = happy ? 1 - 0.5 * f.blink : openFactor(f.blink);
  const pills = pillEyes(lk.lx, lk.ly, lk.tw, open, lk.lz);
  for (let i = 0; i < p.eyes.length && i < 2; i++) {
    const e = pills[i];
    const [ex, ey] = reachClamp(e.x * o.fr, e.y * o.fr, o.reach);
    write(l, p.eyes[i], "transform", `translate(${f2(ex * F)}px,${f2(ey * F)}px) matrix(${f3(e.a)},${f3(e.b)},${f3(e.c)},${f3(e.d)},0,0)`);
    write(l, p.eyes[i], "opacity", f3(pillOpacity(e.z) * (f.fx?.eye ?? 1)));
  }
  if (p.wear) {
    const wearFace = projectFace(gyaw, gpitch, groll);
    const [a, b, c, d, e, g] = wearFace.wear;
    write(l, p.wear, "transform", `matrix(${f3(a)},${f3(b)},${f3(c)},${f3(d)},${f2(e * F)},${f2(g * F)})`);
    write(l, p.wear, "opacity", f3(wearFace.wearOpacity));
  }
  paintDots(l, f, S);
}

function paintDots(l: Live, f: Frame, S: number) {
  const { p } = l;
  if (!p.dots) return;
  const dots = f.fx?.dots ?? null;
  write(l, p.dots, "opacity", dots ? "1" : "0");
  write(l, p.dots, "visibility", dots ? "visible" : "hidden");
  if (!dots) return;
  // each dot is laid out at the bubble's middle (bubble.css); this moves it to its place and size
  for (let i = 0; i < p.dot.length && i < dots.length; i++) {
    const d = dots[i];
    const k = (d.s * S) / dotPx(S);
    write(l, p.dot[i], "transform", `translate(${f2((d.x - 0.5) * S)}px,${f2((d.y - 0.5) * S)}px) scale(${f3(k)})`);
    write(l, p.dot[i], "opacity", f3(d.op));
  }
}

/** The still picture: the rest pose (also with reduced motion), dots if it's working. */
function still(l: Live) {
  const reduced = motionReduced();
  l.pose = [...REST] as Pose;
  l.cx = l.cy = l.hold = 0;
  l.lx = l.ly = l.lr = 0;
  l.eyeMode = l.modeWant = "open";
  l.face = freshFace(performance.now());
  l.engine = true;
  l.hover = false;
  // working: the three dots, side by side and still (reduced motion keeps them too)
  const fx = l.o.working && !l.o.big ? splitFx(1, null) : null;
  paint(l, { yaw: REST[0], pitch: REST[1], roll: REST[2], sx: 1, sy: 1, lift: 0, blink: 0, fx });
  l.painted = true;
}

function startPoke(l: Live, t: number) {
  if (!l.o.moving || motionReduced() || seqFor(l.o.seq)) return;
  l.pk = (l.pk + 1) % POKES.length;
  l.poke = { kind: POKES[l.pk], at: t };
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
  if (l.poke.kind === "spin") f.yaw += spinYaw(u);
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

  // the dots with no sequence of their own (working somewhere else): in and out like the shrink and merge
  const wantDots = o.working && !o.big && !seq ? 1 : 0;
  if (l.morph !== wantDots) {
    l.morph = wantDots > l.morph ? Math.min(1, l.morph + dt / 0.2) : Math.max(0, l.morph - dt / 0.25);
  }
  if (l.morph > 0) l.wave += dt;
  else l.wave = 0;

  // the working look: the avatar's pop, the dots, the bubble re-forming (bubbleFx.ts). Big bubbles have no dots.
  let fx: Fx | null = null;
  if (!o.big) {
    if (look?.fx) fx = look.fx.kind === "pop" && !o.pop ? null : fxAt(look.fx.kind, look.fx.q);
    else if (!look && l.morph > 0) fx = splitFx(l.morph, l.wave);
  }

  if (o.photo) return photoFrame(l, t, dt, now, look, fx);

  const scripted = !!look || l.morph > 0 || (o.talking && !look);
  if (scripted) return scriptedFrame(l, t, dt, kp, look, fx);

  // its own face: rest, glance, blink; turns to the pointer only while the pointer is over it
  let target: [number, number] | null = null;
  if (o.follow) {
    if (l.hover) target = aimAt(l, pointer.x, pointer.y);
    else if (o.big && typedPoint) target = aimAt(l, typedPoint.x, typedPoint.y);
  }
  if (!l.engine) {
    const c = poseToLook(l.pose[0], l.pose[1], l.pose[2]);
    faceFrom(l.face, now, c.lx, c.ly, c.tw);
    l.engine = true;
    l.painted = false;
  }
  const hasPoke = !!l.poke;
  if (l.painted && !target && !hasPoke && l.face.mode === "rest" && l.hold < 0.002 && !faceMoving(l.face, now) && now < nextEventAt(l.face, now)) return false;
  faceStep(l.face, now, target);
  const [lx, ly, tw] = faceCur(l.face, now);
  const pose = lookToPose(lx, ly, tw);
  l.pose = [pose[0], pose[1], pose[2], 1];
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
  const f: Frame = { yaw: pose[0], pitch: pose[1], roll: pose[2], sx: 1, sy: 1, lift: 0, blink: Math.max(blinkClosed(l.face, now), blinkS(t - l.rb)), fx: null };
  poked(l, t, f);
  paint(l, f);
  l.painted = true;
  return !!target || !!l.poke || l.hold > 0.002 || !!l.swapAt || faceMoving(l.face, now) || t - l.rb < 0.3;
}

/** A sequence (or the dots, or talking) drives the pose: eased toward the target as before. */
function scriptedFrame(l: Live, t: number, dt: number, kp: number, look: SeqLook | null, fx: Fx | null): boolean {
  const o = l.o;
  const k = easeK(GAZE_EASE, dt);
  l.engine = false;
  l.hover = l.hover && o.follow;
  l.cx += (0 - l.cx) * k;
  l.cy += (0 - l.cy) * k;
  l.hold += (0 - l.hold) * k;
  let target: Pose = look ? look.pose : l.morph > 0 ? FRONT : REST;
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
  const f: Frame = { yaw: l.pose[0], pitch: l.pose[1], roll: l.pose[2], sx: 1, sy: 1, lift: 0, blink: blinkS(t - l.rb), fx };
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

/** Where a bubble should look for a point (px), from its own middle: 0.5 at most each way. */
function aimAt(l: Live, x: number, y: number): [number, number] {
  const r = l.rect ?? l.p.root.getBoundingClientRect();
  const s = r.width || l.o.size;
  return aimLook(x - (r.left + l.o.cx * s), y - (r.top + l.o.cy * s), l.o.size);
}

function photoFrame(l: Live, t: number, dt: number, now: number, look: SeqLook | null, fx: Fx | null): boolean {
  const o = l.o;
  const fresh = now - pointer.t < 2000;
  let ax = 0;
  let ay = 0;
  if (o.follow && fresh && pointer.t > 0) [ax, ay] = aim(l, pointer.x, pointer.y, Math.max(2 * o.size, 260));
  const k = 1 - Math.exp(-dt / 0.14);
  l.lx += (ax * 1.5 - l.lx) * k;
  l.ly += (-ay * 1.5 - l.ly) * k;
  l.lr += (ax * 6 - l.lr) * k;
  const f: Frame = { yaw: 0, pitch: 0, roll: 0, sx: 1, sy: 1, lift: 0, blink: 0, fx };
  if (look?.bounce != null) hop(l, f, look.bounce);
  if (look?.bob) f.lift = 0.07 * (o.size / 2) * look.bob;
  if (l.poke?.kind === "bounce") poked(l, t, f);
  else l.poke = null;
  paint(l, f);
  return fresh || !!look || !!l.poke || l.morph > 0 || Math.abs(l.lx) + Math.abs(l.ly) + Math.abs(l.lr) > 0.01;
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
  if (typeof document !== "undefined" && document.hidden) return;
  const dt = Math.min(0.1, Math.max(0, (ms - last) / 1000));
  last = ms;
  const t = sec(ms);
  let busy = tickSequences(t);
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
    // only the bubble under the pointer (its box plus 4 px) follows it
    if (dirty) {
      const r = l.p.root.getBoundingClientRect();
      l.rect = r;
      l.hover = l.o.follow && !pointerGone && overBox(pointer.x, pointer.y, r.left, r.top, r.width || l.o.size);
    } else l.rect = aims(l, ms) ? l.p.root.getBoundingClientRect() : null;
  }
  for (const l of bubbles.values()) {
    if (!l.visible || !l.o.moving || reduced) continue;
    if (frame(l, t, dt, ms)) busy = true;
  }
  if (busy || anySequence()) raf = requestAnimationFrame(loop);
  else sleepUntilNext(ms, reduced);
}

/** Nothing is moving: one timer wakes the loop for the next glance, blink or end of a tap. */
function sleepUntilNext(ms: number, reduced: boolean) {
  if (wakeTimer) clearTimeout(wakeTimer);
  wakeTimer = 0;
  if (reduced) return;
  let next = Infinity;
  for (const l of bubbles.values()) {
    if (!l.visible || !l.o.moving || l.o.photo || !l.engine) continue;
    next = Math.min(next, nextEventAt(l.face, ms));
  }
  if (next === Infinity) return;
  wakeTimer = setTimeout(() => {
    wakeTimer = 0;
    wakeLoop();
  }, Math.max(16, next - ms));
}

export function wakeLoop() {
  if (raf || typeof requestAnimationFrame === "undefined") return;
  if (typeof document !== "undefined" && document.hidden) return;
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
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) wakeLoop();
  });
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
    eyes: [...root.querySelectorAll<HTMLElement>(":scope > .bub-w > .bub-face > .bub-e")],
    wear: root.querySelector<HTMLElement>(":scope > .bub-w > .bub-face > .bub-fw"),
    dots: root.querySelector<HTMLElement>(":scope > .bub-dots"),
    dot: [...root.querySelectorAll<HTMLElement>(":scope > .bub-dots > .bub-dot")],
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
    morph: opts.working && !opts.big ? 1 : 0,
    wave: Math.random() * 1.2,
    lx: 0,
    ly: 0,
    lr: 0,
    rect: null,
    styles: new Map(),
  };
  bubbles.set(root, l);
  observer?.observe(root);
  still(l);
  // the loop paints nothing new for a resting bubble but sets the timer for its first glance and blink
  if (opts.moving) wakeLoop();
  return {
    update(o) {
      const before = l.o;
      l.o = o;
      if (o.size !== before.size || o.faceScale !== before.faceScale || o.bodyRoll !== before.bodyRoll || o.photo !== before.photo) {
        l.p = partsOf(root);
        l.styles.clear();
        l.painted = false;
      }
      if (!o.moving || motionReduced()) still(l);
      else wakeLoop();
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
