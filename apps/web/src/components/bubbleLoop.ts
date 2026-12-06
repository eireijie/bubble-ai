import { motionReduced } from "../theme.ts";
import {
  BIG_FOLLOW,
  FRONT,
  GAZE_EASE,
  HOLD_MS,
  POKE_D,
  POKES,
  POSE_EASE,
  REST,
  SMALL_FOLLOW,
  TAU,
  TUMBLE,
  TYPING_MS,
  EYE_REST,
  blinkAt,
  blinkS,
  bounce,
  clamp1,
  dotAt,
  easeK,
  idleAt,
  IDLE_TOTAL,
  keyed,
  nextBlinkIn,
  nodPitch,
  projectFace,
  spinYaw,
  type Poke,
  type Pose,
} from "./bubbleMath.ts";
import { seqLookAt, type SeqLook } from "./bubbleSequence.ts";
import { anySequence, hookDirector, onSequence, seqFor, tick as tickSequences } from "./bubbleDirector.ts";

/*
 * One loop for every bubble on the page (2026-11-30, canvas "Agents that follow you and react").
 * Bubbles register their parts; one requestAnimationFrame moves them all and stops when nothing is
 * moving. It skips bubbles off screen (IntersectionObserver), pauses while the page is hidden, and
 * writes a style only when it changed. The sidebar can hold dozens of bubbles; at rest none of them
 * costs anything.
 *
 * Small bubbles (lists, pins, headers) sit still in the rest pose; hovering one (or its row) turns it
 * toward the pointer. Big ones (96px and up, or marked hero) follow the pointer anywhere, idle on their
 * own and blink, and look at the box you're typing in. A click spins, bounces or nods. An agent's
 * sequences (bubbleDirector.ts) play on every bubble of it in that chat.
 */

export interface BubbleOpts {
  size: number;
  /** follows the pointer anywhere, idles and blinks */
  big: boolean;
  /** a photo instead of a drawn bubble: it leans, no face */
  photo: boolean;
  /** the whole body turns with roll (a round bubble with nothing worn); otherwise only the face tips */
  bodyRoll: boolean;
  /** the face's box against the bubble's (a hat steps a big bubble's body down and in) */
  faceScale: number;
  /** animate at all (off: painted once in the rest pose) */
  moving: boolean;
  /** turns toward the pointer while hovered */
  follow: boolean;
  /** a click pokes it ("spin": every click is a full turn) */
  interactive: boolean | "spin";
  /** the agent's sequences in a chat ("agentId|channelId") */
  seq: string | null;
  /** working with no sequence of its own: the three dots */
  working: boolean;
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
  /** hovered, for big eyes */
  sur: number;
  pose: Pose;
  eyeMode: "open" | "happy";
  modeWant: "open" | "happy";
  swapAt: number;
  /** when its last blink started, and the next one (big) */
  rb: number;
  nb: number;
  /** a sequence step whose blink already happened */
  blinked: number;
  poke: { kind: Poke; at: number } | null;
  pk: number;
  /** idle clip time (big) */
  t: number;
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
/** the last time the person did anything; big bubbles rest after 3 minutes alone */
let lastInput = 0;
const IDLE_AFTER = 3 * 60 * 1000;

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
  morph: number;
  wave: number | null;
}

function paint(l: Live, f: Frame) {
  const { p, o } = l;
  const S = o.size;
  const R = S / 2;
  if (o.photo) {
    // a photo: it leans (no face), shrinks into the dots while it works, hops when it's glad
    const shrink = 1 - 0.65 * f.morph;
    write(l, p.body, "transform", `translate(${f2(l.lx)}px,${f2(l.ly - f.lift)}px) rotate(${f2(l.lr)}deg) scale(${f3(f.sx * shrink)},${f3(f.sy * shrink)})`);
    write(l, p.body, "opacity", f3(1 - f.morph));
    paintDots(l, f, S);
    return;
  }
  const shift = 0.04 * R;
  const shrink = 1 - 0.65 * f.morph;
  const bodyRoll = o.bodyRoll ? f.roll : 0;
  write(l, p.body, "transform", `translate(${f2(l.cx * l.hold * shift)}px,${f2(-l.cy * l.hold * shift - f.lift)}px) rotate(${f2(bodyRoll)}deg) scale(${f3(f.sx * shrink)},${f3(f.sy * shrink)})`);
  write(l, p.body, "opacity", f3(1 - f.morph));
  const face = projectFace(f.yaw, f.pitch, o.bodyRoll ? 0 : f.roll);
  write(l, p.root, "--bub-gx", `${face.glassX.toFixed(1)}%`);
  write(l, p.root, "--bub-gy", `${face.glassY.toFixed(1)}%`);
  write(l, p.root, "--bub-ry", `${face.rimTurn.toFixed(1)}deg`);
  const happy = l.eyeMode === "happy";
  toggle(p.root, "bub-joy", happy);
  const F = S * o.faceScale;
  for (let i = 0; i < p.eyes.length && i < 2; i++) {
    const e = face.eyes[i];
    const rest = EYE_REST[i];
    const sw = 1 + 0.1 * l.sur;
    const sh = 1 + 0.15 * l.sur;
    // an open eye closes to 42% of its width; a happy arch only halves
    const shut = happy ? 1 - 0.5 * f.blink : 1 - (1 - (0.42 * 0.11) / 0.17) * f.blink;
    write(l, p.eyes[i], "transform", `translate(${f2((e.x - rest.x) * F)}px,${f2((e.y - rest.y) * F)}px) rotate(${f2(e.angle)}deg) scale(${f3(e.sx * sw)},${f3(e.sy * sh * shut)})`);
    write(l, p.eyes[i], "opacity", f3(e.opacity));
  }
  if (p.wear) {
    const [a, b, c, d, e, g] = face.wear;
    write(l, p.wear, "transform", `matrix(${f3(a)},${f3(b)},${f3(c)},${f3(d)},${f2(e * F)},${f2(g * F)})`);
    write(l, p.wear, "opacity", f3(face.wearOpacity));
  }
  paintDots(l, f, S);
}

