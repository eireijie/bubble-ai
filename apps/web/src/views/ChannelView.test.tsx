import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Message } from "@bubble-ai/core";
import { ChannelView, Composer, chatHandoff, composerDrafts, onDraftsStorage, subscribeDrafts, syncDraftsFromStorage } from "./ChannelView.tsx";
import { holdFiles, holdReplies, takeHeldFiles, takeHeldReply } from "../desktopLaunch.ts";
import { uploadFile } from "../api.ts";
import { ChatActivity } from "../components/ActivityPill.tsx";

const h = vi.hoisted(() => ({
  state: {} as any, refs: [] as { current: any }[], index: 0,
  effects: [] as (() => any)[], layouts: [] as (() => any)[], storeCalls: 0,
}));
vi.mock("react", async (original) => ({
  ...await original<typeof import("react")>(),
  useEffect: (fn: () => any) => { h.effects.push(fn); },
  useLayoutEffect: (fn: () => any) => { h.layouts.push(fn); },
  useMemo: (fn: () => any) => fn(),
  useRef: (value: any) => h.refs[h.index++] ?? (h.refs[h.index - 1] = { current: value }),
  useState: (value: any) => [typeof value === "function" ? value() : value, vi.fn()],
  useSyncExternalStore: (_subscribe: unknown, get: () => any) => get(),}));
vi.mock("../store.ts", () => ({
  useStore: Object.assign((select: (s: any) => any) => { h.storeCalls++; return select(h.state); }, { getState: () => h.state, subscribe: () => () => {} }),
  conversationKey: (channelId: string, threadId?: string) => threadId ? `${channelId}/t/${threadId}` : channelId,
  useNames: () => ({ agent: (id: string) => h.state.agentsById?.[id] }),
  usePrefs: () => ({ sendWith: "enter" }),
}));
vi.mock("../api.ts", async (original) => ({ ...await original<typeof import("../api.ts")>(), uploadFile: vi.fn() }));
vi.mock("../theme.ts", () => ({ motionReduced: () => false }));
vi.mock("../components/bubbleDirector.ts", async (original) => ({ ...await original<typeof import("../components/bubbleDirector.ts")>(), chatWork: () => h.state.work ?? [] }));
vi.mock("../voice/live.ts", () => ({ useLive: Object.assign((select: (s: any) => any) => select({ call: null, record: null }), { setState: vi.fn() }) }));
vi.mock("../features.ts", () => ({ useFeature: () => false }));
// the helper cards keep their own list (test/chat-boards.test.tsx)
vi.mock("../components/Helpers.tsx", () => ({ HelpersCard: () => null, useChatSessions: () => {}, useHelperSpots: () => [], helpersLine: () => null }));

const message = (id: string) => ({ id, body: id, createdAt: "2026-01-01", author: { kind: "user", id: "me" } }) as Message;
function find(node: any, match: (node: any) => boolean): any {
  if (!node || typeof node !== "object") return null;
  if (match(node)) return node;
  return [node.props?.children].flat(Infinity).map((child) => find(child, match)).find(Boolean);
}
function component(threadId: string | null = null, messageId?: string) {
  const tree = ChannelView({ route: { view: "chat", channelId: "channel", threadId, messageId } });
  const element = find(tree, (node) => node.type?.name === (threadId ? "ThreadPanel" : "MessageList"));
  h.refs = [];
  return () => {
    h.index = 0; h.effects = []; h.layouts = [];
    return element.type(element.props);
  };
}
function viewport() {
  return { scrollHeight: 1000, scrollTop: 200, querySelectorAll: vi.fn(() => [] as any[]) };
}
beforeEach(() => {
  vi.useFakeTimers();
  h.refs = []; h.index = 0; h.effects = []; h.layouts = [];
  h.state = {
    channels: [{ id: "channel", name: "general", kind: "channel", settings: {}, pinnedIds: [] }],
    messages: { channel: [message("latest")] }, threads: {}, roots: {}, removedRoots: {}, live: {}, replyCounts: {},
    hasEarlier: { channel: true }, loadingMessages: {}, loadErrors: {},
    loadEarlier: vi.fn(async () => {}), loadChannel: vi.fn(async () => {}), loadThread: vi.fn(async () => {}),
  };
});
afterEach(() => vi.useRealTimers());

