import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ClientEvent, Session } from "@bubble-ai/core";
import { api, observeEvents } from "./api.ts";
import { useStore } from "./store.ts";
import { go } from "./router.ts";
import { chatWords, openWaiting, splitSessions, useWorking, watchWorking, withStops } from "./working.ts";

let hear: ((e: ClientEvent) => void) | null = null;
vi.mock("./api.ts", async (original) => ({
  ...(await original<typeof import("./api.ts")>()),
  api: vi.fn(),
  observeEvents: vi.fn((on: (e: ClientEvent) => void) => {
    hear = on;
    return () => (hear = null);
  }),
}));
vi.mock("./notifications.ts", () => ({ notifyOn: vi.fn() }));
vi.mock("./components/ui.tsx", () => ({ agentColor: () => "" }));
vi.mock("./orgs.ts", () => ({ listOrgs: async () => [] }));
vi.mock("./router.ts", async (original) => ({ ...(await original<typeof import("./router.ts")>()), go: vi.fn() }));

const now = new Date();
const ago = (s: number) => new Date(now.getTime() - s * 1000).toISOString();
export const session = (id: string, over: Partial<Session> = {}): Session => ({
  id,
  runId: `run-${id}`,
  agentId: `agent-${id}`,
  agentName: id,
  agentHandle: id,
  channelId: `ch-${id}`,
  threadId: null,
  channelName: "bakery-ops",
  dm: false,
  title: `asked ${id}`,
  asked: `asked ${id}`,
  last: null,
  state: "working",
  note: null,
  app: { harness: "claude-code", label: "Claude Code", model: null },
  device: null,
  startedAt: ago(60),
  finishedAt: null,
  lastActivityAt: ago(1),
  step: "Editing files",
  tokens: null,
  subAgents: [],
  background: false,
  retryable: false,
  steerable: false,
  ...over,
});

const get = () => useWorking.getState();
const tick = () => new Promise((r) => setTimeout(r, 0));
let listed: Session[] = [];
const serve = (post?: (path: string) => unknown) =>
  vi.mocked(api).mockImplementation(async (method: string, path: string) => {
    if (method === "GET") return { sessions: listed };
    return post?.(path) as never;
  });

beforeEach(() => {
  vi.mocked(api).mockReset();
  vi.mocked(go).mockReset();
  listed = [];
  get().reset();
  useStore.setState({ connected: true });
});

describe("the list", () => {
  it("keeps working rows where they are (oldest first, queued last), and lists what finished today", () => {
    const list = [
      session("queued", { state: "queued", startedAt: ago(900) }),
      session("new", { startedAt: ago(10), lastActivityAt: ago(0) }),
      session("old", { startedAt: ago(500), lastActivityAt: ago(400) }),
      session("waits", { state: "waiting", startedAt: ago(100) }),
      session("done", { state: "done", finishedAt: ago(5) }),
      session("yesterday", { state: "done", finishedAt: new Date(now.getTime() - 48 * 3600_000).toISOString() }),
    ];
    const { now: working, finished } = splitSessions(list, now);
    expect(working.map((s) => s.id)).toEqual(["old", "waits", "new", "queued"]);
    expect(finished.map((s) => s.id)).toEqual(["done"]);
  });

  it("says which chat", () => {
    expect(chatWords(session("a"))).toBe("bakery-ops");
    expect(chatWords(session("a", { dm: true }))).toBe("Direct chat");
    expect(chatWords(session("a", { threadId: "m1" }))).toBe("bakery-ops · thread");
    expect(chatWords(session("a", { dm: true, threadId: "m1" }))).toBe("Direct chat · session");
    expect(chatWords(session("a", { background: true }))).toBe("On its own");
  });

  it("stays live: loads once, then applies events, and reloads after a reconnect", async () => {
    listed = [session("a")];
    serve();
    const off = watchWorking();
    await tick();
    expect(get().sessions!.map((s) => s.id)).toEqual(["a"]);
    hear!({ type: "session_changed", session: session("b") });
    hear!({ type: "session_progress", id: "a", runId: "run-a", step: "Reading flour.csv", lastActivityAt: ago(0) });
    expect(get().sessions!.find((s) => s.id === "a")!.step).toBe("Reading flour.csv");
    expect(get().sessions).toHaveLength(2);
    hear!({ type: "session_removed", id: "b" });
    hear!({ type: "channels_changed" });
    expect(get().sessions!.map((s) => s.id)).toEqual(["a"]);

    listed = [session("c")];
    useStore.setState({ connected: false });
    expect(vi.mocked(api)).toHaveBeenCalledTimes(1);
    useStore.setState({ connected: true });
    await tick();
    expect(get().sessions!.map((s) => s.id)).toEqual(["c"]);

    off();
    expect(hear).toBeNull();
    useStore.setState({ connected: false });
    useStore.setState({ connected: true });
    expect(vi.mocked(api)).toHaveBeenCalledTimes(2);
    expect(observeEvents).toHaveBeenCalled();
  });

  it("doesn't lose an event that comes while it's loading", async () => {
    let answer!: (v: unknown) => void;
    vi.mocked(api).mockImplementation(() => new Promise((r) => (answer = r)));
    const off = watchWorking();
    hear!({ type: "session_changed", session: session("late", { state: "done", finishedAt: ago(0) }) });
    answer({ sessions: [session("late"), session("other")] });
    await tick();
    expect(get().sessions!.find((s) => s.id === "late")!.state).toBe("done");
    expect(get().sessions).toHaveLength(2);
    off();
  });

  it("says when it couldn't load", async () => {
    vi.mocked(api).mockRejectedValue(new Error("Offline."));
    await get().load();
    expect(get().sessions).toBeNull();
    expect(get().error).toBe("Offline.");
  });
});

