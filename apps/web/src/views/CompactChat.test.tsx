import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// a tiny hook runner: state and refs live in slots, effects are collected, re-render = call the component again
const h = vi.hoisted(() => ({ slots: [] as any[], i: 0, effects: [] as (() => any)[] }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useEffect: (fn: () => any) => { h.effects.push(fn); },
  useRef: (v: any) => (h.slots[h.i++] ??= { current: v }),
  useState: (v: any) => {
    const n = h.i++;
    h.slots[n] ??= { value: v };
    return [h.slots[n].value, (next: any) => { h.slots[n].value = typeof next === "function" ? next(h.slots[n].value) : next; }];
  },
}));
const store = vi.hoisted(() => ({
  state: { channels: [{ id: "dm-ada", kind: "dm", name: "dm:u1:ada" }] as any[], agents: [{ id: "ada" }], lead: null, refreshChannels: vi.fn(async () => {}) } as any,
}));
const api = vi.hoisted(() => vi.fn());
vi.mock("../store.ts", () => ({
  useStore: Object.assign((select: (s: any) => any) => select(store.state), { getState: () => store.state }),
  useNames: () => ({ agent: () => undefined }),
}));
vi.mock("../api.ts", () => ({ api }));
vi.mock("../components/ui.tsx", () => ({ Loader: () => null, cx: (...a: any[]) => a.filter(Boolean).join(" ") }));
const drafts = vi.hoisted(() => ({ handoff: { replies: [] as any[], busy: false, errors: 0 }, listeners: new Set<() => void>() }));
vi.mock("./ChannelView.tsx", () => ({
  ChannelView: () => null,
  chatHandoff: () => drafts.handoff,
  draftsOut: () => drafts.handoff,
  subscribeDrafts: (fn: () => void) => { drafts.listeners.add(fn); return () => void drafts.listeners.delete(fn); },
}));
vi.mock("./compact.css", () => ({}));
vi.mock("../components/Bubble.tsx", () => ({ Bubble: () => null }));

const { CompactChat } = await import("./CompactChat.tsx");
const { takeHeldFiles } = await import("../desktopLaunch.ts");

function find(node: any, match: (n: any) => boolean): any {
  if (!node || typeof node !== "object") return null;
  if (match(node)) return node;
  return [node.props?.children].flat(Infinity).map((c) => find(c, match)).find(Boolean) ?? null;
}
const text = (node: any): string => (node == null || typeof node === "boolean" ? "" : typeof node !== "object" ? String(node) : [node.props?.children].flat(Infinity).map(text).join(""));
const flush = () => new Promise((r) => setTimeout(r, 0));

const request = { agentId: "ada", channelId: null, call: false, files: [{ name: "a.txt", type: "text/plain", data: new Uint8Array([1, 2]) }] };
let replaced: string[];
let pending: (() => void) | null;
let route: any = { view: "home" };
const render = () => { h.i = 0; h.effects = []; return CompactChat({ route }); };

beforeEach(() => {
  drafts.handoff = { replies: [], busy: false, errors: 0 };
  drafts.listeners.clear();
  h.slots = [];
  route = { view: "home" };
  replaced = [];
  pending = null;
  store.state.channels = [];
  vi.stubGlobal("location", { replace: (u: string) => replaced.push(u) });
  vi.stubGlobal("window", {
    dispatchEvent: () => true,
    addEventListener: () => {},
    removeEventListener: () => {},
    wispDesktop: {
      platform: "linux",
      chatWindow: {
        take: vi.fn(async () => ({ request, pinned: false })),
        onPending: (fn: () => void) => { pending = fn; return () => {}; },
        identify: vi.fn(), pin: vi.fn(), expand: vi.fn(), close: vi.fn(),
      },
    },
  });
  vi.stubGlobal("document", { title: "" });
});
afterEach(() => { vi.unstubAllGlobals(); api.mockReset(); takeHeldFiles("dm-new"); });

