import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Approval, Computer } from "@bubble-ai/core";
import { defaultAppearance } from "@bubble-ai/core/src/appearance.ts";
import { Ghost } from "../src/components/Ghost.tsx";
import { agentMood } from "../src/ghostMood.ts";
import { activitySnapshot, subscribeActivity } from "../src/ghostActivity.ts";
import { Bubble } from "../src/components/Bubble.tsx";
import { loopState, mountBubble, type BubbleOpts } from "../src/components/bubbleLoop.ts";

const motion = vi.hoisted(() => ({ reduced: false }));
vi.mock("../src/theme.ts", () => ({ useMotionReduced: () => motion.reduced, motionReduced: () => motion.reduced }));
afterEach(() => { motion.reduced = false; vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("work moods", () => {
  const agent = { id: "agent", computerId: "computer", status: "busy" as const, settings: { runIn: "computer" as const } };
  const computer = { id: "computer", kind: "vm", status: "error" } as Computer;
  const pending = { id: "approval", agentId: agent.id, status: "pending" } as Approval;

  it("shows the current work, request, or computer failure and clears resolved signals", () => {
    expect(agentMood(agent, {}, [])).toBe("working");
    expect(agentMood(agent, {}, [computer])).toBe("error");
    expect(agentMood(agent, { approval: pending }, [computer])).toBe("waiting");
    expect(agentMood(agent, { approval: { ...pending, status: "approved" } }, [{ ...computer, status: "ready" }])).toBe("working");
    expect(agentMood({ ...agent, status: "online" }, {}, [])).toBe("awake");
  });

  it("marks offline and paused agents as away and ignores other agents' signals", () => {
    expect(agentMood({ ...agent, status: "offline" }, { approval: pending }, [computer])).toBe("away");
    expect(agentMood(agent, { approval: pending }, [{ ...computer, paused: true }])).toBe("away");
    expect(agentMood({ ...agent, id: "other", computerId: null }, { approval: pending }, [computer])).toBe("working");
  });

  it("only looks troubled when a broken computer blocks the agent's work", () => {
    // its AI tool runs on the device: it keeps chatting while the (shared) computer is broken
    expect(agentMood({ ...agent, settings: {} }, {}, [computer])).toBe("working");
    expect(agentMood({ ...agent, status: "online", settings: { runIn: "device" } }, {}, [computer])).toBe("awake");
    // its AI tool runs inside that VM: nothing works until it starts
    expect(agentMood({ ...agent, status: "online" }, {}, [computer])).toBe("error");
  });
});

describe("shared page activity", () => {
  it("dozes after three minutes, wakes on input, and cleans up after the last ghost", () => {
    vi.useFakeTimers();
    const page = new EventTarget();
    vi.stubGlobal("window", page);
    const first = vi.fn(), second = vi.fn();
    const stopFirst = subscribeActivity(first), stopSecond = subscribeActivity(second);
    try {
      expect(vi.getTimerCount()).toBe(1);
      vi.advanceTimersByTime(170_000);
      page.dispatchEvent(new Event("pointermove"));
      expect(first).not.toHaveBeenCalled();
      vi.advanceTimersByTime(179_999);
      expect(activitySnapshot()).toBe("active");
      vi.advanceTimersByTime(1);
      expect(activitySnapshot()).toBe("idle");
      expect(first).toHaveBeenCalledTimes(1);
      stopFirst();
      page.dispatchEvent(new Event("keydown"));
      expect(activitySnapshot()).toBe("waking");
      vi.advanceTimersByTime(600);
      expect(activitySnapshot()).toBe("active");
      expect(second).toHaveBeenCalledTimes(3);
      vi.advanceTimersByTime(179_400);
      expect(activitySnapshot()).toBe("idle");
      page.dispatchEvent(new Event("pointerdown"));
      expect(activitySnapshot()).toBe("waking");
    } finally {
      stopFirst();
      stopSecond();
    }
    expect(vi.getTimerCount()).toBe(0);
    expect(activitySnapshot()).toBe("active");
  });
});

describe("still bubbles", () => {
  const look = { ...defaultAppearance("ghost"), bubble: "egg" as const };
  it.each([false, true])("has no motion with reduced motion=%s (or animate off)", (reduced) => {
    motion.reduced = reduced;
    const html = renderToStaticMarkup(createElement(Ghost, { look, size: 80, mood: "working", interactive: true, animate: !reduced && false }));
    expect(html).not.toContain("bub-move");
    expect(renderToStaticMarkup(createElement(Ghost, { look, size: 80, mood: "working", animate: true })).includes("bub-move")).toBe(!reduced);
  });
});

describe("bubbles (2026-11-25)", () => {
  const render = (props: Partial<Parameters<typeof Ghost>[0]> = {}) => renderToStaticMarkup(createElement(Ghost, { look: { ...defaultAppearance("pip"), color: "#6cc4ff", color2: undefined }, size: 40, ...props }));
  it("draws an old saved look as a Round bubble in its own colour", () => {
    const html = render();
    expect(html).toContain("bub-round");
    expect(html).toContain("--bub-c:#6cc4ff");
    // two eyes drawn on its surface (the rest of the paths are the looks' ink, empty until it works)
    expect(html.match(/<path class="bub-e /g)?.length).toBe(2);
  });
  it("draws each of the six shapes, and a shape that is gone as round", () => {
    expect(render({ look: { ...defaultAppearance("pip"), bubble: "double" } as never })).toContain("bub-round");
    for (const shape of ["round", "squircle", "egg", "drop", "blob", "capsule"] as const) expect(render({ look: { ...defaultAppearance("pip"), bubble: shape } })).toContain(`bub-${shape}`);
  });
  it("shows its mood: working bobs, needs you gets the orange dot, asleep is greyed", () => {
    expect(render({ mood: "working" })).toContain("bub-work");
    expect(render({ mood: "waiting" })).toContain("bub-need");
    expect(render({ mood: "asleep" })).toContain("bub-sleep");
    expect(render({ mood: "error" })).toContain("bub-error");
  });
  it("can't be reached: grey, sad and completely still, whatever was asked of it", () => {
    const html = render({ mood: "away", interactive: true, ambient: true, seq: "a|c" });
    expect(html).toContain("bub-away");
    expect(html).toContain("--bub-c:#8a8a8a");
    expect(html).not.toContain("bub-move");
    // an idle one keeps its colour and moves
    expect(render()).not.toContain("bub-away");
    expect(render()).toContain("bub-move");
  });
  it("has two eyes and no mouth", () => {
    const html = render();
    expect(html.match(/bub-e bub-e[12]/g)).toHaveLength(2);
    expect(html).not.toMatch(/mouth/);
  });
  it("is hidden from screen readers with an empty label", () => {
    expect(render({ label: "" })).toContain('aria-hidden="true"');
    expect(render({ label: "Pip" })).toContain('aria-label="Pip"');
  });
});

describe("onboarding shares the app's bubble", async () => {
  const { OnboardingGhost } = await import("../src/components/onboarding/OnboardingGhost.tsx");
  it("draws the same bubble, violet, and bobs while it works", () => {
    const html = renderToStaticMarkup(createElement(OnboardingGhost, { size: 140 }));
    expect(html).toContain('class="bub ');
    expect(html).toContain("--bub-c:#a59bff");
    expect(renderToStaticMarkup(createElement(OnboardingGhost, { size: 140, working: true }))).toContain("bub-work");
  });
});

describe("one loop for every bubble (2026-11-30)", () => {
  const look = { ...defaultAppearance("nova"), bubble: "round" as const };
  const html = (size: number, mood?: "awake" | "working") => renderToStaticMarkup(createElement(Bubble, { look, seed: "nova", size, mood }));

  it("marks bubbles that move, small or big, and none with reduced motion", () => {
    expect(html(40)).toContain("bub-move");
    expect(html(40)).not.toContain("bub-big");
    expect(html(132)).toContain("bub-big");
    motion.reduced = true;
    expect(html(40)).not.toContain("bub-move");
  });

  it("keeps a big calm one ready to follow the pointer", () => {
    // a hero that isn't chasing is the calm kind (it rests while nobody is there)
    const calm = renderToStaticMarkup(createElement(Bubble, { look, seed: "nova", size: 116, hero: true }));
    expect(calm).toContain("bub-big");
    expect(calm).toContain("bub-move");
  });

  function fakeNode() {
    const props = new Map<string, string>();
    let writes = 0;
    const node = {
      style: { setProperty: (k: string, v: string) => (writes++, props.set(k, v)) },
      classList: { contains: () => false, toggle: () => {} },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 40, height: 40 }),
      setAttribute: (k: string, v: string) => (writes++, props.set(k, v)),
      getAttribute: (k: string) => props.get(k) ?? null,
      isConnected: true,
    };
    return { node, props, writes: () => writes };
  }
  function fakeBubble() {
    const root = fakeNode();
    const body = fakeNode();
    const eyes = [fakeNode(), fakeNode()];
    const glass = fakeNode();
    const rim = fakeNode();
    const dots = fakeNode();
    const dot = [fakeNode(), fakeNode(), fakeNode(), fakeNode(), fakeNode(), fakeNode()];
    const el = {
      ...root.node,
      querySelector: (q: string) => (q.endsWith(".bub-w") ? body.node : q.endsWith(".bub-dots") ? dots.node : null),
      querySelectorAll: (q: string) => (q.endsWith(".bub-e") ? eyes.map((e) => e.node) : q.endsWith(".bub-f") ? [glass.node] : q.endsWith(".bub-r") ? [rim.node] : q.endsWith(".bub-dot") ? dot.map((d) => d.node) : []),
    };
    const all = () => [root, body, ...eyes, glass, rim, dots, ...dot].reduce((n, x) => n + x.writes(), 0);
    return { el: el as unknown as HTMLElement, root, body, eyes, glass, rim, dots, all };
  }
  const opts = (o: Partial<BubbleOpts> = {}): BubbleOpts => ({ size: 40, big: false, photo: false, bodyRoll: true, shape: "round", eyes: "open", moving: true, follow: true, interactive: true, seq: null, working: false, talking: false, ...o });
  function page() {
    const frames: FrameRequestCallback[] = [];
    const doc = { hidden: false, get visibilityState() { return this.hidden ? "hidden" : "visible"; }, addEventListener: () => {} };
    vi.stubGlobal("document", doc);
    vi.stubGlobal("window", { addEventListener: () => {} });
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb));
    return { frames, doc };
  }

  it("paints a small bubble once, in the rest pose, then sleeps: a resting face has nothing to wake for", () => {
    vi.useFakeTimers();
    const { frames } = page();
    const b = fakeBubble();
    const h = mountBubble(b.el, opts());
    // facing up and to the right: both eyes are drawn
    expect(b.eyes[0].props.get("d")).toMatch(/^M[\d.]+ [\d.]+L/);
    expect(b.eyes[1].props.get("d")).toMatch(/^M[\d.]+ [\d.]+L/);
    expect(b.glass.props.get("--bub-gx")).not.toBe("50.0%");
    // on the glass and the rim themselves: on the bubble, all that's in it would be styled again every frame
    expect(b.rim.props.get("--bub-ry")).toMatch(/deg$/);
    expect([...b.root.props.keys()].filter((k) => k.startsWith("--"))).toEqual([]);
    // nothing is waiting: no timer for a glance or a blink, as the reference app's resting bubbles have none
    expect(vi.getTimerCount()).toBe(0);
    // painting it again writes nothing: every style is unchanged
    const before = b.all();
    h.update(opts({ interactive: false }));
    // that frame finds it settled: nothing written, and the loop sleeps on a timer
    while (frames.length) frames.shift()!(performance.now() + 16);
    expect(b.all()).toBe(before);
    expect(loopState().running).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    h.unmount();
    expect(loopState().bubbles).toBe(0);
  });

  it.each(["sad", "sleepy"] as const)("finishes changing its face before it rests again: no trace of the %s one, or of the surprise of waking", (face) => {
    const { frames } = page();
    vi.useFakeTimers({ toFake: ["performance"] });
    const plain = fakeBubble();
    mountBubble(plain.el, opts({ size: 116 })).unmount();
    const b = fakeBubble();
    const h = mountBubble(b.el, opts({ size: 116, moving: false, face }));
    expect(b.eyes[0].props.get("d")).not.toBe(plain.eyes[0].props.get("d"));
    h.update(opts({ size: 116 }));
    for (let i = 0; i < 60 && frames.length; i++) {
      vi.advanceTimersByTime(90);
      frames.shift()!(performance.now());
    }
    expect(loopState().running).toBe(false);
    expect(b.eyes[0].props.get("d")).toBe(plain.eyes[0].props.get("d"));
    h.unmount();
  });

  it("runs while a bubble is moving, and stops while the page is hidden", () => {
    const { frames, doc } = page();
    const b = fakeBubble();
    // talking on a call: it nods every frame, so the loop keeps running
    const h = mountBubble(b.el, opts({ big: true, size: 128, talking: true }));
    expect(frames).toHaveLength(1);
    frames.shift()!(performance.now() + 16);
    expect(frames).toHaveLength(1);
    doc.hidden = true;
    frames.shift()!(performance.now() + 32);
    expect(frames).toHaveLength(0);
    h.unmount();
  });

  it("shows the end of its look for a bubble working with no sequence of its own: the body is the middle dot, the face is gone", () => {
    page();
    const b = fakeBubble();
    const h = mountBubble(b.el, opts({ working: true, work: "thinking" }));
    expect(b.dots.props.get("opacity")).toBe("1");
    expect(b.dots.props.get("visibility")).toBe("visible");
    expect(b.eyes[0].props.get("d")).toBe("");
    h.unmount();
  });

  it("a big bubble works too: thinking is the three dots, and searching keeps its eyes", () => {
    page();
    const b = fakeBubble();
    const h = mountBubble(b.el, opts({ working: true, work: "thinking", size: 132, big: true }));
    expect(b.dots.props.get("opacity")).toBe("1");
    expect(b.eyes[0].props.get("d")).toBe("");
    h.unmount();
    const s = fakeBubble();
    const looking = mountBubble(s.el, opts({ working: true, work: "searching", size: 132, big: true }));
    expect(s.dots.props.get("opacity")).toBe("0");
    for (const eye of s.eyes) expect(eye.props.get("d")).toMatch(/^M[\d.]+ [\d.]+L/);
    looking.unmount();
  });

  it("rests in the approved pose, still, with reduced motion", () => {
    const { frames } = page();
    const resting = fakeBubble();
    mountBubble(resting.el, opts()).unmount();
    while (frames.length) frames.shift();
    motion.reduced = true;
    const b = fakeBubble();
    const still = mountBubble(b.el, opts({ moving: false }));
    // the same rest pose a moving bubble starts in
    expect(b.eyes[0].props.get("d")).toBe(resting.eyes[0].props.get("d"));
    expect(b.eyes[0].props.get("d")).not.toContain("NaN");
    still.unmount();
    // working, it shows the end of its look, no morph: the dots side by side, still
    const w = fakeBubble();
    const h = mountBubble(w.el, opts({ moving: false, working: true, work: "thinking" }));
    expect(w.dots.props.get("opacity")).toBe("1");
    expect(w.dots.props.get("visibility")).toBe("visible");
    expect(frames).toHaveLength(0);
    h.unmount();
  });
});
