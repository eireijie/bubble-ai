import type { Session } from "@bubble-ai/core";
import { describe, expect, it, vi } from "vitest";
import type { ComputerInfo } from "../store.ts";
import { pauseRows } from "./agentWork.ts";
import { fullAsked, fullHref } from "./fullView.ts";
import { barWords, doingNow, movedTo, screenState, whoseComputer, type BarFacts } from "./state.ts";

vi.mock("../theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false }));

const now = Date.parse("2026-12-25T12:00:00Z");
const ago = (s: number) => new Date(now - s * 1000).toISOString();
const scout = { id: "scout", name: "Scout", computerId: "desk" };
const c = (more: object = {}) => ({ id: "desk", name: "Desk", kind: "vm", config: {}, agents: ["scout"], online: true, paused: false, status: "ready", statusText: "", controller: null, help: null, activity: null, ...more }) as unknown as ComputerInfo;

describe("whether the screen can show", () => {
  const text = (more: object) => {
    const s = screenState(c(more), scout);
    return s.shows ? "shows" : [s.text, s.start ?? (s.waiting ? "waiting" : "")].join("|");
  };
  it("shows, or says why not and what would help", () => {
    expect(text({})).toBe("shows");
    expect(text({ online: false })).toBe("Desk is offline|");
    expect(text({ online: false, arriving: true })).toBe("Connecting…|waiting");
    expect(text({ paused: true })).toBe("Desk is off for agents|");
    expect(text({ status: "stopped" })).toBe("Desk is off|Turn it on");
    expect(text({ status: "starting" })).toBe("Starting…|waiting");
    expect(text({ status: "starting", statusText: "Getting its picture" })).toBe("Getting its picture|waiting");
    expect(text({ status: "error" })).toMatch(/\|Try again$/);
    // on the shared computer, a screen that isn't up isn't started for a look
    expect(text({ screens: ["bex"] })).toBe("Scout isn't using its screen now|");
    expect(text({ screens: ["scout"] })).toBe("shows");
  });
  it("never shows a person's own screen, whatever its device allows", () => {
    expect(text({ kind: "device", name: "Mac" })).toMatch(/^Mac's own screen stays private/);
  });
});

describe("the bar's words", () => {
  const facts = (more: Partial<BarFacts> = {}): BarFacts => ({ whose: "Scout's computer", agent: scout, screen: { shows: true }, dropped: false, mine: false, by: null, cutOff: false, went: false, ask: null, helped: null, doing: null, moved: null, ...more });
  const line = (more: Partial<BarFacts>) => {
    const w = barWords(facts(more));
    return `${w.title} / ${w.sub}`;
  };
  it("say what it's doing, and whose computer it is", () => {
    expect(line({ doing: "Checking prices" })).toBe("Checking prices / Scout's computer");
    expect(line({})).toBe("Scout isn't using it now / Scout's computer");
  });
  it("say who has control, and why it needs you", () => {
    expect(line({ mine: true })).toBe("You have control / Scout's computer · Scout waits");
    expect(line({ mine: true, ask: "Sign in to Greenway" })).toBe("You have control / Scout needs you: Sign in to Greenway");
    expect(line({ ask: "Sign in to Greenway" })).toBe("Sign in to Greenway / Scout needs you · Scout's computer");
    expect(line({ helped: "Sign in to Greenway", doing: "Checking prices" })).toBe("Sign in to Greenway / Helped · Scout's computer");
    expect(line({ by: "Sam", doing: "Checking prices" })).toBe("Sam has control / Scout's computer");
    expect(line({ went: true, doing: "Checking prices" })).toBe("You no longer have control / Scout's computer");
  });
  it("never claim control works when nothing reaches the computer", () => {
    expect(line({ mine: true, cutOff: true })).toBe("Not connected / Nothing you do reaches it now");
    expect(line({ mine: true, dropped: true })).toBe("The picture stopped / You still have control");
    expect(line({ mine: true, screen: { shows: false, text: "Desk is offline" } })).toBe("Desk is offline / Scout's computer");
  });
  it("say when the agent went on somewhere else", () => {
    expect(line({ moved: { name: "Mini" }, doing: "Checking prices" })).toBe("Scout moved to Mini / You still see Scout's computer");
    // but not over your own control of this one
    expect(line({ moved: { name: "Mini" }, mine: true })).toMatch(/^You have control/);
  });
  it("name the computer", () => {
    expect(whoseComputer(c(), scout)).toBe("Desk");
    expect(whoseComputer(c({ kind: "window" }), scout)).toBe("Scout's window");
    expect(whoseComputer(c({ screens: [] }), scout)).toBe("Scout's screen");
    expect(whoseComputer(c({ config: { shared: true } }))).toBe("Shared computer");
  });
});

describe("where its agent is", () => {
  const working = (s: number, agentId = "scout") => ({ agentId, text: "Opening a page", at: ago(s) });
  it("is still here while it works here, or nothing says otherwise", () => {
    expect(movedTo(c({ activity: working(5) }), scout, [c({ activity: working(5) }), c({ id: "mini" })], now)).toBeNull();
    expect(movedTo(c(), scout, [c(), c({ id: "mini" })], now)).toBeNull();
    expect(movedTo(c(), undefined, [c(), c({ id: "mini", activity: working(1) })], now)).toBeNull();
  });
  it("is where it moved last, once it works there", () => {
    const mini = c({ id: "mini", name: "Mini", activity: working(2) });
    expect(movedTo(c({ activity: working(20) }), scout, [c(), mini], now)?.id).toBe("mini");
    // another agent on that one says nothing about this one
    expect(movedTo(c(), scout, [c(), c({ id: "mini", activity: working(2, "bex") })], now)).toBeNull();
    // and what it did there a while ago is over
    expect(movedTo(c(), scout, [c(), c({ id: "mini", activity: working(300) })], now)).toBeNull();
  });
  it("is the computer it was given since, once it's done here", () => {
    const given = { ...scout, computerId: "mini" }, all = [c(), c({ id: "mini" })];
    expect(movedTo(c(), given, all, now)?.id).toBe("mini");
    expect(movedTo(c({ activity: working(5) }), given, all, now)).toBeNull();
  });
  it("what it's doing goes stale", () => {
    expect(doingNow(c({ activity: working(5) }), "scout", undefined, now)).toBe("Opening a page");
    expect(doingNow(c({ activity: working(90) }), "scout", undefined, now)).toBeNull();
    expect(doingNow(c({ activity: working(5, "bex") }), "scout", undefined, now)).toBeNull();
  });
});

describe("pausing its work", () => {
  const s = (id: string, more: object = {}) => ({ id, runId: `r-${id}`, agentId: "scout", agentHandle: "scout", title: `Task ${id}`, asked: "", state: "working", finishedAt: null, background: false, dm: true, ...more }) as unknown as Session;
  const labels = (list: Session[], live = {}) => pauseRows(scout, list, live).map((r) => r.label);
  it("offers the one thing it's on, or carrying on with it", () => {
    expect(labels([s("1")])).toEqual(["Pause Scout"]);
    expect(labels([s("1", { state: "paused" })])).toEqual(["Resume Scout"]);
    expect(labels([s("1", { state: "done", finishedAt: ago(1) }), s("2", { agentId: "bex" }), s("3", { background: true })])).toEqual([]);
    // it asked something and ended its turn: there's nothing to hold
    expect(labels([s("1", { state: "waiting", finishedAt: ago(1) })])).toEqual([]);
  });
  it("on several things: what's on the computer, by name", () => {
    expect(labels([s("1"), s("2")])).toEqual(["Pause “Task 1”", "Pause “Task 2”"]);
    expect(labels([s("1"), s("2")], { "r-2": { usedComputer: true } })).toEqual(["Pause Scout"]);
    expect(labels([s("1"), s("2", { state: "paused" })])).toEqual(["Pause “Task 1”", "Resume “Task 2”"]);
  });
});

describe("the full view's address", () => {
  it("says which computer, whose screen and what's open", () => {
    expect(fullAsked(fullHref("desk", "scout"))).toEqual({ computerId: "desk", agentId: "scout" });
    expect(fullAsked(fullHref("a/b", null, "files"))).toEqual({ computerId: "a/b", agentId: null, panel: "files" });
    for (const no of ["#/computers/desk", "#/computers/desk/watch/scout", "#/computers/desk/fuller", "#/computers/desk/full/a/b/c", "#/computers/%/full"]) expect(fullAsked(no)).toBeNull();
  });
});
