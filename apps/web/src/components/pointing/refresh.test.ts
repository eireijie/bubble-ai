import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Inspected, PageElement, ScreenPick } from "@bubble-ai/core";
import { api } from "../../api.ts";
import { useStore, type ComputerInfo } from "../../store.ts";
import { canRefresh, refreshPick } from "../composer/pickStore.ts";
import type { DraftPick } from "../composer/pickText.ts";
import { canRefreshComputer, refreshComputerPick } from "./refresh.ts";

vi.mock("../../api.ts", () => ({ api: vi.fn(), uploadFile: vi.fn(), fileUrl: vi.fn(), getToken: () => "token", ApiError: class extends Error {} }));
vi.mock("./snapshot.ts", () => ({ snapshotOf: () => ({ cut: (r: unknown, _longest: number, hide: unknown[] = []) => new TextEncoder().encode(JSON.stringify({ r, hide })) }) }));
vi.mock("../../store.ts", () => {
  const state = { computers: [] as unknown[] };
  return { useStore: { getState: () => state, setState: (s: object) => Object.assign(state, s) } };
});

const computer = (more: object = {}) => ({ id: "desk", name: "Desk", kind: "vm", online: true, paused: false, status: "ready", config: {}, agents: ["scout"], screens: ["scout"], ...more }) as unknown as ComputerInfo;
const sheet = { id: 7, title: "Prices", app: "Numbers", rect: { x: 100, y: 50, width: 800, height: 600 } };
const button: PageElement = { url: "", app: "Numbers", role: "button", name: "Export", rect: { x: 300, y: 200, width: 100, height: 40 } };
const was = (over: Partial<ScreenPick> = {}): ScreenPick => ({ id: "pick-1", n: 3, name: "My button", kind: "element", on: { kind: "computer", computerId: "desk", device: "Desk", agentId: "scout" }, element: { role: "button", name: "Export", path: [], can: [] }, rect: { x: 100, y: 100, width: 100, height: 40 }, part: { x: 100 / 1280, y: 100 / 800, width: 100 / 1280, height: 40 / 800 }, sure: 1, at: "2026-12-28T00:00:00.000Z", ...over });
const cut = (bytes?: Uint8Array) => bytes && (JSON.parse(new TextDecoder().decode(bytes)) as { r: { x: number; y: number }; hide: unknown[] });

/** What the computer answers to each look. */
let answer: (question: { up?: number; rect?: unknown; window?: number; x: number; y: number }) => Inspected;
const fetched = vi.fn();
const asked = () => vi.mocked(api).mock.calls.map(([, path, body]) => ({ path, ...(body as { agent?: string; action: Record<string, unknown> }) }));

/** Without the second it waits for a newer picture. */
const quick = async <T>(work: Promise<T>) => (await vi.runAllTimersAsync(), work);
const refresh = (p: ScreenPick) => quick(refreshComputerPick(p));
const through = (...a: Parameters<typeof refreshPick>) => quick(refreshPick(...a));

beforeEach(() => {
  vi.useFakeTimers();
  useStore.setState({ computers: [computer()] });
  answer = (q) => ({ element: q.rect ? null : button, window: sheet, secrets: [], things: [] });
  vi.mocked(api).mockReset().mockImplementation(async (_m: string, _p: string, body?: unknown) => answer((body as { action: never }).action) as never);
  fetched.mockReset().mockResolvedValue({ ok: true, headers: new Headers({ "x-frame-width": "1280", "x-frame-height": "800" }), blob: async () => new Blob() });
  vi.stubGlobal("fetch", fetched);
  vi.stubGlobal("createImageBitmap", async () => ({ width: 1280, height: 800, close: () => {} }));
});
afterEach(() => (vi.useRealTimers(), vi.unstubAllGlobals()));

