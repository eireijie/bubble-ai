import { afterEach, describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({ setters: [] as ReturnType<typeof vi.fn>[], effects: [] as (() => (() => void) | void)[],
  setMode: vi.fn(), setTheme: vi.fn(), setTextSize: vi.fn(), setReduceMotion: vi.fn(),
}));
vi.mock("react", async (original) => ({ ...await original<typeof import("react")>(),
  useEffect: (fn: () => (() => void) | void) => { fixture.effects.push(fn); },
  useState: (value: any) => { const set = vi.fn(); fixture.setters.push(set); return [typeof value === "function" ? value() : value, set]; },
  useRef: (value: any) => ({ current: value }),
}));
vi.mock("../store.ts", () => ({ useStore: (select: (s: any) => any) => select({ agents: [], approvals: {}, computers: [], connected: false }) }));
vi.mock("../api.ts", () => ({ getToken: () => null }));
vi.mock("../theme.ts", () => ({ useMotionReduced: () => false, THEMES: [{ id: "mono" }, { id: "iris" }],
  setMode: fixture.setMode, setTheme: fixture.setTheme, setTextSize: fixture.setTextSize, setReduceMotion: fixture.setReduceMotion,
}));
vi.mock("../components/Ghost.tsx", () => ({ Ghost: () => null }));
vi.mock("../components/ui.tsx", () => ({ agentVar: () => ({}) }));
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); fixture.effects.length = 0; fixture.setters.length = 0; });

describe("open buddy appearance", () => {
  it("applies later appearance changes and clears them when storage is cleared", async () => {
    const window = new EventTarget();
    const values = new Map([["wisp.mode", "dark"], ["wisp.theme", "iris"], ["wisp.textSize", "large"], ["wisp.motion", "reduce"]]);
    vi.stubGlobal("window", window);
    vi.stubGlobal("localStorage", { getItem: (key: string) => values.get(key) ?? null });
    vi.stubGlobal("document", { documentElement: { classList: { add: vi.fn(), remove: vi.fn() } } });
    const { BuddyView } = await import("./BuddyView.tsx");
    BuddyView();
    const dispose = fixture.effects[0]();
    const storage = (key: string | null) => window.dispatchEvent(Object.assign(new Event("storage"), { key }));
    try {
      for (const key of values.keys()) storage(key);
      expect(fixture.setMode).toHaveBeenLastCalledWith("dark");
      expect(fixture.setTheme).toHaveBeenLastCalledWith("iris");
      expect(fixture.setTextSize).toHaveBeenLastCalledWith("large");
      expect(fixture.setReduceMotion).toHaveBeenLastCalledWith(true);
      values.clear();
      storage(null);
      expect(fixture.setMode).toHaveBeenLastCalledWith("system");
      expect(fixture.setTheme).toHaveBeenLastCalledWith("mono");
      expect(fixture.setTextSize).toHaveBeenLastCalledWith("default");
      expect(fixture.setReduceMotion).toHaveBeenLastCalledWith(false);
    } finally { dispose?.(); }
    vi.clearAllMocks();
    storage("wisp.theme");
    expect(fixture.setTheme).not.toHaveBeenCalled();
  });
});

describe("checking a drop before reading it", () => {
  const f = (size: number, name = "f") => ({ name, size });
  const MB = 1024 * 1024;

  it("takes files within the limits and skips empty ones", async () => {
    const { checkDrop } = await import("./BuddyView.tsx");
    const files = [f(10), f(0), f(100 * MB)];
    expect(checkDrop(files)).toEqual({ ok: true, files: [files[0], files[2]] });
  });
  it("refuses more than 20 files", async () => {
    const { checkDrop } = await import("./BuddyView.tsx");
    expect(checkDrop(Array.from({ length: 21 }, () => f(1)))).toEqual({ ok: false, reason: "Up to 20 files at a time." });
    expect(checkDrop(Array.from({ length: 20 }, () => f(1))).ok).toBe(true);
  });
  it("refuses a file over 100 MB", async () => {
    const { checkDrop } = await import("./BuddyView.tsx");
    expect(checkDrop([f(1), f(100 * MB + 1)])).toEqual({ ok: false, reason: "Files can be up to 100 MB each." });
  });
  it("refuses more than 200 MB in all", async () => {
    const { checkDrop } = await import("./BuddyView.tsx");
    expect(checkDrop([f(80 * MB), f(80 * MB), f(80 * MB)])).toEqual({ ok: false, reason: "That's too much to drop at once — up to 200 MB in all." });
    expect(checkDrop([f(100 * MB), f(100 * MB)]).ok).toBe(true);
  });
  it("says so when nothing but empty files came", async () => {
    const { checkDrop } = await import("./BuddyView.tsx");
    expect(checkDrop([f(0)])).toEqual({ ok: false, reason: "Those files are empty." });
  });

  it("reads nothing from an oversized drop and tells you on the bubble", async () => {
    vi.resetModules();
    const drop = vi.fn();
    vi.stubGlobal("window", Object.assign(new EventTarget(), { wispDesktop: { buddy: { drop } } }));
    const { BuddyView } = await import("./BuddyView.tsx");
    const tree: any = BuddyView();
    const arrayBuffer = vi.fn(async () => new ArrayBuffer(1));
    const big = () => ({ name: "big", size: 80 * 1024 * 1024, type: "", arrayBuffer });
    await tree.props.onDrop({ preventDefault: vi.fn(), dataTransfer: { files: [big(), big(), big()] } });
    expect(arrayBuffer).not.toHaveBeenCalled();
    expect(drop).not.toHaveBeenCalled();
    const setNotice = fixture.setters[1];
    expect(setNotice).toHaveBeenCalledWith(expect.objectContaining({ text: "That's too much to drop at once — up to 200 MB in all.", plain: true }));
  });

  it("sends a drop within the limits", async () => {
    vi.resetModules();
    const drop = vi.fn();
    vi.stubGlobal("window", Object.assign(new EventTarget(), { wispDesktop: { buddy: { drop } } }));
    const { BuddyView } = await import("./BuddyView.tsx");
    const tree: any = BuddyView();
    const file = { name: "a.txt", size: 3, type: "text/plain", arrayBuffer: async () => new ArrayBuffer(3) };
    tree.props.onDrop({ preventDefault: vi.fn(), dataTransfer: { files: [file] } });
    await new Promise((r) => setTimeout(r, 0));
    expect(drop).toHaveBeenCalledWith([{ name: "a.txt", type: "text/plain", bytes: expect.any(ArrayBuffer) }]);
  });
});
