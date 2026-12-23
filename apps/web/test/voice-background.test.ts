import { describe, expect, it } from "vitest";
import { BackgroundWork, brief } from "../src/voice/background.ts";

/** A work book with a clock the test moves by hand. */
function book(o: ConstructorParameters<typeof BackgroundWork>[0] = {}) {
  let t = 1_000_000;
  const w = new BackgroundWork({ ...o, now: () => t });
  return { w, tick: (ms: number) => { t += ms; }, now: () => t };
}

describe("brief", () => {
  it("collapses whitespace and trims", () => {
    expect(brief("  one \n\n two\t three  ")).toBe("one two three");
  });
  it("leaves text at or under the limit alone", () => {
    expect(brief("abcde", 5)).toBe("abcde");
    expect(brief("")).toBe("");
  });
  it("cuts at a word with an ellipsis, never longer than max", () => {
    const out = brief("alpha beta gamma delta", 12);
    expect(out).toBe("alpha beta…");
    expect(out.length).toBeLessThanOrEqual(12);
  });
  it("cuts a single long word hard", () => {
    const out = brief("x".repeat(50), 10);
    expect(out.length).toBeLessThanOrEqual(10);
    expect(out.endsWith("…")).toBe(true);
  });
  it("defaults to 160 characters", () => {
    expect(brief("word ".repeat(100)).length).toBeLessThanOrEqual(160);
  });
});

describe("tracking tasks", () => {
  it("adds, finds and lists tasks, remembering when they started and last spoke", () => {
    const { w, now } = book();
    expect(w.size).toBe(0);
    w.add("r1", "t1", "Sorting");
    expect(w.size).toBe(1);
    expect(w.has("r1")).toBe(true);
    expect(w.has("nope")).toBe(false);
    expect(w.get("r1")).toEqual({ runId: "r1", threadId: "t1", label: "Sorting", startedAt: now(), spokeAt: now(), updates: 0 });
    expect(w.runIds()).toEqual(["r1"]);
    expect(w.list()).toHaveLength(1);
  });
  it("ignores adding the same run twice (keeps the first label)", () => {
    const { w } = book();
    w.add("r1", null, "first");
    w.add("r1", "other", "second");
    expect(w.size).toBe(1);
    expect(w.get("r1")).toMatchObject({ threadId: null, label: "first" });
  });
  it("finds the task for a thread, null (and undefined) meaning the top of the chat", () => {
    const { w } = book();
    w.add("top", null, "a");
    w.add("r2", "t2", "b");
    expect(w.forThread(null)?.runId).toBe("top");
    expect(w.forThread(undefined)?.runId).toBe("top");
    expect(w.forThread("t2")?.runId).toBe("r2");
    expect(w.forThread("t3")).toBeUndefined();
  });
  it("a threaded-only book has nothing at the top of the chat", () => {
    const { w } = book();
    w.add("r2", "t2", "b");
    expect(w.forThread(null)).toBeUndefined();
    expect(w.forThread(undefined)).toBeUndefined();
  });
  it("keeps insertion order for list and runIds", () => {
    const { w } = book();
    w.add("a", null, "1"); w.add("b", "t", "2"); w.add("c", "u", "3");
    expect(w.runIds()).toEqual(["a", "b", "c"]);
    expect(w.list().map((t) => t.label)).toEqual(["1", "2", "3"]);
  });
});

describe("summary and activity", () => {
  it("is empty with no tasks", () => {
    expect(book().w.summary()).toEqual({ count: 0, label: "" });
  });
  it("shows the count and the newest task's label", () => {
    const { w } = book();
    w.add("a", null, "Reading a.ts");
    expect(w.summary()).toEqual({ count: 1, label: "Reading a.ts" });
    w.add("b", "t", "Searching the web");
    expect(w.summary()).toEqual({ count: 2, label: "Searching the web" });
  });
  it("activity updates the label, ignoring empty labels and unknown runs", () => {
    const { w } = book();
    w.add("a", null, "old");
    w.activity("a", "new");
    expect(w.get("a")!.label).toBe("new");
    w.activity("a", "");
    expect(w.get("a")!.label).toBe("new");
    expect(() => w.activity("ghost", "x")).not.toThrow();
    expect(w.has("ghost")).toBe(false);
    expect(w.summary().label).toBe("new");
  });
});

