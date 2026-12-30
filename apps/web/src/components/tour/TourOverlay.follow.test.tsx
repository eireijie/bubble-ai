import { afterEach, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { stopsFor } from "../../tour.ts";
import { TourOverlay } from "./TourOverlay.tsx";

/** The running tour, landed on a stop, with its hooks worked by hand: there is no page to draw it on here. */
const hooks = vi.hoisted(() => ({ states: [] as unknown[], at: 0, effects: [] as { run: () => void | (() => void); deps: unknown[] }[] }));
vi.mock("react", () => ({
  useState: (first: unknown) => {
    const i = hooks.at++;
    if (i >= hooks.states.length) hooks.states.push(typeof first === "function" ? (first as () => unknown)() : first);
    return [hooks.states[i], (next: unknown) => { hooks.states[i] = typeof next === "function" ? (next as (v: unknown) => unknown)(hooks.states[i]) : next; }];
  },
  useRef: (current: unknown) => ({ current }),
  useCallback: (f: unknown) => f,
  useEffect: (run: () => void, deps: unknown[] = []) => { hooks.effects.push({ run, deps }); },
  useLayoutEffect: () => {},
}));
vi.mock("react-dom", () => ({ createPortal: (node: unknown) => node }));
vi.mock("../../router.ts", () => ({ useRoute: () => ({ view: "chat" }) }));
vi.mock("./tourRun.ts", () => ({ useTour: (select: (s: unknown) => unknown) => select({ run: { i: 0, end: false, homeChannel: "chat1", agentId: "agent1" } }) }));
vi.mock("../../store.ts", () => ({ useStore: (select: (s: unknown) => unknown) => select({ me: { role: "owner" }, agents: [], messages: {} }) }));
vi.mock("../../theme.ts", () => ({ useMotionReduced: () => true, motionReduced: () => true }));
vi.mock("../../features.ts", () => ({ useFeatures: () => ({}) }));
vi.mock("../Bubble.tsx", () => ({ Bubble: () => null }));
vi.mock("../ui.tsx", () => ({ cx: () => "" }));

afterEach(() => { hooks.states = []; hooks.effects = []; hooks.at = 0; vi.useRealTimers(); vi.unstubAllGlobals(); });

/** Something on the page. */
function thing(left: number, width: number) {
  return { isConnected: true, firstElementChild: null, closest: () => null, getBoundingClientRect: () => ({ left, top: 700, width, height: 48, right: left + width, bottom: 748 }) };
}

function landedOn(el: unknown) {
  const page = { found: [el] as unknown[] };
  vi.useFakeTimers();
  vi.stubGlobal("window", { innerWidth: 1280, innerHeight: 800, addEventListener: () => {}, removeEventListener: () => {} });
  vi.stubGlobal("document", { body: {}, querySelectorAll: () => page.found, addEventListener: () => {}, removeEventListener: () => {} });
  vi.stubGlobal("getComputedStyle", () => ({ display: "block", visibility: "visible" }));
  vi.stubGlobal("requestAnimationFrame", (f: () => void) => setTimeout(f, 16));
  vi.stubGlobal("cancelAnimationFrame", (id: ReturnType<typeof setTimeout>) => clearTimeout(id));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  hooks.states = [{ el, box: { left: 0, top: 0, width: 1, height: 1 }, fallback: false }, true];
  const running = TourOverlay() as unknown as ReactElement<object> & { type: (props: object) => unknown };
  running.type(running.props);
  const stop = stopsFor(false)[0];
  hooks.effects.find((e) => e.deps.includes(el) && e.deps.includes(true) && e.deps.length === 5 && (e.deps[2] as { id: string }).id === stop.id)!.run();
  return page;
}
const shown = () => hooks.states[0] as { el: unknown; box: { left: number; width: number } };

it("moves the ring to the new element when the page is drawn again under it", async () => {
  const before = thing(12, 740), after = thing(344, 912);
  const page = landedOn(before);
  // the window crossed the phone/desktop width: the old composer is gone and another stands where it belongs
  before.isConnected = false;
  page.found = [after];
  await vi.advanceTimersByTimeAsync(300);
  expect(shown().el).toBe(after);
});

it("waits a moment for the new element to be drawn, and gives up after about half a second", async () => {
  const before = thing(12, 740), after = thing(344, 912);
  const page = landedOn(before);
  before.isConnected = false;
  page.found = [];
  await vi.advanceTimersByTimeAsync(250 + 16 * 10);
  page.found = [after];
  await vi.advanceTimersByTimeAsync(32);
  expect(shown().el).toBe(after);
  expect(vi.getTimerCount()).toBe(0);
});

it("stops looking when nothing comes back", async () => {
  const before = thing(12, 740);
  const page = landedOn(before);
  before.isConnected = false;
  page.found = [];
  await vi.advanceTimersByTimeAsync(2000);
  expect(vi.getTimerCount()).toBe(0);
  expect(shown().el).toBe(before);
});
