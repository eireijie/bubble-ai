/** Marks in a real view, and the bar's two new buttons: the real react-dom over a page that's just enough for it (testDom.ts). */
import { act, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComputerMarks } from "@bubble-ai/core";
import type { ComputerInfo } from "../store.ts";
import { fakePage, type PageElement } from "../views/testDom.ts";

/** `hub`: what it says is drawn on each screen, by the agent asked for */
const page = vi.hoisted(() => ({ now: null as any, hub: {} as Record<string, unknown> }));
vi.mock("../api.ts", () => ({ api: vi.fn(async (_m: string, path: string) => (path.endsWith("/view") ? { transport: "frames", url: "/screen", direct: false } : path.includes("/marks") ? { marks: page.hub[path.split("agent=")[1]] ?? null } : {})), uploadFile: vi.fn(), getToken: () => "token", observeEvents: () => () => {}, ApiError: class extends Error {} }));
vi.mock("../theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false, useAppearance: () => ({ resolvedMode: "dark" }), subscribeAppearance: () => () => {} }));
vi.mock("../components/ui.tsx", async () => ({ cx: (...a: unknown[]) => a.filter(Boolean).join(" "), agentColor: () => "#44aa88", AgentAvatar: () => null, Menu: ({ items, trigger }: any) => <>{trigger(false, () => {})}{items.filter((i: any) => i !== "divider").map((i: any) => <button key={i.label} data-menu onClick={i.onSelect}>{i.label}</button>)}</>, Button: "button", Input: "input", Textarea: "textarea" }));
vi.mock("../components/Bubble.tsx", () => ({ Bubble: () => null }));

page.now = fakePage();
const { createRoot } = await import("react-dom/client");
const { api } = await import("../api.ts");
const { useStore } = await import("../store.ts");
const { LiveScreen } = await import("../components/Screen.tsx");
const { ComputerMini } = await import("../views/ComputerMini.tsx");
const { ComputerBar, ViewerMenu } = await import("./ComputerBar.tsx");
const { useViewer } = await import("./useViewer.tsx");
const { MarksLayer } = await import("./MarksLayer.tsx");
const { bases, marksHeard, screenKey, useMarks } = await import("./marks.ts");

const desk = (more: object = {}) => ({ id: "desk", name: "Desk", kind: "vm", transport: "frames", config: {}, agents: ["scout", "pip"], screens: ["scout", "pip"], online: true, paused: false, controller: null, status: "ready", help: null, activity: { agentId: "scout", text: "Checking prices", at: new Date().toISOString() }, ...more }) as unknown as ComputerInfo;
let ids = 0;
const set = (computerId: string, screen: string | null, labels: string[] = ["Total"]): ComputerMarks => ({ id: `set-${++ids}`, computerId, screen, agentId: screen ?? "scout", marks: labels.map((label, i) => ({ id: `m${i + 1}`, kind: "box", at: { x: 0.1 + i * 0.4, y: 0.25, width: 0.15, height: 0.1 }, label })) });
const heard = (marks: ComputerMarks) => act(async () => marksHeard({ computerId: marks.computerId, screen: marks.screen, marks }));

const initial = useStore.getState();
let root: ReturnType<typeof createRoot>;
let body: PageElement;
let see: (yes: boolean) => void;
let sockets: any[];

beforeEach(() => {
  ({ body, see } = page.now = fakePage());
  page.hub = {};
  sockets = [];
  vi.stubGlobal("WebSocket", class { readyState = 1; constructor() { sockets.push(this); } send() {} close() {} });
  vi.stubGlobal("HTMLCanvasElement", class {});
  vi.mocked(api).mockClear();
  useMarks.setState({ sets: {} });
  bases.clear();
  const at = page.now.document.createElement("div");
  body.appendChild(at);
  root = createRoot(at as never);
  useStore.setState({ connected: true, me: { user: { id: "me" }, role: "owner" } as never, agents: [{ id: "scout", name: "Scout", handle: "scout", status: "busy", computerId: "desk", settings: {} }] as never, computers: [desk()] });
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  useStore.setState(initial, true);
  vi.unstubAllGlobals();
});
const show = (node: ReactNode) => act(async () => root.render(node));
const frame = () => act(async () => sockets.at(-1).onmessage({ data: JSON.stringify({ type: "frame", image: "", width: 1280, height: 800 }) }));
const button = (name: string) => body.querySelectorAll("button").find((b) => b.getAttribute("aria-label") === name || b.textContent === name);
const press = (el: PageElement) => act(async () => void el.fire("click"));
const status = () => body.querySelector(".cm")?.querySelector("[role=status]")?.textContent ?? null;
const gets = () => vi.mocked(api).mock.calls.filter(([m, path]) => m === "GET" && (path as string).includes("/marks"));
const posts = () => vi.mocked(api).mock.calls.filter(([m, path]) => m === "POST" && (path as string).endsWith("/marks/clear"));

describe("a live view", () => {
  const view = (agentId: string) => <LiveScreen computer={desk()} agentId={agentId} control={false} />;

  it("asks what's drawn once its picture is up, and again after losing the hub", async () => {
    await show(view("scout"));
    expect(gets()).toHaveLength(0);
    await frame();
    await frame();
    expect(gets()).toEqual([["GET", "/api/computers/desk/marks?agent=scout"]]);
    await act(async () => useStore.setState({ connected: false }));
    await act(async () => useStore.setState({ connected: true }));
    expect(gets()).toHaveLength(2);
  });

  it("never draws another screen's marks, not even before the new screen's picture is in", async () => {
    page.hub.scout = set("desk", "scout", ["Scout's total"]);
    await show(view("scout"));
    await frame();
    const pips = set("desk", "pip", ["Pip's total"]);
    page.hub.pip = pips;
    await heard(pips);
    await heard(set("mini", "scout", ["Mini's total"]));
    expect(status()).toBe("Scout's total");
    await show(view("pip"));
    // the picture on the page is still Scout's
    expect(body.querySelector(".cm")).toBeNull();
    await frame();
    expect(status()).toBe("Pip's total");
  });

  it("hears them from the hub through the store", async () => {
    await show(view("scout"));
    await frame();
    const marks = set("desk", "scout", ["From the hub"]);
    await act(async () => useStore.getState().handle({ type: "computer_marks", computerId: "desk", screen: "scout", marks }, false));
    expect(status()).toBe("From the hub");
  });
});

describe("the marks over a picture", () => {
  /** the agent's screen, as greys by place; a test changes it */
  let screen: (x: number, y: number) => number;
  const stripes = (x: number, y: number) => ((Math.floor(x / 9) * 7 + Math.floor(y / 13) * 5) % 4 === 0 ? 40 : 245);
  /** the resolution the picture comes at */
  let wide: number;
  const picture = () => ({ el: { naturalWidth: wide, naturalHeight: (wide * 5) / 8, complete: true } as never, box: { left: 0, top: 0, width: 640, height: 400 }, size: { width: 1280, height: 800 } });

  beforeEach(() => {
    vi.useFakeTimers();
    screen = stripes;
    wide = 1280;
    const document = page.now.document, make = document.createElement;
    document.createElement = (tag: string) => {
      if (tag !== "canvas") return make(tag);
      let from = [0, 0, 1, 1];
      return {
        width: 0,
        height: 0,
        getContext: () => ({
          // the source's pixels, back to the screen's
          drawImage: (_: unknown, x: number, y: number, w: number, h: number) => (from = [x, y, w, h].map((v) => (v * 1280) / wide)),
          getImageData: (_x: number, _y: number, w: number, h: number) => {
            const data = new Uint8ClampedArray(w * h * 4);
            for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
              const g = screen(from[0] + ((i + 0.5) / w) * from[2], from[1] + ((j + 0.5) / h) * from[3]);
              data.set([g, g, g, 255], (j * w + i) * 4);
            }
            return { data };
          },
          measureText: (t: string) => ({ width: t.length * 7 }),
        }),
      };
    };
    vi.stubGlobal("getComputedStyle", () => ({ fontFamily: "sans-serif" }));
  });

  const layer = async (hidden = false) => {
    await show(<MarksLayer computerId="desk" screen="scout" picture={picture} hidden={hidden} />);
    const el = body.querySelector(".cm")!;
    Object.assign(el, { offsetWidth: 640, offsetHeight: 400 });
    await act(async () => void page.now.window.fire("resize"));
    return el;
  };
  const looks = (n: number) => act(async () => vi.advanceTimersByTime(400 * n));
  const left = () => useMarks.getState().sets[screenKey("desk", "scout")]?.marks.map((m) => m.id);
  /** inside the first mark's place (0.1…0.25 across, 0.25…0.35 down) */
  const inFirst = (x: number, y: number) => x >= 128 && x < 320 && y >= 200 && y < 280;

  it("are drawn round their things, in the view, with their words", async () => {
    await heard(set("desk", "scout", ["First", "Second"]));
    const el = await layer();
    const rings = el.querySelectorAll(".cm-ring");
    expect(rings.map((r) => r.style.left)).toEqual(["56.5px", "312.5px"]);
    expect(el.querySelectorAll(".cm-ptr")).toHaveLength(1);
    expect(el.textContent).toContain("First");
    expect(el.textContent).toContain("Second");
  });

  it("go when what's under them changes, one time told, and stay when something else does", async () => {
    await heard(set("desk", "scout", ["First", "Second"]));
    await layer();
    await looks(3);
    // something else on the screen changes: a whole band below both
    screen = (x, y) => (y >= 500 ? 20 : stripes(x, y));
    await looks(4);
    expect(left()).toEqual(["m1", "m2"]);
    screen = (x, y) => (inFirst(x, y) ? 30 : stripes(x, y));
    await looks(1);
    expect(left()).toEqual(["m1", "m2"]);
    await looks(3);
    expect(left()).toEqual(["m2"]);
    expect(posts()).toEqual([["POST", "/api/computers/desk/marks/clear", { set: expect.any(String), marks: ["m1"], agent: "scout" }]]);
  });

  it("stay when the picture only comes at another resolution, and are still watched at it", async () => {
    await heard(set("desk", "scout", ["First"]));
    await layer();
    await looks(3);
    // resampled, everything in it is a little different
    wide = 640;
    screen = (x, y) => stripes(x + 4, y + 4);
    await looks(5);
    expect(left()).toEqual(["m1"]);
    screen = () => 30;
    await looks(3);
    expect(left()).toBeUndefined();
  });

  it("are watched while you point, and not drawn", async () => {
    await heard(set("desk", "scout", ["First"]));
    const el = await layer(true);
    expect(el.querySelectorAll(".cm-ring")).toHaveLength(0);
    await looks(3);
    screen = () => 30;
    await looks(3);
    expect(left()).toBeUndefined();
  });

  it("aren't looked at while the page can't be seen", async () => {
    await heard(set("desk", "scout", ["First"]));
    await layer();
    await looks(3);
    page.now.document.visibilityState = "hidden";
    screen = () => 30;
    await looks(5);
    expect(left()).toEqual(["m1"]);
  });
});

