import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false, usePrefersDark: () => true }));
vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
vi.stubGlobal("window", { innerWidth: 1440, innerHeight: 900, addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
import { useStore } from "../store.ts";
import { resetDirector, seqFor, seqKey, sent, stateToShow, tick } from "./bubbleDirector.ts";
import { TOOL_LINGER, note } from "./bubbleSequence.ts";
import { STUCK_AFTER } from "./bubbleWork.ts";

const run = (runId: string, channelId: string, over: object = {}) => ({ runId, agentId: "a1", channelId, text: "", tools: [] as string[], last: null as { name: string; input: unknown } | null, ...over });
const agent = { id: "a1", name: "Scout", handle: "scout", status: "busy" };
/** a bubble with no chat (the activity pill, the call screen): what ui.tsx gave it is only a fallback */
const loose = { seq: null, who: "scout", working: true, work: "writing" as const };
const chat = (channel: string) => ({ seq: seqKey("a1", channel), who: "scout", working: true, work: "working" as const });
const set = (live: Record<string, unknown>) => useStore.setState({ agents: [agent] as never, live: live as never });
/** both kinds of bubble at `t` (s) */
const both = (t: number) => {
  tick(t);
  return [stateToShow(loose, t), stateToShow(chat("dm"), t)];
};

describe("a bubble with no chat follows the same run events as the chat's", () => {
  const t0 = performance.now() / 1000;
  beforeEach(() => {
    resetDirector();
    set({});
    sent("a1", "dm");
  });

  it("the tool while it runs, never a finished one, never a pencil or writing left over", () => {
    set({ r1: run("r1", "dm", { tools: ["Edit"], last: { name: "Edit", input: {} } }) });
    note("r1", { type: "tool_call", name: "Edit" }, t0 + 1);
    expect(both(t0 + 2)).toEqual(["writing", "writing"]);
    note("r1", { type: "tool_result", name: "Edit" }, t0 + 3);
    expect(both(t0 + 3 + TOOL_LINGER + 0.1)).toEqual(["thinking", "thinking"]);
    // words, then a tool again: the reply's text stays in the store, but it is no longer writing it
    set({ r1: run("r1", "dm", { text: "Looking", tools: ["Edit", "Grep"], last: { name: "Grep", input: {} } }) });
    note("r1", { type: "text" }, t0 + 8);
    expect(both(t0 + 9)).toEqual(["streaming", "streaming"]);
    note("r1", { type: "tool_call", name: "Grep" }, t0 + 10);
    expect(both(t0 + 11)).toEqual(["searching", "searching"]);
  });

  it("an agent busy in two chats shows one kind of work everywhere: the latest", () => {
    sent("a1", "team");
    set({ r1: run("r1", "dm", { tools: ["Read"], last: { name: "Read", input: {} } }), r2: run("r2", "team", { tools: ["Bash"], last: { name: "Bash", input: {} } }) });
    note("r1", { type: "tool_call", name: "Read" }, t0 + 1);
    note("r2", { type: "tool_call", name: "Bash" }, t0 + 2);
    tick(t0 + 3);
    expect([stateToShow(loose, t0 + 3), stateToShow(chat("dm"), t0 + 3), stateToShow(chat("team"), t0 + 3)]).toEqual(["running", "running", "running"]);
  });

  it("dozes off everywhere at once", () => {
    set({ r1: run("r1", "dm", { tools: ["Bash"], last: { name: "Bash", input: {} } }) });
    note("r1", { type: "tool_call", name: "Bash" }, t0 + 1);
    both(t0 + 2);
    expect(both(t0 + 1 + STUCK_AFTER + 1)).toEqual(["drowsy", "drowsy"]);
    expect(seqFor(seqKey("a1", "dm"))?.look).toBe("drowsy");
  });

  it("busy with nothing heard yet is thinking; someone unknown keeps what they were given", () => {
    expect(both(t0 + 1)).toEqual(["thinking", "thinking"]);
    expect(stateToShow({ ...loose, who: "" }, t0 + 1)).toBe("writing");
    expect(stateToShow({ ...loose, working: false }, t0 + 1)).toBe("idle");
  });
});
