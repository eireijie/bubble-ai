import { beforeEach, describe, expect, it, vi } from "vitest";
import { AgentsCanUse } from "./DevicePage.tsx";
import type { NodeInfo } from "./deviceBits.tsx";

// no DOM here: the row is called as a function, with its state kept between calls
const hooks = vi.hoisted(() => ({ state: [] as unknown[], deps: [] as unknown[] }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (initial: unknown) => {
    if (!hooks.state.length) hooks.state.push(initial);
    return [hooks.state[0], (next: unknown) => (hooks.state[0] = next)];
  },
  useEffect: (run: () => void, deps: unknown[]) => {
    if (hooks.deps.length && deps[0] === hooks.deps[0]) return;
    hooks.deps = deps;
    run();
  },
}));
vi.mock("../theme.ts", () => ({ motionReduced: () => true, useMotionReduced: () => true }));

beforeEach(() => ((hooks.state = []), (hooks.deps = [])));

/** The desktop app's side: turning agents back on is a question the person can say no to. */
function app(says: "yes" | "no") {
  return vi.fn(async (paused: boolean) => (paused ? true : says === "no"));
}

function row(paused: boolean, setPaused: ReturnType<typeof app> | null, running: string[] = []) {
  let done: Promise<unknown> = Promise.resolve();
  const node = { id: "mac", paused, capabilities: { platform: "darwin" } } as unknown as NodeInfo;
  const el = AgentsCanUse({ node, running, setPaused, busy: false, run: (fn) => (done = fn()) }) as any;
  const toggle = el.props.end.props;
  return { sub: el.props.sub as string | undefined, on: toggle.on as boolean, disabled: toggle.disabled as boolean, press: async () => (toggle.onChange(!toggle.on), await done) };
}

describe("Agents can use this Mac, in the desktop app", () => {
  it("switches off at once and says new work waits", async () => {
    const set = app("yes");
    await row(false, set).press();
    expect(set).toHaveBeenCalledWith(true);
    expect(row(false, set)).toMatchObject({ on: false, sub: "New work waits until it's on" });
  });

  it("stays off, quietly, when the person says no to the app's question", async () => {
    const set = app("no");
    await row(true, set).press();
    expect(set).toHaveBeenCalledWith(false);
    expect(row(true, set)).toMatchObject({ on: false, disabled: false, sub: "New work waits until it's on" });
  });

  it("goes on when they say yes, before the device has reported it, and then follows the device", async () => {
    const set = app("yes");
    await row(true, set).press();
    expect(row(true, set)).toMatchObject({ on: true, sub: undefined });
    row(false, set);
    // paused again from the menu: the old answer is forgotten
    row(true, set);
    expect(row(true, set).on).toBe(false);
  });

  it("warns who stops while on, and elsewhere says where to change it", () => {
    expect(row(false, app("yes"), ["Scout", "Atlas"]).sub).toBe("Turning this off stops Scout, Atlas");
    expect(row(false, null)).toMatchObject({ disabled: true, sub: "Turn it off in Bubble AI's settings on that Mac" });
    hooks.state = [];
    hooks.deps = [];
    expect(row(true, null).sub).toBe("Turn it on in Bubble AI's settings on that Mac");
  });
});
