import { useEffect, useLayoutEffect, useRef, type CSSProperties } from "react";
import { BUBBLE_SHAPES, GHOST_EYES, type BubbleShape, type GhostAppearance } from "@bubble-ai/core/src/appearance.ts";
import { useMotionReduced } from "../theme.ts";
import { familyColor } from "../ghostFamily.ts";
import { BIG_AT } from "./bubbleMath.ts";
import { REST_POSE, SMALL_AT, softRim } from "./bubbleFace.ts";
import { eyePath, type EyeMode, type Pose } from "./bubbleEyes.ts";
import { clipPolygon, placedEyes } from "./bubbleRim.ts";
import { hopBubble, mountBubble, type BubbleOpts } from "./bubbleLoop.ts";
import { dotPx } from "./bubbleFx.ts";
import type { Face } from "./bubbleExpr.ts";
import { workState, type BubbleState } from "./bubbleWork.ts";
import "./bubble.css";
import { LookPhoto, lookPhotoId } from "./lookPhoto.tsx";
import { BubbleSigns, type Dot, type MicCorner, type Ring } from "./BubbleSigns.tsx";

/** How the bubble feels right now; follows the agent's status where it matters. */
export type BubbleMood = "awake" | "listening" | "thinking" | "asleep" | "working" | "done" | "waiting" | "error"
  /** can't be reached (its computer is off, or it can't run): grey, sad, completely still */
  | "away";

export { BUBBLE_DEFS, type ShapeDef } from "./bubbleDefs.ts";
import { BUBBLE_DEFS } from "./bubbleDefs.ts";

/** What a bubble can show, as saved in a look. */
export type BubbleLook = Pick<GhostAppearance, "color"> & Partial<Pick<GhostAppearance, "color2" | "bubble" | "eyes" | "motion" | "parts" | "photo">>;

/** A look's eyes and motion; looks saved before these came back (and eye styles that are gone) get plain eyes. */
export function bubbleParts(look: BubbleLook | undefined): Required<Pick<GhostAppearance, "eyes" | "motion">> {
  const on = !!look?.parts;
  return {
    eyes: on && look?.eyes && (GHOST_EYES as readonly string[]).includes(look.eyes) ? look.eyes : "dots",
    motion: (on && look?.motion) || "float",
  };
}

/** A look's bubble shape: saved looks from before bubbles have none and are round. */
export const bubbleShape = (look: Pick<GhostAppearance, "bubble"> | undefined): BubbleShape => (look?.bubble && (BUBBLE_SHAPES as readonly string[]).includes(look.bubble) ? look.bubble : "round");

/** The colour a bubble is tinted with: its own, or (for old white or grey looks) one picked from its seed. */
export const bubbleColor = (look: Pick<GhostAppearance, "color" | "color2"> | undefined, seed = ""): string => familyColor(look, seed || look?.color || "agent");

/** the look of a bubble that works with no reactions of its own: the tool its agent is on says which (bubbleWork.ts) */
function stateFor(mood: BubbleMood, activity: string | null | undefined, writing = false): BubbleState {
  if (mood === "thinking") return "thinking";
  return activity === undefined ? "working" : workState(activity, writing);
}

/** the face a mood holds when it is not working: listening is calm, asleep sleepy, an agent that cannot go on confused */
const FACE_FOR_MOOD: Partial<Record<BubbleMood, Face>> = { listening: "calm", asleep: "sleepy", error: "confused", away: "sad" };

const MOOD_CLASS: Record<BubbleMood, string> = {
  awake: "bub-idle",
  listening: "bub-listen",
  thinking: "bub-work",
  working: "bub-work",
  waiting: "bub-need",
  error: "bub-error",
  asleep: "bub-sleep",
  done: "bub-done",
  away: "bub-away",
};

