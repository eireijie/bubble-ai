import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false, usePrefersDark: () => true }));
vi.mock("../src/voice/outgoing.ts", () => ({ postSaid: vi.fn(async () => ({})), glanceFirst: vi.fn() }));
vi.mock("../src/router.ts", async (original) => ({ ...(await original<typeof import("../src/router.ts")>()), go: vi.fn() }));
const keepWords = vi.hoisted(() => vi.fn(() => true));
vi.mock("../src/drafts.ts", async (original) => ({ ...(await original<typeof import("../src/drafts.ts")>()), keepWords }));
vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
const bridge = { start: vi.fn(async (): Promise<unknown> => ({ id: 1 })), speaking: vi.fn() };
vi.stubGlobal("window", { wispDesktop: { live: bridge }, addEventListener() {}, removeEventListener() {} });
vi.stubGlobal("location", { hash: "#/c/dm1" });

import { carriedWork, carryWork } from "../src/api.ts";
import type { LiveRun } from "../src/store.ts";
import { useStore } from "../src/store.ts";
import { go } from "../src/router.ts";
import { INITIAL_CALL, callPhase, type CallState } from "../src/voice/call.ts";
import { barState, liveShown, liveStarted, macCommand, onHangUp, OWN_WORDS } from "../src/voice/macBar.ts";
import { endCall, showAsk, startCall, useLive } from "../src/voice/live.ts";
import type { LiveNow } from "../src/voice/macWork.ts";
import { postSaid } from "../src/voice/outgoing.ts";
import { startLive, useLiveNote } from "../src/voice/startLive.tsx";

// The bar over the Mac while its screen is shared: the words the page sends, and what its buttons do here.

const scout = { id: "a1", name: "Scout", handle: "scout", status: "online", settings: {} };
const bex = { id: "a2", name: "Bex", handle: "bex", status: "online", settings: {} };
const channels = [{ id: "dm1", kind: "dm", name: "dm:me:a1", settings: {} }, { id: "team", kind: "channel", name: "Ops", agentIds: ["a2", "a1"], settings: {} }];
const session = (over: Partial<LiveNow> = {}): LiveNow => ({ id: 1, agentId: "a1", agentName: "Scout", channelId: "dm1", mention: false, voice: false, mode: "watch", surface: { kind: "display", id: "1" }, paused: false, ...over });
const controls = () => ({ mute: vi.fn(), retry: vi.fn(), type: vi.fn(() => true), answered: vi.fn(), stopWork: vi.fn(), voice: vi.fn(), sample: vi.fn(() => () => {}) });
const live = (patch: Partial<CallState> = {}): CallState => { const s = { ...INITIAL_CALL, ready: true, startedAt: 1000, ...patch }; return { ...s, phase: callPhase(s) }; };
const run = (over: Partial<LiveRun> = {}) => ({ runId: "r", agentId: "a1", channelId: "dm1", threadId: null, threadPath: [], text: "", tools: [], last: { name: "WebSearch", input: {} }, usedComputer: false, ...over }) as LiveRun;
const onCall = (s = session(), c = controls()) => {
  startCall({ agentId: s.agentId, channelId: s.channelId, mention: s.mention });
  useLive.setState({ state: live(), controls: c });
  return c;
};

beforeEach(() => {
  useStore.setState({ agents: [scout, bex] as never, channels: channels as never, live: {}, approvals: {}, connected: true, me: { role: "owner", user: { id: "me" } } as never });
});
afterEach(() => {
  endCall();
  useLive.setState({ record: null, sharing: null, quiet: false });
  useLiveNote.setState({ text: "" });
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  vi.stubGlobal("window", { wispDesktop: { live: bridge }, addEventListener() {}, removeEventListener() {} });
  vi.stubGlobal("location", { hash: "#/c/dm1" });
});

