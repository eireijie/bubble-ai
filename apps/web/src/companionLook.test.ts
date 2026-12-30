import { describe, expect, it } from "vitest";
import type { Agent, Approval } from "@bubble-ai/core";
import { LOOK, agentFacts, companionLook, towardPose, type CompanionFacts, type CompanionLook } from "./companionLook.ts";
import type { CompanionCall, CompanionSignal } from "./desktop.ts";
import { REST_POSE } from "./components/bubbleFace.ts";
import { still } from "./components/bubbleExpr.ts";
import { eyeGap, eyeRoom } from "./components/bubbleRim.ts";
import { BUBBLE_SHAPES } from "@bubble-ai/core/src/appearance.ts";
import type { ComputerInfo, LiveRun } from "./store.ts";

const quiet: CompanionSignal = { watching: false, acting: false, recording: false, paused: false, call: null };
const call = (phase: CompanionCall["phase"]): CompanionCall => ({ agentId: "a", channelId: "c", phase, level: 0.5, line: "", muted: phase === "muted", startedAt: 1 });
const facts = (patch: Partial<CompanionFacts> = {}, signal: Partial<CompanionSignal> = {}): CompanionFacts => ({
  name: "Scout", connected: true, reachable: true, needsYou: false, run: "none", ...patch, signal: { ...quiet, ...signal },
});
const look = (patch?: Partial<CompanionFacts>, signal?: Partial<CompanionSignal>) => companionLook(facts(patch, signal));
const none = { dots: false, ring: null, dot: null, mic: false };

describe("each row of the table", () => {
  const rows: [string, CompanionLook, CompanionLook][] = [
    ["idle", look(), { state: "idle", face: "neutral", pose: REST_POSE, ...none, words: "Scout" }],
    ["listening", look({}, { call: call("listening") }), { state: "listening", face: "calm", pose: [6, 18, 0], ...none, ring: "hear", words: "Scout, listening" }],
    ["hearing is listening", look({}, { call: call("hearing") }), { state: "listening", face: "calm", pose: [6, 18, 0], ...none, ring: "hear", words: "Scout, listening" }],
    ["thinking: a run with no tool yet", look({ run: "thinking" }), { state: "thinking", face: "neutral", pose: REST_POSE, ...none, dots: true, words: "Scout, thinking" }],
    ["thinking: the call connecting", look({}, { call: call("connecting") }), { state: "thinking", face: "neutral", pose: REST_POSE, ...none, dots: true, words: "Scout, thinking" }],
    ["thinking: on the call", look({}, { call: call("thinking") }), { state: "thinking", face: "neutral", pose: REST_POSE, ...none, dots: true, words: "Scout, thinking" }],
    ["speaking", look({}, { call: call("speaking") }), { state: "speaking", face: "neutral", pose: [0, 0, 0], ...none, ring: "speak", words: "Scout, speaking" }],
    ["watching", look({}, { watching: true }), { state: "watching", face: "inspecting", pose: [-24, 6, 0], ...none, ring: "see", words: "Scout, watching" }],
    ["working on this computer", look({}, { acting: true }), { state: "working", face: "neutral", pose: [0, -16, 0], ...none, ring: "act", words: "Scout, working on this computer" }],
    ["working elsewhere: a run on a tool", look({ run: "working" }), { state: "working", face: "neutral", pose: [0, -16, 0], ...none, dot: "else", words: "Scout, working" }],
    ["working elsewhere: on the call", look({}, { call: call("working") }), { state: "working", face: "neutral", pose: [0, -16, 0], ...none, dot: "else", words: "Scout, working" }],
    ["recording", look({}, { recording: true }), { state: "recording", face: "neutral", pose: [-24, 6, 0], ...none, ring: "rec", dot: "rec", words: "Scout, recording" }],
    ["needs you", look({ needsYou: true }), { state: "needs", face: "surprised", pose: [0, 0, 0], ...none, dot: "need", words: "Scout, needs you" }],
    ["paused", look({}, { paused: true }), { state: "paused", face: "sleepy", pose: [0, 0, 0], ...none, dot: "pause", words: "Scout, paused" }],
    ["offline: the page isn't connected", look({ connected: false }), { state: "offline", face: "sad", pose: [0, 0, 0], ...none, words: "Scout, offline" }],
    ["offline: the agent can't be reached", look({ reachable: false }), { state: "offline", face: "sad", pose: [0, 0, 0], ...none, words: "Scout, offline" }],
    ["a muted call is nothing", look({}, { call: call("muted") }), { state: "idle", face: "neutral", pose: REST_POSE, ...none, words: "Scout" }],
    ["a call that failed is nothing", look({}, { call: call("error") }), { state: "idle", face: "neutral", pose: REST_POSE, ...none, words: "Scout" }],
  ];
  for (const [name, got, want] of rows) it(name, () => expect(got).toEqual(want));

  it("is idle with nothing known from the app", () => expect(companionLook({ ...facts(), signal: null }).state).toBe("idle"));
});

