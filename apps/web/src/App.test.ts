import { Writable } from "node:stream";
import { createElement } from "react";
import { renderToPipeableStream } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, setToken } from "./api.ts";
import { App, logout } from "./App.tsx";

vi.mock("./api.ts", () => ({ api: vi.fn(), setToken: vi.fn(), getToken: vi.fn(() => null) }));
vi.mock("./theme.ts", () => ({ motionReduced: () => false }));
vi.mock("./views/BuddyView.tsx", () => ({ BuddyView: () => null }));
vi.mock("./views/AuthScreen.tsx", () => ({ AuthScreen: () => createElement("main", null, "sign in form") }));

beforeEach(() => {
  vi.mocked(api).mockReset().mockResolvedValue({});
  vi.mocked(setToken).mockReset();
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("navigator", {});
  vi.stubGlobal("location", { hash: "#/c/channel", reload: vi.fn() });
});
afterEach(() => vi.unstubAllGlobals());

describe("logout badges", () => {
  it.each(["clear", "fallback", "desktop", "unsupported", "failure"])("clears the badge before clearing authentication (%s)", async (kind) => {
    const badge = vi.fn(async () => {
      expect(setToken).not.toHaveBeenCalled();
      if (kind === "failure") throw new Error("Unsupported");
    });
    if (kind === "clear" || kind === "failure") vi.stubGlobal("navigator", { clearAppBadge: badge });
    if (kind === "fallback") vi.stubGlobal("navigator", { setAppBadge: badge });
    if (kind === "desktop") vi.stubGlobal("window", Object.assign(new EventTarget(), { wispDesktop: { setBadge: badge } }));
    await logout();
    if (kind !== "unsupported") expect(badge).toHaveBeenCalledOnce();
    if (kind === "fallback" || kind === "desktop") expect(badge).toHaveBeenCalledWith(0);
    expect(setToken).toHaveBeenCalledWith(null);
    expect(location.reload).toHaveBeenCalledOnce();
  });
});

/** The whole page as a server would draw it, once the screens it fetches have arrived. */
const page = () =>
  new Promise<string>((resolve, reject) => {
    let html = "";
    const sink = new Writable({
      write(chunk, _encoding, done) {
        html += chunk;
        done();
      },
      final(done) {
        resolve(html);
        done();
      },
    });
    const stream = renderToPipeableStream(createElement(App), { onAllReady: () => stream.pipe(sink), onError: reject });
  });

describe("signed out in a small window", () => {
  const desktop = (compact: boolean) => vi.stubGlobal("window", { wispDesktop: { chatWindow: { compact, close: vi.fn() } } });

  it("keeps its bar and Close around the sign-in form, so it can be moved and closed", async () => {
    desktop(true);
    const html = await page();
    expect(html).toContain("compact-head");
    expect(html).toContain('aria-label="Close"');
    expect(html).toContain("sign in form");
  });

  it("is just the sign-in form in the main window", async () => {
    desktop(false);
    const html = await page();
    expect(html).toContain("sign in form");
    expect(html).not.toContain("compact-head");
  });
});
