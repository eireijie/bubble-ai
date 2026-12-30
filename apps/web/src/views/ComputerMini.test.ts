import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api.ts";
import { useStore, type ComputerInfo } from "../store.ts";
import { ScreenThumb } from "../components/Screen.tsx";
import { ComputerPart } from "../components/AgentCards.tsx";
import { ComputerBar } from "../computer/ComputerBar.tsx";
import { ComputerScreen } from "../computer/ComputerScreen.tsx";
import { useFullView } from "../computer/fullView.ts";
import { liveOne } from "../computer/liveOne.ts";
import { ComputerMini } from "./ComputerMini.tsx";
import { elements, find, mount, words, type Mounted } from "./testHooks.ts";

// The chat's card for an agent's computer: which one is live, what a press on the picture does, and which computer it stays on.
vi.mock("react", async (original) => {
  const mocks = (await import("./testHooks.ts")).hookMocks(await original());
  return { ...mocks, useLayoutEffect: mocks.useEffect };
});
vi.mock("../api.ts", () => ({ api: vi.fn(), uploadFile: vi.fn(), getToken: () => "token", ApiError: class extends Error {} }));
vi.mock("../theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false, useAppearance: () => ({ resolvedMode: "dark" }) }));
vi.mock("../store.ts", async (original) => {
  const actual = await original<typeof import("../store.ts")>();
  return { ...actual, useStore: Object.assign((select: (s: ReturnType<typeof actual.useStore.getState>) => unknown) => select(actual.useStore.getState()), actual.useStore) };
});
vi.mock("../working.ts", async (original) => {
  const actual = await original<typeof import("../working.ts")>();
  return { ...actual, holdSessions: () => () => {}, useWorking: Object.assign((select: (s: unknown) => unknown) => select(actual.useWorking.getState()), actual.useWorking) };
});
vi.mock("../voice/live.ts", async (original) => {
  const actual = await original<typeof import("../voice/live.ts")>();
  return { ...actual, useLive: Object.assign((select: (s: unknown) => unknown) => select(actual.useLive.getState()), actual.useLive) };
});

/** What each card watching the page is told: scrolled into view or out of it. */
const watching: ((entries: { isIntersecting: boolean }[]) => void)[] = [];
const initial = useStore.getState();
const mounted: Mounted[] = [];
const keep = (m: Mounted) => (mounted.push(m), m);
const desk = (more: object = {}) => ({ id: "computer", name: "Desk", kind: "vm", transport: "vnc", config: {}, agents: ["atlas"], online: true, paused: false, controller: null, status: "ready", help: null, activity: { agentId: "atlas", text: "Checking prices", at: new Date().toISOString() }, ...more }) as unknown as ComputerInfo;
const computers = (list: ComputerInfo[]) => useStore.setState({ computers: list });

beforeEach(() => {
  vi.useFakeTimers();
  watching.length = 0;
  vi.mocked(api).mockReset().mockResolvedValue({});
  vi.stubGlobal("window", Object.assign(new EventTarget(), { matchMedia: () => ({ matches: false }) }));
  vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));
  vi.stubGlobal("Node", { DOCUMENT_POSITION_FOLLOWING: 4 });
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.stubGlobal("IntersectionObserver", class {
    constructor(on: (entries: { isIntersecting: boolean }[]) => void) {
      watching.push(on);
    }
    observe() {}
    disconnect() {}
  });
  useStore.setState({ connected: true, me: { user: { id: "me" }, role: "owner" } as never, agents: [{ id: "atlas", name: "Atlas", status: "busy", settings: {} }] as never, computers: [desk()] });
});
afterEach(() => {
  mounted.splice(0).forEach((m) => m.dispose());
  useStore.setState(initial, true);
  useFullView.setState({ open: null });
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const computer = () => useStore.getState().computers[0];

/** A card `at` that place down the page, run by hand; `bar()` is its bar as it is now. */
function card(at: number, request?: string) {
  const view = keep(mount(() => ComputerMini({ computer: computer(), agentId: "atlas", request })));
  view.tree.props.ref.current = { at, compareDocumentPosition: (other: { at: number }) => (other.at > at ? 4 : 2) };
  // React has its element before any effect runs; here it comes after
  liveOne.changed();
  view.render();
  const barProps = () => find(view.tree, (el) => el.type === ComputerBar)!.props as Parameters<typeof ComputerBar>[0];
  const bar = () => elements(keep(mount(() => ComputerBar(barProps()))).tree);
  const screen = () => find(view.tree, (el) => el.type === ComputerScreen);
  return { view, barProps, bar, screen };
}
/** Scroll them all into view, and let each settle. */
function inView(...cards: ReturnType<typeof card>[]) {
  watching.forEach((on) => on([{ isIntersecting: true }]));
  // twice: one card turning live is news to the others
  for (let n = 0; n < 2; n++) cards.forEach((c) => c.view.render());
}
const button = (nodes: any[], text: string) => nodes.find((n) => n.type === "button" && words(n).trim() === text);
const open = (c: ReturnType<typeof card>) => find(c.view.tree, (el) => el.props.className === "cc-open");

describe("a computer in a chat", () => {
  it("is live on one card at a time: the newest in view, over its still", () => {
    const [older, newer] = [card(1), card(2)];
    expect([older.screen(), newer.screen()]).toEqual([undefined, undefined]);
    inView(older, newer);
    expect(older.screen()).toBeUndefined();
    expect(newer.screen()).toBeTruthy();
    for (const c of [older, newer]) expect(find(c.view.tree, (el) => el.type === ScreenThumb)).toBeTruthy();
    // unseen until there's a picture, so it never flashes black
    const live = () => find(newer.view.tree, (el) => el.props.className === "cc-live")!.props.style;
    expect(live()).toEqual({ visibility: "hidden" });
    newer.screen()!.props.viewer.onPicture("live");
    newer.view.render();
    expect(live()).toEqual({ visibility: "visible" });
  });

  it("is a still while the agent isn't using the computer", () => {
    computers([desk({ activity: null })]);
    useStore.setState({ agents: [{ id: "atlas", name: "Atlas", status: "online", settings: {} }] as never });
    const c = card(1);
    inView(c);
    expect(c.screen()).toBeUndefined();
    expect(find(c.view.tree, (el) => el.type === ScreenThumb)).toBeTruthy();
  });

  it("opens full when the picture is pressed without control, and sends the computer nothing", () => {
    const c = card(1);
    open(c)!.props.onClick();
    expect(useFullView.getState().open).toMatchObject({ computerId: "computer", agentId: "atlas" });
    expect(api).not.toHaveBeenCalled();
  });

  it("leaves a press to the picture while you have control, and that card is the live one", () => {
    computers([desk({ controller: { kind: "user", id: "me", since: "now" }, activity: null })]);
    const c = card(1);
    // out of view, it has nothing to show it for
    expect(c.screen()).toBeUndefined();
    inView(c);
    expect(open(c)).toBeUndefined();
    expect(c.screen()).toBeTruthy();
  });

  it("goes live when you press Point on a still, and starts pointing once the picture is there", () => {
    computers([desk({ activity: null })]);
    const c = card(1);
    expect(c.barProps().onPoint).toBeTypeOf("function");
    c.barProps().onPoint!();
    c.view.render();
    expect(c.screen()).toBeTruthy();
    expect(c.screen()!.props.viewer.pointing).toBe(false);
    c.screen()!.props.viewer.onPicture("live");
    c.view.render();
    expect(c.screen()!.props.viewer.pointing).toBe(true);
  });

  it("takes control for the card pressed, ahead of a newer one that's live", () => {
    const [older, newer] = [card(1), card(2)];
    inView(older, newer);
    vi.mocked(api).mockImplementation(async () => {
      computers([desk({ controller: { kind: "user", id: "me", since: "now" } })]);
      return {};
    });
    button(older.bar(), "Take control")!.props.onClick();
    for (let n = 0; n < 2; n++) [older, newer].forEach((c) => c.view.render());
    expect(older.screen()).toBeTruthy();
    expect(newer.screen()).toBeUndefined();
  });

  it("is only the bar when the computer is off, with Turn it on", () => {
    computers([desk({ status: "stopped", activity: null })]);
    const c = card(1);
    expect(find(c.view.tree, (el) => el.props.className === "cc-screen")).toBeUndefined();
    expect(c.barProps().alone).toBe(true);
    expect(button(c.bar(), "Turn it on")).toBeTruthy();
  });

  it("stays on the computer it was made for while its agent moves on", () => {
    computers([desk(), desk({ id: "other", name: "Other" })]);
    let now = "computer";
    const part = keep(mount(() => ComputerPart({ computerId: now, agentId: "atlas" })));
    now = "other";
    part.render();
    expect(part.tree.type).toBe(ComputerMini);
    expect(part.tree.props.computer.id).toBe("computer");
  });

  it("shows no other screen in place of one that went with its agent", () => {
    computers([desk({ screens: ["bex"], agents: ["bex"] })]);
    useStore.setState({ agents: [] });
    const part = keep(mount(() => ComputerPart({ computerId: "computer", agentId: "atlas", agentName: "Atlas" })));
    expect(part.tree.type).toBe("p");
    expect(words(part.tree)).toBe("(Atlas's screen is gone)");
  });
});