function paintDots(l: Live, f: Frame, S: number) {
  const { p } = l;
  if (!p.dots) return;
  write(l, p.dots, "opacity", f3(f.morph));
  write(l, p.dots, "visibility", f.morph > 0.001 ? "visible" : "hidden");
  if (f.morph <= 0.001) return;
  const grow = 0.4 + 0.6 * f.morph;
  for (let i = 0; i < p.dot.length; i++) {
    const d = dotAt(i, f.wave, 1 - f.morph);
    write(l, p.dot[i], "transform", `translate(${f2(d.x * S)}px,${f2(d.y * S)}px) scale(${f3(d.sx * grow)},${f3(d.sy * grow)})`);
  }
}

/** The still picture: the rest pose (or facing you with reduced motion), dots if it's working. */
function still(l: Live) {
  const reduced = motionReduced();
  const pose = reduced ? FRONT : l.o.big ? FRONT : REST;
  l.pose = [...pose] as Pose;
  l.cx = l.cy = l.hold = l.sur = 0;
  l.lx = l.ly = l.lr = 0;
  l.eyeMode = l.modeWant = "open";
  const morph = l.o.working && !reduced && !l.o.big ? 1 : 0;
  paint(l, { yaw: pose[0], pitch: pose[1], roll: pose[2], sx: 1, sy: 1, lift: 0, blink: 0, morph, wave: null });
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
  const fresh = now - pointer.t < HOLD_MS;
  const alone = now - lastInput > IDLE_AFTER;

  // the dots with no sequence of their own (working somewhere else): in and out like the shrink and merge
  const wantDots = o.working && !o.big && !seq ? 1 : 0;
  if (l.morph !== wantDots) {
    l.morph = wantDots > l.morph ? Math.min(1, l.morph + dt / 0.2) : Math.max(0, l.morph - dt / 0.25);
  }
  if (l.morph > 0) l.wave += dt;
  else l.wave = 0;

  if (o.photo) return photoFrame(l, t, dt, now, look);
  if (o.big && !look) return bigFrame(l, t, dt, now, fresh, alone, k);

  // small (or a big one in a sequence): still until something happens
  let tx = 0;
  let ty = 0;
  const reachSmall = Math.max(o.size * 0.75, 40);
  if (l.hover && o.follow) [tx, ty] = aim(l, pointer.x, pointer.y, o.big ? Math.max(2 * o.size, 260) : reachSmall);
  l.cx += (tx - l.cx) * k;
  l.cy += (ty - l.cy) * k;
  l.hold += ((l.hover && o.follow ? 1 : 0) - l.hold) * k;
  l.sur += (0 - l.sur) * k;
  const seqMorph = look?.morph ?? 0;
  const dotsMorph = Math.max(seqMorph, look ? 0 : l.morph);
  let target: Pose = look ? look.pose : dotsMorph > 0 ? TUMBLE : REST;
  if (o.talking && !look) target = [0, 5 * Math.sin((TAU * t) / 0.6), 0, 1];
  const hw = dotsMorph > 0 ? 0 : l.hold;
  const tgt: Pose = [target[0] + (l.cx * SMALL_FOLLOW.yaw - target[0]) * hw, target[1] + (l.cy * SMALL_FOLLOW.pitch - target[1]) * hw, target[2] * (1 - hw), target[3]];
  for (let j = 0; j < 4; j++) l.pose[j] += (tgt[j] - l.pose[j]) * kp;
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
  if (seq && look?.blinkAt != null && l.blinked !== seq.at && t - seq.at >= look.blinkAt) {
    l.rb = t;
    l.blinked = seq.at;
  }
  const f: Frame = { yaw: l.pose[0] + (look?.yawAdd ?? 0), pitch: l.pose[1], roll: l.pose[2], sx: 1, sy: 1, lift: 0, blink: blinkS(t - l.rb), morph: dotsMorph, wave: look?.wave ?? (l.morph > 0 ? l.wave : null) };
  if (look?.pop) {
    f.sx *= 1 + 0.08 * look.pop;
    f.sy *= 1 + 0.08 * look.pop;
  }
  if (look?.bob) {
    f.lift = 0.07 * (o.size / 2) * look.bob;
    f.sx *= 1 + 0.03 * look.bob;
    f.sy *= 1 + 0.03 * look.bob;
  }
  if (look?.bounce != null) hop(l, f, look.bounce);
  poked(l, t, f);
  paint(l, f);
  if (seq || l.poke || l.hover || o.talking || l.morph > 0 || l.swapAt || t - l.rb < 0.3) return true;
  if (l.hold > 0.002 || Math.abs(l.cx) > 0.002 || Math.abs(l.cy) > 0.002) return true;
  let settled = true;
  for (let j = 0; j < 3; j++) if (Math.abs(l.pose[j] - target[j]) > 0.02) settled = false;
  if (settled) for (let j = 0; j < 4; j++) l.pose[j] = target[j];
  return !settled;
}

