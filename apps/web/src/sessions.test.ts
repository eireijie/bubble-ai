import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "@bubble-ai/core";

const h = vi.hoisted(() => ({ api: vi.fn(), goReplace: vi.fn(), hash: "" }));
vi.mock("./api.ts", async (original) => ({ ...(await original<typeof import("./api.ts")>()), api: h.api, observeEvents: () => () => {} }));
vi.mock("./router.ts", async (original) => ({ ...(await original<typeof import("./router.ts")>()), goReplace: h.goReplace }));

vi.mock("./theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false, useAppearance: () => ({ resolvedMode: "dark" }) }));

import { chatUnread, sessionTitle, splitAgentSessions, startSession } from "./sessions.ts";
import { useWorking } from "./working.ts";

const session = (id: string, over: Partial<Session> = {}): Session => ({
  id, runId: `run-${id}`, agentId: "scout", agentName: "Scout", agentHandle: "scout", channelId: "dm", threadId: id, channelName: "", dm: true,
  title: id, asked: id, last: null, state: "done", note: null, app: { harness: "claude-code", label: "Claude Code", model: null }, device: null,
  startedAt: "2026-12-23T10:00:00Z", finishedAt: null, lastActivityAt: "2026-12-23T10:00:00Z", step: null, tokens: null, subAgents: [], background: false, retryable: false, steerable: false, ...over,
});

beforeEach(() => {
  h.api.mockReset().mockResolvedValue({ sessions: [] });
  h.goReplace.mockReset();
  useWorking.getState().reset();
  useWorking.setState({ watched: {} });
  vi.stubGlobal("location", { hash: "#/c/dm/new/sessions" });
});

describe("an agent's sessions", () => {
  it("lists what's going on oldest first, the rest newest first, and leaves its own checks out", () => {
    const list = [
      session("b", { state: "working", startedAt: "2026-12-23T11:00:00Z" }),
      session("a", { state: "paused", startedAt: "2026-12-23T09:00:00Z" }),
      session("old", { lastActivityAt: "2026-12-20T10:00:00Z" }),
      session("new"),
      session("check", { background: true, state: "working" }),
      session("fern", { agentId: "fern", state: "working" }),
    ];
    const { going, done } = splitAgentSessions(list, "scout");
    expect(going.map((s) => s.id)).toEqual(["a", "b"]);
    expect(done.map((s) => s.id)).toEqual(["new", "old"]);
  });

  it("calls a team one by its words without the @name", () => {
    expect(sessionTitle(session("x", { title: "@scout check the stall", dm: false }))).toBe("check the stall");
    expect(sessionTitle(session("x", { title: "", asked: "" }))).toBe("Session");
  });

  it("keeps an agent's old sessions when the whole list is loaded again", async () => {
    h.api.mockImplementation(async (_m: string, url: string) => ({ sessions: url.includes("agent=scout") ? [session("old")] : [session("new")] }));
    await useWorking.getState().loadAgent("scout");
    await useWorking.getState().load();
    expect(useWorking.getState().sessions!.map((s) => s.id).sort()).toEqual(["new", "old"]);
  });

  it("reads one once, and it stops being unread at once", () => {
    h.api.mockReturnValue(new Promise(() => {}));
    useWorking.setState({ sessions: [session("s1", { unread: true })] });
    useWorking.getState().markRead("s1");
    useWorking.getState().markRead("s1");
    expect(useWorking.getState().sessions![0]!.unread).toBeUndefined();
    expect(h.api.mock.calls).toEqual([["POST", "/api/sessions/s1/read", {}]]);
  });

  it("makes the chat unread when only a session in it is", () => {
    expect(chatUnread(0, true)).toBe(1);
    expect(chatUnread(3, true)).toBe(3);
    expect(chatUnread(undefined, false)).toBe(0);
  });
});

describe("a new session", () => {
  it("sends the first words and turns the empty page into the session", async () => {
    h.api.mockResolvedValue({ channelId: "dm", threadId: "m9", sessions: [] });
    await startSession("scout", "dm", "Make a poster");
    expect(h.api).toHaveBeenCalledWith("POST", "/api/agents/scout/sessions", { text: "Make a poster" });
    expect(h.goReplace).toHaveBeenCalledWith({ view: "chat", channelId: "dm", threadId: "m9", sessions: true });
  });

  it("leaves you where you are if you moved on", async () => {
    h.api.mockResolvedValue({ channelId: "dm", threadId: "m9", sessions: [] });
    vi.stubGlobal("location", { hash: "#/c/other" });
    await startSession("scout", "dm", "Make a poster", ["f1"]);
    expect(h.api).toHaveBeenCalledWith("POST", "/api/agents/scout/sessions", { text: "Make a poster", fileIds: ["f1"] });
    expect(h.goReplace).not.toHaveBeenCalled();
  });

  it("passes the server's no to the message box, which keeps the words", async () => {
    h.api.mockRejectedValue(new Error("You can't ask Scout."));
    await expect(startSession("scout", "dm", "Hi")).rejects.toThrow("You can't ask Scout.");
    expect(h.goReplace).not.toHaveBeenCalled();
  });
});
