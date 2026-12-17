import { useEffect, useLayoutEffect, useRef, type CSSProperties } from "react";
import { BUBBLE_SHAPES, type BubbleShape, type GhostAppearance } from "@bubble-ai/core/src/appearance.ts";
import { BubbleFaceWear, BubbleHat, BubbleMouth, BubbleNeckwear } from "./BubbleParts.tsx";
import { useMotionReduced } from "../theme.ts";
import { familyColor } from "../ghostFamily.ts";
import { BIG_AT } from "./bubbleMath.ts";
import { FACE_R, SMALL_AT, faceFit, softRim } from "./bubbleFace.ts";
import { hopBubble, mountBubble, type BubbleOpts } from "./bubbleLoop.ts";
import { dotPx } from "./bubbleFx.ts";
import "./bubble.css";
import { LookPhoto, lookPhotoId } from "./lookPhoto.tsx";

/** How the bubble feels right now; follows the agent's status where it matters. */
export type BubbleMood = "awake" | "listening" | "thinking" | "asleep" | "working" | "done" | "waiting" | "error";

interface Part {
  /** left, top, width, height in % of the bubble */
  l: number;
  t: number;
  w: number;
  h: number;
  r: string;
  rot?: number;
}
export interface ShapeDef {
  name: string;
  parts: Part[];
  /** what's worn on it, in % of the bubble: the top of the head, the bottom, and how wide the head is */
  top: [number, number];
  bottom: [number, number];
  width: number;
}

const P = (l: number, t: number, w: number, h: number, r: string, rot?: number): Part => ({ l, t, w, h, r, rot });

/**
 * The eight shapes of board 6 ("Bubble shapes, in each agent's Look"). Each one's visible extent
 * fills the box (round 4, 2026-11-27): a capsule, drop, double or cluster beside a round bubble
 * reads as the same size in the sidebar, a chat header or the shape picker.
 */
export const BUBBLE_DEFS: Record<BubbleShape, ShapeDef> = {
  round: { name: "Round", parts: [P(0, 0, 100, 100, "50%")], top: [50, 0], bottom: [50, 100], width: 100 },
  squircle: { name: "Squircle", parts: [P(0, 0, 100, 100, "40%")], top: [50, 0], bottom: [50, 100], width: 100 },
  egg: { name: "Egg", parts: [P(6, 0, 88, 100, "50% 50% 50% 50% / 58% 58% 42% 42%")], top: [50, 0], bottom: [50, 100], width: 88 },
  // a square turned 45°: its point reaches 0.707 of its side above the centre, its round side half a side below
  drop: { name: "Drop", parts: [P(9, 17, 82, 82, "50% 0 50% 50%", -45)], top: [50, 12], bottom: [50, 99], width: 76 },
  blob: { name: "Blob", parts: [P(0, 2, 100, 96, "58% 42% 54% 46% / 46% 58% 42% 54%")], top: [50, 2], bottom: [50, 98], width: 100 },
  capsule: { name: "Capsule", parts: [P(0, 11, 100, 78, "999px")], top: [50, 11], bottom: [50, 89], width: 92 },
  double: { name: "Double", parts: [P(0, 12, 88, 88, "50%"), P(64, 0, 36, 36, "50%")], top: [44, 12], bottom: [44, 100], width: 88 },
  cluster: { name: "Cluster", parts: [P(0, 20, 80, 80, "50%"), P(56, 0, 40, 40, "50%"), P(70, 58, 30, 30, "50%")], top: [40, 20], bottom: [40, 100], width: 80 },
};

/** What a bubble can wear, as saved in a look. */
export type BubbleLook = Pick<GhostAppearance, "color"> & Partial<Pick<GhostAppearance, "color2" | "bubble" | "eyes" | "mouth" | "hat" | "accessory" | "motion" | "parts" | "photo">>;

/** A look's eyes, mouth, hat, accessory and motion; looks saved before these came back get plain eyes and nothing else. */
export function bubbleParts(look: BubbleLook | undefined): Required<Pick<GhostAppearance, "eyes" | "mouth" | "hat" | "accessory" | "motion">> {
  const on = !!look?.parts;
  return {
    eyes: (on && look?.eyes) || "dots",
    mouth: (on && look?.mouth) || "none",
    hat: (on && look?.hat) || "none",
    accessory: (on && look?.accessory) || "none",
    motion: (on && look?.motion) || "float",
  };
}

