import { describe, expect, it } from "vitest";
import { FEATURE_PRESETS } from "@bubble-ai/core";
import { SETTINGS_PAGES, href, parseRoute, type SettingsPage } from "../../router.ts";
import { FIVE, FIVE_LABEL, FIVE_ROUTE, MEMORY_GROUP, ROUTE_ROW, ROWS, fivePages, pageRows, rowById, rowTarget, searchableRows, settingsLanding, type Five } from "./map.ts";

const everything = { ...FEATURE_PRESETS.everything, storage: true, apple: true };

describe("where the settings routes land", () => {
  // route, the page it opens, the row it shows (null = the top of the page), opened as a sheet
  const expected: [SettingsPage, Five, string | null, boolean][] = [
    ["profile", "you", null, false],
    ["preferences", "you", "enter", false],
    ["notifications", "you", "notifications", true],
    ["appearance", "you", "appearance", false],
    ["voice", "you", "voice", true],
    ["agents", "agents", null, false],
    ["agent-defaults", "agents", "thinks", true],
    ["harnesses", "agents", "tools", true],
    ["usage", "agents", "usage", true],
    ["logins", "agents", "logins", true],
    ["apps", "agents", "apps", true],
    ["skills", "agents", "skills", true],
    ["connections", "agents", "outside", true],
    ["devices", "computers", null, false],
    ["access", "computers", "away", false],
    ["security", "privacy", null, false],
    ["people", "privacy", "people", true],
    ["memory", "privacy", "memory-access", true],
    ["data", "privacy", "backup", true],
    ["general", "privacy", "workspace", true],
    ["updates", "about", null, false],
    ["learn", "learn", null, false],
  ];

  it("covers every route, each on the page that holds its content now", () => {
    expect(expected.map(([r]) => r).sort()).toEqual([...SETTINGS_PAGES].sort());
    for (const [route, page, row, sheet] of expected) expect(settingsLanding(route), route).toEqual({ page, row, sheet });
  });

  it("names a real row for every route, and that row hangs under the route", () => {
    for (const route of SETTINGS_PAGES) expect(rowById(ROUTE_ROW[route])?.route, route).toBe(route);
  });

  it("opens Settings on You when no page is named", () => {
    expect(settingsLanding(null)).toEqual({ page: "you", row: null, sheet: false });
  });

  it("opens one row by its id after the route, or as a sheet", () => {
    expect(settingsLanding("agents", "lead")).toEqual({ page: "agents", row: "lead", sheet: false });
    expect(settingsLanding("security", "password")).toEqual({ page: "privacy", row: "password", sheet: true });
    expect(settingsLanding("harnesses", "accounts")).toEqual({ page: "agents", row: "accounts", sheet: true });
    expect(settingsLanding("appearance", "theme")).toEqual({ page: "you", row: "theme", sheet: false });
  });

  it("leaves anything else after the route to the sheet (a skill)", () => {
    expect(settingsLanding("skills", "s1")).toEqual({ page: "agents", row: "skills", sheet: true });
  });

  it("sends the old Mods, Apple, Storage and Desk buddy links to the Marketplace", () => {
    for (const old of ["#/mods", "#/settings/mods", "#/marketplace/mods"]) expect(parseRoute(old), old).toMatchObject({ view: "marketplace" });
    expect(parseRoute("#/settings/apple")).toEqual({ view: "marketplace", section: null, app: "m:apple" });
    expect(parseRoute("#/settings/storage")).toEqual({ view: "marketplace", section: null, app: "m:storage" });
    expect(parseRoute("#/settings/buddy")).toEqual({ view: "marketplace", section: null, app: "m:buddy" });
  });
});

describe("settings rows", () => {
  it("each has its own id and an address that leads back to it", () => {
    expect(new Set(ROWS.map((r) => r.id)).size).toBe(ROWS.length);
    for (const r of ROWS) {
      const to = rowTarget(r);
      expect(settingsLanding(to.page, to.item).row, r.id).toBe(r.id);
      // and the address is one the router keeps whole
      expect(href(parseRoute(href({ view: "settings", ...to })))).toBe(href({ view: "settings", ...to }));
    }
  });

  it("puts every row on its page, within two clicks: nothing behind Show all", () => {
    const simple = { ...FEATURE_PRESETS.simple };
    for (const r of ROWS) {
      // a row only an item not yet added has (People) shows once it's added from the Marketplace
      if (r.feature && !simple[r.feature]) continue;
      expect(pageRows(r.page, false, simple, true).map((x) => x.id), r.id).toContain(r.id);
    }
  });

  it("has no Mods page: added items live in the Marketplace", () => {
    expect(FIVE).not.toContain("mods" as Five);
    expect(ROWS.some((r) => /^mod-/.test(r.id) || /\bmods?\b/i.test(r.label))).toBe(false);
  });

  it("opens each page at its top by a route of its own", () => {
    for (const page of FIVE) expect(settingsLanding(FIVE_ROUTE[page])).toEqual({ page, row: null, sheet: false });
  });

  it("gives guests only what they can use: their profile, password and sign-ins, workspaces, About, Learn Bubble AI", () => {
    expect(fivePages(true, everything)).toEqual(["you", "privacy", "about", "learn"]);
    expect(pageRows("privacy", true, everything).map((r) => r.id)).toEqual(["password", "sessions", "workspace"]);
    expect(fivePages(false, everything)).toEqual([...FIVE]);
  });

  it("leaves out rows whose item isn't added", () => {
    const off = { ...everything, invite: false };
    expect(pageRows("privacy", false, off).map((r) => r.id)).not.toContain("people");
    expect(searchableRows(false, off).map((r) => r.id)).not.toContain("people");
    expect(pageRows("agents", false, off).map((r) => r.id)).toContain("usage");
  });

  it("lets search reach every row", () => {
    const ids = searchableRows(false, everything).map((r) => r.id);
    for (const id of ["clock", "text-size", "hops", "cloud", "obsidian", "hub"]) expect(ids).toContain(id);
  });
});

