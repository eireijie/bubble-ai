import type { Agent } from "@bubble-ai/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BackButton } from "../components/BackButton.tsx";
import { api } from "../api.ts";
import { useStore, type ComputerInfo } from "../store.ts";
import { LiveScreen } from "../components/Screen.tsx";
import { useClipboardSync } from "../components/ComputerSync.tsx";
import { ComputerBar, ViewerMenu } from "../computer/ComputerBar.tsx";
import { ComputerScreen } from "../computer/ComputerScreen.tsx";
import { useFullView } from "../computer/fullView.ts";
import { signingIn } from "../computer/useControl.ts";
import { TeachBar } from "../taught/TeachBar.tsx";
import { ComputerSheet } from "./DevicePage.tsx";
import { ComputerLive, ComputerMini, ComputersView, activityDot, computerState, stateColor } from "./ComputersView.tsx";
import { inControl } from "./computerState.ts";
import { elements, find, mount, words, type Mounted } from "./testHooks.ts";

vi.mock("react", async (original) => {
  const mocks = (await import("./testHooks.ts")).hookMocks(await original());
  return { ...mocks, useLayoutEffect: mocks.useEffect };
});
vi.mock("../api.ts", () => ({ api: vi.fn(), uploadFile: vi.fn(), getToken: () => "token", ApiError: class extends Error {} }));
vi.mock("../store.ts", async (original) => {
  const actual = await original<typeof import("../store.ts")>();
  return { ...actual, useStore: Object.assign((select: (s: ReturnType<typeof actual.useStore.getState>) => unknown) => select(actual.useStore.getState()), actual.useStore) };
});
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
vi.mock("../theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false }));
vi.mock("../components/ComputerSync.tsx", () => ({ remotePlatform: () => "linux", useClipboardSync: vi.fn(() => ({})), saveScreenshot: vi.fn(() => Promise.resolve()), sendFiles: vi.fn(), ClipboardPanel: () => null, FilesPanel: () => null }));
const asked = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock("../components/pointing/chat.ts", async (original) => ({ ...await original<typeof import("../components/pointing/chat.ts")>(), askAbout: asked }));

const initial = useStore.getState();
const mounted: Mounted[] = [];
const keep = (m: Mounted) => (mounted.push(m), m);
beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(api).mockReset().mockImplementation(async (_method: string, path: string) => (path === "/api/nodes" ? [] : {}));
  asked.mockClear();
  vi.stubGlobal("window", Object.assign(new EventTarget(), { matchMedia: () => ({ matches: false }) }));
  vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));
  vi.stubGlobal("location", { hash: "", pathname: "/", search: "" });
  vi.stubGlobal("history", { state: null, replaceState: vi.fn() });
  vi.stubGlobal("BroadcastChannel", undefined);
  useStore.setState({
    connected: true,
    me: { user: { id: "me" }, role: "owner" } as never,
    agents: [{ id: "atlas", name: "Atlas", status: "online", settings: {} }] as never,
    computers: [{ id: "computer", name: "Desk", kind: "vm", transport: "vnc", config: {}, agents: ["atlas"], online: true, paused: false, controller: null, status: "ready", activity: null, help: null } as unknown as ComputerInfo],
    refreshComputers: vi.fn(async () => {}),
  });
});
afterEach(() => {
  mounted.splice(0).forEach((m) => m.dispose());
  useStore.setState(initial, true);
  useFullView.setState({ open: null });
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const computer = () => useStore.getState().computers[0];
const me = (screen?: string, id = "me") => ({ kind: "user", id, since: "now", ...(screen ? { screen } : {}) });
const control = (controller: unknown) => useStore.setState((s) => ({ computers: s.computers.map((c) => ({ ...c, controller: controller as ComputerInfo["controller"] })) }));
const settle = () => vi.advanceTimersByTimeAsync(0);

/** The computer's page: the view, its bar and its screen, run by hand. */
function page(o: { screenOf?: string | null; teach?: string | null } = {}) {
  const view = keep(mount(() => ComputerLive({ computer: computer(), devices: [], teach: o.teach ?? null, screenOf: o.screenOf ?? null })));
  const barEl = () => find(view.tree, (el) => el.type === ComputerBar)!;
  const barProps = () => ({ ...barEl().props }) as Parameters<typeof ComputerBar>[0];
  const bar = o.teach ? undefined : keep(mount(() => ComputerBar(barProps())));
  const screenEl = find(view.tree, (el) => el.type === ComputerScreen)!;
  const screen = keep(mount(() => ComputerScreen(find(view.tree, (el) => el.type === ComputerScreen)!.props)));
  const render = () => (view.render(), bar?.render(), screen.render());
  const nodes = () => [...elements(view.tree), ...elements(bar?.tree), ...elements(screen.tree)];
  return { view, bar, screenEl, barProps, render, nodes };
}
const byTestId = (nodes: any[], id: string) => nodes.find((n) => n.props?.["data-testid"] === id);
const menuLabels = (p: ReturnType<typeof page>) => p.barProps().viewer.rows.filter((r) => r !== "divider").map((r) => (r as { label: string }).label);
const button = (nodes: any[], text: string) => nodes.find((n) => n.type === "button" && words(n).trim() === text);
const screenOn = (p: ReturnType<typeof page>) => find(p.nodes(), (n) => n.type === LiveScreen)!.props;

describe("the Computers page and a computer's page", () => {
  it("shows only the grid at the bare address", () => {
    const view = keep(mount(() => ComputersView({ computerId: null, teach: null })));
    expect(view.tree.type.name).toBe("ComputersHome");
  });

  it("opens a computer on its own page, without the list, at the computer's address", () => {
    const view = keep(mount(() => ComputersView({ computerId: "computer", teach: null })));
    expect(view.tree.type.name).toBe("ComputerSheet");
    expect(view.tree.props.target).toMatchObject({ kind: "computer", computer: { id: "computer" } });
  });

  it("opens a device's page at the device's address (still loading until the devices arrive)", () => {
    const view = keep(mount(() => ComputersView({ computerId: null, teach: null, deviceId: "mac" })));
    expect(view.tree.type.name).toBe("ComputerSheet");
    expect(view.tree.props.target.kind).toBe("loading");
  });

  it("opens the live view at its address, and keeps the pop-up it came from as it was while that closes", () => {
    expect(keep(mount(() => ComputersView({ computerId: "computer", teach: null, watch: true }))).tree.type).toBe(ComputerLive);
    vi.stubGlobal("location", { hash: "#/computers/computer/watch" });
    expect(keep(mount(() => ComputersView({ computerId: "computer", teach: null }))).tree.type.name).toBe("ComputerSheet");
  });

  it("gives teaching a task the live view", () => {
    const view = keep(mount(() => ComputersView({ computerId: "computer", teach: "atlas" })));
    expect(view.tree.type).toBe(ComputerLive);
    expect(view.tree.props.teach).toBe("atlas");
  });

  it("opens the full view once for its address, and leaves the page's own address under it", () => {
    vi.stubGlobal("location", { hash: "#/computers/computer/full/atlas/files", pathname: "/", search: "" });
    const view = keep(mount(() => ComputersView({ computerId: "computer", teach: null })));
    // the computer's live page is under it, for that agent
    expect(view.tree.type).toBe(ComputerLive);
    expect(view.tree.props.screenOf).toBe("atlas");
    expect(useFullView.getState().open).toMatchObject({ computerId: "computer", agentId: "atlas", panel: "files" });
    expect(history.replaceState).toHaveBeenCalledExactlyOnceWith(null, "", "#/computers/computer/watch/atlas");
    useFullView.setState({ open: null });
    view.render();
    // closed: it stays closed
    expect(useFullView.getState().open).toBeNull();
  });
});

describe("a computer's live view", () => {
  it("is one bar over the screen: Back, the computer, what is happening, Take control and one More", () => {
    const p = page();
    const nodes = p.nodes();
    const bar = elements(p.bar!.tree);
    expect(bar.some((n) => n.type === BackButton)).toBe(true);
    expect(bar.some((n) => n.type === "h1" && words(n) === "Atlas isn't using it now")).toBe(true);
    expect(bar.some((n) => n.props?.className === "cv-sub" && words(n) === "Desk")).toBe(true);
    expect(bar.some((n) => n.props?.role === "status")).toBe(true);
    expect(button(bar, "Take control")).toBeTruthy();
    // no side panel, no Details button, no second layout for phones
    expect(nodes.some((n) => n.type === "aside")).toBe(false);
    expect(nodes.some((n) => n.props?.["aria-label"] === "Details")).toBe(false);
    expect(nodes.filter((n) => n.type === BackButton)).toHaveLength(1);
    expect(bar.filter((n) => n.type === ViewerMenu)).toHaveLength(1);
    expect(byTestId(nodes, "control-frame")).toBeUndefined();
  });

  it("has no live picture of its own while the full view is over it", () => {
    useFullView.setState({ open: { computerId: "computer", agentId: null, n: 1 } });
    try {
      expect(page().nodes().some((n) => n.type === LiveScreen)).toBe(false);
    } finally {
      useFullView.setState({ open: null });
    }
    expect(page().nodes().some((n) => n.type === LiveScreen)).toBe(true);
  });

  it("keeps the rest behind the one More while watching", () => {
    expect(menuLabels(page())).toEqual(["Send a file", "Files", "Clipboard", "Screenshot", "Call Atlas", "Computer settings"]);
  });

  it("while in control shows Hand back, the frame, and Keys in More", () => {
    control(me());
    const p = page();
    expect(button(p.nodes(), "Hand back")).toBeTruthy();
    expect(button(p.nodes(), "Take control")).toBeUndefined();
    expect(byTestId(p.nodes(), "control-frame")).toBeTruthy();
    expect(menuLabels(p)).toEqual(["Send a file", "Files", "Clipboard", "Keys", "Screenshot", "Call Atlas", "Computer settings"]);
  });

  it("hands back at once, with no dialog", () => {
    control(me());
    button(page().nodes(), "Hand back").props.onClick();
    expect(api).toHaveBeenCalledWith("POST", "/api/computers/computer/control", { take: false });
  });
});

// what a view that closes gives back is decided by the shared keeper (computer/control.ts, more in computer/control.test.ts)
describe("leaving a computer's live view", () => {
  beforeEach(() => {
    vi.mocked(api).mockImplementation(async (_m: string, path: string, body?: unknown) => {
      if (path.endsWith("/control")) control((body as { take: boolean }).take ? me() : null);
      return {};
    });
  });
  const releases = () => vi.mocked(api).mock.calls.filter(([, path, body]) => path === "/api/computers/computer/control" && !(body as { take: boolean }).take).map(([, , body]) => body);
  const leave = async (p: ReturnType<typeof page>) => {
    p.view.dispose();
    await vi.advanceTimersByTimeAsync(1000);
  };
  const take = async (p: ReturnType<typeof page>) => {
    button(p.nodes(), "Take control").props.onClick();
    await settle();
    p.render();
  };
  // it says you left, so the server keeps control while you have the computer open somewhere else
  const gone = { take: false, left: true, note: "The computer is yours again." };

  it("gives the computer back when you took control here", async () => {
    const p = page();
    await take(p);
    await leave(p);
    expect(releases()).toEqual([gone]);
  });

  it("leaves it alone when you didn't take it here", async () => {
    await leave(page());
    // you have it, from somewhere else
    control(me());
    await leave(page());
    expect(releases()).toEqual([]);
  });

  it("keeps it while another view of it is open here, or opens right after", async () => {
    const small = page();
    await take(small);
    await leave(page());
    expect(releases()).toEqual([]);
    small.view.dispose();
    const next = page();
    await vi.advanceTimersByTimeAsync(1000);
    expect(releases()).toEqual([]);
    await leave(next);
    expect(releases()).toEqual([gone]);
  });

  it("gives back what was taken on the computer's page, once the live view it opens closes", async () => {
    const sheet = keep(mount(() => ComputerSheet({ target: { key: "c:computer", kind: "computer", computer: computer() }, refresh: async () => {} }))).tree as any;
    const inner = keep(mount(() => sheet.type(sheet.props)));
    elements(inner.tree).find((n) => n.props?.children === "Take control" && n.props?.onClick)!.props.onClick();
    await settle();
    await leave(page());
    expect(releases()).toEqual([gone]);
  });

  it("gives back control you were given to sign an app in, once the live view you did it in closes", async () => {
    control({ ...me(), signin: true });
    signingIn("computer");
    await leave(page());
    expect(releases()).toEqual([gone]);
  });

  it("asks again when the next view of it closes, if the server kept control for another picture you had open", async () => {
    const p = page();
    await take(p);
    // the server's answer: still yours
    vi.mocked(api).mockImplementation(async () => computer());
    await leave(p);
    await leave(page());
    expect(releases()).toEqual([gone, gone]);
  });
});

// on the shared computer each agent has a screen of its own, and control is of one screen or of the whole computer
describe("control of one screen of the shared computer", () => {
  const shared = (controller: unknown, screens = ["atlas", "bex"]) =>
    useStore.setState((s) => ({
      agents: [{ id: "atlas", name: "Atlas", status: "online", settings: {} }, { id: "bex", name: "Bex", status: "online", settings: {} }] as never,
      computers: s.computers.map((c) => ({ ...c, agents: ["atlas", "bex"], screens, controller }) as ComputerInfo),
    }));
  const took = (agent?: string) => expect(api).toHaveBeenLastCalledWith("POST", "/api/computers/computer/control", { take: true, ...(agent ? { agent } : {}) });
  const signin = { kind: "user", id: "me", since: "now", signin: true };

  it("is yours for the screen you took, or every screen with the whole computer", () => {
    const on = (screen: string | undefined, screens: string[] | undefined) => ({ controller: me(screen) as ComputerInfo["controller"], screens });
    expect(inControl(on("atlas", ["atlas"]), "me", "atlas")).toBe(true);
    expect(inControl(on("atlas", ["atlas"]), "me", "bex")).toBe(false);
    expect(inControl(on("atlas", ["atlas"]), "me", null)).toBe(false);
    expect(inControl(on(undefined, ["atlas"]), "me", undefined)).toBe(true);
    expect(inControl(on(undefined, ["atlas"]), "me", "atlas")).toBe(true);
    // taken only to sign an app in: the shared screen alone
    const signingIn = { controller: signin as ComputerInfo["controller"], screens: ["atlas"] };
    expect(inControl(signingIn, "me")).toBe(true);
    expect(inControl(signingIn, "me", "atlas")).toBe(false);
    // one screen for everyone: control is control
    expect(inControl(on(undefined, undefined), "me", "atlas")).toBe(true);
    expect(inControl(on(undefined, undefined), "sam")).toBe(false);
    expect(inControl({ controller: null }, "me")).toBe(false);
  });

  it("offers Take control, not Hand back, on a screen other than the one you hold, and moves control there", () => {
    shared(me("atlas"));
    const p = page({ screenOf: "bex" });
    expect(button(p.nodes(), "Hand back")).toBeUndefined();
    expect(byTestId(p.nodes(), "control-frame")).toBeUndefined();
    expect(menuLabels(p)).not.toContain("Keys");
    expect(screenOn(p).control).toBe(false);
    expect(p.barProps().viewer.words.title).toBe("You have control of Atlas's screen");
    expect(button(p.nodes(), "Take control").props.disabled).toBe(false);
    button(p.nodes(), "Take control").props.onClick();
    took("bex");
    // and a click on the screen does the same
    screenOn(page({ screenOf: "bex" })).onTakeControl();
    took("bex");
  });

  it("offers Take control on an agent's screen while you're only signing an app in on the shared one", () => {
    shared(signin);
    const p = page({ screenOf: "bex" });
    expect(button(p.nodes(), "Hand back")).toBeUndefined();
    expect(button(p.nodes(), "Take control").props.disabled).toBe(false);
  });

  it("has every agent's screen once you take the whole computer", () => {
    shared(me());
    const p = page({ screenOf: "bex" });
    expect(button(p.nodes(), "Hand back")).toBeTruthy();
    expect(screenOn(p).control).toBe(true);
  });

  it("takes the shared screen from an agent's", () => {
    shared(me("atlas"));
    button(page().nodes(), "Take control").props.onClick();
    took();
  });

  it("on the screen you hold: Hand back and Keys, and it names that screen when you're still there", () => {
    shared(me("bex"));
    const p = page({ screenOf: "bex" });
    expect(button(p.nodes(), "Hand back")).toBeTruthy();
    expect(byTestId(p.nodes(), "control-frame")).toBeTruthy();
    expect(menuLabels(p)).toContain("Keys");
    expect(screenOn(p).control).toBe(true);
    // the keeper tells the hub now and then: move past the last time
    vi.setSystemTime(Date.now() + 3_600_000);
    screenOn(p).onActivity();
    // still using it, which never takes back what was handed back or ran out
    expect(api).toHaveBeenLastCalledWith("POST", "/api/computers/computer/control", { take: true, agent: "bex", still: true });
    expect(vi.mocked(useClipboardSync).mock.calls.at(-1)).toEqual([expect.objectContaining({ id: "computer" }), true, "linux", "bex"]);
  });

  it("leaves it alone while someone else has any screen", () => {
    shared(me("atlas", "sam"));
    const p = page({ screenOf: "bex" });
    expect(button(p.nodes(), "Take control").props.disabled).toBe(true);
    expect(screenOn(p).onTakeControl).toBeUndefined();
  });

  it("opens an agent's screen that isn't up, which starts it", () => {
    shared(null, ["atlas"]);
    const p = page({ screenOf: "bex" });
    expect(screenOn(p).agentId).toBe("bex");
    expect(button(p.nodes(), "Take control")).toBeTruthy();
  });

  it("teaching takes the shared screen it shows, even while you hold an agent's", () => {
    shared(me("atlas"));
    const p = page({ teach: "atlas" });
    expect(find(p.view.tree, (n) => n.type === TeachBar)).toBeTruthy();
    took();
  });

  it("on the card in a chat, is about that agent's screen", () => {
    const card = (agentId: string) => {
      const view = keep(mount(() => ComputerMini({ computer: computer(), agentId })));
      const bar = keep(mount(() => ComputerBar(find(view.tree, (n) => n.type === ComputerBar)!.props as Parameters<typeof ComputerBar>[0])));
      return elements(bar.tree);
    };
    // the whole computer has every agent's screen
    shared(me());
    for (const agentId of ["atlas", "bex"]) expect(button(card(agentId), "Hand back")).toBeTruthy();
    shared(me("atlas"));
    expect(button(card("atlas"), "Hand back")).toBeTruthy();
    const bex = card("bex");
    expect(button(bex, "Hand back")).toBeUndefined();
    button(bex, "Take control").props.onClick();
    took("bex");
  });

  it("on the computer's page, Take control takes the shared screen it opens", () => {
    shared(me("atlas"));
    const sheet = keep(mount(() => ComputerSheet({ target: { key: "c:computer", kind: "computer", computer: computer() }, refresh: async () => {} }))).tree as any;
    const inner = keep(mount(() => sheet.type(sheet.props)));
    elements(inner.tree).find((n) => n.props?.children === "Take control" && n.props?.onClick)!.props.onClick();
    took();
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
    expect(color({ activity: { text: "Opening a page", at: new Date().toISOString() } } as never)).toBe("var(--st-working)");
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
    const state = computerState({ ...base, activity: { text: "x", at: new Date().toISOString() } } as unknown as ComputerInfo, "me", [], () => "Sam");
    expect(state).toMatchObject({ working: true, tone: "info" });
  });
  it("stops saying working as soon as the agent has finished, however recent its last step", () => {
    const c = { ...base, agents: ["scout"], activity: { agentId: "scout", text: "Opening a page", at: new Date().toISOString() } } as unknown as ComputerInfo;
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

describe("pointing at things in a computer", () => {
  it("has Point beside Take control, ready once the picture is live, and hands picks to the agent there", () => {
    const p = page();
    const point = () => p.nodes().find((n) => n.props?.["aria-label"] === "Point at something");
    expect(point().props).toMatchObject({ disabled: true, "aria-pressed": false });
    const view = screenOn(p);
    expect(view).toMatchObject({ pointing: false, computer: { id: "computer" } });
    const picks = [{ pick: { id: "p1" } }];
    view.onPicks(picks, "why");
    expect(asked).toHaveBeenCalledWith(picks, "atlas", "why");
    view.onPicture("live");
    p.render();
    expect(point().props.disabled).toBe(false);
    // then Teach a task, in the same bar
    const order = () => elements(p.bar!.tree).map((n) => n.props?.["aria-label"]).filter((l) => l === "Point at something" || l === "Teach a task");
    expect(order()).toEqual(["Point at something", "Teach a task"]);
  });

  it("has Teach a task in More on a narrow bar", () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    const p = page();
    const props = { ...p.barProps() };
    const bar = keep(mount(() => ComputerBar(props)));
    bar.tree.props.ref.current = { clientWidth: 340 };
    props.size = "small";
    bar.render();
    const labels = elements(bar.tree).map((n) => n.props?.["aria-label"]);
    expect(labels).toContain("Point at something");
    expect(labels).not.toContain("Teach a task");
    expect(find(bar.tree, (n) => n.type === ViewerMenu)!.props.extra.map((r: { label: string }) => r.label)).toContain("Teach a task");
  });
});