describe("conversation history controls", () => {
  it("preserves the visible scroll position when older messages are prepended", async () => {
    const render = component();
    let tree = render();
    const el = viewport(); h.refs[0].current = el;
    h.layouts.forEach((layout) => layout());
    el.scrollTop = 200;
    h.state.loadEarlier.mockImplementation(async () => { h.state.messages.channel = [message("older"), ...h.state.messages.channel]; });
    const control = find(tree, (node) => node.type === "button" && node.props.children === "Show earlier messages");
    control.props.onClick();
    await Promise.resolve();
    expect(h.state.loadEarlier).toHaveBeenCalledWith("channel", undefined);
    el.scrollHeight = 1300;
    tree = render();
    h.layouts.forEach((layout) => layout());
    expect(el.scrollTop).toBe(500);
  });

  it("loads earlier pages for a selected message and briefly highlights it", async () => {
    const render = component(null, "target");
    render();
    const el = viewport(); h.refs[0].current = el;
    const row = { dataset: { messageId: "target" }, scrollIntoView: vi.fn(), classList: { add: vi.fn(), remove: vi.fn() } };
    h.state.loadEarlier.mockImplementation(async () => { h.state.messages.channel = [message("target"), ...h.state.messages.channel]; });
    h.effects[0]();
    await Promise.resolve();
    expect(h.state.loadEarlier).toHaveBeenCalledOnce();
    el.querySelectorAll.mockReturnValue([row]);
    render(); h.layouts.forEach((layout) => layout()); h.effects[0]();
    expect(row.scrollIntoView).toHaveBeenCalledWith({ block: "center" });
    expect(row.classList.add).toHaveBeenCalledWith("bg-accent-soft");
    await vi.advanceTimersByTimeAsync(2000);
    expect(row.classList.remove).toHaveBeenCalledWith("bg-accent-soft");
    render(); h.effects[0]();
    expect(h.state.loadEarlier).toHaveBeenCalledOnce();
  });

  it("caps automatic history searches at ten pages", async () => {
    const render = component(null, "missing");
    render(); h.refs[0].current = viewport();
    h.state.loadEarlier.mockImplementation(async () => { h.state.messages.channel = [message(`older${h.state.loadEarlier.mock.calls.length}`), ...h.state.messages.channel]; });
    for (let i = 0; i < 12; i++) {
      render(); h.layouts.forEach((layout) => layout()); h.effects[0]();
      await Promise.resolve();
    }
    expect(h.state.loadEarlier).toHaveBeenCalledTimes(10);
  });

  it.each([null, "thread"])("shows an initial load error and retries its conversation (%s)", (threadId) => {
    h.state.messages = {}; h.state.hasEarlier = {};
    h.state.loadErrors[threadId ? "channel/t/thread" : "channel"] = { message: "Offline", earlier: false };
    const render = component(threadId);
    const tree = render();
    expect(find(tree, (node) => node.props?.role === "alert")).toBeTruthy();
    const retry = find(tree, (node) => node.type === "button" && node.props.children === "Try again");
    retry.props.onClick();
    if (threadId) expect(h.state.loadThread).toHaveBeenCalledWith("channel", "thread");
    else expect(h.state.loadChannel).toHaveBeenCalledWith("channel");
  });

  it("marks a deleted thread root and removes its composer", () => {
    h.state.roots.thread = message("thread"); h.state.removedRoots.thread = true;
    const tree = component("thread")();
    expect(find(tree, (node) => node.props?.role === "status")?.props.children).toBe("This message was deleted.");
    expect(find(tree, (node) => node.type?.name === "Composer")).toBeUndefined();
  });
});

