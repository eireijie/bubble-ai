/**
 * What an agent draws on its own computer's screen for the people watching it: the same marks it has on a
 * person's Mac (mac-work.ts). The page draws them over the live picture; nothing is drawn inside the
 * computer, so nothing there can see, cover or press them. The hub keeps them in memory only, and only
 * while someone who may use that computer is watching it.
 */
import { z } from "zod";
import { MarkKind, MarkLabel, knownMarks } from "./mac-work.ts";
import type { ScreenPart } from "./plain.ts";

const px = z.number().finite().min(0).max(100_000);
/** A place in the agent's latest screenshot, in that picture's pixels. A point has no size. */
export const PicturePlace = z.object({ x: px, y: px, width: px.optional(), height: px.optional() });
export type PicturePlace = z.infer<typeof PicturePlace>;

export const ComputerMarkRequest = z.object({
  /** replaces what's drawn; none takes it all away */
  marks: z.preprocess(
    knownMarks,
    z.array(z.object({ kind: MarkKind, at: PicturePlace, /** where an arrow starts */ from: PicturePlace.optional(), /** differ: the other place */ and: PicturePlace.optional(), label: MarkLabel.optional() })).max(8),
  ),
  /** how big that picture was */
  space: z.object({ width: z.number().int().positive().max(100_000), height: z.number().int().positive().max(100_000) }),
});
export type ComputerMarkRequest = z.infer<typeof ComputerMarkRequest>;

/** One mark as pages get it: places are fractions of the computer's screen, whatever size it's shown at. */
export interface ComputerMark {
  id: string;
  kind: MarkKind;
  at: ScreenPart;
  from?: ScreenPart;
  and?: ScreenPart;
  label?: string;
}
/** What's drawn on one screen now. `screen`: the agent whose own screen it is, on a computer that has one for each; null on any other. */
export interface ComputerMarks {
  id: string;
  computerId: string;
  screen: string | null;
  /** who drew them */
  agentId: string;
  marks: ComputerMark[];
}

/** The marks of a request as pages get them, or in a few words why they can't be drawn. */
export function placeMarks(r: ComputerMarkRequest): Omit<ComputerMark, "id">[] | { problem: string } {
  const { width, height } = r.space;
  const out: Omit<ComputerMark, "id">[] = [];
  const place = (p: PicturePlace): ScreenPart | null => {
    if (p.x >= width || p.y >= height) return null;
    const x = p.x / width, y = p.y / height;
    return { x, y, width: Math.min(1 - x, (p.width ?? 0) / width), height: Math.min(1 - y, (p.height ?? 0) / height) };
  };
  for (const m of r.marks) {
    // drawn round something, so it needs that thing's size; an arrow or the pointer only needs a point
    const sized = m.kind !== "point" && m.kind !== "arrow";
    for (const p of [m.at, ...(m.kind === "differ" ? [m.and] : [])]) {
      if (!p) return { problem: "differ needs both places: at and and." };
      if (sized && !(p.width && p.height)) return { problem: `${m.kind} goes round something: give its width and height too.` };
    }
    const at = place(m.at), from = m.kind === "arrow" && m.from ? place(m.from) : undefined, and = m.kind === "differ" ? place(m.and!) : undefined;
    if (!at || from === null || and === null) return { problem: `That's off the screen, which is ${width}x${height} in your last picture.` };
    out.push({ kind: m.kind, at, ...(from ? { from } : {}), ...(and ? { and } : {}), ...(m.label ? { label: m.label } : {}) });
  }
  return out;
}
