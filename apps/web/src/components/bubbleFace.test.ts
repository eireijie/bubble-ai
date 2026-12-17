import { describe, expect, it } from "vitest";
import { BLINK, DRIFT, FACE_R, REST_LOOK, REST_POSE, aim, blinkClosed, faceCur, faceMoving, faceStep, freshFace, lookToPose, nextEventAt, openFactor, over, pillEyes, poseToLook, tapFace, tv } from "./bubbleFace.ts";

const seq = (...v: number[]) => {
  let i = 0;
  return () => v[i++ % v.length];
};
const rest = () => pillEyes(REST_LOOK.lx, REST_LOOK.ly, REST_LOOK.tw);

describe("the pills at rest (board B)", () => {
  it("puts the near eye up and right of the middle and the far eye further up and right", () => {
    const [a, b] = rest();
    // numbers from the approved board's own engine: centre as a fraction of the glass's radius
    expect(a.x * FACE_R).toBeCloseTo(0.0504, 3);
    expect(a.y * FACE_R).toBeCloseTo(-0.1587, 3);
    expect(b.x).toBeGreaterThan(a.x);
    expect(b.y).toBeLessThan(a.y);
  });
  it("narrows the far eye to about 64% and keeps the near one wide", () => {
    const [a, b] = rest();
    const wa = Math.hypot(a.a, a.b);
    const wb = Math.hypot(b.a, b.b);
    expect(wb / wa).toBeGreaterThan(0.6);
    expect(wb / wa).toBeLessThan(0.78);
    expect(wb).toBeCloseTo(0.64, 1);
    expect(a.z).toBeGreaterThan(0.12);
    expect(b.z).toBeGreaterThan(0.12);
  });
  it("matches the engine's matrix for the near eye", () => {
    const a = rest()[0];
    expect([a.a, a.b, a.c, a.d].map((v) => +v.toFixed(4))).toEqual([0.8375, -0.4818, 0.5366, 0.8142]);
  });
  it("facing you the pills sit level, 36° apart, and a blink squashes their height", () => {
    const [l, r] = pillEyes(0, 0, 0);
    expect(l.y).toBeCloseTo(r.y, 9);
    expect(r.x - l.x).toBeCloseTo(2 * Math.sin((18.2 * Math.PI) / 180), 3);
    const [s] = pillEyes(0, 0, 0, openFactor(1));
    expect(Math.hypot(s.c, s.d)).toBeCloseTo(0.12 * Math.hypot(l.c, l.d), 3);
  });
  it("the loop's pose carries the same look both ways", () => {
    const [yaw, pitch, roll] = REST_POSE;
    const k = poseToLook(yaw, pitch, roll);
    expect(k.lx).toBeCloseTo(REST_LOOK.lx, 9);
    expect(k.ly).toBeCloseTo(REST_LOOK.ly, 9);
    expect(k.tw).toBeCloseTo(REST_LOOK.tw, 9);
    const back = lookToPose(k.lx, k.ly, k.tw);
    expect(back[0]).toBeCloseTo(yaw, 9);
    const via = pillEyes(k.lx, k.ly, k.tw, 1, k.lz);
    expect(via[0].x).toBeCloseTo(rest()[0].x, 9);
  });
  it("a spin takes the pills round the back, where they fade out", () => {
    const k = poseToLook(180, 0, 0);
    expect(k.lz).toBeCloseTo(-1, 9);
    for (const e of pillEyes(k.lx, k.ly, k.tw, 1, k.lz)) expect(e.z).toBeLessThan(0);
  });
});

