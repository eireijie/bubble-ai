import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ api: vi.fn(), state: {} as Record<string, unknown> }));
vi.mock("../src/api.ts", () => ({ api: h.api }));
vi.mock("../src/store.ts", () => ({ useStore: Object.assign((select: (s: any) => unknown) => select(h.state), { getState: () => h.state, subscribe: () => () => {} }) }));
vi.mock("../src/theme.ts", () => ({ useMotionReduced: () => false, motionReduced: () => false }));
import { useComputerModeStore } from "../src/computerMode.ts";
import { computerRow } from "../src/views/AgentShort.tsx";
import { worksOn } from "../src/views/AgentSetup.tsx";
import { afterFailedAsk, UNKNOWN_COMPUTER } from "../src/views/agentHooks.ts";

const read = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");

describe("computer mode load", () => {
  beforeEach(() => {
    h.api.mockReset();
    useComputerModeStore.setState({ loaded: false, failed: false });
  });
  it("a failed load is marked failed (not left blank), and Try again can recover", async () => {
    h.api.mockRejectedValueOnce(new Error("offline"));
    await expect(useComputerModeStore.getState().load()).rejects.toThrow("offline");
    expect(useComputerModeStore.getState()).toMatchObject({ loaded: false, failed: true });
    h.api.mockResolvedValueOnce({ advanced: true, sharedComputerId: "c1" });
    await useComputerModeStore.getState().load();
    expect(useComputerModeStore.getState()).toMatchObject({ loaded: true, failed: false, advanced: true, sharedComputerId: "c1" });
  });
  it("saving the switch is an answer too: the failure from before is over", async () => {
    useComputerModeStore.setState({ failed: true });
    h.api.mockResolvedValueOnce({ advanced: true, sharedComputerId: null });
    await useComputerModeStore.getState().setAdvanced(true);
    expect(useComputerModeStore.getState()).toMatchObject({ loaded: true, failed: false });
  });
});

describe("computer row when the hub can't be asked", () => {
  it("says Unavailable instead of an empty value forever", () => {
    expect(computerRow({ name: "Scout" }, undefined, UNKNOWN_COMPUTER)).toEqual({ label: "Computer", value: "Unavailable" });
    // Setup's row too: never the device's name, which would be a guess
    expect(worksOn(undefined, UNKNOWN_COMPUTER, { name: "My Mac" })).toBe("Unavailable");
  });
  it("still says None when the hub answered none, and nothing while it is loading", () => {
    expect(computerRow({ name: "Scout" }, undefined, { ...UNKNOWN_COMPUTER, kind: "none" }).value).toBe("None");
    expect(computerRow({ name: "Scout" }, undefined, null).value).toBeUndefined();
  });
});

describe("agent profile wiring", () => {
  it("a failed computer ask keeps what was known for that agent and its settings, and is unknown only without it", () => {
    const had = { key: "a1", now: { ...UNKNOWN_COMPUTER, kind: "shared" as const, status: "ready" as const } };
    expect(afterFailedAsk(had, "a1")).toBe(had);
    expect(afterFailedAsk(had, "a2")).toEqual({ key: "a2", now: UNKNOWN_COMPUTER });
    expect(afterFailedAsk(null, "a1").now).toBe(UNKNOWN_COMPUTER);
    expect(read("views/agentHooks.ts")).toMatch(/\(\) => live && setGot\(\(had\) => afterFailedAsk\(had, key\)\)/);
    // an answer for other settings isn't one for these
    expect(read("views/agentHooks.ts")).toContain("const key = JSON.stringify([agent.id, agent.nodeId, headless, waitsForShared, noShared]);");
  });
  it("asks about the computer again once the connection is back, so Unavailable doesn't stay", () => {
    const hook = read("views/agentHooks.ts").split("export function useComputerNow")[1]!.split("\n}\n")[0]!;
    expect(hook).toMatch(/const version = useStore\(\(s\) => s\.modelsVersion\)/);
    expect(hook).toMatch(/\}, \[[^\]]*\bversion\]\)/);
    expect(read("store.ts").split("setConnected(connected) {")[1]!.slice(0, 900)).toContain("modelsVersion: s.modelsVersion + 1");
  });
  it("Computers page shows an error with Try again, and Loading, not a blank page", () => {
    const s = read("views/AgentRunsOn.tsx");
    // a later load that fails doesn't take away a page that has its answer
    expect(s).toMatch(/if \(!mode\.loaded && mode\.failed\)/);
    expect(s).not.toMatch(/if \(!mode\.loaded\) return null;/);
  });
  it("Background and Recent runs ignore late answers and show failures", () => {
    const b = read("views/AgentBackground.tsx");
    expect(b).toMatch(/seq\.current === n && setState/);
    expect(b).toMatch(/Try again/);
    const p = read("views/AgentProfile.tsx");
    expect(p).toMatch(/seq\.current === n && \(setRuns/);
    expect(p).toMatch(/Couldn't load its recent work/);
    expect(p).not.toMatch(/setRuns\(\[\]\)\)/);
  });
  it("Agents list catches the nodes fetch and waits for agents on a deep link", () => {
    const a = read("views/AgentsView.tsx");
    expect(a).toMatch(/live && setNodes\(n\), \(\) => \{\}/);
    expect(a).toMatch(/agentId && !asked && agents\.length === 0/);
  });
  it("the app screen resets error and target when its url changes", () => {
    expect(read("views/AgentApp.tsx")).toMatch(/setTarget\(null\);\s*setError\(null\);\s*if \(why\) return;/);
  });
});