describe("when several are true", () => {
  // in the order that wins; each true on its own, and two of them never take the same fact
  const order: [CompanionLook["state"], Partial<CompanionFacts>, Partial<CompanionSignal>][] = [
    ["needs", { needsYou: true }, {}],
    ["recording", {}, { recording: true }],
    ["working", {}, { acting: true }],
    ["watching", {}, { watching: true }],
    // a shared screen on pause: their own doing, so it shows over the call that goes on
    ["paused", {}, { sessionPaused: true }],
    ["speaking", {}, { call: call("speaking") }],
    ["listening", {}, { call: call("listening") }],
    ["thinking", { run: "thinking" }, {}],
    ["paused", {}, { paused: true }],
    ["idle", {}, {}],
  ];
  for (let i = 0; i < order.length; i++)
    for (let j = i + 1; j < order.length; j++) {
      const [first, a, x] = order[i];
      const [second, b, y] = order[j];
      if (x.call && y.call) continue; // one call has one phase
      if (first === second) continue; // on pause either way
      it(`${first} wins over ${second}`, () => expect(look({ ...a, ...b }, { ...x, ...y }).state).toBe(first));
    }

  it("work elsewhere keeps its place too: over watching, under recording", () => {
    expect(look({ run: "working" }, { watching: true }).state).toBe("working");
    expect(look({ run: "working" }, { recording: true }).state).toBe("recording");
    expect(look({ run: "working" }, { call: call("speaking") }).state).toBe("working");
  });
  it("acting here keeps the closed ring even while a run works elsewhere", () => {
    expect(look({ run: "working" }, { acting: true })).toMatchObject({ ring: "act", dot: null });
  });
});

describe("offline", () => {
  const off = (patch: Partial<CompanionFacts>, signal: Partial<CompanionSignal> = {}) => look({ connected: false, ...patch }, signal);

  it("forgets what the page last heard about runs, approvals and calls", () => {
    expect(off({ needsYou: true, run: "working" }, { call: call("speaking") }).state).toBe("offline");
    expect(off({ run: "thinking" }).state).toBe("offline");
    expect(off({}, { paused: true }).state).toBe("offline");
    expect(look({ reachable: false, needsYou: true, run: "working" }).state).toBe("offline");
  });
  it("shows a shared screen on pause as the board's paused", () => {
    expect(look({}, { sessionPaused: true, call: call("listening") })).toEqual({ state: "paused", face: "sleepy", pose: [0, 0, 0], ...none, dot: "pause", words: "Scout, paused" });
  });

  it("still shows what this computer itself does, so its sign is never missing", () => {
    expect(off({}, { recording: true })).toMatchObject({ state: "recording", ring: "rec" });
    expect(off({}, { acting: true })).toMatchObject({ state: "working", ring: "act" });
    expect(off({}, { watching: true })).toMatchObject({ state: "watching", ring: "see" });
    expect(look({ reachable: false }, { watching: true }).ring).toBe("see");
  });
});

describe("looking at the pointer", () => {
  it("takes the boards' poses at the edges", () => {
    expect(towardPose([-1, 0])).toEqual(LOOK.left);
    expect(towardPose([1, 0])).toEqual(LOOK.right);
    expect(towardPose([0, 1])).toEqual([0, 18, 0]);
    expect(towardPose([0, -1])).toEqual(LOOK.down);
    expect(towardPose([3, -3])).toEqual([24, -16, 0]);
  });
  it("looks that way while it watches or records", () => {
    expect(look({ toward: [1, 0] }, { watching: true }).pose).toEqual(LOOK.right);
    expect(look({ toward: [0, 1] }, { recording: true }).pose).toEqual([0, 18, 0]);
    expect(look({ toward: [1, 0] }).pose).toEqual(REST_POSE);
  });
});

