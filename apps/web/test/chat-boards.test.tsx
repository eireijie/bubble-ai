/** The chat's December boards: team pictures, the line under a name, the helpers and computer cards. */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Agent, Session, SubAgent } from "@bubble-ai/core";
// no browser here: the bubble only asks whether to move
// server rendering reads a store's first state, not what a test set: stand in for it
const h = vi.hoisted(() => ({ state: { me: null, agents: [], live: {}, members: [], computers: [], approvals: {} } as any }));
vi.mock("../src/store.ts", () => ({ useStore: Object.assign((select: (s: any) => unknown) => select(h.state), { getState: () => h.state, subscribe: () => () => {} }) }));
vi.mock("../src/theme.ts", () => ({ useMotionReduced: () => false, motionReduced: () => false }));
import { TeamPicture, holes, teamFaces } from "../src/components/TeamPicture.tsx";
import { headLine } from "../src/components/AgentPill.tsx";
import { agentReadiness } from "../src/devices.ts";
import { computerRow } from "../src/views/AgentShort.tsx";
import { HelpersCard, helperSpots, helpersLine } from "../src/components/Helpers.tsx";
import { ComputerMini, addressLine } from "../src/views/ComputerMini.tsx";
import type { ComputerInfo } from "../src/store.ts";

const agent = (id: string): Agent => ({ id, name: id, handle: id, harness: "claude-code", status: "online", settings: {} }) as unknown as Agent;
const helper = (id: string, state: SubAgent["state"], step: string | null = null): SubAgent => ({ id, name: id, task: `task ${id}`, state, step, startedAt: "", endedAt: null });
const session = (over: Partial<Session> = {}) =>
  ({ id: "s", runId: "r", agentId: "a", agentName: "Scout", channelId: "c", threadId: null, state: "working", startedAt: "2026-12-23T10:00:00Z", finishedAt: null, step: null, background: false, subAgents: [], ...over }) as Session;

describe("team pictures", () => {
  it("puts you in only when that makes four, and first", () => {
    expect(teamFaces(["a", "b"], true)).toEqual({ you: false, agents: ["a", "b"] });
    expect(teamFaces(["a", "b", "c"], false)).toEqual({ you: false, agents: ["a", "b", "c"] });
    expect(teamFaces(["a", "b", "c", "d"], true)).toEqual({ you: true, agents: ["a", "b", "c"] });
  });

  it("cuts each face behind around the ones in front, with a gap", () => {
    // two at 128px: the back one has one hole, a little bigger than the front face
    expect(holes(128, 0, 2)).toEqual(["radial-gradient(circle 46.1px at 85.8px 85.8px, transparent 98%, #000 100%)"]);
    expect(holes(128, 1, 2)).toEqual([]);
    expect(holes(128, 0, 3)).toHaveLength(2);
  });

  it("holds still, and keeps a grey face for one that can't be reached", () => {
    const html = renderToStaticMarkup(createElement(TeamPicture, { agents: [agent("fern"), { ...agent("penny"), status: "offline" }], size: 44 }));
    expect(html).toContain('data-team-picture="2"');
    expect(html).not.toContain("bub-move");
    expect(html).toContain("bub-away");
  });
});

describe("the line under an agent's name", () => {
  it("says nothing when it's free", () => expect(headLine({ mood: "awake", setUp: true })).toEqual({ line: null, tone: null }));
  it("doesn't call an agent unreachable while its device is still calling in after a start", () => {
    const agent = { id: "a", nodeId: "mac", harness: "claude-code", settings: {}, computerId: null } as never;
    const device = (more: object) => [{ id: "mac", name: "Mac", online: false, harnesses: [], ...more }] as never;
    const line = (more: object) => headLine({ mood: "awake", setUp: true, problem: agentReadiness(agent, device(more)).problem }).line;
    expect(line({ arriving: true })).toBeNull();
    expect(line({})).toBe("Can't be reached");
  });
  it("says the computer is connecting, not offline, in the profile", () => {
    const c = { name: "Mac", kind: "device", config: {}, online: false, paused: false, status: "ready" } as never;
    expect(computerRow({ name: "Scout" }, c).value).toBe("Offline");
    expect(computerRow({ name: "Scout" }, Object.assign({}, c, { arriving: true })).value).toBe("Connecting");
  });
  it("says what it's on, in plain words", () => {
    expect(headLine({ mood: "working", setUp: true, run: { text: "", last: { name: "Read", input: { file_path: "/x/invoice.pdf" } } } }).line).toBe("Reading invoice.pdf");
    expect(headLine({ mood: "working", setUp: true, session: session({ step: "Searching the web" }) }).line).toBe("Searching the web");
    expect(headLine({ mood: "working", setUp: true, session: session({ subAgents: [helper("x", "done"), helper("y", "working")] }) }).line).toBe("2 helpers on it");
  });
  it("puts needing you and being out of reach first", () => {
    expect(headLine({ mood: "waiting", setUp: true })).toEqual({ line: "Needs you", tone: "needs" });
    expect(headLine({ mood: "away", setUp: true, session: session() }).line).toBe("Can't be reached");
    expect(headLine({ mood: "awake", setUp: true, session: session({ state: "paused" }) }).line).toBe("Paused");
  });
});

