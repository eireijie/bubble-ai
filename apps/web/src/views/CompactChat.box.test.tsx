/** The small chat opened as only the message box, beside what was pointed at; and Expand taking picks along. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { onItsWay, waitsByItself } from "../computer/filesOut.ts";

const h = vi.hoisted(() => ({ slots: [] as any[], i: 0, effects: [] as (() => any)[] }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useEffect: (fn: () => any) => { h.effects.push(fn); },
  useRef: (v: any) => (h.slots[h.i++] ??= { current: v }),
  useState: (v: any) => {
    const n = h.i++;
    h.slots[n] ??= { value: typeof v === "function" ? v() : v };
    return [h.slots[n].value, (next: any) => { h.slots[n].value = typeof next === "function" ? next(h.slots[n].value) : next; }];
  },
}));
const store = vi.hoisted(() => ({
  state: {
    channels: [{ id: "dm-ada", kind: "dm", name: "dm:u1:ada" }, { id: "dm-bob", kind: "dm", name: "dm:u1:bob" }],
    agents: [{ id: "ada", name: "Ada", handle: "ada", settings: {} }, { id: "bob", name: "Bob", handle: "bob", settings: {} }],
    lead: null,
    me: { prefs: {} },
  } as any,
}));
vi.mock("../store.ts", () => ({
  useStore: Object.assign((select: (s: any) => any) => select(store.state), { getState: () => store.state }),
  useNames: () => ({ agent: (id: string) => store.state.agents.find((a: any) => a.id === id) }),
}));
vi.mock("../api.ts", () => ({ api: vi.fn() }));
const going = vi.hoisted(() => ({ on: false }));
vi.mock("../leaving.ts", () => ({ isLeaving: () => going.on }));
vi.mock("../companion.ts", () => ({ callWords: () => "", useCompanionSignal: () => null }));
vi.mock("../components/ui.tsx", () => ({ Loader: () => null, cx: (...a: any[]) => a.filter(Boolean).join(" ") }));
vi.mock("../components/Bubble.tsx", () => ({ Bubble: () => null }));
const chatView = vi.hoisted(() => ({ handoff: {} as any, moveDraft: vi.fn((): string | null => null), shareDrafts: vi.fn(), handedDrafts: vi.fn(), listeners: new Set<() => void>() }));
vi.mock("./ChannelView.tsx", () => ({ ChannelView: () => null, chatHandoff: () => chatView.handoff, draftsOut: () => chatView.handoff, shareDrafts: chatView.shareDrafts, handedDrafts: chatView.handedDrafts, moveDraft: chatView.moveDraft, subscribeDrafts: (fn: () => void) => { chatView.listeners.add(fn); return () => void chatView.listeners.delete(fn); } }));
vi.mock("./MessageBox.tsx", () => ({ MessageBox: () => null }));
vi.mock("./compact.css", () => ({}));

const { AgentSwitcher, CompactChat } = await import("./CompactChat.tsx");
const { MessageBox } = await import("./MessageBox.tsx");
const { ChannelView } = await import("./ChannelView.tsx");
const { takeHeldPicks } = await import("../desktopLaunch.ts");

function find(node: any, match: (n: any) => boolean): any {
  if (!node || typeof node !== "object") return null;
  if (match(node)) return node;
  return [node.props?.children].flat(Infinity).map((c) => find(c, match)).find(Boolean) ?? null;
}
const flush = () => new Promise((r) => setTimeout(r, 0));
const thing = { pick: { id: "p1", n: 1, name: "Total", kind: "element", on: { kind: "mine" }, rect: { x: 0, y: 0, width: 1, height: 1 }, part: { x: 0, y: 0, width: 1, height: 1 }, sure: 1, at: "now" } } as any;

let bridge: any;
let listeners: { type: string; fn: (e: any) => void; capture: boolean }[];
let replaced: string[];
let pending: (() => void) | null;
let route: any = { view: "chat", channelId: "dm-ada", threadId: null };
const render = () => { h.i = 0; h.effects = []; return CompactChat({ route }) as any; };
const mount = () => { const tree = render(); h.effects.forEach((e) => e()); return tree; };
const box = (tree: any) => (tree.type === MessageBox ? tree.props : null);
function key(k: string, over: object = {}) {
  const e: any = { key: k, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, isComposing: false, target: null, defaultPrevented: false, ...over };
  e.preventDefault = () => { e.defaultPrevented = true; };
  e.stopPropagation = () => {};
  for (const l of [...listeners].sort((a, b) => Number(b.capture) - Number(a.capture))) if (l.type === "keydown") l.fn(e);
  return e;
}

beforeEach(() => {
  h.slots = [];
  chatView.handoff = { replies: [], busy: false, errors: 0 };
  chatView.moveDraft.mockClear();
  route = { view: "chat", channelId: "dm-ada", threadId: null };
  listeners = [];
  replaced = [];
  pending = null;
  bridge = { box: true, take: vi.fn(async () => null), onPending: (fn: () => void) => { pending = fn; return () => {}; }, identify: vi.fn(), pin: vi.fn(), expand: vi.fn(), close: vi.fn(), call: vi.fn(), unbox: vi.fn() };
  vi.stubGlobal("window", { wispDesktop: { chatWindow: bridge }, dispatchEvent: () => true, addEventListener: (type: string, fn: any, capture?: boolean) => listeners.push({ type, fn, capture: !!capture }), removeEventListener: () => {} });
  vi.stubGlobal("location", { hash: "#/c/dm-ada", replace: (u: string) => replaced.push(u) });
  vi.stubGlobal("document", { title: "", querySelector: () => null, activeElement: null });
});
afterEach(() => {
  takeHeldPicks("dm-ada");
  takeHeldPicks("dm-bob");
  vi.unstubAllGlobals();
});

describe("the small chat opened as only the message box", () => {
  it("shows the box for its chat, with the agent to choose in it", () => {
    const tree = mount();
    expect(box(tree)).toMatchObject({ chat: { channelId: "dm-ada", threadId: null }, agentId: "ada", name: "Ada" });
    const who = box(tree).who;
    expect([who.type, who.props.bubbleOnly, who.props.current]).toEqual([AgentSwitcher, true, "ada"]);
  });

  it("turns into the small chat once the message has gone", () => {
    box(mount()).onPosted();
    expect(bridge.unbox).toHaveBeenCalledOnce();
    const tree = mount();
    expect(tree.type).not.toBe(MessageBox);
    expect(find(tree, (n) => n.type === ChannelView)?.props.route).toEqual(route);
  });

  it("moves what's in it to another agent's chat when one is chosen", async () => {
    box(mount()).who.props.onPick("bob");
    await flush();
    expect(chatView.moveDraft).toHaveBeenCalledWith("dm-ada", "dm-bob");
    expect(replaced).toEqual(["#/c/dm-bob"]);
  });

  it("stays with its agent while a file for it is going up, and says so until it has", async () => {
    chatView.moveDraft.mockReturnValueOnce("Wait for the file to finish uploading.");
    chatView.handoff = { replies: [], busy: true, errors: 0 };
    chatView.listeners.clear();
    box(mount()).who.props.onPick("bob");
    await flush();
    expect(replaced).toEqual([]);
    expect(JSON.stringify(box(render()).problem)).toContain("Wait for the file to finish uploading.");
    chatView.handoff = { replies: [], busy: false, errors: 0 };
    for (const fn of [...chatView.listeners]) fn();
    expect(box(render()).problem).toBeNull();
  });

  it("keeps what's picked next with the agent it shows now, whoever pointing began for", async () => {
    mount();
    route = { view: "chat", channelId: "dm-bob", threadId: null };
    (location as any).hash = "#/c/dm-bob";
    mount();
    bridge.take.mockResolvedValue({ pinned: true, request: { agentId: "ada", channelId: "dm-ada", call: false, files: [], picks: [thing] } });
    pending!();
    await flush();
    expect(takeHeldPicks("dm-ada").picks).toEqual([]);
    expect(takeHeldPicks("dm-bob").picks).toEqual([thing]);
    expect(replaced).toEqual([]);
  });

  it("closes on Escape though it's pinned, and Command-Return does nothing here", async () => {
    vi.useFakeTimers();
    bridge.take.mockResolvedValue({ pinned: true, request: null });
    mount();
    await vi.advanceTimersByTimeAsync(0);
    mount();
    key("Enter", { metaKey: true });
    expect(bridge.expand).not.toHaveBeenCalled();
    key("Escape");
    await vi.advanceTimersByTimeAsync(0);
    expect(bridge.close).toHaveBeenCalled();
    vi.useRealTimers();
  });
});

describe("a message on its way", () => {
  it("is told to the desktop app, which keeps the window until it has gone, and whether it failed", () => {
    const busy = vi.fn();
    (window as any).wispDesktop.chatWindow.busy = busy;
    chatView.listeners.clear();
    mount();
    const now = (handoff: object) => { chatView.handoff = { replies: [], ...handoff }; for (const fn of [...chatView.listeners]) fn(); };
    expect(busy).not.toHaveBeenCalled();
    now({ busy: true, errors: 0 });
    now({ busy: true, errors: 0 });
    now({ busy: false, errors: 0 });
    // an error that was there before isn't this one's
    now({ busy: false, errors: 1 });
    now({ busy: true, errors: 1 });
    now({ busy: false, errors: 1 });
    now({ busy: true, errors: 0 });
    now({ busy: false, errors: 1 });
    expect(busy.mock.calls).toEqual([[true, false], [false, false], [true, false], [false, false], [true, false], [false, true]]);
  });

  it("doesn't bring the window back once it's going with its workspace, even when it failed", () => {
    const busy = vi.fn();
    (window as any).wispDesktop.chatWindow.busy = busy;
    chatView.listeners.clear();
    mount();
    const now = (handoff: object) => { chatView.handoff = { replies: [], ...handoff }; for (const fn of [...chatView.listeners]) fn(); };
    now({ busy: true, errors: 0 });
    going.on = true;
    now({ busy: false, errors: 1 });
    going.on = false;
    expect(busy.mock.calls).toEqual([[true, false], [false, false]]);
  });

  it("so is a file on its way to an agent's computer, and the page itself never holds the window open", async () => {
    const busy = vi.fn();
    (window as any).wispDesktop.chatWindow.busy = busy;
    chatView.listeners.clear();
    chatView.handoff = { replies: [], busy: false, errors: 0 };
    mount();
    expect(waitsByItself()).toBe(true);
    let there!: () => void, lost!: (e: Error) => void;
    const first = onItsWay(new Promise<void>((resolve) => (there = resolve)));
    const second = onItsWay(new Promise<void>((_, reject) => (lost = reject))).catch(() => {});
    expect(busy.mock.calls).toEqual([[true, false]]);
    there();
    await first;
    expect(busy).toHaveBeenCalledTimes(1);
    lost(new Error("The computer is off"));
    await second;
    expect(busy.mock.calls.at(-1)).toEqual([false, true]);
  });
});

describe("Expand", () => {
  it("takes what was pointed at and not sent along to the main window", () => {
    bridge.box = false;
    const picks = [{ threadId: null, picks: [thing] }];
    chatView.handoff = { replies: [], busy: false, errors: 0, picks };
    const tree = mount();
    find(tree, (n) => n.props?.["aria-label"] === "Open in the main window").props.onClick();
    expect(bridge.expand).toHaveBeenCalledWith("#/c/dm-ada", { replies: [], picks });
  });
});
