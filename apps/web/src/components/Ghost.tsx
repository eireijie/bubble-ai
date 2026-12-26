import { Bubble, type BubbleLook, type BubbleMood } from "./Bubble.tsx";

/** How an agent's bubble feels right now (the name stays from when agents were ghosts). */
export type GhostMood = BubbleMood;

/**
 * An agent's avatar. Agents were ghosts until 2026-11-25; every caller now gets a bubble
 * (Bubble.tsx) with the same props, so saved looks keep working: their colour tints the bubble
 * and a look without a bubble shape is round. Eyes and the idle
 * motion come back for looks saved with `parts` (the bubble Look editor, 2026-11-26).
 */
export function Ghost({
  look,
  seed,
  size = 40,
  mood = "awake",
  animate = true,
  tile = false,
  label,
  trackPointer = true,
  interactive = false,
  ambient = true,
  speakingLevel,
  talking = false,
  hop = false,
  hero = false,
  calm = false,
  chase = false,
  seq,
  pop = false,
  activity,
  writing = false,
}: {
  look: BubbleLook | undefined;
  happy?: boolean;
  talking?: boolean;
  hop?: boolean;
  seed?: string;
  size?: number;
  mood?: GhostMood;
  animate?: boolean;
  wave?: boolean;
  tile?: boolean;
  label?: string;
  trackPointer?: boolean;
  interactive?: boolean;
  /** false: it stays still until something happens (calm lists) */
  ambient?: boolean;
  speakingLevel?: number;
  /** big: follows the pointer anywhere and idles, whatever its size */
  hero?: boolean;
  /** big, but still until the pointer is over it (Bubble.tsx) */
  calm?: boolean;
  /** watches the pointer closely while it's "over" it (Bubble.tsx) */
  chase?: "over" | false;
  /** its agent's reactions in a chat (bubbleDirector.ts seqKey) */
  seq?: string | null;
  /** the active avatar under your message: it pops in when it appears */
  pop?: boolean;
  /** while it works: the tool its agent is on (null: none yet), for the look it shows */
  activity?: string | null;
  /** it is writing its reply */
  writing?: boolean;
}) {
  return <Bubble look={look} seed={seed} size={size} mood={mood} animate={animate && (ambient || mood !== "awake" || !!seq)} tile={tile} label={label} interactive={interactive} talking={talking} speakingLevel={speakingLevel} hop={hop} follow={trackPointer} hero={hero} calm={calm} chase={chase} seq={seq} pop={pop} activity={activity} writing={writing} />;
}
