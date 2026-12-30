import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentEvent, Approval, Message } from "@bubble-ai/core";
import { api } from "./api.ts";
import { conversationKey, keep, liveShape, sameData, useStore, type DiscussionInfo, type LiveRun } from "./store.ts";

vi.mock("./api.ts", () => ({ api: vi.fn() }));
vi.mock("./notifications.ts", () => ({ notifyOn: vi.fn() }));
vi.mock("./components/ui.tsx", () => ({ agentColor: () => "" }));
vi.mock("./orgs.ts", () => ({ listOrgs: async () => [] }));

const initial = useStore.getState();
let clock = 0;
const message = (id: string, threadId: string | null = null) => ({ id, channelId: "channel", threadId, body: id, createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, 0, clock++)).toISOString() } as Message);
const run: LiveRun = { runId: "run", agentId: "agent", channelId: "channel", threadId: null, threadPath: [], text: "", tools: [], last: null, usedComputer: false };
const event = (event: AgentEvent) => useStore.getState().handle({ type: "run_event", runId: "run", agentId: "agent", channelId: "channel", event }, false);

beforeEach(() => { vi.mocked(api).mockReset(); });
afterEach(() => useStore.setState(initial, true));

describe("thread loading", () => {
  it("caches a returned root outside the channel cache and keeps only replies in the thread", async () => {
    const root = message("root", "outer");
    const reply = message("reply", "root");
    vi.mocked(api).mockResolvedValue({ messages: [root, reply], replyCounts: { root: 1 } });
    await useStore.getState().loadThread("channel", "root");
    expect(useStore.getState().roots.root).toEqual(root);
    expect(useStore.getState().threads.root).toEqual([reply]);
    expect(useStore.getState().messages.channel).toBeUndefined();
    expect(useStore.getState().replyCounts.root).toBe(1);
  });
});

describe("work under way when a page connects", () => {
  it("shows at once, and goes on with what comes next", () => {
    useStore.setState({ connected: false });
    vi.mocked(api).mockResolvedValue([]);
    useStore.getState().setConnected(true);
    const { usedComputer: _u, ...said } = { ...run, text: "Two are ", tools: ["Read", "computer_click"], last: { name: "computer_click", input: { x: 1 } } };
    useStore.getState().handle({ type: "running", runs: [said] }, false);
    expect(useStore.getState().live).toEqual({ run: { ...said, usedComputer: true } });
    event({ type: "text", text: "cheaper." });
    expect(useStore.getState().live.run).toMatchObject({ text: "Two are cheaper.", tools: ["Read", "computer_click"] });
  });
});

