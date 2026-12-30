import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { changed } = vi.hoisted(() => ({ changed: vi.fn() }));
vi.mock("react", () => ({
  useMemo: (fn: () => unknown) => fn(),
  useSyncExternalStore: (subscribe: (fn: () => void) => void, snapshot: () => unknown) => {
    subscribe(changed);
    return snapshot();
  },
}));

let router: typeof import("./router.ts");
beforeEach(async () => {
  vi.resetModules();
  changed.mockClear();
  const url = new URL("https://wisp.test/?keep=1#/c/ch0/t/note");
  vi.stubGlobal("location", url);
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("history", {
    state: { keep: true },
    replaceState: vi.fn((_state, _title, next) => { url.href = new URL(next, url).href; }),
  });
  vi.stubGlobal("confirm", vi.fn(() => false));
  router = await import("./router.ts");
  router.useRoute();
});
afterEach(() => vi.unstubAllGlobals());

describe("hash routing", () => {
  it.each([null, "thread"])("round trips a selected message in a channel or thread (%s)", (threadId) => {
    const route = { view: "chat" as const, channelId: "channel", threadId, messageId: "message /1" };
    expect(router.href(route)).toBe(`#/c/channel${threadId ? "/t/thread" : ""}/m/message%20%2F1`);
    expect(router.parseRoute(router.href(route))).toEqual(route);
  });

  it.each([
    ["#/c/dm/new", { threadId: null, fresh: true }],
    ["#/c/dm/sessions", { threadId: null, sessions: true }],
    ["#/c/dm/new/sessions", { threadId: null, fresh: true, sessions: true }],
    ["#/c/dm/t/m1/sessions", { threadId: "m1", sessions: true }],
    ["#/c/dm/t/m1/sessions/m/m2", { threadId: "m1", sessions: true, messageId: "m2" }],
  ])("round trips a session's address %s", (hash, more) => {
    const route = { view: "chat" as const, channelId: "dm", ...more };
    expect(router.parseRoute(hash)).toEqual(route);
    expect(router.href(route)).toBe(hash);
  });

  it("recovers from malformed percent encodings and still decodes valid paths", () => {
    for (const hash of ["#/vault/%", "#/c/%E0%A4%A", "#/agents/%FF"])
      expect(router.parseRoute(hash)).toEqual({ view: "chat", channelId: null, threadId: null });
    expect(router.parseRoute("#/vault/shared/a%20note.md")).toEqual({ view: "vault", path: "shared/a note.md" });
  });

  it.each(["hashchange", "popstate"])("restores a refused %s without notifying views", (event) => {
    router.guardLeaving(() => "Discard changes?");
    location.hash = "#/settings";
    window.dispatchEvent(new Event(event));
    // Back/Forward can emit both events for the same transition.
    window.dispatchEvent(new Event(event === "popstate" ? "hashchange" : "popstate"));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(location.hash).toBe("#/c/ch0/t/note");
    expect(location.search).toBe("?keep=1");
    expect(history.replaceState).toHaveBeenCalledWith({ keep: true }, "", "/?keep=1#/c/ch0/t/note");
    expect(changed).not.toHaveBeenCalled();
    expect(router.appHashBeforeSettings()).toBe("#/c/ch0/t/note");
    expect(router.useRoute()).toEqual({ view: "chat", channelId: "ch0", threadId: "note" });
  });

  it.each(["go", "hashchange", "popstate"])("asks once for accepted navigation via %s", (event) => {
    router.guardLeaving(() => "Discard changes?");
    vi.mocked(confirm).mockReturnValue(true);
    if (event === "go") router.go({ view: "settings" });
    else {
      location.hash = "#/settings";
      window.dispatchEvent(new Event(event));
    }
    window.dispatchEvent(new Event("popstate"));
    window.dispatchEvent(new Event("hashchange"));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(router.useRoute()).toEqual({ view: "settings", page: null });
    expect(router.appHashBeforeSettings()).toBe("#/c/ch0/t/note");
  });

  it("opens most places as a pop-up over the last page that wasn't one", () => {
    for (const hash of ["#/settings/voice", "#/agents/agt1/look", "#/agents", "#/dashboard", "#/tasks", "#/marketplace", "#/marketplace/app/b:gmail", "#/connectors", "#/skills", "#/mods", "#/help", "#/about", "#/computers", "#/computers/d/node1"])
      expect(router.isDialogRoute(router.parseRoute(hash)), hash).toBe(true);
    // chats, Code, the Vault (notes, files, passwords), a computer's live screen and Teach, onboarding and the phone pages stay pages
    expect(router.isDialogRoute(router.parseRoute("#/computers/pc1")), "a computer's sheet").toBe(true);
    for (const hash of ["#/", "#/c/ch1", "#/code", "#/computers/pc1/watch", "#/computers/pc1/teach/agt1", "#/welcome", "#/here", "#/chats", "#/buddy", "#/vault", "#/vault/shared/a.md", "#/files", "#/files/shared", "#/passwords", "#/passwords/v1"])
      expect(router.isDialogRoute(router.parseRoute(hash)), hash).toBe(false);
    router.go({ view: "chat", channelId: "ch1", threadId: null });
    router.go({ view: "computers", computerId: null });
    router.go({ view: "tasks" });
    router.go({ view: "settings", page: "voice" });
    // moving between pop-ups keeps the page under them: closing lands back in the chat
    expect(router.appHashBeforeSettings()).toBe("#/c/ch1");
    // Passwords is a page now: a pop-up opened over it closes back to it
    router.go({ view: "passwords", itemId: "v1" });
    router.go({ view: "settings", page: "voice" });
    expect(router.appHashBeforeSettings()).toBe("#/passwords/v1");
  });

  it("keeps an agent's profile under the app it runs on, and none under one opened from anywhere else", () => {
    router.go({ view: "chat", channelId: "ch1", threadId: null });
    router.go({ view: "agents", agentId: "agt1", tab: "app" });
    expect(router.profileUnder()).toBeNull();
    router.go({ view: "chat", channelId: "ch1", threadId: null });
    router.go({ view: "agents", agentId: "agt1", tab: "model" });
    // the profile itself is the panel, not something under it
    expect(router.profileUnder()).toBeNull();
    router.go({ view: "agents", agentId: "agt1", tab: "app" });
    expect(router.profileUnder()).toBe("#/agents/agt1/model");
    // another agent's app isn't over this one's profile
    router.go({ view: "agents", agentId: "agt2", tab: "app" });
    expect(router.profileUnder()).toBeNull();
  });

  it("tells a leave guard where it's going, so moving inside one place needn't ask", () => {
    router.go({ view: "agents", agentId: "agt1", tab: "instructions" });
    const asked: (string | undefined)[] = [];
    const remove = router.guardLeaving((to) => (asked.push(to), to?.startsWith("#/agents/agt1/") ? null : "Discard changes?"));
    router.go({ view: "agents", agentId: "agt1", tab: "model" });
    expect(location.hash).toBe("#/agents/agt1/model");
    router.go({ view: "tasks" });
    expect(location.hash).toBe("#/agents/agt1/model");
    expect(asked).toEqual(["#/agents/agt1/model", "#/tasks"]);
    remove();
  });

  it("sizes pop-ups: large for the busy places, medium for lists, the app an agent runs on its own size, a place's tabs all the same", () => {
    const size = (hash: string) => router.popupSize(router.parseRoute(hash));
    for (const hash of ["#/settings/voice", "#/settings/agents", "#/computers"]) expect(size(hash), hash).toBe("large");
    // your Profile, the settings home: its own two-column pop-up
    expect(size("#/settings")).toBe("account");
    // Connect apps (round 8): its own 940 × 690 glass pop-up
    for (const hash of ["#/marketplace", "#/marketplace/apps", "#/connectors", "#/skills"]) expect(size(hash), hash).toBe("apps");
    // an agent's profile, every tab of it, sits beside the chat; the app it runs on is a terminal, 880 × 820
    for (const hash of ["#/agents/agt1", "#/agents/agt1/overview", "#/agents/agt1/screen", "#/agents/agt1/look", "#/agents/agt1/model", "#/agents/agt1/instructions"]) expect(size(hash), hash).toBe("profile");
    expect(size("#/agents/agt1/app")).toBe("agent");
    for (const hash of ["#/help", "#/about"]) expect(size(hash), hash).toBe("medium");
    // flipping a place's tabs never moves the pop-up: Activity's four and Community (beside Apps) are wide, Agents and Teams roomy
    for (const hash of ["#/activity", "#/dashboard", "#/working", "#/tasks", "#/marketplace/mods"]) expect(size(hash), hash).toBe("wide");
    for (const hash of ["#/agents", "#/teams"]) expect(size(hash), hash).toBe("roomy");
    const key = (hash: string) => router.popupKey(router.parseRoute(hash));
    expect(new Set(["#/activity", "#/dashboard", "#/working", "#/tasks"].map(key))).toEqual(new Set(["activity"]));
    expect(key("#/teams")).toBe(key("#/agents"));
    // one computer's or device's page is a sheet
    for (const hash of ["#/computers/pc1", "#/computers/d/node1"]) expect(size(hash), hash).toBe("sheet");
    for (const hash of ["#/shared", "#/shared/AB12C-DE34F-GH56J-KM78N"]) expect(size(hash), hash).toBe("small");
    // the old Templates page is the Marketplace now
    expect(size("#/templates")).toBe("apps");
    // the marketplace's sections and app pages are one pop-up: moving inside it isn't a swap
    expect(router.popupKey(router.parseRoute("#/marketplace/app/b:gmail"))).toBe(router.popupKey(router.parseRoute("#/skills")));
    expect(router.popupKey(router.parseRoute("#/computers"))).not.toBe(router.popupKey(router.parseRoute("#/tasks")));
    // Community is a pop-up of its own
    expect(router.popupKey(router.parseRoute("#/marketplace/mods"))).toBe("community");
  });

  it("puts the last chat under a pop-up opened straight from a link", async () => {
    vi.resetModules();
    vi.stubGlobal("location", new URL("https://wisp.test/#/computers"));
    const fresh = await import("./router.ts");
    expect(fresh.appHashBeforeSettings()).toBe("#/");
  });

  it("keeps go guarded and supports unregistering a guard", () => {
    const remove = router.guardLeaving(() => "Discard changes?");
    router.go({ view: "dashboard" });
    expect(location.hash).toBe("#/c/ch0/t/note");
    expect(changed).not.toHaveBeenCalled();
    remove();
    router.go({ view: "dashboard" });
    expect(location.hash).toBe("#/dashboard");
    expect(changed).toHaveBeenCalledTimes(1);
  });
});