function bigFrame(l: Live, t: number, dt: number, now: number, fresh: boolean, alone: boolean, k: number): boolean {
  const o = l.o;
  let tx = 0;
  let ty = 0;
  let want = 0;
  const typed = typing && now - typing.t < TYPING_MS && typing.el.isConnected ? typing.el : null;
  let target: { x: number; y: number } | null = null;
  if (typed) {
    const r = typedRect ?? typed.getBoundingClientRect();
    target = { x: r.left + r.width * 0.3, y: r.top + r.height / 2 };
  } else if (o.follow && (fresh || l.hover)) target = pointer;
  if (target) {
    const reach = l.hover ? Math.max(o.size * 0.75, 40) : Math.max(2 * o.size, 260);
    [tx, ty] = aim(l, target.x, target.y, reach);
    want = 1;
  }
  l.cx += (tx - l.cx) * k;
  l.cy += (ty - l.cy) * k;
  l.hold += (want - l.hold) * k;
  l.sur += ((l.hover ? 1 : 0) - l.sur) * k;
  if (!alone) l.t += dt;
  const { clip, t: ct } = idleAt(l.t);
  if (t > l.nb) {
    l.rb = t;
    l.nb = t + nextBlinkIn();
  }
  const blink = Math.max(blinkAt(clip.blinks, ct), blinkS(t - l.rb));
  // the eyes come back from a sequence's happy arches
  if (l.modeWant !== "open") {
    l.modeWant = "open";
    l.swapAt = t + 0.11;
    l.rb = t;
  }
  if (l.swapAt && t >= l.swapAt) {
    l.eyeMode = "open";
    l.swapAt = 0;
  }
  const im = 1 - 0.45 * l.hold;
  const f: Frame = {
    yaw: keyed(clip.yaw, ct) * im + l.cx * BIG_FOLLOW.yaw * l.hold,
    pitch: keyed(clip.pitch, ct) * im + l.cy * BIG_FOLLOW.pitch * l.hold,
    roll: keyed(clip.roll, ct) * im * (1 - 0.6 * l.hold),
    sx: keyed(clip.s, ct),
    sy: keyed(clip.s, ct),
    lift: 0,
    blink,
    morph: 0,
    wave: null,
  };
  if (o.talking) f.pitch += 5 * Math.sin((TAU * t) / 0.6);
  l.pose = [f.yaw, f.pitch, f.roll, 1];
  poked(l, t, f);
  paint(l, f);
  // alone for a while with nothing going on: it rests where it is
  return !alone || !!l.poke || l.hold > 0.002 || l.sur > 0.002 || o.talking;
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
  const morph = Math.max(look?.morph ?? 0, look ? 0 : l.morph);
  const f: Frame = { yaw: 0, pitch: 0, roll: 0, sx: 1, sy: 1, lift: 0, blink: 0, morph, wave: look?.wave ?? (l.morph > 0 ? l.wave : null) };
  if (look?.bounce != null) hop(l, f, look.bounce);
  if (look?.pop) {
    f.sx *= 1 + 0.08 * look.pop;
    f.sy *= 1 + 0.08 * look.pop;
  }
  if (look?.bob) f.lift = 0.07 * (o.size / 2) * look.bob;
  if (l.poke?.kind === "bounce") poked(l, t, f);
  else l.poke = null;
  paint(l, f);
  return fresh || !!look || !!l.poke || l.morph > 0 || Math.abs(l.lx) + Math.abs(l.ly) + Math.abs(l.lr) > 0.01;
}