describe("reconnect", () => {
  it("refreshes loaded collections and empty threads, replaces stale secondary data, and clears live runs", async () => {
    const approval = { id: "approval", status: "approved" } as Approval;
    const discussion = { id: "discussion", status: "done", progress: [] } as unknown as DiscussionInfo;
    vi.mocked(api).mockImplementation(async (_method, path) => {
      if (path.includes("/messages?")) return { messages: [], replyCounts: {} };
      if (path === "/api/approvals") return [approval];
      if (path === "/api/discussions") return [discussion];
      if (path === "/api/me" || path === "/api/settings/lead") return null;
      return [];
    });
    await useStore.getState().loadThread("channel", "empty-root");
    useStore.setState({
      activeChannel: "channel", live: { run }, sections: [{ id: "stale" }] as never,
      approvals: { approval: { ...approval, status: "pending" }, removed: { id: "removed" } as Approval },
      discussions: { discussion: { ...discussion, status: "running" } },
    });
    vi.mocked(api).mockClear();
    useStore.getState().setConnected(true);
    await vi.waitFor(() => expect(useStore.getState().discussions.discussion.status).toBe("done"));
    const paths = vi.mocked(api).mock.calls.map((call) => call[1]);
    for (const path of ["/api/channels/channel/messages?limit=100", "/api/channels/channel/messages?thread=empty-root&limit=200", "/api/agents", "/api/channels", "/api/sections", "/api/computers", "/api/settings/lead", "/api/me", "/api/members", "/api/approvals", "/api/discussions"])
      expect(paths).toContain(path);
    expect(useStore.getState().approvals).toEqual({ approval });
    expect(useStore.getState().sections).toEqual([]);
    expect(useStore.getState().live).toEqual({});
    for (const key of ["routinesVersion", "backgroundVersion", "changesVersion", "tasksVersion", "memoryVersion"] as const)
      expect(useStore.getState()[key]).toBe(initial[key] + 1);
    vi.mocked(api).mockClear();
    useStore.getState().setConnected(true);
    expect(api).not.toHaveBeenCalled();
    useStore.getState().setConnected(false);
    expect(api).not.toHaveBeenCalled();
  });

  it("tolerates failed reconnect refreshes", async () => {
    vi.mocked(api).mockRejectedValue(new Error("offline"));
    useStore.setState({ activeChannel: "channel", threadChannels: { root: "channel" }, live: { run } });
    useStore.getState().setConnected(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(useStore.getState().live).toEqual({});
  });
});

describe("live events", () => {
  it.each([
    [{ type: "status", text: "Thinking" }],
    [{ type: "notice", text: "Connection unavailable" }],
    [{ type: "error", message: "Run failed" }],
    [{ type: "tool_result", name: "wisp.memory_search", output: { content: [{ type: "text", text: "agents/agt_1/First chat.md" }], structured_content: null } }],
    [{ type: "tool_result", name: "shell", output: "Contents" }],
    [{ type: "usage", model: "model", contextUsed: 10, contextWindow: 100, inputTokens: 20, outputTokens: 5, cachedInputTokens: 2, effort: "high" }],
  ] as [AgentEvent][])("keeps %j out of the reply text", (ev) => {
    event({ type: "text", text: "On it." });
    event(ev);
    expect(useStore.getState().live.run.text).toBe("On it.");
  });

  it("streams only the agent's words; tool calls move the working line", () => {
    event({ type: "text", text: "Hello" });
    event({ type: "text", text: " world" });
    event({ type: "tool_call", name: "computer_click", input: { x: 1 } });
    event({ type: "tool_result", name: "computer_click", output: { content: [{ type: "image" }] } });
    event({ type: "notice", text: "Still working" });
    event({ type: "text", text: "\n\nMore" });
    expect(useStore.getState().live.run).toMatchObject({ text: "Hello world\n\nMore", tools: ["computer_click"], last: { name: "computer_click", input: { x: 1 } }, usedComputer: true });
  });

  it("keeps an agent's two sessions in one chat apart: one answering leaves the other's live words", () => {
    const said = (id: string, threadId: string | null) => ({ ...message(id, threadId), author: { kind: "agent", id: "agent" }, parts: [] }) as unknown as Message;
    useStore.setState({ channels: [{ id: "channel", name: "dm", kind: "dm", unread: 0 }] as never, live: { main: { ...run, runId: "main", text: "Counting" }, side: { ...run, runId: "side", threadId: "poster", text: "Drawing" } } });
    useStore.getState().handle({ type: "message", message: said("done", "poster") } as never, false);
    expect(Object.keys(useStore.getState().live)).toEqual(["main"]);
    useStore.getState().handle({ type: "message", message: said("counted", null) } as never, false);
    expect(useStore.getState().live).toEqual({});
  });

  it("files a session's first message as the head of its thread, not as a reply or in the main chat", () => {
    const first = { ...message("poster", "poster"), author: { kind: "user", id: "u" }, parts: [] } as unknown as Message;
    useStore.setState({ channels: [{ id: "channel", name: "dm", kind: "dm", unread: 0 }] as never, messages: { channel: [] }, threads: { poster: [] } });
    useStore.getState().handle({ type: "message", message: first } as never, false);
    expect(useStore.getState()).toMatchObject({ roots: { poster: first }, messages: { channel: [] }, threads: { poster: [] } });
    expect(useStore.getState().replyCounts.poster).toBeUndefined();
  });
});


describe("conversation history", () => {
  it.each([undefined, "root"])("prepends and deduplicates pages independently (%s)", async (threadId) => {
    const key = conversationKey("channel", threadId);
    const limit = threadId ? 200 : 100;
    const latest = Array.from({ length: limit }, (_, i) => message(`m${i}`, threadId));
    vi.mocked(api).mockResolvedValueOnce({ messages: latest });
    const load = () => threadId ? useStore.getState().loadThread("channel", threadId) : useStore.getState().loadChannel("channel");
    await load();
    expect(useStore.getState().hasEarlier[key]).toBe(true);
    expect(useStore.getState().hasEarlier[conversationKey("other")]).toBeUndefined();
    const older = { ...message("older", threadId), createdAt: "2025-12-31T00:00:00.000Z" };
    vi.mocked(api).mockResolvedValueOnce({ messages: [...(threadId ? [message(threadId)] : []), older, latest[0]], replyCounts: { older: 2 } });
    await useStore.getState().loadEarlier("channel", threadId);
    // the cursor is the oldest loaded message's time, which is what the hub compares against
    expect(api).toHaveBeenLastCalledWith("GET", `/api/channels/channel/messages?${threadId ? "thread=root&" : ""}limit=${limit}&before=${encodeURIComponent(latest[0].createdAt)}`);
    const state = useStore.getState();
    expect(threadId ? state.threads[threadId] : state.messages.channel).toEqual([older, ...latest]);
    expect(state.hasEarlier[key]).toBe(false);
    expect(state.replyCounts.older).toBe(2);
    // A reconnect's latest page preserves the history already loaded.
    vi.mocked(api).mockResolvedValueOnce({ messages: latest });
    await load();
    expect(useStore.getState().hasEarlier[key]).toBe(false);
    expect((threadId ? useStore.getState().threads[threadId] : useStore.getState().messages.channel)[0]).toEqual(older);
  });

  it.each([undefined, "root"])("preserves the earlier flag and messages after a transient failure, then retries (%s)", async (threadId) => {
    const key = conversationKey("channel", threadId);
    const latest = [message("latest", threadId)];
    useStore.setState({ hasEarlier: { [key]: true }, ...(threadId ? { threads: { [threadId]: latest } } : { messages: { channel: latest } }) });
    vi.mocked(api).mockRejectedValueOnce(new Error("Offline"));
    await expect(useStore.getState().loadEarlier("channel", threadId)).rejects.toThrow("Offline");
    expect(useStore.getState().hasEarlier[key]).toBe(true);
    expect(useStore.getState().loadErrors[key]).toEqual({ message: "Offline", earlier: true });
    expect(useStore.getState().loadingMessages[key]).toBe(false);
    expect(threadId ? useStore.getState().threads[threadId] : useStore.getState().messages.channel).toEqual(latest);
    vi.mocked(api).mockResolvedValueOnce({ messages: [] });
    await useStore.getState().loadEarlier("channel", threadId);
    expect(useStore.getState().hasEarlier[key]).toBe(false);
    expect(useStore.getState().loadErrors[key]).toBeNull();
  });

  it.each([undefined, "root"])("tracks initial load errors without turning them into an empty conversation (%s)", async (threadId) => {
    const key = conversationKey("channel", threadId);
    const load = () => threadId ? useStore.getState().loadThread("channel", threadId) : useStore.getState().loadChannel("channel");
    vi.mocked(api).mockRejectedValueOnce(new Error("Can't connect"));
    await expect(load()).rejects.toThrow("Can't connect");
    expect(useStore.getState().loadErrors[key]).toEqual({ message: "Can't connect", earlier: false });
    expect(threadId ? useStore.getState().threads[threadId] : useStore.getState().messages.channel).toBeUndefined();
    vi.mocked(api).mockResolvedValueOnce({ messages: [] });
    await load();
    expect(useStore.getState().loadErrors[key]).toBeNull();
  });

  it("lets reconnect recovery await an already running history request", async () => {
    let resolve!: (value: unknown) => void;
    vi.mocked(api).mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    const first = useStore.getState().loadChannel("channel");
    let done = false;
    const second = useStore.getState().loadChannel("channel").then(() => { done = true; });
    await Promise.resolve();
    expect(done).toBe(false);
    const reply = message("reply");
    resolve({ messages: [reply] });
    await Promise.all([first, second]);
    expect(api).toHaveBeenCalledOnce();
    expect(useStore.getState().messages.channel).toEqual([reply]);
  });
});

describe("cached thread roots", () => {
  it("updates roots edited elsewhere, including roots only in the separate cache", () => {
    const root = message("root", "outer");
    useStore.setState({ roots: { root }, threads: { outer: [root], root: [] } });
    const edited = { ...root, body: "Edited elsewhere" };
    useStore.getState().handle({ type: "message_updated", message: edited }, false);
    expect(useStore.getState().roots.root).toEqual(edited);
    expect(useStore.getState().threads.outer).toEqual([edited]);
  });

  it("drops a removed sub-thread root everywhere and marks its panel as deleted", () => {
    const root = message("root", "outer");
    useStore.setState({ roots: { root }, threads: { outer: [root], root: [message("reply", "root")] } });
    useStore.getState().handle({ type: "message_removed", channelId: "channel", threadId: "outer", messageId: "root" }, false);
    expect(useStore.getState().roots.root).toBeUndefined();
    expect(useStore.getState().threads.outer).toEqual([]);
    expect(useStore.getState().removedRoots.root).toBe(true);
  });
});

describe("a message with no words, only what was pointed at", () => {
  it("counts as new in the chat list, and says what it was", () => {
    useStore.setState({ messages: {}, activeChannel: null, channels: [{ id: "channel", unread: 0, last: null } as never] });
    const parts = [{ type: "screen", picks: [{ name: "Export CSV" }, { name: "Prices" }] }] as unknown as Message["parts"];
    useStore.getState().handle({ type: "message", message: { ...message("m"), body: "", parts, author: { kind: "user", id: "someone" } } }, false);
    expect(useStore.getState().channels[0]).toMatchObject({ unread: 1, last: { body: "Pointed at Export CSV and 1 more" } });
  });
});

describe("edited and removed messages elsewhere on screen", () => {
  const quoting = (id: string, of: string) => ({ ...message(id), replyTo: { id: of, author: { kind: "user", id: "u" }, snippet: "old" } } as Message);

  it("marks quotes of a removed message as deleted and refreshes the Chats preview", () => {
    const target = message("target");
    vi.mocked(api).mockResolvedValue([]);
    useStore.setState({ messages: { channel: [target, quoting("q", "target")] }, channels: [{ id: "channel", unread: 0, last: { at: target.createdAt, body: "target" } } as never] });
    useStore.getState().handle({ type: "message_removed", channelId: "channel", threadId: null, messageId: "target" }, false);
    expect(useStore.getState().messages.channel).toHaveLength(1);
    expect(useStore.getState().messages.channel![0].replyTo).toMatchObject({ snippet: "", deleted: true });
    expect(api).toHaveBeenCalledWith("GET", "/api/channels");
  });

  it("carries an edit into quotes and the Chats preview", () => {
    const target = message("target");
    useStore.setState({ messages: { channel: [target, quoting("q", "target")] }, channels: [{ id: "channel", unread: 0, last: { at: target.createdAt, body: "target" } } as never] });
    useStore.getState().handle({ type: "message_updated", message: { ...target, body: "fixed" } }, false);
    expect(useStore.getState().messages.channel![1].replyTo?.snippet).toBe("fixed");
    expect(useStore.getState().channels[0].last?.body).toBe("fixed");
  });
});

describe("nothing changed, nothing re-renders", () => {
  it("tells the same data from different data, all the way down", () => {
    expect(sameData({ a: [1, { b: null }], c: "x" }, { c: "x", a: [1, { b: null }] })).toBe(true);
    expect(sameData({ a: [1, 2] }, { a: [1, 2, 3] })).toBe(false);
    expect(sameData({ a: 1 }, { a: 1, b: undefined })).toBe(false);
    expect(sameData([], {})).toBe(false);
    expect(sameData(null, {})).toBe(false);
    const have = [{ id: "a" }];
    expect(keep(have, [{ id: "a" }])).toBe(have);
    const got = [{ id: "b" }];
    expect(keep(have, got)).toBe(got);
  });

  it("keeps the list it has when a refresh brings the same one, and takes a changed one", async () => {
    const agents = [{ id: "agent", name: "Ada", status: "idle" }] as never;
    useStore.setState({ agents });
    vi.mocked(api).mockImplementation(async (_m, path) => (path === "/api/agents" ? [{ id: "agent", name: "Ada", status: "idle" }] : null));
    await useStore.getState().refreshAgents();
    expect(useStore.getState().agents).toBe(agents);
    vi.mocked(api).mockImplementation(async (_m, path) => (path === "/api/agents" ? [{ id: "agent", name: "Ada", status: "busy" }] : null));
    await useStore.getState().refreshAgents();
    expect(useStore.getState().agents).not.toBe(agents);
    expect(useStore.getState().agents[0].status).toBe("busy");
  });

  it("keeps a message's object when the same message is loaded again, and replaces an edited one", async () => {
    const [a, b] = [message("a"), message("b")];
    vi.mocked(api).mockResolvedValueOnce({ messages: [a, b] });
    await useStore.getState().loadChannel("channel");
    const before = useStore.getState().messages.channel;
    vi.mocked(api).mockResolvedValueOnce({ messages: [{ ...a }, { ...b, body: "edited" }] });
    await useStore.getState().loadChannel("channel");
    const after = useStore.getState().messages.channel;
    expect(after[0]).toBe(before[0]);
    expect(after[1]).not.toBe(before[1]);
    expect(after[1].body).toBe("edited");
  });

  it("leaves the state alone for an event that changes nothing about a run already showing", () => {
    event({ type: "status", text: "Thinking" });
    // the first event of a run always shows it, whatever it is
    expect(useStore.getState().live.run).toMatchObject({ text: "", tools: [] });
    const before = useStore.getState();
    event({ type: "tool_result", name: "shell", output: "Contents" });
    expect(useStore.getState()).toBe(before);
    event({ type: "text", text: "Hi" });
    expect(useStore.getState()).not.toBe(before);
  });

  it("gives who-is-working views the same object while only the words grow", () => {
    event({ type: "status", text: "Thinking" });
    const quiet = liveShape(useStore.getState());
    expect(quiet.run.text).toBe("");
    // the first words change "has it said anything yet"
    event({ type: "text", text: "Hello" });
    const writing = liveShape(useStore.getState());
    expect(writing).not.toBe(quiet);
    event({ type: "text", text: " world" });
    event({ type: "text", text: ", again" });
    expect(liveShape(useStore.getState())).toBe(writing);
    expect(useStore.getState().live.run.text).toBe("Hello world, again");
    // a tool call, another run starting and a run ending all show
    event({ type: "tool_call", name: "shell", input: {} });
    const tool = liveShape(useStore.getState());
    expect(tool).not.toBe(writing);
    expect(tool.run.last).toEqual({ name: "shell", input: {} });
    useStore.getState().handle({ type: "run_event", runId: "other", agentId: "agent2", channelId: "channel", event: { type: "text", text: "x" } }, false);
    const two = liveShape(useStore.getState());
    expect(Object.keys(two)).toEqual(["run", "other"]);
    useStore.setState({ live: {} });
    expect(liveShape(useStore.getState())).toEqual({});
  });
});
