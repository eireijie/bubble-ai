import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { MAC_MODES as CORE_MODES, MacRequest, macAllows } from "../../../packages/core/src/mac-work.ts";

const require = createRequire(import.meta.url);
const { MAC_MODES, allows, rank, refusal } = require("../src/work-modes.cjs");

/** Every step there is, as core's contract names them. */
const OPS: string[] = MacRequest.options.map((o: any) => o.shape.op.value);

describe("what each way of working allows", () => {
  it("is exactly core's rule, for every way and every step", () => {
    expect(MAC_MODES).toEqual(CORE_MODES);
    expect(OPS.length).toBeGreaterThan(5);
    for (const mode of CORE_MODES) for (const op of OPS) expect([mode, op, allows(mode, op)]).toEqual([mode, op, macAllows(mode, op as never)]);
    // and on things core never sends: both say the same
    for (const mode of CORE_MODES) expect(allows(mode, "record")).toBe(macAllows(mode, "record" as never));
  });

  it("lets nothing through on their Mac while it's on its own computer, or for a way that isn't one", () => {
    for (const mode of ["own", "admin", "", undefined, null, "Together", "watch "]) for (const op of [...OPS, "record"]) expect([mode, op, allows(mode, op)]).toEqual([mode, op, false]);
  });

  it("grows by one step at a time: watch sees, guide also points, together also works", () => {
    const allowed = (mode: string) => OPS.filter((op) => allows(mode, op)).sort();
    expect(allowed("watch")).toEqual(["see"]);
    expect(allowed("guide")).toEqual(["clear", "mark", "see"]);
    expect(allowed("together")).toEqual([...OPS].sort());
    expect(rank("own")).toBeLessThan(rank("watch"));
    expect(rank("watch")).toBeLessThan(rank("guide"));
    expect(rank("guide")).toBeLessThan(rank("together"));
  });

  it("says why not in words an agent can act on", () => {
    expect(refusal("watch")).toMatchObject({ ok: false, code: "mode", error: expect.stringMatching(/only letting you watch/) });
    expect(refusal("guide").error).toMatch(/point, not work in their apps/);
    expect(refusal("own").error).toMatch(/your own computer/);
    expect(refusal("nonsense").error).toBe(refusal("own").error);
  });
});
