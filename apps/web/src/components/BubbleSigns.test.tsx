// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BubbleSigns, micCorner, type Dot, type MicCorner, type Ring } from "./BubbleSigns.tsx";
import { Bubble } from "./Bubble.tsx";
import { BUBBLE_SHAPES } from "@bubble-ai/core/src/appearance.ts";
import { eyePath, type Pose } from "./bubbleEyes.ts";
import { GAZE } from "./bubbleFace.ts";
import { placedEyes } from "./bubbleRim.ts";

vi.mock("../theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false }));

const signs = (props: { size?: number; ring?: Ring; dot?: Dot; mic?: MicCorner; level?: number }) => renderToStaticMarkup(createElement(BubbleSigns, { size: 56, color: "#74dba6", ...props }));
/** every circle's radius, stroke width and opacity */
const circles = (html: string) => [...html.matchAll(/<circle [^>]*>/g)].map(([c]) => ({
  r: Number(/ r="([\d.]+)"/.exec(c)![1]),
  width: Number(/stroke-width="([\d.]+)"/.exec(c)![1]),
  stroke: /stroke="([^"]+)"/.exec(c)![1],
  opacity: /stroke-opacity="([\d.]+)"/.exec(c)?.[1],
  dash: /stroke-dasharray="([^"]+)"/.exec(c)?.[1],
}));

describe("the rings, as on the boards", () => {
  it("sits 9% outside the bubble, in a box that leaves room for the second one", () => {
    const html = signs({ ring: "hear" });
    expect(html).toContain('width="82.08" height="82.08" viewBox="0 0 82.08 82.08"');
    expect(html).toContain("left:-13.04px;top:-13.04px");
    expect(circles(html)[0].r).toBeCloseTo(33.04, 9);
  });
  it("hears with one thin ring in the agent's colour that swells with the voice", () => {
    const [ring, ...more] = circles(signs({ ring: "hear", level: 0.5 }));
    expect(more).toEqual([]);
    expect(ring).toMatchObject({ width: 2, stroke: "#74dba6", opacity: "0.95", dash: undefined });
    expect(signs({ ring: "hear", level: 0.5 })).toContain("--swell:1.04");
    expect(signs({ ring: "hear" })).toContain("--swell:1");
    expect(signs({ ring: "hear", level: 7 })).toContain("--swell:1.08");
  });
  it("speaks with two", () => {
    const [inner, outer] = circles(signs({ ring: "speak" }));
    expect(inner).toMatchObject({ width: 2, opacity: "0.95" });
    expect(outer).toMatchObject({ width: 1.5, opacity: "0.5", stroke: "#74dba6" });
    expect(outer.r).toBeCloseTo(33.04 + 4.4, 9);
  });
  it("sees with four violet arcs and records with four red ones", () => {
    const see = circles(signs({ ring: "see" }));
    expect(see).toHaveLength(1);
    expect(see[0]).toMatchObject({ width: 2, stroke: "var(--sees)" });
    const around = 2 * Math.PI * 33.04;
    const [dash, gap] = see[0].dash!.split(" ").map(Number);
    expect(dash).toBeCloseTo(around * 0.135, 6);
    expect(gap).toBeCloseTo(around * 0.115, 6);
    // four of them go once round
    expect(4 * (dash + gap)).toBeCloseTo(around, 6);
    expect(circles(signs({ ring: "rec" }))[0]).toMatchObject({ stroke: "var(--st-problem)", dash: see[0].dash });
    expect(signs({ ring: "see" })).not.toContain("--swell");
  });
  it("acts with one closed, thicker blue ring", () => {
    expect(circles(signs({ ring: "act" }))).toEqual([{ r: expect.closeTo(33.04, 9), width: 3, stroke: "var(--st-working)", opacity: undefined, dash: undefined }]);
  });
  it("is thicker on a bigger bubble", () => {
    expect([40, 56, 72].map((size) => circles(signs({ size, ring: "see" }))[0].width)).toEqual([1.5, 2, 2.5]);
    expect([40, 56, 72].map((size) => circles(signs({ size, ring: "act" }))[0].width)).toEqual([2, 3, 4]);
  });
});

