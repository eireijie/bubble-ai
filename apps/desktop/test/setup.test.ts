import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

function fixture(state: Record<string, any> = { step: "cloud", server: { id: 42, name: "saved-server", ip: "203.0.113.7", type: "cx23", location: "fsn1" } }) {
  const elements = new Map<string, any>();
  const element = (id: string) => {
    if (!elements.has(id)) {
      const attrs: Record<string, string> = {};
      elements.set(id, { hidden: true, value: "", textContent: "", checked: true, focus: vi.fn(), replaceChildren: vi.fn(), append: vi.fn(), style: {}, dataset: {}, classList: { add: vi.fn(), remove: vi.fn() }, addEventListener: vi.fn(), setAttribute: (k: string, v: string) => (attrs[k] = v), getAttribute: (k: string) => attrs[k] ?? null });
    }
    return elements.get(id)!;
  };
  const setup = {
    cancelJoin: vi.fn(), discover: vi.fn(async () => ({ ok: true, bubbles: [] })),
    requestJoin: vi.fn(async () => ({ ok: true, code: "482913", host: "mac.local", expiresAt: new Date(Date.now() + 600000).toISOString() })),
    pollJoin: vi.fn(async (): Promise<any> => ({ ok: true, status: "pending" })),
    create: vi.fn(async (): Promise<any> => ({ ok: true })), open: vi.fn(),
    cloudKeep: vi.fn(), check: async () => ({}), onCloudStep: vi.fn(), cloudPlans: vi.fn(async () => ({ ok: true, locations: [], choices: {}, currency: "EUR" })), cloudCreate: vi.fn(async () => ({ ok: true, url: "https://hub" })),
    cloudProviders: vi.fn(async () => [{ id: "digitalocean", name: "DigitalOcean", signIn: true }, { id: "hetzner", name: "Hetzner", signIn: false, signInUrl: "https://console.hetzner.com/projects" }]),
    rustdeskStatus: vi.fn(async () => ({ installed: false, id: null })),
  };
  let keydown: (e: any) => void = () => {};
  const timers = new Map<number, () => Promise<void>>();
  let timerId = 0;
  const html = readFileSync(new URL("../src/setup.html", import.meta.url), "utf8");
  // the page's own script, not the small one in the head that marks the title bar
  const code = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).find((s) => s.includes("function goBack"))!;
  runInNewContext(code, {
    window: { wispSetup: setup, addEventListener: (type: string, fn: any) => { if (type === "keydown") keydown = fn; }, dispatchEvent: vi.fn() }, Event: class {}, location: { search: `?state=${encodeURIComponent(JSON.stringify(state))}` },
    setTimeout: (fn: () => Promise<void>) => { timers.set(++timerId, fn); return timerId; },
    clearTimeout: (id: number) => timers.delete(id),
    setInterval: () => 0, clearInterval: () => {},
    URLSearchParams, URL, Intl, Option: class {},
    document: { getElementById: element, querySelectorAll: () => [], querySelector: () => null, createElement: () => ({ append: vi.fn() }) },
  });
  return { element, setup, esc: (extra: Record<string, any> = {}) => keydown({ key: "Escape", ...extra }), tick: async () => { const [id, fn] = [...timers][0]; timers.delete(id); await fn(); } };
}