describe("the bar's words", () => {
  it("say what the agent is doing in that chat when there's no call, so a shared screen's bar is alive too", () => {
    expect(barState(session())!.bar).toMatchObject({ name: "Scout", line: "", said: "", voice: false, quiet: false, types: true, ready: false, offline: false, mood: "awake" });
    useStore.setState({ live: { r: run(), other: run({ runId: "o", channelId: "team" }) } });
    expect(barState(session())!.bar).toMatchObject({ line: "Scout is searching the web", mood: "working" });
    useStore.setState({ agents: [{ ...scout, status: "offline" }] as never });
    expect(barState(session())!.bar).toMatchObject({ line: "Scout is asleep", offline: true, mood: "asleep" });
  });

  it("are the call's while there is one, with its voice and whether that's off", () => {
    onCall();
    useLive.setState({ state: live({ userCaption: "Add it up", agentCaption: "Twelve hundred." }), quiet: true });
    expect(barState(session())!.bar).toMatchObject({ said: "Add it up", line: "Twelve hundred.", voice: true, quiet: true, ready: true });
    // a call with someone else is not this bar's
    startCall({ agentId: "a2", channelId: "team", mention: true });
    expect(barState(session())!.bar).toMatchObject({ voice: false, line: "" });
  });

  it("carry the question it's waiting on, and take an answer to that one only", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ id: "q1", status: "approved" }))));
    useStore.setState({ approvals: { q1: { id: "q1", agentId: "a1", channelId: "dm1", status: "pending", createdAt: "2026-01-01", summary: "Send it?" } as never } });
    expect(barState(session())!.ask).toEqual({ id: "q1", summary: "Send it?", plain: true, spoken: false });
    macCommand({ type: "answer", id: "older", yes: true }, session(), false);
    expect(fetch).not.toHaveBeenCalled();
    macCommand({ type: "answer", id: "q1", yes: true }, session(), false);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/approvals/q1/decide", expect.objectContaining({ body: JSON.stringify({ approve: true }) })));
  });
});

describe("a question on the bar during a call", () => {
  const asked = (id: string, threadId: string | null, createdAt: string) => ({ id, agentId: "a1", channelId: "dm1", threadId, status: "pending", createdAt, summary: id }) as never;
  it("is this call's own before another job's, and only that one can be answered out loud or is waited for", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => new Response(JSON.stringify({ id: url.split("/")[3], status: "approved" }))));
    const c = onCall();
    const now = new Date().toISOString();
    useStore.setState({ approvals: { email: asked("email", null, now), rent: asked("rent", "job", new Date(Date.now() + 1000).toISOString()) } });
    showAsk("email", now, true);
    vi.useFakeTimers({ now: Date.now() + 2000 });
    expect(barState(session())!.ask).toEqual({ id: "email", summary: "email", plain: true, spoken: true });
    vi.useRealTimers();
    macCommand({ type: "answer", id: "email", yes: true }, session(), false);
    await vi.waitFor(() => expect(c.answered).toHaveBeenCalledTimes(1));
    // the other job's comes up in its place, before the page has caught up
    expect(barState(session())!.ask).toEqual({ id: "rent", summary: "rent", plain: true, spoken: false });
    macCommand({ type: "answer", id: "rent", yes: true }, session(), false);
    await vi.waitFor(() => expect(useStore.getState().approvals.rent).toEqual({ id: "rent", status: "approved" }));
    await Promise.resolve();
    expect(c.answered).toHaveBeenCalledTimes(1);
    // without a call it's the newest
    endCall();
    useStore.setState({ approvals: { email: asked("email", null, now), rent: asked("rent", "job", new Date(Date.now() + 1000).toISOString()) } });
    expect(barState(session())!.ask).toMatchObject({ id: "rent", spoken: false });
  });
});

