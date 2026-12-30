/** The two questions about what's on an agent's screen (core's `inspect`): at a point, and everything in a place. */
import type { Inspected } from "@bubble-ai/core";
import { api } from "../../api.ts";
import type { Point, Rect, Size } from "./geometry.ts";

export function inspector(computerId: string, agentId: string | undefined, size: () => Size | null) {
  const ask = (question: object) => {
    const space = size();
    return api<Inspected>("POST", `/api/computers/${computerId}/act`, { action: { action: "inspect", any: true, ...question, ...(space ? { space } : {}) }, ...(agentId ? { agent: agentId } : {}) });
  };
  return {
    at: (at: Point, up: number) => ask({ x: at.x, y: at.y, up }),
    look: (rect: Rect, window?: number) => ask({ x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2), rect, ...(window !== undefined ? { window } : {}) }),
  };
}
