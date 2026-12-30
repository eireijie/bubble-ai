import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, uploadFile } from "../api.ts";
import { go } from "../router.ts";
import { useStore, type ComputerInfo } from "../store.ts";
import { LiveScreen } from "../components/Screen.tsx";
import { ComputerScreen } from "../computer/ComputerScreen.tsx";
import { ComputerLive } from "./ComputersView.tsx";
import { find, mount, words, type Mounted } from "./testHooks.ts";

// Teach a task from the live screen to the request that saves it, with the computer faked.
vi.mock("react", async (original) => (await import("./testHooks.ts")).hookMocks(await original()));
vi.mock("../working.ts", async (original) => {
  const actual = await original<typeof import("../working.ts")>();
  return { ...actual, holdSessions: () => () => {}, useWorking: Object.assign((select: (s: unknown) => unknown) => select(actual.useWorking.getState()), actual.useWorking) };
});
vi.mock("../voice/live.ts", async (original) => {
  const actual = await original<typeof import("../voice/live.ts")>();
  return { ...actual, useLive: Object.assign((select: (s: unknown) => unknown) => select(actual.useLive.getState()), actual.useLive) };
});
vi.mock("../computer/fullView.ts", async (original) => {
  const actual = await original<typeof import("../computer/fullView.ts")>();
  return { ...actual, useFullView: Object.assign((select: (s: ReturnType<typeof actual.useFullView.getState>) => unknown) => select(actual.useFullView.getState()), actual.useFullView) };
});
vi.mock("../store.ts", async (original) => {
  const actual = await original<typeof import("../store.ts")>();
  return { ...actual, useStore: Object.assign((select: (s: ReturnType<typeof actual.useStore.getState>) => unknown) => select(actual.useStore.getState()), actual.useStore) };
});
vi.mock("../api.ts", () => ({ api: vi.fn(), uploadFile: vi.fn(), getToken: () => "token", ApiError: class extends Error {} }));
vi.mock("../router.ts", async (original) => ({ ...(await original<typeof import("../router.ts")>()), go: vi.fn(), goReplace: vi.fn() }));
vi.mock("../theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false }));
vi.mock("../components/ComputerSync.tsx", () => ({ remotePlatform: () => "linux", useClipboardSync: () => ({}), saveScreenshot: vi.fn(), sendFiles: vi.fn(), ClipboardPanel: () => null, FilesPanel: () => null }));
const vnc = vi.hoisted(() => ({ screens: [] as { listeners: Record<string, (e?: unknown) => void> }[] }));
vi.mock("@novnc/novnc", () => ({
  default: class {
    listeners: Record<string, (e?: unknown) => void> = {};
    constructor() {
      vnc.screens.push(this);
    }
    addEventListener(type: string, fn: (e?: unknown) => void) {
      this.listeners[type] = fn;
    }
    focus() {}
    disconnect() {}
  },
}));

const EMAIL = "sam@example.com";
const PASSWORD = "hunter2!x";

/** The boxes of a sign-in page on a computer: which one has the focus, and what's at a point. */
const world = {
  focus: null as null | { secret: boolean; role: string; name?: string; url: string },
  at: null as null | { role: string; name: string; selector?: string; url: string },
  answer: true,
};
const sent: { method: string; path: string; body: unknown }[] = [];
const uploads: unknown[] = [];

class Canvas {
  width = 1280;
  height = 800;
  getBoundingClientRect = () => ({ left: 0, top: 0, width: 1280, height: 800 });
  getContext = () => ({ drawImage: () => {} });
  toDataURL = () => "data:image/jpeg;base64,/9j/4AAQ";
}
class Socket {
  static all: Socket[] = [];
  readyState = 1;
  onmessage?: (m: { data: string }) => void;
  onclose?: (e: unknown) => void;
  sent: unknown[] = [];
  constructor() {
    Socket.all.push(this);
  }
  send(s: string) {
    this.sent.push(JSON.parse(s));
  }
  close() {}
}

const initial = useStore.getState();
beforeEach(() => {
  vi.useFakeTimers();
  sent.length = uploads.length = Socket.all.length = vnc.screens.length = 0;
  Object.assign(world, { focus: null, at: null, answer: true });
  vi.stubGlobal("window", Object.assign(new EventTarget(), { matchMedia: () => ({ matches: false }) }));
  vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible", createElement: () => new Canvas() }));
  vi.stubGlobal("location", { protocol: "http:", host: "localhost", href: "http://localhost/", origin: "http://localhost", hash: "#/computers/vm/watch" });
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.stubGlobal("HTMLCanvasElement", Canvas);
  vi.stubGlobal("WebSocket", Socket);
  vi.mocked(go).mockClear();
  vi.mocked(uploadFile).mockReset().mockImplementation(async (file, channelId, options) => {
    uploads.push({ name: (file as File).name, channelId, options });
    return { id: `f${uploads.length}`, name: "p", size: 1, mime: "image/jpeg" };
  });
  vi.mocked(api).mockReset().mockImplementation(async (method: string, path: string, body?: any) => {
    sent.push({ method, path, body: body === undefined ? undefined : JSON.parse(JSON.stringify(body)) });
    if (path.endsWith("/view")) return { transport: path.includes("/window/") ? "frames" : "vnc", url: "/screen", direct: false };
    if (path === "/api/settings/agents") return { learnSkills: true };
    if (path.endsWith("/act") && body.action.action === "focused") return world.answer ? { focused: world.focus } : new Promise(() => {});
    if (path.endsWith("/act") && body.action.action === "inspect") return { element: world.at };
    if (path === "/api/taught") return { task: { id: "task" } };
    return {};
  });
  useStore.setState({
    connected: true,
    me: { user: { id: "me" }, role: "owner" } as never,
    agents: [{ id: "atlas", name: "Atlas", status: "online", settings: {} }] as never,
    computers: [
      { id: "vm", name: "Desk", kind: "vm", transport: "vnc", config: {}, agents: ["atlas"], online: true, paused: false, code: null, status: "ready", statusText: "", help: null, activity: null, controller: { kind: "user", id: "me", since: "now" } },
      { id: "window", name: "Window", kind: "window", transport: "frames", config: {}, agents: ["atlas"], online: true, paused: false, code: null, status: "ready", statusText: "", help: null, activity: null, controller: { kind: "user", id: "me", since: "now" } },
    ] as unknown as ComputerInfo[],
    refreshChannels: vi.fn(async () => {}),
  });
});
afterEach(() => {
  mounted.splice(0).forEach((m) => m.dispose());
  useStore.setState(initial, true);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const mounted: Mounted[] = [];
const keep = (m: Mounted) => (mounted.push(m), m);
const settle = () => vi.advanceTimersByTimeAsync(0);

/** The live view while teaching Atlas: the view, its teach bar, its screen, and the screen's page element. */
async function teaching(id: "vm" | "window") {
  const computer = useStore.getState().computers.find((c) => c.id === id)!;
  const view = keep(mount(() => ComputerLive({ computer, devices: [], teach: "atlas" })));
  const barEl = () => find(view.tree, (el) => el.type?.name === "TeachBar")!;
  const bar = keep(mount(() => barEl().type(barEl().props)));
  await settle();
  bar.render();
  // the page's screen (computer/ComputerScreen.tsx) holds the live picture
  const screen = keep(mount(() => ComputerScreen(find(view.tree, (el) => el.type === ComputerScreen)!.props)));
  const liveEl = () => find(screen.tree, (el) => el.type === LiveScreen)!;
  const live = keep(mount(() => (LiveScreen as any).render(liveEl().props, liveEl().props.ref)));

  const canvas = new Canvas();
  const page = Object.assign(new EventTarget(), { focus: () => {}, querySelector: () => canvas });
  if (id === "vm") find(live.tree, (el) => el.type === "div" && el.props.ref && el.props.className === "absolute inset-0")!.props.ref.current = page;
  else find(live.tree, (el) => el.type === "img")!.props.ref.current = { parentElement: page, naturalWidth: 1280, naturalHeight: 800, getBoundingClientRect: canvas.getBoundingClientRect };
  await vi.waitFor(() => expect(id === "vm" ? vnc.screens.length : Socket.all.length).toBe(1));
  if (id === "vm") vnc.screens[0].listeners.connect();
  else Socket.all[0].onmessage!({ data: JSON.stringify({ type: "frame", image: "AAAA", width: 1280, height: 800 }) });
  live.render();

  const fire = (target: EventTarget, type: string, extra: object) => target.dispatchEvent(Object.assign(new Event(type), { getModifierState: () => false, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...extra }));
  const key = (k: string, extra: object = {}) => fire(page, "keydown", { key: k, ...extra });
  const type = async (text: string) => {
    for (const c of text) key(c);
    await settle();
  };
  const click = async (x: number, y: number) => {
    fire(page, "pointerdown", { clientX: x, clientY: y, button: 0 });
    fire(window, "pointerup", { clientX: x, clientY: y, button: 0 });
    await settle();
  };
  const press = async (k: string) => {
    key(k);
    await settle();
  };
  const pause = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  /** Done: everything the bar sends. */
  const teach = async () => {
    bar.render();
    find(bar.tree, (el) => words(el).trim() === "Done" && el.props.onClick)!.props.onClick();
    await vi.advanceTimersByTimeAsync(20_000);
    bar.render();
  };
  return { view, bar, live, key, type, press, click, pause, teach };
}

const teachBody = () => sent.find((c) => c.path === "/api/taught")?.body as any;
const steps = () => teachBody().recording.steps;
const everything = () => JSON.stringify({ sent, uploads });

describe("teaching a task on the live screen", () => {
  it("never puts a password typed into it in any request", async () => {
    const t = await teaching("vm");
    world.at = { role: "textbox", name: "", selector: "#email", url: "https://shop.example/login?next=%2Forders" };
    await t.click(100, 100);
    world.focus = { secret: false, role: "textbox", name: "Email", url: "https://shop.example/login" };
    await t.type(EMAIL);
    await t.pause(1600);
    await t.press("Tab");
    world.focus = { secret: true, role: "textbox", name: "Password", url: "https://shop.example/login" };
    await t.type(PASSWORD);
    await t.press("Enter");
    await t.pause(1600);
    await t.teach();

    expect(everything()).not.toContain("hunter2");
    expect(steps().map((s: any) => s.kind)).toEqual(["click", "fill", "key", "fill", "key"]);
    expect(steps()[1]).toMatchObject({ text: EMAIL, on: { name: "Email", role: "textbox", url: "https://shop.example/login" } });
    expect(steps()[3]).toMatchObject({ secret: true, on: { name: "Password" } });
    expect(steps()[3]).not.toHaveProperty("text");
    // nothing from the page's address after "?"
    expect(everything()).not.toContain("next=");
    // where it was clicked, as fractions of the screen
    expect(steps()[0].on.part).toMatchObject({ x: 100 / 1280, y: 100 / 800 });
    expect(teachBody()).toMatchObject({ agentId: "atlas", recording: { name: "", on: { kind: "computer", computerId: "vm" } } });
    expect(go).toHaveBeenCalledWith({ view: "taught", taskId: "new" });
  });

  it("keeps out a password even when the computer can't say which box it went in", async () => {
    const t = await teaching("vm");
    world.at = { role: "textbox", name: "Password", url: "https://shop.example/login" };
    await t.click(100, 100);
    world.focus = null;
    await t.type("letmein");
    await t.press("Enter");
    await t.pause(1600);
    await t.teach();
    expect(everything()).not.toContain("letmein");
    expect(steps()[1]).toMatchObject({ kind: "fill", secret: true });
  });

  it("types on the computer as before, and sends nothing of it anywhere else", async () => {
    const t = await teaching("window");
    world.focus = { secret: true, role: "textbox", name: "Password", url: "https://shop.example/login" };
    await t.type(PASSWORD);
    await t.pause(200);
    expect(Socket.all[0].sent).toContainEqual({ type: "input", action: { action: "type", text: PASSWORD } });
    await t.teach();
    expect(JSON.stringify({ sent, uploads })).not.toContain("hunter2");
    expect(steps()).toEqual([expect.objectContaining({ kind: "fill", secret: true })]);
  });

  it("takes a character typed with AltGr as text, not a shortcut", async () => {
    const t = await teaching("window");
    world.focus = { secret: false, role: "textbox", name: "Email", url: "https://shop.example/login" };
    const altGr = { ctrlKey: true, altKey: true, getModifierState: (m: string) => m === "AltGraph" };
    await t.type("sam");
    // on Windows AltGr is Control, then AltGraph, then the character; a dead key waits for the next one
    await t.press("Control");
    await t.press("AltGraph");
    t.key("@", altGr);
    await t.press("Dead");
    await t.type("x.com");
    await t.pause(200);
    await t.teach();
    const sentToComputer = Socket.all[0].sent.map((m: any) => m.action);
    expect(sentToComputer.every((a: any) => a.action === "type")).toBe(true);
    expect(sentToComputer.map((a: any) => a.text).join("")).toBe("sam@x.com");
    expect(steps()).toEqual([expect.objectContaining({ kind: "fill", text: "sam@x.com" })]);
  });

  it("keeps macOS Option characters as text and paste as a key, without reading the clipboard", async () => {
    const t = await teaching("window");
    world.focus = { secret: false, role: "textbox", name: "Note", url: "https://shop.example/" };
    t.key("©", { altKey: true });
    await t.pause(200);
    await t.press("Tab");
    t.key("v", { metaKey: true });
    await t.teach();
    expect(steps().map((s: any) => s.text ?? s.keys)).toEqual(["©", "Tab", "cmd+v"]);
  });

  it("says nothing was recorded when everything typed was erased again", async () => {
    const t = await teaching("window");
    await t.type("a");
    await t.pause(200);
    await t.press("Backspace");
    await t.teach();
    expect(teachBody()).toBeUndefined();
    expect(find(t.bar.tree, (el) => words(el) === "Nothing was recorded.")).toBeTruthy();
  });

  it("leaving while typing keeps nothing", async () => {
    const t = await teaching("vm");
    world.answer = false;
    await t.type(PASSWORD);
    t.bar.dispose();
    t.live.dispose();
    t.view.dispose();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(everything()).not.toContain("hunter2");
  });

  it("says when a note holds a key, and doesn't send it", async () => {
    const t = await teaching("vm");
    world.at = { role: "button", name: "Sign in", url: "https://shop.example/login" };
    await t.click(100, 100);
    const open = () => find(t.bar.tree, (el) => el.props["aria-label"] === "Note" && el.props.onClick)!;
    const box = () => find(t.bar.tree, (el) => el.props.placeholder === "Add a note")!;
    const add = (text: string) => {
      box().props.onChange({ target: { value: text } });
      t.bar.render();
      find(t.bar.tree, (el) => el.type === "form")!.props.onSubmit({ preventDefault: () => {} });
      t.bar.render();
    };
    t.bar.render();
    open().props.onClick();
    t.bar.render();
    for (const secret of ["password: swordfish", "api key: sk-abcdefghij0123456789"]) {
      add(secret);
      // not added: the line says why, and the words stay to be changed
      expect(find(t.bar.tree, (el) => el.props.role === "alert" && /password or a key/.test(words(el)))).toBeTruthy();
      expect(box().props.value).toBe(secret);
    }
    add("Use last month");
    expect(find(t.bar.tree, (el) => el.type === "form")).toBeUndefined();
    await t.teach();
    expect(everything()).not.toContain("swordfish");
    expect(everything()).not.toContain("sk-abcdefghij");
    expect(steps().map((s: any) => [s.kind, s.text])).toEqual([["click", undefined], ["note", "Use last month"]]);
    // pictures are only for the person and the agent
    expect(uploads).toEqual([{ name: "step-1.jpg", channelId: undefined, options: { private: true } }]);
  });
});
