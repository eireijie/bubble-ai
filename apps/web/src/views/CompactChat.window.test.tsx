/** The small chat as a window: links that leave it, calls, its keys, the switcher and the call line. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CompanionCall } from "../desktop.ts";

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
const world = vi.hoisted(() => ({ state: {} as any, signal: null as any, open: false, drafts: { replies: [], busy: false, errors: 0 } }));
vi.mock("../store.ts", () => ({
  useStore: Object.assign((select: (s: any) => any) => select(world.state), { getState: () => world.state }),
  useNames: () => ({ agent: (id: string) => world.state.agents.find((a: any) => a.id === id) }),
}));
vi.mock("../api.ts", () => ({ api: vi.fn() }));
vi.mock("../companion.ts", async (original) => ({ ...(await original<typeof import("../companion.ts")>()), useCompanionSignal: () => world.signal }));
vi.mock("../components/ui.tsx", () => ({ Loader: () => null, cx: (...a: any[]) => a.filter(Boolean).join(" ") }));
vi.mock("../components/Bubble.tsx", () => ({ Bubble: () => null }));
vi.mock("./ChannelView.tsx", () => ({ ChannelView: () => null, chatHandoff: () => world.drafts, draftsOut: () => world.drafts, subscribeDrafts: () => () => {} }));
vi.mock("./compact.css", () => ({}));

const { AgentSwitcher, CallStrip, CompactChat, menuStep } = await import("./CompactChat.tsx");
const { ChannelView } = await import("./ChannelView.tsx");

const agents = [{ id: "ada", name: "Ada", handle: "ada", settings: {} }, { id: "bob", name: "Bob", handle: "bob", settings: {} }];
const chat = (patch: object = {}) => ({ view: "chat" as const, channelId: "dm-ada", threadId: null, ...patch });
const call = (patch: Partial<CompanionCall> = {}): CompanionCall => ({ agentId: "ada", channelId: "dm-ada", phase: "listening", level: 0, line: "", muted: false, startedAt: 0, ...patch });

let bridge: any;
let companion: any;
let replaced: string[];
let listeners: { type: string; fn: (e: any) => void; capture: boolean }[];

function run() {
  for (const { n, fn, deps } of h.effects.splice(0)) {
    const before = h.slots[n] as { deps?: unknown[]; cleanup?: () => void } | undefined;
    if (before && deps && before.deps?.length === deps.length && deps.every((d, i) => Object.is(d, before.deps![i]))) continue;
    before?.cleanup?.();
    h.slots[n] = { deps, cleanup: fn() };
  }
}
const mount = <T,>(component: () => T) => {
  h.i = 0;
  h.effects = [];
  const tree = component();
  run();
  return tree as any;
};
let route: any;
const render = () => mount(() => CompactChat({ route }));
function find(node: any, match: (n: any) => boolean): any {
  if (!node || typeof node !== "object") return null;
  if (match(node)) return node;
  return [node.props?.children].flat(Infinity).map((c) => find(c, match)).find(Boolean) ?? null;
}
const text = (node: any): string => (node == null || typeof node === "boolean" ? "" : typeof node !== "object" ? String(node) : [node.props?.children].flat(Infinity).map(text).join(""));
const shownRoute = (tree: any) => find(tree, (n) => n.type === ChannelView)?.props.route;

/** a key, through the window's listeners as the browser would call them: capture first, then bubbling unless stopped */
function key(k: string, over: object = {}, handled?: (e: any) => void) {
  const e: any = { key: k, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, isComposing: false, target: null, defaultPrevented: false, stopped: false, ...over };
  e.preventDefault = () => { e.defaultPrevented = true; };
  e.stopPropagation = () => { e.stopped = true; };
  for (const l of listeners.filter((l) => l.type === "keydown" && l.capture)) l.fn(e);
  if (!e.stopped) handled?.(e);
  if (!e.stopped) for (const l of listeners.filter((l) => l.type === "keydown" && !l.capture)) l.fn(e);
  return e;
}
const later = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  h.slots = [];
  world.signal = null;
  world.open = false;
  world.state = { channels: [{ id: "dm-ada", kind: "dm", name: "dm:u1:ada" }, { id: "team", kind: "channel", name: "marketing" }], agents, me: { prefs: {} } };
  replaced = [];
  listeners = [];
  bridge = { take: vi.fn(async () => null), onPending: () => () => {}, identify: vi.fn(), pin: vi.fn(async () => true), expand: vi.fn(), openRoute: vi.fn(), call: vi.fn(), close: vi.fn() };
  companion = { talk: vi.fn(), command: vi.fn() };
  vi.stubGlobal("window", {
    wispDesktop: { chatWindow: bridge, companion },
    addEventListener: (type: string, fn: any, capture?: boolean) => listeners.push({ type, fn, capture: !!capture }),
    removeEventListener: (type: string, fn: any) => { listeners = listeners.filter((l) => l.type !== type || l.fn !== fn); },
    dispatchEvent: () => true,
  });
  vi.stubGlobal("location", { hash: "#/c/dm-ada", replace: (u: string) => replaced.push(u) });
  vi.stubGlobal("document", { title: "", querySelector: () => (world.open ? {} : null), activeElement: null });
  route = chat();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("an address this window doesn't show", () => {
  it("opens in the main window, and this goes straight back to its chat", () => {
    render();
    (location as any).hash = "#/agents/ada";
    route = { view: "agents", agentId: "ada" };
    const tree = render();
    expect(bridge.openRoute).toHaveBeenCalledWith("#/agents/ada");
    expect(replaced).toEqual(["#/c/dm-ada"]);
    // the chat stays put meanwhile, and it isn't sent twice
    expect(shownRoute(tree)).toEqual(chat());
    render();
    expect(bridge.openRoute).toHaveBeenCalledOnce();
    expect(find(render(), (n) => n.type === "span" && /main window/.test(text(n)))).toBeNull();
  });

  it("shows another chat here, as before", () => {
    render();
    route = chat({ channelId: "team" });
    expect(shownRoute(render())).toEqual(chat({ channelId: "team" }));
    expect(bridge.openRoute).not.toHaveBeenCalled();
    expect(replaced).toEqual([]);
  });

  it("has the main window start a call or a screen, and shows the chat without it", () => {
    for (const patch of [{ call: true }, { call: true, screen: true }]) {
      h.slots = [];
      replaced = [];
      bridge.call.mockClear();
      route = chat(patch);
      const tree = render();
      expect(bridge.call).toHaveBeenCalledExactlyOnceWith("dm-ada");
      expect(companion.talk).not.toHaveBeenCalled();
      expect(replaced).toEqual(["#/c/dm-ada"]);
      expect(shownRoute(tree)).toEqual(chat());
    }
  });

  it("asks for a team's call by its chat, and in older apps opens the chat in the main window", () => {
    route = chat({ channelId: "team", call: true });
    render();
    expect(bridge.call).toHaveBeenCalledWith("team");
    h.slots = [];
    bridge.call = undefined;
    route = chat({ call: true });
    render();
    expect(bridge.expand).toHaveBeenCalledWith("#/c/dm-ada");
  });
});

