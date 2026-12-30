import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react", () => ({ useMemo: (fn: () => unknown) => fn(), useSyncExternalStore: (_on: unknown, snapshot: () => unknown) => snapshot() }));

/** A browser's own history: links push, replaceState swaps, go() moves and tells the page. */
let entries: { hash: string; state: unknown }[];
let at: number;
let page: EventTarget;
let router: typeof import("./router.ts");
const show = () => entries[at].hash;
const press = (hash: string) => {
  if (hash === show()) return;
  entries = [...entries.slice(0, at + 1), { hash, state: null }];
  at++;
  page.dispatchEvent(new Event("hashchange"));
};
const move = (by: number) => {
  if (!entries[at + by]) throw new Error("left the app");
  at += by;
  page.dispatchEvent(new Event("popstate"));
};
async function open(hash: string) {
  vi.resetModules();
  entries = [{ hash, state: null }];
  at = 0;
  page = new EventTarget();
  const kept: Record<string, string> = {};
  vi.stubGlobal("window", page);
  vi.stubGlobal("sessionStorage", { getItem: (k: string) => kept[k] ?? null, setItem: (k: string, v: string) => void (kept[k] = v) });
  vi.stubGlobal("location", { pathname: "/", search: "", get hash() { return show(); }, set hash(h: string) { press(h); } });
  vi.stubGlobal("history", {
    get state() { return entries[at].state; },
    replaceState: (state: unknown, _t: string, url: string) => (entries[at] = { hash: url.slice(url.indexOf("#")), state }),
    back: () => move(-1),
    go: move,
  });
  router = await import("./router.ts");
}
beforeEach(() => open("#/c/scout"));
afterEach(() => vi.unstubAllGlobals());

const screen = (agent?: string) => `#/computers/shared/watch${agent ? `/${agent}` : ""}`;
const sheet = { view: "computers", computerId: "shared" } as const;

describe("Back", () => {
  it("leaves the shared computer in one go, however many screens were looked at", () => {
    press("#/computers");
    press("#/computers/shared");
    press(screen());
    // older links to a screen still make steps of their own
    for (const a of ["ana", "ben", "cy", "ana"]) press(screen(a));
    router.goBack(router.HOME);
    expect(show()).toBe("#/c/scout");
    // on a phone the computer's own page comes first
    press("#/computers/shared");
    press(screen("ana"));
    press(screen("ben"));
    router.goBack(sheet);
    expect(show()).toBe("#/computers/shared");
    router.goBack({ view: "computers", computerId: null });
    expect(show()).toBe("#/c/scout");
  });

  it("flipping through the screens leaves no steps, for the browser's Back and a swipe too", () => {
    press(screen());
    for (const a of ["ana", "ben", "cy"]) router.flipTo(screen(a));
    expect(show()).toBe(screen("cy"));
    history.back();
    expect(show()).toBe("#/c/scout");
  });

  it("goes to the last chat, past the other pages on the way", () => {
    press("#/c/ben");
    press("#/marketplace");
    press("#/vault/Notes/a.md");
    press("#/vault/Notes/b.md");
    press(screen());
    router.goBack(router.HOME);
    expect(show()).toBe("#/c/ben");
  });

  it("goes up to the page something was opened from, when it was", () => {
    press("#/passwords");
    press("#/passwords/one");
    press("#/passwords/two");
    router.goBack({ view: "passwords", itemId: null });
    expect(show()).toBe("#/passwords");
    // straight from a chat, the chat is where it was opened from
    press("#/c/scout");
    press("#/passwords/one");
    router.goBack({ view: "passwords", itemId: null });
    expect(show()).toBe("#/c/scout");
  });

  it("from a chat goes to the list of chats, not to the chat or thread before", async () => {
    await open("#/chats");
    press("#/c/scout");
    press("#/c/scout/t/m1");
    press("#/c/ben");
    router.goBack({ view: "chats" });
    expect(show()).toBe("#/chats");
    // home is that list where there's no address
    await open("#/");
    press("#/c/scout");
    press("#/c/ben");
    router.goBack({ view: "chats" });
    expect(show()).toBe("#/");
  });

  it("never leaves the app: opened from a link, it goes to the page above", async () => {
    await open(screen("ana"));
    router.goBack(sheet);
    expect(show()).toBe("#/computers/shared");
    await open(screen("ana"));
    router.goBack(router.HOME);
    expect(show()).toBe("#/");
  });
});