describe("helpers", () => {
  const subs = [helper("Prices", "done", "Hollis Mill is cheapest"), helper("Stock", "working")];

  it("counts them while any still works", () => {
    expect(helpersLine(session({ subAgents: subs }))).toBe("2 helpers on it");
    expect(helpersLine(session({ subAgents: [subs[0]] }))).toBeNull();
    expect(helpersLine(session({ subAgents: subs, finishedAt: "2026-12-23T10:01:00Z" }))).toBeNull();
  });

  it("goes at the end while running, under the run's last message after, and nowhere without one", () => {
    const messages = [{ id: "old", createdAt: "2026-12-23T08:00:00Z" }, { id: "reply", createdAt: "2026-12-23T10:00:30Z" }, { id: "later", createdAt: "2026-12-23T11:00:00Z" }];
    expect(helperSpots([session({ subAgents: subs })], messages)[0].after).toBeNull();
    expect(helperSpots([session({ subAgents: subs, state: "done", finishedAt: "2026-12-23T10:00:30Z" })], messages)[0].after).toBe("reply");
    expect(helperSpots([session({ subAgents: subs, state: "done", finishedAt: "2026-12-23T10:00:30Z" })], messages.slice(0, 1))).toEqual([]);
    expect(helperSpots([session()], messages)).toEqual([]);
    // paused work can be carried on from its own chat, helpers or not
    expect(helperSpots([session({ state: "paused" })], messages)).toMatchObject([{ after: null }]);
  });

  it("shows a row each, Pause and Stop while it runs, Resume when paused, neither once over", () => {
    const html = (s: Session) => renderToStaticMarkup(createElement(HelpersCard, { session: s }));
    const held = html(session({ state: "paused", note: "Paused by Maya.", messagesWaiting: 2 }));
    expect(held).toContain("Paused. 2 messages waiting");
    expect(held).toContain("Resume");
    expect(held).not.toContain("<ul");
    const running = html(session({ subAgents: subs }));
    for (const words of ["Hollis Mill is cheapest", "Done", "task Stock", "Working", "Pause", "Stop"]) expect(running).toContain(words);
    expect(running).not.toContain("Waiting");
    expect(html(session({ subAgents: subs, state: "paused" }))).toContain("Resume");
    expect(html(session({ subAgents: subs, state: "done", finishedAt: "x" }))).not.toContain("<button");
  });
});

describe("the computer card", () => {
  const computer = { id: "cmp", name: "MacBook Air", kind: "window", nodeId: "n", config: {}, status: "ready", statusText: "", controller: null, help: null, online: true, paused: false, ownerId: null, code: null, transport: "frames", agents: ["a"], activity: { agentId: "a", text: "Checking the order", at: new Date().toISOString() } } as unknown as ComputerInfo;
  const html = (c: Partial<ComputerInfo>, role = "owner", request?: string) => {
    Object.assign(h.state, { me: { role, user: { id: "me" } }, agents: [{ ...agent("a"), name: "Atlas" }] });
    return renderToStaticMarkup(createElement(ComputerMini, { computer: { ...computer, ...c }, agentId: "a", request }));
  };
  it("says what it's doing and whose it is, with Take over and Watch", () => {
    const card = html({});
    for (const words of ["Checking the order", "Atlas&#x27;s window", "Take over", "Watch"]) expect(card).toContain(words);
  });

  it("keeps Take over from guests and from a device's own screen, and says why when it can't be used", () => {
    expect(html({}, "guest")).not.toContain("Take over");
    expect(html({ kind: "device" })).not.toContain("Take over");
    const off = html({ online: false });
    expect(off).not.toContain("Take over");
    expect(off).toContain("Offline");
  });

  it("asks for a hand, says it was helped, and offers to hand back", () => {
    expect(html({ help: { agentId: "a", request: "Sign in to Zendesk", channelId: "c", threadId: null, at: "" } })).toContain("Needs you");
    expect(html({}, "owner", "Sign in to Zendesk")).toContain("Helped");
    expect(html({ controller: { kind: "user", id: "me", since: "" } as never })).toContain("Hand back");
  });

  it("shows an address without the scheme or what's after the question mark", () => expect(addressLine("https://hollismill.example/orders?token=1")).toBe("hollismill.example/orders"));
});