describe("a call with this chat", () => {
  const strip = () => find(render(), (n) => n.type === CallStrip);
  it("shows its line, only for this chat's call", () => {
    expect(strip()).toBeNull();
    world.signal = { call: call({ channelId: "team" }) };
    expect(strip()).toBeNull();
    world.signal = { call: call() };
    expect(strip().props.call).toEqual(call());
  });

  it("says what it's doing, for how long, and mutes and ends", async () => {
    vi.setSystemTime(65_000);
    const line = () => mount(() => CallStrip({ call: call({ startedAt: 0, line: "Reading prices", phase: "working" }) }));
    const tree = line();
    expect(text(tree)).toContain("Reading prices");
    expect(text(tree)).toContain("01:05");
    await vi.advanceTimersByTimeAsync(2000);
    expect(text(line())).toContain("01:07");
    find(tree, (n) => n.props?.["aria-label"] === "Mute").props.onClick();
    find(tree, (n) => n.props?.["aria-label"] === "End call").props.onClick();
    expect(companion.command.mock.calls).toEqual([["mute"], ["end"]]);
  });

  it("shows no time while it connects, and Unmute while muted", () => {
    const tree = mount(() => CallStrip({ call: call({ startedAt: null, phase: "connecting", muted: true }) }));
    expect(text(tree)).toContain("Connecting");
    expect(text(tree)).not.toMatch(/\d\d:\d\d/);
    expect(find(tree, (n) => n.props?.["aria-label"] === "Unmute").props["aria-pressed"]).toBe(true);
  });
});

describe("Escape", () => {
  it("closes the window", async () => {
    render();
    key("Escape");
    expect(bridge.close).not.toHaveBeenCalled();
    await later();
    expect(bridge.close).toHaveBeenCalledOnce();
  });

  it("leaves it when pinned", async () => {
    render();
    await bridge.pin(true);
    const pin = () => find(render(), (n) => n.props?.["aria-label"] === "Keep on top");
    pin().props.onClick();
    await later();
    render();
    key("Escape");
    await later();
    expect(bridge.close).not.toHaveBeenCalled();
    expect(find(render(), (n) => n.props?.["aria-label"] === "Stop keeping on top").props["aria-pressed"]).toBe(true);
  });

  it("leaves it when something on the page used the key", async () => {
    render();
    // the composer, cancelling a reply
    key("Escape", {}, (e) => e.preventDefault());
    // a menu, a picture or a list of choices that closes without saying so
    world.open = true;
    key("Escape", {}, () => (world.open = false));
    // one that keeps the key to itself
    key("Escape", {}, (e) => e.stopPropagation());
    await later();
    expect(bridge.close).not.toHaveBeenCalled();
  });
});

