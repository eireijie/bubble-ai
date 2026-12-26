import { afterEach, describe, expect, it, vi } from "vitest";
import { useEffect, useRef, useState } from "react";
import type { DesktopUpdate } from "../../desktop.ts";
import { DesktopUpdates, describe as describeUpdate } from "./DesktopUpdates.tsx";

const u = (state: DesktopUpdate["state"], detail = ""): DesktopUpdate => ({ state, detail, version: "0.0.7", current: "0.0.6" });

vi.mock("../../components/ui.tsx", () => ({ Button: () => null, Pill: () => null }));
vi.mock("./parts.tsx", () => ({ Card: () => null, Row: () => null }));

describe("desktop update wording", () => {
  it("says what to do once an update is downloaded", () => {
    expect(describeUpdate(u("ready", "0.0.7")).hint).toMatch(/Restart Bubble AI/);
  });
  it("says the version when up to date", () => {
    expect(describeUpdate(u("current")).hint).toContain("0.0.6");
  });
  it("shows why an install can't update itself", () => {
    expect(describeUpdate(u("unsupported", "From source, use git pull.")).hint).toBe("From source, use git pull.");
    expect(describeUpdate(u("error", "GitHub said 500")).hint).toBe("GitHub said 500");
  });
  it("never sends people to a menu on another computer", () => {
    for (const s of ["idle", "checking", "downloading", "ready", "current", "unsupported", "error", "timed-out"] as const) expect(describeUpdate(u(s)).hint).not.toMatch(/menu/i);
  });
});


vi.mock("react", async (original) => ({ ...await original<typeof import("react")>(), useState: vi.fn(), useRef: vi.fn(), useEffect: vi.fn() }));
afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals(); });

function page(checkResult: DesktopUpdate | null, statusResult: DesktopUpdate | null) {
  const setStatus = vi.fn();
  const setError = vi.fn();
  vi.mocked(useState).mockReturnValueOnce([null, setStatus]).mockReturnValueOnce([null, setError]);
  vi.mocked(useRef).mockReturnValue({ current: true });
  const updates = { check: vi.fn().mockResolvedValue(checkResult), status: vi.fn().mockResolvedValue(statusResult), restart: vi.fn() };
  vi.stubGlobal("window", { wispDesktop: { updates } });
  DesktopUpdates();
  vi.mocked(useEffect).mock.calls[0][0]();
  return { updates, setStatus, setError };
}

it("applies the package-manager result on open without a competing idle status request", async () => {
  const unsupported = u("unsupported", "This install updates through your package manager. Only the AppImage can update itself.");
  const p = page(unsupported, u("idle"));
  await vi.waitFor(() => expect(p.setStatus).toHaveBeenCalledWith(unsupported));
  expect(p.updates.status).not.toHaveBeenCalled();
  expect(describeUpdate(unsupported).hint).toContain("Only the AppImage");
});

it("reads status after a check returns null instead of leaving Not checked yet", async () => {
  const unsupported = u("unsupported", "Use your package manager.");
  const p = page(null, unsupported);
  await vi.waitFor(() => expect(p.setStatus).toHaveBeenCalledWith(unsupported));
  expect(p.updates.status).toHaveBeenCalledOnce();
});

it("explains when the desktop bridge returns no update status", async () => {
  const p = page(null, null);
  await vi.waitFor(() => expect(p.setError).toHaveBeenCalledWith(expect.stringContaining("Update status is unavailable")));
});
