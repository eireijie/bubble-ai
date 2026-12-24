import type { CSSProperties, ReactNode } from "react";
import type { Agent } from "@bubble-ai/core";
import { useStore } from "../store.ts";
import { AgentAvatar } from "./ui.tsx";
import { LookPhoto, lookPhotoId } from "./lookPhoto.tsx";
import { initialsOf, usePersonPhoto } from "./personFace.tsx";

/**
 * A team's picture (board "Team pictures"): its members' bubbles overlapping, each one behind cut
 * away around the one in front, so there's a clear gap whatever is behind the picture. Two sit on a
 * diagonal, three as one over two, four or more in a square with you first. It never moves.
 */

/** where each one sits, and how big, as parts of the whole picture (the board's numbers) */
const LAYOUT: Record<2 | 3 | 4, { d: number; at: readonly (readonly [number, number])[] }> = {
  2: { d: 0.66, at: [[0, 0], [0.34, 0.34]] },
  3: { d: 0.56, at: [[0.22, 0], [0, 0.42], [0.44, 0.42]] },
  4: { d: 0.54, at: [[0, 0], [0.46, 0], [0, 0.46], [0.46, 0.46]] },
};

/** Who is shown: you join only when that fills the square, and then you go first. */
export function teamFaces<T>(agents: readonly T[], youAreIn: boolean): { you: boolean; agents: T[] } {
  const you = youAreIn && agents.length + 1 >= 4;
  return { you, agents: agents.slice(0, you ? 3 : 4) };
}

/** the holes a face has in it: one, a little bigger than the face itself, around each face drawn after it */
export function holes(size: number, i: number, count: 2 | 3 | 4): string[] {
  const { d, at } = LAYOUT[count];
  const r = (d * size) / 2;
  const gap = Math.max(1.2, size * 0.03);
  const px = (n: number) => `${Math.round(n * 10) / 10}px`;
  return at.slice(i + 1).map(([x, y]) => `radial-gradient(circle ${px(r + gap)} at ${px((x - at[i][0]) * size + r)} ${px((y - at[i][1]) * size + r)}, transparent 98%, #000 100%)`);
}

export function TeamPicture({ agents, size, youAreIn = false }: { agents: Agent[]; size: number; youAreIn?: boolean }) {
  const me = useStore((s) => s.me?.user);
  const shown = teamFaces(agents, youAreIn && !!me);
  const count = Math.min(4, shown.agents.length + Number(shown.you)) as 2 | 3 | 4;
  const d = Math.round(LAYOUT[count].d * size * 100) / 100;
  const faces: [string, ReactNode][] = [
    ...(shown.you ? [["you", <You key="you" id={me!.id} name={me!.name} size={d} />] as [string, ReactNode]] : []),
    ...shown.agents.map((a): [string, ReactNode] => [a.id, <AgentAvatar agent={a} size={d} animate={false} interactive={false} />]),
  ];
  return (
    <span className="relative inline-block shrink-0" style={{ width: size, height: size }} aria-hidden data-team-picture={count}>
      {faces.map(([key, face], i) => {
        const [x, y] = LAYOUT[count].at[i];
        const mask = holes(size, i, count).join(", ");
        const cut: CSSProperties = mask ? { maskImage: mask, maskComposite: "intersect", WebkitMaskImage: mask, WebkitMaskComposite: "source-in" } : {};
        return (
          <span key={key} className="absolute flex text-[0px] leading-[0]" style={{ left: x * size, top: y * size, width: d, height: d, ...cut }}>
            {face}
          </span>
        );
      })}
    </span>
  );
}

/** You: your picture, else your initials, sized with the face. */
function You({ id, name, size }: { id: string; name: string; size: number }) {
  const photo = lookPhotoId(usePersonPhoto(id));
  if (photo) return <LookPhoto id={photo} size={size} />;
  return (
    <span className="grid place-items-center rounded-full bg-chip font-semibold leading-none text-ink shadow-[inset_0_0_0_1px_var(--line2)]" style={{ width: size, height: size, fontSize: Math.round(size * 0.37 * 10) / 10 }}>
      {initialsOf(name)}
    </span>
  );
}
