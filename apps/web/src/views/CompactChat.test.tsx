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
vi.mock("./ChannelView.tsx", () => ({ ChannelView: () => null }));
vi.mock("./compact.css", () => ({}));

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
  h.slots = [];
  route = { view: "home" };
  replaced = [];
  pending = null;
  store.state.channels = [];
  vi.stubGlobal("location", { replace: (u: string) => replaced.push(u) });
  vi.stubGlobal("window", {
    dispatchEvent: () => true,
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
