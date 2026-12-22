import { afterEach, describe, expect, it, vi } from "vitest";

vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
import type { ClientEvent } from "@bubble-ai/core";
import { goToMac, leaveMac, startMacWork, type MacBridge } from "../src/voice/macWork.ts";
import { useLive } from "../src/voice/live.ts";

function setup(o: { start?: { id: number } | { declined: true } | null; access?: boolean } = {}) {
  let over!: (x: { id: number; apps: string[]; why?: string }) => void;
  const bridge = {
    status: vi.fn(async () => ({ accessibility: o.access ?? true, screen: false })),
    requestAccess: vi.fn(async () => false),
    start: vi.fn(async () => (o.start === undefined ? { id: 7 } : o.start)),
    act: vi.fn(async (_id: number, r: any) => (r.op === "boom" ? Promise.reject(new Error("no")) : { ok: true, value: r.op })),
    stop: vi.fn(async () => ({ apps: ["Numbers"] })),
    show: vi.fn(), onCommand: vi.fn(() => () => {}),
    onOver: vi.fn((fn: typeof over) => { over = fn; return () => {}; }),
  } as unknown as MacBridge & Record<string, ReturnType<typeof vi.fn>>;
  let hear!: (e: ClientEvent) => void;
  const quiet = vi.fn();
  let n = 0;
  const api = vi.fn(async (_m: string, p: string): Promise<any> => (p === "/api/work/mac" ? { id: `w${n || 1}` } : { ok: true }));
  const deps = { api: api as never, observe: (fn: typeof hear) => { hear = fn; return quiet; } };
  return { bridge, api, deps, quiet, hear: (e: object) => hear(e as ClientEvent), over: (x: Parameters<typeof over>[0]) => over(x), restart: () => { n = 2; } };
}
const calls = (api: any, end: string) => api.mock.calls.filter((c: any[]) => c[1].endsWith(end));
const who = { agentId: "a1", agentName: "Scout", channelId: "dm1" };
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); useLive.setState({ mac: { state: "off" }, place: "own" }); });

describe("working on this Mac", () => {
  it("carries each step to the Mac app and its answer back, for this work only", async () => {
    const f = setup(), onOver = vi.fn();
    const w = await startMacWork({ ...who, onOver }, f.bridge, f.deps);
    expect(f.bridge.start).toHaveBeenCalledWith({ agentName: "Scout" });
    f.hear({ type: "mac_request", workId: "someone-else", requestId: "r0", request: { op: "look" } });
    f.hear({ type: "mac_request", workId: "w1", requestId: "r1", request: { op: "look" } });
    f.hear({ type: "mac_request", workId: "w1", requestId: "r2", request: { op: "boom" } });
    await vi.waitFor(() => expect(f.api.mock.calls.filter((c) => c[1].includes("/answers/"))).toHaveLength(2));
    expect(f.bridge.act.mock.calls).toEqual([[7, { op: "look" }], [7, { op: "boom" }]]);
    expect(f.api).toHaveBeenCalledWith("POST", "/api/work/mac/w1/answers/r1", { ok: true, value: "look" });
    expect(f.api).toHaveBeenCalledWith("POST", "/api/work/mac/w1/answers/r2", expect.objectContaining({ ok: false }));
    (w as { stop(): void }).stop();
    await vi.waitFor(() => expect(onOver).toHaveBeenCalledOnce());
    expect(f.api).toHaveBeenCalledWith("POST", "/api/work/mac/w1/end", { apps: ["Numbers"] });
    expect(f.quiet).toHaveBeenCalled();
  });

  it("stopped at the Mac (the strip, a lock) ends it once, with why", async () => {
    const f = setup(), onOver = vi.fn();
    await startMacWork({ ...who, onOver }, f.bridge, f.deps);
    f.over({ id: 6, apps: [] });
    expect(onOver).not.toHaveBeenCalled();
    f.over({ id: 7, apps: ["Mail"], why: "This Mac was locked, so the work on it ended." });
    f.over({ id: 7, apps: ["Mail"] });
    expect(onOver.mock.calls).toEqual([["This Mac was locked, so the work on it ended."]]);
    expect(calls(f.api, "/end")).toHaveLength(1);
  });

  it("doesn't start on the Mac when the hub says no, and tells the hub when the Mac says no", async () => {
    const f = setup();
    f.api.mockRejectedValueOnce(new Error("Scout isn't in that chat."));
    expect(await startMacWork({ ...who, onOver: vi.fn() }, f.bridge, f.deps)).toEqual({ problem: "Scout isn't in that chat." });
    expect(f.bridge.start).not.toHaveBeenCalled();
    const g = setup({ start: null });
    expect(await startMacWork({ ...who, onOver: vi.fn() }, g.bridge, g.deps)).toMatchObject({ problem: expect.stringMatching(/Click Bubble AI/) });
    expect(calls(g.api, "/end")).toHaveLength(1);
    const no = setup({ start: { declined: true } });
    expect(await startMacWork({ ...who, onOver: vi.fn() }, no.bridge, no.deps)).toEqual({ declined: true });
    expect(calls(no.api, "/end")).toHaveLength(1);
    expect(await startMacWork({ ...who, onOver: vi.fn() }, undefined, g.deps)).toMatchObject({ problem: expect.stringMatching(/Mac app/) });
  });

  it("keeps saying it's there, and carries on when the hub was restarted", async () => {
    vi.useFakeTimers();
    const f = setup();
    await startMacWork({ ...who, onOver: vi.fn() }, f.bridge, f.deps);
    f.restart();
    await vi.advanceTimersByTimeAsync(20_000);
    f.hear({ type: "mac_request", workId: "w2", requestId: "r1", request: { op: "look" } });
    await vi.advanceTimersByTimeAsync(0);
    expect(f.api).toHaveBeenCalledWith("POST", "/api/work/mac/w2/answers/r1", { ok: true, value: "look" });
  });
});

describe("choosing This Mac", () => {
  it("asks for Accessibility first, and starts nothing without it", async () => {
    const f = setup({ access: false });
    vi.stubGlobal("window", { wispDesktop: { work: f.bridge } });
    await goToMac(who);
    expect(useLive.getState().mac).toEqual({ state: "access" });
    expect(f.bridge.start).not.toHaveBeenCalled();
    leaveMac();
    expect(useLive.getState().mac).toEqual({ state: "off" });
  });
  it("offers Start again when it ends while you're still on that page, never a wait that goes nowhere", async () => {
    const f = setup();
    vi.stubGlobal("window", { wispDesktop: { work: f.bridge } });
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ({ id: "w1" }), text: async () => '{"id":"w1"}' })));
    useLive.setState({ place: "mac" });
    await goToMac(who);
    expect(useLive.getState().mac).toEqual({ state: "on" });
    f.over({ id: 7, apps: [] });
    expect(useLive.getState().mac).toEqual({ state: "ready" });
    await goToMac(who);
    f.over({ id: 7, apps: [], why: "This Mac was locked, so the work on it ended." });
    expect(useLive.getState().mac).toMatchObject({ state: "problem" });
  });
  it("does nothing where the app can't", async () => {
    vi.stubGlobal("window", {});
    await goToMac(who);
    expect(useLive.getState().mac).toEqual({ state: "off" });
  });
});
