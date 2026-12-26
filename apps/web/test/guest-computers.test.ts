import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { useStore, type Me } from "../src/store.ts";
import { Rail } from "../src/components/Rail.tsx";
import { ComputersView } from "../src/views/ComputersView.tsx";
import { ProfileHome } from "../src/views/settings/home.tsx";
import { exploreGroups } from "../src/components/ExploreMenu.tsx";

vi.mock("../src/api.ts", () => ({ api: vi.fn(() => new Promise(() => {})), uploadFile: vi.fn() }));
vi.mock("../src/App.tsx", () => ({ logout: vi.fn() }));
vi.mock("../src/components/OrgSwitcher.tsx", () => ({ OrgSwitcher: () => null, OrgList: () => null, NewOrgDialog: () => null, useOrgs: () => ({ orgs: [], current: null, homeId: null }) }));
vi.mock("../src/theme.ts", () => ({ motionReduced: () => false, useAppearance: () => ({ resolvedMode: "light", mode: "light", setMode: vi.fn(), toggleMode: vi.fn() }) }));
vi.mock("../src/onboarding.ts", () => ({
  useOnboarding: () => ({ done: {} }),
  useDismissed: () => false,
  setupProgress: () => ({ progress: 6, steps: 6, complete: true }),
  useReadyChecklist: () => ({ items: [], left: 0, started: false, workspaceId: "" }),
}));

const initial = useStore.getInitialState();
const saved = { me: initial.me, computers: initial.computers };
afterEach(() => Object.assign(initial, saved));

function role(role: Me["role"]) {
  initial.me = { kind: "user", role, user: { id: "person", name: "Person", email: "me@example.com", createdAt: "now" }, workspace: { id: "workspace", name: "Lab" }, prefs: { experience: "advanced", sendWith: "enter", clock: "auto", toolCalls: "collapsed" } };
}

describe("guest computer UI", () => {
  it.each(["guest", "member", "owner"] as const)("shows computer navigation only to members and owners (%s)", (viewer) => {
    role(viewer);
    // the sidebar has no places row: its buttons, the chats and you, which opens your settings
    const side = renderToStaticMarkup(createElement(Rail, { route: { view: "dashboard" } }));
    expect(side).not.toContain('href="#/computers"');
    expect(side).not.toContain('href="#/marketplace"');
    expect(side).toContain('aria-label="New agent, team or chat"');
    expect(side).toMatch(/href="#\/settings"[^>]*data-tour="you"|data-tour="you"[^>]*href="#\/settings"/);
    // your settings hold no places at all: they're in Explore, where Computers isn't a guest's
    const settings = renderToStaticMarkup(createElement(ProfileHome, { search: "" }));
    for (const place of ["computers", "marketplace", "vault", "help"]) expect(settings).not.toContain(`href="#/${place}"`);
    const explore = exploreGroups({ guest: viewer === "guest", needs: 1, working: 1, openTasks: 1, agents: 1, teams: 1, computersOn: 1, setup: 0 }).flat().map((r) => r.label);
    for (const own of ["Needs you", "Computers", "Terminals", "Usage"]) expect(explore.includes(own), own).toBe(viewer !== "guest");
    expect(explore).toContain("Vault");
  });

  it.each([null, "private-screen"])("hides the computers page from guests, including a cached detail (%s)", (computerId) => {
    role("guest");
    initial.computers = [{ id: "private-screen", name: "Secret computer" } as typeof initial.computers[number]];
    expect(renderToStaticMarkup(createElement(ComputersView, { computerId, teach: null }))).toBe("");
  });

  it("keeps the computer page available to members", () => {
    role("member");
    expect(renderToStaticMarkup(createElement(ComputersView, { computerId: null, teach: null }))).toContain("Computers");
  });
});
