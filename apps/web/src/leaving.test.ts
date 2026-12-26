/** Going to another workspace, or signing out, with something still unsaved. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, getToken } from "./api.ts";
import { followOtherWindows } from "./leaving.ts";
import { logout } from "./logout.ts";
import { switchOrg } from "./orgs.ts";

/** A browser's window: the listeners that asked to be first are (Node calls them in the order they came). */
class Page extends EventTarget {
  private first = new Map<string, ((e: Event) => void)[]>();
  addEventListener(type: string, on: (e: Event) => void, first?: boolean) {
    if (first) this.first.set(type, [...(this.first.get(type) ?? []), on]);
    else super.addEventListener(type, on);
  }
  dispatchEvent(e: Event) {
    let stopped = false;
    e.stopImmediatePropagation = () => void (stopped = true);
    this.first.get(e.type)?.forEach((on) => on(e));
    return stopped ? !e.defaultPrevented : super.dispatchEvent(e);
  }
}

const kept = new Map<string, string>();
const asked: { path: string; token: string | undefined }[] = [];
let page: Page;
let reload: ReturnType<typeof vi.fn>;
let answer: (path: string) => { status: number; body: unknown } | Promise<{ status: number; body: unknown }>;

beforeEach(() => {
  kept.clear();
  asked.length = 0;
  kept.set("wisp.token", "acme");
  page = new Page();
  // like a browser's: a page that holds back beforeunload stays
  reload = vi.fn(() => page.dispatchEvent(new Event("beforeunload", { cancelable: true })));
  vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
  vi.stubGlobal("window", page);
  vi.stubGlobal("location", { hash: "#/vault/shared/Plans.md", reload });
  answer = (path) => ({ status: 200, body: path.endsWith("/switch") ? { token: "globex" } : {} });
  vi.stubGlobal("fetch", async (path: string, init: { headers: Record<string, string> }) => {
    asked.push({ path, token: init.headers.authorization?.slice(7) });
    const { status, body } = await answer(path);
    return new Response(JSON.stringify(body), { status });
  });
});
afterEach(() => vi.unstubAllGlobals());

/** A note being written: it saves when the page is about to go, and holds the page until it has. */
const writing = (saves = true) => {
  const note = { dirty: true };
  page.addEventListener("beforeunload", (e) => {
    if (!note.dirty) return;
    e.preventDefault();
    if (saves) void api("PUT", "/api/vault/note").then(() => (note.dirty = false));
  });
  return note;
};

describe("switching workspace", () => {
  it("saves what was typed last before this sign-in goes", async () => {
    const note = writing();
    await switchOrg("globex");
    expect(note.dirty).toBe(false);
    expect(asked).toEqual([
      { path: "/api/vault/note", token: "acme" },
      { path: "/api/orgs/globex/switch", token: "acme" },
    ]);
    expect(getToken()).toBe("globex");
    expect(reload).toHaveReturnedWith(true);
  });

  it("goes even when it can't be saved: staying would show one workspace with the other's sign-in", async () => {
    vi.useFakeTimers();
    try {
      writing(false);
      const gone = switchOrg("globex");
      await vi.advanceTimersByTimeAsync(5000);
      await gone;
      expect(reload).toHaveReturnedWith(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a sign-in the server no longer knows", () => {
  it("signs out, whatever the page is still holding", async () => {
    writing(false);
    answer = () => ({ status: 401, body: { error: "sign in" } });
    await expect(api("GET", "/api/me")).rejects.toThrow("sign in");
    expect(getToken()).toBeNull();
    expect(reload).toHaveReturnedWith(true);
  });

  it("leaves the new one alone when only an older one was refused", async () => {
    kept.set("wisp.token", "globex");
    answer = () => ({ status: 401, body: { error: "sign in" } });
    await expect(api("PUT", "/api/vault/note", {}, { headers: { authorization: "Bearer acme" } })).rejects.toThrow("sign in");
    expect(getToken()).toBe("globex");
    expect(reload).not.toHaveBeenCalled();
  });
});

describe("another window", () => {
  const elsewhere = (key: string, oldValue: string | null, newValue: string | null) => page.dispatchEvent(Object.assign(new Event("storage"), { key, oldValue, newValue }));

  it("went to another workspace: this one goes too, whatever is unsaved here", () => {
    followOtherWindows();
    writing(false);
    elsewhere("wisp.theme", "light", "dark");
    expect(reload).not.toHaveBeenCalled();
    elsewhere("wisp.token", "acme", "globex");
    expect(reload).toHaveReturnedWith(true);
    // the note that was open belongs to the other one
    expect(location.hash).toBe("#/");
  });

  it("signed in or out: this one does too, where it is", () => {
    followOtherWindows();
    elsewhere("wisp.token", "acme", null);
    expect(reload).toHaveBeenCalledOnce();
    expect(location.hash).toBe("#/vault/shared/Plans.md");
  });

  it("leaves the desk buddy alone: it follows by itself", () => {
    location.hash = "#/buddy";
    followOtherWindows();
    elsewhere("wisp.token", "acme", "globex");
    expect(reload).not.toHaveBeenCalled();
  });
});

it("signing out saves first", async () => {
  const note = writing();
  await logout();
  expect(note.dirty).toBe(false);
  expect(asked.map((a) => a.path)).toEqual(["/api/vault/note", "/api/auth/logout"]);
  expect(getToken()).toBeNull();
  expect(reload).toHaveReturnedWith(true);
});
