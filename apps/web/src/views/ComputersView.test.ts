import type { Agent } from "@bubble-ai/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BackButton } from "../components/BackButton.tsx";
import { useEffect } from "react";
import { api } from "../api.ts";
import { useStore, type ComputerInfo } from "../store.ts";
import { ComputerMini } from "./ComputerMini.tsx";
import { useGiveBack } from "./computerState.ts";
import { ComputerLive, ComputersView, activityDot, computerState, stateColor } from "./ComputersView.tsx";

vi.mock("react", async (original) => ({
  ...await original<typeof import("react")>(),
  useEffect: vi.fn(),
  useState: (initial: unknown) => [typeof initial === "function" ? (initial as () => unknown)() : initial, vi.fn()],
  useMemo: (fn: () => unknown) => fn(),
  useCallback: (fn: unknown) => fn,
  useRef: () => ({ current: null }),
  // no window here: a store that has a server snapshot (the address) answers with it
  useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown, server?: () => unknown) => (server ?? snapshot)(),
}));
vi.mock("../api.ts", () => ({ api: vi.fn(), uploadFile: vi.fn() }));
vi.mock("../store.ts", async (original) => {
  const actual = await original<typeof import("../store.ts")>();
  return { ...actual, useStore: Object.assign((select: (s: ReturnType<typeof actual.useStore.getState>) => unknown) => select(actual.useStore.getState()), actual.useStore) };
});
vi.mock("../theme.ts", () => ({ motionReduced: () => false }));
vi.mock("../components/ComputerSync.tsx", () => ({ remotePlatform: () => "linux", useClipboardSync: () => ({}) }));

const initial = useStore.getState();
beforeEach(() => {
  vi.mocked(api).mockReset().mockResolvedValue({});
  vi.mocked(useEffect).mockClear();
  useStore.setState({ me: { user: { id: "me" }, role: "owner" } as never, agents: [{ id: "atlas", name: "Atlas", status: "online", settings: {} }] as never, computers: [{ id: "computer", name: "Desk", kind: "vm", config: {}, agents: ["atlas"], online: true, controller: null, status: "ready" } as unknown as ComputerInfo] });
});
afterEach(() => useStore.setState(initial, true));

const computer = () => useStore.getState().computers[0];

const hold = (controller: object | null) => useStore.setState((s) => ({ computers: s.computers.map((c) => ({ ...c, controller: controller as ComputerInfo["controller"] })) }));

/** An element tree without rendering components: every element, depth-first. */
function walk(node: any, out: any[] = []): any[] {
  if (Array.isArray(node)) node.forEach((n) => walk(n, out));
  else if (node && typeof node === "object" && "props" in node) {
    out.push(node);
    walk(node.props.children, out);
  }
  return out;
}
/** The live view's elements, watching or with `controller` in control. */
function live(controller: unknown = null) {
  hold(controller as object | null);
  return walk(ComputerLive({ computer: computer(), devices: [], teach: null }));
}
const byTestId = (nodes: any[], id: string) => nodes.find((n) => n.props?.["data-testid"] === id);
const menuLabels = (nodes: any[]) => (nodes.find((n) => Array.isArray(n.props?.items))?.props.items as { label: string }[]).map((i) => i.label);
const button = (nodes: any[], text: string) => nodes.find((n) => n.props?.children === text && n.props?.onClick);

describe("the Computers page and a computer's page", () => {
  it("shows only the grid at the bare address", () => {
    const page = ComputersView({ computerId: null, teach: null }) as any;
    expect(page.type.name).toBe("ComputersHome");
  });

  it("opens a computer on its own page, without the list, at the computer's address", () => {
    const page = ComputersView({ computerId: "computer", teach: null }) as any;
    expect(page.type.name).toBe("ComputerSheet");
    expect(page.props.target).toMatchObject({ kind: "computer", computer: { id: "computer" } });
  });

  it("opens a device's page at the device's address (still loading until the devices arrive)", () => {
    const page = ComputersView({ computerId: null, teach: null, deviceId: "mac" }) as any;
    expect(page.type.name).toBe("ComputerSheet");
    expect(page.props.target.kind).toBe("loading");
  });

  it("opens the live view at its address, and keeps the pop-up it came from as it was while that closes", () => {
    expect((ComputersView({ computerId: "computer", teach: null, watch: true }) as any).type).toBe(ComputerLive);
    vi.stubGlobal("location", { hash: "#/computers/computer/watch" });
    expect((ComputersView({ computerId: "computer", teach: null }) as any).type.name).toBe("ComputerSheet");
    vi.unstubAllGlobals();
  });

  it("gives teaching a task the live view", () => {
    const page = ComputersView({ computerId: "computer", teach: "atlas" }) as any;
    expect(page.type).toBe(ComputerLive);
    expect(page.props.teach).toBe("atlas");
  });
});