describe("in a small window of the desktop app", () => {
  const ada = { id: "ada", name: "Ada", handle: "ada", settings: {} };
  let bridge: { compact: boolean; open: ReturnType<typeof vi.fn>; call?: ReturnType<typeof vi.fn> };
  const stub = (compact: boolean) => {
    bridge = { compact, open: vi.fn(async () => true), call: vi.fn() };
    vi.stubGlobal("window", { wispDesktop: { chatWindow: bridge } });
  };
  beforeEach(() => {
    h.state.channels = [{ id: "channel", name: "dm:u1:ada", kind: "dm", agentIds: ["ada"], settings: {}, pinnedIds: [] }];
    h.state.agents = [ada];
    h.state.agentsById = { ada };
  });
  afterEach(() => vi.unstubAllGlobals());
  const chat = (route: object = {}) => ChannelView({ route: { view: "chat", channelId: "channel", threadId: null, ...route } });
  const named = (tree: any, name: string) => find(tree, (node) => node.type?.name === name);
  const onCall = (tree: any) => named(tree, "Composer").props.onCall;

  it("has the main window start a call, and dictates where the app can't", () => {
    stub(true);
    onCall(chat())();
    expect(bridge.call).toHaveBeenCalledExactlyOnceWith("channel");
    bridge.call = undefined;
    expect(onCall(chat())).toBeUndefined();
    stub(false);
    expect(onCall(chat())).toBeTypeOf("function");
  });

  it("says who is working in one line above the box, in place of the bubble under your message", () => {
    h.state.work = [{ agentId: "ada", state: "working" }];
    const under = () => find(component()(), (node) => node.type?.name === "WorkRows").props.work;
    stub(true);
    expect(find(chat(), (node) => node.type === ChatActivity).props.channelId).toBe("channel");
    expect(under()).toEqual([]);
    stub(false);
    expect(find(chat(), (node) => node.type === ChatActivity)).toBeUndefined();
    expect(under()).toEqual(h.state.work);
  });

  it("counts only the runs at the top of that chat in its line: sessions say their own", () => {
    const run = (runId: string, channelId: string, threadId: string | null) => ({ runId, agentId: "ada", channelId, threadId, threadPath: [], text: "", tools: [] });
    h.state.live = { r1: run("r1", "channel", null), r2: run("r2", "channel", "t1"), r3: run("r3", "other", null) };
    const line = ChatActivity({ channelId: "channel", onDetails: vi.fn() });
    expect(line!.props.children.props.runs).toEqual([h.state.live.r1]);
    expect(ChatActivity({ channelId: "none", onDetails: vi.fn() })).toBeNull();
  });

  it("gives sessions the phone's form, which is as narrow", () => {
    stub(true);
    expect(chat({ sessions: true }).type.name).toBe("SessionsPage");
    expect(named(chat(), "SessionsButton").props.phone).toBe(true);
    stub(false);
    expect(named(chat({ sessions: true }), "SessionsPanel")).toBeTruthy();
    expect(named(chat(), "SessionsButton").props.phone).toBe(false);
  });

  it("pops a session, a thread or a new session out at its own address", () => {
    stub(false);
    const popOut = (route: object) => find(chat(route), (node) => node.type === "button" && node.props["aria-label"] === "Pop out to window").props.onClick();
    popOut({});
    popOut({ threadId: "t1" });
    popOut({ fresh: true });
    expect(bridge.open.mock.calls).toEqual([["channel", "#/c/channel"], ["channel", "#/c/channel/t/t1"], ["channel", "#/c/channel/new"]]);
  });
});

describe("a chat that goes missing", () => {
  it("calls the same hooks whether or not the chat exists (a deleted open chat crashed with 'Rendered fewer hooks')", () => {
    const calls = (channelId: string) => {
      h.storeCalls = 0; h.refs = []; h.index = 0;
      ChannelView({ route: { view: "chat", channelId, threadId: null } });
      return h.storeCalls;
    };
    const present = calls("channel");
    expect(calls("gone")).toBe(present);
  });
});