describe("progress", () => {
  it("is refused for an unknown run or an empty line", () => {
    const { w, tick } = book();
    expect(w.progress("none", "hello")).toBe(false);
    w.add("a", null, "x");
    tick(60_000);
    expect(w.progress("a", "   ")).toBe(false);
    expect(w.waiting).toBe(0);
  });
  it("is refused within the gap after the task was handed over (spokeAt = add time)", () => {
    const { w, tick } = book();
    w.add("a", null, "x");
    tick(29_999);
    expect(w.progress("a", "Halfway.")).toBe(false);
    expect(w.waiting).toBe(0);
    tick(1);
    expect(w.progress("a", "Halfway.")).toBe(true);
    expect(w.waiting).toBe(1);
  });
  it("holds a short line, then the gap restarts from when it was kept", () => {
    const { w, tick } = book();
    w.add("a", null, "x");
    tick(30_000);
    expect(w.progress("a", "First.")).toBe(true);
    tick(10_000);
    expect(w.progress("a", "Second.")).toBe(false);
    tick(20_000);
    expect(w.progress("a", "Second.")).toBe(true);
    expect(w.get("a")!.updates).toBe(2);
  });
  it("allows at most maxUpdates per task, then refuses forever", () => {
    const { w, tick } = book();
    w.add("a", null, "x");
    for (let i = 0; i < 3; i++) { tick(30_000); expect(w.progress("a", `Line ${i}.`)).toBe(true); w.next(); }
    tick(10 * 60_000);
    expect(w.progress("a", "Line 4.")).toBe(false);
    expect(w.get("a")!.updates).toBe(3);
  });
  it("honors custom gap and max options", () => {
    const { w, tick } = book({ progressGapMs: 1000, maxUpdates: 1 });
    w.add("a", null, "x");
    tick(1000);
    expect(w.progress("a", "One.")).toBe(true);
    tick(5000);
    expect(w.progress("a", "Two.")).toBe(false);
  });
  it("a newer line replaces one still held from the same task", () => {
    const { w, tick } = book();
    w.add("a", null, "x");
    tick(30_000); w.progress("a", "First.");
    tick(30_000); w.progress("a", "Second.");
    expect(w.waiting).toBe(1);
    expect(w.next()?.text).toBe("Second.");
    expect(w.next()).toBeUndefined();
  });
  it("replacing doesn't touch another task's held line", () => {
    const { w, tick } = book();
    w.add("a", null, "x"); w.add("b", "t", "y");
    tick(30_000);
    w.progress("a", "A one."); w.progress("b", "B one.");
    tick(30_000);
    w.progress("a", "A two.");
    expect(w.waiting).toBe(2);
    expect([w.next()?.text, w.next()?.text]).toEqual(["B one.", "A two."]);
  });
  it("shortens a long line with brief", () => {
    const { w, tick } = book();
    w.add("a", null, "x");
    tick(30_000);
    w.progress("a", "word ".repeat(100));
    expect(w.next()!.text.length).toBeLessThanOrEqual(160);
  });
  it("a refused progress doesn't replace the held line", () => {
    const { w, tick } = book({ maxUpdates: 1 });
    w.add("a", null, "x");
    tick(30_000); w.progress("a", "Kept.");
    tick(30_000); expect(w.progress("a", "Refused.")).toBe(false);
    expect(w.next()?.text).toBe("Kept.");
  });
});

describe("done", () => {
  it("returns undefined for an unknown run and holds nothing", () => {
    const { w } = book();
    expect(w.done("none", "Hi.")).toBeUndefined();
    expect(w.waiting).toBe(0);
  });
  it("removes the task, returns it, and holds its answer", () => {
    const { w, now } = book();
    w.add("a", "t", "x");
    const task = w.done("a", "  All done.  ");
    expect(task).toMatchObject({ runId: "a", threadId: "t" });
    expect(w.has("a")).toBe(false);
    expect(w.size).toBe(0);
    expect(w.next()).toEqual({ runId: "a", kind: "done", text: "All done.", at: now() });
  });
  it("holds nothing for a blank answer but still removes the task", () => {
    const { w } = book();
    w.add("a", null, "x");
    expect(w.done("a", "   ")?.runId).toBe("a");
    expect(w.has("a")).toBe(false);
    expect(w.waiting).toBe(0);
  });
  it("drops its held progress line (old news) and holds just the done", () => {
    const { w, tick } = book();
    w.add("a", null, "x"); w.add("b", "t", "y");
    tick(30_000);
    w.progress("a", "A going."); w.progress("b", "B going.");
    w.done("a", "A finished.");
    expect(w.waiting).toBe(2);
    expect(w.next()).toMatchObject({ runId: "b", kind: "progress" });
    expect(w.next()).toMatchObject({ runId: "a", kind: "done", text: "A finished." });
  });
});

describe("forget and clear", () => {
  it("forget drops the task and everything held about it, leaving others", () => {
    const { w, tick } = book();
    w.add("a", null, "x"); w.add("b", "t", "y");
    tick(30_000);
    w.progress("a", "A."); w.progress("b", "B.");
    w.forget("a");
    expect(w.has("a")).toBe(false);
    expect(w.has("b")).toBe(true);
    expect(w.waiting).toBe(1);
    expect(w.next()?.runId).toBe("b");
  });
  it("forget removes a held done too, and an unknown run is harmless", () => {
    const { w } = book();
    w.add("a", null, "x");
    w.done("a", "Done.");
    w.forget("a");
    w.forget("never");
    expect(w.waiting).toBe(0);
  });
  it("clear removes tasks and held announcements", () => {
    const { w, tick } = book();
    w.add("a", null, "x"); w.add("b", "t", "y");
    tick(30_000);
    w.progress("a", "A.");
    w.done("b", "B done.");
    w.clear();
    expect(w.size).toBe(0);
    expect(w.waiting).toBe(0);
    expect(w.next()).toBeUndefined();
    expect(w.summary()).toEqual({ count: 0, label: "" });
  });
});