describe("the bar", () => {
  const viewer = (more: object = {}) => ({ where: "chat", computer: desk(), screenOf: "scout", whose: "Scout's screen", state: { shows: true }, picture: "live", pointing: false, drawing: false, point: vi.fn(), prefer: vi.fn(), control: { mine: false, can: true, by: null, busy: false, take: vi.fn() }, words: { title: "t", sub: "s" }, rows: [], wake: null, moved: null, ...more }) as never;
  const inMenu = (name: string) => !!body.querySelectorAll("button[data-menu]").find((b) => b.textContent === name);

  it("has Clear marks only while this view's picture has marks, and takes the set it shows", async () => {
    await show(<ComputerBar viewer={viewer()} />);
    expect(button("Clear marks")).toBeUndefined();
    await heard(set("desk", "pip"));
    expect(button("Clear marks")).toBeUndefined();
    const marks = set("desk", "scout");
    await heard(marks);
    await press(button("Clear marks")!);
    expect(posts()).toEqual([["POST", "/api/computers/desk/marks/clear", { set: marks.id, agent: "scout" }]]);
    expect(button("Clear marks")).toBeUndefined();
    await heard(set("desk", "scout"));
    await show(<ComputerBar viewer={viewer({ picture: "connecting" })} />);
    expect(button("Clear marks")).toBeUndefined();
  });

  it("draws with Draw on it, pressed only then, and Point points again", async () => {
    const v = viewer({ pointing: true, drawing: true }) as any;
    await show(<ComputerBar viewer={v} />);
    expect(button("Draw on it")!.getAttribute("aria-pressed")).toBe("true");
    expect(button("Point at something")!.getAttribute("aria-pressed")).toBe("false");
    await press(button("Point at something")!);
    expect(v.point).toHaveBeenLastCalledWith(true, false);
    await press(button("Draw on it")!);
    expect(v.point).toHaveBeenLastCalledWith(false, true);
  });

  it("puts both in More when tight, and in the floating window, whose bar is too small", async () => {
    await heard(set("desk", "scout"));
    for (const bar of [<ComputerBar viewer={viewer()} few />, <ComputerBar viewer={viewer({ where: "float" })} size="small" />]) {
      await show(bar);
      expect([inMenu("Draw on it"), inMenu("Clear marks")]).toEqual([true, true]);
      expect([button("Draw on it")!.hasAttribute("data-menu"), button("Clear marks")!.hasAttribute("data-menu")]).toEqual([true, true]);
    }
  });

  it("has both in the floating window's More over the picture, where its bar has none", async () => {
    let v!: ReturnType<typeof useViewer>;
    function Float() {
      v = useViewer({ computer: useStore((s) => s.computers[0]), agent: useStore((s) => s.agents[0]), where: "float" });
      return <ViewerMenu viewer={v} />;
    }
    await show(<Float />);
    expect(inMenu("Draw on it")).toBe(false);
    await act(async () => v.onPicture("live"));
    expect([inMenu("Draw on it"), inMenu("Clear marks")]).toEqual([true, false]);
    const marks = set("desk", "scout");
    await heard(marks);
    await press(button("Draw on it")!);
    expect([v.pointing, v.drawing]).toEqual([true, true]);
    await press(button("Draw on it")!);
    expect(v.pointing).toBe(false);
    await press(button("Clear marks")!);
    expect(posts()).toEqual([["POST", "/api/computers/desk/marks/clear", { set: marks.id, agent: "scout" }]]);
    expect(inMenu("Clear marks")).toBe(false);
  });

  it("offers no drawing where there's no screen, or in More before the picture is live", async () => {
    await show(<ComputerBar viewer={viewer({ state: { shows: false, text: "Off" }, picture: "connecting" })} />);
    expect(button("Draw on it")).toBeUndefined();
    await show(<ComputerBar viewer={viewer({ picture: "connecting" })} few />);
    expect(button("Draw on it")).toBeUndefined();
  });

  it("on a still in a chat, brings the picture up and starts drawing once it's there", async () => {
    useStore.setState({ computers: [desk({ activity: null, screens: undefined })] });
    const Card = () => <ComputerMini computer={useStore((s) => s.computers[0])} agentId="scout" />;
    await show(<Card />);
    await act(async () => see(true));
    expect(sockets).toHaveLength(0);
    await press(button("Draw on it")!);
    await frame();
    expect(body.querySelector(".pointing")!.getAttribute("data-drawing")).toBe("true");
    expect(body.querySelector(".pointing")!.textContent).toContain("Circle or underline something");
    expect(button("Draw on it")!.getAttribute("aria-pressed")).toBe("true");
  });
});