/** A look's bubble shape: saved looks from before bubbles have none and are round. */
export const bubbleShape = (look: Pick<GhostAppearance, "bubble"> | undefined): BubbleShape => (look?.bubble && (BUBBLE_SHAPES as readonly string[]).includes(look.bubble) ? look.bubble : "round");

/** The colour a bubble is tinted with: its own, or (for old white or grey looks) one picked from its seed. */
export const bubbleColor = (look: Pick<GhostAppearance, "color" | "color2"> | undefined, seed = ""): string => familyColor(look, seed || look?.color || "agent");

const MOOD_CLASS: Record<BubbleMood, string> = {
  awake: "bub-idle",
  listening: "bub-listen",
  thinking: "bub-work",
  working: "bub-work",
  waiting: "bub-need",
  error: "bub-error",
  asleep: "bub-sleep",
  done: "bub-done",
};

/** the soft rim's fade for a part this wide (% of the bubble) in a bubble this big (px) */
function rimStyle(partW: number, size: number): CSSProperties {
  const { a, b } = softRim((partW / 100) * (size / 2));
  return { ["--bub-ra" as string]: `${(a * 100).toFixed(2)}%`, ["--bub-rb" as string]: `${(b * 100).toFixed(2)}%` };
}

/** The bubble's own parts, without the moods: also used for the shape picker in Look. */
export function BubbleBody({ shape, color, size }: { shape: BubbleShape; color: string; size?: number }) {
  const def = BUBBLE_DEFS[shape];
  return (
    <>
      {def.parts.map((p, i) => (
        <span key={i} className="bub-p" style={{ left: `${p.l}%`, top: `${p.t}%`, width: `${p.w}%`, height: `${p.h}%`, borderRadius: p.r, transform: p.rot ? `rotate(${p.rot}deg)` : undefined }}>
          <span className="bub-f" style={{ ["--bub-c" as string]: color }} />
          <span className="bub-r" style={size ? rimStyle(p.w, size) : undefined} />
          <span className="bub-h" style={p.rot ? { transform: `rotate(${-p.rot}deg)` } : undefined} />
        </span>
      ))}
    </>
  );
}

/**
 * An agent as a bubble. Clear with a rainbow rim, tinted with its colour, two eyes on a face that
 * turns like a sphere (bubbleMath.ts). Small bubbles sit still in the rest pose and turn toward the
 * pointer while it's over them or their row; big ones (96px and up, or `hero`) follow it anywhere,
 * idle and blink. A click spins, bounces or nods. With `seq` it plays its agent's reactions in a chat
 * (bubbleDirector.ts): working shrinks it into three tiny bubbles. One shared loop moves them all
 * (bubbleLoop.ts). `animate={false}` paints it once, at rest; reduced motion faces you, still.
 */
/** An agent's face: its photo in a circle when the look has one (round 11), else the drawn bubble. */
export function Bubble(props: BubbleProps) {
  const id = lookPhotoId(props.look?.photo);
  // shown as it is, whatever the mood: on the web a sleeping bubble keeps its colour too
  if (id) return <PhotoBubble {...props} photo={id} />;
  return <DrawnBubble {...props} />;
}

type BubbleProps = {
  look: BubbleLook | undefined;
  seed?: string;
  size?: number;
  mood?: BubbleMood;
  animate?: boolean;
  tile?: boolean;
  label?: string;
  /** a click pokes it: a spin, then a bounce, then a nod */
  interactive?: boolean;
  /** speaking (calls): little nods; bubbles have no mouth */
  talking?: boolean;
  speakingLevel?: number;
  /** one small hop each time this turns on */
  hop?: boolean;
  /** turns toward the pointer (desktop) */
  follow?: boolean;
  /** big: follows the pointer anywhere and idles, whatever its size (the empty chat, a profile) */
  hero?: boolean;
  /** its agent's reactions in a chat: `seqKey(agentId, channelId)` */
  seq?: string | null;
  /** the active avatar under your message: it pops in when it appears */
  pop?: boolean;
  className?: string;
  style?: CSSProperties;
};

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;
const NECKWEAR = new Set(["bowtie", "scarf", "tie"]);

