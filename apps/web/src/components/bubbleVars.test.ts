import { describe, expect, it, vi } from "vitest";
import { BUBBLE_COLORS } from "@bubble-ai/core";
vi.mock("../theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false }));
const { bubbleVars, inkOn } = await import("./ui.tsx");

const lum = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: string, b: string) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);

describe("your bubbles in a chat with one agent", () => {
  it("wear its color, and only there", () => {
    const agent = { name: "Scout", handle: "scout", settings: { appearance: { shape: "classic", color: "#6cc4ff" } } };
    expect(bubbleVars(agent as never)).toEqual({ "--bubble-me": "#6cc4ff", "--bubble-me-ink": "#121212" });
    // a team's chat, or one between people: nothing set, so the app's violet stays
    expect(bubbleVars(undefined)).toBeUndefined();
  });

  it("keep their words readable on any color", () => {
    for (const { hex } of BUBBLE_COLORS) expect(contrast(hex, inkOn(hex)), hex).toBeGreaterThan(4.5);
    for (const hex of ["#2e2a4f", "#64748b", "#808080", "#d51c46", "#000000", "#ffffff"]) expect(contrast(hex, inkOn(hex)), hex).toBeGreaterThan(4.3);
    expect(inkOn("#2e2a4f")).toBe("#ffffff");
  });
});
