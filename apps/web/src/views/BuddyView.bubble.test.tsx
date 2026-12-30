/** The floating bubble's page: how it sits, what it shows and what pressing it does, run with a small hook runner. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CompanionCall, CompanionSignal } from "../desktop.ts";
import type { BuddyNotice } from "../buddy.ts";

const h = vi.hoisted(() => ({ slots: [] as any[], i: 0, effects: [] as { n: number; fn: () => any; deps?: unknown[] }[] }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (initial: any) => {
    const n = h.i++;
    h.slots[n] ??= { value: typeof initial === "function" ? initial() : initial };
    return [h.slots[n].value, (next: any) => { h.slots[n].value = typeof next === "function" ? next(h.slots[n].value) : next; }];
  },
  useRef: (initial: any) => (h.slots[h.i++] ??= { current: initial }),
  useEffect: (fn: () => any, deps?: unknown[]) => { h.effects.push({ n: h.i++, fn, deps }); },
}));
const world = vi.hoisted(() => ({ state: {} as any, signal: null as any, events: null as ((e: any) => void) | null, api: vi.fn() }));
vi.mock("../store.ts", () => ({
  useStore: Object.assign((select: (s: any) => any) => select(world.state), { getState: () => world.state, setState: (patch: object) => Object.assign(world.state, patch) }),
}));
vi.mock("../api.ts", () => ({ api: world.api, getToken: () => "t", connectEvents: (on: (e: any) => void) => { world.events = on; return () => {}; } }));
vi.mock("../buddy.ts", () => ({ buddyNoticeWithRoot: async (e: any) => e.notice ?? null, unlessMuted: async (n: unknown) => n, completedTasks: () => [] }));
vi.mock("../companion.ts", () => ({ useCompanionSignal: () => world.signal }));
vi.mock("../theme.ts", () => ({ useMotionReduced: () => false, THEMES: [{ id: "mono" }], setMode: vi.fn(), setTheme: vi.fn(), setTextSize: vi.fn(), setReduceMotion: vi.fn() }));
vi.mock("../components/Bubble.tsx", () => ({ Bubble: () => null }));
vi.mock("../components/bubbleLoop.ts", () => ({ withoutReactions: vi.fn() }));
vi.mock("../components/ui.tsx", () => ({ agentVar: () => ({}), agentColor: () => "#74dba6" }));

// what the app gives the page; a test may take parts away, as older apps lack them
let settingsPush: (s: object) => void;
let pointer: (p: { x: number; y: number } | null) => void;
const buddy: any = {};
const companion = { talk: vi.fn() };
const fresh = () => ({
  settings: vi.fn(async () => ({ agentId: "scout" })),
  onSettings: (fn: typeof settingsPush) => { settingsPush = fn; return () => {}; },
  onPointer: (fn: typeof pointer) => { pointer = fn; return () => {}; },
  ignoreMouse: vi.fn(), expand: vi.fn(), drag: vi.fn(), open: vi.fn(), menu: vi.fn(), chat: vi.fn(), ready: vi.fn(), onToward: vi.fn(() => () => {}), drop: vi.fn(),
});
Object.assign(buddy, fresh());
vi.stubGlobal("window", { wispDesktop: { buddy, companion }, addEventListener: () => {}, removeEventListener: () => {} });
const { BuddyView } = await import("./BuddyView.tsx");
const { Bubble } = await import("../components/Bubble.tsx");
const { withoutReactions } = await import("../components/bubbleLoop.ts");
const { LOOK } = await import("../companionLook.ts");

const agent = (id: string, name: string) => ({ id, name, handle: id, status: "online", settings: {} });
const signal = (patch: Partial<CompanionSignal> = {}): CompanionSignal => ({ watching: false, acting: false, recording: false, paused: false, call: null, ...patch });
const call = (agentId: string, phase: CompanionCall["phase"], level = 0): CompanionCall => ({ agentId, channelId: "c", phase, level, line: "", muted: false, startedAt: 1 });
/** the element under the pointer: the bubble, the message, or nothing */
const under = (selector: string | null) => ({ closest: (s: string) => (selector && (s === selector || s === "[data-buddy-hit]") ? {} : null) });