describe("refreshing a pick from an agent's computer", () => {
  it("pictures that computer's own screen and finds the thing where it is now, keeping number and name", async () => {
    const now = (await refresh(was()))!;
    expect(fetched).toHaveBeenCalledWith("/api/computers/desk/screen?maxAge=1000&agent=scout", { headers: { authorization: "Bearer token" } });
    expect(asked().every((a) => a.path === "/api/computers/desk/act" && a.agent === "scout")).toBe(true);
    expect(now.pick).toMatchObject({ id: "pick-1", n: 3, name: "My button", kind: "element", rect: button.rect, app: { name: "Numbers" } });
    expect(cut(now.image)!.r).toEqual(button.rect);
  });

  it("goes out from its middle until it's the thing with that role and name", async () => {
    answer = (q) => (q.rect ? { element: null, secrets: [] } : { element: q.up === 2 ? button : { ...button, role: "text", name: `level ${q.up}` } });
    expect((await refresh(was()))!.pick.rect).toEqual(button.rect);
    expect(asked().flatMap((a) => (a.action.rect ? [] : [a.action.up]))).toEqual([0, 1, 2]);
  });

  it("is nothing when the thing isn't there any more", async () => {
    answer = () => ({ element: { ...button, name: "Something else" }, window: sheet });
    expect(await refresh(was())).toBeNull();
  });

  it("finds a window by its id, wherever it is, with its words now", async () => {
    const moved = { ...sheet, rect: { x: 300, y: 100, width: 500, height: 400 } };
    answer = () => ({ element: null, window: moved, text: "new words", secrets: [] });
    const now = (await refresh(was({ kind: "window", window: { title: "Prices", id: 7 }, element: undefined, text: "old" })))!;
    expect(now.pick).toMatchObject({ kind: "window", rect: moved.rect, text: "new words" });
    expect(asked()[0].action).toMatchObject({ window: 7 });
    answer = () => ({ element: null, window: null });
    expect(await refresh(was({ kind: "window", window: { title: "Prices", id: 7 }, element: undefined }))).toBeNull();
  });

  it("takes the same place again for a region and for the whole screen", async () => {
    answer = () => ({ element: null, window: sheet, text: "now", secrets: [] });
    expect((await refresh(was({ kind: "region", element: undefined, drawn: "circle" })))!.pick).toMatchObject({ kind: "region", drawn: "circle", rect: { x: 100, y: 100, width: 100, height: 40 }, text: "now" });
    expect((await refresh(was({ kind: "display", element: undefined, part: { x: 0, y: 0, width: 1, height: 1 } })))!.pick).toMatchObject({ kind: "display", rect: { x: 0, y: 0, width: 1280, height: 800 }, text: "now" });
  });

  it("blacks out a box that's private now, and gives nothing for a place that has become one", async () => {
    const box = { x: 100, y: 100, width: 100, height: 40 };
    answer = (q) => ({ element: q.rect ? null : button, window: sheet, secrets: [{ x: 320, y: 210, width: 40, height: 20 }] });
    const now = (await refresh(was()))!;
    expect(now.pick.hidden).toBe(true);
    for (const picture of [now.image, now.around]) expect(cut(picture)!.hide).toContainEqual({ x: 320, y: 210, width: 40, height: 20 });
    answer = () => ({ element: null, window: sheet, secrets: [box] });
    expect(await refresh(was({ kind: "region", element: undefined }))).toBeNull();
  });

  it("pictures the screen between two looks at what's private there, and not at all when that can't be told", async () => {
    // the box has gone by the second look, but the picture may still have it
    let looks = 0;
    const box = { x: 320, y: 210, width: 40, height: 20 };
    const order: string[] = [];
    answer = (q) => (order.push(q.rect ? "look" : "find"), { element: q.rect ? null : button, window: sheet, secrets: q.rect && !looks++ ? [box] : [] });
    fetched.mockImplementation(async () => (order.push("picture"), { ok: true, headers: new Headers({ "x-frame-width": "1280", "x-frame-height": "800" }), blob: async () => new Blob() }));
    expect(cut((await refresh(was()))!.image)!.hide).toEqual([box]);
    expect(order).toEqual(["picture", "find", "look", "picture", "look"]);
    // a picture from before is no use: the boxes are today's
    fetched.mockImplementation(async () => ({ ok: true, headers: new Headers({ "x-frame-width": "1280", "x-frame-height": "800", "x-frame-age": "60000" }), blob: async () => new Blob() }));
    expect(await refresh(was())).toBeNull();
    fetched.mockImplementation(async () => ({ ok: true, headers: new Headers({ "x-frame-width": "1280", "x-frame-height": "800", "x-frame-age": "900" }), blob: async () => new Blob() }));
    answer = (q) => ({ element: q.rect ? null : button, window: sheet, unsure: true });
    const now = (await refresh(was()))!;
    expect(now.pick.unchecked).toBe(true);
    expect(now).not.toHaveProperty("image");
  });

  it("works with an older computer for a thing and a region, not for a window", async () => {
    answer = () => ({ element: button });
    expect((await refresh(was()))!.pick.rect).toEqual(button.rect);
    expect((await refresh(was({ kind: "region", element: undefined })))!.pick).not.toHaveProperty("pictureOnly");
    expect(await refresh(was({ kind: "window", window: { title: "Prices", id: 7 }, element: undefined }))).toBeNull();
  });

  it("is only offered while that computer and that screen are on, and never starts one", async () => {
    expect(canRefreshComputer(was())).toBe(true);
    for (const off of [{ online: false }, { status: "stopped" }, { paused: true }, { screens: ["pip"] }, { screens: undefined }]) {
      useStore.setState({ computers: [computer(off)] });
      expect(canRefreshComputer(was()), JSON.stringify(off)).toBe(false);
      expect(await refresh(was())).toBeNull();
    }
    expect(fetched).not.toHaveBeenCalled();
    expect(api).not.toHaveBeenCalled();
  });

  it("goes through the message box's Refresh, keeping what the person changed and dropping what's no longer so", async () => {
    vi.stubGlobal("window", {});
    const draft = was({ hidden: true, text: "stale" }) as DraftPick;
    expect(canRefresh(draft)).toBe(true);
    expect(canRefresh({ ...draft, kind: "text" })).toBe(false);
    let picks = [{ ...draft, name: "Renamed", n: 5 }];
    let error: string | null | undefined;
    const edit = (change: (d: { picks?: DraftPick[] }) => { picks?: DraftPick[]; error?: string | null }) => {
      const next = change({ picks });
      picks = (next.picks as typeof picks) ?? picks;
      error = next.error;
    };
    await through(draft, edit as never);
    expect(picks[0]).toMatchObject({ name: "Renamed", n: 5, rect: button.rect });
    expect(picks[0].image).toBeDefined();
    expect(picks[0]).not.toHaveProperty("hidden");
    expect(picks[0]).not.toHaveProperty("text");
    answer = () => ({ element: null });
    await through(picks[0], edit as never);
    expect(error).toBe("Renamed isn't where it was. Point at it again.");
  });
});
