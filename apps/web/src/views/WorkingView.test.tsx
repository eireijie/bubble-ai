import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { Session } from "@bubble-ai/core";
import { WorkingList, ran, type RowContext } from "./WorkingView.tsx";
import { pausedLine } from "../working.ts";

vi.mock("../theme.ts", () => ({ motionReduced: () => true, useMotionReduced: () => true }));

const at = new Date().toISOString();
const session = (id: string, over: Partial<Session> = {}): Session => ({
  id, runId: `run-${id}`, agentId: id, agentName: id, agentHandle: id, channelId: "ch", threadId: null, channelName: "bakery-ops", dm: false,
  title: `asked ${id}`, last: null, asked: `asked ${id}`, state: "working", note: null, app: { harness: "claude-code", label: "Claude Code", model: null }, device: null,
  startedAt: at, finishedAt: null, lastActivityAt: at, step: null, tokens: null, subAgents: [], background: false, retryable: false, steerable: false, ...over,
});
const ctx: RowContext = { agents: [], notes: {}, busy: {}, waitingLine: (s) => `Waiting for you: ${s.note}`, onStop: vi.fn(), onPause: vi.fn(), onResume: vi.fn(), onOpen: vi.fn(), onChat: vi.fn(), onRetry: vi.fn(), onFresh: vi.fn() };
const render = (sessions: Session[] | null, more: Partial<RowContext> = {}, error: string | null = null) =>
  renderToStaticMarkup(<WorkingList sessions={sessions} error={error} onReload={() => {}} ctx={{ ...ctx, ...more }} />);
/** the names on a page's buttons */
const buttons = (html: string) => [...html.matchAll(/<button[^>]*aria-label="([^"]*)"/g)].map((m) => m[1]);

describe("Working now rows", () => {
  it("counts time", () => {
    expect([ran(0), ran(48_000), ran(252_000), ran(3_729_000), ran(-5)]).toEqual(["0:00", "0:48", "4:12", "1:02:09", "0:00"]);
  });

  it("shows a working agent with what it was asked, its step, its helpers, and chat, Pause and Stop", () => {
    const html = render([
      session("Scout", {
        step: "Comparing flour prices",
        subAgents: [
          { id: "1", name: "Prices", task: "t", state: "working", startedAt: at, endedAt: null, step: "Reading the price list" },
          { id: "2", name: "Reviews", task: "Read reviews", state: "done", startedAt: at, endedAt: at, step: null },
        ],
      }),
    ]);
    for (const words of ["Scout", "bakery-ops", "asked Scout", "Comparing flour prices", "Prices", "Reading the price list", "Read reviews", ">Working<", ">Done<"]) expect(html).toContain(words);
    expect(buttons(html)).toEqual(["Tell Scout something", "Pause Scout", "Stop Scout"]);
    // a check it runs on its own can only be stopped
    expect(buttons(render([session("Scout", { background: true })]))).toEqual(["Tell Scout something", "Stop Scout"]);
    expect(html).toContain("0:00");
  });

  it("has Open, not Stop, on a row that waits on you", () => {
    const html = render([session("Atlas", { state: "waiting", note: "Sign the form" })]);
    expect(html).toContain("text-st-needs");
    expect(html).toContain("Waiting for you: Sign the form");
    expect(buttons(html)).toEqual(["Open what Atlas is waiting on"]);
  });

  it("has Resume and Stop on a paused row, and says how many messages wait", () => {
    const html = render([session("Fern", { state: "paused", note: "Paused by Maya.", messagesWaiting: 2 })]);
    expect(html).toContain("Paused. 2 messages waiting");
    expect(html).not.toContain("0:00");
    expect(buttons(html)).toEqual(["Resume Fern", "Stop Fern"]);
    expect(pausedLine(session("a", { state: "paused", note: "Paused by Maya." }))).toBe("Paused");
    expect(pausedLine(session("a", { state: "paused", note: "Paused by Maya.", messagesWaiting: 1 }))).toBe("Paused. 1 message waiting");
    expect(pausedLine(session("a", { state: "paused", note: "Paused by Maya. MacBook was offline. It's told to stop when it reconnects." }))).toBe("Paused. MacBook was offline. It's told to stop when it reconnects.");
  });

  it("shows queued work waiting its turn, with no clock", () => {
    const html = render([session("Fern", { state: "queued", note: "Waiting for its turn." })]);
    expect(html).toContain("Waiting for its turn.");
    expect(html).not.toContain("0:00");
    expect(buttons(html)).toContain("Stop Fern");
  });

  it("offers Try again where the hub allows it, Start fresh in a chat, and neither in a finished thread", () => {
    const done = (id: string, over: Partial<Session>) => session(id, { state: "done", finishedAt: at, ...over });
    expect(buttons(render([done("A", { state: "failed", retryable: true, note: "Sign in first." })]))).toEqual(["Try again: A", "Open A&#x27;s chat"]);
    // Start fresh is in the row's menu
    expect(buttons(render([done("B", {})]))).toEqual(["Open B&#x27;s chat", "More for B"]);
    expect(buttons(render([done("C", { threadId: "m1" })]))).toEqual(["Open C&#x27;s chat"]);
    const html = render([done("A", { state: "failed", note: "Sign in first." }), done("D", { state: "stopped" })]);
    expect(html).toContain("Sign in first.");
    expect(html).toContain("Stopped · asked D");
    expect(html).toContain("Finished today");
    expect(html).toContain("Nobody&#x27;s working right now.");
  });

  it("drops the agent's own @name from what it was asked", () => {
    const html = render([session("fern", { state: "done", finishedAt: at, asked: "@fern sort the invoices" })]);
    expect(html).toContain(">sort the invoices<");
  });

  it("shows a row's note, loading quietly, a failed load, and nothing running", () => {
    expect(render([session("A")], { notes: { A: { text: "Couldn't stop it.", bad: true } } })).toMatch(/role="alert"[^>]*>Couldn&#x27;t stop it\./);
    expect(render(null)).toMatch(/sr-only[^>]*>Loading</);
    expect(render(null, {}, "Offline.")).toContain("Try again");
    expect(render([])).toContain("Nobody&#x27;s working right now.");
    expect(render([])).not.toContain("Finished today");
  });

  it("holds 200 rows and a very long name", () => {
    const many = Array.from({ length: 200 }, (_, i) => session(`agent-${i}`, { agentName: i ? `agent-${i}` : "A".repeat(80) }));
    const html = render(many);
    expect(html.match(/aria-label="Stop /g)).toHaveLength(200);
    expect(html).toContain("wk-name");
  });

  it("never turns what an agent wrote into markup", () => {
    const evil = `<img src=x onerror=alert(1)> [click](javascript:alert(1))`;
    const html = render([session("A", { step: evil, agentName: evil }), session("B", { state: "done", finishedAt: at, asked: evil })]);
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<a ");
  });
});
