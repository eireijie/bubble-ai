import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { createYield, MOST_MS } = require("../src/work-yield.cjs");

const TARGET = { app: "com.apple.mail", pid: 12, windowId: 77 };
/** What bubble-eyes says of the person: their front window and seconds since they last did anything. */
const at = (idle: number, front: { pid: number; window?: number } | null = { pid: 12, window: 77 }) => ({ ok: true, idle, ...(front ? { front: { app: "com.apple.mail", ...front } } : {}) });

function setup(answers: any[] | (() => any), available = true) {
  const person = vi.fn(async () => (typeof answers === "function" ? answers() : answers.length > 1 ? answers.shift() : answers[0]));
  const yielding = createYield({ eyes: { available: () => available, person } });
  /** how it ends, once it has: null while it still waits */
  const watch = (target = TARGET) => {
    const out: { said: string | null } = { said: null };
    void yielding.to(target).then((said: string) => (out.said = said));
    return out;
  };
  return { yielding, person, watch };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("the person stepping in", () => {
  it("goes straight on when they aren't at that window", async () => {
    for (const answer of [at(0, { pid: 99, window: 1 }), at(0, { pid: 12, window: 78 }), at(2, { pid: 12, window: 77 }), at(600), at(0, null)]) {
      const f = setup([answer]);
      expect(await f.yielding.to(TARGET)).toBe("free");
      expect(f.person).toHaveBeenCalledTimes(1);
    }
  });

  it("knows the window by the app's process when the window can't be told", async () => {
    expect(await setup([at(5)]).yielding.to(TARGET)).toBe("free");
    for (const [front, target] of [[{ pid: 12 }, TARGET], [{ pid: 12, window: 5 }, { app: "x", pid: 12 }]] as const) {
      const f = setup([at(0, front), at(3, front)]);
      const out = f.watch(target);
      await vi.advanceTimersByTimeAsync(2000);
      expect(out.said).toBe("waited");
    }
  });

  it("waits until two seconds after their last input, then says it waited", async () => {
    const f = setup([at(0.5), at(1.5), at(2.1)]);
    const out = f.watch();
    await vi.advanceTimersByTimeAsync(1499);
    expect(f.person).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.person).toHaveBeenCalledTimes(2);
    expect(out.said).toBeNull();
    await vi.advanceTimersByTimeAsync(500);
    expect(out.said).toBe("waited");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("goes on when they leave the window", async () => {
    const f = setup([at(0), at(0, { pid: 40, window: 3 })]);
    const out = f.watch();
    await vi.advanceTimersByTimeAsync(2000);
    expect(out.said).toBe("waited");
  });

  it("gives up after 20 seconds of them working there", async () => {
    const f = setup([at(0)]);
    const out = f.watch();
    await vi.advanceTimersByTimeAsync(MOST_MS - 1);
    expect(out.said).toBeNull();
    await vi.advanceTimersByTimeAsync(2);
    expect(out.said).toBe("busy");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("is cut short by stop or pause, mid-wait or mid-question, and leaves nothing running", async () => {
    const f = setup([at(0)]);
    const out = f.watch();
    await vi.advanceTimersByTimeAsync(100);
    f.yielding.cancel();
    await vi.advanceTimersByTimeAsync(0);
    expect(out.said).toBe("cancelled");
    expect(vi.getTimerCount()).toBe(0);
    let answer!: (v: unknown) => void;
    const slow = setup(() => new Promise((r) => (answer = r)));
    const second = slow.watch();
    await vi.advanceTimersByTimeAsync(0);
    slow.yielding.cancel();
    answer(at(0));
    await vi.advanceTimersByTimeAsync(0);
    expect(second.said).toBe("cancelled");
    expect(vi.getTimerCount()).toBe(0);
    // a later step waits afresh
    const later = setup([at(5)]);
    later.yielding.cancel();
    expect(await later.yielding.to(TARGET)).toBe("free");
  });

  it("doesn't hold a step on what it can't tell", async () => {
    expect(await setup([at(0)], false).yielding.to(TARGET)).toBe("free");
    expect(await setup([{ ok: false, code: "busy" }]).yielding.to(TARGET)).toBe("free");
  });

  it("has a wait of its own for the pointer's glide, cut the same way", async () => {
    const f = setup([at(5)]);
    const ran = f.yielding.sleep(450);
    await vi.advanceTimersByTimeAsync(450);
    expect(await ran).toBe(true);
    const cut = f.yielding.sleep(450);
    f.yielding.cancel();
    expect(await cut).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});
