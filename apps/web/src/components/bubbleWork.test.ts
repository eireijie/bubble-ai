import { describe, expect, it } from "vitest";
import type { WorkKind } from "./agentActivity.ts";
import { FACE_FOR, KIND_STATE, STATES, STUCK_AFTER, WAKING_FOR, workState } from "./bubbleWork.ts";
import { CLIP_DATA } from "./bubbleClips.ts";

describe("which look each kind of work gets", () => {
  const kinds: WorkKind[] = ["memory-read", "memory-write", "computer", "help", "edit", "read", "find", "command", "web-search", "browse", "approval", "routine", "tasks", "plan", "post", "delegate", "discuss", "other"];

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

  it("finding, searching the web and reading memory are searching: rings going out", () => {
    for (const k of ["find", "web-search", "memory-read"] as WorkKind[]) expect(KIND_STATE[k]).toBe("searching");
    expect(STATES.searching.morph).toBe("searching");
    expect(workState("Grep")).toBe("searching");
    expect(workState("WebSearch")).toBe("searching");
    expect(workState("mcp__wisp__memory_search")).toBe("searching");
  });

  it("waiting for an OK, or for help: five dots circling, and a command that is being waited on", () => {
    expect(KIND_STATE.approval).toBe("waiting");
    expect(KIND_STATE.help).toBe("waiting");
    expect(STATES.waiting.morph).toBe("waiting");
    expect(workState("approval_request")).toBe("waiting");
    expect(workState("computer_ask_human")).toBe("waiting");
    expect(workState("BashOutput")).toBe("waiting");
    // a plain command is busy
    expect(workState("Bash")).toBe("working");
  });

  it("editing, writing memory and saving a routine are a pencil scribbling", () => {
    for (const k of ["edit", "memory-write", "routine"] as WorkKind[]) expect(KIND_STATE[k]).toBe("writing");
    expect(STATES.writing.morph).toBe("writing");
    expect(workState("Edit")).toBe("writing");
  });

  it("posting, handing off and discussing are busy moves: there is no shoot-off look", () => {
    for (const k of ["post", "delegate", "discuss"] as WorkKind[]) expect(KIND_STATE[k]).toBe("working");
    expect((STATES as Record<string, unknown>).sending).toBeUndefined();
  });

  it("reading, browsing, using the computer and anything else keep the face and the busy body moves", () => {
    for (const k of ["read", "browse", "computer", "other", "tasks", "command", "post", "delegate", "discuss"] as WorkKind[]) {
      const s = KIND_STATE[k];
      expect(["reading", "working"]).toContain(s);
      expect(STATES[s].morph).toBeUndefined();
      expect(STATES[s].clips).toEqual(["busyA", "busyB", "busyC", "busyD", "busyE", "busyF"]);
    }
  });

  it("writing the reply is the reference's writing-the-reply look, and wins over a tool", () => {
    expect(workState("WebSearch", true)).toBe("streaming");
    expect(STATES.streaming.clips).toEqual(["writeA", "writeB", "writeC"]);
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
