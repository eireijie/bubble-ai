import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("react", () => ({
  useMemo: (fn: () => unknown) => fn(),
  useSyncExternalStore: (_s: unknown, snapshot: () => unknown) => snapshot(),
}));

/** A tiny browser: a session-history list, location.hash pushes, history.back moves and fires popstate. */
function browser(startHash: string, startState: unknown = null) {
  const target = new EventTarget();
  const entries: { hash: string; state: unknown }[] = [{ hash: startHash, state: startState }];
  let at = 0;
  const location = {
    pathname: "/",
    search: "",
    get hash() {
      return entries[at]!.hash;
    },
    set hash(h: string) {
      if (h === entries[at]!.hash) return;
      entries.splice(at + 1, entries.length, { hash: h, state: null });
      at++;
      target.dispatchEvent(new Event("hashchange"));
    },
  };
  const history = {
    get state() {
      return entries[at]!.state;
    },
    replaceState: vi.fn((state: unknown, _t: string, url: string) => {
      entries[at] = { hash: url.includes("#") ? url.slice(url.indexOf("#")) : "", state };
    }),
    go: vi.fn((n: number) => {
      const next = at + n;
      if (next < 0 || next >= entries.length) return;
      at = next;
      target.dispatchEvent(new Event("popstate"));
      target.dispatchEvent(new Event("hashchange"));
    }),
    back: vi.fn(() => history.go(-1)),
  };
  vi.stubGlobal("window", target);
  vi.stubGlobal("location", location);
  vi.stubGlobal("history", history);
  vi.stubGlobal("confirm", vi.fn(() => true));
  return { history, entries, earlier: (hash: string) => (entries.unshift({ hash, state: { bubbleNav: 2 } }), at++) };
}

async function load(startHash: string, startState: unknown = null) {
  vi.resetModules();
  const b = browser(startHash, startState);
  const router = await import("../src/router.ts");
  return { router, ...b };
}
afterEach(() => vi.unstubAllGlobals());

describe("Back", () => {
  it("goes to the last chat, not through the pages after it, then falls back", async () => {
    const { router } = await load("#/c/a");
    router.go({ view: "tasks" });
    router.go({ view: "help" });
    expect(location.hash).toBe("#/help");
    router.goBack({ view: "chats" });
    expect(location.hash).toBe("#/c/a");
    expect(router.canGoBack()).toBe(false);
    router.goBack({ view: "chats" });
    expect(location.hash).toBe("#/chats");
  });

  it("uses the fallback on a deep link opened fresh, and never calls history.back", async () => {
    const { router, history } = await load("#/agents/agt1/model");
    expect(router.canGoBack()).toBe(false);
    router.goBack({ view: "agents", agentId: "agt1", tab: "overview" });
    expect(history.back).not.toHaveBeenCalled();
    expect(location.hash).toBe("#/agents/agt1/overview");
  });

  it("counts entries made by plain links and keeps existing state keys", async () => {
    const { router, entries } = await load("#/c/a", { bubbleSetup: { step: 2 } });
    expect(entries[0]!.state).toEqual({ bubbleSetup: { step: 2 }, bubbleNav: 0 });
    // an <a href> click: the browser pushes an entry with no state
    entries.push({ hash: "#/tasks", state: null });
    router.go({ view: "help" });
    expect(router.canGoBack()).toBe(true);
    expect(entries.every((e) => e.state === null || typeof e.state === "object")).toBe(true);
    expect(entries.at(-1)!.state).toMatchObject({ bubbleNav: 1 });
  });

  it("keeps the index across a reload and honours leave guards", async () => {
    const { router, earlier } = await load("#/tasks", { bubbleNav: 3 });
    earlier("#/help");
    expect(router.canGoBack()).toBe(true);
    router.guardLeaving(() => "Discard?");
    vi.mocked(confirm).mockReturnValue(false);
    router.goBack({ view: "chats" });
    expect(confirm).toHaveBeenCalledTimes(1);
    // the guard refused: still on the page
    expect(router.useRoute()).toEqual({ view: "tasks" });
    expect(location.hash).toBe("#/tasks");
  });

  it("asks once about unsaved work, and staying keeps the chat to go back to", async () => {
    const { router, history, entries } = await load("#/c/a");
    router.go({ view: "tasks" });
    router.go({ view: "help" });
    const unguard = router.guardLeaving(() => "Discard?");
    vi.mocked(confirm).mockReturnValue(false);
    // the button, then the browser's own Back
    router.goBack({ view: "chats" });
    history.back();
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(location.hash).toBe("#/help");
    expect(entries.map((e) => e.hash)).toEqual(["#/c/a", "#/tasks", "#/help"]);
    unguard();
    router.goBack({ view: "chats" });
    expect(location.hash).toBe("#/c/a");
  });
});

describe("closing a pop-up", () => {
  it("pops the pop-up entries so Back doesn't reopen them", async () => {
    const { router, entries } = await load("#/c/a");
    router.go({ view: "settings", page: null });
    router.go({ view: "settings", page: "voice" });
    const closing = vi.fn();
    window.addEventListener(router.SETTINGS_CLOSING, closing);
    router.closePopup();
    expect(closing).toHaveBeenCalled();
    expect(location.hash).toBe("#/c/a");
    expect(router.useRoute()).toMatchObject({ view: "chat", channelId: "a" });
    expect(router.canGoBack()).toBe(false);
    router.goBack({ view: "chats" });
    expect(location.hash).toBe("#/chats");
    expect(entries.map((e) => e.hash)).toEqual(["#/c/a", "#/chats"]);
  });

  it("closes a deep-linked pop-up to the fallback by replacing the entry", async () => {
    const { router, entries, history } = await load("#/settings/voice");
    router.closePopup();
    expect(history.go).not.toHaveBeenCalled();
    expect(entries).toHaveLength(1);
    expect(location.hash).toBe("#/");
    expect(router.canGoBack()).toBe(false);
  });

  it("asks before leaving when a guard is set", async () => {
    const { router } = await load("#/c/a");
    router.go({ view: "settings", page: null });
    router.guardLeaving(() => "Discard?");
    vi.mocked(confirm).mockReturnValue(false);
    router.closePopup();
    expect(location.hash).toBe("#/settings");
  });
});
