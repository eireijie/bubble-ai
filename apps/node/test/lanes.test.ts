import { describe, expect, it } from "vitest";
import { Lanes } from "../src/lanes.ts";

const tick = () => new Promise((r) => setTimeout(r, 0));

/** Work that goes on until the test ends it, noting when each starts and stops. */
function bench(lanes: Lanes) {
  const log: string[] = [];
  const ends = new Map<string, (err?: Error) => void>();
  const start = (agent: string, lane: string, name: string) =>
    lanes.run(agent, lane, () => {
      log.push(`+${name}`);
      return new Promise<void>((resolve, reject) => ends.set(name, (err) => (log.push(`-${name}`), err ? reject(err) : resolve())));
    });
  const end = async (name: string, err?: Error) => (ends.get(name)!(err), await tick(), await tick());
  return { log, start, end };
}

describe("an agent's lanes on a device", () => {
  it("goes one at a time in a lane, and side by side across lanes", async () => {
    const { log, start, end } = bench(new Lanes());
    void start("a", "main", "one");
    void start("a", "main", "two");
    void start("a", "poster", "three");
    await tick();
    expect(log).toEqual(["+one", "+three"]);
    await end("one");
    expect(log).toEqual(["+one", "+three", "-one", "+two"]);
  });

  it("lets one agent do no more than its share at once, and starts the rest in order", async () => {
    const lanes = new Lanes(2);
    const { log, start, end } = bench(lanes);
    for (const n of ["1", "2", "3", "4"]) void start("a", `lane-${n}`, n);
    void start("b", "main", "other");
    await tick();
    expect(log).toEqual(["+1", "+2", "+other"]);
    await end("2");
    expect(log.slice(3)).toEqual(["-2", "+3"]);
    await end("1");
    expect(log.slice(5)).toEqual(["-1", "+4"]);
    await end("3");
    await end("4");
    expect(lanes.has("a")).toBe(false);
    expect(lanes.has("b")).toBe(true);
  });

  it("goes on after one that failed, and says it failed", async () => {
    const lanes = new Lanes(1);
    const { log, start, end } = bench(lanes);
    const first = start("a", "main", "bad").catch((e: Error) => e.message);
    void start("a", "main", "next");
    await tick();
    await end("bad", new Error("broke"));
    expect(await first).toBe("broke");
    expect(log).toEqual(["+bad", "-bad", "+next"]);
    await end("next");
    expect(lanes.has("a")).toBe(false);
  });
});
