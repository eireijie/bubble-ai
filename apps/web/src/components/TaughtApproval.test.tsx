import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { Approval } from "@bubble-ai/core";
import { ApprovalCard } from "./AgentCards.tsx";

const state = vi.hoisted(() => ({ approvals: {} as Record<string, unknown> }));
vi.mock("../theme.ts", () => ({ motionReduced: () => true, resolvedTheme: () => "light", useTheme: () => "light" }));
vi.mock("../api.ts", () => ({ api: vi.fn(), getToken: () => "t", observeEvents: vi.fn() }));
vi.mock("../store.ts", () => {
  const now = () => ({ me: { role: "owner", user: { id: "u1" } }, approvals: state.approvals, agents: [], computers: [], members: [], loadApproval: vi.fn() });
  return { usePrefs: () => ({}), useStore: Object.assign((pick: (s: unknown) => unknown) => pick(now()), { getState: now, setState: vi.fn(), subscribe: vi.fn() }) };
});

const card = (over: Partial<Approval>): Approval => ({ id: "a", workspaceId: "w", agentId: "s", channelId: "c", threadId: null, summary: 'Do "File expenses" every Monday at 9am?', details: "Opens: Chrome\nChanges: Send the report\nWhen: Every Monday at 9am (UTC)", status: "pending", decidedBy: null, note: "", createdAt: "2026-12-24T09:00:00.000Z", decidedAt: null, ...over }) as Approval;
const shown = (a: Approval) => {
  state.approvals = { a };
  return renderToStaticMarkup(<ApprovalCard id="a" />);
};

describe("a card asking to run a taught task by itself", () => {
  it("says at once what it opens and changes, since that's what the yes is for", () => {
    const html = shown(card({ taught: { taskId: "t", routineId: "r", version: 2 } }));
    expect(html).toContain("Changes: Send the report");
    expect(html).not.toContain(">Details<");
    // any other card keeps its details behind the button
    const other = shown(card({}));
    expect(other).not.toContain("Changes: Send the report");
    expect(other).toContain("Details");
  });
});

describe("a card asking to report a problem", () => {
  it("shows all of what's sent, and what to look over first, with its answers", () => {
    const html = shown(card({ report: { title: "The sign-in fails" }, details: "Look it over first: it has a line that reads like a password.\n\npassword: correcthorse" }));
    expect(html).toContain("Look it over first");
    expect(html).toContain("password: correcthorse");
    expect(html).toContain("Allow");
    expect(html).not.toContain(">Details<");
  });
});
