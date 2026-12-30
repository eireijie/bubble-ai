/** Settings › Devices › Bubble on this Mac: what it shows of the app's state, and what each control asks the app (or the server) for. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Fragment } from "react";
import type { DesktopSettingsState } from "../../desktop.ts";
import { BubbleEverywhere, keyCaps, paced, screenNote, type ScreenView } from "./bubbleEverywhere.tsx";

// a tiny hook runner: state, refs and callbacks live in slots, effects run after each render
const h = vi.hoisted(() => ({ slots: [] as any[], i: 0, effects: [] as { n: number; fn: () => any; deps?: unknown[] }[] }));
const same = (a?: unknown[], b?: unknown[]) => !!a && !!b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (initial: any) => {
    const n = h.i++;
    h.slots[n] ??= { value: typeof initial === "function" ? initial() : initial };
    return [h.slots[n].value, (next: any) => { h.slots[n].value = typeof next === "function" ? next(h.slots[n].value) : next; }];
  },
  useRef: (initial: any) => (h.slots[h.i++] ??= { current: initial }),
  useCallback: (fn: any, deps: unknown[]) => {
    const n = h.i++;
    if (!h.slots[n] || !same(h.slots[n].deps, deps)) h.slots[n] = { fn, deps };
    return h.slots[n].fn;
  },
  useEffect: (fn: () => any, deps?: unknown[]) => { h.effects.push({ n: h.i++, fn, deps }); },
}));
const world = vi.hoisted(() => ({ state: {} as any }));
vi.mock("../../store.ts", () => ({
  useStore: Object.assign((select: (s: any) => any) => select(world.state), { setState: (patch: any) => Object.assign(world.state, typeof patch === "function" ? patch(world.state) : patch) }),
  usePrefs: () => ({ screenContent: world.state.me.prefs.screenContent ?? "any" }),
}));
const api = vi.hoisted(() => vi.fn());
vi.mock("../../api.ts", () => ({ api }));
vi.mock("../../components/Bubble.tsx", () => ({ Bubble: () => null }));
vi.mock("../../theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false }));

const agent = (id: string, name: string) => ({ id, name, handle: id, settings: {} });
const mac = (patch: Partial<DesktopSettingsState> = {}): DesktopSettingsState => ({
  platform: "darwin",
  server: { status: "", mode: null, addresses: [], pendingCloud: false },
  device: { status: "", on: false, waiting: false, service: false, canConnect: true, isDevice: true, paused: false },
  updates: { auto: true },
  bubble: { available: true, shown: true, agentId: null, agents: [{ id: "scout", name: "Scout" }, { id: "penny", name: "Penny" }], overFullscreen: false, size: 56, opacity: 0.8, tuck: false },
  shortcuts: {
    list: [
      { name: "point", keys: "⌥Space", problem: null, clearable: true },
      { name: "chat", keys: "⌥⇧Space", problem: "Another app uses these keys", clearable: true },
      { name: "live", keys: null, problem: null, clearable: true },
      { name: "stop", keys: "⌥⌘.", problem: null, clearable: false },
    ],
    recording: null,
  },
  privacy: {
    apps: [{ id: "com.apple.MobileSMS", name: "Messages", icon: "data:image/png;base64,aa" }],
    pictures: "send",
    allowed: [{ id: "al1", agent: "Scout", app: "Numbers", icon: null }],
  },
  ...patch,
});
const older = (): DesktopSettingsState => mac({ bubble: { available: true, shown: true, agentId: null, agents: [], overFullscreen: false }, shortcuts: undefined, privacy: undefined });

// --- the page, rendered -------------------------------------------------------------------------

type El = { type: string; props: any; children: (El | string)[] };
/** Calls every component (none of the pieces here has hooks of its own) down to what the browser would hold. */
function expand(node: any): (El | string)[] {
  if (node === null || node === undefined || typeof node === "boolean") return [];
  if (typeof node === "string" || typeof node === "number") return [String(node)];
  if (Array.isArray(node)) return node.flatMap(expand);
  if (node.type === Fragment) return expand(node.props.children);
  if (typeof node.type === "function") return expand(node.type(node.props));
  // an icon: kept by its name
  if (typeof node.type === "object") return [{ type: "svg", props: { ...node.props, icon: node.type.displayName }, children: [] }];
  return [{ type: node.type, props: node.props, children: expand(node.props.children) }];
}
const all = (nodes: (El | string)[], match: (n: El) => boolean): El[] => nodes.flatMap((n) => (typeof n === "string" ? [] : [...(match(n) ? [n] : []), ...all(n.children, match)]));
const text = (n: El | string): string => (typeof n === "string" ? n : n.children.map(text).join(""));