describe("Stop", () => {
  const stopped = (path: string) => (path.endsWith("/stop") ? { stopped: 1, offline: [], message: "Stopped." } : {});

  it("reads as stopped at once and asks to stop that row only", async () => {
    listed = [session("a~ch~"), session("b")];
    let answer!: (v: unknown) => void;
    vi.mocked(api).mockImplementation(async (method: string) => (method === "GET" ? { sessions: listed } : new Promise((r) => (answer = r))));
    await get().load();
    const done = get().stop(listed[0]);
    const shown = withStops(get().sessions!, get().stopping);
    expect(shown.map((s) => [s.id, s.state]).sort()).toEqual([["a~ch~", "stopped"], ["b", "working"]]);
    expect(vi.mocked(api)).toHaveBeenLastCalledWith("POST", "/api/sessions/a~ch~/stop");
    // pressed twice, asked once
    void get().stop(listed[0]);
    expect(vi.mocked(api).mock.calls.filter((c) => c[0] === "POST")).toHaveLength(1);
    answer(stopped("/stop"));
    await done;
    // a newer run in the same chat is shown as it is
    expect(withStops([session("a~ch~", { runId: "next" })], get().stopping)[0].state).toBe("working");
  });

  it("goes back and says so when it failed", async () => {
    listed = [session("a")];
    serve(() => Promise.reject(new Error("That session is gone.")));
    await get().load();
    await get().stop(listed[0]);
    expect(withStops(get().sessions!, get().stopping)[0].state).toBe("working");
    expect(get().notes.a).toEqual({ text: "Couldn't stop it. That session is gone.", bad: true });
  });

  it("says when the device is offline, or when nothing was running", async () => {
    listed = [session("a")];
    serve(() => ({ stopped: 1, offline: ["Kitchen Mac"], message: "Stopped here. Kitchen Mac is offline." }));
    await get().load();
    await get().stop(listed[0]);
    expect(get().notes.a.text).toContain("Kitchen Mac is offline");

    get().reset();
    serve(() => ({ stopped: 0, offline: [], message: "Nothing was running." }));
    await get().load();
    listed = [session("a", { state: "done", finishedAt: ago(0) })];
    await get().stop(session("a"));
    expect(get().notes.a.text).toBe("It had already finished.");
    expect(get().sessions![0].state).toBe("done");
  });

  it("stops everything with confirm: true, and takes it back when refused", async () => {
    listed = [session("a"), session("q", { state: "queued" }), session("d", { state: "done", finishedAt: ago(3) })];
    serve(() => ({ stopped: 2, offline: [], message: "Stopped." }));
    await get().load();
    await get().stopAll();
    expect(vi.mocked(api)).toHaveBeenCalledWith("POST", "/api/sessions/stop-all", { confirm: true });
    expect(Object.keys(get().stopping).sort()).toEqual(["a", "q"]);

    get().reset();
    serve(() => Promise.reject(new Error("owner only")));
    await get().load();
    await get().stopAll();
    expect(get().stopping).toEqual({});
    expect(get().notice).toEqual({ text: "Couldn't stop them. owner only", bad: true });
  });
});

