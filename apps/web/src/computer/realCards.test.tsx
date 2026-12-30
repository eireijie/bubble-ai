/** What only the real react-dom shows: cards taken away together, and where the keyboard goes in the full view. */
import { act, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComputerInfo } from "../store.ts";
import { fakePage, type PageElement } from "../views/testDom.ts";

const page = vi.hoisted(() => ({ now: null as any, refuse: null as string | null, file: null as Promise<unknown> | null, words: [] as ((e: { data: unknown }) => void)[], shown: (_: boolean) => {} }));
vi.mock("../api.ts", () => ({ api: vi.fn(async (_m: string, path: string) => (page.refuse && path.endsWith("/view") ? Promise.reject(new Error(page.refuse)) : path.endsWith("/files") || path.includes("/files?") ? page.file : path.endsWith("/view") ? { transport: "frames", url: "/screen", direct: false } : path === "/api/dm/scout" ? { id: "dm" } : {})), uploadFile: vi.fn(), getToken: () => "token", observeEvents: () => () => {}, ApiError: class extends Error {} }));
vi.mock("../theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false, useAppearance: () => ({ resolvedMode: "dark" }), subscribeAppearance: () => () => {} }));
vi.mock("../components/ui.tsx", async () => ({ cx: (...a: unknown[]) => a.filter(Boolean).join(" "), AgentAvatar: () => null, Menu: ({ items }: any) => items.filter((i: any) => i !== "divider").map((i: any) => <button key={i.label} onClick={i.onSelect}>{i.label}</button>), Button: "button", Input: "input", Textarea: "textarea" }));

page.now = fakePage();
const { createRoot } = await import("react-dom/client");
const { api } = await import("../api.ts");
const { useStore } = await import("../store.ts");
const { ComputerMini } = await import("../views/ComputerMini.tsx");
const { ComputerFull } = await import("./ComputerFull.tsx");

const { useFullView } = await import("./fullView.ts");
const { useLive } = await import("../voice/live.ts");
const { useLiveNote } = await import("../voice/startLive.tsx");
const { UNSEEN } = await import("./control.ts");

/** screens being streamed now */
let streams = 0;
/** their sockets, newest last */
let sockets: any[] = [];
/** what the screen's socket is sent */
const sent: any[] = [];
const desk = (more: object = {}) => ({ id: "desk", name: "Desk", kind: "vm", transport: "frames", config: {}, agents: ["scout"], online: true, paused: false, controller: null, status: "ready", help: null, activity: { agentId: "scout", text: "Checking prices", at: new Date().toISOString() }, ...more }) as unknown as ComputerInfo;
const mine = { kind: "user", id: "me", since: "now" };
const initial = useStore.getState();
let errors: unknown[];
let root: ReturnType<typeof createRoot>;
let see: (yes: boolean, only?: PageElement) => void;
let body: PageElement;
let doc: any;

beforeEach(() => {
  ({ body, see, document: doc } = page.now = fakePage());
  vi.stubGlobal("WebSocket", class { readyState = 1; constructor() { streams++; sockets.push(this); } send(s: string) { sent.push(JSON.parse(s)); } close() { streams--; } });
  // pointing asks which kind of picture it lies over
  vi.stubGlobal("HTMLCanvasElement", class {});
  // the app's other windows, and its word on whether this one can be seen
  vi.stubGlobal("BroadcastChannel", class { postMessage() {} addEventListener(_t: string, fn: (e: { data: unknown }) => void) { page.words.push(fn); } });
  page.now.window.wispDesktop = { onShown: (fn: (on: boolean) => void) => ((page.shown = fn), fn(true), () => {}) };
  streams = 0;
  sockets = [];
  page.refuse = page.file = null;
  sent.length = 0;
  errors = [];
  const at = doc.createElement("div");
  body.appendChild(at);
  root = createRoot(at as never, { onUncaughtError: (e) => errors.push(e) });
  useStore.setState({ connected: true, me: { user: { id: "me" }, role: "owner" } as never, agents: [{ id: "scout", name: "Scout", handle: "scout", status: "busy", computerId: "desk", settings: {} }] as never, computers: [desk()] });
});
afterEach(async () => {
  await act(async () => (page.shown(true), root.unmount()));
  vi.useRealTimers();
  useFullView.setState({ open: null });
  useLive.setState({ call: null });
  useLiveNote.setState({ text: "" });
  useStore.setState(initial, true);
  vi.unstubAllGlobals();
});
const show = (node: ReactNode) => act(async () => root.render(node));
/** as a chat has it: the computer as it is now */
const Card = () => <ComputerMini computer={useStore((s) => s.computers[0])} agentId="scout" />;
const cards = (n: number) => Array.from({ length: n }, (_, i) => <Card key={i} />);

describe("a chat's computer cards, for real", () => {
  it("can all be taken away at once while you have control of their computer", async () => {
    useStore.setState({ computers: [desk({ controller: mine })] });
    await show(<div>{cards(4)}</div>);
    expect(body.querySelectorAll(".cc")).toHaveLength(4);
    await show(<p>Another chat</p>);
    expect(errors).toEqual([]);
    expect(body.textContent).toBe("Another chat");
  });

  it("can all be taken away at once while the agent works and they're in view", async () => {
    await show(<div>{cards(5)}</div>);
    await act(async () => see(true));
    expect(body.querySelectorAll(".cc-live")).toHaveLength(1);
    await show(null);
    expect(errors).toEqual([]);
  });
});

/** The button with these words, or this name. */
const button = (name: string) => body.querySelectorAll("button").find((b) => b.getAttribute("aria-label") === name || b.textContent === name)!;
const press = (el: PageElement) => act(async () => void el.fire("click"));
/** the newest screen's picture arrives */
const frame = () => act(async () => sockets.at(-1).onmessage({ data: JSON.stringify({ type: "frame", image: "", width: 100, height: 100 }) }));
const other = (word: object) => act(async () => page.words.forEach((fn) => fn({ data: { from: "float", ...word } })));

describe("a card in a small chat, which has no app around it", () => {
  const app = { compact: true, openRoute: vi.fn(), call: vi.fn() };
  beforeEach(async () => {
    app.openRoute.mockClear();
    app.call.mockClear();
    page.now.window.wispDesktop.chatWindow = app;
    useStore.setState({ channels: [{ id: "dm", kind: "dm", name: "me:scout" }] as never, computers: [desk({ kind: "vm" }), desk({ id: "mini", name: "Mini", activity: null })] });
    await show(<div>{cards(1)}</div>);
  });

  it("opens the full view, its files and where the agent went in the main window", async () => {
    await press(body.querySelector(".cc-open")!);
    await press(button("Full screen"));
    expect(app.openRoute.mock.calls).toEqual([["#/computers/desk/full/scout"], ["#/computers/desk/full/scout"]]);
    await press(button("Files"));
    expect(app.openRoute).toHaveBeenLastCalledWith("#/computers/desk/full/scout/files");
    await act(async () => useStore.setState({ computers: [desk({ activity: null }), desk({ id: "mini", name: "Mini" })] }));
    await press(button("Show it"));
    expect(app.openRoute).toHaveBeenLastCalledWith("#/computers/mini/full/scout");
    // nothing is opened where nothing would show it
    expect(useFullView.getState().open).toBeNull();
  });

  it("calls in the main window, which holds the microphone, and never says it's on a call that isn't", async () => {
    await press(button("Call Scout"));
    expect(app.call).toHaveBeenCalledExactlyOnceWith("dm");
    expect(useLive.getState().call).toBeNull();
    expect(body.textContent).not.toContain("On a call");
  });
});

describe("the live picture", () => {
  it("isn't on a card because you took control somewhere else: in the floating window, or out of view", async () => {
    await show(<div>{cards(2)}</div>);
    await act(async () => see(true));
    expect(body.querySelectorAll(".cc-live")).toHaveLength(1);
    await other({ say: "here", shows: ["desk"], controls: ["desk"] });
    await act(async () => useStore.setState({ computers: [desk({ controller: mine })] }));
    expect(body.querySelectorAll(".cc-live")).toHaveLength(0);
    // its still opens the full view, as any still does
    expect(body.querySelectorAll(".cc-open")).toHaveLength(2);
    // the floating window closed: the newest in view has it, and none does once they're scrolled away
    await other({ say: "gone" });
    expect(body.querySelectorAll(".cc-live")).toHaveLength(1);
    expect(body.querySelectorAll(".cc-open")).toHaveLength(1);
    await act(async () => see(false));
    expect(body.querySelectorAll(".cc-live")).toHaveLength(0);
  });

  it("stops when nobody can see its window for a while, and is back with it", async () => {
    vi.useFakeTimers();
    await show(<ComputerFull computer={useStore.getState().computers[0]} agent={useStore.getState().agents[0]} onClose={() => {}} />);
    expect(streams).toBe(1);
    await act(async () => page.shown(false));
    await act(async () => vi.advanceTimersByTime(UNSEEN - 100));
    expect(streams).toBe(1);
    await act(async () => vi.advanceTimersByTime(100));
    expect(streams).toBe(0);
    await act(async () => page.shown(true));
    expect(streams).toBe(1);
  });

  it("stops once its window is put away, even while you have control: the server keeps control for an open picture", async () => {
    vi.useFakeTimers();
    useStore.setState({ computers: [desk({ controller: mine })] });
    await show(<ComputerFull computer={useStore.getState().computers[0]} agent={useStore.getState().agents[0]} onClose={() => {}} />);
    await act(async () => page.shown(false));
    // before control is let go (control.ts, after UNSEEN)
    await act(async () => vi.advanceTimersByTime(UNSEEN - 1000));
    expect(streams).toBe(0);
    await act(async () => page.shown(true));
    expect(streams).toBe(1);
  });

  it("stays while you point, for five minutes: what you picked goes with it", async () => {
    vi.useFakeTimers();
    await show(<div>{cards(1)}</div>);
    await act(async () => see(true));
    await frame();
    await press(button("Point at something"));
    const layer = body.querySelector(".pointing");
    expect(layer).not.toBeNull();
    await act(async () => page.shown(false));
    await act(async () => vi.advanceTimersByTime(5 * 60_000 - 100));
    // the same layer, so the same picks
    expect(body.querySelector(".pointing") === layer).toBe(true);
    expect(streams).toBe(1);
    // nobody came back: it can still turn itself off
    await act(async () => vi.advanceTimersByTime(100));
    expect(streams).toBe(0);
  });

  it("that can't come when Point asks for it says why, in the computer's own words", async () => {
    useStore.setState({ computers: [desk({ activity: null })] });
    page.refuse = "Desk runs on Rosa's laptop, which is Rosa's.";
    await show(<div>{cards(1)}</div>);
    await act(async () => see(true));
    await press(button("Point at something"));
    expect(body.querySelector("[role=alert]")!.textContent).toBe("Couldn't show its screen. Desk runs on Rosa's laptop, which is Rosa's.");
    // it comes on the next try: the line isn't so any more
    page.refuse = null;
    await press(button("Point at something"));
    await frame();
    expect(button("Point at something").getAttribute("aria-pressed")).toBe("true");
    expect(body.querySelector("[role=alert]")?.textContent ?? null).toBeNull();
  });
});

describe("a file on its way", () => {
  /** drop report.pdf on the screen; answers how it ends */
  async function dropped() {
    let end!: { ok(): void; bad(why: string): void };
    page.file = new Promise((ok, bad) => (end = { ok: () => ok({ path: "~/Desktop/report.pdf" }), bad: (why) => bad(new Error(why)) }));
    page.file.catch(() => {});
    await show(<ComputerFull computer={useStore.getState().computers[0]} agent={useStore.getState().agents[0]} onClose={() => {}} />);
    await act(async () => void body.querySelector(".cv-fit")!.querySelector("div")!.fire("drop", { dataTransfer: { types: ["Files"], files: [{ name: "report.pdf", size: 5 }] } }));
    return end;
  }

  it("is said for as long as it takes, then that it's there, for a moment", async () => {
    vi.useFakeTimers();
    const end = await dropped();
    await act(async () => vi.advanceTimersByTime(60_000));
    expect(body.querySelector(".cv-note")!.textContent).toBe("Sending report.pdf…");
    await act(async () => end.ok());
    expect(body.querySelector(".cv-note")!.textContent).toBe("Sent report.pdf to its Desktop");
    await act(async () => vi.advanceTimersByTime(3000));
    expect(body.querySelector(".cv-note")).toBeNull();
  });

  it("that fails after its view was closed is still said", async () => {
    const end = await dropped();
    await show(null);
    await act(async () => end.bad("the device disconnected"));
    expect(useLiveNote.getState().text).toBe("report.pdf didn't get to Desk. the device disconnected");
  });
});

describe("the keyboard in the full view", () => {
  const screen = () => body.querySelector(".cv-fit")!.querySelectorAll("div").find((el) => el.getAttribute("tabindex") === "0")!;
  const open = async () => {
    useStore.setState({ computers: [desk({ kind: "window", controller: mine })] });
    await show(<ComputerFull computer={useStore.getState().computers[0]} agent={useStore.getState().agents[0]} onClose={() => {}} />);
    screen().focus();
  };

  it("stays on an agent's window when Tab is pressed there: it's for the page being signed in to", async () => {
    await open();
    const at = screen();
    await act(async () => void at.fire("keydown", { key: "Tab" }));
    expect(doc.activeElement === at).toBe(true);
  });

  it("reaches nothing of Bubble AI's while it's on the screen", async () => {
    await open();
    const heard = vi.fn();
    page.now.window.addEventListener("keydown", heard);
    await act(async () => void screen().fire("keydown", { key: "f", ctrlKey: true }));
    expect(heard).not.toHaveBeenCalled();
  });

  it("goes round the view's own buttons, from the last to the first", async () => {
    useStore.setState({ computers: [desk({ kind: "window" })] });
    await show(<ComputerFull computer={useStore.getState().computers[0]} agent={useStore.getState().agents[0]} onClose={() => {}} />);
    const buttons = body.querySelectorAll("button:not(:disabled)");
    buttons.at(-1)!.focus();
    await act(async () => void buttons.at(-1)!.fire("keydown", { key: "Tab" }));
    expect(doc.activeElement === buttons[0]).toBe(true);
  });
});