let state: DesktopSettingsState | null;
let acted: unknown[][];
let changed: (() => void) | null;
let listeners: { type: string; fn: (e: any) => void }[];
let act: ReturnType<typeof vi.fn>;
let view: ScreenView;

function run() {
  for (const { n, fn, deps } of h.effects.splice(0)) {
    const before = h.slots[n] as { deps?: unknown[]; cleanup?: () => void } | undefined;
    if (before && same(before.deps, deps)) continue;
    before?.cleanup?.();
    h.slots[n] = { deps, cleanup: fn() };
  }
}
function render(): (El | string)[] {
  h.i = 0;
  h.effects = [];
  const tree = BubbleEverywhere();
  run();
  return expand(tree);
}
/** Lets the app and the server answer, then draws again. */
async function settle() {
  await vi.advanceTimersByTimeAsync(0);
  return render();
}
async function open() {
  render();
  await settle();
  return settle();
}
const unmount = () => h.slots.forEach((s) => s?.cleanup?.());

const button = (page: (El | string)[], label: string) => all(page, (n) => n.type === "button" && n.props["aria-label"] === label)[0];
const radio = (page: (El | string)[], words: string) => all(page, (n) => n.props.role === "radio" && text(n) === words)[0];
const rows = (page: (El | string)[]) => all(page, (n) => String(n.props.className ?? "").split(" ").includes("kit-row"));
const row = (page: (El | string)[], words: string) => rows(page).find((r) => text(r).includes(words))!;
const headings = (page: (El | string)[]) => all(page, (n) => n.type === "h2").map(text);
const keydown = (key: string) => {
  const e = { key, preventDefault: vi.fn(), stopPropagation: vi.fn() };
  for (const l of listeners.filter((l) => l.type === "keydown")) l.fn(e);
  return e;
};

