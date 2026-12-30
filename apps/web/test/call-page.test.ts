import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false, usePrefersDark: () => true }));
vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
vi.stubGlobal("window", { innerWidth: 1440, innerHeight: 900, addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
import { CallBar, CallPage } from "../src/voice/CallScreen.tsx";
import { INITIAL_CALL, callPhase, type CallState } from "../src/voice/call.ts";
import { dropJobs, endJobs, helperJob, jobNote, jobText, startJob, type CallJob } from "../src/voice/jobs.ts";
import { askAnsweredBy, askIsSpoken, endCall, hideAsk, saidAloud, showAsk, startCall, useLive } from "../src/voice/live.ts";
import { askFrom, plainAsk } from "../src/voice/ask.tsx";
import { spokenAnswer } from "../src/voice/text.ts";
import { callVoices } from "../src/voice/VoiceRow.tsx";
import { useStore } from "../src/store.ts";

const scout = { id: "a1", name: "Scout", handle: "scout", status: "online", settings: {} };
const who = { agentId: "a1", channelId: "dm1", mention: false };
const live = (patch: Partial<CallState> = {}): CallState => { const s = { ...INITIAL_CALL, ready: true, startedAt: 1000, ...patch }; return { ...s, phase: callPhase(s) }; };
beforeEach(() => { useStore.setState({ agents: [scout] as never, connected: true }); });
afterEach(() => { useLive.setState({ call: null, state: null, seconds: 0, lines: [], controls: null, speak: null, ask: null, talkedPast: [], record: null }); });
// a server render reads a store's first state, so the call is put there too
const draw = (what: "page" | "bar") => {
  const had = [useLive, useStore].map((s) => { const first = s.getInitialState() as object; const was = { ...first }; Object.assign(first, s.getState()); return () => Object.assign(first, was); });
  try { return renderToStaticMarkup(what === "page" ? createElement(CallPage, { who, name: "Scout" }) : createElement(CallBar)); }
  finally { had.forEach((undo) => undo()); }
};

describe("the call's page with a lot of text", () => {
  it("stays as tall as the window, so its buttons are always there, and your words keep to a few lines", () => {
    startCall(who);
    useLive.setState({ state: live({ userCaption: "I was thinking about it. ".repeat(80), agentCaption: "Sure." }) });
    const html = draw("page");
    // without min-h-0 the page grows with its text and pushes the buttons out of the window
    expect(/<section aria-label="Call with Scout" class="([^"]*)"/.exec(html)![1].split(" ")).toEqual(expect.arrayContaining(["min-h-0", "flex-1", "flex-col"]));
    expect(html).toMatch(/<p class="max-h-\[100px\][^"]*overflow-y-auto[^"]*">“I was thinking/);
  });
});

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
  it("has Voice between Type and End, for the people who can change the agent", () => {
    startCall(who);
    useLive.setState({ speak: "openai", state: live() });
    const labels = () => [...draw("page").matchAll(/<\/span>(Mute|Type|Voice|End)<\/button>/g)].map((m) => m[1]);
    expect(labels()).toEqual(["Mute", "Type", "Voice", "End"]);
    useStore.setState({ me: { role: "guest" } as never });
    expect(labels()).toEqual(["Mute", "Type", "End"]);
    useStore.setState({ me: null });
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

describe("the voices offered on a call", () => {
  const mac = [["Bubbles", "en-US"], ["Eddy (English (United States))", "en-US"], ["Samantha", "en-US"], ["Daniel", "en-GB"], ["Karen", "en-AU"], ["Moira", "en-IE"], ["Tessa", "en-ZA"]].map(([name, lang]) => ({ name, lang, voiceURI: name }));
  const offer = (o: Partial<Parameters<typeof callVoices>[0]>) => { const { now, list } = callVoices({ engine: "device", voices: mac, language: "en-US", handle: "harry", saved: undefined, ...o }); return { now, names: list.map((v) => v.name) }; };
  it("the good ones of the computer, marking the one it speaks with even when none was picked", () => {
    expect(offer({})).toEqual({ now: "Daniel", names: ["Samantha", "Daniel", "Karen", "Moira"] });
  });
  it("one picked from the full list comes first", () => {
    expect(offer({ saved: { device: "Eddy (English (United States))" } })).toEqual({ now: "Eddy (English (United States))", names: ["Eddy", "Samantha", "Daniel", "Karen"] });
  });
  it("the online ones when those speak on calls", () => {
    expect(offer({ engine: "openai", saved: { openai: "nova" } })).toEqual({ now: "nova", names: ["Nova", "Alloy", "Ash", "Ballad"] });
    expect(offer({ engine: "elevenlabs", saved: { elevenlabs: "mine" } }).names[0]).toBe("Saved voice");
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
  it("says when it works in an app on your Mac, and leaves out its looks at your screen", () => {
    const jobs = run(["mcp__wisp__screen_see", {}], ["mcp__wisp__mac_look", { app: "Numbers" }], ["mcp__wisp__mac_do", { app: "Numbers" }]);
    expect(words(jobs)).toEqual([["Working in an app on your Mac", "Now"]]);
    expect(words(endJobs(jobs))).toEqual([["Took 2 steps on your Mac", ""]]);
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

describe("answering its question out loud", () => {
  const at = (ms: number) => new Date(ms).toISOString();
  it("takes only a plain yes or no", () => {
    for (const t of ["Yes.", "yeah", "Go ahead", "yes please", "Yes, go ahead.", "do it"]) expect(spokenAnswer(t)).toBe("yes");
    for (const t of ["No", "not yet", "No, don't", "hold off please", "not now"]) expect(spokenAnswer(t)).toBe("no");
    for (const t of ["yes but only three bags", "is that the yes button", "no idea what that means", "okay", "", "stop", "yes or no", "I said yes to Sam", "don't ask me again"]) expect(spokenAnswer(t)).toBeNull();
  });
  it("needs the question to be from this call, on screen for a moment, with nothing else said since", () => {
    vi.useFakeTimers({ now: 1_000_000 });
    try {
      startCall(who);
      useLive.setState({ state: live({ startedAt: 1_000_000 }) });
      expect(askAnsweredBy(true)).toBeNull();
      // one left from yesterday
      showAsk("old", at(1000), true);
      vi.advanceTimersByTime(5000);
      expect(askIsSpoken(useLive.getState())).toBe(false);
      expect(askAnsweredBy(true)).toBeNull();
      // one asked just now
      showAsk("new", at(1_004_000), true);
      expect(askAnsweredBy(true)).toBeNull();
      vi.advanceTimersByTime(1300);
      expect(askAnsweredBy(true)).toBe("new");
      useLive.setState({ state: live({ startedAt: 1_000_000, muted: true }) });
      expect(askAnsweredBy(true)).toBeNull();
      useLive.setState({ state: live({ startedAt: 1_000_000 }) });
      // you changed the subject: a later yes isn't about it, even if it leaves the screen and comes back
      expect(askAnsweredBy(false)).toBeNull();
      hideAsk("new");
      showAsk("new", at(1_004_000), true);
      vi.advanceTimersByTime(1300);
      expect(askAnsweredBy(true)).toBeNull();
      // one with a draft to read is never answered by voice
      showAsk("draft", at(1_006_000), false);
      vi.advanceTimersByTime(1300);
      expect(askAnsweredBy(true)).toBeNull();
    } finally { vi.useRealTimers(); }
  });
  /** A call with one question on screen for five seconds; what's done then is up to the test. */
  const asking = (run: (now: () => number) => void, seen = true) => {
    vi.useFakeTimers({ now: 1_000_000 });
    try {
      startCall(who);
      useLive.setState({ state: live({ startedAt: 1_000_000 }) });
      showAsk("q", at(1_000_000), true, seen);
      vi.advanceTimersByTime(5000);
      run(() => Date.now());
    } finally { vi.useRealTimers(); }
  };
  it("goes by when the yes was begun, however late its words come", () => asking((now) => {
    hideAsk("q");
    showAsk("q", at(1_000_000), true);
    const shown = now();
    vi.advanceTimersByTime(3000);
    expect(askAnsweredBy(true, shown - 300)).toBeNull();
    expect(askAnsweredBy(true, shown + 1100)).toBeNull();
    // that yes was for something else, and one more is for this
    expect(askAnsweredBy(true, shown + 1200)).toBe("q");
  }));
  it("isn't for a question nobody can see, until it was read out", () => asking((now) => {
    expect(askIsSpoken(useLive.getState())).toBe(false);
    expect(askAnsweredBy(true)).toBeNull();
    // it's being read out
    const from = now();
    saidAloud("q");
    vi.advanceTimersByTime(2000);
    expect(askAnsweredBy(true)).toBeNull();
    saidAloud("q", from);
    expect(askIsSpoken(useLive.getState())).toBe(true);
    expect(askAnsweredBy(true, from + 500)).toBeNull();
    expect(askAnsweredBy(true)).toBe("q");
  }, false));
  it("is for what the agent said last, and only that", () => asking((now) => {
    expect(askIsSpoken(useLive.getState())).toBe(true);
    // "Want me to add your flight to your calendar?"
    saidAloud(null);
    expect(askIsSpoken(useLive.getState())).toBe(false);
    expect(askAnsweredBy(true)).toBeNull();
    // nor is the same yes once more, as nothing seemed to happen
    expect(askAnsweredBy(true)).toBeNull();
    // asked again, it's what was asked last: for a yes begun since, not for one that's still to the words before it
    saidAloud(null);
    saidAloud("q");
    expect(askIsSpoken(useLive.getState())).toBe(true);
    const back = now();
    vi.advanceTimersByTime(3000);
    expect(askAnsweredBy(true, back - 200)).toBeNull();
    expect(askAnsweredBy(true, back + 1100)).toBeNull();
    expect(askAnsweredBy(true, back + 1200)).toBe("q");
  }));
  it("shows \"Say yes, or\", and \"Say it again, or\" once a yes was too soft", () => {
    const createdAt = new Date().toISOString();
    startCall(who);
    useStore.setState({ approvals: { q: { id: "q", agentId: "a1", channelId: "dm1", threadId: null, status: "pending", createdAt, summary: "Email the landlord" } } as never });
    useLive.setState({ state: live({ startedAt: Date.now() }) });
    showAsk("q", createdAt, true);
    expect(draw("page")).toContain("Say yes, or");
    useLive.setState({ missed: "q" });
    expect(draw("page")).toContain("Say it again, or");
    useStore.setState({ approvals: {} });
  });
  it("shows the question it read out last first, then others of this call, then its other jobs'", () => {
    const a = (id: string, threadId: string | null) => ({ id, agentId: "a1", channelId: "dm1", threadId, status: "pending", createdAt: `2026-01-0${id}`, summary: id }) as never;
    const all = { 1: a("1", null), 2: a("2", null), 3: a("3", "asked1"), 4: a("4", "job") };
    const call = { read: null, talkedPast: [] as string[], roots: ["asked1"] };
    const first = (over: object = {}) => askFrom(all, "a1", "dm1", "owner", { ...call, ...over })?.id;
    expect(first()).toBe("3");
    expect(first({ roots: [] })).toBe("2");
    expect(first({ read: { id: "1", at: null } })).toBe("1");
    expect(first({ read: { id: "1", at: null }, talkedPast: ["1"] })).toBe("3");
    expect(askFrom({ 4: all[4] }, "a1", "dm1", "owner", call)?.id).toBe("4");
  });
  it("shows the newest question of this agent in this chat, and none to guests", () => {
    const a = (id: string, over: object = {}) => ({ id, agentId: "a1", channelId: "dm1", status: "pending", createdAt: `2026-01-0${id}`, summary: id, ...over }) as never;
    const all = { 1: a("1"), 2: a("2"), 3: a("3", { status: "approved" }), 4: a("4", { agentId: "a2" }), 5: a("5", { channelId: "dm2" }) };
    expect(askFrom(all, "a1", "dm1", "owner")?.id).toBe("2");
    expect(askFrom(all, "a1", "dm1", "guest")).toBeNull();
    expect(plainAsk(a("1"))).toBe(true);
    expect(plainAsk(a("1", { apple: {} }))).toBe(false);
    expect(plainAsk(a("1", { login: {} }))).toBe(false);
  });
});
