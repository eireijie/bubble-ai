/** The floating computer window's page: when its bar shows, what it asks of the main window, and when it closes. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDesktopAgents } from "../desktop.ts";

const h = vi.hoisted(() => ({ at: "", i: 0, slots: new Map<string, any[]>(), effects: [] as { at: string; n: number; fn: () => any; deps?: unknown[] }[] }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (initial: any) => {
    const slots = h.slots.get(h.at)!;
    const n = h.i++;
    slots[n] ??= { value: typeof initial === "function" ? initial() : initial };
    return [slots[n].value, (next: any) => { slots[n].value = typeof next === "function" ? next(slots[n].value) : next; }];
  },
  useRef: (initial: any) => (h.slots.get(h.at)![h.i++] ??= { current: initial }),
  useMemo: (fn: () => unknown) => (h.slots.get(h.at)![h.i++] ??= { value: fn() }).value,
  useEffect: (fn: () => any, deps?: unknown[]) => { h.effects.push({ at: h.at, n: h.i++, fn, deps }); },
}));
const world = vi.hoisted(() => ({ state: {} as any, viewer: {} as any, options: null as any, say: null as any, shown: null as any, launch: null as any, startCall: null as any }));
vi.mock("../store.ts", () => ({ useStore: Object.assign((select: (s: any) => any) => select(world.state), { getState: () => world.state }) }));
vi.mock("../router.ts", async (original) => {
  const real = await original<typeof import("../router.ts")>();
  return { ...real, useRoute: () => real.parseRoute(location.hash) };
});
vi.mock("../computer/useViewer.tsx", () => ({
  useViewer: (o: any) => {
    world.options = o;
    return { host: o.host, computer: o.computer, agent: o.agent, say: world.say, ...world.viewer };
  },
}));
vi.mock("../computer/useControl.ts", () => ({ shownElsewhere: (...a: unknown[]) => world.shown(...a) }));
vi.mock("../computer/ComputerBar.tsx", () => ({ ComputerBar: () => null, BarNote: () => null, ViewerMenu: () => null }));
vi.mock("../computer/ComputerScreen.tsx", () => ({ ComputerScreen: () => null }));
vi.mock("../components/ui.tsx", () => ({ cx: (...a: any[]) => a.filter(Boolean).join(" ") }));
vi.mock("../desktopLaunch.ts", () => ({ launchChannel: (...a: unknown[]) => world.launch(...a), holdPicks: vi.fn() }));
vi.mock("../voice/live.ts", () => ({ startCall: (...a: unknown[]) => world.startCall(...a) }));
vi.mock("./floating-computer.css", () => ({}));

const { FloatingComputer } = await import("./FloatingComputer.tsx");
const { BarNote, ComputerBar, ViewerMenu } = await import("../computer/ComputerBar.tsx");
const { ComputerScreen } = await import("../computer/ComputerScreen.tsx");

let bridge: any;
let companion: any;
/** the app says the pointer came over the window, or left it */
let over: (yes: boolean) => void;
let buddy: any;
let heard: { on: string; type: string; fn: (e: any) => void }[];
const listen = (on: string) => ({
  addEventListener: (type: string, fn: (e: any) => void) => heard.push({ on, type, fn }),
  removeEventListener: (type: string, fn: (e: any) => void) => { heard = heard.filter((l) => l.on !== on || l.type !== type || l.fn !== fn); },
});
const fire = (on: string, type: string, event: object = {}) => heard.filter((l) => l.on === on && l.type === type).forEach((l) => l.fn(event));

function run() {
  for (const { at, n, fn, deps } of h.effects.splice(0)) {
    const slots = h.slots.get(at)!;
    const before = slots[n] as { deps?: unknown[]; cleanup?: () => void } | undefined;
    if (before && deps && before.deps?.length === deps.length && deps.every((d, i) => Object.is(d, before.deps![i]))) continue;
    before?.cleanup?.();
    slots[n] = { deps, cleanup: fn() };
  }
}
function mount(at: string, component: (props: any) => any, props: object = {}): any {
  if (!h.slots.has(at)) h.slots.set(at, []);
  h.at = at;
  h.i = 0;
  h.effects = [];
  const tree = component(props);
  run();
  return tree;
}
/** the page as drawn: the words, or the window itself */
function render() {
  const outer = mount("page", FloatingComputer as any);
  return mount(`${outer.type.name}:${outer.key}`, outer.type, outer.props);
}
function find(node: any, match: (n: any) => boolean): any {
  if (!node || typeof node !== "object") return null;
  if (match(node)) return node;
  return [node.props?.children].flat(Infinity).map((c) => find(c, match)).find(Boolean) ?? null;
}
const text = (node: any): string => (node == null || typeof node === "boolean" ? "" : typeof node !== "object" ? String(node) : [node.props?.children].flat(Infinity).map(text).join(""));
const bar = () => find(render(), (n) => n.type === ComputerBar);
const frame = () => find(render(), (n) => n.props?.["data-testid"] === "floating-computer").props.className as string;
const tick = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
/** shownElsewhere, answered when the test says */
const later = () => {
  let answer!: (v: boolean) => void;
  world.shown = vi.fn(() => new Promise<boolean>((r) => (answer = r)));
  return (v: boolean) => answer(v);
};
const quiet = () => ({ control: { mine: false, cutOff: false, went: false, by: null }, words: { title: "Checking prices", sub: "Scout's computer" }, moved: null, error: null, note: null, state: { shows: true }, picture: "live" });