describe("guest routes", () => {
  it.each(["#/computers", "#/computers/desk", "#/computers/desk/teach/atlas", "#/code", "#/passwords", "#/passwords/v1"])("falls back from %s for guests", (hash) => {
    expect(router.routeForRole(router.parseRoute(hash), "guest")).toEqual({ view: "dashboard" });
  });

  it.each(["member", "owner"] as const)("keeps computer routes for a %s", (role) => {
    const route = router.parseRoute("#/computers/desk/teach/atlas");
    expect(router.routeForRole(route, role)).toEqual(route);
  });

  it("keeps guests' notes and files", () => {
    for (const hash of ["#/vault", "#/files/shared"]) expect(router.routeForRole(router.parseRoute(hash), "guest")).toEqual(router.parseRoute(hash));
  });

  it("keeps guests' other pages available", () => {
    const route = router.parseRoute("#/agents/atlas");
    expect(router.routeForRole(route, "guest")).toEqual(route);
  });
});

describe("device pages", () => {
  it("opens one device inside Computers, and the old Devices addresses land there", () => {
    expect(router.parseRoute("#/computers/d/box")).toEqual({ view: "computers", computerId: null, deviceId: "box" });
    expect(router.href({ view: "computers", computerId: null, deviceId: "box" })).toBe("#/computers/d/box");
    expect(router.parseRoute("#/nodes/box")).toEqual({ view: "computers", computerId: null, deviceId: "box" });
    expect(router.parseRoute("#/nodes")).toEqual({ view: "computers", computerId: null });
    expect(router.parseRoute("#/computers/vm/watch")).toEqual({ view: "computers", computerId: "vm", teach: null, watch: true });
    expect(router.href(router.parseRoute("#/computers/vm/watch"))).toBe("#/computers/vm/watch");
    // the full view opens over its live page, never over a pop-up
    expect(router.parseRoute("#/computers/vm/full/atlas/files")).toEqual({ view: "computers", computerId: "vm", teach: null, watch: true });
  });

  it("opens the Marketplace's Agents and Teams, and sends the old Templates page to Agents", () => {
    expect(router.parseRoute("#/marketplace/agents")).toEqual({ view: "marketplace", section: "agents" });
    expect(router.parseRoute("#/marketplace/teams")).toEqual({ view: "marketplace", section: "teams" });
    expect(router.href({ view: "marketplace", section: "teams" })).toBe("#/marketplace/teams");
    // round 12: Templates left More; an old link still works
    expect(router.parseRoute("#/templates")).toEqual({ view: "marketplace", section: "agents" });
    expect(router.href(router.parseRoute("#/templates"))).toBe("#/marketplace/agents");
    expect(router.isDialogRoute(router.parseRoute("#/templates"))).toBe(true);
    expect(router.parseRoute("#/marketplace/nope")).toEqual({ view: "marketplace", section: null });
    // an app's own page, and back
    expect(router.parseRoute("#/marketplace/app/b%3Agmail")).toEqual({ view: "marketplace", section: null, app: "b:gmail" });
    expect(router.parseRoute("#/marketplace/app/r%3Aio.github%2Fnotion")).toEqual({ view: "marketplace", section: null, app: "r:io.github/notion" });
    expect(router.href({ view: "marketplace", section: null, app: "b:gmail" })).toBe("#/marketplace/app/b%3Agmail");
    expect(router.href({ view: "marketplace", section: "apps" })).toBe("#/marketplace/apps");
    expect(router.parseRoute("#/marketplace/mods")).toEqual({ view: "marketplace", section: "mods" });
    // a device's "Found on it": This computer, showing only that device
    expect(router.parseRoute("#/marketplace/devices/node_1")).toEqual({ view: "marketplace", section: "devices", device: "node_1" });
    expect(router.href({ view: "marketplace", section: "devices", device: "node_1" })).toBe("#/marketplace/devices/node_1");
    expect(router.href({ view: "marketplace", section: "apps", device: "node_1" })).toBe("#/marketplace/apps");
    expect(router.parseRoute("#/more")).toEqual({ view: "more" });
    expect(router.parseRoute("#/explore")).toEqual({ view: "explore" });
    expect(router.href({ view: "explore" })).toBe("#/explore");
  });

  it("opens a taught task as a page, and the one being sent as taught/new", () => {
    expect(router.parseRoute("#/taught/tt_abc")).toEqual({ view: "taught", taskId: "tt_abc" });
    expect(router.href({ view: "taught", taskId: "tt_abc" })).toBe("#/taught/tt_abc");
    expect(router.parseRoute("#/taught/new")).toEqual({ view: "taught", taskId: "new" });
    expect(router.parseRoute("#/taught")).toEqual({ view: "dashboard" });
    // a page of its own, never a pop-up over the chat
    expect(router.isDialogRoute(router.parseRoute("#/taught/tt_abc"))).toBe(false);
  });
});