describe("this computer's switches (once only in the desktop app's menu bar icon)", () => {
  const tray = ["this-server", "this-switch", "this-device", "this-screen", "this-code", "this-pause", "this-bubble", "this-fullscreen", "auto-update", "logs"];

  it("gives every one a row, on Devices or About", () => {
    for (const id of tray) expect(["computers", "about"], id).toContain(rowById(id).page);
    expect(pageRows("computers", false, everything, true).map((r) => r.id)).toEqual(expect.arrayContaining(tray.slice(0, 8)));
    expect(pageRows("about", false, everything, true).map((r) => r.id)).toEqual(expect.arrayContaining(["auto-update", "logs"]));
  });

  it("shows them only in the desktop app, where search finds them too", () => {
    for (const id of tray) expect(rowById(id).desktop, id).toBe(true);
    expect(searchableRows(false, everything, false).map((r) => r.id)).not.toContain("this-device");
    expect(searchableRows(false, everything, true).map((r) => r.id)).toEqual(expect.arrayContaining(tray));
    expect(pageRows("computers", false, everything, false).some((r) => r.desktop)).toBe(false);
  });

  it("gives a guest in the desktop app every one of them: they're this computer's, not the workspace's", () => {
    const ids = searchableRows(true, everything, true).map((r) => r.id);
    expect(ids).toEqual(expect.arrayContaining(tray));
    // their Computers page is only this computer: none of the workspace's computer settings
    expect(pageRows("computers", true, everything, true).map((r) => r.id)).toEqual(tray.slice(0, 8));
    expect(fivePages(true, everything, true)).toEqual(["you", "computers", "privacy", "about", "learn"]);
    // on the web a guest still has no Computers page
    expect(fivePages(true, everything, false)).toEqual(["you", "privacy", "about", "learn"]);
  });
});

describe("one home each (2026-11-28 \"Profile holds everything\")", () => {
  it("calls each page one name", () => {
    expect(FIVE_LABEL.you).toBe("You");
    expect(FIVE_LABEL.computers).toBe("Devices");
    expect(FIVE_LABEL.privacy).toBe("Privacy");
    expect(rowById("logins").label).toBe("Passwords");
    expect(ROWS.some((r) => r.label === "Logins" || r.label === "Devices")).toBe(false);
  });

  it("keeps every rule for new agents on the Agents page, Passwords beside them", () => {
    const ids = pageRows("agents", false, everything).map((r) => r.id);
    expect(ids.slice(0, 4)).toEqual(["thinks", "access", "works-on", "works-device"]);
    expect(ids).toContain("logins");
    expect(pageRows("computers", false, everything).map((r) => r.id)).not.toContain("works-on");
  });

  it("keeps Desk buddy out of Settings: it's a Marketplace item", () => {
    expect(ROWS.filter((r) => /buddy/i.test(r.label + r.id))).toEqual([]);
  });

  it("sends the sheets opened from outside their page back there", () => {
    expect(ROWS.filter((r) => r.away).map((r) => [r.id, r.away])).toEqual([
      ["workspace", "profile"],
      ["import", "memory"],
      ["news", "profile"],
    ]);
    for (const r of ROWS.filter((x) => x.away)) expect(r.sheet, r.id).toBe(true);
  });

  it("opens Memory's settings at the Privacy page's Memory group, not a sheet", () => {
    expect(settingsLanding("security", MEMORY_GROUP)).toEqual({ page: "privacy", row: "memory-access", sheet: false });
    expect(pageRows("privacy", false, everything).map((r) => r.id).slice(3, 7)).toEqual(["memory-access", "memory-folder", "obsidian", "backup"]);
  });

  it("lands the agent's Approvals link on Ask me before, and Connections' Turn it on on Outside apps", () => {
    expect(settingsLanding("agents", "asks")).toEqual({ page: "agents", row: "asks", sheet: true });
    expect(settingsLanding("connections")).toEqual({ page: "agents", row: "outside", sheet: true });
  });
});