/** the grey a bubble turns when its agent can't be reached */
const AWAY_GREY = "#8a8a8a";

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
 * idle and blink (a `hero` that isn't chasing rests while nobody is there). A click spins, bounces
 * or nods. With `seq` it plays its agent's reactions in a chat (bubbleDirector.ts): working shrinks
 * it into three tiny bubbles. One shared loop moves them all (bubbleLoop.ts). `animate={false}`
 * paints it once, at rest; reduced motion faces you, still.
 */
/** An agent's face: its photo in a circle when the look has one (round 11), else the drawn bubble. */
export function Bubble(props: BubbleProps) {
  const id = lookPhotoId(props.look?.photo);
  // shown as it is, whatever the mood: on the web a sleeping bubble keeps its colour too
  // can't be reached: it holds still, whatever the caller asked for; a photo goes grey too
  const p = props.mood === "away" ? { ...props, animate: false, interactive: false, follow: false, chase: false, hero: false, seq: null, hop: false, pop: false, talking: false, speakingLevel: undefined } : props;
  if (id) return <PhotoBubble {...p} photo={id} />;
  return <DrawnBubble {...p} />;
}

type BubbleProps = {
  look: BubbleLook | undefined;
  seed?: string;
  size?: number;
  mood?: BubbleMood;
  animate?: boolean;
  tile?: boolean;
  label?: string;
  /** a click pokes it: a spin, then a bounce, then a nod; "spin" turns it all the way round every time */
  interactive?: boolean | "spin";
  /** speaking (calls): little nods */
  talking?: boolean;
  speakingLevel?: number;
  /** one small hop each time this turns on */
  hop?: boolean;
  /** turns toward the pointer (desktop) */
  follow?: boolean;
  /** turns toward the pointer anywhere on the page, not only while it's over it (the onboarding bubble) */
  chase?: boolean;
  /** big: follows the pointer anywhere and idles, whatever its size, but rests while nobody is there (the empty chat, a profile) */
  hero?: boolean;
  /** its agent's reactions in a chat: `seqKey(agentId, channelId)` */
  seq?: string | null;
  /** while it works with no reactions of its own: the tool its agent is on (null: none yet), for the look it shows (bubbleWork.ts) */
  activity?: string | null;
  /** it is writing its reply (with `activity`) */
  writing?: boolean;
  /** a face to hold while it is not working (curious: inspecting, annoyed: squinted, …); a mood's own face otherwise */
  face?: Face;
  /** the active avatar under your message: it pops in when it appears */
  pop?: boolean;
  /** a sign round it, and a dot on it (the floating bubble: BubbleSigns.tsx) */
  ring?: Ring | null;
  dot?: Dot | null;
  /** the microphone sign, and where */
  mic?: MicCorner | null;
  /** how loud whoever talks is, 0 to 1: the voice rings swell with it */
  level?: number;
  /** the pose it rests in instead of the usual one; it turns there on its own, then holds still */
  pose?: Pose;
  className?: string;
  style?: CSSProperties;
};

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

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

/**
 * The parts of the working looks: two small glass bubbles (the side dots), the plain dot a shaped
 * body turns into, and an svg over the bubble for a pencil and its ink. Laid out at the middle; the loop moves each to its place.
 */
function WorkDots({ size, color }: { size: number; color: string }) {
  const d = dotPx(size);
  return (
    <>
      <span className="bub-dots" aria-hidden>
        {[0, 1, 2].map((i) => (
          <span key={i} className="bub-dot" style={{ width: d, height: d, margin: `${-d / 2}px 0 0 ${-d / 2}px`, ["--bub-c" as string]: color }} />
        ))}
      </span>
      <svg className="bub-fx" aria-hidden width={size} height={size} viewBox={`0 0 ${size} ${size}`} style={{ ["--bub-c" as string]: color }}>
        <path className="bub-ink" d="" opacity="0" />
        <g className="bub-pencil" opacity="0">
          <rect />
          <line />
        </g>
      </svg>
    </>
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

function PhotoBubble({ look, seed, photo, size = 40, mood = "awake", animate = true, label, interactive = false, follow = true, chase = false, hero = false, seq = null, hop = false, pop = false, activity, writing = false, face, ring, dot, mic, level, className, style }: BubbleProps & { photo: string }) {
  const reduced = useMotionReduced();
  const color = bubbleColor(look, seed);
  const moving = animate && !reduced && size >= 12;
  const big = hero || size >= BIG_AT;
  const working = mood === "working" || mood === "thinking";
  const el = useBubbleLoop({ size, big, photo: true, bodyRoll: false, shape: "round", eyes: "open", moving, follow, chase, interactive, seq: seq ?? null, working, who: seed ?? seq?.split("|")[0] ?? "", work: working ? stateFor(mood, activity, writing) : "idle", face: null, talking: false, pop }, hop);
  return (
    <span ref={el} className={["bub bub-photo", moving && "bub-move", className].filter(Boolean).join(" ")} style={{ width: size, height: size, ...style }}>
      <span className="bub-w">
        <LookPhoto id={photo} size={size} label={label} dim={mood === "away"} />
      </span>
      <WorkDots size={size} color={color} />
      {(ring || dot || mic) && <BubbleSigns size={size} color={color} ring={ring} dot={dot} mic={mic} level={level} />}
    </span>
  );
}

function DrawnBubble({ look, seed, size = 40, mood = "awake", animate = true, tile = false, label, interactive = false, talking = false, speakingLevel, hop = false, follow = true, chase = false, hero = false, seq = null, pop = false, activity, writing = false, face, ring, dot, mic, level, pose, className, style }: BubbleProps) {
  const reduced = useMotionReduced();
  const moving = animate && !reduced && size >= 12;
  const shape = bubbleShape(look);
  const color = mood === "away" ? AWAY_GREY : bubbleColor(look, seed);
  const worn = bubbleParts(look);
  const eyeMode: EyeMode = mood === "away" ? "open" : worn.eyes === "happy" ? "happy" : worn.eyes === "wink" ? "wink" : "open";
  const speaking = talking || (speakingLevel !== undefined && speakingLevel > 0.05);
  const moodClass = speaking && mood !== "asleep" ? "bub-speak" : MOOD_CLASS[mood];
  const small = size <= SMALL_AT;
  const big = hero || size >= BIG_AT;
  // the eyes are drawn once in the first pose; from then on the loop turns them
  const firstPose = useRef(pose);
  const el = useBubbleLoop(
    {
      size,
      big,
      // the empty chat's and a profile's: not the onboarding's, which leads you on
      calm: hero && !chase,
      photo: false,
      // the glass never rolls; the eyes' roll is in the body's turn (bubbleEyes.ts)
      bodyRoll: false,
      shape,
      eyes: eyeMode,
      moving,
      follow,
      chase,
      interactive,
      seq: seq ?? null,
      working: moodClass === "bub-work",
      who: seed ?? seq?.split("|")[0] ?? "",
      work: moodClass === "bub-work" ? stateFor(mood, activity, writing) : "idle",
      face: face ?? FACE_FOR_MOOD[mood] ?? null,
      away: mood === "away",
      talking: speaking && mood !== "asleep",
      pop,
      ...(pose ? { pose } : null),
    },
    hop,
  );
  const rim = Math.max(1.2, Math.min(2.4, size * 0.03));
  const cls = ["bub", `bub-${shape}`, small && "bub-small", big && "bub-big", `bub-eyes-${worn.eyes}`, `bub-m-${worn.motion}`, moodClass, moving && "bub-move", className].filter(Boolean).join(" ");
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
        <BubbleEyes shape={shape} mode={eyeMode} size={size} pose={firstPose.current} />
      </span>
      <WorkDots size={size} color={color} />
      <span className="bub-flag" />
      {(ring || dot || mic) && <BubbleSigns size={size} color={color} ring={ring} dot={dot} mic={mic} level={level} />}
    </span>
  );
}

/** Two eyes, laid on this shape's surface in the rest pose or the one given (the loop redraws them as the body turns): bubbleEyes.ts. */
export function BubbleEyes({ shape, mode, size, pose = REST_POSE }: { shape: BubbleShape; mode: EyeMode; size: number; pose?: Pose }) {
  const out = placedEyes(shape, size, pose, 0, 0, mode);
  return (
    <svg className="bub-eyes" viewBox="0 0 100 100" aria-hidden style={{ clipPath: clipPolygon(shape, size) }}>
      <path className="bub-e bub-e1" d={eyePath(out[0])} />
      <path className="bub-e bub-e2" d={eyePath(out[1])} />
    </svg>
  );
}