const start = async () => {
  render();
  h.effects.forEach((e) => e());
  await flush();
  return render();
};

describe("a compact window whose chat won't open", () => {
  it("shows an error with Retry and keeps the request; Retry opens the chat with the files", async () => {
    api.mockRejectedValueOnce(new Error("Hub is offline")).mockResolvedValue({ id: "dm-new" });
    const tree = await start();
    expect(text(tree)).toContain("Couldn't open this chat.");
    expect(text(tree)).toContain("Hub is offline.");
    expect(replaced).toEqual([]);
    // nothing was held for a chat that never opened
    expect(takeHeldFiles("dm-new")).toEqual([]);
    const retry = find(tree, (n) => n.type === "button" && text(n) === "Retry");
    retry.props.onClick();
    await flush();
    expect(replaced).toEqual(["#/c/dm-new"]);
    expect(takeHeldFiles("dm-new").map((f) => [f.name, f.size])).toEqual([["a.txt", 2]]);
    // the error is gone
    expect(text(render())).not.toContain("Couldn't open this chat.");
  });

  it("drops the error when a newer request arrives and opens", async () => {
    api.mockRejectedValueOnce(new Error("nope")).mockResolvedValue({ id: "dm-new" });
    await start();
    pending!();
    await flush();
    expect(replaced).toEqual(["#/c/dm-new"]);
    expect(text(render())).not.toContain("Couldn't open this chat.");
  });

  it("never drops a failed request's files: the next request takes them along", async () => {
    api.mockRejectedValueOnce(new Error("Hub is offline")).mockResolvedValue({ id: "dm-new" });
    await start();
    // another file dropped on the same agent's window
    const second = { agentId: "ada", channelId: null, call: false, files: [{ name: "b.txt", type: "text/plain", data: new Uint8Array([3]) }] };
    (window as any).wispDesktop.chatWindow.take.mockResolvedValueOnce({ request: second, pinned: false });
    pending!();
    await flush();
    expect(replaced).toEqual(["#/c/dm-new"]);
    expect(takeHeldFiles("dm-new").map((f) => f.name)).toEqual(["a.txt", "b.txt"]);
    expect(text(render())).not.toContain("Couldn't open");
  });

  it("keeps both requests' files when the next one fails too, and Retry sends them once each", async () => {
    api.mockRejectedValueOnce(new Error("Hub is offline")).mockRejectedValueOnce(new Error("Still offline")).mockResolvedValue({ id: "dm-new" });
    const bridge = (window as any).wispDesktop.chatWindow;
    bridge.call = vi.fn();
    await start();
    const second = { agentId: "ada", channelId: null, call: true, files: [{ name: "b.txt", type: "text/plain", data: new Uint8Array([3]) }] };
    (window as any).wispDesktop.chatWindow.take.mockResolvedValueOnce({ request: second, pinned: false });
    pending!();
    await flush();
    const tree = render();
    expect(text(tree)).toContain("Still offline.");
    find(tree, (n) => n.type === "button" && text(n) === "Retry").props.onClick();
    await flush();
    // one chat opened here, and the call the second request asked for starts in the main window
    expect(replaced).toEqual(["#/c/dm-new"]);
    expect(bridge.call).toHaveBeenCalledExactlyOnceWith("dm-new");
    expect(takeHeldFiles("dm-new").map((f) => f.name)).toEqual(["a.txt", "b.txt"]);
  });

  it("still says an earlier request failed when a later one, started meanwhile, opens", async () => {
    let fail!: (e: Error) => void;
    api.mockImplementationOnce(() => new Promise((_, reject) => (fail = reject))).mockResolvedValue({ id: "dm-new" });
    await start();
    const second = { agentId: "ada", channelId: null, call: false, files: [{ name: "b.txt", type: "text/plain", data: new Uint8Array([3]) }] };
    (window as any).wispDesktop.chatWindow.take.mockResolvedValueOnce({ request: second, pinned: false });
    pending!();
    await flush();
    expect(takeHeldFiles("dm-new").map((f) => f.name)).toEqual(["b.txt"]);
    // the first, still on its way, fails now: said, and its file kept for Retry
    fail(new Error("Hub is offline"));
    await flush();
    const tree = render();
    expect(text(tree)).toContain("Couldn't open this chat. Hub is offline.");
    find(tree, (n) => n.type === "button" && text(n) === "Retry").props.onClick();
    await flush();
    expect(takeHeldFiles("dm-new").map((f) => f.name)).toEqual(["a.txt"]);
  });

  it("says so above a chat already open here, with Retry and a way to dismiss it", async () => {
    route = { view: "chat", channelId: "dm-ada", threadId: null };
    store.state.channels = [{ id: "dm-ada", kind: "dm", name: "dm:u1:ada" }];
    api.mockRejectedValueOnce(new Error("Hub is offline")).mockResolvedValue({ id: "dm-new" });
    request.agentId = "bob";
    store.state.agents = [{ id: "ada" }, { id: "bob" }];
    const tree = await start();
    const banner = find(tree, (n) => n.props?.role === "alert");
    expect(text(banner)).toContain("Couldn't open that chat. Hub is offline.");
    find(banner, (n) => n.type === "button" && n.props["aria-label"] === "Dismiss").props.onClick();
    expect(find(render(), (n) => n.props?.role === "alert")).toBeNull();
    request.agentId = "ada";
    store.state.agents = [{ id: "ada" }];
  });
});

