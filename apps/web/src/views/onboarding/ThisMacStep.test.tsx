import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false }));
vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
import { welcomeScreen } from "../WelcomeView.tsx";
import { allAllowed, macStepWanted, ThisMacStep } from "./ThisMacStep.tsx";

const desktop = (platform: string) => ({ platform, permissions: { status: async () => null, request: async () => null } }) as unknown as Window["wispDesktop"];

describe("Let your agents use this Mac", () => {
  it("shows only in the desktop app on a Mac, once", () => {
    expect(macStepWanted(desktop("darwin"), false)).toBe(true);
    expect(macStepWanted(desktop("darwin"), true)).toBe(false);
    expect(macStepWanted(desktop("win32"), false)).toBe(false);
    expect(macStepWanted(desktop("linux"), undefined)).toBe(false);
    expect(macStepWanted(undefined, false)).toBe(false);
  });

  it("comes right after the name, before the first agent", () => {
    expect(welcomeScreen(null, { hasAgent: false, mac: true })).toBe("mac");
    expect(welcomeScreen("mac", { hasAgent: false, mac: true })).toBe("mac");
    expect(welcomeScreen("agent", { hasAgent: false, mac: true })).toBe("agent");
    expect(welcomeScreen(null, { hasAgent: false, mac: false })).toBe("agent");
  });

  it("offers optional audio/notification permissions without blocking Continue", () => {
    const html = renderToStaticMarkup(createElement(ThisMacStep, { onDone: () => {} }));
    expect(html).toContain("Calls and notifications");
    expect(html).not.toMatch(/Screen Recording|Accessibility/);
    for (const n of ["Microphone", "Notifications"]) expect(html).toContain(`aria-label="Allow ${n}"`);
    expect(html).toMatch(/<button type="button" class="ob-primary[^"]*">Continue<\/button>/);
    expect(html).toContain("Not now");
    expect(allAllowed({ screen: "granted", accessibility: "granted", microphone: "granted", notifications: "not-determined" })).toBe(false);
    expect(allAllowed({ screen: "granted", accessibility: "granted", microphone: "granted", notifications: "granted" })).toBe(true);
  });
});