describe("the message box", () => {
  const box = (props: Partial<Parameters<typeof Composer>[0]> = {}) => {
    h.refs = []; h.index = 0;
    h.state.agents = []; h.state.me = { role: "owner" };
    const tree = Composer({ channelId: "channel", placeholder: "Message Nova", onCall: () => {}, callName: "Nova", ...props });
    return find(tree, (node) => node.props?.["data-tour"] === "input");
  };
  const roundOf = (input: any) => find(input, (node) => node.props?.["data-tour"] === "send");

  it("holds the attach button, the text, dictate and the round call button in one box", () => {
    const input = box();
    expect(input.props.className).toContain("composer-box");
    expect(find(input, (node) => node.props?.className === "composer-plus-slot")).toBeTruthy();
    expect(find(input, (node) => node.type === "textarea")).toBeTruthy();
    expect(roundOf(input).props["aria-label"]).toBe("Call Nova");
    expect(roundOf(input).props.className).toContain("is-call");
  });

  it("turns the round button into Stop while an agent works", () => {
    h.state.live = { run: { channelId: "channel", agentId: "a", threadPath: [], threadId: null } };
    const round = roundOf(box());
    expect(round.props["aria-label"]).toBe("Stop");
    expect(round.props.className).toContain("is-stop");
    h.state.live = {};
  });
});

