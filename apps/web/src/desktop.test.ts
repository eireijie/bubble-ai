import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// the store pulls in the drawn parts of the app, which need a page
vi.mock("./store.ts", () => ({ useStore: Object.assign(() => undefined, { getState: () => ({}) }) }));

const mem = new Map<string, string>();
vi.stubGlobal("localStorage", { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) });
vi.stubGlobal("location", { hash: "#/welcome", origin: "http://hub", protocol: "http:", host: "hub", search: "" });

const { settingUp } = await import("./desktop.ts");
const { saveAnswers } = await import("./onboardingV3.ts");
const { tourSoon, useTour } = await import("./components/tour/tourRun.ts");

describe("the desk buddy waits for setup to be over", () => {
  beforeEach(() => (mem.clear(), vi.useFakeTimers()));
  afterEach(() => vi.useRealTimers());

  it("stays away on every first-run page, and when one was left halfway", () => {
    expect(settingUp("welcome", "w1", false)).toBe(true);
    expect(settingUp("chat", "w1", false)).toBe(false);
    saveAnswers("w1", { setupScreen: "where" });
    expect(settingUp("chat", "w1", false)).toBe(true);
    // another organization's first run is its own
    expect(settingUp("chat", "w2", false)).toBe(false);
    saveAnswers("w1", { firstRunComplete: true });
    expect(settingUp("chat", "w1", false)).toBe(false);
  });

  it("stays away on the tour that follows, and in the moment before it starts", () => {
    saveAnswers("w1", { setupScreen: "apps", firstRunComplete: true });
    expect(settingUp("chat", "w1", true)).toBe(true);
    tourSoon();
    expect(useTour.getState().soon).toBe(true);
    // a chat that gets no tour doesn't keep it away for good
    vi.advanceTimersByTime(5000);
    expect(useTour.getState().soon).toBe(false);
  });
});

describe("the desk buddy's target", () => {
  it("is the round button itself, not the drawing on it (the bubble has no svg shapes to hit)", () => {
    const css = readFileSync(new URL("./views/buddy.css", import.meta.url), "utf8");
    const button = css.match(/^\.buddy-face \{([^}]*)\}/m)![1];
    expect(button).not.toContain("pointer-events");
    expect(button).toContain("border-radius: 50%");
    // a shape with more to it than that circle takes the pointer there too
    expect(css).toMatch(/^\.buddy-face \.bub-p \{ pointer-events: auto; \}/m);
  });
});
