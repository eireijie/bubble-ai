import { describe, expect, it } from "vitest";
import { MAX_SUBAGENTS, applySessionEvent, applySubAgent, compareSessions, endSubAgents, parseSessionId, plainStep, sessionId, sessionState, type Session, type SubAgent } from "@bubble-ai/core";

const at = "2026-12-21T10:00:00Z";
const later = "2026-12-21T10:01:00Z";
const report = (id: string, more: object = {}) => ({ type: "subagent" as const, id, ...more });

describe("a session's state", () => {
  it("comes from its run, and from what's waiting on a person", () => {
    expect(sessionState({ status: "queued" }, true)).toBe("queued");
    expect(sessionState({ status: "running" }, false)).toBe("working");
    expect(sessionState({ status: "running" }, true)).toBe("waiting");
    expect(sessionState({ status: "done" }, true)).toBe("waiting");
    expect(sessionState({ status: "done" }, false)).toBe("done");
    expect(sessionState({ status: "failed", error: "quota" }, true)).toBe("failed");
    expect(sessionState({ status: "cancelled" }, false)).toBe("stopped");
    expect(sessionState({ status: "failed", error: "cancelled" }, false)).toBe("stopped");
    expect(sessionState({ status: "failed", error: "stopped: mini was paused" }, false)).toBe("stopped");
  });

  it("is paused when a person paused it, whatever its run says, and sorts before the queue", () => {
    for (const status of ["queued", "cancelled"]) expect(sessionState({ status, paused: true }, true)).toBe("paused");
    const at = (id: string, state: Session["state"]) => ({ id, state, lastActivityAt: "2026-01-01" });
    expect([at("d", "done"), at("q", "queued"), at("p", "paused"), at("w", "waiting")].sort(compareSessions).map((x) => x.id)).toEqual(["w", "p", "q", "d"]);
  });

  it("has an id that says who and where, and reads back", () => {
    for (const threadId of [null, "msg_1"]) expect(parseSessionId(sessionId("agt_1", "chn_1", threadId))).toEqual({ agentId: "agt_1", channelId: "chn_1", threadId });
    for (const bad of ["", "a~b", "a~b~c~d", "~b~"]) expect(parseSessionId(bad), bad).toBeNull();
  });

  it("lists working first, then waiting for you, then queued, then the rest by newest", () => {
    const s = (id: string, state: Session["state"], lastActivityAt: string) => ({ id, state, lastActivityAt });
    const list = [s("old", "done", at), s("new", "failed", later), s("q", "queued", later), s("w", "waiting", at), s("busy", "working", at)];
    expect(list.sort(compareSessions).map((x) => x.id)).toEqual(["busy", "w", "q", "new", "old"]);
  });
});

describe("sub-agents", () => {
  it("are made only by a report that says who or what, move on, and stay ended", () => {
    expect(applySubAgent([], report("x", { step: "Reading" }), at).changed).toBeNull();
    let { list } = applySubAgent([], report("x", { task: "look" }), at);
    expect(list).toEqual([{ id: "x", name: "Sub-agent", task: "look", state: "working", startedAt: at, endedAt: null, step: null }]);
    list = applySubAgent(list, report("x", { name: "explorer", step: "Reading" }), at).list;
    list = applySubAgent(list, report("x", { state: "done", tokens: 7 }), later).list;
    expect(list[0]).toMatchObject({ name: "explorer", state: "done", endedAt: later, step: "Reading", tokens: 7 });
    const after = applySubAgent(list, report("x", { state: "working", step: "more" }), later);
    expect(after.changed).toBeNull();
    expect(after.list).toBe(list);
  });

  it("are capped, and the ones still working stop when the run ends", () => {
    let list: SubAgent[] = [];
    for (let i = 0; i < MAX_SUBAGENTS + 5; i++) list = applySubAgent(list, report(`s${i}`, { name: "n" }), at).list;
    expect(list).toHaveLength(MAX_SUBAGENTS);
    const done = applySubAgent(list, report("s0", { state: "done" }), at).list;
    const ended = endSubAgents(done, later);
    expect(ended[0]).toMatchObject({ state: "done", endedAt: at });
    expect(ended[1]).toMatchObject({ state: "stopped", endedAt: later });
  });
});

describe("the current step in plain words", () => {
  it("names the work, not the tool", () => {
    expect(plainStep("Edit", { file_path: "/x/y/hub.ts" })).toBe("Editing hub.ts");
    expect(plainStep("Bash", { command: "npm test" })).toBe("Running a command");
    expect(plainStep("Bash", { command: "npm test", description: "Run the tests" })).toBe("Run the tests");
    expect(plainStep("mcp__wisp__memory_search")).toBe("Checking memory");
    expect(plainStep("wisp.computer_click")).toBe("Using its computer");
    expect(plainStep("linear.list_issues")).toBe("Using linear");
    expect(plainStep("execute: ls -la")).toBe("Running a command");
    expect(plainStep("Agent")).toBe("Starting a sub-agent");
    expect(plainStep("something_new")).toBe("Using a tool");
  });
});

describe("a client's list kept from the live events", () => {
  const session = (id: string, state: Session["state"], lastActivityAt: string): Session => ({
    id,
    runId: `run-${id}`,
    agentId: "a",
    agentName: "A",
    agentHandle: "a",
    channelId: "c",
    threadId: null,
    channelName: "c",
    dm: true,
    title: "",
    asked: "",
    last: null,
    state,
    note: null,
    app: { harness: "codex", label: "Codex", model: null },
    device: null,
    startedAt: at,
    finishedAt: null,
    lastActivityAt,
    step: null,
    tokens: null,
    subAgents: [],
    background: false,
    retryable: false,
    steerable: false,
  });

  it("adds, replaces, moves on and removes, and ignores a step from another run", () => {
    let list = applySessionEvent([], { type: "session_changed", session: session("one", "done", later) });
    list = applySessionEvent(list, { type: "session_changed", session: session("two", "working", at) });
    expect(list.map((s) => s.id)).toEqual(["two", "one"]);
    const sub: SubAgent = { id: "x", name: "n", task: "", state: "working", startedAt: at, endedAt: null, step: null };
    list = applySessionEvent(list, { type: "session_progress", id: "two", runId: "run-two", step: "Reading", lastActivityAt: later, subAgents: [sub] });
    list = applySessionEvent(list, { type: "session_progress", id: "two", runId: "run-two", step: "Editing", lastActivityAt: later, subAgents: [{ ...sub, state: "done" }] });
    expect(list[0]).toMatchObject({ step: "Editing", subAgents: [{ id: "x", state: "done" }] });
    expect(applySessionEvent(list, { type: "session_progress", id: "two", runId: "run-old", step: "no", lastActivityAt: later })).toBe(list);
    expect(applySessionEvent(list, { type: "session_removed", id: "two" }).map((s) => s.id)).toEqual(["one"]);
  });
});