describe("a computer's live view", () => {
  it("is one slim row over the screen: Back, the name, what is happening, Take over and one More", () => {
    const nodes = live();
    const bar = walk(byTestId(nodes, "screen-bar"));
    expect(bar.some((n) => n.type === BackButton)).toBe(true);
    expect(bar.some((n) => n.type === "h1" && n.props.children === "Desk")).toBe(true);
    expect(bar.some((n) => n.props?.role === "status")).toBe(true);
    expect(button(bar, "Take over")).toBeTruthy();
    // no side panel, no Details button, no second layout for phones
    expect(nodes.some((n) => n.type === "aside")).toBe(false);
    expect(nodes.some((n) => n.props?.["aria-label"] === "Details")).toBe(false);
    expect(nodes.filter((n) => n.type === BackButton)).toHaveLength(1);
    expect(byTestId(nodes, "control-frame")).toBeUndefined();
  });

  it("keeps Clipboard, Files, Screenshot and Teach a task behind the one More while watching", () => {
    expect(menuLabels(live())).toEqual(["Clipboard", "Files", "Screenshot", "Teach a task"]);
  });

  it("while in control shows Hand back, the amber frame, and Keys in More", () => {
    const nodes = live({ kind: "user", id: "me", since: new Date().toISOString() });
    expect(button(nodes, "Hand back")).toBeTruthy();
    expect(button(nodes, "Take over")).toBeUndefined();
    expect(byTestId(nodes, "control-frame")).toBeTruthy();
    expect(menuLabels(nodes)).toEqual(["Clipboard", "Files", "Keys", "Screenshot", "Teach a task"]);
  });

  it("hands back at once, with no dialog", () => {
    const nodes = live({ kind: "user", id: "me", since: new Date().toISOString() });
    button(nodes, "Hand back").props.onClick();
    expect(api).toHaveBeenCalledWith("POST", "/api/computers/computer/control", { take: false });
  });
});

describe("leaving a computer's live view", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const me = { kind: "user", id: "me", since: "now" };
  /** Open one more view of it, in control or not. Returns how to leave it. */
  const open = (mine: boolean) => {
    vi.mocked(useEffect).mockClear();
    useGiveBack("computer", mine);
    const leave = vi.mocked(useEffect).mock.calls.map(([effect]) => effect());
    return () => leave.forEach((end) => typeof end === "function" && end());
  };
  const givenBack = () => {
    vi.runAllTimers();
    return vi.mocked(api).mock.calls.some(([, path, body]) => path === "/api/computers/computer/control" && !(body as { take: boolean }).take);
  };

  it("gives the computer back when you had control", () => {
    hold(me);
    open(true)();
    expect(givenBack()).toBe(true);
  });

  it("leaves it alone when you didn't", () => {
    open(false)();
    expect(givenBack()).toBe(false);
    // you have it, from somewhere else
    hold(me);
    open(false)();
    expect(givenBack()).toBe(false);
  });

  it("keeps it while another view of it is open here, or opens right after", () => {
    hold(me);
    const small = open(true);
    const big = open(true);
    big();
    expect(givenBack()).toBe(false);
    small();
    const page = open(false);
    expect(givenBack()).toBe(false);
    page();
    expect(givenBack()).toBe(true);
  });
});

describe("the shared computer, where each agent has its own screen", () => {
  beforeEach(() => useStore.setState((s) => ({ computers: s.computers.map((c) => ({ ...c, screens: ["atlas"] })) })));
  const view = (controller: unknown = null) => {
    hold(controller as object | null);
    return walk(ComputerLive({ computer: computer(), devices: [], teach: null, screenOf: "atlas" }));
  };
  const screen = (nodes: any[]) => nodes.find((n) => typeof n.props?.onActivity === "function");

  it("takes over the agent's screen you're watching, and keeps saying so as you use it", () => {
    button(view(), "Take over").props.onClick();
    expect(api).toHaveBeenLastCalledWith("POST", "/api/computers/computer/control", { take: true, agent: "atlas" });
    screen(view({ kind: "user", id: "me", since: "now", screen: "atlas" })).props.onActivity();
    expect(api).toHaveBeenLastCalledWith("POST", "/api/computers/computer/control", { take: true, agent: "atlas", still: true });
  });

  it("offers Take over again on a screen you don't have, though you have another", () => {
    for (const other of [{ screen: "piper" }, { signin: true }]) {
      const nodes = view({ kind: "user", id: "me", since: "now", ...other });
      expect(button(nodes, "Hand back")).toBeUndefined();
      expect(button(nodes, "Take over").props.disabled).toBe(false);
    }
  });

  it("has every agent's screen once you take the whole computer", () => {
    expect(button(view({ kind: "user", id: "me", since: "now" }), "Hand back")).toBeTruthy();
  });
});

