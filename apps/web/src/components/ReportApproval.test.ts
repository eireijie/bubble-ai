import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Agent, Approval } from "@bubble-ai/core";
import { api } from "../api.ts";
import { find, mount, words } from "../views/testHooks.ts";
import { Ask } from "../code/AgentPane.tsx";
import { ApprovalCard } from "./AgentCards.tsx";
import { ApprovalNeed } from "./InboxParts.tsx";

// An agent asks to send a problem report to Bubble AI's developer. Its details are all that would be sent.
const state = vi.hoisted(() => ({ now: {} as Record<string, unknown> }));
vi.mock("react", async (original) => (await import("../views/testHooks.ts")).hookMocks(await original()));
vi.mock("../api.ts", () => ({ api: vi.fn(async () => ({})), getToken: () => "t", observeEvents: vi.fn() }));
vi.mock("../theme.ts", () => ({ motionReduced: () => true, useMotionReduced: () => true, resolvedTheme: () => "light", useTheme: () => "light" }));
vi.mock("../store.ts", () => ({
  usePrefs: () => ({}),
  useStore: Object.assign((pick: (s: unknown) => unknown) => pick(state.now), { getState: () => state.now, setState: vi.fn(), subscribe: () => () => {} }),
}));

const TEXT = ["This is everything that's sent, to Bubble AI's developer only.", "It stopped", ...Array.from({ length: 12 }, (_, i) => `line ${i + 1}`)].join("\n");
const ask = (over: Partial<Approval> = {}) =>
  ({ id: "a", workspaceId: "w", agentId: "s", channelId: "c", threadId: "t", summary: "Report a problem to Bubble AI's developer: It stopped", details: TEXT, status: "pending", decidedBy: null, note: "", createdAt: "2026-12-30T09:00:00.000Z", decidedAt: null, report: { title: "It stopped" }, ...over }) as Approval;
const agent = { id: "s", name: "Scout" } as Agent;

const cards: [string, (a: Approval) => unknown][] = [
  ["in the chat", () => ApprovalCard({ id: "a" })],
  ["in the Inbox", (a) => ApprovalNeed({ approval: a, text: a.summary })],
  ["in the Code view", (a) => Ask({ approval: a, agent })],
];
function shown(card: (a: Approval) => unknown, a: Approval) {
  state.now = { me: { role: "owner", user: { id: "u" } }, approvals: { a }, agents: [agent], channels: [], members: [], messages: {}, loadApproval: vi.fn() };
  const { tree } = mount(() => card(a));
  return {
    button: (name: string) => find(tree, (el) => typeof el.props.onClick === "function" && words(el) === name),
    /** the whole report is there, and no line limit cuts it */
    whole: () => !!find(tree, (el) => words(el) === TEXT && !String(el.props.className).includes("line-clamp")),
  };
}

beforeEach(() => vi.mocked(api).mockClear());

describe.each(cards)("a problem report %s", (_, card) => {
  it("is there in full beside its answers, with nothing to open first", () => {
    const c = shown(card, ask());
    expect(c.whole()).toBe(true);
    expect(c.button("Details")).toBeUndefined();
    expect(c.button("Not now")).toBeDefined();
    c.button("Allow").props.onClick();
    expect(api).toHaveBeenCalledExactlyOnceWith("POST", "/api/approvals/a/decide", { approve: true });
  });

  it("is the only one: anything else keeps its long details to itself", () => {
    const c = shown(card, ask({ report: null, summary: "Send the email to Sam" }));
    expect(c.whole()).toBe(false);
    expect(c.button("Allow")).toBeDefined();
  });
});