describe("what the workspace knows of an agent", () => {
  const scout = { id: "a", status: "online", computerId: "vm", settings: { runIn: "computer" } } as unknown as Agent;
  const approval = (agentId: string, status: Approval["status"]) => ({ id: `${agentId}-${status}`, agentId, status }) as Approval;
  const run = (agentId: string, tool: string | null) => ({ runId: `${agentId}-${tool}`, agentId, last: tool ? { name: tool, input: {} } : null }) as unknown as LiveRun;
  const vm = (patch: Partial<ComputerInfo>) => ({ id: "vm", kind: "vm", status: "running", ...patch }) as ComputerInfo;

  it("is reachable, with nothing waiting and nothing running", () => {
    expect(agentFacts(scout, {}, [vm({})], {})).toEqual({ reachable: true, needsYou: false, run: "none" });
  });
  it("can't be reached offline, with its computer paused, or blocked by it", () => {
    expect(agentFacts({ ...scout, status: "offline" }, {}, [vm({})], {}).reachable).toBe(false);
    expect(agentFacts(scout, {}, [vm({ paused: true })], {}).reachable).toBe(false);
    expect(agentFacts(scout, {}, [vm({ status: "error" })], {}).reachable).toBe(false);
  });
  it("needs you only for its own pending approval", () => {
    const approvals = { x: approval("a", "approved"), y: approval("b", "pending") };
    expect(agentFacts(scout, approvals, [], {}).needsYou).toBe(false);
    expect(agentFacts(scout, { ...approvals, z: approval("a", "pending") }, [], {}).needsYou).toBe(true);
  });
  it("is thinking until a run of its own uses a tool", () => {
    expect(agentFacts(scout, {}, [], { r: run("b", "Read") }).run).toBe("none");
    expect(agentFacts(scout, {}, [], { r: run("a", null) }).run).toBe("thinking");
    expect(agentFacts(scout, {}, [], { r: run("a", null), s: run("a", "Read") }).run).toBe("working");
  });
  it("knows nothing about no agent", () => {
    expect(agentFacts(undefined, { x: approval("a", "pending") }, [], { r: run("a", null) })).toEqual({ reachable: true, needsYou: false, run: "none" });
  });
});

describe("the eyes in every look", () => {
  // bubbleFit.test.ts covers the poses a bubble plays; these are the ones the floating bubble rests in
  const edges = [-1, -0.5, 0, 0.5, 1];
  const looks: CompanionLook[] = [
    look({ needsYou: true }), look({ run: "working" }), look({}, { acting: true }), look({}, { call: call("speaking") }), look({}, { call: call("listening") }), look({}, { paused: true }), look({ connected: false }), look(),
    ...edges.flatMap((x) => edges.flatMap((y) => [look({ toward: [x, y] }, { watching: true }), look({ toward: [x, y] }, { recording: true })])),
  ];
  it.each(BUBBLE_SHAPES)("stay off the rim on a %s bubble, at each size it can be", (shape) => {
    for (const size of [40, 56, 72])
      for (const l of looks) expect(eyeRoom(shape, size, l.pose, "open", 0, true, still(l.face)), `${size}px ${l.state} ${l.pose}`).toBeGreaterThanOrEqual(eyeGap(size) * 0.85);
  }, 60_000);
});

describe("waiting for “Hey Bubble”", () => {
  it("shows a microphone and says so, beside whatever else is on: it's open all the same", () => {
    expect(look({}, { listening: true })).toEqual({ state: "idle", face: "neutral", pose: REST_POSE, ...none, mic: true, words: "Scout, listening for Hey Bubble" });
    expect(look({}, { listening: false })).toEqual(look());
    const others: [Partial<CompanionFacts>, Partial<CompanionSignal>][] = [
      [{ needsYou: true }, {}], [{}, { acting: true }], [{ run: "working" }, {}], [{}, { watching: true }], [{}, { sessionPaused: true }],
      [{ run: "thinking" }, {}], [{}, { paused: true }], [{ connected: false }, {}],
    ];
    for (const [facts_, signal] of others) {
      const without = look(facts_, signal);
      expect(look(facts_, { ...signal, listening: true })).toEqual({ ...without, mic: true, words: `${without.words}, listening for Hey Bubble` });
    }
  });
});
