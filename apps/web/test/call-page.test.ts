import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false, usePrefersDark: () => true }));
vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
vi.stubGlobal("window", { innerWidth: 1440, innerHeight: 900, addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
import { CallBar, CallPage } from "../src/voice/CallScreen.tsx";
import { INITIAL_CALL, callPhase, type CallState } from "../src/voice/call.ts";
import { dropJobs, endJobs, helperJob, jobNote, jobText, startJob, type CallJob } from "../src/voice/jobs.ts";
import { endCall, startCall, useLive } from "../src/voice/live.ts";
import { useStore } from "../src/store.ts";

const scout = { id: "a1", name: "Scout", handle: "scout", status: "online", settings: {} };
const who = { agentId: "a1", channelId: "dm1", mention: false };
const live = (patch: Partial<CallState> = {}): CallState => { const s = { ...INITIAL_CALL, ready: true, startedAt: 1000, ...patch }; return { ...s, phase: callPhase(s) }; };
beforeEach(() => { useStore.setState({ agents: [scout] as never, connected: true }); });
afterEach(() => { useLive.setState({ call: null, state: null, seconds: 0, lines: [], controls: null, record: null }); });
// a server render reads a store's first state, so the call is put there too
const draw = (what: "page" | "bar") => {
  const had = [useLive, useStore].map((s) => { const first = s.getInitialState() as object; const was = { ...first }; Object.assign(first, s.getState()); return () => Object.assign(first, was); });
  try { return renderToStaticMarkup(what === "page" ? createElement(CallPage, { who, name: "Scout" }) : createElement(CallBar)); }
  finally { had.forEach((undo) => undo()); }
};

describe("one call for the whole app", () => {
  it("asking for the same call again changes nothing; a call with someone else ends the first and keeps its record", () => {
    startCall(who);
    const first = useLive.getState().call!.id;
    startCall({ ...who });
    expect(useLive.getState().call!.id).toBe(first);
    useLive.setState({ state: live(), seconds: 65, lines: [{ who: "you", text: "Hi" }] });
    startCall({ agentId: "a2", channelId: "dm2", mention: false });
    expect(useLive.getState()).toMatchObject({ call: { agentId: "a2" }, state: null, seconds: 0, lines: [] });
    // the new call clears the old one's card, so there's never a card for a call beside a live one
    expect(useLive.getState().record).toBeNull();
  });
  it("hanging up leaves what was said, and nothing when it never began", () => {
    startCall(who);
    useLive.setState({ state: live(), seconds: 65, lines: [{ who: "you", text: "Hi" }, { who: "agent", text: "Hello" }] });
    endCall();
    expect(useLive.getState()).toMatchObject({ call: null, record: { agentId: "a1", channelId: "dm1", seconds: 65, lines: [{ text: "Hi" }, { text: "Hello" }] } });
    useLive.setState({ record: null });
    startCall(who);
    endCall();
    expect(useLive.getState().record).toBeNull();
    endCall();
    expect(useLive.getState().call).toBeNull();
  });
});

describe("the call's page", () => {
  it("shows both sides, the time, what it got done, and Mute, Type and End", () => {
    startCall(who);
    const jobs: CallJob[] = [{ id: 1, kind: "web-search", key: "web-search", detail: "bread flour", count: 1, state: "done" }, { id: 2, kind: "other", key: "Messages", detail: "", count: 1, state: "now" }];
    useLive.setState({ seconds: 252, state: live({ userCaption: "Order it.", agentCaption: "Ordered for Tuesday.", speaking: true, jobs }) });
    const html = draw("page");
    for (const t of ["Scout", "4:12", "“Order it.”", "Ordered for Tuesday.", "Searched the web", "bread flour", "Using Messages", "Now", "Mute", "Type", "End"]) expect(html).toContain(t);
    expect(html).toContain('aria-label="Go back and keep talking"');
  });
  it("says what's wrong with the microphone and offers to try again", () => {
    startCall(who);
    useLive.setState({ state: { ...live({ ready: false, needsMic: true, error: "Permission denied" }), phase: "error" } });
    const html = draw("page");
    expect(html).toContain("needs your microphone to hear you");
    expect(html).toContain("Try again");
  });
  it("shows agent words as plain text", () => {
    startCall(who);
    useLive.setState({ state: live({ agentCaption: "<img src=x onerror=alert(1)>" }) });
    expect(draw("page")).toContain("&lt;img src=x");
  });
});

describe("the bar on every other page", () => {
  it("keeps Mute, End and the way back in reach", () => {
    expect(draw("bar")).toBe("");
    startCall(who);
    useLive.setState({ seconds: 303, state: live({ muted: true }) });
    const html = draw("bar");
    expect(html).toContain("Muted · 5:03");
    expect(html).toContain('href="#/c/dm1/call"');
    expect(html).toContain('aria-label="Unmute"');
    expect(html).toContain('aria-label="End call"');
  });
});

describe("what it gets done on a call", () => {
  const run = (...tools: [string, unknown?][]) => tools.reduce<CallJob[]>((jobs, [name, input]) => startJob(jobs, name, input), []);
  const words = (jobs: CallJob[]) => jobs.map((j) => [jobText(j), jobNote(j)]);
  it("folds repeats, finishes the step before, and names connected apps", () => {
    const jobs = run(["WebSearch", { query: "flour prices" }], ["WebFetch", { url: "https://www.hollismill.com/flour" }], ["WebFetch", { url: "https://greengate.com/" }], ["mcp__google_drive__create", {}]);
    expect(words(jobs)).toEqual([["Searched the web", "flour prices"], ["Read 2 pages", ""], ["Using Google drive", "Now"]]);
    expect(words(endJobs(jobs)).at(-1)).toEqual(["Used Google drive", ""]);
    expect(words(endJobs(jobs, true)).at(-1)).toEqual(["Used Google drive", "Didn't work"]);
  });
  it("leaves out planning, memory look-ups and Bubble AI's own odds and ends", () => {
    expect(run(["TodoWrite", {}], ["mcp__wisp__memory_search", { q: "x" }], ["mcp__wisp__something", {}])).toEqual([]);
  });
  it("shows a file by its name and a command by what it's for, never the command itself", () => {
    expect(words(endJobs(run(["Edit", { file_path: "/Users/maya/secret/Orders.csv" }], ["Bash", { command: "curl -H 'token: abc'", description: "Check the order" }])))).toEqual([["Edited files", "Orders.csv"], ["Ran a command", "Check the order"]]);
    expect(words(endJobs(run(["Bash", { command: "curl -H 'token: abc'" }])))).toEqual([["Ran a command", ""]]);
  });
  it("keeps each helper on its own row until it's done, and drops what you stopped", () => {
    let jobs = helperJob(run(["WebSearch", { query: "a" }]), { type: "subagent", id: "s1", name: "Prices", state: "working" });
    jobs = startJob(jobs, "WebFetch", { url: "https://a.com" });
    jobs = helperJob(jobs, { type: "subagent", id: "s1", step: "Reading" });
    expect(words(jobs)).toEqual([["Searched the web", "a"], ["Prices", "Now"], ["Browsing", "Now"]]);
    expect(words(helperJob(jobs, { type: "subagent", id: "s1", state: "failed" }))[1]).toEqual(["Prices", "Didn't work"]);
    expect(words(dropJobs(jobs))).toEqual([["Searched the web", "a"]]);
  });
  it("copes with odd input", () => {
    for (const input of [null, 3, "x", { url: "not a url" }, { file_path: "" }, { query: 5 }]) for (const name of ["WebFetch", "Read", "WebSearch", ""]) expect(() => words(startJob([], name, input))).not.toThrow();
    expect(startJob(Array.from({ length: 30 }, (_, i) => ({ id: i, kind: "read" as const, key: `${i}`, detail: "", count: 1, state: "done" as const })), "WebSearch").length).toBe(20);
  });
});
