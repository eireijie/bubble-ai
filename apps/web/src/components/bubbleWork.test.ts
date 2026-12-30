import { describe, expect, it } from "vitest";
import type { WorkKind } from "./agentActivity.ts";
import { FACE_FOR, KIND_STATE, STATES, STUCK_AFTER, WAKING_FOR, workState } from "./bubbleWork.ts";
import { CLIP_DATA } from "./bubbleClips.ts";
import { TOOL_LINGER, doingAt, note } from "./bubbleSequence.ts";

describe("which look each kind of work gets", () => {
  const kinds: WorkKind[] = ["memory-read", "memory-write", "computer", "mac", "screen", "help", "edit", "read", "find", "command", "web-search", "browse", "approval", "routine", "tasks", "plan", "post", "delegate", "discuss", "other"];

  it("has a look for every kind of work", () => {
    expect(Object.keys(KIND_STATE).sort()).toEqual([...kinds].sort());
  });

  it("planning is thinking: the body becomes the middle of three dots", () => {
    expect(KIND_STATE.plan).toBe("thinking");
    expect(STATES.thinking.morph).toBe("thinking");
    expect(workState("TodoWrite")).toBe("thinking");
    // nothing yet: thinking
    expect(workState(null)).toBe("thinking");
  });

  it("finding, searching the web and reading memory are searching, with a face", () => {
    for (const k of ["find", "web-search", "memory-read"] as WorkKind[]) expect(KIND_STATE[k]).toBe("searching");
    expect(STATES.searching.morph).toBeUndefined();
    expect(workState("Grep")).toBe("searching");
    expect(workState("WebSearch")).toBe("searching");
    expect(workState("mcp__wisp__memory_search")).toBe("searching");
  });

  it("waiting for an OK, for help, or on a command is waiting, with a face", () => {
    expect(KIND_STATE.approval).toBe("waiting");
    expect(KIND_STATE.help).toBe("waiting");
    expect(STATES.waiting.morph).toBeUndefined();
    expect(workState("approval_request")).toBe("waiting");
    expect(workState("computer_ask_human")).toBe("waiting");
    expect(workState("BashOutput")).toBe("waiting");
    expect(workState("Bash")).toBe("running");
  });

  it("the pencil is only for a file or a note being written", () => {
    for (const k of kinds) expect(KIND_STATE[k] === "writing").toBe(k === "edit" || k === "memory-write");
    expect(STATES.writing.morph).toBe("writing");
    expect(workState("Edit")).toBe("writing");
    expect(workState("routine_save")).toBe("working");
  });

  it("only the dots and the pencil turn the body into something else", () => {
    for (const [name, look] of Object.entries(STATES)) expect(!!look.morph).toBe(name === "thinking" || name === "writing");
  });

  it("reading, using the computer and talking to another agent have their own moves", () => {
    expect(workState("Read")).toBe("reading");
    expect(workState("WebFetch")).toBe("reading");
    expect(workState("computer_click")).toBe("computing");
    expect(workState("mcp__wisp__mac_do")).toBe("computing");
    expect(workState("mcp__wisp__screen_see")).toBe("reading");
    for (const k of ["post", "delegate", "discuss"] as WorkKind[]) expect(KIND_STATE[k]).toBe("chatting");
    const sets = [STATES.reading, STATES.searching, STATES.running, STATES.chatting, STATES.waiting].map((l) => [...l.clips].sort().join());
    expect(new Set(sets).size).toBe(sets.length);
  });

  it("writing the reply is the reference's writing-the-reply look, and wins over a tool", () => {
    expect(workState("WebSearch", true)).toBe("streaming");
    expect(STATES.streaming.clips).toEqual(["writeA", "writeB", "writeC", "rock"]);
    expect(STATES.streaming.morph).toBeUndefined();
  });
});

describe("the state table", () => {
  it("done: the two celebration clips in order, a happy face, then back to rest", () => {
    expect(STATES.finished).toEqual({ clips: ["doneB", "doneA"], face: "happy", next: "idle" });
    expect(CLIP_DATA.doneB.d + CLIP_DATA.doneA.d).toBeCloseTo(5.5, 6);
  });
  it("failed: the slump clip, with a sad face of its own; then rest", () => {
    expect(STATES.failed).toEqual({ clips: ["stopB"], next: "idle" });
    expect(CLIP_DATA.stopB.expr[0]).toEqual([0, "sad"]);
    expect(CLIP_DATA.stopB.d).toBe(3);
  });
  it("stuck: drowsy after two minutes, with the sleepy face of its clip", () => {
    expect(STUCK_AFTER).toBe(120);
    expect(STATES.drowsy.clips).toEqual(["stopC"]);
    expect(CLIP_DATA.stopC.expr[0]).toEqual([0, "sleepy"]);
  });
  it("waking is a surprised face for 1.6 s; listening is calm; sleeping is sleepy", () => {
    expect(STATES.waking).toMatchObject({ face: "surprised", next: "idle", hold: 1.6 });
    expect(WAKING_FOR).toBe(1.6);
    expect(STATES.listening.face).toBe("calm");
    expect(STATES.sleeping.face).toBe("sleepy");
  });
  it("curious is inspecting, can't continue is confused, annoyed is squinted", () => {
    expect(STATES.curious.face).toBe("inspecting");
    expect(FACE_FOR.confused).toBe("confused");
    expect(CLIP_DATA.stopA.expr.some(([, f]) => f === "confused")).toBe(true);
    expect(STATES.annoyed.face).toBe("squinted");
  });
  it("what triggers each face", () => {
    expect(FACE_FOR).toMatchObject({ finished: "happy", failed: "sad", drowsy: "sleepy", listening: "calm", waking: "surprised", curious: "inspecting", confused: "confused", annoyed: "squinted" });
  });
});

describe("what a run is doing right now, from its events", () => {
  it("the tool while it runs, then thinking a moment after its result; writing once words come", () => {
    note("r1", { type: "tool_call", name: "Edit" }, 10);
    expect(doingAt("r1", 60)).toMatchObject({ tool: "Edit", writing: false });
    note("r1", { type: "tool_result", name: "Edit" }, 60);
    expect(doingAt("r1", 60 + TOOL_LINGER - 0.1)).toMatchObject({ tool: "Edit", writing: false });
    // nothing is being edited any more: no pencil
    expect(doingAt("r1", 60 + TOOL_LINGER + 0.1)).toMatchObject({ tool: null, writing: false });
    note("r1", { type: "text" }, 70);
    expect(doingAt("r1", 71)).toMatchObject({ tool: null, writing: true });
    note("r1", { type: "tool_call", name: "Grep" }, 72);
    expect(doingAt("r1", 73)).toMatchObject({ tool: "Grep", writing: false });
    expect(doingAt("never", 1)).toBeNull();
  });
});
