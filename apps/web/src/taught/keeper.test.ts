import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClientEvent, TaskPlan, TaughtTaskView } from "@bubble-ai/core";
import { ApiError } from "../api.ts";
import { createKeeper } from "./keeper.ts";
import { rename, setSay } from "./planEdit.ts";
import { sales } from "./testTask.ts";

const view = (over: Partial<TaughtTaskView> = {}): TaughtTaskView => ({
  id: "tt1", agentId: "a1", createdBy: "u1", status: "review", plan: sales(), recording: { name: "", on: { kind: "mine" }, steps: [], durationMs: 1 }, skillId: null, version: 0,
  createdAt: "2026-12-24T10:00:00.000Z", updatedAt: "2026-12-24T10:00:00.000Z", writing: false, chat: null, changed: true, schedule: null, trying: null, lastTry: null, ...over,
});

interface Call {
  method: string;
  path: string;
  body?: { plan?: TaskPlan };
  answer(v: unknown): void;
  fail(e: unknown): void;
}

/** A hub the test answers by hand, in any order. */
function rig() {
  const calls: Call[] = [];
  let heard: (e: ClientEvent) => void = () => {};
  const keeper = createKeeper("tt1", {
    api: <T>(method: string, path: string, body?: unknown) =>
      new Promise<T>((resolve, reject) => calls.push({ method, path, body: body as Call["body"], answer: resolve as (v: unknown) => void, fail: reject })),
    observe: (l) => ((heard = l), () => (heard = () => {})),
    delay: 700,
  });
  const tick = () => vi.advanceTimersByTimeAsync(0);
  return { keeper, calls, event: (e: ClientEvent) => heard(e), tick };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("reading", () => {
  it("shows what the hub says, and says when the task isn't there", async () => {
    const r = rig();
    r.keeper.start();
    expect(r.keeper.snapshot().phase).toBe("loading");
    r.calls[0].answer(view());
    await r.tick();
    expect(r.keeper.snapshot()).toMatchObject({ phase: "ready", draft: null });
    expect(r.keeper.plan()!.name).toBe("Save monthly sales");
    r.event({ type: "taught_changed", taskId: "tt1" });
    r.calls[1].fail(new ApiError("That task isn't here.", 404));
    await r.tick();
    expect(r.keeper.snapshot().phase).toBe("missing");
  });
  it("hears only its own task, and routines (a schedule is one)", async () => {
    const r = rig();
    r.keeper.start();
    r.event({ type: "taught_changed", taskId: "other" });
    r.event({ type: "routines_changed" });
    expect(r.calls.map((c) => c.path)).toEqual(["/api/taught/tt1", "/api/taught/tt1"]);
  });
  it("says why it couldn't be read, and keeps what it has when a later read fails", async () => {
    const r = rig();
    r.keeper.start();
    r.calls[0].fail(new TypeError("Failed to fetch"));
    await r.tick();
    expect(r.keeper.snapshot()).toMatchObject({ phase: "failed", error: "Couldn't reach Bubble AI. Check your connection and try again." });
    void r.keeper.load();
    r.calls[1].answer(view());
    await r.tick();
    void r.keeper.load();
    r.calls[2].fail(new ApiError("boom", 500));
    await r.tick();
    expect(r.keeper.snapshot().phase).toBe("ready");
  });
  it("never goes back to an older answer that arrives late", async () => {
    const r = rig();
    r.keeper.start();
    void r.keeper.load();
    r.calls[1].answer(view({ updatedAt: "2026-12-24T10:00:05.000Z", version: 2 }));
    await r.tick();
    r.calls[0].answer(view({ updatedAt: "2026-12-24T10:00:01.000Z", version: 1 }));
    await r.tick();
    expect(r.keeper.snapshot().view!.version).toBe(2);
    // as new as each other: the one asked later wins, in either order of arrival
    void r.keeper.load();
    void r.keeper.load();
    r.calls[3].answer(view({ updatedAt: "2026-12-24T10:00:05.000Z", version: 4 }));
    r.calls[2].answer(view({ updatedAt: "2026-12-24T10:00:05.000Z", version: 3 }));
    await r.tick();
    expect(r.keeper.snapshot().view!.version).toBe(4);
  });
});

const ready = async () => {
  const r = rig();
  const stop = r.keeper.start();
  r.calls[0].answer(view());
  await r.tick();
  return { ...r, stop };
};
const puts = (calls: Call[]) => calls.filter((c) => c.method === "PUT");

describe("keeping changes", () => {
  it("shows a change at once and sends it shortly after, once", async () => {
    const r = await ready();
    r.keeper.edit(setSay(r.keeper.plan()!, "p1", "Open the sales page"));
    r.keeper.edit(setSay(r.keeper.plan()!, "p2", "Pick {{month}}"));
    expect(r.keeper.plan()!.steps[0].say).toBe("Open the sales page");
    expect(puts(r.calls)).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(700);
    expect(puts(r.calls)).toHaveLength(1);
    expect(puts(r.calls)[0].body!.plan!.steps[1].say).toBe("Pick {{month}}");
    puts(r.calls)[0].answer(view({ plan: puts(r.calls)[0].body!.plan, updatedAt: "2026-12-24T10:00:09.000Z" }));
    await r.tick();
    expect(r.keeper.snapshot().draft).toBeNull();
    expect(r.keeper.plan()!.steps[0].say).toBe("Open the sales page");
  });
  it("doesn't count the same plan as a change", async () => {
    const r = await ready();
    r.keeper.edit(rename(r.keeper.plan()!, "Save monthly sales"));
    expect(r.keeper.snapshot().draft).toBeNull();
    await vi.advanceTimersByTimeAsync(5000);
    expect(puts(r.calls)).toHaveLength(0);
  });
  it("keeps typing over a slow save's answer, then sends the newer one", async () => {
    const r = await ready();
    r.keeper.edit(rename(r.keeper.plan()!, "One"));
    await vi.advanceTimersByTimeAsync(700);
    r.keeper.edit(rename(r.keeper.plan()!, "Two"));
    puts(r.calls)[0].answer(view({ plan: puts(r.calls)[0].body!.plan, updatedAt: "2026-12-24T10:00:09.000Z" }));
    await r.tick();
    expect(r.keeper.plan()!.name).toBe("Two");
    await vi.advanceTimersByTimeAsync(700);
    expect(puts(r.calls)[1].body!.plan!.name).toBe("Two");
    puts(r.calls)[1].answer(view({ plan: puts(r.calls)[1].body!.plan, updatedAt: "2026-12-24T10:00:10.000Z" }));
    await r.tick();
    expect(r.keeper.snapshot().draft).toBeNull();
  });
  it("shows theirs when the agent hands in a new plan while they're editing, and puts it back on the hub", async () => {
    const r = await ready();
    r.keeper.edit(rename(r.keeper.plan()!, "Mine"));
    r.event({ type: "taught_changed", taskId: "tt1" });
    r.calls.at(-1)!.answer(view({ plan: rename(sales(), "The agent's"), updatedAt: "2026-12-24T10:00:03.000Z" }));
    await r.tick();
    expect(r.keeper.plan()!.name).toBe("Mine");
    await vi.advanceTimersByTimeAsync(700);
    expect(puts(r.calls)[0].body!.plan!.name).toBe("Mine");
  });
  it("says why the hub won't keep one, and doesn't ask again until they change it", async () => {
    const r = await ready();
    r.keeper.edit(setSay(r.keeper.plan()!, "p2", "Type the thing"));
    await vi.advanceTimersByTimeAsync(700);
    puts(r.calls)[0].fail(new ApiError("Step 2 holds something that looks like a password, key or card number. Take it out and try again.", 400));
    await r.tick();
    expect(r.keeper.snapshot().refused).toEqual({ text: "Step 2 holds something that looks like a password, key or card number. Take it out and try again.", stepId: "p2" });
    expect(r.keeper.lost()).toBe(true);
    expect(await r.keeper.flush()).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(puts(r.calls)).toHaveLength(1);
    expect(r.keeper.plan()!.steps[1].say).toBe("Type the thing");
    r.keeper.edit(setSay(r.keeper.plan()!, "p2", "Choose {{month}}"));
    expect(r.keeper.snapshot().refused).toBeNull();
    await vi.advanceTimersByTimeAsync(700);
    expect(puts(r.calls)).toHaveLength(2);
  });
  it("names a blank nothing fills without sending it", async () => {
    const r = await ready();
    r.keeper.edit(setSay(r.keeper.plan()!, "p3", "Choose {{location}} on {{day}}"));
    await vi.advanceTimersByTimeAsync(700);
    expect(puts(r.calls)).toHaveLength(0);
    expect(r.keeper.snapshot().refused).toEqual({ text: "Nothing says what (Day) is. Add it above, or take it out.", stepId: "p3" });
  });
  it("keeps what couldn't be sent and tries again, sooner once the connection is back", async () => {
    const r = await ready();
    r.keeper.edit(rename(r.keeper.plan()!, "Offline"));
    await vi.advanceTimersByTimeAsync(700);
    puts(r.calls)[0].fail(new TypeError("Failed to fetch"));
    await r.tick();
    expect(r.keeper.snapshot().unsent).toBe(true);
    expect(r.keeper.lost()).toBe(true);
    await vi.advanceTimersByTimeAsync(2000);
    expect(puts(r.calls)).toHaveLength(2);
    puts(r.calls)[1].fail(new ApiError("busy", 503));
    await r.tick();
    await vi.advanceTimersByTimeAsync(2000);
    expect(puts(r.calls)).toHaveLength(2);
    r.keeper.reconnected();
    await r.tick();
    expect(puts(r.calls)).toHaveLength(3);
    puts(r.calls)[2].answer(view({ plan: puts(r.calls)[2].body!.plan, updatedAt: "2026-12-24T10:00:30.000Z" }));
    await r.tick();
    expect(r.keeper.snapshot()).toMatchObject({ draft: null, unsent: false });
    expect(r.keeper.lost()).toBe(false);
  });
  it("sends what's left when the page is left", async () => {
    const r = await ready();
    r.keeper.edit(rename(r.keeper.plan()!, "Leaving"));
    r.stop();
    await r.tick();
    expect(puts(r.calls)).toHaveLength(1);
  });
  it("sends what's left before a change the hub makes, and waits for a save already going", async () => {
    const r = await ready();
    r.keeper.edit(rename(r.keeper.plan()!, "A"));
    await vi.advanceTimersByTimeAsync(700);
    r.keeper.edit(rename(r.keeper.plan()!, "B"));
    let done: boolean | null = null;
    void r.keeper.flush().then((ok) => (done = ok));
    await r.tick();
    expect(puts(r.calls)).toHaveLength(1);
    puts(r.calls)[0].answer(view({ plan: puts(r.calls)[0].body!.plan, updatedAt: "2026-12-24T10:00:04.000Z" }));
    await r.tick();
    expect(puts(r.calls)).toHaveLength(2);
    expect(done).toBeNull();
    puts(r.calls)[1].answer(view({ plan: puts(r.calls)[1].body!.plan, updatedAt: "2026-12-24T10:00:05.000Z" }));
    await r.tick();
    expect(done).toBe(true);
  });
  it("sends nothing more once it's deleted", async () => {
    const r = await ready();
    r.keeper.edit(rename(r.keeper.plan()!, "Gone"));
    void r.keeper.remove();
    r.calls.at(-1)!.answer({ ok: true });
    await r.tick();
    await vi.advanceTimersByTimeAsync(5000);
    expect(puts(r.calls)).toHaveLength(0);
  });
});
