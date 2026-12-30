import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api.ts";
import { LiveScreen } from "../components/Screen.tsx";
import { useStore, type ComputerInfo } from "../store.ts";
import { find, mount, words, type Mounted } from "../views/testHooks.ts";
import { useLive } from "./live.ts";
import { WorkBar, WorkPage } from "./WorkPage.tsx";

// Working together on the shared computer: the window is this agent's own screen, so control is of that one.
vi.mock("react", async (original) => (await import("../views/testHooks.ts")).hookMocks(await original()));
vi.mock("../theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false, useAppearance: () => ({ resolvedMode: "light" }) }));
vi.mock("../api.ts", () => ({ api: vi.fn(async () => ({})), getToken: () => "token" }));
vi.mock("../store.ts", async (original) => {
  const real = await original<typeof import("../store.ts")>();
  return { ...real, useStore: Object.assign((select: (s: ReturnType<typeof real.useStore.getState>) => unknown) => select(real.useStore.getState()), real.useStore) };
});
const call = vi.hoisted(() => ({ agentId: "atlas", channelId: "chat", mention: false }));
/** the Mac app's sharing, where the desktop app has it */
const desktop = vi.hoisted(() => ({ live: undefined as undefined | Record<string, unknown> }));
vi.mock("./CallScreen.tsx", () => ({ CallTrouble: () => null, CallTyping: () => null, useCallNow: () => ({ call, facts: {}, state: {}, controls: null, ask: null }) }));
vi.mock("./live.ts", () => {
  const state = { call, place: "own", mac: { state: "off" } };
  return { startCall: vi.fn(), endCall: vi.fn(), useLive: Object.assign((select: (s: typeof state) => unknown) => select(state), { getState: () => state, setState: vi.fn() }) };
});
vi.mock("./macWork.ts", () => ({ macBridge: () => null, liveBridge: () => desktop.live, goToMac: vi.fn(), leaveMac: vi.fn() }));
vi.mock("./barLook.ts", () => ({ barLook: () => ({}) }));
vi.mock("./ask.tsx", () => ({ AskPill: () => null }));

const initial = useStore.getState();
const mounted: Mounted[] = [];
beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(api).mockClear();
  vi.stubGlobal("window", new EventTarget());
});
afterEach(() => {
  mounted.splice(0).forEach((m) => m.dispose());
  useStore.setState(initial, true);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** The agent's window on the call's other page, with `controller` in control of its computer. */
function window_(controller: unknown) {
  useStore.setState({
    me: { user: { id: "me" }, role: "owner" } as never,
    agents: [{ id: "atlas", name: "Atlas", computerId: "desk", settings: {} }] as never,
    computers: [{ id: "desk", name: "Desk", kind: "vm", transport: "vnc", config: {}, agents: ["atlas", "bex"], screens: ["atlas", "bex"], online: true, paused: false, status: "ready", help: null, activity: null, controller } as unknown as ComputerInfo],
  });
  const page = mount(() => WorkPage({ who: call as never, name: "Atlas" }));
  const el = find(page.tree, (e) => e.type?.name === "OwnWindow")!;
  const window = mount(() => el.type(el.props));
  mounted.push(page, window);
  return window;
}
const holding = (screen?: string, id = "me") => ({ kind: "user", id, since: "now", ...(screen ? { screen } : {}) });
const button = (w: Mounted, label: string) => find(w.tree, (el) => el.props.onClick && words(el).trim() === label);
const screenOf = (w: Mounted) => find(w.tree, (el) => el.type === LiveScreen)!.props;
const control = () => vi.mocked(api).mock.calls.filter(([, path]) => path.endsWith("/control")).map(([, , body]) => body);

describe("working together on the shared computer", () => {
  it("offers Take control while you hold another agent's screen, and takes this one", () => {
    const w = window_(holding("bex"));
    expect(button(w, "Hand back")).toBeUndefined();
    expect(screenOf(w).control).toBe(false);
    expect(button(w, "Take control")!.props.disabled).toBe(false);
    button(w, "Take control")!.props.onClick();
    expect(control()).toEqual([{ take: true, agent: "atlas" }]);
  });

  it("hands this screen back, and tells the server now and then that you're still on it", () => {
    const w = window_(holding("atlas"));
    expect(screenOf(w).control).toBe(true);
    screenOf(w).onActivity();
    screenOf(w).onActivity();
    // still using it, which never takes back what was handed back or ran out
    expect(control()).toEqual([{ take: true, agent: "atlas", still: true }]);
    vi.advanceTimersByTime(16_000);
    screenOf(w).onActivity();
    expect(control()).toHaveLength(2);
    button(w, "Hand back")!.props.onClick();
    expect(control().at(-1)).toEqual({ take: false, agent: "atlas" });
  });

  it("gives back only this screen when you leave, and only when it was taken here", async () => {
    // (more on when a view gives it back: computer/control.test.ts)
    const w = window_(null);
    button(w, "Take control")!.props.onClick();
    await vi.advanceTimersByTimeAsync(0);
    const has = (screen: string) => useStore.setState((s) => ({ computers: s.computers.map((c) => ({ ...c, controller: holding(screen) }) as never) }));
    has("atlas");
    mounted.splice(0).forEach((m) => m.dispose());
    await vi.advanceTimersByTimeAsync(1000);
    expect(control()).toEqual([{ take: true, agent: "atlas" }, { take: false, agent: "atlas", left: true, note: "The computer is yours again." }]);
    // yours from your phone, say: closing a page here leaves it
    vi.mocked(api).mockClear();
    window_(holding("atlas"));
    mounted.splice(0).forEach((m) => m.dispose());
    await vi.advanceTimersByTimeAsync(1000);
    expect(control()).toEqual([]);
    vi.mocked(api).mockClear();
    window_(holding("bex"));
    mounted.splice(0).forEach((m) => m.dispose());
    expect(control()).toEqual([]);
  });

  it("leaves it to whoever else has control", () => {
    expect(button(window_(holding("bex", "sam")), "Take control")!.props.disabled).toBe(true);
  });
});

describe("this Mac, from the screen you watch it on", () => {
  const bridge = (status: object) => ({ status: vi.fn(async () => status), start: vi.fn(async () => ({ id: 1 })), stop: vi.fn(async () => {}) });
  /** The page's bar, once the Mac app has said whether it can share. */
  async function bar(live: ReturnType<typeof bridge> | undefined, sharing: object | null = null) {
    desktop.live = live;
    (useLive.getState() as { sharing?: object | null }).sharing = sharing;
    useStore.setState({ me: { user: { id: "me" }, role: "owner" } as never, agents: [{ id: "atlas", name: "Atlas", settings: {} }] as never, computers: [] });
    const page = mount(() => WorkPage({ who: call as never, name: "Atlas" }));
    mounted.push(page);
    await vi.advanceTimersByTimeAsync(0);
    page.render();
    return { page, props: () => find(page.tree, (e) => e.type === WorkBar)!.props };
  }
  afterEach(() => {
    desktop.live = undefined;
    (useLive.getState() as { sharing?: object | null }).sharing = null;
  });

  it("isn't offered as working where the Mac app can't, and says why", async () => {
    const w = await bar(bridge({ ok: false, why: "Not on Windows yet" }));
    expect(w.props().places.map((p: { key: string; why?: string }) => [p.key, p.why])).toEqual([["own", undefined], ["mac", "Not on Windows yet"]]);
    expect(w.props().place).toBe("own");
  });

  it("starts a live session, with a call, when picked", async () => {
    const live = bridge({ ok: true });
    const w = await bar(live);
    w.props().onPlace("mac");
    expect(live.start).toHaveBeenCalledExactlyOnceWith({ agentId: "atlas", agentName: "Atlas", channelId: "chat", mention: false, voice: true });
  });

  it("is where it works while this Mac is shared with it, and picking its own computer stops that", async () => {
    const live = bridge({ ok: true });
    const w = await bar(live, { agentId: "atlas", channelId: "chat", mode: "watch", surface: { kind: "none" }, paused: false });
    expect(w.props().place).toBe("mac");
    w.props().onPlace("own");
    expect(live.stop).toHaveBeenCalledOnce();
    expect(live.start).not.toHaveBeenCalled();
  });
});