describe("composer drafts shared across windows", () => {
  const store = new Map<string, string>();
  const setStored = (value: unknown) => store.set("wisp.drafts", JSON.stringify(value));
  const key = JSON.stringify(["sync-channel", null]);
  beforeEach(() => {
    store.clear();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    });
  });
  afterEach(() => { store.clear(); syncDraftsFromStorage(true); vi.unstubAllGlobals(); });

  const read = () => {
    h.refs = []; h.index = 0; h.effects = []; h.layouts = [];
    h.state.agents = []; h.state.me = { role: "owner" };
    const tree: any = Composer({ channelId: "sync-channel", placeholder: "hi" });
    return find(tree, (n) => n.type === "textarea")?.props.value as string;
  };

  it("shows text typed in another window", () => {
    expect(read()).toBe("");
    setStored({ [key]: { text: "from popout", files: [], replyTo: null } });
    expect(syncDraftsFromStorage()).toBe(true);
    expect(read()).toBe("from popout");
  });

  it("empties the draft when it was sent or cleared elsewhere", () => {
    setStored({ [key]: { text: "draft", files: [], replyTo: null } });
    syncDraftsFromStorage();
    expect(read()).toBe("draft");
    store.set("wisp.drafts", "{}");
    expect(syncDraftsFromStorage()).toBe(true);
    expect(read()).toBe("");
  });

  it("changes nothing when the stored drafts match the cache", () => {
    read();
    setStored({ [key]: { text: "same", files: [], replyTo: null } });
    syncDraftsFromStorage();
    expect(syncDraftsFromStorage()).toBe(false);
  });

  it("storage events: only the drafts key (or a full clear) re-reads storage", () => {
    // a composer is mounted, so this window hears storage events (and needs no catching up)
    const off = subscribeDrafts(() => {});
    syncDraftsFromStorage();
    read();
    setStored({ [key]: { text: "x", files: [], replyTo: null } });
    onDraftsStorage({ key: "other" });
    expect(read()).toBe("");
    onDraftsStorage({ key: "wisp.drafts" });
    expect(read()).toBe("x");
    store.clear();
    onDraftsStorage({ key: null });
    expect(read()).toBe("");
    off();
  });

  it("takes only the drafts another window's change touched, so one kept only here stays", () => {
    const off = subscribeDrafts(() => {});
    setStored({ [key]: { text: "mine", files: [], replyTo: null } });
    syncDraftsFromStorage();
    expect(read()).toBe("mine");
    // another window edits a different chat's draft; this chat's stored entry is unchanged
    setStored({ [key]: { text: "mine", files: [], replyTo: null }, other: { text: "elsewhere", files: [], replyTo: null } });
    onDraftsStorage({ key: "wisp.drafts" });
    expect(read()).toBe("mine");
    // and when it does touch this chat's draft, that comes over
    setStored({ [key]: { text: "newer", files: [], replyTo: null } });
    onDraftsStorage({ key: "wisp.drafts" });
    expect(read()).toBe("newer");
    off();
  });

  // a composer mounting: it subscribes, then reads
  const remount = () => { subscribeDrafts(() => {})(); return read(); };

  it("an unmounted composer's cached draft doesn't outlive another window's change", () => {
    setStored({ [key]: { text: "typed here", files: [], replyTo: null } });
    syncDraftsFromStorage();
    expect(read()).toBe("typed here");
    // composer unmounted; another window sent it, and no storage event reached us
    store.set("wisp.drafts", "{}");
    expect(remount()).toBe("");
    // or changed it
    setStored({ [key]: { text: "typed here", files: [], replyTo: null } });
    syncDraftsFromStorage();
    setStored({ [key]: { text: "changed there", files: [], replyTo: null } });
    expect(remount()).toBe("changed there");
  });

  it("a draft another window wrote while unmounted shows on remount", () => {
    expect(read()).toBe("");
    setStored({ [key]: { text: "written elsewhere", files: [], replyTo: null } });
    expect(remount()).toBe("written elsewhere");
  });

  it("re-subscribing catches up, keeping uploads in flight here", () => {
    setStored({ [key]: { text: "old", files: [], replyTo: null } });
    syncDraftsFromStorage();
    const unsub = subscribeDrafts(() => {});
    read();
    composerDrafts.set(key, { ...composerDrafts.get(key)!, pending: [{ key: "p1", name: "a.png" }], sending: true });
    unsub();
    store.set("wisp.drafts", "{}");
    subscribeDrafts(() => {})();
    expect(composerDrafts.get(key)).toMatchObject({ text: "", pending: [{ key: "p1", name: "a.png" }], sending: true });
  });

  it("a reply picked here with nothing typed survives a remount when no other window touched it", () => {
    setStored({ other: { text: "other chat", files: [], replyTo: null } });
    syncDraftsFromStorage();
    read();
    const reply = { id: "m1", name: "Ada", snippet: "hi" };
    composerDrafts.set(key, { ...composerDrafts.get(key)!, replyTo: reply });
    // another window changes a different conversation's draft while nothing here listens
    setStored({ other: { text: "changed", files: [], replyTo: null } });
    subscribeDrafts(() => {})();
    expect(composerDrafts.get(key)?.replyTo).toEqual(reply);
  });

  describe("undelivered changes from other windows", () => {
    const other = JSON.stringify(["other-channel", null]);
    const hello = { text: "hello", files: [], replyTo: null };

    it("a draft another window cleared stays cleared after the last composer unmounts", () => {
      const off = subscribeDrafts(() => {});
      setStored({ [key]: hello });
      onDraftsStorage({ key: "wisp.drafts" });
      expect(read()).toBe("hello");
      // cleared elsewhere; its storage event hasn't reached us
      store.set("wisp.drafts", "{}");
      off();
      expect(remount()).toBe("");
    });

    it("a draft another window replaced shows the new text after remount", () => {
      const off = subscribeDrafts(() => {});
      setStored({ [key]: hello });
      onDraftsStorage({ key: "wisp.drafts" });
      expect(read()).toBe("hello");
      setStored({ [key]: { ...hello, text: "replaced" } });
      off();
      expect(remount()).toBe("replaced");
    });

    it("a reply-only draft survives unsubscribe and resubscribe when storage didn't change", () => {
      const off = subscribeDrafts(() => {});
      read();
      const reply = { id: "m1", name: "Ada", snippet: "hi" };
      composerDrafts.set(key, { ...composerDrafts.get(key)!, replyTo: reply });
      off();
      subscribeDrafts(() => {})();
      expect(composerDrafts.get(key)?.replyTo).toEqual(reply);
    });

    it("keeps uploads in flight when storage changes are reconciled", () => {
      setStored({ [key]: hello });
      syncDraftsFromStorage();
      read();
      composerDrafts.set(key, { ...composerDrafts.get(key)!, pending: [{ key: "p1", name: "a.png" }], sending: true, error: "oops" });
      store.set("wisp.drafts", "{}");
      expect(syncDraftsFromStorage()).toBe(true);
      expect(composerDrafts.get(key)).toMatchObject({ text: "", pending: [{ key: "p1", name: "a.png" }], sending: true, error: "oops" });
    });

    it("our own write isn't another window's change, and an undelivered change to another draft still arrives", () => {
      read();
      composerDrafts.set(other, { ...composerDrafts.get(key)!, text: "other mine" });
      // another window writes the other chat's draft; no event reaches us
      setStored({ [other]: { text: "other theirs", files: [], replyTo: null } });
      // we type in this chat through the composer: our write keeps the other window's entry in storage
      h.refs = []; h.index = 0; h.effects = []; h.layouts = [];
      const tree: any = Composer({ channelId: "sync-channel", placeholder: "hi" });
      find(tree, (n) => n.type === "textarea").props.onChange({ target: { value: "typed here", style: {} }, currentTarget: { value: "typed here", style: {} } });
      expect(JSON.parse(store.get("wisp.drafts")!)[key].text).toBe("typed here");
      // our own write doesn't clobber ours, and the other window's change still comes over
      expect(read()).toBe("typed here");
      expect(composerDrafts.get(other)?.text).toBe("other theirs");
      composerDrafts.delete(other);
    });
  });
});