describe("the bar's buttons", () => {
  it("mute starts a call in that chat when there's none, else mutes it", () => {
    macCommand({ type: "mute" }, session({ channelId: "team", mention: true }), false);
    expect(useLive.getState().call).toMatchObject({ agentId: "a1", channelId: "team", mention: true });
    const c = controls();
    useLive.setState({ controls: c });
    macCommand({ type: "mute" }, session({ channelId: "team", mention: true }), false);
    expect(c.mute).toHaveBeenCalledOnce();
  });

  it("speaker turns its voice off and on, only on a call", () => {
    macCommand({ type: "speaker" }, session(), false);
    expect(useLive.getState().quiet).toBe(false);
    onCall();
    macCommand({ type: "speaker" }, session(), false);
    expect(useLive.getState().quiet).toBe(true);
    macCommand({ type: "speaker" }, session(), false);
    expect(useLive.getState().quiet).toBe(false);
  });

  it("say goes into the call, or into the chat, mentioning the agent in a team", () => {
    const c = onCall();
    macCommand({ type: "say", text: "Add it up" }, session(), false);
    expect(c.type).toHaveBeenCalledWith("Add it up");
    expect(postSaid).not.toHaveBeenCalled();
    endCall();
    macCommand({ type: "say", text: "Add it up" }, session({ channelId: "team", mention: true }), false);
    expect(postSaid).toHaveBeenCalledWith({ channelId: "team", agentId: "a1", body: "@scout Add it up" });
  });

  it("words that couldn't be sent wait in the chat's message box, and the bar says so", async () => {
    vi.mocked(postSaid).mockRejectedValueOnce(new Error("offline"));
    macCommand({ type: "say", text: "Why is this one so much higher than last month?" }, session(), false);
    await vi.waitFor(() => expect(useLiveNote.getState().text).toBe("Couldn't send your message, so it's in the chat's message box: offline"));
    expect(keepWords.mock.calls).toEqual([["dm1", "Why is this one so much higher than last month?"]]);
    // its own words (Carry on…) aren't theirs to keep
    vi.mocked(postSaid).mockRejectedValueOnce(new Error("offline"));
    macCommand({ type: "own" }, session(), true);
    await vi.waitFor(() => expect(useLiveNote.getState().text).toBe("Couldn't send your message: offline"));
    expect(keepWords).toHaveBeenCalledTimes(1);
    // where nothing can be kept, the bar doesn't say it was
    vi.mocked(postSaid).mockRejectedValueOnce(new Error("offline"));
    keepWords.mockReturnValueOnce(false);
    macCommand({ type: "say", text: "And this?" }, session(), false);
    await vi.waitFor(() => expect(keepWords).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(useLiveNote.getState().text).toBe("Couldn't send your message: offline"));
  });

  it("another session of that agent's in the same chat isn't what it's doing here", () => {
    useStore.setState({ live: { r: run({ threadId: "m9" }) } });
    expect(barState(session())!.bar).toMatchObject({ line: "", mood: "awake" });
    macCommand({ type: "own" }, session(), false);
    // nor is a question it asks them there
    useStore.setState({ approvals: { q: { id: "q", agentId: "a1", channelId: "dm1", threadId: "m9", status: "pending", summary: "Send it?", createdAt: "2026-12-26T00:00:00Z" } } as never });
    macCommand({ type: "own" }, session(), false);
    expect(postSaid).not.toHaveBeenCalled();
    // unless it's at work on this Mac from there: then that's where it carries on, also during a call
    useStore.setState({ approvals: {}, live: { r: run({ threadId: "m9", tools: ["mcp__wisp__screen_see"] }) } });
    onCall();
    macCommand({ type: "own" }, session(), false);
    expect(postSaid).toHaveBeenCalledWith({ channelId: "dm1", agentId: "a1", body: OWN_WORDS, threadId: "m9" });
  });

  it("own tells it to carry on only when it was in the middle of something or was asked something", () => {
    carryWork("w1.key-secret0");
    macCommand({ type: "own" }, session(), false);
    expect(postSaid).not.toHaveBeenCalled();
    // leaving this Mac, nothing said after goes with its key
    expect(carriedWork()).toBeNull();
    macCommand({ type: "own" }, session(), true);
    expect(postSaid).toHaveBeenLastCalledWith({ channelId: "dm1", agentId: "a1", body: OWN_WORDS });
    vi.mocked(postSaid).mockClear();
    useStore.setState({ live: { r: run() } });
    macCommand({ type: "own" }, session(), false);
    expect(postSaid).toHaveBeenCalledOnce();
    // on a call it's said into the call
    useStore.setState({ live: {} });
    const c = onCall();
    useLive.setState({ state: live({ waiting: true }) });
    macCommand({ type: "own" }, session(), false);
    expect(c.type).toHaveBeenCalledWith(OWN_WORDS);
  });

  it("stop ends the call in that chat and leaves its page", () => {
    const c = onCall();
    vi.stubGlobal("location", { hash: "#/c/dm1/call" });
    macCommand({ type: "stop" }, session(), false);
    expect(c.stopWork).toHaveBeenCalledOnce();
    expect(useLive.getState().call).toBeNull();
    expect(go).toHaveBeenCalledWith({ view: "chat", channelId: "dm1", threadId: null });
  });

  it("their keys or menu start a live session with the agent, in its chat", async () => {
    macCommand({ type: "live", agentId: "a1" }, null, false);
    await vi.waitFor(() => expect(bridge.start).toHaveBeenCalledWith({ agentId: "a1", agentName: "Scout", channelId: "dm1", mention: false, voice: true }));
    startCall({ agentId: "a2", channelId: "team", mention: true });
    macCommand({ type: "live" }, null, false);
    await vi.waitFor(() => expect(bridge.start).toHaveBeenLastCalledWith({ agentId: "a2", agentName: "Bex", channelId: "team", mention: true, voice: true }));
  });
});

