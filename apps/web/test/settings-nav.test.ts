import { describe, expect, it, vi } from "vitest";
import { FEATURE_PRESETS } from "@bubble-ai/core";

// the settings pages read browser state when their modules load; the list itself doesn't need it
vi.mock("../src/theme.ts", () => ({ motionReduced: () => false, THEMES: [], useAppearance: () => ({}) }));
const { SHEET_IDS } = await import("../src/views/SettingsView.tsx");
const { SETTINGS_PAGES } = await import("../src/router.ts");
const { FIVE, FIVE_LABEL, ROWS, fivePages, settingsLanding } = await import("../src/views/settings/map.ts");

describe("settings navigation", () => {
  it("is six pages: You, Agents, Devices, Privacy, About, Learn Bubble AI", () => {
    expect(fivePages(false, FEATURE_PRESETS.everything).map((p) => FIVE_LABEL[p])).toEqual(["You", "Agents", "Devices", "Privacy", "About", "Learn Bubble AI"]);
  });

  it("has a sheet to open for every row that says it opens one, and no others", () => {
    expect([...SHEET_IDS].sort()).toEqual(ROWS.filter((r) => r.sheet).map((r) => r.id).sort());
  });

  it("still opens every route (SETTINGS_PAGES) on one of the six", () => {
    for (const page of SETTINGS_PAGES) expect(FIVE).toContain(settingsLanding(page).page);
  });

  it("keeps the places that do things (Memory, Tasks, Marketplace, Mods) out of Settings", () => {
    const labels = ROWS.map((r) => r.label);
    for (const l of ["Memory", "Tasks", "Marketplace", "Mods"]) expect(labels).not.toContain(l);
  });

  it("leaves out the pages guests can't use", () => {
    expect(fivePages(true, FEATURE_PRESETS.everything)).toEqual(["you", "privacy", "about", "learn"]);
  });
});

describe("old settings routes", () => {
  it("land on the page that holds them now", async () => {
    const { parseRoute } = await import("../src/router.ts");
    for (const [old, now] of [["models", "harnesses"], ["runtimes", "harnesses"], ["computers", "devices"], ["mobile", "devices"]]) expect(parseRoute(`#/settings/${old}`)).toMatchObject({ view: "settings", page: now });
  });
});

describe("agent page", () => {
  it("is a profile beside the chat, and settings with a place for every other address", async () => {
    const { agentPlace } = await import("../src/agentPages.ts");
    const { AGENT_TABS, isAgentSettings } = await import("../src/router.ts");
    const { SECTIONS } = await import("../src/agentPages.ts");
    // what opens as the pop-up is exactly what the settings draw
    for (const tab of AGENT_TABS) expect(isAgentSettings({ view: "agents", agentId: "a1", tab }), tab).toBe(["list", "settings"].includes(agentPlace(tab).at));
    expect(isAgentSettings({ view: "agents", agentId: "a1" })).toBe(false);
    // six places down the left, and the app it runs on
    expect(SECTIONS).toHaveLength(7);
  });

  it("opens the chat's old panel tabs on the matching place in the profile", async () => {
    const { PANEL_PROFILE_TAB, panelSheet } = await import("../src/components/AgentPanel.tsx");
    expect(PANEL_PROFILE_TAB).toEqual({ details: "overview", computer: "screen", thinks: "model", can: "apps", asks: "permissions", knows: "memory", more: "settings" });
    expect(panelSheet("nonsense")).toBe("details");
  });
});