describe("resuming cloud setup after relaunch", () => {
  it("hands Keep it to the desktop so the pending server can be dismissed persistently", () => {
    const f = fixture();
    f.element("cloud-keep").onclick();
    expect(f.setup.cloudKeep).toHaveBeenCalledOnce();
  });

  it("shows Keep waiting and resumes the saved server after re-entering credentials, even without available plans", async () => {
    const f = fixture();
    await new Promise((resolve) => setImmediate(resolve));
    expect(f.element("cloud").hidden).toBe(false);
    expect(f.element("cloud-fail-actions").hidden).toBe(false);
    expect(f.element("cloud-progress-sub").textContent).toContain("saved-server");
    // a server from before there was a choice is a Hetzner one, so it's Hetzner's token it asks for
    expect(f.element("p-name").textContent).toBe("Hetzner");
    f.element("cloud-wait").onclick();
    expect(f.element("cloud-connect").hidden).toBe(false);
    f.element("cloud-token").value = "token";
    f.element("cloud-token-form").onsubmit({ preventDefault() {} });
    await new Promise((resolve) => setImmediate(resolve));
    expect(f.element("cloud-choose").hidden).toBe(false);
    expect(f.element("cloud-go").textContent).toBe("Keep waiting");
    f.element("cloud-name").value = "Ada";
    f.element("cloud-email").value = "ada@example.com";
    f.element("cloud-password").value = "password";
    f.element("cloud-form").onsubmit({ preventDefault() {} });
    await new Promise((resolve) => setImmediate(resolve));
    expect(f.setup.cloudCreate).toHaveBeenCalledWith("hetzner", "token", expect.objectContaining({ resume: 42, account: { name: "Ada", email: "ada@example.com", password: "password" } }));
  });
});