describe("starting and ending in the page", () => {
  it("starts the call of a live session, on its page when the chat's call page calls that agent", () => {
    liveStarted(session({ voice: true }));
    expect(useLive.getState().call).toMatchObject({ agentId: "a1", channelId: "dm1" });
    expect(go).toHaveBeenCalledWith({ view: "chat", channelId: "dm1", threadId: null, call: true });
    vi.mocked(go).mockClear();
    // a team's call page would call its lead instead
    liveStarted(session({ voice: true, channelId: "team", mention: true }));
    expect(useLive.getState().call).toMatchObject({ agentId: "a1", channelId: "team" });
    expect(go).not.toHaveBeenCalled();
  });

  it("starts no call for a shared screen, and says the hub's note", () => {
    liveStarted(session(), "Scout's model isn't on your computer.");
    expect(useLive.getState().call).toBeNull();
    expect(useLiveNote.getState().text).toBe("Scout's model isn't on your computer.");
    // the window that shows it may be hidden, so the bar says it too
    expect(barState(session())!.bar.line).toBe("Scout's model isn't on your computer.");
    onCall();
    expect(barState(session())!.bar.line).toBe("Scout's model isn't on your computer.");
  });

  it("turns the voice back on when the sharing is over", () => {
    useLive.setState({ quiet: true });
    liveShown(session());
    expect(useLive.getState()).toMatchObject({ sharing: session(), quiet: true });
    liveShown(null);
    expect(useLive.getState()).toMatchObject({ sharing: null, quiet: false });
  });

  it("hears a call end, or give way to another", () => {
    const hung = vi.fn();
    const off = onHangUp(hung);
    onCall();
    useLive.setState({ seconds: 3 });
    expect(hung).not.toHaveBeenCalled();
    startCall({ agentId: "a2", channelId: "team", mention: true });
    expect(hung).toHaveBeenLastCalledWith(expect.objectContaining({ agentId: "a1", channelId: "dm1" }));
    endCall();
    expect(hung).toHaveBeenLastCalledWith(expect.objectContaining({ agentId: "a2" }));
    off();
  });

  it("says why it can't start, and nothing when they cancel", async () => {
    const who = { agent: scout, channelId: "dm1", mention: false, voice: false };
    const say = async (answer: unknown) => {
      useLiveNote.setState({ text: "old" });
      bridge.start.mockResolvedValueOnce(answer);
      await startLive(who);
      return useLiveNote.getState().text;
    };
    expect(await say({ id: 3 })).toBe("");
    expect(await say({ cancelled: true })).toBe("");
    expect(await say({ needs: true })).toBe("");
    expect(await say({ why: "Not on Windows yet" })).toBe("Not on Windows yet");
    expect(await say(null)).toBe("Click Bubble AI's window, then try again.");
    expect(bridge.start).toHaveBeenLastCalledWith({ agentId: "a1", agentName: "Scout", channelId: "dm1", mention: false, voice: false });
    // an older Mac app has no way to share
    vi.stubGlobal("window", { wispDesktop: {} });
    await startLive(who);
    expect(useLiveNote.getState().text).toBe("Update Bubble AI on this Mac to share your screen.");
  });
});
