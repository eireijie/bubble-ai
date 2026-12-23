import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const html = readFileSync(new URL("../src/this-computer.html", import.meta.url), "utf8");
const script = html.match(/<script>([\s\S]*?)<\/script>/)![1];

/** The few DOM pieces the page uses; nothing here parses markup, so injected HTML can only ever be text. */
class Node {
  attrs: Record<string, string> = {};
  children: Node[] = [];
  className = "";
  onclick: any;
  onchange: any;
  value = "";
  selected = false;
  disabled = false;
  private own = "";
  constructor(public tag: string) {}
  get textContent(): string { return this.own + this.children.map((c) => c.textContent).join(""); }
  set textContent(v: string) { this.own = String(v); this.children = []; }
  setAttribute(k: string, v: string) { this.attrs[k] = v; }
  append(...kids: Node[]) { this.children.push(...kids); }
  replaceChildren(...kids: Node[]) { this.own = ""; this.children = kids; }
  all(): Node[] { return [this, ...this.children.flatMap((c) => c.all())]; }
}

type State = Record<string, any>;
const base = (): State => ({
  platform: "darwin",
  server: { status: "Server running on this computer", mode: "local", addresses: ["http://mac.local:4747"], pendingCloud: false },
  device: { status: "This computer: connected", on: true, waiting: false, service: false, canConnect: true, isDevice: true, shareScreen: true, screenCode: true, paused: false },
  updates: { auto: true },
  bubble: { available: true, shown: true, agentId: null, agents: [{ id: "a1", name: "Ada" }], overFullscreen: false },
});

async function flush() { for (let i = 0; i < 6; i++) await Promise.resolve(); }

async function load(bridge: any) {
  const root = new Node("div");
  const error = new Node("div");
  const doc = { getElementById: (id: string) => (id === "root" ? root : error), createElement: (t: string) => new Node(t) };
  runInNewContext(script, { window: { wispThisComputer: bridge, addEventListener: vi.fn() }, document: doc, setInterval: vi.fn(), setTimeout: vi.fn(() => 1), clearTimeout: vi.fn(), JSON, Object, String, Promise });
  await flush();
  const text = () => root.textContent;
  const byLabel = (l: string) => root.all().find((n) => n.attrs["aria-label"] === l);
  const byText = (t: string) => root.all().find((n) => n.tag === "button" && n.textContent === t);
  return { root, error, text, byLabel, byText };
}

