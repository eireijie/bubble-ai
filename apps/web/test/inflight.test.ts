import { describe, expect, it } from "vitest";
import { createFlight } from "../src/components/inflight.ts";

const gate = () => {
  let open!: () => void;
  const p = new Promise<void>((r) => (open = r));
  return { p, open };
};

describe("createFlight: a double click runs once", () => {
  it("drops a second call for the same key while the first is out", async () => {
    const f = createFlight();
    const g = gate();
    let sent = 0;
    const act = () => f.run("a", async () => (sent++, g.p));
    const first = act();
    expect(f.has("a")).toBe(true);
    expect(await act()).toBeUndefined();
    expect(sent).toBe(1);
    g.open();
    await first;
    expect(f.has("a")).toBe(false);
    await act();
    expect(sent).toBe(2);
  });

  it("lets different keys run side by side", async () => {
    const f = createFlight();
    const g = gate();
    let sent = 0;
    const a = f.run("a", async () => (sent++, g.p));
    const b = f.run("b", async () => (sent++, g.p));
    expect(sent).toBe(2);
    g.open();
    await Promise.all([a, b]);
  });

  it("frees the key when the action throws, and reports the key set to the view", async () => {
    const seen: string[][] = [];
    const f = createFlight((k) => seen.push([...k]));
    await expect(f.run("a", async () => Promise.reject(new Error("no")))).rejects.toThrow("no");
    expect(f.has("a")).toBe(false);
    expect(seen).toEqual([["a"], []]);
  });
});
