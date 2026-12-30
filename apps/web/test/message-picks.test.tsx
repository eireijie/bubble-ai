/** A sent message with what was pointed at: the pictures inside it, above the words. */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Message, ScreenPick } from "@bubble-ai/core";

// no browser here: server rendering reads a store's first state, so stand in for it
const h = vi.hoisted(() => ({ state: { me: { user: { id: "u1" }, role: "owner" }, members: [], channels: [], agents: [], live: {}, messages: {}, approvals: {} } as any }));
vi.mock("../src/store.ts", () => ({
  useStore: Object.assign((select: (s: any) => unknown) => select(h.state), { getState: () => h.state, subscribe: () => () => {} }),
  usePrefs: () => ({ clock: "12", toolCalls: "collapsed" }),
  useNames: () => ({ agent: () => undefined, member: () => ({ name: "Maya" }) }),
  useHandleNames: () => new Set(),
  useHandleColors: () => new Map(),
}));
vi.mock("../src/theme.ts", () => ({ useMotionReduced: () => true, motionReduced: () => true }));
vi.mock("../src/markdown.ts", () => ({ renderMessage: (s: string) => `<p>${s}</p>`, renderMarkdown: (s: string) => s }));
vi.mock("../src/visitors.ts", () => ({ useVisitorNames: () => [], visitorName: () => "" }));
vi.mock("../src/components/onboarding/FirstHello.tsx", () => ({ useFirstHelloHtml: (_m: unknown, html: string) => html, GhostLanding: () => null }));
vi.mock("../src/components/Helpers.tsx", () => ({ HelpersCard: () => null, useChatSessions: () => {}, useHelperSpots: () => [], helpersLine: () => null }));

const { PersonMessage } = await import("../src/views/ChannelView.tsx");
const { MessagePicks } = await import("../src/components/MessagePicks.tsx");
const { snippetOf } = await import("../src/chatFormat.ts");

const pick = (n: number, name: string, over: Partial<ScreenPick> = {}): ScreenPick => ({ id: `p${n}`, n, name, kind: "element", on: { kind: "mine" }, rect: { x: 0, y: 0, width: 1, height: 1 }, part: { x: 0, y: 0, width: 1, height: 1 }, sure: 1, at: "2026-12-24T12:00:00Z", ...over });
const message = (body: string, picks: ScreenPick[], files: string[] = [], author = "u1") =>
  ({
    id: "m1",
    channelId: "c",
    threadId: null,
    author: { kind: "user", id: author },
    body,
    parts: [...(picks.length ? [{ type: "screen", picks }] : []), ...files.map((f) => ({ type: "file", fileId: f, name: `${f}.jpg` }))],
    hop: 0,
    createdAt: "2026-12-24T12:00:00Z",
  }) as unknown as Message;
const draw = (m: Message) => renderToStaticMarkup(createElement(PersonMessage, { m }));
const three = [pick(1, "Invoice", { fileId: "a", aroundFileId: "a2" }), pick(2, "November", { fileId: "b" }), pick(3, "Export CSV")];

describe("a message with what was pointed at", () => {
  it("shows them inside it, above the words, each named and numbered; a click opens one", () => {
    const html = draw(message("Compare 1 against 2", three, ["a", "a2", "b"]));
    expect(html).toContain("has-picks");
    expect(html.indexOf("msg-picks")).toBeGreaterThan(html.indexOf("class=\"bubble"));
    expect(html.indexOf("msg-picks")).toBeLessThan(html.indexOf("<p>Compare "));
    expect(html.match(/<button type="button" class="msg-pick"/g)).toHaveLength(3);
    expect(html).toContain('aria-label="Picture 1, Invoice"');
    expect(html).toContain('aria-label="Picture 2, November"');
    // no picture: a tile with its name saying so, no hover strip
    expect(html).toContain('aria-label="3, Export CSV, no picture"');
    expect(html).toContain("msg-pick-words");
    expect(html).toContain("<small>No picture</small>");
    // the numbers in the words that mean a pick are drawn as numerals (the Sent board); the words are the same
    expect(html).toContain('<p>Compare <span class="msg-num">1</span> against <span class="msg-num">2</span></p>');
  });

  it("hides the pictures' file chips, but not other files", () => {
    const html = draw(message("x", three, ["a", "a2", "b", "report"]));
    expect(html).toContain("report.jpg");
    for (const id of ["a", "a2", "b"]) expect(html).not.toContain(`>${id}.jpg`);
    expect(html).not.toContain(" a.jpg");
  });

  it("is a bubble of its own with no words, on either side", () => {
    expect(draw(message("", three))).toContain("msg-picks");
    const theirs = draw(message("", three, [], "u2"));
    expect(theirs).toContain("bubble relative text-[14.5px] them");
    expect(theirs).toContain("msg-picks");
    expect(theirs).toContain("Maya: Pointed at Invoice and 2 more. Press Enter for actions.");
    expect(draw(message("", [pick(1, "Export CSV")]))).toContain("You: Pointed at Export CSV. Press Enter for actions.");
  });

  it("keeps room for each before the pictures load, three across", () => {
    const five = [1, 2, 3, 4, 5].map((n) => pick(n, `T${n}`, { fileId: `f${n}` }));
    expect(renderToStaticMarkup(createElement(MessagePicks, { picks: five }))).toContain("--cols:3");
    expect(renderToStaticMarkup(createElement(MessagePicks, { picks: five.slice(0, 2) }))).toContain("--cols:2");
    // the message menu's copy of it can't be clicked
    expect(renderToStaticMarkup(createElement(MessagePicks, { picks: three, inert: true }))).not.toContain("<button");
  });

  it("is quoted by what was pointed at, or its words", () => {
    expect(snippetOf(message("", [pick(1, "Export CSV", { fileId: "a" })], ["a"]))).toBe("Pointed at Export CSV");
    expect(snippetOf(message("", three))).toBe("Pointed at Invoice and 2 more");
    expect(snippetOf(message("Look", three))).toBe("Look");
    expect(snippetOf(message("", [pick(1, "x".repeat(200))])).length).toBeLessThanOrEqual(141);
  });
});