describe("the This computer page", () => {
  it("has the same CSP as the other app pages", () => {
    expect(html).toContain(`<meta http-equiv="Content-Security-Policy" content="default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'" />`);
    expect(html).not.toMatch(/innerHTML/);
  });

  it("renders its rows from the state", async () => {
    const page = await load({ state: async () => base(), act: vi.fn() });
    for (const s of ["Server running on this computer", "Copy address", "Create or join another server", "Open…", "Connected", "Screen code", "Set", "Change…", "Show logs"]) expect(page.text()).toContain(s);
    expect(page.text()).not.toContain("This computer: connected");
    expect(page.byLabel("Agents can use this computer")!.attrs["aria-checked"]).toBe("true");
    expect(page.byLabel("Use this screen from Bubble AI")).toBeTruthy();
    expect(page.byLabel("Pause agents on this computer")!.attrs["aria-checked"]).toBe("false");
    expect(page.byLabel("Bubble on desktop")).toBeTruthy();
    expect(page.byLabel("Show over full-screen apps")).toBeTruthy();
    expect(page.byLabel("Update automatically")!.attrs["aria-checked"]).toBe("true");
    expect(page.byLabel("Agents can use this computer")!.attrs.role).toBe("switch");
  });

  it("shows the update status and checks for updates", async () => {
    const check = vi.fn(async () => ({ state: "downloading", detail: "40%", version: "1.1.0", current: "1.0.0" }));
    const updates = { status: vi.fn(async () => ({ state: "current", detail: "", version: null, current: "1.0.0" })), check, restart: vi.fn() };
    const page = await load({ state: async () => base(), act: vi.fn(), updates });
    expect(page.text()).toContain("Up to date");
    expect(page.byText("Restart to update")).toBeUndefined();
    page.byText("Check for updates")!.onclick();
    await flush();
    expect(check).toHaveBeenCalledOnce();
    expect(page.text()).toContain("Downloading 40%");
    expect(page.byText("Downloading…")!.disabled).toBe(true);
  });

  it("offers Restart to update only when one is ready", async () => {
    const restart = vi.fn();
    const updates = { status: async () => ({ state: "ready", detail: "", version: "1.1.0", current: "1.0.0" }), check: vi.fn(), restart };
    const page = await load({ state: async () => base(), act: vi.fn(), updates });
    expect(page.text()).toContain("Bubble AI 1.1.0 is ready");
    expect(page.byText("Check for updates")).toBeUndefined();
    page.byText("Restart to update")!.onclick();
    await flush();
    expect(restart).toHaveBeenCalledOnce();
  });

  it("words a failed check and skips the row without update support", async () => {
    const err = await load({ state: async () => base(), act: vi.fn(), updates: { status: async () => ({ state: "error", detail: "offline", current: "1.0.0" }), check: vi.fn(), restart: vi.fn() } });
    expect(err.text()).toContain("Couldn't check: offline");
    const none = await load({ state: async () => base(), act: vi.fn() });
    expect(none.text()).not.toContain("Updates");
  });

  it("hides the screen, code and pause rows when this isn't a device", async () => {
    const s = base();
    s.device = { ...s.device, isDevice: false, shareScreen: false };
    s.bubble.available = false;
    const page = await load({ state: async () => s, act: vi.fn() });
    expect(page.byLabel("Use this screen from Bubble AI")).toBeUndefined();
    expect(page.byLabel("Pause agents on this computer")).toBeUndefined();
    expect(page.text()).not.toContain("Screen code");
    expect(page.byLabel("Bubble on desktop")).toBeUndefined();
    expect(page.byLabel("Agents can use this computer")).toBeTruthy();
  });

  it("toggling pause asks to pause and shows the answer", async () => {
    const paused = base();
    paused.device.paused = true;
    const act = vi.fn(async () => paused);
    const page = await load({ state: async () => base(), act });
    page.byLabel("Pause agents on this computer")!.onclick();
    await flush();
    expect(act).toHaveBeenCalledWith("paused", true);
    expect(page.byLabel("Pause agents on this computer")!.attrs["aria-checked"]).toBe("true");
    expect(page.byLabel("Pause agents on this computer")!.disabled).toBe(false);
  });

  it("copies the address and says so", async () => {
    const act = vi.fn(async () => base());
    const page = await load({ state: async () => base(), act });
    page.byText("Copy address")!.onclick();
    await flush();
    expect(act).toHaveBeenCalledWith("copyAddress", "http://mac.local:4747");
    expect(page.text()).toContain("Copied");
  });

  it("offers a list for several addresses", async () => {
    const s = base();
    s.server.addresses = ["http://a:1", "http://b:2"];
    const act = vi.fn(async () => s);
    const page = await load({ state: async () => s, act });
    const sel = page.byLabel("Copy address")!;
    sel.value = "http://b:2";
    sel.onchange();
    await flush();
    expect(act).toHaveBeenCalledWith("copyAddress", "http://b:2");
  });

  it("re-reads the state when an action is refused", async () => {
    const state = vi.fn(async () => base());
    const act = vi.fn(async () => null);
    const page = await load({ state, act });
    page.byText("Show logs")!.onclick();
    await flush();
    expect(act).toHaveBeenCalledWith("showLogs");
    expect(state).toHaveBeenCalledTimes(2);
  });

  it("shows an error line when a call throws", async () => {
    const page = await load({ state: async () => base(), act: async () => { throw new Error("nope"); } });
    page.byText("Open…")!.onclick();
    await flush();
    expect(page.error.textContent).toBe("nope");
    expect(page.byText("Open…")!.disabled).toBe(false);
  });

  it("says there is nothing to show without the bridge or a state", async () => {
    expect((await load(undefined)).text()).toBe("Nothing to show here.");
    expect((await load({ state: async () => null, act: vi.fn() })).text()).toBe("Nothing to show here.");
  });

  it("puts state strings in as text, never as elements", async () => {
    const s = base();
    s.server.status = `<img src=x onerror=alert(1)>`;
    s.bubble.agents = [{ id: "x", name: "<b>Eve</b>" }];
    const page = await load({ state: async () => s, act: vi.fn() });
    expect(page.root.all().some((n) => ["img", "b"].includes(n.tag))).toBe(false);
    expect(page.text()).toContain("<img src=x onerror=alert(1)>");
  });
});