let at: ReturnType<typeof under>;
function run() {
  for (const { n, fn, deps } of h.effects.splice(0)) {
    const before = h.slots[n] as { deps?: unknown[]; cleanup?: () => void } | undefined;
    if (before && deps && before.deps?.length === deps.length && deps.every((d, i) => Object.is(d, before.deps![i]))) continue;
    before?.cleanup?.();
    h.slots[n] = { deps, cleanup: fn() };
  }
}
/** render and run what changed, then once more for what the effects set */
function render(): any {
  for (let i = 0; i < 2; i++) {
    h.i = 0;
    h.effects = [];
    BuddyView();
    run();
  }
  h.i = 0;
  h.effects = [];
  const tree = BuddyView();
  run();
  return tree;
}
function find(node: any, match: (n: any) => boolean): any {
  if (!node || typeof node !== "object") return null;
  if (match(node)) return node;
  return [node.props?.children].flat(Infinity).map((c) => find(c, match)).find(Boolean) ?? null;
}
const face = (tree = render()) => find(tree, (n) => n.props?.className === "buddy-face");
const bubble = (tree = render()) => find(tree, (n) => n.type === Bubble);
const card = (tree = render()) => find(tree, (n) => n.props?.className === "buddy-card");
const text = (node: any): string => (node == null || typeof node === "boolean" ? "" : typeof node !== "object" ? String(node) : [node.props?.children].flat(Infinity).map(text).join(""));
const button = (label: string) => find(card(), (n) => n.type === "button" && text(n).trim() === label);
const press = (over: object = {}) => ({ button: 0, screenX: 100, screenY: 100, pointerId: 1, ctrlKey: false, currentTarget: { setPointerCapture: vi.fn() }, ...over });
const click = () => {
  const e = { preventDefault: vi.fn(), stopPropagation: vi.fn() };
  face().props.onClickCapture(e);
  if (!e.preventDefault.mock.calls.length) face().props.onClick();
  return e;
};
const pointerOn = (selector: string | null) => { at = under(selector); pointer({ x: 1, y: 1 }); };
const notify = async (notice: Partial<BuddyNotice>) => {
  world.events!({ type: "test", notice: { id: `n${Math.random()}`, agentId: "penny", text: "Prices are in", mood: "done", route: "#/c/dm-penny", ...notice } });
  await vi.advanceTimersByTimeAsync(0);
};