describe("the held queue", () => {
  it("is bounded: a fourth announcement pushes out the oldest progress line first", () => {
    const { w, tick } = book({ maxUpdates: 9 });
    ["a", "b", "c"].forEach((id) => w.add(id, id, id));
    tick(30_000);
    w.progress("a", "A prog."); tick(1); w.progress("b", "B prog."); tick(1);
    w.done("c", "C done.");
    expect(w.waiting).toBe(3);
    w.add("d", "d", "d");
    tick(30_000);
    w.progress("d", "D prog.");
    // evicted: oldest progress ("A prog.")
    expect(w.waiting).toBe(3);
    expect([w.next()?.text, w.next()?.text, w.next()?.text]).toEqual(["B prog.", "C done.", "D prog."]);
  });
  it("evicts the oldest announcement outright when every one is a done", () => {
    const { w } = book();
    ["a", "b", "c", "d"].forEach((id) => { w.add(id, id, id); w.done(id, `${id} done.`); });
    expect(w.waiting).toBe(3);
    expect([w.next()?.text, w.next()?.text, w.next()?.text]).toEqual(["b done.", "c done.", "d done."]);
  });
  it("a new done can evict an older progress line but never the other way round", () => {
    const { w, tick } = book();
    ["a", "b", "c", "d"].forEach((id) => w.add(id, id, id));
    tick(30_000);
    w.done("a", "a done."); w.done("b", "b done.");
    w.progress("c", "c prog.");
    expect(w.waiting).toBe(3);
    w.done("d", "d done.");
    // the progress line went, not the oldest done
    expect([w.next()?.text, w.next()?.text, w.next()?.text]).toEqual(["a done.", "b done.", "d done."]);
  });
  it("honors a custom maxHeld", () => {
    const { w } = book({ maxHeld: 1 });
    ["a", "b"].forEach((id) => { w.add(id, id, id); w.done(id, `${id}.`); });
    expect(w.waiting).toBe(1);
    expect(w.next()?.text).toBe("b.");
  });
});

describe("next and staleness", () => {
  it("hands out the oldest first and then nothing", () => {
    const { w, tick } = book();
    w.add("a", null, "x"); w.add("b", "t", "y");
    w.done("a", "first."); tick(5); w.done("b", "second.");
    expect(w.next()?.text).toBe("first.");
    expect(w.next()?.text).toBe("second.");
    expect(w.next()).toBeUndefined();
  });
  it("progress goes stale after 45 s, exactly at the boundary", () => {
    const { w, tick } = book();
    w.add("a", null, "x");
    tick(30_000);
    w.progress("a", "Fresh enough.");
    tick(44_999);
    expect(w.waiting).toBe(1);
    tick(1);
    expect(w.waiting).toBe(0);
    expect(w.next()).toBeUndefined();
  });
  it("an answer is still held after the progress deadline, until 5 minutes", () => {
    const { w, tick } = book();
    w.add("a", null, "x");
    w.done("a", "Done.");
    tick(4 * 60_000);
    expect(w.waiting).toBe(1);
    tick(60_000);
    expect(w.waiting).toBe(0);
  });
  it("skips stale progress to reach a live done", () => {
    const { w, tick } = book();
    w.add("a", null, "x"); w.add("b", "t", "y");
    tick(30_000);
    w.progress("a", "Old news.");
    tick(40_000);
    w.done("b", "Fresh answer.");
    tick(10_000);
    expect(w.next()?.text).toBe("Fresh answer.");
    expect(w.next()).toBeUndefined();
  });
  it("honors custom stale times", () => {
    const { w, tick } = book({ progressStaleMs: 10, doneStaleMs: 20, progressGapMs: 0 });
    w.add("a", null, "x"); w.add("b", "t", "y");
    w.progress("a", "p."); w.done("b", "d.");
    tick(15);
    expect(w.waiting).toBe(1);
    tick(10);
    expect(w.waiting).toBe(0);
  });
  it("undefined options fall back to defaults", () => {
    const { w, tick } = book({ maxHeld: undefined, progressGapMs: undefined });
    w.add("a", null, "x");
    tick(29_000);
    expect(w.progress("a", "Too soon.")).toBe(false);
  });
});

describe("with the real clock", () => {
  it("works without an injected now", () => {
    const w = new BackgroundWork();
    w.add("a", null, "x");
    w.done("a", "Hi.");
    expect(w.next()?.text).toBe("Hi.");
  });
});