describe("Expand from a pop-out: what its composers hand the main window", () => {
  const store = new Map<string, string>();
  const reply = { id: "m1", name: "Ada", snippet: "hi there" };
  const top = JSON.stringify(["handoff", null]);
  const thread = JSON.stringify(["handoff", "t1"]);
  beforeEach(() => {
    store.clear();
    vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
    vi.stubGlobal("window", { addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: () => true, matchMedia: () => ({ matches: false }) });
  });
  afterEach(() => {
    for (const k of [top, thread, JSON.stringify(["elsewhere", null])]) composerDrafts.delete(k);
    takeHeldReply("handoff", null);
    takeHeldReply("handoff", "t1");
    vi.unstubAllGlobals();
  });
  const empty = { text: "", files: [], pending: [], sending: false, error: null, replyTo: null };

  it("lists each composer's picked reply in that chat, and says when uploads or a send aren't done", () => {
    composerDrafts.set(top, { ...empty, replyTo: reply });
    composerDrafts.set(thread, { ...empty, pending: [{ key: "p", name: "a.png" }] });
    composerDrafts.set(JSON.stringify(["elsewhere", null]), { ...empty, replyTo: { ...reply, id: "other" }, sending: true, error: "x" });
    expect(chatHandoff("handoff")).toEqual({ replies: [{ threadId: null, replyTo: reply }], busy: true, errors: 0 });
    composerDrafts.set(thread, { ...empty, replyTo: { ...reply, id: "m2" }, error: "Upload failed" });
    expect(chatHandoff("handoff")).toEqual({ replies: [{ threadId: null, replyTo: reply }, { threadId: "t1", replyTo: { ...reply, id: "m2" } }], busy: false, errors: 1 });
  });

  it("the main window's composer takes up a reply handed to it, once, even with nothing typed", () => {
    holdReplies("handoff", [{ threadId: null, replyTo: reply }, { threadId: "t1", replyTo: { ...reply, id: "m2" } }, { threadId: 5, replyTo: reply }, { threadId: null, replyTo: { id: "", name: "", snippet: "" } }]);
    h.refs = []; h.index = 0; h.effects = []; h.layouts = [];
    h.state.agents = []; h.state.me = { role: "owner" };
    Composer({ channelId: "handoff", placeholder: "hi" });
    for (const effect of h.effects) try { effect(); } catch {}
    expect(composerDrafts.get(top)?.replyTo).toEqual(reply);
    // taken once; the thread's waits for the thread's composer
    expect(takeHeldReply("handoff", null)).toBeNull();
    expect(takeHeldReply("handoff", "t1")).toEqual({ ...reply, id: "m2" });
  });
});