describe("Command and Return", () => {
  const box = (value: string) => ({ value, classList: { contains: (c: string) => c === "composer-text" }, closest: () => ({}) });

  it("opens the chat in the main window", () => {
    render();
    expect(key("Enter", { metaKey: true }).defaultPrevented).toBe(true);
    expect(key("Enter", { ctrlKey: true, target: box("typed") }).defaultPrevented).toBe(true);
    expect(bridge.expand).toHaveBeenCalledTimes(2);
    expect(bridge.expand).toHaveBeenLastCalledWith("#/c/dm-ada", { replies: [] });
  });

  it("sends instead when that's how this person sends and there's something typed", () => {
    world.state.me = { prefs: { sendWith: "mod-enter" } };
    render();
    expect(key("Enter", { metaKey: true, target: box("Add them") }).defaultPrevented).toBe(false);
    expect(bridge.expand).not.toHaveBeenCalled();
    // a file "Ask Bubble" was chosen for, with no words
    const wrap = { querySelector: (s: string) => (s.includes(".asked-file") ? {} : null) };
    expect(key("Enter", { metaKey: true, target: { ...box(""), closest: () => wrap } }).defaultPrevented).toBe(false);
    expect(bridge.expand).not.toHaveBeenCalled();
    key("Enter", { metaKey: true, target: box("   ") });
    expect(bridge.expand).toHaveBeenCalledOnce();
  });

  it("goes to an agent's screen you have control of, which is where you're typing", () => {
    render();
    const event = key("Enter", { metaKey: true, target: { classList: { contains: () => false }, closest: (s: string) => (s.includes("[data-control]") ? {} : null) } });
    expect(event.defaultPrevented).toBe(false);
    expect(bridge.expand).not.toHaveBeenCalled();
  });

  it("leaves other fields, plain Return and open menus alone", () => {
    render();
    key("Enter", { metaKey: true, target: { classList: { contains: () => false }, closest: () => ({}) } });
    key("Enter");
    key("Enter", { metaKey: true, shiftKey: true });
    key("Enter", { metaKey: true, isComposing: true });
    world.open = true;
    key("Enter", { metaKey: true });
    expect(bridge.expand).not.toHaveBeenCalled();
  });
});

describe("the switcher", () => {
  const onPick = vi.fn();
  let focused: string[];
  const rows = () => ["ada", "bob"].map((id) => ({ id, getAttribute: () => String(id === "ada"), focus: () => focused.push(id), contains: () => false }));
  const draw = (current: string | null = "ada") => mount(() => AgentSwitcher({ agents: agents as any, current, name: "Ada", onPick }));
  const who = (tree: any) => find(tree, (n) => n.props?.className === "compact-who");
  const items = (tree: any) => [find(tree, (n) => n.props?.role === "menu")?.props.children].flat().filter(Boolean);

  beforeEach(() => {
    onPick.mockReset();
    focused = [];
  });

  it("opens from the name, with a tick on the current one", () => {
    let tree = draw();
    expect(who(tree).props["aria-expanded"]).toBe(false);
    expect(items(tree)).toEqual([]);
    who(tree).props.onClick();
    tree = draw();
    expect(who(tree).props["aria-expanded"]).toBe(true);
    expect(items(tree).map((i: any) => i.props["aria-checked"])).toEqual([true, false]);
    expect(items(tree).map((i: any) => text(i))).toEqual(["Ada", "Bob"]);
  });

  it("picks another agent, and only closes on the current one", () => {
    who(draw()).props.onClick();
    items(draw())[1].props.onClick();
    expect(onPick).toHaveBeenCalledExactlyOnceWith("bob");
    expect(items(draw())).toEqual([]);
    who(draw()).props.onClick();
    items(draw())[0].props.onClick();
    expect(onPick).toHaveBeenCalledOnce();
  });

  it("moves with the arrows, and Escape closes it without reaching the window", () => {
    who(draw()).props.onClick();
    const list = rows();
    // what the open menu is, to its own effect
    const open = draw();
    find(open, (n) => n.props?.role === "menu").ref.current = { querySelectorAll: () => list, contains: () => false };
    h.slots.find((s) => s?.cleanup)?.cleanup();
    h.slots.forEach((s) => { if (s?.deps) delete s.deps; });
    draw();
    expect(focused).toEqual(["ada"]);
    (document as any).activeElement = list[0];
    expect(key("ArrowDown").defaultPrevented).toBe(true);
    expect(focused).toEqual(["ada", "bob"]);
    const esc = key("Escape");
    expect(esc.defaultPrevented && esc.stopped).toBe(true);
    expect(items(draw())).toEqual([]);
  });

  it("goes round a list with the arrows, Home and End", () => {
    expect([menuStep("ArrowDown", -1, 4), menuStep("ArrowDown", 3, 4), menuStep("ArrowUp", 0, 4), menuStep("ArrowUp", -1, 4), menuStep("Home", 2, 4), menuStep("End", 0, 4)]).toEqual([0, 0, 3, 3, 0, 3]);
    expect([menuStep("a", 0, 4), menuStep("ArrowDown", 0, 0)]).toEqual([null, null]);
  });
});