beforeEach(() => {
  h.slots = new Map();
  heard = [];
  world.viewer = quiet();
  world.say = vi.fn();
  world.shown = vi.fn(async () => true);
  world.launch = vi.fn(async () => "dm-scout");
  world.startCall = vi.fn();
  world.state = {
    me: { role: "owner", user: { id: "u1" } },
    computers: [{ id: "c1", kind: "vm", agents: ["scout"], activity: null }],
    agents: [{ id: "scout", name: "Scout", handle: "scout", computerId: "c1", settings: {} }],
    lead: { lead: "scout" },
    connected: true,
    refreshComputers: vi.fn(async () => {}),
  };
  bridge = { floating: true, open: vi.fn(), close: vi.fn(), openRoute: vi.fn(), ask: vi.fn(async () => true), bar: vi.fn(), drag: vi.fn(), onPointer: (fn: (o: boolean) => void) => { over = fn; return () => {}; } };
  companion = { talk: vi.fn(), command: vi.fn() };
  buddy = { agents: vi.fn(), menu: () => {} };
  vi.stubGlobal("window", { wispDesktop: { platform: "darwin", computerWindow: bridge, companion, buddy }, ...listen("window") });
  vi.stubGlobal("document", { documentElement: listen("root"), ...listen("document") });
  vi.stubGlobal("location", { hash: "#/computers/c1/watch/scout" });
});
afterEach(() => vi.unstubAllGlobals());

