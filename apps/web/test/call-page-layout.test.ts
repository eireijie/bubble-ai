// Dec 30: "if text is too long, the buttons on the bottom go down and then i cant see them and cant
// scroll either." The call's page must stay the window's height: long words scroll in the middle,
// and Mute, Type and End stay in the footer, outside anything that scrolls away.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false, usePrefersDark: () => true }));
vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
vi.stubGlobal("window", { innerWidth: 390, innerHeight: 600, addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
import { CallPage } from "../src/voice/CallScreen.tsx";
import { INITIAL_CALL, callPhase, type CallState } from "../src/voice/call.ts";
import { startCall, useLive } from "../src/voice/live.ts";
import { useStore } from "../src/store.ts";

const scout = { id: "a1", name: "Scout", handle: "scout", status: "online", settings: {} };
const who = { agentId: "a1", channelId: "dm1", mention: false };
const live = (patch: Partial<CallState> = {}): CallState => { const s = { ...INITIAL_CALL, ready: true, startedAt: 1000, ...patch }; return { ...s, phase: callPhase(s) }; };
beforeEach(() => { useStore.setState({ agents: [scout] as never, connected: true }); });
afterEach(() => { useLive.setState({ call: null, state: null, seconds: 0, lines: [], controls: null, speak: null, ask: null, talkedPast: [], record: null }); });
const draw = () => {
  const had = [useLive, useStore].map((s) => { const first = s.getInitialState() as object; const was = { ...first }; Object.assign(first, s.getState()); return () => Object.assign(first, was); });
  try { return renderToStaticMarkup(createElement(CallPage, { who, name: "Scout" })); }
  finally { had.forEach((undo) => undo()); }
};
/** A tiny reading of server-rendered markup (no DOM here): each element with its attributes, text and ancestors. */
interface El { tag: string; attrs: string; text: string; parents: El[] }
function elements(html: string): El[] {
  const all: El[] = [], stack: El[] = [];
  const VOID = new Set(["img", "input", "br", "hr", "meta", "link", "source"]);
  for (const m of html.matchAll(/<(\/?)([a-zA-Z0-9-]+)([^>]*?)(\/?)>|([^<]+)/g)) {
    if (m[5]) { for (const e of stack) e.text += m[5]; continue; }
    if (m[1]) { stack.pop(); continue; }
    const el: El = { tag: m[2]!, attrs: m[3]!, text: "", parents: [...stack] };
    all.push(el);
    if (!m[4] && !VOID.has(el.tag)) stack.push(el);
  }
  return all;
}
const attr = (e: El | undefined, name: string) => new RegExp(`${name}="([^"]*)"`).exec(e?.attrs ?? "")?.[1] ?? null;
const classes = (e: El | undefined) => new Set((attr(e, "class") ?? "").split(/\s+/));
const has = (e: El, name: string) => new RegExp(`\\s${name}(=|\\s|$)`).test(e.attrs);

const LONG = "This is a very long answer that goes on and on. ".repeat(40) + "https://example.com/a/really/long/link/with/no/spaces/at/all/that/would/push/the/page/sideways";

describe("the call's page with very long words", () => {
  it("is held to the window's height, so its middle scrolls and nothing is cut off", () => {
    startCall(who);
    useLive.setState({ state: live({ userCaption: LONG, agentCaption: LONG, speaking: true }) });
    const page = elements(draw());
    const section = page.find((e) => e.tag === "section")!;
    // a flex child with min-height:auto grows to its content: the window then cut the footer off
    expect(classes(section).has("min-h-0")).toBe(true);
    expect(classes(section).has("overflow-hidden")).toBe(true);
    const scroll = page.find((e) => has(e, "data-call-scroll"))!;
    for (const c of ["min-h-0", "flex-1", "overflow-y-auto"]) expect(classes(scroll).has(c)).toBe(true);
    // the long words are in the part that scrolls, and wrap even without spaces
    const captions = page.filter((e) => e.tag === "p" && e.text.includes("very long answer"));
    expect(captions).toHaveLength(2);
    for (const p of captions) {
      expect(p.parents).toContain(scroll);
      expect(classes(p).has("[overflow-wrap:anywhere]")).toBe(true);
    }
  });
  it("gives a long question a part of its own that scrolls, above the buttons", () => {
    startCall(who);
    useStore.setState({ approvals: { q: { id: "q", agentId: "a1", channelId: "dm1", threadId: null, status: "pending", summary: LONG, createdAt: new Date(0).toISOString(), parts: [] } } as never });
    useLive.setState({ state: live() });
    const page = elements(draw());
    const extras = page.find((e) => has(e, "data-call-extras"))!;
    expect(extras.text).toContain("very long answer");
    for (const c of ["max-h-[40dvh]", "overflow-y-auto"]) expect(classes(extras).has(c)).toBe(true);
    // in a short window it scrolls; squeezed instead, the question's words would spill out of its pill
    expect(attr(extras, "class")).toMatch(/\[&(?:amp;)?(?:>|&gt;)\*\]:shrink-0/);
    expect(page.find((e) => attr(e, "role") === "group" && attr(e, "aria-label") === "Call")!.parents).not.toContain(extras);
    useStore.setState({ approvals: {} });
  });
  it("keeps Mute, Type and End in the footer, outside the part that scrolls", () => {
    startCall(who);
    useLive.setState({ state: live({ agentCaption: LONG }) });
    const page = elements(draw());
    const group = page.find((e) => attr(e, "role") === "group" && attr(e, "aria-label") === "Call")!;
    const footer = page.find((e) => e.tag === "footer")!;
    expect(group.parents).toContain(footer);
    expect(group.parents.some((p) => has(p, "data-call-scroll"))).toBe(false);
    expect(classes(footer).has("shrink-0")).toBe(true);
    expect(classes(group).has("shrink-0")).toBe(true);
    expect(page.filter((e) => e.tag === "button" && e.parents.includes(group)).map((b) => b.text)).toEqual(["Mute", "Type", "Voice", "End"]);
  });
});