describe("Expand", () => {
  const reply = { threadId: null, replyTo: { id: "m1", name: "Ada", snippet: "hi" } };
  const expandButton = (tree: any) => find(tree, (n) => n.type === "button" && /main window/.test(n.props["aria-label"] ?? ""));
  const notify = () => [...drafts.listeners].forEach((fn) => fn());
  beforeEach(() => {
    route = { view: "chat", channelId: "dm-ada", threadId: "t1" };
    store.state.channels = [{ id: "dm-ada", kind: "dm", name: "dm:u1:ada" }];
  });

  it("hands the main window the address and the replies its composers picked", () => {
    drafts.handoff = { replies: [reply], busy: false, errors: 0 };
    expandButton(render()).props.onClick();
    expect((window as any).wispDesktop.chatWindow.expand).toHaveBeenCalledWith("#/c/dm-ada/t/t1", { replies: [reply] });
  });

  it("waits for files still going up, then goes with what they became", () => {
    drafts.handoff = { replies: [], busy: true, errors: 0 };
    expandButton(render()).props.onClick();
    const expand = (window as any).wispDesktop.chatWindow.expand;
    expect(expand).not.toHaveBeenCalled();
    const waiting = expandButton(render());
    expect(waiting.props.disabled).toBe(true);
    expect(waiting.props.title).toBe("Finishing uploads…");
    // pressing again while waiting doesn't start a second wait
    waiting.props.onClick();
    expect(drafts.listeners.size).toBe(1);
    notify();
    expect(expand).not.toHaveBeenCalled();
    drafts.handoff = { replies: [reply], busy: false, errors: 0 };
    notify();
    expect(expand).toHaveBeenCalledOnce();
    expect(expand).toHaveBeenCalledWith("#/c/dm-ada/t/t1", { replies: [reply] });
    expect(drafts.listeners.size).toBe(0);
  });

  it("stays open when an upload fails meanwhile, so its error is seen here", () => {
    drafts.handoff = { replies: [], busy: true, errors: 0 };
    expandButton(render()).props.onClick();
    drafts.handoff = { replies: [], busy: false, errors: 1 };
    notify();
    expect((window as any).wispDesktop.chatWindow.expand).not.toHaveBeenCalled();
    expect(drafts.listeners.size).toBe(0);
    expect(expandButton(render()).props.disabled).toBe(false);
  });
});