describe("files handed to a composer that is sending", () => {
  const key = JSON.stringify(["handed", null]);
  const store = new Map<string, string>();
  const empty = { text: "", files: [], pending: [], sending: false, error: null, replyTo: null };
  const render = () => {
    h.refs = []; h.index = 0; h.effects = []; h.layouts = [];
    h.state.agents = []; h.state.me = { role: "owner" };
    Composer({ channelId: "handed", placeholder: "hi" });
    for (const effect of h.effects) try { effect(); } catch {}
  };
  const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
  beforeEach(() => {
    store.clear();
    vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
    vi.stubGlobal("window", { addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: () => true, matchMedia: () => ({ matches: false }) });
    vi.mocked(uploadFile).mockReset();
    vi.mocked(uploadFile).mockImplementation(async (f: File) => ({ id: `id-${f.name}`, name: f.name, size: f.size }) as any);
  });
  afterEach(() => {
    composerDrafts.delete(key);
    takeHeldFiles("handed");
    vi.unstubAllGlobals();
  });

  it("keeps them held, with no error, while the message sends, and attaches them once it has", async () => {
    composerDrafts.set(key, { ...empty, sending: true });
    holdFiles("handed", [new File(["x"], "a.txt")]);
    render();
    await settle();
    expect(uploadFile).not.toHaveBeenCalled();
    expect(composerDrafts.get(key)?.error).toBeNull();
    // still waiting for the composer, not lost
    composerDrafts.set(key, { ...empty, sending: false });
    render();
    await settle();
    expect(uploadFile).toHaveBeenCalledTimes(1);
    expect(composerDrafts.get(key)?.files.map((f) => f.name)).toEqual(["a.txt"]);
    expect(composerDrafts.get(key)?.error).toBeNull();
  });

  it("reports the chat busy in the gap after the send ends, until the files are taken", async () => {
    composerDrafts.set(key, { ...empty, sending: true });
    holdFiles("handed", [new File(["x"], "a.txt")]);
    render();
    composerDrafts.set(key, { ...empty, sending: false });
    // the send is over but React hasn't re-run the effect yet
    expect(chatHandoff("handed").busy).toBe(true);
    const seen: boolean[] = [];
    const stop = subscribeDrafts(() => seen.push(chatHandoff("handed").busy));
    render();
    stop();
    // the take that follows notifies, and the chat is still busy (the upload is pending)
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every(Boolean)).toBe(true);
    await settle();
    expect(chatHandoff("handed").busy).toBe(false);
  });

  it("never holds Expand up after a send that had no files waiting, or whose files went elsewhere", () => {
    composerDrafts.set(key, { ...empty, sending: true });
    render();
    composerDrafts.set(key, { ...empty, sending: false });
    expect(chatHandoff("handed").busy).toBe(false);
    // files that waited for the send but were taken by something else: the waiting Expand still hears it's over
    composerDrafts.set(key, { ...empty, sending: true });
    holdFiles("handed", [new File(["x"], "a.txt")]);
    render();
    takeHeldFiles("handed");
    composerDrafts.set(key, { ...empty, sending: false });
    const seen: boolean[] = [];
    const stop = subscribeDrafts(() => seen.push(chatHandoff("handed").busy));
    render();
    stop();
    expect(seen).toEqual([false]);
  });

  it("says why when the 20-file limit is already full", async () => {
    const files = Array.from({ length: 20 }, (_, i) => ({ id: `f${i}`, name: `f${i}`, size: 1 }));
    store.set("wisp.drafts", JSON.stringify({ [key]: { text: "", files, replyTo: null } }));
    syncDraftsFromStorage(true);
    holdFiles("handed", [new File(["x"], "extra.txt")]);
    render();
    await settle();
    expect(uploadFile).not.toHaveBeenCalled();
    expect(composerDrafts.get(key)?.error).toBe("Attach up to 20 files per message.");
  });
});
