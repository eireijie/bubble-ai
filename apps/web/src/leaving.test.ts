/** Going to another workspace, or signing out, with something still unsaved. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, getToken } from "./api.ts";
import { isLeaving, watchSignIn } from "./leaving.ts";
import { logout } from "./logout.ts";
import { switchOrg } from "./orgs.ts";
import { guardLeaving, mayLeave } from "./router.ts";

const kept = new Map<string, string>();
const asked: { path: string; token: string | undefined }[] = [];
let page: EventTarget;
let reload: ReturnType<typeof vi.fn>;
let answer: (path: string) => { status: number; body: unknown } | Promise<{ status: number; body: unknown }>;

beforeEach(() => {
  kept.clear();
  asked.length = 0;
  kept.set("wisp.token", "acme");
  page = new EventTarget();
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
beforeEach(() => watchSignIn());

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

  it("asks about what can't save itself before it goes, and not again on the way out", async () => {
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    const unguard = guardLeaving(() => "Robin has unsaved changes. Leave without saving them?");
    expect(mayLeave("#/")).toBe(false);
    // browsers tell the page of a new address while it's being set
    vi.stubGlobal("location", { reload, set hash(to: string) { expect(mayLeave(to)).toBe(true); } });
    await switchOrg("globex");
    expect(reload).toHaveBeenCalledOnce();
    expect(confirm).toHaveBeenCalledOnce();
    unguard();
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
    writing(false);
    elsewhere("wisp.theme", "light", "dark");
    expect(reload).not.toHaveBeenCalled();
    elsewhere("wisp.token", "acme", "globex");
    expect(reload).toHaveReturnedWith(true);
    // the note that was open belongs to the other one
    expect(location.hash).toBe("#/");
  });

  it("signed in or out: this one does too, where it is", () => {
    elsewhere("wisp.token", "acme", null);
    expect(reload).toHaveBeenCalledOnce();
    expect(location.hash).toBe("#/vault/shared/Plans.md");
  });

  it.each([
    ["a small chat", (close: () => void) => ({ chatWindow: { compact: true, close }, computerWindow: { floating: false } })],
    ["a floating computer", (close: () => void) => ({ chatWindow: { compact: false }, computerWindow: { floating: true, close } })],
  ])("went to another workspace: %s closes, with nothing left to hold it open", (_name, app) => {
    // the app's own Close asks the page first, and a page that holds back beforeunload stays
    const close = vi.fn(() => page.dispatchEvent(new Event("beforeunload", { cancelable: true })));
    Object.assign(page, { wispDesktop: app(close) });
    kept.set("wisp.drafts", "half typed");
    writing(false);
    elsewhere("wisp.token", "acme", "globex");
    expect(close).toHaveReturnedWith(true);
    expect(isLeaving()).toBe(true);
    // it has no home page to go to, and what was typed stays on this device
    expect(reload).not.toHaveBeenCalled();
    expect(location.hash).toBe("#/vault/shared/Plans.md");
    expect(kept.get("wisp.drafts")).toBe("half typed");
  });

  it("went to another workspace: a small chat waits only a moment for a message on its way", () => {
    vi.useFakeTimers();
    try {
      const busy = vi.fn();
      Object.assign(page, { wispDesktop: { chatWindow: { compact: true, close: vi.fn(), busy } } });
      elsewhere("wisp.token", "acme", "globex");
      expect(busy).not.toHaveBeenCalled();
      vi.advanceTimersByTime(10_000);
      // the app closes it now instead of showing it again (chat-windows.cjs)
      expect(busy.mock.calls).toEqual([[false]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("signed in or out: a small window loads afresh, to show which", () => {
    const close = vi.fn();
    Object.assign(page, { wispDesktop: { chatWindow: { compact: true, close } } });
    elsewhere("wisp.token", "acme", null);
    expect(close).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalledOnce();
  });

  it("leaves the desk buddy alone: it follows by itself", () => {
    location.hash = "#/buddy";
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