beforeEach(async () => {
  vi.useFakeTimers();
  h.slots = [];
  world.signal = null;
  world.events = null;
  world.api.mockReset().mockResolvedValue([]);
  world.state = {
    agents: [agent("scout", "Scout"), agent("penny", "Penny")], approvals: {}, computers: [], live: {}, channels: [], connected: true, me: { user: { id: "u" } },
    load: vi.fn(async () => {}), handle: vi.fn(), setConnected: vi.fn(), refreshChannels: vi.fn(async () => {}),
  };
  for (const key of Object.keys(buddy)) delete buddy[key];
  Object.assign(buddy, fresh());
  companion.talk.mockReset();
  vi.mocked(withoutReactions).mockClear();
  at = under(null);
  vi.stubGlobal("window", { wispDesktop: { buddy, companion }, addEventListener: () => {}, removeEventListener: () => {} });
  vi.stubGlobal("document", { documentElement: { classList: { add() {}, remove() {} }, addEventListener() {}, removeEventListener() {} }, elementFromPoint: () => at, activeElement: null });
  vi.stubGlobal("localStorage", { getItem: () => null });
  render();
  // connected: the store is up and events are heard
  world.state.connected = true;
  await vi.advanceTimersByTimeAsync(0);
  world.state.connected = true;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the floating bubble's page", () => {
  it("says it knows this layout, once, and plays no chat's reactions", () => {
    render();
    expect(buddy.ready).toHaveBeenCalledOnce();
    expect(withoutReactions).toHaveBeenCalledOnce();
  });

  it("sits where the app says, at its size; older apps mean 56 px at the bottom right", () => {
    const stage = () => render().props;
    expect(stage()).toMatchObject({ "data-side": "right", "data-grow": "up", style: { "--s": "56px" } });
    expect(bubble().props.size).toBe(56);
    settingsPush({ agentId: "penny", size: 72, side: "left", grow: "down" });
    expect(stage()).toMatchObject({ "data-side": "left", "data-grow": "down", style: { "--s": "72px" } });
    expect(bubble().props.size).toBe(72);
    expect(face().props["aria-label"]).toBe("Penny");
  });

  it("asks for its chat on a click while it needs you, and leaves it to the app otherwise", () => {
    click();
    expect(buddy.chat).toHaveBeenLastCalledWith(false);
    world.state.approvals = { a: { id: "a", agentId: "penny", status: "pending" } };
    click();
    expect(buddy.chat).toHaveBeenLastCalledWith(false);
    world.state.approvals = { a: { id: "a", agentId: "scout", status: "pending" } };
    click();
    expect(buddy.chat).toHaveBeenLastCalledWith(true);
  });

  it("opens where it asked, when that isn't its own chat: the newest question first", () => {
    world.state.channels = [{ id: "dm-scout", kind: "dm", name: "dm:u:scout" }, { id: "team", kind: "channel", joined: true, name: "shop" }, { id: "closed", kind: "channel", joined: false, name: "other" }];
    const ask = (id: string, channelId: string, threadId: string | null, createdAt: string) => ({ id, agentId: "scout", status: "pending", channelId, threadId, createdAt });
    world.state.approvals = { old: ask("old", "dm-scout", null, "2026-12-01"), other: { ...ask("other", "closed", null, "2026-12-09"), agentId: "penny" }, a: ask("a", "team", null, "2026-12-02") };
    click();
    expect(buddy.open).toHaveBeenLastCalledWith("#/c/team");
    world.state.approvals = { a: ask("a", "dm-scout", "t1", "2026-12-02") };
    click();
    expect(buddy.open).toHaveBeenLastCalledWith("#/c/dm-scout/t/t1");
    expect(buddy.chat).not.toHaveBeenCalled();
    // in its own chat, or somewhere they can't open: its chat
    for (const channelId of ["dm-scout", "closed"]) {
      world.state.approvals = { a: ask("a", channelId, null, "2026-12-02") };
      click();
      expect(buddy.chat).toHaveBeenLastCalledWith(true);
    }
    expect(buddy.open).toHaveBeenCalledTimes(2);
  });

  it("tells the app of a click, and opens the menu on a right-click", () => {
    click();
    expect(buddy.chat).toHaveBeenCalledOnce();
    const e = { preventDefault: vi.fn() };
    face().props.onContextMenu(e);
    expect(e.preventDefault).toHaveBeenCalled();
    expect(buddy.menu).toHaveBeenCalledOnce();
  });

  it("does what a click did before in older apps", () => {
    delete buddy.chat;
    click();
    expect(buddy.menu).toHaveBeenCalledOnce();
    delete buddy.menu;
    world.state.channels = [{ id: "dm-scout", kind: "dm", name: "dm:u:scout" }];
    click();
    expect(buddy.open).toHaveBeenCalledWith("#/c/dm-scout");
  });

  it("talks when held still for 450 ms, and the click after it doesn't count", async () => {
    face().props.onPointerDown(press());
    await vi.advanceTimersByTimeAsync(449);
    expect(companion.talk).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(companion.talk).toHaveBeenCalledWith({ agentId: "scout" });
    // moving after that doesn't drag it
    face().props.onPointerMove(press({ screenX: 200 }));
    expect(buddy.drag).not.toHaveBeenCalledWith("move");
    face().props.onPointerUp(press());
    expect(buddy.drag).toHaveBeenLastCalledWith("end", false);
    expect(click().preventDefault).toHaveBeenCalled();
    expect(buddy.chat).not.toHaveBeenCalled();
    // the next click counts again
    click();
    expect(buddy.chat).toHaveBeenCalledOnce();
  });

  it("drags instead when it moves, and hides no clip while it does", async () => {
    settingsPush({ agentId: "scout", tuck: true });
    expect(render().props["data-clip"]).toBe("right");
    face().props.onPointerDown(press());
    face().props.onPointerMove(press({ screenX: 110 }));
    expect(render().props["data-clip"]).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1000);
    expect(companion.talk).not.toHaveBeenCalled();
    expect(buddy.drag).toHaveBeenCalledWith("move");
    face().props.onPointerUp(press());
    expect(buddy.drag).toHaveBeenLastCalledWith("end", false);
    expect(click().preventDefault).toHaveBeenCalled();
    expect(render().props["data-clip"]).toBe("right");
  });

  it("holds nothing on a right press or a Control-click, and lets go early on a quick click", async () => {
    face().props.onPointerDown(press({ button: 2 }));
    face().props.onPointerDown(press({ ctrlKey: true }));
    face().props.onPointerUp(press());
    face().props.onPointerDown(press());
    await vi.advanceTimersByTimeAsync(100);
    face().props.onPointerUp(press());
    await vi.advanceTimersByTimeAsync(1000);
    expect(companion.talk).not.toHaveBeenCalled();
  });

  it("is the call's agent during a call, hearing and speaking with its level", () => {
    world.signal = signal({ call: call("penny", "speaking", 0.4) });
    expect(face().props["aria-label"]).toBe("Penny, speaking");
    expect(bubble().props).toMatchObject({ ring: "speak", level: 0.4, talking: true, face: "neutral", pose: LOOK.front });
    world.signal = signal({ call: call("penny", "listening", 0.2) });
    expect(bubble().props).toMatchObject({ ring: "hear", face: "calm", pose: LOOK.up, talking: false });
  });

  it("shows what's going on", () => {
    world.state.approvals = { a: { id: "a", agentId: "scout", status: "pending" } };
    expect(bubble().props).toMatchObject({ dot: "need", face: "surprised" });
    world.state.approvals = {};
    world.signal = signal({ acting: true });
    expect(bubble().props).toMatchObject({ ring: "act", dot: null });
    world.signal = null;
    world.state.live = { r: { runId: "r", agentId: "scout", last: null, text: "" } };
    expect(bubble().props.mood).toBe("thinking");
    world.state.live = { r: { runId: "r", agentId: "scout", last: { name: "Read" }, text: "" } };
    expect(bubble().props).toMatchObject({ dot: "else", mood: "awake" });
    world.state.connected = false;
    expect(bubble().props).toMatchObject({ mood: "away", ring: null, dot: null });
    expect(face().props["aria-label"]).toBe("Scout, offline");
  });

  it("looks toward the pointer while this computer is watched", () => {
    world.signal = signal({ watching: true });
    expect(bubble().props.pose).toEqual(LOOK.left);
    buddy.onToward.mock.calls[0][0]([1, 0]);
    expect(bubble().props.pose).toEqual(LOOK.right);
  });

  it("is see-through only while nothing is going on", () => {
    settingsPush({ agentId: "scout", opacity: 0.5 });
    expect(face().props.style.opacity).toBe(0.5);
    pointerOn(".buddy-face");
    expect(face().props.style.opacity).toBe(1);
    expect(bubble().props.follow).toBe(true);
    pointerOn(null);
    expect(face().props.style.opacity).toBe(0.5);
    expect(bubble().props.follow).toBe(false);
    world.signal = signal({ watching: true });
    expect(face().props.style.opacity).toBe(1);
  });

  it("tucks away after 8 s unused, looking back into the screen, and comes back under the pointer", async () => {
    settingsPush({ agentId: "scout", tuck: true, side: "right" });
    render();
    await vi.advanceTimersByTimeAsync(7999);
    expect(face().props["data-tucked"]).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(face().props["data-tucked"]).toBe("true");
    // 14 px from the edge and 40% of the bubble past it
    expect(parseFloat(face().props.style["--tuck"])).toBeCloseTo(14 + 0.4 * 56, 6);
    expect(bubble().props.pose).toEqual(LOOK.left);
    pointerOn(".buddy-face");
    expect(face().props["data-tucked"]).toBeUndefined();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(face().props["data-tucked"]).toBeUndefined();
    pointerOn(null);
    render();
    await vi.advanceTimersByTimeAsync(8000);
    expect(face().props["data-tucked"]).toBe("true");
    // anything going on brings it back at once
    world.signal = signal({ watching: true });
    expect(face().props["data-tucked"]).toBeUndefined();
  });

  it("keeps the microphone and the pause sign apart, tucked on the right too, where the pause sign changes sides", async () => {
    world.signal = signal({ paused: true, listening: true });
    settingsPush({ agentId: "scout", tuck: true, side: "right" });
    expect(bubble().props).toMatchObject({ dot: "pause", mic: "left" });
    await vi.advanceTimersByTimeAsync(8000);
    expect(face().props["data-tucked"]).toBe("true");
    expect(bubble().props).toMatchObject({ dot: "pause", mic: "top" });
  });

  it("tucks on the left side looking right, stays tucked paused, and never tucks unasked", async () => {
    render();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(face().props["data-tucked"]).toBeUndefined();
    settingsPush({ agentId: "scout", tuck: true, side: "left", size: 40 });
    world.signal = signal({ paused: true });
    render();
    await vi.advanceTimersByTimeAsync(8000);
    expect(face().props["data-tucked"]).toBe("true");
    expect(parseFloat(face().props.style["--tuck"])).toBeCloseTo(-30, 6);
    expect(bubble().props).toMatchObject({ pose: LOOK.right, dot: "pause" });
  });

  it("shows a message with one way to open it, and Call", async () => {
    await notify({});
    expect(card().props["aria-label"]).toBe("Penny says");
    expect(text(card())).toContain("Prices are in");
    expect(buddy.expand).toHaveBeenLastCalledWith(true);
    expect(button("Review")).toBeNull();
    button("Open chat").props.onClick();
    await vi.advanceTimersByTimeAsync(0);
    expect(buddy.open).toHaveBeenCalledWith("#/c/dm-penny");
    expect(card()).toBeNull();
    expect(buddy.expand).toHaveBeenLastCalledWith(false);
  });

  it("shows no message over the small chat in use, not even later, and hides the one it had", async () => {
    await notify({ id: "m1" });
    expect(card()).not.toBeNull();
    settingsPush({ agentId: "scout", room: false });
    expect(card()).toBeNull();
    await notify({ id: "m2", text: "Read in the chat" });
    await vi.advanceTimersByTimeAsync(8000);
    settingsPush({ agentId: "scout", room: true });
    expect(card()).toBeNull();
  });

  it("asks to review what waits for a yes, and calls whoever said it", async () => {
    await notify({ mood: "waiting", text: "Send the order?" });
    expect(button("Open chat")).toBeNull();
    expect(button("Review")).toBeTruthy();
    button("Call").props.onClick();
    expect(companion.talk).toHaveBeenCalledWith({ agentId: "penny" });
    expect(card()).toBeNull();
  });

  it("starts the call the old way in apps that can't talk from here", async () => {
    await notify({});
    vi.stubGlobal("window", { wispDesktop: { buddy }, addEventListener: () => {}, removeEventListener: () => {} });
    world.api.mockResolvedValueOnce({ id: "dm-penny" });
    button("Call").props.onClick();
    await vi.advanceTimersByTimeAsync(0);
    expect(world.api).toHaveBeenLastCalledWith("POST", "/api/dm/penny");
    expect(buddy.open).toHaveBeenCalledWith("#/c/dm-penny/call");
  });

  it("takes the message away after 8 s, unless the pointer is on it", async () => {
    await notify({});
    card().props.onMouseEnter();
    render();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(card()).toBeTruthy();
    card().props.onMouseLeave();
    render();
    await vi.advanceTimersByTimeAsync(8000);
    expect(card()).toBeNull();
  });
});