describe("an agent's screen card, while you're in control", () => {
  const card = (screen: string | undefined) => {
    useStore.setState((s) => ({ computers: s.computers.map((c) => ({ ...c, screens: ["atlas", "piper"] })) }));
    hold({ kind: "user", id: "me", since: "now", ...(screen ? { screen } : {}) });
    return walk(ComputerMini({ computer: computer(), agentId: "atlas" }));
  };
  const pill = (nodes: any[], text: string) => nodes.find((n) => n.props?.children === text && n.props?.onClick);

  it("offers Take over when you have another agent's screen", () => {
    expect(pill(card("piper"), "Hand back")).toBeUndefined();
    expect(pill(card("piper"), "Take over")).toBeDefined();
  });

  it("offers Hand back on the screen you have, and on each when you have the whole computer", () => {
    for (const mine of ["atlas", undefined]) expect(pill(card(mine), "Hand back")).toBeDefined();
  });
});

describe("status colors", () => {
  const now = new Date().toISOString();
  const base = { id: "c", kind: "vm", agents: [], online: true, controller: null, status: "running" } as unknown as ComputerInfo;
  const color = (c: Partial<ComputerInfo>, meId = "me") => {
    const full = { ...base, ...c } as ComputerInfo;
    return stateColor(computerState(full, meId, [], () => "Sam"), full, full.controller?.id === meId);
  };
  it("working is blue, ready is green, a problem is red", () => {
    expect(color({})).toBe("var(--st-online)");
    expect(color({ activity: { text: "Opening a page", at: now } } as never)).toBe("var(--st-working)");
    expect(color({ status: "starting" } as never)).toBe("var(--st-working)");
    expect(color({ status: "error" } as never)).toBe("var(--st-problem)");
  });
  it("you, someone else, or a call for help is amber", () => {
    expect(color({ controller: { kind: "user", id: "me", since: now } } as never)).toBe("var(--st-needs)");
    expect(color({ controller: { kind: "user", id: "sam", since: now } } as never)).toBe("var(--st-needs)");
    expect(color({ help: { agentId: "a", request: "log in", at: now } } as never)).toBe("var(--st-needs)");
  });
  it("offline or paused is gray, and offline wins over help and control", () => {
    expect(color({ online: false })).toBe("var(--status-idle)");
    expect(color({ online: false, help: { agentId: "a", request: "x", at: now }, controller: { kind: "user", id: "me", since: now } } as never)).toBe("var(--status-idle)");
    expect(color({ paused: true } as never)).toBe("var(--status-idle)");
    expect(color({ status: "stopped" } as never)).toBe("var(--status-idle)");
  });
  it("working computers are not warn-toned", () => {
    const state = computerState({ ...base, activity: { text: "x", at: now } } as unknown as ComputerInfo, "me", [], () => "Sam");
    expect(state).toMatchObject({ working: true, tone: "info" });
  });
  it("stops saying working as soon as the agent has finished, however recent its last step", () => {
    const c = { ...base, agents: ["scout"], activity: { agentId: "scout", text: "Opening a page", at: now } } as unknown as ComputerInfo;
    const scout = (status: string, harness = "claude-code") => [{ id: "scout", status, harness }] as unknown as Agent[];
    expect(computerState(c, "me", scout("busy"), () => "Sam").label).toBe("Working");
    expect(computerState(c, "me", scout("online"), () => "Sam").label).toBe("Ready");
    // on someone's own screen, where it isn't one of the computer's agents
    expect(computerState({ ...c, agents: [] }, "me", scout("online"), () => "Sam").label).toBe("Ready");
    // one that joined from outside never says it stopped: half a minute after its last step
    expect(computerState(c, "me", scout("online", "custom"), () => "Sam").label).toBe("Working");
    const old = { ...c, activity: { ...c.activity!, at: new Date(Date.now() - 40_000).toISOString() } };
    expect(computerState(old, "me", scout("online", "custom"), () => "Sam").label).toBe("Ready");
  });
  it("says connecting, not offline, while its device is still calling in", () => {
    expect(computerState({ ...base, online: false, arriving: true } as ComputerInfo, "me", [], () => "Sam").label).toBe("Connecting");
    expect(computerState({ ...base, online: false } as ComputerInfo, "me", [], () => "Sam").label).toBe("Offline");
  });
  it("colors activity lines by what happened", () => {
    expect(activityDot("Took control")).toBe("var(--st-needs)");
    expect(activityDot("Handed it back")).toBe("var(--st-online)");
    expect(activityDot("Handed back")).toBe("var(--st-online)");
    expect(activityDot("Opened the live view")).toBe("var(--accent-computers)");
    expect(activityDot("Wrong code entered")).toBe("var(--status-idle)");
  });
});