describe("turns and rest", () => {
  it("faces you in 0.29 s, ease-out, then goes back in 0.37 s", () => {
    const b = freshFace(0, seq(0.5));
    faceStep(b, 100, aim(-17, 17, 96), seq(0.5)); // pointer low left? (dx<0, dy>0): turns toward it
    expect(b.mode).toBe("follow");
    const to = b.lx.to;
    expect(Math.abs(tv(b.lx, 100 + 290) - to)).toBeLessThan(1e-9);
    // ease-out: more than half the way after half the time
    const from = REST_LOOK.lx;
    expect(Math.abs(tv(b.lx, 100 + 145) - from)).toBeGreaterThan(Math.abs(to - from) / 2);
    faceStep(b, 1000, null);
    expect(b.mode).toBe("rest");
    expect(tv(b.ly, 1000 + 370)).toBeCloseTo(REST_LOOK.ly, 9);
    expect(tv(b.lx, 1000 + 200)).toBeCloseTo(REST_LOOK.lx, 9);
    // the roll comes last: it hasn't moved 33 ms in
    expect(tv(b.tw, 1000 + 33)).toBeCloseTo(0, 2);
    expect(tv(b.tw, 1000 + 303)).toBeCloseTo(REST_LOOK.tw, 9);
  });
});

describe("only the bubble under the pointer follows it", () => {
  it("the box is the bubble's plus 4 px", () => {
    expect(over(104, 50, 100, 40, 48)).toBe(true);
    expect(over(96, 50, 100, 40, 48)).toBe(true);
    expect(over(95, 50, 100, 40, 48)).toBe(false);
    expect(over(153, 92, 100, 40, 48)).toBe(false);
    expect(over(150, 90, 100, 40, 48)).toBe(true);
  });
  it("leans toward the pointer: a nearby pointer less, a far one more, never past half", () => {
    expect(aim(0, 0, 48)).toEqual([0, -0]);
    const [x, y] = aim(100, -100, 48);
    expect(x).toBeGreaterThan(0);
    expect(y).toBeGreaterThan(0);
    expect(Math.hypot(...aim(5000, 0, 48))).toBeCloseTo(0.5, 9);
    expect(Math.hypot(...aim(20, 0, 48))).toBeLessThan(0.31);
  });
  it("a bubble nobody points at keeps resting; the one pointed at turns; leaving sends it back", () => {
    const a = freshFace(0, seq(0.5));
    const b = freshFace(0, seq(0.5));
    // 1 s on: a is hovered, b is not
    for (let t = 0; t <= 1000; t += 16) {
      faceStep(a, t, aim(-10, 10, 48), seq(0.5));
      faceStep(b, t, null, seq(0.5));
    }
    expect(a.mode).toBe("follow");
    expect(b.mode).toBe("rest");
    const [ax] = faceCur(a, 1000);
    expect(ax).toBeLessThan(0);
    expect(faceCur(b, 1000)[0]).toBeCloseTo(REST_LOOK.lx, 9);
    expect(faceCur(b, 1000)[2]).toBeCloseTo(REST_LOOK.tw, 9);
    // the pointer leaves a
    faceStep(a, 1100, null, seq(0.5));
    expect(a.mode).toBe("rest");
    expect(faceCur(a, 1100 + 400)[0]).toBeCloseTo(REST_LOOK.lx, 6);
    expect(faceCur(a, 1100 + 400)[1]).toBeCloseTo(REST_LOOK.ly, 6);
  });
});