describe("try again and start fresh", () => {
  it("asks once, and says what went wrong or what happened", async () => {
    serve((path) => (path.endsWith("/fresh") ? { message: "Started a new conversation. Its memory is kept." } : Promise.reject(new Error("It only answers its maker."))));
    await get().retry(session("a"));
    expect(get().notes.a).toEqual({ text: "Couldn't try again. It only answers its maker.", bad: true });
    await get().fresh(session("a"));
    expect(get().notes.a).toEqual({ text: "Started a new conversation. Its memory is kept.", bad: false });
    expect(get().busy).toEqual({});
  });
});

describe("Open on a waiting row", () => {
  const waits = session("w", { state: "waiting", agentId: "ag", channelId: "ch" });

  it("goes to the computer that asks for help", async () => {
    useStore.setState({ computers: [{ id: "cmp", help: { agentId: "ag", channelId: "ch", threadId: null, request: "Sign in", at: ago(1) } } as never], approvals: {} });
    await openWaiting(waits);
    expect(go).toHaveBeenCalledWith({ view: "computers", computerId: "cmp" });
  });

  it("goes to the card in its chat, loading the chat to find it", async () => {
    const approval = { id: "apr", agentId: "ag", channelId: "ch", threadId: null, status: "pending", createdAt: ago(1) };
    const loadChannel = vi.fn(async () => void useStore.setState({ messages: { ch: [{ id: "m9", parts: [{ type: "approval", approvalId: "apr" }] } as never] } }));
    useStore.setState({ computers: [], approvals: { apr: approval as never }, messages: {}, loadChannel });
    await openWaiting(waits);
    expect(loadChannel).toHaveBeenCalledWith("ch");
    expect(go).toHaveBeenCalledWith({ view: "chat", channelId: "ch", threadId: null, messageId: "m9" });
  });

  it("goes to the chat when there's nothing to point at", async () => {
    useStore.setState({ computers: [], approvals: {} });
    await openWaiting(waits);
    expect(go).toHaveBeenCalledWith({ view: "chat", channelId: "ch", threadId: null });
  });
});

describe("pause and resume", () => {
  beforeEach(() => {
    vi.mocked(api).mockReset();
    useWorking.getState().reset();
  });

  it("keeps a paused run among the ones going on now", () => {
    expect(splitSessions([session("a", { state: "paused" })]).now.map((s) => s.id)).toEqual(["a"]);
  });

  it("posts to the session's own pause and resume, and only speaks up when there's something to say", async () => {
    const s = session("a");
    vi.mocked(api).mockResolvedValueOnce({ offline: [], message: "Paused." });
    await useWorking.getState().pause(s);
    expect(api).toHaveBeenLastCalledWith("POST", "/api/sessions/a/pause");
    expect(useWorking.getState().notes.a).toBeUndefined();
    vi.mocked(api).mockResolvedValueOnce({ message: "Resumed. It starts as soon as it can." });
    await useWorking.getState().resume(s);
    expect(api).toHaveBeenLastCalledWith("POST", "/api/sessions/a/resume");
    expect(useWorking.getState().notes.a?.text).toBe("Resumed. It starts as soon as it can.");
  });

  it("says why when it can't", async () => {
    vi.mocked(api).mockRejectedValueOnce(new Error("It's already paused."));
    await useWorking.getState().pause(session("a"));
    expect(useWorking.getState().notes.a).toEqual({ text: "Couldn't pause it. It's already paused.", bad: true });
  });
});