describe("the floating computer", () => {
  it("shows that agent's screen with the small bar, and a press on the picture takes nothing", () => {
    const tree = render();
    expect(world.options).toMatchObject({ where: "float", computer: { id: "c1" }, agent: { id: "scout" }, askTo: "scout" });
    expect(find(tree, (n) => n.type === ComputerScreen).props.clickTakes).toBeUndefined();
    expect(find(tree, (n) => n.type === ComputerBar).props).toMatchObject({ size: "small", face: 24, noMore: true, float: { label: "Back to the chat", on: true }, full: { label: "Full screen" } });
    expect(find(tree, (n) => n.type === ViewerMenu)).toBeTruthy();
    find(tree, (n) => n.props?.["aria-label"] === "Close").props.onClick();
    expect(bridge.close).toHaveBeenCalledOnce();
  });

  it("is only the picture until the pointer or the keyboard is in it, and tells the app", () => {
    expect(frame()).toBe("fc");
    expect(bridge.bar).toHaveBeenLastCalledWith(false);
    over(true);
    expect(frame()).toBe("fc is-shown");
    expect(bridge.bar).toHaveBeenLastCalledWith(true);
    over(false);
    expect(frame()).toBe("fc");
    // a click's focus isn't the keyboard's
    fire("document", "focusin", { target: { matches: () => false } });
    expect(frame()).toBe("fc");
    fire("document", "focusin", { target: { matches: (s: string) => s === ":focus-visible" } });
    expect(frame()).toBe("fc is-shown");
    fire("document", "focusout", { relatedTarget: {} });
    expect(frame()).toBe("fc is-shown");
    fire("document", "focusout", { relatedTarget: null });
    expect(frame()).toBe("fc");
    expect(bridge.bar).toHaveBeenLastCalledWith(false);
  });

  it("keeps its bar while it has something to say, and always where the window isn't see-through", () => {
    const said: object[] = [
      { control: { ...quiet().control, mine: true } },
      { control: { ...quiet().control, cutOff: true } },
      { control: { ...quiet().control, went: true } },
      { control: { ...quiet().control, by: "Maya" } },
      { words: { title: "Sign in", sub: "Scout needs you", needs: true } },
      { moved: { name: "Studio", show: () => {} } },
      { error: "That didn't work" },
      { note: "Sent a.txt to its Desktop" },
      { state: { shows: false, text: "Scout's computer is off" } },
      { picture: "dropped" },
    ];
    for (const patch of said) {
      h.slots = new Map();
      world.viewer = { ...quiet(), ...patch };
      expect(frame(), JSON.stringify(patch)).toBe("fc is-shown");
    }
    h.slots = new Map();
    world.viewer = { ...quiet(), picture: "connecting" };
    expect(frame()).toBe("fc");
    h.slots = new Map();
    (window as any).wispDesktop.platform = "win32";
    expect(frame()).toBe("fc is-shown");
  });

  it("goes full screen in the main window, and closes only once that shows the computer, with control when it has it", async () => {
    world.viewer.control.mine = true;
    const answer = later();
    bar().props.full.onSelect();
    expect(bridge.openRoute).toHaveBeenCalledWith("#/computers/c1/full/scout");
    expect(world.shown).toHaveBeenCalledWith("c1", true);
    await tick();
    expect(bridge.close).not.toHaveBeenCalled();
    answer(true);
    await tick();
    expect(bridge.close).toHaveBeenCalledOnce();
    // never shown: it stays, and keeps control
    bridge.close.mockClear();
    const never = later();
    world.options.host.full({ computerId: "c1", agentId: "scout", panel: "files" });
    expect(bridge.openRoute).toHaveBeenLastCalledWith("#/computers/c1/full/scout/files");
    never(false);
    await tick();
    expect(bridge.close).not.toHaveBeenCalled();
  });

  it("goes back to the agent's chat in the main window, then closes", async () => {
    bar().props.float.onSelect();
    expect(bridge.close).not.toHaveBeenCalled();
    await tick();
    expect(world.launch).toHaveBeenCalledWith({ agentId: "scout", channelId: null });
    expect(bridge.openRoute).toHaveBeenCalledWith("#/c/dm-scout");
    expect(world.shown).not.toHaveBeenCalled();
    expect(bridge.close).toHaveBeenCalledOnce();
  });

  it("waits for the chat to show the computer before closing while you have control, so control goes along", async () => {
    world.viewer.control.mine = true;
    const answer = later();
    bar().props.float.onSelect();
    await tick();
    expect(world.shown).toHaveBeenCalledWith("c1", true);
    expect(bridge.close).not.toHaveBeenCalled();
    answer(true);
    await tick();
    expect(bridge.close).toHaveBeenCalledOnce();
    bridge.close.mockClear();
    const never = later();
    bar().props.float.onSelect();
    await tick();
    never(false);
    await tick();
    expect(bridge.close).not.toHaveBeenCalled();
    world.launch = vi.fn(async () => null);
    bar().props.float.onSelect();
    await tick();
    expect(world.say).toHaveBeenCalledWith("There's no chat to go back to yet.");
  });

  it("waits for a file on its way before closing, and stays when it didn't get there", () => {
    const close = () => find(render(), (n) => n.props?.["aria-label"] === "Close").props.onClick();
    world.viewer.sending = true;
    close();
    expect(bridge.close).not.toHaveBeenCalled();
    expect(find(render(), (n) => n.type === BarNote).props.viewer.note).toBe("Closes once it's sent");
    world.viewer = { ...quiet(), sending: false, error: "The computer went away" };
    render();
    expect(bridge.close).not.toHaveBeenCalled();
    // closed with ⌘W while another one goes: the page stays, then closes by itself
    world.viewer = { ...quiet(), sending: true };
    render();
    fire("window", "beforeunload");
    world.viewer = { ...quiet(), sending: false };
    render();
    expect(bridge.close).toHaveBeenCalledOnce();
  });

  it("makes room for teaching, which has a bar of its own in the main window", async () => {
    render();
    world.options.host.teach("c1", "scout");
    expect(bridge.openRoute).toHaveBeenCalledWith("#/computers/c1/teach/scout");
    expect(world.shown).toHaveBeenCalledWith("c1", false);
    await tick();
    expect(bridge.close).toHaveBeenCalledOnce();
  });

  it("leaves the screen's corner to the computer while you have control: the bar has … and Close, Hand back stays last", () => {
    world.viewer = { ...quiet(), control: { ...quiet().control, mine: true } };
    const tree = render();
    expect(find(tree, (n) => n.props?.className === "fc-corner")).toBeNull();
    expect(bar().props).toMatchObject({ few: true, noMore: false });
    bar().props.onClose();
    expect(bridge.close).toHaveBeenCalledOnce();
    world.viewer = quiet();
    expect(find(render(), (n) => n.props?.className === "fc-corner")).toBeTruthy();
    expect(bar().props).toMatchObject({ few: false, noMore: true, onClose: undefined });
  });

  it("asks the main window to call, and a small chat about what's pointed at", async () => {
    render();
    await world.options.host.call({ id: "scout" });
    expect(companion.talk).toHaveBeenCalledWith({ agentId: "scout" });
    expect(world.startCall).not.toHaveBeenCalled();
    expect(world.launch).not.toHaveBeenCalled();
    const picks = [{ pick: { id: "p" } }];
    await world.options.host.ask(picks, "scout", "why?");
    expect(bridge.ask).toHaveBeenCalledWith({ agentId: "scout", picks, text: "why?" });
    bridge.ask.mockResolvedValueOnce(false);
    await expect(world.options.host.ask(picks, "scout", "")).rejects.toThrow("Couldn't open the chat.");
    world.options.host.settings("scout");
    expect(bridge.openRoute).toHaveBeenLastCalledWith("#/agents/scout/computer");
  });

  it("is moved by pressing its bar's words, and keeps the bar while it moves", () => {
    const captured: { type: string; fn: (e?: unknown) => void }[] = [];
    let listening = captured;
    const words = {
      setPointerCapture: vi.fn(),
      addEventListener: (type: string, fn: () => void) => listening.push({ type, fn }),
      removeEventListener: (type: string, fn: () => void) => { listening = listening.filter((l) => l.type !== type || l.fn !== fn); },
    };
    const press = bar().props.onWords;
    press({ button: 2, currentTarget: words, pointerId: 1 });
    expect(bridge.drag).not.toHaveBeenCalled();
    press({ button: 0, currentTarget: words, pointerId: 1 });
    expect(words.setPointerCapture).toHaveBeenCalledWith(1);
    listening.find((l) => l.type === "pointermove")!.fn();
    over(false);
    expect(frame()).toBe("fc is-shown");
    listening.find((l) => l.type === "pointerup")!.fn();
    expect(bridge.drag.mock.calls).toEqual([["start"], ["move"], ["end"]]);
    expect(listening).toEqual([]);
    expect(frame()).toBe("fc");
  });

  it("says in a few words, with Close, that the computer was removed or that a guest can't watch", async () => {
    let looked!: () => void;
    world.state.computers = [];
    world.state.refreshComputers = vi.fn(() => new Promise<void>((r) => (looked = r)));
    // not here yet isn't gone
    expect(text(render())).not.toContain("removed");
    looked();
    await tick();
    const words = render();
    expect(text(words)).toContain("This computer was removed.");
    find(words, (n) => n.type === "button" && text(n) === "Close").props.onClick();
    expect(bridge.close).toHaveBeenCalledOnce();
    expect(bridge.bar).toHaveBeenCalledWith(true);

    // one that goes while it's watched
    h.slots = new Map();
    const c1 = { id: "c1", kind: "vm", agents: ["scout"], activity: null };
    world.state.computers = [c1];
    world.state.refreshComputers = vi.fn(async () => {});
    render();
    world.state.computers = [];
    expect(text(render())).toContain("This computer was removed.");

    // a shared computer never shows another screen for an agent that's gone
    h.slots = new Map();
    world.state.computers = [{ ...c1, screens: ["other"] }];
    world.state.agents = [];
    expect(text(render())).toContain("That agent was removed.");

    h.slots = new Map();
    world.state.me = { role: "guest", user: { id: "u2" } };
    world.state.refreshComputers = vi.fn();
    expect(text(render())).toContain("Guests can't watch computers.");
    expect(world.state.refreshComputers).not.toHaveBeenCalled();
  });
});

describe("what the app is told about each agent", () => {
  it("names an agent's computer only when it has a screen", () => {
    world.state.agents = [world.state.agents[0], { id: "mac", name: "Mira", handle: "mira", computerId: "c2", settings: {} }, { id: "none", name: "Nils", handle: "nils", computerId: null, settings: {} }];
    world.state.computers = [world.state.computers[0], { id: "c2", kind: "device" }];
    mount("app", () => (useDesktopAgents(), null));
    expect(buddy.agents.mock.calls[0][0].map((a: any) => [a.id, a.computerId])).toEqual([["scout", "c1"], ["mac", undefined], ["none", undefined]]);
  });
});