beforeEach(() => {
  vi.useFakeTimers();
  h.slots = [];
  state = mac();
  acted = [];
  changed = null;
  listeners = [];
  view = { value: "any", local: [], server: "mine" };
  world.state = { agents: [agent("scout", "Scout"), agent("penny", "Penny")], lead: { lead: "scout" }, me: { prefs: {} } };
  api.mockReset().mockImplementation(async (method: string, _path: string, body?: any) => (method === "PUT" ? { ...view, value: body.value } : view));
  act = vi.fn(async (...action: unknown[]) => (acted.push(action.filter((a) => a !== undefined)), state));
  vi.stubGlobal("window", {
    wispDesktop: { settings: { state: async () => state, act, onChange: (fn: () => void) => ((changed = fn), () => (changed = null)) } },
    addEventListener: (type: string, fn: (e: any) => void) => listeners.push({ type, fn }),
    removeEventListener: (type: string, fn: (e: any) => void) => (listeners = listeners.filter((l) => l.type !== type || l.fn !== fn)),
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the page", () => {
  it("has its groups and rows in order", async () => {
    const page = await open();
    expect(headings(page)).toEqual(["Bubble", "Shortcuts", "Never seen", "Always allowed", "Pictures"]);
    const names = rows(page).map(text);
    for (const [i, words] of ["Show", "Agent", "Size", "See-through", "Tuck away", "Over full-screen apps", "Point and Chat", "Open chat", "Live session", "Stop sharing and pointing", "Passwords", "Messages", "Add app", "Scout in Numbers", "Send pictures", "Screen content", "What Bubble saw and did"].entries())
      expect(names[i], words).toContain(words);
    // the list of what was seen is never on this page
    expect(rows(page)).toHaveLength(17);
  });

  it("shows nothing until the app has said how things stand", () => {
    expect(render()).toEqual([]);
  });

  it("leaves out what an older app says nothing of, and asks the server nothing for it", async () => {
    state = older();
    const page = await open();
    expect(headings(page)).toEqual(["Bubble"]);
    expect(rows(page).map(text)).toEqual(["Show", "Over full-screen apps"]);
    expect(api).not.toHaveBeenCalled();
  });

  it("reads again at once when the app says something changed", async () => {
    await open();
    state = mac({ bubble: { ...mac().bubble, size: 72 } });
    changed!();
    expect(radio(await settle(), "Large").props["aria-checked"]).toBe(true);
  });
});

describe("Bubble", () => {
  it("asks the app for each change", async () => {
    const page = await open();
    acted.length = 0;
    button(page, "Show the bubble").props.onClick();
    button(page, "Tuck away").props.onClick();
    button(page, "Over full-screen apps").props.onClick();
    radio(page, "Large").props.onClick();
    const select = all(page, (n) => n.type === "select")[0];
    expect(all([select], (n) => n.type === "option").map(text)).toEqual(["Lead agent", "Scout", "Penny"]);
    select.props.onChange({ target: { value: "penny" } });
    select.props.onChange({ target: { value: "" } });
    expect(acted).toEqual([["bubbleShown", false], ["bubbleTuck", true], ["bubbleOverFullscreen", true], ["bubbleSize", 72], ["bubbleAgent", "penny"], ["bubbleAgent", null]]);
  });

  it("offers an agent only when there's more than one, and full screen only where it can", async () => {
    state = mac({ bubble: { ...mac().bubble, agents: [{ id: "scout", name: "Scout" }], overFullscreen: null } });
    const page = await open();
    expect(all(page, (n) => n.type === "select")).toEqual([]);
    expect(button(page, "Over full-screen apps")).toBeUndefined();
  });

  it("dims the rest and takes no change while the bubble isn't shown", async () => {
    state = mac({ bubble: { ...mac().bubble, shown: false } });
    const page = await open();
    expect(button(page, "Show the bubble").props.disabled).toBeFalsy();
    for (const label of ["Tuck away", "Over full-screen apps"]) expect(button(page, label).props.disabled, label).toBe(true);
    for (const size of ["Small", "Medium", "Large"]) expect(radio(page, size).props.disabled).toBe(true);
    expect(all(page, (n) => n.type === "select")[0].props.disabled).toBe(true);
    expect(all(page, (n) => n.props.type === "range")[0].props.disabled).toBe(true);
    for (const words of ["Agent", "Size", "See-through", "Tuck away", "Over full-screen apps"]) expect(all([row(page, words)], (n) => n.props.className === "opacity-45").length, words).toBe(1);
  });

  it("can't show a bubble without anyone to show, and says why", async () => {
    state = mac({ bubble: { ...mac().bubble, available: false, agents: [] } });
    const page = await open();
    expect(button(page, "Show the bubble").props.disabled).toBe(true);
    expect(text(row(page, "Show"))).toContain("No agents yet");
    state = older();
    state.bubble.available = false;
    changed!();
    expect(text(row(await settle(), "Show"))).toContain("Add Desk buddy in the Marketplace first");
  });

  it("has a See-through slider, solid to 40%, that reads as a percentage", async () => {
    const page = await open();
    const slider = all(page, (n) => n.props.type === "range")[0];
    expect(slider.props).toMatchObject({ min: 0, max: 60, step: 5, value: 20, "aria-label": "See-through", "aria-valuetext": "20%" });
  });

  it("sends see-through while it's dragged at most every 100 ms, and always where it ends", async () => {
    let page = await open();
    acted.length = 0;
    const drag = (v: number) => all(page, (n) => n.props.type === "range")[0].props.onChange({ target: { value: String(v) } });
    // the app answers slowly: the slider stays where it is held meanwhile
    act.mockImplementation((...action: unknown[]) => (acted.push(action), new Promise((done) => setTimeout(done, 300, state))));
    drag(25);
    page = render();
    expect(all(page, (n) => n.props.type === "range")[0].props.value).toBe(25);
    await vi.advanceTimersByTimeAsync(30);
    drag(30);
    await vi.advanceTimersByTimeAsync(30);
    drag(60);
    expect(acted).toEqual([["bubbleOpacity", 0.75]]);
    await vi.advanceTimersByTimeAsync(40);
    expect(acted).toEqual([["bubbleOpacity", 0.75], ["bubbleOpacity", 0.4]]);
    expect(all(render(), (n) => n.props.type === "range")[0].props.value).toBe(60);
    state = mac({ bubble: { ...mac().bubble, opacity: 0.4 } });
    await vi.advanceTimersByTimeAsync(400);
    changed!();
    expect(all(await settle(), (n) => n.props.type === "range")[0].props.value).toBe(60);
  });
});

describe("Shortcuts", () => {
  it("has a cap for each key, None without, and says why keys don't work", async () => {
    const page = await open();
    const caps = (words: string) => all([row(page, words)], (n) => n.type === "kbd").map(text);
    expect(caps("Point and Chat")).toEqual(["⌥", "Space"]);
    expect(caps("Open chat")).toEqual(["⌥", "⇧", "Space"]);
    expect(caps("Stop sharing and pointing")).toEqual(["⌥", "⌘", "."]);
    expect(caps("Live session")).toEqual([]);
    expect(text(row(page, "Live session"))).toContain("None");
    const problem = all([row(page, "Open chat")], (n) => text(n) === "Another app uses these keys" && /text-st-needs/.test(n.props.className ?? ""));
    expect(problem.length).toBe(1);
  });

  it("splits the keys of every system", () => {
    expect(keyCaps("Alt+Shift+Space")).toEqual(["Alt", "Shift", "Space"]);
    expect(keyCaps("Ctrl++")).toEqual(["Ctrl", "+"]);
    expect(keyCaps("⌥+")).toEqual(["⌥", "+"]);
    expect(keyCaps("⌃⌥⇧⌘F5")).toEqual(["⌃", "⌥", "⇧", "⌘", "F5"]);
    expect(keyCaps("F19")).toEqual(["F19"]);
  });

  it("checks once, when the page opens, for keys another app let go of", async () => {
    await open();
    await settle();
    await settle();
    expect(acted.filter(([a]) => a === "checkShortcuts")).toHaveLength(1);
  });

  it("asks the app to wait for new keys on a click of the row; a second click or Esc stops it", async () => {
    let page = await open();
    acted.length = 0;
    row(page, "Open chat").props.onClick();
    expect(acted).toEqual([["recordShortcut", "chat"]]);
    state = mac({ shortcuts: { ...mac().shortcuts!, recording: "chat" } });
    changed!();
    page = await settle();
    expect(text(row(page, "Open chat"))).toContain("Press keys");
    expect(all([row(page, "Open chat")], (n) => n.type === "kbd")).toEqual([]);
    // the pop-up it sits in keeps the Esc for this
    expect(all(page, (n) => n.props["data-holds-escape"] !== undefined)).toHaveLength(1);
    row(page, "Open chat").props.onClick();
    expect(acted.at(-1)).toEqual(["recordShortcut", null]);
    acted.length = 0;
    const esc = keydown("Escape");
    expect(acted).toEqual([["recordShortcut", null]]);
    expect(esc.preventDefault).toHaveBeenCalled();
  });

  it("stops waiting when the page is left", async () => {
    state = mac({ shortcuts: { ...mac().shortcuts!, recording: "stop" } });
    await open();
    acted.length = 0;
    unmount();
    expect(acted).toEqual([["recordShortcut", null]]);
  });
});

describe("Never seen and Always allowed", () => {
  it("has Passwords first with its lock, then each app with its own icon and a way to take it off", async () => {
    const page = await open();
    const passwords = row(page, "Passwords");
    expect(all([passwords], (n) => n.type === "svg").map((n) => n.props.icon)).toEqual(["KeyRound", "Lock"]);
    expect(all([passwords], (n) => n.type === "button")).toEqual([]);
    expect(all([row(page, "Messages")], (n) => n.type === "img")[0].props).toMatchObject({ src: "data:image/png;base64,aa", width: 22, height: 22 });
    acted.length = 0;
    button(page, "Let agents see Messages").props.onClick();
    row(page, "Add app").props.onClick();
    expect(acted).toEqual([["removePrivateApp", "com.apple.MobileSMS"], ["addPrivateApp"]]);
  });

  it("waits while the app asks its own question, then shows what it says", async () => {
    let page = await open();
    acted.length = 0;
    let answer!: (s: DesktopSettingsState) => void;
    act.mockImplementation((...action: unknown[]) => (acted.push(action), new Promise((done) => (answer = done))));
    button(page, "Let agents see Messages").props.onClick();
    page = render();
    expect(button(page, "Let agents see Messages").props["aria-busy"]).toBe(true);
    button(page, "Let agents see Messages").props.onClick();
    expect(acted).toHaveLength(1);
    // they said no: it's still there
    answer(mac());
    page = await settle();
    expect(button(page, "Let agents see Messages").props["aria-busy"]).toBeUndefined();
  });

  it("says in one quiet row where apps can't be looked into", async () => {
    state = mac({ platform: "win32", privacy: { apps: null, pictures: "send", allowed: [] } });
    let page = await open();
    expect(text(row(page, "Not on Windows yet"))).toBe("Not on Windows yet");
    expect(headings(page)).not.toContain("Always allowed");
    expect(rows(page).map(text)).not.toContain("Passwords");
    expect(rows(page).some((r) => text(r) === "Add app")).toBe(false);
    state = mac({ platform: "linux", privacy: { apps: null, pictures: "send", allowed: [] } });
    changed!();
    expect(text(row(await settle(), "yet"))).toBe("Not on Linux yet");
  });

  it("takes back what an agent may always use", async () => {
    const page = await open();
    acted.length = 0;
    button(page, "Stop always allowing Scout in Numbers").props.onClick();
    expect(acted).toEqual([["removeAllowed", "al1"]]);
  });
});

describe("Pictures", () => {
  it("chooses pictures or words, asking nothing for what's chosen already", async () => {
    const page = await open();
    acted.length = 0;
    radio(page, "Send pictures").props.onClick();
    radio(page, "Words only").props.onClick();
    expect(acted).toEqual([["pictures", "words"]]);
  });

  it("keeps who may be sent the screen on the server, and shows it at once", async () => {
    let page = await open();
    expect(api).toHaveBeenCalledWith("GET", "/api/me/screen-content");
    expect(radio(page, "Any agent").props["aria-checked"]).toBe(true);
    radio(page, "Prefer my computers").props.onClick();
    expect(api).toHaveBeenCalledWith("PUT", "/api/me/screen-content", { value: "prefer-local" });
    expect(radio(render(), "Prefer my computers").props["aria-checked"]).toBe(true);
    page = await settle();
    expect(world.state.me.prefs.screenContent).toBe("prefer-local");
    expect(radio(page, "Prefer my computers").props["aria-checked"]).toBe(true);
    // changed on another computer: read again
    api.mockClear();
    world.state = { ...world.state, me: { prefs: { screenContent: "local-only" } } };
    page = render();
    expect(api).toHaveBeenCalledWith("GET", "/api/me/screen-content");
    expect(radio(page, "Only my computers").props["aria-checked"]).toBe(true);
  });

  it("says why it couldn't be changed", async () => {
    let page = await open();
    api.mockRejectedValueOnce(new Error("Couldn't reach the server"));
    radio(page, "Only my computers").props.onClick();
    page = await settle();
    expect(radio(page, "Any agent").props["aria-checked"]).toBe(true);
    expect(all(page, (n) => n.props.role === "alert").map(text)).toContain("Couldn't reach the server");
  });

  it("says one quiet line under Only my computers, when there's something it doesn't cover", async () => {
    world.state.me.prefs.screenContent = "local-only";
    view = { value: "local-only", local: [], server: "elsewhere" };
    expect(rows(await open()).length).toBeGreaterThan(0);
    const line = () => all(render(), (n) => n.type === "p").map(text);
    expect(line()).toEqual(["No agent can see your screen then."]);
    expect(screenNote("local-only", { value: "local-only", local: ["a"], server: "elsewhere" })).toBe("Bubble's server isn't on your computer, and it keeps what you send.");
    expect(screenNote("local-only", { value: "local-only", local: ["a"], server: "unknown" })).toBe("If Bubble's server isn't on your computer, it keeps what you send.");
    expect(screenNote("local-only", { value: "local-only", local: ["a"], server: "mine" })).toBeNull();
  });

  it("says what Prefer my computers does, as soon as it's chosen", async () => {
    world.state.me.prefs.screenContent = "prefer-local";
    view = { value: "prefer-local", local: [], server: "mine" };
    await open();
    expect(all(render(), (n) => n.type === "p").map(text)).toEqual(["You're told when something leaves your computers."]);
    expect(screenNote("prefer-local", null)).toBe("You're told when something leaves your computers.");
    expect(screenNote("any", { value: "any", local: [], server: "elsewhere" })).toBeNull();
  });

  it("opens what was seen and done in the app's own window", async () => {
    const page = await open();
    acted.length = 0;
    row(page, "What Bubble saw and did").props.onClick();
    expect(acted).toEqual([["openSeen"]]);
  });
});

describe("paced", () => {
  it("sends at once, then no more than once in 100 ms, never dropping the last", async () => {
    const sent: number[] = [];
    const send = paced((v: number) => sent.push(v));
    send(1);
    send(2);
    send(3);
    expect(sent).toEqual([1]);
    await vi.advanceTimersByTimeAsync(100);
    expect(sent).toEqual([1, 3]);
    await vi.advanceTimersByTimeAsync(300);
    send(4);
    expect(sent).toEqual([1, 3, 4]);
  });
});

describe("“Hey Bubble”", () => {
  type Hey = NonNullable<DesktopSettingsState["heyBubble"]>;
  const hey = (patch: Partial<Hey> = {}): Hey => ({ on: false, can: true, listening: false, overSound: true, problem: null, note: null, fix: false, ...patch });
  const name = "Listen for “Hey Bubble”";
  const at = async (heyBubble: Hey) => {
    state = mac({ heyBubble });
    const page = await open();
    acted.length = 0;
    return page;
  };

  it("is one row after Tuck away, and not there for an app that says nothing of it", async () => {
    const names = rows(await at(hey())).map(text);
    expect(names[names.findIndex((n) => n.includes("Tuck away")) + 1]).toContain(name);
    h.slots = [];
    state = mac();
    expect(row(await open(), name)).toBeUndefined();
  });

  it("asks the app to turn it on and off, and waits for the answer", async () => {
    const page = await at(hey());
    const toggle = button(page, name);
    expect(toggle.props).toMatchObject({ role: "switch", "aria-checked": false, disabled: false });
    let answer!: () => void;
    act.mockImplementationOnce((...action: unknown[]) => (acted.push(action), new Promise((resolve) => (answer = () => resolve(state)))));
    toggle.props.onClick();
    // a second click while the app's question is up says nothing more
    button(render(), name).props.onClick();
    expect(acted).toEqual([["heyBubble", true]]);
    answer();
    await settle();
    h.slots = [];
    const on = await at(hey({ on: true, listening: true }));
    button(on, name).props.onClick();
    expect(acted).toEqual([["heyBubble", false]]);
  });

  it("has a switch for other apps' sound right under it, only while it's on", async () => {
    const over = "Listen while other apps play sound";
    expect(row(await at(hey()), over)).toBeUndefined();
    h.slots = [];
    const page = await at(hey({ on: true }));
    const names = rows(page).map(text);
    expect(names[names.findIndex((n) => n.includes(name)) + 1]).toContain(over);
    expect(button(page, over).props).toMatchObject({ role: "switch", "aria-checked": true });
    button(page, over).props.onClick();
    expect(acted).toEqual([["heyBubbleOverSound", false]]);
    await settle();
    h.slots = [];
    const off = await at(hey({ on: true, overSound: false }));
    expect(button(off, over).props["aria-checked"]).toBe(false);
    button(off, over).props.onClick();
    expect(acted).toEqual([["heyBubbleOverSound", true]]);
  });

  it("works while the bubble is hidden", async () => {
    state = mac({ heyBubble: hey(), bubble: { ...mac().bubble, shown: false } });
    expect(button(await open(), name).props.disabled).toBeFalsy();
  });

  it("is off and says why where it can't", async () => {
    const page = await at(hey({ can: false, problem: "Not on Windows yet" }));
    expect(button(page, name).props.disabled).toBe(true);
    expect(text(row(page, name))).toContain("Not on Windows yet");
    expect(all([row(page, name)], (n) => n.type === "button")).toHaveLength(1);
  });

  it("says what will pass, with nothing to click", async () => {
    const page = await at(hey({ on: true, note: "Another app is using the microphone" }));
    expect(text(row(page, name))).toContain("Another app is using the microphone");
    expect(all([row(page, name)], (n) => n.type === "button")).toHaveLength(1);
  });

  it("leads to the right setting from the row's words", async () => {
    const page = await at(hey({ on: true, problem: "Turn on the microphone", fix: true }));
    const words = all([row(page, name)], (n) => n.type === "button" && n.props.role !== "switch");
    expect(words).toHaveLength(1);
    expect(text(words[0])).toContain("Turn on the microphone");
    words[0].props.onClick();
    expect(acted).toEqual([["fixHeyBubble"]]);
  });
});
