import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";
const { IDS, permissionStatus, screenShouldTurnOn, consentNeeded, requestPermission } = createRequire(import.meta.url)("../src/permissions.cjs");
describe("optional desktop permissions", () => {
  it("only offers audio and notifications, without probing screen/input grants", () => {
    const prefs = { getMediaAccessStatus: vi.fn(() => "denied"), isTrustedAccessibilityClient: vi.fn() };
    expect(IDS).toEqual(["microphone", "notifications"]);
    expect(permissionStatus({ platform: "darwin", systemPreferences: prefs })).toEqual({ microphone: "denied", notifications: "not-determined" });
    expect(prefs.getMediaAccessStatus).toHaveBeenCalledExactlyOnceWith("microphone");
    expect(prefs.isTrustedAccessibilityClient).not.toHaveBeenCalled();
    expect(permissionStatus({ platform: "linux", systemPreferences: {} })).toEqual({ microphone: "granted", notifications: "granted" });
  });
  it("never enables host control, even with all old permissions and consent granted", () => {
    for (const platform of ["darwin", "win32", "linux"]) {
      const input = { platform, node: { shareScreen: true, screenConsent: true }, perms: { screen: "granted", accessibility: "granted" } };
      expect(screenShouldTurnOn(input)).toBe(false); expect(consentNeeded(input)).toBe(false);
    }
  });
  it("ignores legacy screen/input permission requests without OS actions", async () => {
    const systemPreferences = { isTrustedAccessibilityClient: vi.fn(), getMediaAccessStatus: vi.fn(), askForMediaAccess: vi.fn() };
    const deps = { platform: "darwin", systemPreferences, shell: { openExternal: vi.fn() }, desktopCapturer: { getSources: vi.fn() }, notify: vi.fn() };
    await requestPermission("screen", deps); await requestPermission("accessibility", deps);
    expect(deps.desktopCapturer.getSources).not.toHaveBeenCalled(); expect(systemPreferences.isTrustedAccessibilityClient).not.toHaveBeenCalled(); expect(deps.shell.openExternal).not.toHaveBeenCalled();
  });
  it("still supports optional microphone and notification requests", async () => {
    const systemPreferences = { getMediaAccessStatus: vi.fn(() => "not-determined"), askForMediaAccess: vi.fn(async () => true) };
    const deps = { platform: "darwin", systemPreferences, shell: { openExternal: vi.fn() }, notify: vi.fn() };
    await requestPermission("microphone", deps); await requestPermission("notifications", deps);
    expect(systemPreferences.askForMediaAccess).toHaveBeenCalledWith("microphone"); expect(deps.notify).toHaveBeenCalledOnce();
  });
});
