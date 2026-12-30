import { describe, expect, it } from "vitest";
import type { TaughtTaskView } from "@bubble-ai/core";
import { setFinal, rename } from "./planEdit.ts";
import { headStatus, lastTryWords, nothingToSave, olderRuns, sameRuns, scheduleBlock, stepResults, wholeNote } from "./status.ts";
import { sales } from "./testTask.ts";

const now = new Date(2026, 11, 24, 15, 0);
const at = new Date(2026, 11, 24, 14, 14).toISOString();
const view = (over: Partial<TaughtTaskView> = {}): TaughtTaskView => ({
  id: "tt1", agentId: "a1", createdBy: "u1", status: "review", plan: sales(), recording: { name: "", on: { kind: "mine" }, steps: [], durationMs: 1 }, skillId: null, version: 0,
  createdAt: at, updatedAt: at, writing: false, chat: null, changed: true, schedule: null, trying: null, lastTry: null, ...over,
});
const tried = (ok: boolean, steps: { id: string; ok: boolean; why?: string }[] = [], step: string | null = null) => ({ tried: { version: 0, at, ok, steps }, lastTry: { id: "t", step, status: ok ? ("worked" as const) : ("failed" as const), at } });
const all = (ok = true) => sales().steps.map((s) => ({ id: s.id, ok }));

describe("the words beside the name", () => {
  it("says it was never tried, that it worked or didn't, and when", () => {
    expect(headStatus(view(), null, now)).toEqual({ text: "Not tried yet" });
    expect(headStatus(view(tried(true, all())), null, now, "12h")).toEqual({ text: "Worked today 2:14 PM", tone: "ok" });
    // the agent may report the whole without saying each step
    expect(headStatus(view(tried(true)), null, now, "12h")).toEqual({ text: "Worked today 2:14 PM", tone: "ok" });
    expect(headStatus(view(tried(false)), null, now)).toEqual({ text: "Didn't work", tone: "bad" });
  });
  it("doesn't call one step tried the whole thing working", () => {
    expect(headStatus(view(tried(true, [{ id: "p4", ok: true }], "p4")), null, now, "12h")).toEqual({ text: "Step 4 worked today 2:14 PM", tone: "ok" });
    expect(headStatus(view(tried(true, [{ id: "p4", ok: true }, { id: "p2", ok: true }], "p4")), null, now)).toEqual({ text: "2 of 7 steps worked", tone: "ok" });
  });
  it("says it changed since, once what runs is different from what was tried", () => {
    const stale = view({ lastTry: { id: "t", step: null, status: "worked", at } });
    expect(headStatus(stale, null, now)).toEqual({ text: "Changed since it was tried" });
    // an unsent change that runs differently hides the ticks; a new name doesn't
    const fresh = view(tried(true, all()));
    expect(headStatus(fresh, setFinal(sales(), "p1", true), now)).toEqual({ text: "Changed since it was tried" });
    expect(sameRuns(fresh, rename(sales(), "Other name"))).toBe(true);
    expect(headStatus(view({ trying: { id: "x", step: null, status: "running", since: at } }), null, now)).toBeNull();
  });
});

describe("a try's results", () => {
  const failed = view({ ...tried(false, [{ id: "p1", ok: true }, { id: "p4", ok: false, why: "No Export button" }]) });
  it("ticks the steps that passed and says why one didn't", () => {
    expect([...stepResults(failed, null)]).toEqual([["p1", { id: "p1", ok: true }], ["p4", { id: "p4", ok: false, why: "No Export button" }]]);
    expect(stepResults(failed, setFinal(sales(), "p1", true)).size).toBe(0);
    expect(wholeNote(failed, null)).toBeNull();
  });
  it("says what went wrong with the whole when no step is to blame", () => {
    const whole = view({ tried: { version: 0, at, ok: false, steps: [] }, lastTry: { id: "t", step: null, status: "failed", note: "It stopped before saying how it went.", at } });
    expect(wholeNote(whole, null)).toBe("It stopped before saying how it went.");
    expect(wholeNote(view(tried(false)), null)).toBe("It didn't work.");
    // a step that failed an earlier time doesn't hide what the newest try said
    const merged = view({ tried: { version: 0, at, ok: false, steps: [{ id: "p4", ok: false, why: "No button" }] }, lastTry: { id: "t", step: null, status: "failed", note: "The sign-in page came up", at } });
    expect(wholeNote(merged, null)).toBe("The sign-in page came up");
    expect(wholeNote({ ...merged, lastTry: { ...merged.lastTry!, note: "No button" } }, null)).toBeNull();
    expect(wholeNote(view(tried(true, all())), null)).toBeNull();
  });
});

describe("turning a schedule on", () => {
  it("is off for a task on their Mac, and after a try that didn't work, even once changed", () => {
    expect(scheduleBlock(view(), sales({ runs: "mine" }))).toBe("Runs on this Mac with you, so it can't run by itself");
    expect(scheduleBlock(view(tried(false)), sales())).toBe("Last try didn't work");
    expect(scheduleBlock(view({ lastTry: { id: "t", step: null, status: "failed", at } }), sales())).toBe("Last try didn't work");
    expect(scheduleBlock(view(), sales())).toBeNull();
    expect(scheduleBlock(view(tried(true, all())), sales())).toBeNull();
  });
  it("says how the last try went", () => {
    expect(lastTryWords(view(), null, now)).toEqual({ text: "Not tried yet" });
    expect(lastTryWords(view(tried(true, all())), null, now, "12h")).toEqual({ text: "Today 2:14 PM, worked", tone: "ok" });
    expect(lastTryWords(view(tried(false)), null, now, "12h")).toEqual({ text: "Today 2:14 PM, didn't work", tone: "bad" });
    expect(lastTryWords(view({ lastTry: { id: "t", step: null, status: "worked", at } }), null, now)).toEqual({ text: "Changed since it was tried" });
  });
  it("says Saved when there's nothing new, and notices an older version running", () => {
    expect(nothingToSave(view(), null)).toBe(false);
    expect(nothingToSave(view({ version: 2, changed: false }), null)).toBe(true);
    expect(nothingToSave(view({ version: 2, changed: false }), sales())).toBe(false);
    const on = { routineId: "r", enabled: true, schedule: "0 8 1 * *", timezone: "UTC", version: 2, inputs: {} };
    expect(olderRuns(view({ version: 2, changed: false, schedule: on }), null)).toBe(false);
    expect(olderRuns(view({ version: 3, changed: false, schedule: on }), null)).toBe(true);
    expect(olderRuns(view({ version: 2, changed: true, schedule: on }), null)).toBe(true);
    expect(olderRuns(view({ version: 3, schedule: { ...on, enabled: false, version: null } }), null)).toBe(false);
  });
});
