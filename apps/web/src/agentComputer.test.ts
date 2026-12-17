import { describe, expect, it, vi } from "vitest";
import { defaultComputer, resolveComputer } from "./agentComputer.ts";
import { api } from "./api.ts";
vi.mock("./api.ts", () => ({ api: vi.fn() }));
describe("legacy personal screen choices", () => {
  it("never defaults to a host screen even if an older device advertises it", () => {
    const node = { id: "mac", mine: true, role: "screen", capabilities: { screen: { ok: true }, vm: { ok: false } } } as any;
    const old = { id: "old", nodeId: "mac", kind: "device" } as any;
    expect(defaultComputer(node, [old])).toEqual({ kind: "later" });
    node.capabilities.vm.ok = true;
    expect(defaultComputer(node, [old])).toEqual({ kind: "vm" });
  });
  it("refuses a saved obsolete screen selection without making any request", async () => {
    await expect(resolveComputer({ kind: "screen" }, "mac", "QA")).rejects.toThrow(/no longer controls/);
    expect(api).not.toHaveBeenCalled();
  });
});