describe("the dots", () => {
  it("is a small round one for needs you, recording and work elsewhere", () => {
    for (const dot of ["need", "rec", "else"] as const) {
      const html = signs({ dot });
      expect(html).toContain(`bub-sign-dot is-${dot}`);
      expect(html).toContain("width:15px;height:15px;--off:2px;--edge:2px");
      expect(html).not.toContain("<path");
    }
  });
  it("is a bigger one with a pause mark when paused", () => {
    const html = signs({ dot: "pause" });
    expect(html).toContain("width:19px;height:19px");
    expect(html).toContain('d="M7.6 6v8M12.4 6v8"');
  });
  it("draws a microphone while it waits for “Hey Bubble”, as big as the pause one and beside it", () => {
    const html = signs({ mic: "top", dot: "pause" });
    expect(html).toContain("bub-sign-dot is-mic at-top");
    expect(html.match(/width:19px;height:19px/g)).toHaveLength(2);
    expect(html).toContain("<rect");
    expect(signs({ dot: "pause" })).not.toContain("<rect");
  });
  it("keeps the microphone on the screen when the bubble is tucked away, and off the pause sign", () => {
    expect(micCorner("right", null)).toBe("left");
    expect(micCorner("right", "pause")).toBe("left");
    expect(micCorner("left", null)).toBe("right");
    expect(micCorner("left", "need")).toBe("right");
    expect(micCorner("left", "pause")).toBe("top");
    // tucked on the right, the pause sign is where the microphone was
    expect(micCorner("right", "pause", true)).toBe("top");
    expect(micCorner("right", null, true)).toBe("left");
  });
  it("keeps the microphone off the eyes, wherever they follow the pointer to", () => {
    for (const size of [40, 56, 72]) for (const at of ["left", "right"] as const) {
      const [, w, off, edge] = /class="[^"]*is-mic[^"]*"[^>]*style="width:(\d+)px;[^"]*--off:(\d+)px;--edge:([\d.]+)px/.exec(signs({ size, mic: at }))!.map(Number);
      const cx = at === "left" ? w / 2 - off : size - w / 2 + off, cy = size - w / 2 + off;
      for (const shape of BUBBLE_SHAPES) for (let a = 0; a < 360; a += 10) {
        const [x, y] = [Math.cos((a * Math.PI) / 180), Math.sin((a * Math.PI) / 180)];
        const pose: Pose = [x * GAZE.lead.yaw, y * GAZE.lead.pitch, 0];
        const clear = Math.min(...placedEyes(shape, size, pose).flatMap((eye) => (eye ?? []).map(([ex, ey]) => Math.hypot(ex * size - cx, ey * size - cy) - w / 2 - edge)));
        expect(clear, `${size}px ${shape} ${at} looking ${a}°`).toBeGreaterThan(0);
      }
    }
  });
  it("keeps a thinner edge on a tiny bubble", () => {
    expect(signs({ size: 32, dot: "need" })).toContain("width:8px;height:8px;--off:1px;--edge:1.5px");
  });
});

describe("a bubble wearing them", () => {
  const bubble = (props: object) => renderToStaticMarkup(createElement(Bubble, { look: { color: "#74dba6" }, size: 56, ...props }));

  it("draws the ring and the dot over itself", () => {
    const html = bubble({ ring: "rec", dot: "rec" });
    expect(html).toContain("bub-sign-ring is-rec");
    expect(html).toContain("bub-sign-dot is-rec");
  });
  it("draws neither unless asked", () => {
    expect(bubble({})).not.toContain("bub-sign");
    expect(bubble({ ring: null, dot: null })).toBe(bubble({}));
  });
  it("draws its eyes in the pose it is given from the start", () => {
    const eyes = (html: string) => [...html.matchAll(/class="bub-e bub-e\d" d="([^"]+)"/g)].map((m) => m[1]);
    expect(eyes(bubble({ pose: [0, -16, 0] }))).toEqual(placedEyes("round", 56, [0, -16, 0], 0, 0, "open").map((o) => eyePath(o)));
    expect(eyes(bubble({ pose: [0, -16, 0] }))).not.toEqual(eyes(bubble({})));
  });
});
