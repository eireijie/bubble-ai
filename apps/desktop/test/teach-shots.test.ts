import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { createShots, GAP_MS, HELD, SETTLE_MS } = require("../src/teach-shots.cjs");

/** Each picture is numbered as it's asked for; `slow` holds them until let through. */
function setup(o: { slow?: boolean } = {}) {
  let asked = 0;
  const pending: (() => void)[] = [];
  const times: number[] = [];
  const take = vi.fn(() => {
    const n = ++asked;
    times.push(Date.now());
    // (a Uint16Array, so its number doesn't wrap at 256)
    return new Promise<Uint16Array>((resolve) => (o.slow ? pending.push(() => resolve(new Uint16Array([n]))) : resolve(new Uint16Array([n]))));
  });
  const shots = createShots({ take });
  const pass = async (ms: number) => void (await vi.advanceTimersByTimeAsync(ms));
  const release = async () => {
    pending.shift()?.();
    await pass(0);
  };
  const before = (at: number) => shots.before(at)?.bytes[0] ?? null;
  return { shots, take, times, pass, release, before, asked: () => asked };
}
beforeEach(() => vi.useFakeTimers({ now: 10_000 }));
afterEach(() => vi.useRealTimers());

describe("the pictures a recording keeps", () => {
  it("takes one at once when it starts, and none by itself after that", async () => {
    const s = setup();
    s.shots.start();
    await s.pass(0);
    expect(s.asked()).toBe(1);
    await s.pass(60_000);
    expect(s.asked()).toBe(1);
  });

  it("takes one a little after something happens, never more than one a second", async () => {
    const s = setup();
    s.shots.start();
    await s.pass(0);
    for (let i = 0; i < 30; i++) {
      s.shots.want();
      await s.pass(100);
    }
    await s.pass(5000);
    for (let i = 1; i < s.times.length; i++) expect(s.times[i]! - s.times[i - 1]!).toBeGreaterThanOrEqual(GAP_MS);
    expect(s.times.length).toBeGreaterThan(2);
    expect(s.times.length).toBeLessThanOrEqual(4);
    // after a quiet stretch it's only the settling that's waited for
    const then = Date.now();
    s.shots.want();
    await s.pass(SETTLE_MS - 1);
    expect(s.times.at(-1)).toBeLessThan(then);
    await s.pass(1);
    expect(s.times.at(-1)).toBe(then + SETTLE_MS);
  });

  it("tries again soon when one couldn't be made, though nothing changes, and not for ever", async () => {
    // windows were still moving when recording carried on: the next step needs one all the same
    const s = setup();
    s.take.mockResolvedValueOnce("again" as never);
    s.shots.start();
    await s.pass(SETTLE_MS);
    expect(s.take).toHaveBeenCalledTimes(2);
    expect(s.before(Date.now() + 1)).toBe(1);
    await s.pass(60_000);
    expect(s.take).toHaveBeenCalledTimes(2);
    // one that can't be made at all: a few tries, then only when something happens
    const never = setup();
    never.take.mockResolvedValue("again" as never);
    never.shots.start();
    await never.pass(60_000);
    expect(never.take).toHaveBeenCalledTimes(4);
    never.shots.want();
    await never.pass(60_000);
    expect(never.take).toHaveBeenCalledTimes(8);
    // and none once it's paused
    never.shots.want();
    await never.pass(SETTLE_MS);
    never.shots.stop();
    await never.pass(60_000);
    expect(never.take).toHaveBeenCalledTimes(9);
  });

  it("doesn't ask again for one there's none to have of: a private window stays one", async () => {
    const s = setup();
    s.take.mockResolvedValue(null as never);
    s.shots.start();
    await s.pass(60_000);
    expect(s.take).toHaveBeenCalledTimes(1);
    s.shots.want();
    await s.pass(60_000);
    expect(s.take).toHaveBeenCalledTimes(2);
  });

  it("never takes two at once; one asked for meanwhile is taken after", async () => {
    const s = setup({ slow: true });
    s.shots.start();
    await s.pass(0);
    for (let i = 0; i < 5; i++) {
      s.shots.want();
      await s.pass(1000);
    }
    expect(s.asked()).toBe(1);
    await s.release();
    await s.pass(5000);
    expect(s.asked()).toBe(2);
  });

  it("gives the newest one taken before a moment, stamped with when it came back", async () => {
    const s = setup({ slow: true });
    s.shots.start();
    await s.pass(0);
    await s.pass(300);
    await s.release();
    const first = Date.now();
    expect(s.before(first)).toBeNull();
    expect(s.before(first + 1)).toBe(1);
    await s.pass(2000);
    s.shots.want();
    await s.pass(SETTLE_MS);
    await s.release();
    expect(s.before(Date.now())).toBe(1);
    expect(s.before(Date.now() + 1)).toBe(2);
    s.shots.past(Date.now() + 1);
    expect(s.before(first + 1)).toBeNull();
    expect(s.before(Date.now() + 1)).toBe(2);
  });

  it("keeps the picture from before typing began, however long the typing goes on", async () => {
    const s = setup();
    s.shots.start();
    await s.pass(0);
    // a click, the page loads in bits, a pause, then they type in a box for five minutes, stopping to think
    for (let i = 0; i < 8; i++) {
      s.shots.want();
      await s.pass(1000);
    }
    const settled = s.asked();
    await s.pass(3000);
    const entered = Date.now();
    for (let i = 0; i < 300; i++) {
      s.shots.want();
      await s.pass(i % 20 === 19 ? 2500 : 1000);
    }
    expect(s.asked()).toBeGreaterThan(100);
    expect(s.before(entered)).toBe(settled);
    // and it holds no more than it should
    let held = 0;
    for (let at = Date.now() + 1, last: unknown; (last = s.shots.before(at)); at = (last as { at: number }).at) held++;
    expect(held).toBeLessThanOrEqual(HELD);
    expect(s.before(Date.now() + 1)).toBe(s.asked());
  });

  it("after something private, lets everything go and takes none until that app shows another page", async () => {
    const s = setup();
    s.shots.start();
    await s.pass(0);
    s.shots.secret({ app: "Safari", url: "https://till.example/login", title: "Sign in" });
    expect(s.before(Date.now() + 1)).toBeNull();
    expect(s.shots.hidden()).toBe(true);
    s.shots.want();
    await s.pass(5000);
    expect(s.asked()).toBe(1);
    // another app, the same page, or nothing to compare by: still hidden
    s.shots.shows({ app: "Notes", title: "Shopping" });
    s.shots.shows({ app: "Safari", url: "https://till.example/login", title: "Welcome" });
    s.shots.shows({ app: "Safari" });
    expect(s.shots.hidden()).toBe(true);
    s.shots.shows({ app: "Safari", url: "https://till.example/reports", title: "Sign in" });
    expect(s.shots.hidden()).toBe(false);
    s.shots.want();
    await s.pass(SETTLE_MS);
    expect(s.asked()).toBe(2);
  });

  it("goes by the window's title where there's no address", async () => {
    const s = setup();
    s.shots.start();
    await s.pass(0);
    s.shots.secret({ app: "Till", title: "Sign in" });
    s.shots.shows({ app: "Till", title: "Sign in" });
    expect(s.shots.hidden()).toBe(true);
    s.shots.shows({ app: "Till", title: "Reports" });
    expect(s.shots.hidden()).toBe(false);
    s.shots.secret({ app: "Till" });
    s.shots.shows({ app: "Till", title: "" });
    expect(s.shots.hidden()).toBe(true);
    s.shots.shows({ app: "Till", title: "Reports" });
    expect(s.shots.hidden()).toBe(false);
    // the same title, cut or trimmed differently, is the same window
    s.shots.secret({ app: "Till", title: `${"long ".repeat(60)}end` });
    s.shots.shows({ app: "Till", title: `${"long ".repeat(60)}…` });
    s.shots.shows({ app: "Till", title: `${"long ".repeat(60)}end  ` });
    expect(s.shots.hidden()).toBe(true);
    // one that said no app can't be told apart from another: nothing more is taken
    s.shots.secret({ title: "Sign in" });
    s.shots.shows({ app: "Till", title: "Reports" });
    s.shots.shows({ title: "Reports" });
    expect(s.shots.hidden()).toBe(true);
  });

  it("drops one that was on its way when something private went in, when it stops, and under Words only", async () => {
    const s = setup({ slow: true });
    s.shots.start();
    await s.pass(0);
    s.shots.secret({ app: "Safari", title: "Sign in" });
    await s.release();
    expect(s.before(Date.now() + 1)).toBeNull();
    s.shots.shows({ app: "Safari", title: "Reports" });
    s.shots.want();
    await s.pass(2000);
    s.shots.stop();
    await s.release();
    expect(s.before(Date.now() + 1)).toBeNull();
    s.shots.start();
    await s.pass(2000);
    s.shots.wordsOnly(true);
    await s.release();
    expect(s.before(Date.now() + 1)).toBeNull();
  });

  it("keeps none under Words only, drops what it had when that's switched on halfway, and takes them again after", async () => {
    const s = setup();
    s.shots.wordsOnly(true);
    s.shots.start();
    await s.pass(3000);
    expect(s.asked()).toBe(0);
    s.shots.wordsOnly(false);
    await s.pass(0);
    expect(s.asked()).toBe(1);
    expect(s.before(Date.now() + 1)).toBe(1);
    s.shots.wordsOnly(true);
    expect(s.before(Date.now() + 1)).toBeNull();
    s.shots.wordsOnly(true);
    s.shots.wordsOnly(false);
    await s.pass(GAP_MS);
    expect(s.asked()).toBe(2);
    // said again, it takes no new one
    s.shots.wordsOnly(false);
    await s.pass(5000);
    expect(s.asked()).toBe(2);
  });

  it("keeps what it holds while paused for the box's step still to come, and starts afresh when it carries on", async () => {
    const s = setup();
    s.shots.start();
    await s.pass(0);
    s.shots.stop();
    s.shots.want();
    await s.pass(5000);
    expect(s.asked()).toBe(1);
    expect(s.before(Date.now() + 1)).toBe(1);
    s.shots.start();
    expect(s.before(Date.now() + 1)).toBeNull();
    await s.pass(0);
    expect(s.before(Date.now() + 1)).toBe(2);
    s.shots.clear();
    expect(s.before(Date.now() + 1)).toBeNull();
    s.shots.want();
    await s.pass(5000);
    expect(s.asked()).toBe(2);
  });

  it("carries on when a picture can't be made", async () => {
    const take = vi.fn(async () => {
      throw new Error("no");
    });
    const shots = createShots({ take });
    shots.start();
    await vi.advanceTimersByTimeAsync(0);
    shots.want();
    await vi.advanceTimersByTimeAsync(GAP_MS);
    // its own two tries again: being asked for one meanwhile adds none
    expect(take).toHaveBeenCalledTimes(3);
    expect(shots.before(Date.now() + 1)).toBeNull();
  });
});
