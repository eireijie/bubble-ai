import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";
const { IDS, permissionStatus, screenShouldTurnOn, consentNeeded, fullAccessPrompt, ownCommandsPrompt, requestPermission } = createRequire(import.meta.url)("../src/permissions.cjs");
describe("optional desktop permissions", () => {
  it("offers working in your apps together, audio and notifications; reading where they stand never asks, and the screen isn't looked at", () => {
    const prefs = { getMediaAccessStatus: vi.fn(() => "denied"), isTrustedAccessibilityClient: vi.fn(() => false) };
    expect(IDS).toEqual(["accessibility", "microphone", "notifications"]);
    expect(permissionStatus({ platform: "darwin", systemPreferences: prefs })).toEqual({ accessibility: "not-determined", microphone: "denied", notifications: "not-determined" });
    expect(prefs.getMediaAccessStatus).toHaveBeenCalledExactlyOnceWith("microphone");
    expect(prefs.isTrustedAccessibilityClient).toHaveBeenCalledExactlyOnceWith(false);
    expect(permissionStatus({ platform: "linux", systemPreferences: {} })).toEqual({ accessibility: "granted", microphone: "granted", notifications: "granted" });
  });
  it("never enables host control, even with all old permissions and consent granted", () => {
    for (const platform of ["darwin", "win32", "linux"]) {
      const input = { platform, node: { shareScreen: true, screenConsent: true }, perms: { screen: "granted", accessibility: "granted" } };
      expect(screenShouldTurnOn(input)).toBe(false); expect(consentNeeded(input)).toBe(false);
    }
  });
  it("full access is asked about by name, and Enter or Esc don't allow it", () => {
    for (const [platform, here] of [["win32", "this PC"], ["darwin", "this Mac"], ["linux", "this computer"]]) {
      const q = fullAccessPrompt(platform);
      expect(q.message).toBe(`Allow full access on ${here}?`);
      const c = ownCommandsPrompt(platform);
      expect(c.message).toBe(`Allow commands from Bubble AI on ${here}?`);
      for (const p of [q, c]) expect([p.buttons[0], p.buttons[p.defaultId], p.buttons[p.cancelId]]).toEqual(["Allow", "Don’t Allow", "Don’t Allow"]);
    }
  });
  it("never asks for the screen; Accessibility asks macOS once, then opens its switch", async () => {
    const systemPreferences = { isTrustedAccessibilityClient: vi.fn(() => false), getMediaAccessStatus: vi.fn(), askForMediaAccess: vi.fn() };
    const deps = { platform: "darwin", systemPreferences, shell: { openExternal: vi.fn() }, desktopCapturer: { getSources: vi.fn() }, notify: vi.fn(), asked: new Set() };
    await requestPermission("screen", deps);
    expect(deps.desktopCapturer.getSources).not.toHaveBeenCalled(); expect(deps.shell.openExternal).not.toHaveBeenCalled();
    expect(await requestPermission("accessibility", deps)).toBe("asked");
    expect(systemPreferences.isTrustedAccessibilityClient).toHaveBeenCalledExactlyOnceWith(true);
    expect(await requestPermission("accessibility", deps)).toBe("opened");
    expect(deps.shell.openExternal).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Privacy_Accessibility"));
  });
  it("still supports optional microphone and notification requests", async () => {
    const systemPreferences = { getMediaAccessStatus: vi.fn(() => "not-determined"), askForMediaAccess: vi.fn(async () => true) };
    const deps = { platform: "darwin", systemPreferences, shell: { openExternal: vi.fn() }, notify: vi.fn() };
    await requestPermission("microphone", deps); await requestPermission("notifications", deps);
    expect(systemPreferences.askForMediaAccess).toHaveBeenCalledWith("microphone"); expect(deps.notify).toHaveBeenCalledOnce();
  });
});