describe("on its own (the Grok Bot's way: small drifts, a blink that is one dip to dashes)", () => {
  it("drifts every 0.5-2 s to somewhere within a small range of rest, and stays there", () => {
    const b = freshFace(0, seq(0));
    // the first drift and blink come at their own random times: the earliest is 0.5 s
    expect(b.nextGl).toBe(DRIFT.minMs);
    let t = 0;
    const gaps: number[] = [];
    const targets: [number, number][] = [];
    let rnd = 0.07;
    const rand = () => (rnd = (rnd * 7919 + 0.137) % 1);
    for (let i = 0; i < 60; i++) {
      const before = b.nextGl;
      t = before + 1;
      faceStep(b, t, null, rand);
      gaps.push(b.nextGl - t);
      targets.push([b.lx.to, b.ly.to]);
    }
    for (const g of gaps) {
      expect(g).toBeGreaterThanOrEqual(DRIFT.minMs);
      expect(g).toBeLessThanOrEqual(DRIFT.maxMs);
    }
    for (const [x, y] of targets) {
      expect(Math.abs(x - REST_LOOK.lx)).toBeLessThanOrEqual(DRIFT.x + 1e-9);
      expect(Math.abs(y - REST_LOOK.ly)).toBeLessThanOrEqual(DRIFT.y + 1e-9);
    }
    // it does wander: the targets are not all the same, and both signs show up
    expect(new Set(targets.map((p) => p[0].toFixed(3))).size).toBeGreaterThan(20);
    expect(targets.some((p) => p[0] > REST_LOOK.lx) && targets.some((p) => p[0] < REST_LOOK.lx)).toBe(true);
    // and a drift is a quick jump (done in under 0.2 s), with no look back to rest in between
    const c = faceCur(b, t + 200);
    expect(Math.abs(c[0] - b.lx.to)).toBeLessThan(0.002);
  });

  it("blinks every 3-6 s, one square dip to dashes about two frames long", () => {
    const b = freshFace(0, seq(0));
    faceStep(b, b.nextBl + 1, null, seq(1, 1, 1, 1, 1));
    const t0 = b.blT;
    expect(b.nextBl - t0).toBeGreaterThanOrEqual(BLINK.minMs);
    expect(b.nextBl - t0).toBeLessThanOrEqual(BLINK.maxMs);
    expect(blinkClosed(b, t0 - 1)).toBe(0);
    expect(blinkClosed(b, t0)).toBe(1);
    expect(blinkClosed(b, t0 + BLINK.ms - 1)).toBe(1);
    expect(blinkClosed(b, t0 + BLINK.ms)).toBe(0);
    expect(BLINK.ms).toBeLessThanOrEqual(40);
    // shut they are dashes: 12% as tall, as wide as before
    const [open] = pillEyes(REST_LOOK.lx, REST_LOOK.ly, REST_LOOK.tw);
    const [dash] = pillEyes(REST_LOOK.lx, REST_LOOK.ly, REST_LOOK.tw, openFactor(1));
    expect(Math.hypot(dash.c, dash.d)).toBeCloseTo(0.12 * Math.hypot(open.c, open.d), 6);
    expect(Math.hypot(dash.a, dash.b)).toBeCloseTo(Math.hypot(open.a, open.b), 9);
    expect(faceMoving(b, t0 + 10)).toBe(true);
    expect(faceMoving(b, t0 + BLINK.ms + 400)).toBe(false);
  });
  it("sleeps when nothing is moving and says when to wake", () => {
    const b = freshFace(0, seq(0.5));
    expect(faceMoving(b, 10)).toBe(false);
    expect(nextEventAt(b, 10)).toBe(Math.min(b.nextBl, b.nextGl));
    faceStep(b, 3600, aim(-10, 10, 48), seq(0.5));
    expect(faceMoving(b, 3601)).toBe(true);
    expect(faceMoving(b, 6000)).toBe(false);
  });
});

describe("a tap (touch)", () => {
  it("faces the screen, blinks, then goes back after 1.6 s", () => {
    const b = freshFace(0, seq(0.5));
    tapFace(b, 5000);
    expect(b.mode).toBe("script");
    expect(tv(b.lx, 5000 + 290)).toBeCloseTo(0, 9);
    expect(blinkClosed(b, 5160 + 10)).toBe(1);
    // held while busy: a hover doesn't move it
    faceStep(b, 5500, aim(30, 30, 48), seq(0.5));
    expect(b.mode).toBe("script");
    expect(nextEventAt(b, 5500)).toBe(6600);
    // after: back to rest
    faceStep(b, 6700, null, seq(0.5));
    expect(b.mode).toBe("rest");
    expect(tv(b.ly, 6700 + 370)).toBeCloseTo(REST_LOOK.ly, 9);
    expect(tv(b.lx, 6700)).toBeCloseTo(0, 1);
  });
});
