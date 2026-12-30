/** This computer's rows on Settings › Devices: the switches search offers are there and work, and they follow the app at once. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Fragment } from "react";
import type { DesktopSettingsState } from "../../desktop.ts";
import { ThisComputerRows } from "./thisComputer.tsx";

const h = vi.hoisted(() => ({ slots: [] as any[], i: 0, effects: [] as { n: number; fn: () => any }[], guest: false }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useContext: () => ({ page: "computers", guest: h.guest, features: {}, landed: null, target: null }),
  useState: (initial: any) => {
    const n = h.i++;
    h.slots[n] ??= { value: initial };
    return [h.slots[n].value, (next: any) => { h.slots[n].value = typeof next === "function" ? next(h.slots[n].value) : next; }];
  },
  useRef: (initial: any) => (h.slots[h.i++] ??= { current: initial }),
  useCallback: (fn: any) => fn,
  useEffect: (fn: () => any) => { h.effects.push({ n: h.i++, fn }); },
}));
vi.mock("../../theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false }));

const state = (device: Partial<DesktopSettingsState["device"]> = {}): DesktopSettingsState => ({
  platform: "darwin",
  server: { status: "Joined home", mode: "remote", addresses: [], pendingCloud: false },
  device: { status: "This computer: not a device", on: false, waiting: false, service: false, canConnect: true, isDevice: false, paused: false, ...device },
  updates: { auto: true },
  bubble: { available: true, shown: true, agentId: null, agents: [], overFullscreen: false },
});

let now: DesktopSettingsState;
let changed: (() => void) | null;
const run = () => h.effects.splice(0).forEach(({ n, fn }) => (h.slots[n] ??= { cleanup: fn() }));

type El = { type: string; props: any; children: (El | string)[] };
function expand(node: any): (El | string)[] {
  if (node === null || node === undefined || typeof node === "boolean") return [];
  if (typeof node === "string" || typeof node === "number") return [String(node)];
  if (Array.isArray(node)) return node.flatMap(expand);
  if (node.type === Fragment) return expand(node.props.children);
  if (typeof node.type === "function") return expand(node.type(node.props));
  if (typeof node.type === "object") return [];
  return [{ type: node.type, props: node.props, children: expand(node.props.children) }];
}
const all = (nodes: (El | string)[], match: (n: El) => boolean): El[] => nodes.flatMap((n) => (typeof n === "string" ? [] : [...(match(n) ? [n] : []), ...all(n.children, match)]));
const text = (n: El | string): string => (typeof n === "string" ? n : n.children.map(text).join(""));

function render() {
  h.i = 0;
  h.effects = [];
  const tree = ThisComputerRows();
  run();
  return expand(tree);
}
async function open() {
  render();
  await vi.advanceTimersByTimeAsync(0);
  return render();
}
const toggle = (page: (El | string)[], label: string) => all(page, (n) => n.props.role === "switch" && n.props["aria-label"] === label)[0];
const row = (page: (El | string)[], id: string) => all(page, (n) => n.props.id === `setting-${id}`)[0];

beforeEach(() => {
  vi.useFakeTimers();
  h.slots = [];
  h.guest = false;
  now = state();
  changed = null;
  vi.stubGlobal("window", {
    wispDesktop: { settings: { state: async () => now, act: async () => now, onChange: (fn: () => void) => ((changed = fn), () => (changed = null)) } },
    addEventListener: () => {},
    removeEventListener: () => {},
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("this computer's rows", () => {
  it("lets a member add this computer, and pause it only once it is a device", async () => {
    let page = await open();
    expect(toggle(page, "Agents can use this computer").props.disabled).toBeFalsy();
    expect(text(row(page, "this-device"))).toContain("Not a device");
    expect(toggle(page, "Pause agents on this computer").props.disabled).toBe(true);
    now = state({ isDevice: true, on: true, status: "This computer: connected" });
    await vi.advanceTimersByTimeAsync(3000);
    page = render();
    expect(toggle(page, "Pause agents on this computer").props.disabled).toBeFalsy();
  });

  it("doesn't give a guest a switch that would fail", async () => {
    h.guest = true;
    let page = await open();
    expect(toggle(page, "Agents can use this computer").props.disabled).toBe(true);
    expect(text(row(page, "this-device"))).toContain("Only members can add a computer");
    // one that is a device already can be switched
    now = state({ isDevice: true, status: "This computer: off" });
    changed!();
    await vi.advanceTimersByTimeAsync(0);
    page = render();
    expect(toggle(page, "Agents can use this computer").props.disabled).toBeFalsy();
    expect(text(row(page, "this-device"))).toContain("Off");
  });

  it("opens Bubble's own page for this computer, in place of its two bubble rows", async () => {
    const page = await open();
    expect(row(page, "this-bubble").type).toBe("a");
    expect(row(page, "this-bubble").props.href).toBe("#/settings/devices/this-bubble");
    expect(text(row(page, "this-bubble"))).toContain("Bubble on this computer");
    expect(row(page, "this-fullscreen")).toBeUndefined();
    expect(all(page, (n) => n.type === "select")).toEqual([]);
  });
});
