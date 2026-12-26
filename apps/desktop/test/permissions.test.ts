import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

const { permissionStatus, screenShouldTurnOn, consentNeeded, consentPrompt, fullAccessPrompt, ownCommandsPrompt, requestPermission, PANE } = createRequire(import.meta.url)("../src/permissions.cjs");

const mac = (media: Record<string, string> = {}, trusted = false) => ({
  getMediaAccessStatus: vi.fn((k: string) => media[k] ?? "not-determined"),
  isTrustedAccessibilityClient: vi.fn(() => trusted),
  askForMediaAccess: vi.fn(async () => true),
});

describe("first-run permissions", () => {
  it("reads each one live on a Mac; notifications count once asked", () => {
    expect(permissionStatus({ platform: "darwin", systemPreferences: mac({ screen: "granted", microphone: "denied" }, true) })).toEqual({ screen: "granted", accessibility: "granted", microphone: "denied", notifications: "not-determined" });
    expect(permissionStatus({ platform: "darwin", systemPreferences: mac(), notificationsAsked: true }).notifications).toBe("granted");
  });

  it("needs none on Windows and Linux", () => {
    expect(Object.values(permissionStatus({ platform: "win32", systemPreferences: {} }))).toEqual(["granted", "granted", "granted", "granted"]);
  });

  it("turns the screen on once agents can see and use the Mac, unless someone chose at the device", () => {
    const yes = { screen: "granted", accessibility: "granted" };
    expect(screenShouldTurnOn({ platform: "darwin", node: {}, perms: yes })).toBe(true);
    expect(screenShouldTurnOn({ platform: "darwin", node: {}, perms: { ...yes, accessibility: "not-determined" } })).toBe(false);
    expect(screenShouldTurnOn({ platform: "darwin", node: { shareScreen: false }, perms: yes })).toBe(false);
    expect(screenShouldTurnOn({ platform: "darwin", node: { noScreen: true }, perms: yes })).toBe(false);
  });

  it("Windows and Linux ask first: the screen stays off until the person said yes on that device", () => {
    for (const platform of ["win32", "linux"]) {
      expect(screenShouldTurnOn({ platform, node: {}, perms: {} })).toBe(false);
      expect(screenShouldTurnOn({ platform, node: { screenConsent: false }, perms: {} })).toBe(false);
      expect(screenShouldTurnOn({ platform, node: { screenConsent: true }, perms: {} })).toBe(true);
      // someone at the device chose in the tray: that wins
      expect(screenShouldTurnOn({ platform, node: { screenConsent: true, shareScreen: false }, perms: {} })).toBe(false);
      expect(screenShouldTurnOn({ platform, node: { screenConsent: true, noScreen: true }, perms: {} })).toBe(false);
      expect(consentNeeded({ platform, node: {} })).toBe("new");
      expect(consentNeeded({ platform, node: { screenConsent: false } })).toBe(false);
      expect(consentNeeded({ platform, node: { screenConsent: true } })).toBe(false);
      expect(consentNeeded({ platform, node: { shareScreen: true } })).toBe("existing"); // an older version turned it on unasked
      expect(consentNeeded({ platform, node: { shareScreen: false } })).toBe(false);
      expect(consentNeeded({ platform, node: { shareScreen: true, screenConsent: true } })).toBe(false);
      expect(consentNeeded({ platform, node: { noScreen: true } })).toBe(false);
    }
    // a Mac is asked by macOS itself
    expect(consentNeeded({ platform: "darwin", node: {} })).toBe(false);
    expect(consentPrompt()).toMatchObject({ message: "Allow this device to be used in Bubble AI", buttons: ["Allow", "Not now"] });
    expect(consentPrompt().detail).not.toMatch(/Wisp/);
    expect(consentPrompt("existing")).toMatchObject({ buttons: ["Keep on", "Turn off"] });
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

  it("Allow asks macOS first, then opens the right System Settings pane", async () => {
    const shell = { openExternal: vi.fn(async () => {}) };
    const asked = new Set<string>();
    const prefs = mac({ screen: "denied" });
    const deps = { platform: "darwin", systemPreferences: prefs, shell, desktopCapturer: { getSources: vi.fn(async () => []) }, notify: vi.fn(), asked };
    expect(await requestPermission("accessibility", deps)).toBe("asked");
    expect(prefs.isTrustedAccessibilityClient).toHaveBeenLastCalledWith(true);
    expect(await requestPermission("accessibility", deps)).toBe("opened");
    expect(shell.openExternal).toHaveBeenLastCalledWith(PANE.accessibility);
    // looking at the screen once makes macOS ask; still not allowed, so its pane opens
    expect(await requestPermission("screen", deps)).toBe("opened");
    expect(deps.desktopCapturer.getSources).toHaveBeenCalledOnce();
    expect(shell.openExternal).toHaveBeenLastCalledWith(PANE.screen);
    expect(await requestPermission("microphone", deps)).toBe("asked");
    expect(prefs.askForMediaAccess).toHaveBeenCalledWith("microphone");
    expect(await requestPermission("notifications", deps)).toBe("asked");
    expect(deps.notify).toHaveBeenCalledOnce();
  });
});