/** Hooks a bubble's element into the shared loop with these options, kept up to date. */
function useBubbleLoop(opts: BubbleOpts, hop: boolean) {
  const el = useRef<HTMLSpanElement>(null);
  const handle = useRef<ReturnType<typeof mountBubble> | null>(null);
  const key = JSON.stringify(opts);
  useIsoLayoutEffect(() => {
    if (!el.current) return;
    handle.current = mountBubble(el.current, opts);
    return () => {
      handle.current?.unmount();
      handle.current = null;
    };
    // remounted only when the element is replaced; options flow through update below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const first = useRef(true);
  useIsoLayoutEffect(() => {
    if (first.current) return void (first.current = false);
    handle.current?.update(opts);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useEffect(() => {
    if (hop && el.current) hopBubble(el.current);
  }, [hop]);
  return el;
}

/** The three tiny bubbles it shrinks into while it works, in its own colour. */
function WorkDots({ size, color }: { size: number; color: string }) {
  const d = dotPx(size);
  // laid out at the middle; the loop moves each to its place (bubbleFx.ts)
  return (
    <span className="bub-dots" aria-hidden>
      {[0, 1, 2].map((i) => (
        <span key={i} className="bub-dot" style={{ width: d, height: d, margin: `${-d / 2}px 0 0 ${-d / 2}px`, ["--bub-c" as string]: color }} />
      ))}
    </span>
  );
}

/** A tiny glass bubble in an agent's colour (the unread dot, the still working mark). */
export function GlassDot({ color, size = 14, className, style }: { color: string; size?: number; className?: string; style?: CSSProperties }) {
  return <span aria-hidden className={["bub-dot bub-gdot", className].filter(Boolean).join(" ")} style={{ width: size, height: size, ["--bub-c" as string]: color, ...style }} />;
}

/** Three still glass dots, for working with reduced motion. */
export function StillDots({ color, size = 22 }: { color: string; size?: number }) {
  const d = dotPx(size);
  return (
    <span className="bub-still-dots" aria-hidden style={{ gap: size * 0.1 }}>
      {[0, 1, 2].map((i) => (
        <GlassDot key={i} color={color} size={d} />
      ))}
    </span>
  );
}

function PhotoBubble({ look, seed, photo, size = 40, mood = "awake", animate = true, label, interactive = false, follow = true, hero = false, seq = null, hop = false, pop = false, className, style }: BubbleProps & { photo: string }) {
  const reduced = useMotionReduced();
  const color = bubbleColor(look, seed);
  const moving = animate && !reduced && size >= 12;
  const big = hero || size >= BIG_AT;
  const el = useBubbleLoop({ size, big, photo: true, bodyRoll: false, faceScale: 1, cx: 0.5, cy: 0.5, fr: FACE_R, lg: 1, lr: 1, reach: 1, moving, follow, interactive, seq: seq ?? null, working: mood === "working" || mood === "thinking", talking: false, pop }, hop);
  return (
    <span ref={el} className={["bub bub-photo", moving && "bub-move", className].filter(Boolean).join(" ")} style={{ width: size, height: size, ...style }}>
      <span className="bub-w">
        <LookPhoto id={photo} size={size} label={label} />
      </span>
      {!big && <WorkDots size={size} color={color} />}
    </span>
  );
}

function DrawnBubble({ look, seed, size = 40, mood = "awake", animate = true, tile = false, label, interactive = false, talking = false, speakingLevel, hop = false, follow = true, hero = false, seq = null, pop = false, className, style }: BubbleProps) {
  const reduced = useMotionReduced();
  const moving = animate && !reduced && size >= 12;
  const shape = bubbleShape(look);
  const color = bubbleColor(look, seed);
  const def = BUBBLE_DEFS[shape];
  const worn = bubbleParts(look);
  // a hat or something to wear needs some size to read; tiny bubbles keep just their eyes
  const hat = size >= 20 ? worn.hat : "none";
  const accessory = size >= 20 ? worn.accessory : "none";
  const mouth = size >= 24 ? worn.mouth : "none";
  const speaking = talking || (speakingLevel !== undefined && speakingLevel > 0.05);
  const moodClass = speaking && mood !== "asleep" ? "bub-speak" : MOOD_CLASS[mood];
  const small = size <= SMALL_AT;
  const big = hero || size >= BIG_AT;
  const faceWear = accessory !== "none" && !NECKWEAR.has(accessory);
  // where its face sits and how big the sphere is: fitted to this shape so the eyes stay clear of the rim (bubbleFace.ts)
  const fit = faceFit(shape, size);
  const el = useBubbleLoop(
    {
      size,
      big,
      photo: false,
      // the glass never rolls; the face's own roll is in its 3D turn (bubbleFace.ts)
      bodyRoll: false,
      faceScale: hat !== "none" && !small ? 0.79 : 1,
      cx: fit.cx,
      cy: fit.cy,
      fr: FACE_R,
      lg: fit.g,
      lr: fit.gr,
      reach: fit.reach,
      moving,
      follow,
      interactive,
      seq: seq ?? null,
      working: moodClass === "bub-work",
      talking: speaking && mood !== "asleep",
      pop,
    },
    hop,
  );
  const rim = Math.max(1.2, Math.min(2.4, size * 0.03));
  const cls = ["bub", `bub-${shape}`, small && "bub-small", big && "bub-big", `bub-eyes-${worn.eyes}`, `bub-m-${worn.motion}`, hat !== "none" && "bub-hatted", moodClass, moving && "bub-move", className].filter(Boolean).join(" ");
  return (
    <span
      ref={el}
      className={cls}
      data-nofollow={follow ? undefined : ""}
      role={label === "" ? undefined : "img"}
      aria-label={label === "" ? undefined : (label ?? "agent")}
      aria-hidden={label === "" ? true : undefined}
      style={{ width: size, height: size, ["--bub-c" as string]: color, ["--bub-rim" as string]: `${rim}px`, ["--bub-s" as string]: `${size}px`, ...style }}
    >
      {tile && <span className="bub-tile" style={{ background: `color-mix(in srgb, ${color} 22%, transparent)` }} />}
      <span className="bub-ring" />
      <span className="bub-w">
        <BubbleBody shape={shape} color={color} size={size} />
        <span className="bub-face" style={{ transform: `translate(${((fit.cx - 0.5) * 100).toFixed(2)}%, ${((fit.cy - 0.5) * 100).toFixed(2)}%) scale(${fit.s.toFixed(3)})` }}>
          <BubbleEyes eyes={worn.eyes} />
          {(mouth !== "none" || faceWear) && (
            <span className="bub-fw">
              {mouth !== "none" && <BubbleMouth kind={mouth} />}
              {faceWear && <BubbleFaceWear kind={accessory} />}
            </span>
          )}
        </span>
        {/* worn things sit on the body, so they hop and spin with it and never slide on their own */}
        {accessory !== "none" && <BubbleNeckwear kind={accessory} def={def} />}
        {hat !== "none" && <BubbleHat kind={hat} def={def} animate={moving} />}
      </span>
      {!big && <WorkDots size={size} color={color} />}
      <span className="bub-flag" />
    </span>
  );
}

/** Two eyes in the look's style. Arcs (happy, a wink) are drawn; the others are round eyes with their own shine (bubble.css). */
export function BubbleEyes({ eyes }: { eyes: string }) {
  const arc = (
    <svg viewBox="0 0 10 6" aria-hidden>
      <path d="M1.2 5 Q5 -1.2 8.8 5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
  const happy = eyes === "happy";
  const second = happy || eyes === "wink";
  return (
    <>
      <i className={happy ? "bub-e bub-e1 bub-arc" : "bub-e bub-e1"}>{happy && arc}</i>
      <i className={second ? "bub-e bub-e2 bub-arc" : "bub-e bub-e2"}>{second && arc}</i>
    </>
  );
}