/** the box being typed in, measured with the bubbles at the start of a frame */
let typedRect: DOMRect | null = null;

/** Does this bubble look at something on screen this frame (so it needs to know where it is)? */
function aims(l: Live, now: number): boolean {
  if (!l.o.follow) return false;
  if (l.hover) return true;
  if (l.o.photo) return now - pointer.t < 2000;
  return l.o.big && (now - pointer.t < HOLD_MS || !!(typing && now - typing.t < TYPING_MS));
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
  typedRect = typing && ms - typing.t < TYPING_MS && typing.el.isConnected ? typing.el.getBoundingClientRect() : null;
  for (const l of bubbles.values()) l.rect = l.visible && l.o.moving && !reduced && aims(l, ms) ? l.p.root.getBoundingClientRect() : null;
  for (const l of bubbles.values()) {
    if (!l.visible || !l.o.moving || reduced) continue;
    if (frame(l, t, dt, ms)) busy = true;
  }
  if (busy || anySequence()) raf = requestAnimationFrame(loop);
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

let hovered: Live[] = [];
function setHovered(next: Live[]) {
  for (const l of hovered) if (!next.includes(l)) l.hover = false;
  for (const l of next) l.hover = true;
  if (next.length || hovered.length) wakeLoop();
  hovered = next;
}

/** The bubbles a pointer over `t` is on: the bubble itself, or every one in the row it's on. */
function under(t: Element | null): Live[] {
  const host = t?.closest?.("[data-bub-host]");
  if (host) return [...host.querySelectorAll(".bub")].map((b) => liveOf(b)).filter((l): l is Live => !!l);
  const b = liveOf(t?.closest?.(".bub") ?? null);
  return b ? [b] : [];
}

function hook() {
  if (hooked || typeof document === "undefined") return;
  hooked = true;
  hookDirector();
  onSequence(wakeLoop);
  lastInput = performance.now();
  document.addEventListener(
    "pointermove",
    (ev) => {
      lastInput = performance.now();
      if (ev.pointerType === "touch") return setHovered([]);
      pointer.x = ev.clientX;
      pointer.y = ev.clientY;
      pointer.t = lastInput;
      const next = under(ev.target as Element | null);
      if (next.length !== hovered.length || next.some((l, i) => l !== hovered[i])) setHovered(next);
      // big bubbles and photos follow the pointer anywhere
      for (const l of bubbles.values()) {
        if (l.visible && l.o.moving && (l.o.big || l.o.photo)) {
          wakeLoop();
          break;
        }
      }
      if (hovered.length) wakeLoop();
    },
    { passive: true },
  );
  document.addEventListener("pointerleave", () => setHovered([]));
  window.addEventListener("blur", () => setHovered([]));
  document.addEventListener(
    "pointerdown",
    (ev) => {
      lastInput = performance.now();
      const target = ev.target as Element | null;
      const host = target?.closest?.("[data-bub-host]");
      const t = sec(performance.now());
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
      lastInput = performance.now();
      typing = { el, t: lastInput };
      wakeLoop();
    },
    { passive: true, capture: true },
  );
  document.addEventListener("keydown", () => void (lastInput = performance.now()), { passive: true });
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
  const now = sec(performance.now());
  const l: Live = {
    p: partsOf(root),
    o: opts,
    visible: !observer,
    hover: false,
    cx: 0,
    cy: 0,
    hold: 0,
    sur: 0,
    pose: [...REST] as Pose,
    eyeMode: "open",
    modeWant: "open",
    swapAt: 0,
    rb: -9,
    nb: now + 0.5 + Math.random() * 3,
    blinked: -1,
    poke: null,
    pk: -1,
    // each big bubble starts its idle loop somewhere of its own
    t: Math.random() * IDLE_TOTAL,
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
  // a bubble joining a sequence midway, or one that moves on its own, starts the loop
  if (opts.moving && (opts.big || opts.working || opts.talking || seqFor(opts.seq))) wakeLoop();
  return {
    update(o) {
      const before = l.o;
      l.o = o;
      if (o.size !== before.size || o.faceScale !== before.faceScale || o.bodyRoll !== before.bodyRoll || o.photo !== before.photo) {
        l.p = partsOf(root);
        l.styles.clear();
      }
      if (!o.moving || motionReduced()) still(l);
      else wakeLoop();
    },
    unmount() {
      observer?.unobserve(root);
      bubbles.delete(root);
      hovered = hovered.filter((x) => x !== l);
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