describe("Bubble AI first launch", () => {
  it("draws the app's round mark with the app's own motion, built from the web source and up to date", async () => {
    const html = readFileSync(new URL("../src/setup.html", import.meta.url), "utf8");
    expect(html).toContain('<link rel="stylesheet" href="mark.css" />');
    expect(html).toContain('<script src="mark-motion.js"></script>');
    const stage = html.match(/<script src="mark-motion.js"><\/script>\s*<script>([\s\S]*?)<\/script>/)![1];
    expect(stage).toMatch(/M\.makeMark\(/);
    expect(stage).toMatch(/M\.startBubbles\(/);
    // the old ghost crew and its always-on loops are gone
    expect(html).not.toMatch(/const CREW|repeatCount="indefinite"/);
    // @ts-expect-error a plain .mjs script
    const { markFiles } = await import("../scripts/build-mark-motion.mjs");
    const files = await markFiles();
    for (const [name, text] of Object.entries(files)) expect(readFileSync(new URL(`../src/${name}`, import.meta.url), "utf8"), `${name} is out of date: run node apps/desktop/scripts/build-mark-motion.mjs`).toBe(text);
  });

  it("goes from Self-Host straight into starting the server, then opens it", async () => {
    const f = fixture({});
    await new Promise((resolve) => setImmediate(resolve));
    expect(f.element("welcome").hidden).toBe(false);
    // a desktop that stays on: Self-Host is recommended, and Continue starts it (no page of its own)
    f.element("pick-create").onclick();
    const installing = f.element("welcome-go").onclick();
    expect(f.element("installing").hidden).toBe(false);
    await installing;
    expect(f.setup.create).toHaveBeenCalledWith({ device: true });
    expect(f.setup.open).toHaveBeenCalledOnce();
    expect(f.element("starting").hidden).toBe(false);
  });

  it("asks once whether agents may use this computer, and passes the answer on", async () => {
    const f = fixture({});
    await new Promise((resolve) => setImmediate(resolve));
    f.element("use-here").checked = false;
    f.element("pick-create").onclick();
    await f.element("welcome-go").onclick();
    expect(f.setup.create).toHaveBeenCalledWith({ device: false });
  });

  it("goes back to Self-Host with the reason when the server doesn't start", async () => {
    const f = fixture({});
    f.setup.create.mockResolvedValueOnce({ ok: false, error: "It didn't answer within 90 seconds.", log: "port in use" });
    await f.element("create-go").onclick();
    expect(f.element("create").hidden).toBe(false);
    expect(f.element("create-error").textContent).toBe("It didn't answer within 90 seconds.");
    expect(f.element("log").textContent).toBe("port in use");
  });

  it("scans, asks with an invite, shows the code, then waits through approval", async () => {
    const f = fixture({});
    f.element("pick-join").onclick();
    await new Promise((resolve) => setImmediate(resolve));
    expect(f.setup.discover).toHaveBeenCalledOnce();
    expect(f.element("discovery-status").textContent).toContain("No Bubbles found");
    f.element("url").value = "https://wisp.example/join/invite";
    f.element("join-form").onsubmit({ preventDefault() {} });
    await new Promise((resolve) => setImmediate(resolve));
    expect(f.setup.requestJoin).toHaveBeenCalledWith("https://wisp.example/join/invite");
    expect(f.element("waiting").hidden).toBe(false);
    expect(f.element("join-code").textContent).toBe("482 913");
    await f.tick();
    expect(f.element("waiting").hidden).toBe(false);
    f.setup.pollJoin.mockResolvedValueOnce({ ok: true, status: "approved" });
    await f.tick();
    expect(f.element("starting").hidden).toBe(false);
  });

  it.each(["denied", "expired"])("offers a fresh request after %s", async (status) => {
    const f = fixture({});
    f.element("pick-join").onclick();
    f.element("url").value = "http://mac.local:4747";
    f.element("join-form").onsubmit({ preventDefault() {} });
    await new Promise((resolve) => setImmediate(resolve));
    f.setup.pollJoin.mockResolvedValueOnce({ ok: true, status });
    await f.tick();
    expect(f.element("join-again").hidden).toBe(false);
    expect(f.element("join-status").textContent).toContain(status === "denied" ? "wasn't approved" : "expired");
  });

  it("retries transient polling errors and cancels a waiting request", async () => {
    const f = fixture({});
    f.element("pick-join").onclick();
    f.element("join-form").onsubmit({ preventDefault() {} });
    await new Promise((resolve) => setImmediate(resolve));
    f.setup.pollJoin.mockRejectedValueOnce(new Error("offline"));
    await f.tick();
    expect(f.element("waiting-error").textContent).toContain("trying again");
    f.element("cancel-join").onclick();
    expect(f.setup.cancelJoin).toHaveBeenCalled();
    expect(f.element("join").hidden).toBe(false);
  });
});

describe("Back and Escape", () => {
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  async function toCloud() {
    const f = fixture({});
    f.element("pick-cloud").onclick();
    f.element("welcome-go").onclick();
    await settle();
    return f;
  }

  it("Escape on the provider screen closes the open list, then goes back to the first page", async () => {
    const f = await toCloud();
    f.element("p-change").onclick();
    expect(f.element("p-list").hidden).toBe(false);
    f.esc();
    expect(f.element("p-list").hidden).toBe(true);
    expect(f.element("cloud").hidden).toBe(false);
    f.esc();
    expect(f.element("cloud").hidden).toBe(true);
    expect(f.element("welcome").hidden).toBe(false);
  });

  it("Escape on a token screen (Hetzner) goes back to the first page", async () => {
    const f = await toCloud();
    f.element("p-change").onclick();
    f.element("p-list").replaceChildren.mock.calls[0][0].onclick();
    expect(f.element("cloud-token-form").hidden).toBe(false);
    f.esc();
    expect(f.element("cloud").hidden).toBe(true);
    expect(f.element("welcome").hidden).toBe(false);
  });

  it("Escape during the browser sign-in wait cancels it and goes back", async () => {
    const f = await toCloud();
    (f.setup as any).cloudSignIn = vi.fn(() => new Promise(() => {}));
    (f.setup as any).cloudSignInCancel = vi.fn();
    f.element("signin-go").onclick();
    f.esc();
    expect((f.setup as any).cloudSignInCancel).toHaveBeenCalledOnce();
    expect(f.element("welcome").hidden).toBe(false);
  });

  it("choosing a size goes back to connecting, and Escape on the first page does nothing", async () => {
    const f = fixture();
    await settle();
    f.element("cloud-wait").onclick();
    f.element("cloud-token").value = "token";
    f.element("cloud-token-form").onsubmit({ preventDefault() {} });
    await settle();
    expect(f.element("cloud-choose").hidden).toBe(false);
    f.esc();
    expect(f.element("cloud-connect").hidden).toBe(false);
    f.esc();
    expect(f.element("welcome").hidden).toBe(false);
    f.esc();
    expect(f.element("welcome").hidden).toBe(false);
  });

  it("join goes back to the first page; waiting for approval goes back to join", async () => {
    const f = fixture({});
    await f.element("pick-join").onclick();
    expect(f.element("join").hidden).toBe(false);
    f.esc();
    expect(f.element("join").hidden).toBe(true);
    expect(f.element("welcome").hidden).toBe(false);
    await f.element("pick-join").onclick();
    f.element("url").value = "https://mac.local/join/abc";
    f.element("join-form").onsubmit({ preventDefault() {} });
    await settle();
    expect(f.element("waiting").hidden).toBe(false);
    f.esc();
    expect(f.element("waiting").hidden).toBe(true);
    expect(f.element("join").hidden).toBe(false);
  });

  it("Escape while the server starts does nothing; after it fails, Escape goes back to the first page", async () => {
    const f = fixture({});
    f.setup.create.mockResolvedValueOnce({ ok: false, error: "It stopped while starting." });
    f.element("pick-create").onclick();
    const starting = f.element("welcome-go").onclick();
    f.esc();
    expect(f.element("installing").hidden).toBe(false);
    await starting;
    expect(f.element("create").hidden).toBe(false);
    f.esc();
    expect(f.element("welcome").hidden).toBe(false);
  });

  it("Back while still asking to join leaves the Join button ready for next time", async () => {
    const f = fixture({});
    f.element("pick-join").onclick();
    f.setup.requestJoin.mockReturnValueOnce(new Promise(() => {}));
    f.element("join-form").onsubmit({ preventDefault() {} });
    expect(f.element("join-go").textContent).toBe("Asking…");
    f.esc();
    f.element("pick-join").onclick();
    expect(f.element("join-go").textContent).toBe("Join");
    expect(f.element("join-go").disabled).toBe(false);
  });

  it("Back on the first page returns to the running server, when there is one", async () => {
    const f = fixture({ canReturn: true });
    (f.setup as any).returnToServer = vi.fn();
    expect(f.element("back").hidden).toBe(false);
    f.element("pick-join").onclick();
    f.element("back").onclick?.();
    f.esc();
    f.esc();
    expect((f.setup as any).returnToServer).toHaveBeenCalled();
  });

  it("ignores Escape while an input method is composing", async () => {
    const f = await toCloud();
    f.esc({ isComposing: true });
    f.esc({ keyCode: 229 });
    f.esc({ defaultPrevented: true });
    expect(f.element("cloud").hidden).toBe(false);
  });
});

describe("Back and the window's own buttons", () => {
  const html = readFileSync(new URL("../src/setup.html", import.meta.url), "utf8");
  const main = readFileSync(new URL("../src/main.cjs", import.meta.url), "utf8");
  const px = (rule: string, prop: string) => Number(rule.match(new RegExp(`[{;]\\s*${prop}: (\\d+)px`))![1]);
  const base = html.match(/\n {2}#back \{ position: fixed;[^}]*\}/)![0];
  const mac = html.match(/:root\[data-titlebar="inset"\] #back \{[^}]*\}/)![0];

  it("keeps Back in the Mac buttons' row, clear to their right", () => {
    const at = main.match(/trafficLightPosition: \{ x: (\d+), y: (\d+) \}/)!;
    // three 12px buttons, 60px from the first's left edge to the last's right
    const lights = { left: Number(at[1]), top: Number(at[2]), width: 60, height: 12 };
    const back = { left: px(mac, "left"), top: px(mac, "top"), width: px(base, "width"), height: px(base, "height") };
    expect(back.left - (lights.left + lights.width)).toBeGreaterThanOrEqual(10);
    expect(back.top + back.height / 2).toBe(lights.top + lights.height / 2);
    expect(Math.min(back.width, back.height)).toBeGreaterThanOrEqual(34);
    expect(base).toContain("color: var(--ink)");
  });

  it.each([["inset", "inset"], ["overlay", "overlay"], ["native", "native"], [undefined, undefined]])("marks a %s title bar before the page is drawn", (titleBar, marked) => {
    const head = html.slice(0, html.indexOf("</head>"));
    const code = head.match(/<script>([\s\S]*?)<\/script>/)![1];
    const dataset: Record<string, string> = {};
    runInNewContext(code, { window: titleBar ? { wispDesktop: { titleBar } } : {}, document: { documentElement: { dataset } } });
    expect(dataset.titlebar).toBe(marked);
  });
});
