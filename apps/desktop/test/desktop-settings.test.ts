import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

const { ACTIONS, validAction, createDesktopSettings } = createRequire(import.meta.url)("../src/desktop-settings.cjs");

function fixture(over: Record<string, any> = {}) {
  const config: Record<string, any> = { mode: "local", ...over.config };
  let node: Record<string, any> = { token: "t", hub: "http://localhost:4747", shareScreen: true, paused: false, ...over.node };
  const buddyState = { available: true, shown: true, agentId: null, agents: [{ id: "a1", name: "Ada" }], overFullscreen: false, ...over.bubble };
  const d = {
    platform: "darwin",
    config,
    save: vi.fn(),
    refresh: vi.fn(),
    hubLine: () => "Server running on this computer",
    deviceLine: () => "This computer: connected",
    hubOrigin: () => (over.hubOrigin === undefined ? "http://localhost:4747" : over.hubOrigin),
    addresses: () => ["http://192.168.1.5:4747", "http://10.0.0.2:4747"],
    node: () => node,
    deviceRunning: () => over.running ?? true,
    deviceBy: () => over.deviceBy ?? "app",
    deviceWaiting: () => over.waiting ?? false,
    deviceHere: () => over.here ?? true,
    connectDevice: vi.fn(async () => {}),
    disconnectDevice: vi.fn(),
    setDeviceFlag: vi.fn((k: string, on: boolean) => { node = { ...node, [k]: on }; }),
    screenCode: vi.fn(),
    pendingCloud: vi.fn(),
    anotherServer: vi.fn(),
    showLogs: vi.fn(async () => ""),
    copy: vi.fn(),
    buddy: { state: () => buddyState, set: vi.fn() },
  };
  return { d, s: createDesktopSettings(d), config };
}

describe("the tray's settings, in Bubble AI's own Settings", () => {
  it("names one action for every switch the menu bar icon held", () => {
    expect(Object.keys(ACTIONS).sort()).toEqual(
      ["anotherServer", "autoUpdate", "bubbleAgent", "bubbleOverFullscreen", "bubbleShown", "connectDevice", "copyAddress", "disconnectDevice", "paused", "pendingCloud", "screenCode", "shareScreen", "showLogs"].sort(),
    );
  });

  it("reports the server, the device, updates and the bubble in one snapshot", () => {
    const { s } = fixture({ config: { cloudPending: { server: {} }, autoUpdate: false }, node: { screenCode: { kind: "pin" } } });
    expect(s.state()).toEqual({
      platform: "darwin",
      server: { status: "Server running on this computer", mode: "local", addresses: ["http://192.168.1.5:4747", "http://10.0.0.2:4747"], pendingCloud: true },
      device: { status: "This computer: connected", on: true, waiting: false, service: false, canConnect: true, isDevice: true, shareScreen: true, screenCode: true, paused: false },
      updates: { auto: false },
      bubble: { available: true, shown: true, agentId: null, agents: [{ id: "a1", name: "Ada" }], overFullscreen: false },
    });
  });

  it("only lists addresses to copy for a server running here", () => {
    expect(fixture({ config: { mode: "remote" } }).s.state().server.addresses).toEqual([]);
    expect(fixture({ hubOrigin: null }).s.state().server.addresses).toEqual([]);
  });

  it("hides screen and pause switches until this computer is a device", () => {
    const { s } = fixture({ running: false, here: false, node: { shareScreen: true, paused: true } });
    expect(s.state().device).toMatchObject({ on: false, isDevice: false, shareScreen: false, paused: false });
  });

  it("rejects unknown actions and values of the wrong kind", () => {
    expect(validAction("quit", undefined)).toBe(false);
    expect(validAction("__proto__", undefined)).toBe(false);
    expect(validAction("shareScreen", "yes")).toBe(false);
    expect(validAction("connectDevice", true)).toBe(false);
    expect(validAction("copyAddress", "")).toBe(false);
    expect(validAction("bubbleAgent", null)).toBe(true);
    expect(validAction("autoUpdate", false)).toBe(true);
  });

  it("copies only an address this computer has", async () => {
    const { s, d } = fixture();
    expect(await s.act("copyAddress", "http://evil.example")).toBeNull();
    expect(d.copy).not.toHaveBeenCalled();
    expect(await s.act("copyAddress", "http://10.0.0.2:4747")).toMatchObject({ server: { mode: "local" } });
    expect(d.copy).toHaveBeenCalledWith("http://10.0.0.2:4747");
  });

  it("connects and disconnects this computer, never a service's device", async () => {
    const f = fixture();
    await f.s.act("connectDevice");
    expect(f.d.connectDevice).toHaveBeenCalledOnce();
    await f.s.act("disconnectDevice");
    expect(f.d.disconnectDevice).toHaveBeenCalledOnce();
    const service = fixture({ deviceBy: "service" });
    expect(await service.s.act("disconnectDevice")).toBeNull();
    expect(service.d.disconnectDevice).not.toHaveBeenCalled();
    const nowhere = fixture({ hubOrigin: null });
    expect(await nowhere.s.act("connectDevice")).toBeNull();
  });

  it("turns the screen and pausing on and off, and answers with the new state", async () => {
    const { s, d } = fixture();
    const after = await s.act("paused", true);
    expect(d.setDeviceFlag).toHaveBeenCalledWith("paused", true);
    expect(after.device.paused).toBe(true);
    await s.act("shareScreen", false);
    expect(d.setDeviceFlag).toHaveBeenCalledWith("shareScreen", false);
    const notDevice = fixture({ running: false, here: false });
    expect(await notDevice.s.act("paused", true)).toBeNull();
  });

  it("opens the screen code window only while the screen is shared, as a change once one is set", async () => {
    const { s, d } = fixture({ node: { screenCode: { kind: "pin" } } });
    await s.act("screenCode");
    expect(d.screenCode).toHaveBeenCalledWith(true);
    const off = fixture({ node: { shareScreen: false } });
    expect(await off.s.act("screenCode")).toBeNull();
  });

  it("re-opens setup for another server, and the unfinished cloud server only when there is one", async () => {
    const { s, d } = fixture();
    await s.act("anotherServer");
    expect(d.anotherServer).toHaveBeenCalledOnce();
    expect(await s.act("pendingCloud")).toBeNull();
    const pending = fixture({ config: { cloudPending: { server: {} } } });
    await pending.s.act("pendingCloud");
    expect(pending.d.pendingCloud).toHaveBeenCalledOnce();
  });

  it("saves automatic updates and opens the logs", async () => {
    const { s, d, config } = fixture();
    await s.act("autoUpdate", false);
    expect(config.autoUpdate).toBe(false);
    expect(d.save).toHaveBeenCalled();
    expect(d.refresh).toHaveBeenCalled();
    await s.act("showLogs");
    expect(d.showLogs).toHaveBeenCalledOnce();
  });

  it("shows, hides and picks the desktop bubble's agent, only among the page's agents", async () => {
    const { s, d } = fixture();
    await s.act("bubbleShown", false);
    expect(d.buddy.set).toHaveBeenLastCalledWith({ shown: false });
    await s.act("bubbleAgent", "a1");
    expect(d.buddy.set).toHaveBeenLastCalledWith({ agentId: "a1", shown: true });
    expect(await s.act("bubbleAgent", "stranger")).toBeNull();
    await s.act("bubbleOverFullscreen", true);
    expect(d.buddy.set).toHaveBeenLastCalledWith({ overFullscreen: true });
    const windows = fixture({ bubble: { overFullscreen: null } });
    expect(await windows.s.act("bubbleOverFullscreen", true)).toBeNull();
  });
});
