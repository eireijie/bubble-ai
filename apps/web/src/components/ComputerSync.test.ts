import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api.ts";
import type { ComputerInfo } from "../store.ts";
import { elements, find, mount, words } from "../views/testHooks.ts";
import { ClipboardPanel, saveScreenshot, useClipboardSync } from "./ComputerSync.tsx";

// On the shared computer each agent has a screen, and a clipboard, of its own: all of it goes to the one shown.
vi.mock("react", async (original) => (await import("../views/testHooks.ts")).hookMocks(await original()));
vi.mock("../theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false, useAppearance: () => ({ resolvedMode: "light" }) }));
vi.mock("../api.ts", () => ({ api: vi.fn(), getToken: () => "token", ApiError: class extends Error {} }));
vi.mock("../clipboard.ts", () => ({ readText: vi.fn(async () => "copied here"), copyText: vi.fn(async () => {}) }));
vi.mock("../save.ts", () => ({ saveBlob: vi.fn() }));

const computer = { id: "desk", name: "Desk", kind: "vm" } as ComputerInfo;
const calls = () => vi.mocked(api).mock.calls.map(([method, path, body]) => [method, path, body]);
const act = (body: object) => ["POST", "/api/computers/desk/act", body];

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("document", new EventTarget());
  vi.mocked(api).mockReset().mockImplementation(async (_m, path, body: any) => (path.endsWith("/clipboard") || body?.action.action === "clipboard_get" ? { text: "from there" } : {}));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function shortcut(key: "c" | "v", screenOf?: string) {
  const sync = mount(() => useClipboardSync(computer, true, "linux", screenOf)).tree;
  sync.onKeyDownCapture({ key, ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, stopPropagation() {}, preventDefault() {} });
  await vi.advanceTimersByTimeAsync(1000);
}

describe("copy and paste while in control", () => {
  it("pastes on the screen shown, through its own clipboard", async () => {
    await shortcut("v", "atlas");
    expect(calls()).toEqual([act({ action: { action: "clipboard_set", text: "copied here" }, agent: "atlas" }), act({ action: { action: "key", keys: "ctrl+v" }, agent: "atlas" })]);
  });

  it("copies from that screen too", async () => {
    await shortcut("c", "atlas");
    expect(calls()).toEqual([act({ action: { action: "key", keys: "ctrl+c" }, agent: "atlas" }), act({ action: { action: "clipboard_get" }, agent: "atlas" })]);
  });

  it("names no screen on the shared one, or where there's only one", async () => {
    await shortcut("v");
    expect(calls()).toEqual([["PUT", "/api/computers/desk/clipboard", { text: "copied here" }], act({ action: { action: "key", keys: "ctrl+v" } })]);
  });

  it("reads and sends from the panel on the screen shown", async () => {
    const panel = mount(() => ClipboardPanel({ computer, mine: true, platform: "linux", onClose: () => {}, screenOf: "atlas" }));
    await vi.advanceTimersByTimeAsync(0);
    expect(calls()).toEqual([act({ action: { action: "clipboard_get" }, agent: "atlas" })]);
    vi.mocked(api).mockClear();
    find(panel.tree, (el) => el.props.placeholder === "Paste text or a link here")!.props.onChange({ target: { value: "https://shop.example" } });
    panel.render();
    const button = (label: string) => elements(panel.tree).find((el) => el.props.onClick && words(el).trim() === label)!;
    await button("Send").props.onClick();
    await button("Open there").props.onClick();
    expect(calls()).toEqual([
      act({ action: { action: "clipboard_set", text: "https://shop.example" }, agent: "atlas" }),
      act({ action: { action: "key", keys: "ctrl+v" }, agent: "atlas" }),
      act({ action: { action: "open", target: "https://shop.example" }, agent: "atlas" }),
    ]);
  });
});

it("saves a picture of the screen shown", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, blob: async () => new Blob() })));
  await saveScreenshot(computer, "atlas");
  await saveScreenshot(computer);
  expect(vi.mocked(fetch).mock.calls.map(([url]) => url)).toEqual(["/api/computers/desk/screen?maxAge=1000&agent=atlas", "/api/computers/desk/screen?maxAge=1000"]);
});
