import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isValidElement } from "react";
import { api, uploadFile } from "../api.ts";
import { useStore, type ComputerInfo } from "../store.ts";
import { resolveComputer } from "../agentComputer.ts";
import { Composer } from "./ChannelView.tsx";
import { AgentDetail, mergeSavedFields, type NodeInfo } from "./AgentSettings.tsx";
import { SetupTab } from "./AgentSetup.tsx";
import { EffortList, ModelChip, ModelList, ModelRows } from "../components/ModelMenu.tsx";
import { modelValue } from "../agentPages.ts";
import { AGENT_NAMES, CreateAgent, ImportAgent, autoHandle, nameProblem, runsOnLine, sampleGreeting, suggestName } from "./CreateAgent.tsx";
import { openDm } from "../openDm.ts";
import { setChannelPrefs } from "../components/Channels.tsx";
import { BackgroundPanel } from "./AgentBackground.tsx";
import { AskBeforePage } from "./settings/workspace.tsx";
import { LiveScreen, ScreenThumb } from "../components/Screen.tsx";
import { mayLeave } from "../router.ts";
import type { Agent } from "@bubble-ai/core";
import type { GhostAppearance } from "@bubble-ai/core/src/appearance.ts";

// Run component handlers and effects without adding a DOM/test-renderer dependency.
// Child elements stay unrendered; each mounted component has its own hook state.
const hooks = vi.hoisted(() => ({ active: null as any }));
vi.mock("react", async (original) => {
  const real = await original<typeof import("react")>();
  const slot = () => {
    const h = hooks.active;
    const i = h.index++;
    return [h, i] as const;
  };
  return {
    ...real,
    useState(initial: any) {
      const [h, i] = slot();
      if (!(i in h.values)) h.values[i] = typeof initial === "function" ? initial() : initial;
      return [h.values[i], (value: any) => {
        const next = typeof value === "function" ? value(h.values[i]) : value;
        if (!Object.is(next, h.values[i])) h.changed = true;
        h.values[i] = next;
      }];
    },
    useRef(initial: any) {
      const [h, i] = slot();
      return h.values[i] ??= { current: initial };
    },
    useEffect(effect: any, deps?: any[]) {
      const [h, i] = slot();
      if (!h.values[i] || !deps || deps.some((d, n) => !Object.is(d, h.values[i].deps[n]))) {
        h.effects.push(() => {
          h.values[i]?.cleanup?.();
          h.values[i] = { deps, cleanup: effect() };
        });
      }
    },
    useMemo: (fn: any) => fn(),
    useCallback: (fn: any) => fn,
    useSyncExternalStore: (_subscribe: any, get: any) => get(),
    useImperativeHandle: () => {},
  };
});
vi.mock("../store.ts", async (original) => {
  const real = await original<typeof import("../store.ts")>();
  return {
    ...real,
    useStore: Object.assign((select: any) => select(real.useStore.getState()), real.useStore),
    usePrefs: () => ({ sendWith: "enter", experience: "advanced" }),
  };
});
// these tests pick where agents run (Advanced)
vi.mock("../computerMode.ts", () => ({ useComputerMode: () => ({ advanced: true, sharedComputerId: null, loaded: true }) }));
vi.mock("../api.ts", () => ({ api: vi.fn(), uploadFile: vi.fn(), getToken: () => "token", fileUrl: (id: string) => id, ApiError: class extends Error {} }));
vi.mock("../openDm.ts", async (original) => ({ ...(await original<typeof import("../openDm.ts")>()), openDm: vi.fn(async () => {}) }));
vi.mock("../theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false }));
vi.mock("../markdown.ts", () => ({ renderMarkdown: (s: string) => s }));
vi.mock("../voice/live.ts", () => ({ useLive: Object.assign((select: (s: any) => any) => select({ call: null, record: null }), { setState: vi.fn() }) }));
const novnc = vi.hoisted(() => ({ construct: vi.fn() }));
vi.mock("@novnc/novnc", () => ({ default: class { constructor(...args: any[]) { novnc.construct(...args); } } }));

type El = { type: any; props: any };
function find(tree: any, test: (el: El) => boolean): El | undefined {
  if (Array.isArray(tree)) return tree.map((child) => find(child, test)).find(Boolean);
  if (!isValidElement(tree)) return;
  const el = tree as El;
  return test(el) ? el : find(el.props.children, test);
}
const field = (tree: any, label: string) => find(tree, (el) => el.props["aria-label"] === label)!;
const named = (tree: any, name: string) => find(tree, (el) => el.type.name === name)!;
interface Mounted { tree: any; render(): any; dispose(): void }
function mount(render: () => any): Mounted {
  const h = { index: 0, values: [] as any[], effects: [] as (() => void)[], changed: false };
  const m = {
    tree: null as any,
    render() {
      for (let n = 0; n < 15; n++) {
        h.index = 0;
        h.changed = false;
        hooks.active = h;
        m.tree = render();
        h.effects.splice(0).forEach((effect) => effect());
        if (!h.changed) return m.tree;
      }
      throw new Error("Component did not settle");
    },
    dispose() { h.values.forEach((v) => v?.cleanup?.()); },
  };
  mounts.push(m);
  m.render();
  return m;
}
const mounts: Mounted[] = [];
const initial = useStore.getState();
const deferred = <T = any>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const tick = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
const agent = { id: "a", name: "Agent", handle: "agent", harness: "claude-code", settings: {}, nodeId: "node" } as Agent;
const device = (id: string, role: NodeInfo["role"] = "vms"): NodeInfo => ({ id, name: id, mine: true, online: true, agents: [], role, capabilities: { platform: "linux", arch: "arm64", screen: { ok: false, detail: "off" }, vm: { ok: true, detail: "ready" } } });
const computer = { id: "desk", name: "Desk", nodeId: "node", kind: "vm", online: true, transport: "vnc", agents: [], workspaceId: "ws", config: {}, status: "ready", statusText: "", controller: null, help: null, createdAt: "2026-01-01", ownerId: null, paused: false, activity: null } as unknown as ComputerInfo;
beforeEach(() => {
  vi.clearAllMocks();
  // a desktop-wide window (phone widths are tried on their own below); other media queries match
  vi.stubGlobal("window", Object.assign(new EventTarget(), { matchMedia: (q: string) => ({ matches: !/max-width/.test(q) }) }));
  vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));
  vi.stubGlobal("location", { protocol: "http:", host: "localhost", href: "http://localhost/#/agents/a/instructions", origin: "http://localhost", pathname: "/", search: "", hash: "#/agents/a/instructions" });
  vi.stubGlobal("alert", vi.fn());
  vi.stubGlobal("confirm", vi.fn(() => false));
  vi.mocked(api).mockImplementation(() => new Promise(() => {}));
  useStore.setState({ ...initial, agents: [], channels: [], computers: [], refreshAgents: vi.fn(async () => {}), refreshComputers: vi.fn(async () => {}), refreshChannels: vi.fn(async () => {}) }, true);
});
afterEach(() => {
  mounts.splice(0).forEach((m) => m.dispose());
  useStore.setState(initial, true);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("composer regressions", () => {
  it("W4: isolates channel/thread drafts and restores failures alongside newer input", async () => {
    let channelId = "w4-a";
    let threadId: string | undefined;
    const m = mount(() => Composer({ channelId, threadId, placeholder: "Message" }));
    field(m.tree, "Message").props.onChange({ target: { value: "first", selectionStart: 5 } });
    const upload = deferred();
    vi.mocked(uploadFile).mockReturnValueOnce(upload.promise);
    const attaching = find(m.render(), (el) => el.type === "input")!.props.onChange({ target: { files: [{ name: "one" }], value: "" } });
    upload.resolve({ id: "f1", name: "one" });
    await tick();
    await attaching;
    channelId = "w4-b";
    expect(field(m.render(), "Message").props.value).toBe("");
    expect(field(m.tree, "Remove one")).toBeUndefined();
    channelId = "w4-a";
    threadId = "thread";
    expect(field(m.render(), "Message").props.value).toBe("");
    field(m.tree, "Message").props.onChange({ target: { value: "reply", selectionStart: 5 } });
    threadId = undefined;
    expect(field(m.render(), "Message").props.value).toBe("first");
    expect(field(m.tree, "Remove one")).toBeDefined();
    const sent = deferred();
    vi.mocked(api).mockReturnValueOnce(sent.promise);
    const sending = field(m.tree, "Send").props.onClick();
    field(m.render(), "Message").props.onChange({ target: { value: "newer", selectionStart: 5 } });
    channelId = "w4-b";
    m.render();
    sent.reject(new Error("send failed"));
    await sending;
    expect(field(m.render(), "Message").props.value).toBe("");
    channelId = "w4-a";
    expect(field(m.render(), "Message").props.value).toBe("first\nnewer");
    expect(field(m.tree, "Remove one")).toBeDefined();
    m.dispose();
    const again = mount(() => Composer({ channelId, placeholder: "Message" }));
    expect(field(again.tree, "Message").props.value).toBe("first\nnewer");
  });

  it("W23: blocks sends during concurrent uploads and admits at most 20 files", async () => {
    const m = mount(() => Composer({ channelId: "w23", placeholder: "Message" }));
    field(m.tree, "Message").props.onChange({ target: { value: "hello", selectionStart: 5 } });
    const up = deferred();
    vi.mocked(uploadFile).mockReturnValueOnce(up.promise).mockImplementation(async (f) => ({ id: f.name, name: f.name } as any));
    const drop = (files: any[]) => find(m.render(), (el) => !!el.props.onDrop)!.props.onDrop({ preventDefault() {}, dataTransfer: { files } });
    const first = drop([{ name: "one" }]);
    expect(field(m.render(), "Send").props.disabled).toBe(true);
    await field(m.tree, "Send").props.onClick();
    expect(api).not.toHaveBeenCalled();
    const more = drop(Array.from({ length: 21 }, (_, i) => ({ name: `f${i}` })));
    await more;
    expect(uploadFile).toHaveBeenCalledTimes(20);
    expect(find(m.render(), (el) => el.props.children === "Attach up to 20 files per message.")).toBeDefined();
    up.resolve({ id: "one", name: "one" });
    await first;
    expect(field(m.render(), "Send").props.disabled).toBe(false);
    vi.mocked(api).mockResolvedValueOnce({});
    await field(m.tree, "Send").props.onClick();
    expect(vi.mocked(api).mock.calls.at(-1)?.[2]).toMatchObject({ fileIds: expect.any(Array) });
    expect((vi.mocked(api).mock.calls.at(-1)?.[2] as any).fileIds).toHaveLength(20);
  });
});

describe("settings regressions", () => {
  it("W9: follows incoming fields unless they differ from the previous saved snapshot", () => {
    const previous = { instructions: "old", role: "Engineer", notes: "old notes" };
    const saved = { instructions: "remote", role: "Researcher", notes: "remote notes" };
    expect(mergeSavedFields(previous, previous, saved)).toEqual(saved);
    expect(mergeSavedFields({ ...previous, role: "My edit" }, previous, saved)).toEqual({ ...saved, role: "My edit" });
    expect(mergeSavedFields({ model: "old", effort: "high", fast: false }, { model: "old", effort: "low", fast: false }, { model: "new", effort: "medium", fast: true })).toEqual({ model: "new", effort: "high", fast: true });
  });

  it("W9: keeps untouched editors clean on remote saves and preserves an edited field", () => {
    let current = { ...agent, instructions: "old", settings: { role: "Engineer", roleNotes: "old notes" } };
    const detail = mount(() => AgentDetail({ agent: current, nodes: [], tab: "instructions" }));
    const panel = named(detail.tree, "InstructionsPanel");
    const dirty = vi.fn();
    const m = mount(() => panel.type({ ...panel.props, agent: current, onDirty: dirty }));
    current = { ...current, instructions: "remote", settings: { role: "Researcher", roleNotes: "remote notes" } };
    m.render();
    expect(field(m.tree, "Instructions").props.value).toBe("remote");
    expect(field(m.tree, "What the role covers").props.value).toBe("remote notes");
    expect(dirty).toHaveBeenLastCalledWith(false);
    // the one-line role is edited under the agent's name now; this part keeps what the role covers
    field(m.tree, "What the role covers").props.onChange({ target: { value: "My edit" } });
    m.render();
    current = { ...current, instructions: "new remote", settings: { role: "Designer", roleNotes: "new notes" } };
    m.render();
    expect(field(m.tree, "Instructions").props.value).toBe("new remote");
    expect(field(m.tree, "What the role covers").props.value).toBe("My edit");
    expect(dirty).toHaveBeenLastCalledWith(true);
  });

  it("W3: guards navigation and unload while any panel is dirty, and cleans up", () => {
    const m = mount(() => AgentDetail({ agent, nodes: [], tab: "instructions" }));
    named(m.tree, "InstructionsPanel").props.onDirty(true);
    m.render();
    expect(mayLeave()).toBe(false);
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("unsaved changes"));
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
    const clickLink = (hash: string) => {
      const click = new Event("click", { cancelable: true });
      Object.defineProperties(click, { button: { value: 0 }, target: { value: { closest: () => ({ href: `http://localhost/${hash}`, hasAttribute: () => false }) } } });
      document.dispatchEvent(click);
      return click;
    };
    expect(clickLink("#/agents/a/model").defaultPrevented).toBe(false);
    expect(clickLink("#/agents/other").defaultPrevented).toBe(true);
    named(m.tree, "InstructionsPanel").props.onDirty(false);
    m.render();
    expect(mayLeave()).toBe(true);
    const clean = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(clean);
    expect(clean.defaultPrevented).toBe(false);
  });

  it("W10: retains a failed background scope draft and clears it after success", async () => {
    vi.mocked(api).mockImplementation(async (method, path) => {
      if (method === "GET" && path.endsWith("/background")) return { background: { enabled: true, focus: "saved", everyMinutes: 60 }, followups: [], sources: [], usage: { checksToday: 0, todayTokens: null, weekTokens: null } };
      return { agents: [], models: [] };
    });
    const m = mount(() => BackgroundPanel({ agent, active: true }));
    await tick();
    const words = () => field(m.render(), "What it looks at");
    const button = (text: string) => find(m.render(), (el) => el.type.name === "PillButton" && el.props.children === text);
    expect(words().props.value).toBe("saved");
    // nothing to save yet: no Save button
    expect(button("Save")).toBeUndefined();
    words().props.onChange({ target: { value: "local scope" } });
    vi.mocked(api).mockRejectedValueOnce(new Error("scope failed"));
    button("Save")!.props.onClick();
    await tick();
    expect(words().props.value).toBe("local scope");
    expect(find(m.render(), (el) => el.props.text === "scope failed")).toBeDefined();
    button("Save")!.props.onClick();
    await tick();
    expect(words().props.value).toBe("saved");
    expect(button("Save")).toBeUndefined();
  });

  it("W13: rolls back channel preferences and unread state and reports the failure", async () => {
    const ch = { id: "ch", starred: false, notify: "default", unread: 3 } as any;
    useStore.setState({ channels: [ch] });
    const request = deferred();
    vi.mocked(api).mockReturnValueOnce(request.promise);
    const saving = setChannelPrefs(ch, { starred: true, notify: "mute" });
    expect(useStore.getState().channels[0]).toMatchObject({ starred: true, notify: "mute", unread: 0 });
    request.reject(new Error("prefs failed"));
    await saving;
    expect(useStore.getState().channels[0]).toEqual(ch);
    expect(alert).toHaveBeenCalledWith("prefs failed");
  });

  it("W13: leaves the saved approval policy selected after a failed save", async () => {
    const policy = { askBefore: ["send"], maxHops: 5, defaultAccess: "edit" };
    vi.mocked(api).mockResolvedValueOnce(policy);
    const m = mount(AskBeforePage);
    await tick();
    const checked = () => find(m.render(), (el) => el.type.name === "Toggle" && el.props.label === "Send messages")!;
    expect(checked().props.on).toBe(true);
    vi.mocked(api).mockRejectedValueOnce(new Error("policy failed"));
    await checked().props.onChange(false);
    expect(checked().props.on).toBe(true);
    expect(find(m.tree, (el) => el.props.children === "policy failed")).toBeDefined();
  });
});

describe("creation regressions", () => {
  it("W14: lets the hub choose VM resources", async () => {
    vi.mocked(api).mockResolvedValueOnce(computer);
    expect(await resolveComputer({ kind: "vm" }, "node", "Agent")).toBe("desk");
    expect(api).toHaveBeenCalledWith("POST", "/api/computers", { kind: "vm", nodeId: "node", name: "Agent's desk" });
  });

  it("W15: resolves each placement and skips completed imports on retry", async () => {
    const nodes = [device("node"), device("headless", "headless")].map((n, i) => ({ ...n, discovered: [{ key: `key${i}`, name: `Agent ${i}`, harness: "claude-code" }] } as NodeInfo));
    let fail = true;
    vi.mocked(api).mockImplementation(async (method, path, body: any) => {
      if (method === "POST" && path === "/api/computers") return computer;
      if (method === "GET" && path === "/api/computers") return [computer];
      if (path === "/api/agents/import") {
        if (body.nodeId === "headless" && fail) throw new Error("import failed");
        return { ...agent, id: body.nodeId, name: body.key, handle: body.handle };
      }
      return {};
    });
    const close = vi.fn();
    const m = mount(() => ImportAgent({ nodes, onClose: close, onInvite() {} }));
    const bringAll = () => find(m.render(), (el) => el.type.name === "Button" && el.props.onClick?.name === "bringAll")!;
    await bringAll().props.onClick();
    const imports = () => vi.mocked(api).mock.calls.filter((c) => c[1] === "/api/agents/import");
    expect(imports()[0][2]).toMatchObject({ computerId: "desk", runIn: "computer", headless: false });
    expect(imports()[1][2]).toMatchObject({ computerId: null, headless: true });
    expect(close).not.toHaveBeenCalled();
    fail = false;
    await bringAll().props.onClick();
    expect(imports().filter((c) => (c[2] as any).nodeId === "node")).toHaveLength(1);
    expect(imports().filter((c) => (c[2] as any).nodeId === "headless")).toHaveLength(2);
    expect(close).toHaveBeenCalledOnce();
  });

  it("W16: reuses a VM when creating the agent fails, including its runtime placement", async () => {
    let fail = true;
    vi.mocked(api).mockImplementation(async (method, path) => {
      if (path === "/api/settings/agent-defaults") throw new Error("no defaults");
      if (method === "POST" && path === "/api/computers") return computer;
      if (method === "POST" && path === "/api/agents") {
        if (fail) throw new Error("create failed");
        return agent;
      }
      return [];
    });
    const m = mount(() => CreateAgent({ nodes: [device("node")], onClose() {} }));
    await tick();
    field(m.render(), "Name").props.onChange({ target: { value: "Agent" } });
    const submit = () => find(m.render(), (el) => el.type === "form")!.props.onSubmit({ preventDefault() {} });
    submit();
    await tick();
    fail = false;
    submit();
    await tick();
    expect(vi.mocked(api).mock.calls.filter((c) => c[0] === "POST" && c[1] === "/api/computers")).toHaveLength(1);
    const creates = vi.mocked(api).mock.calls.filter((c) => c[0] === "POST" && c[1] === "/api/agents");
    expect(creates).toHaveLength(2);
    for (const call of creates) expect(call[2]).toMatchObject({ computerId: "desk", settings: { runIn: "computer" } });
  });
});

describe("new agent sheet", () => {
  const nova = { ...agent, id: "nova", name: "Nova", handle: "nova" };
  const hub = (extra: (method: string, path: string, body: any) => any = () => undefined) =>
    vi.mocked(api).mockImplementation(async (method, path, body) => {
      const special = extra(method, path, body);
      if (special !== undefined) return special;
      if (path === "/api/settings/agent-defaults") return { harness: "codex", model: null, computer: "shared", nodeId: null };
      if (method === "POST" && path === "/api/agents") return { ...agent, id: "new" };
      return [];
    });
  const creates = () => vi.mocked(api).mock.calls.filter((c) => c[0] === "POST" && c[1] === "/api/agents");
  const submit = (m: Mounted) => find(m.render(), (el) => el.type === "form")!.props.onSubmit({ preventDefault() {} });
  const createButton = (m: Mounted) => find(m.render(), (el) => el.type.name === "Button" && el.props.type === "submit")!;
  const textButton = (m: Mounted, text: string) => find(m.render(), (el) => el.type === "button" && el.props.children === text)!;
  const moreOptions = (m: Mounted) => find(m.render(), (el) => el.type === "button" && el.props.className === "na-more")!;
  const alertLine = (m: Mounted) => find(m.render(), (el) => el.props.role === "alert")?.props.children;

  it("suggests a name nobody has, and numbers one once they are all used", () => {
    expect(suggestName([], () => 0)).toBe(AGENT_NAMES[0]);
    expect(suggestName([], () => 0.9999)).toBe(AGENT_NAMES.at(-1));
    expect(suggestName([{ name: "Other", handle: AGENT_NAMES[0].toLowerCase() }], () => 0)).toBe(AGENT_NAMES[1]);
    // a renamed agent still counts by its name
    expect(suggestName([{ name: AGENT_NAMES[0], handle: "helper" }], () => 0)).toBe(AGENT_NAMES[1]);
    const all = AGENT_NAMES.map((name) => ({ name, handle: name.toLowerCase() }));
    expect(suggestName(all, () => 0)).toBe(`${AGENT_NAMES[0]} 2`);
  });

  it("picks a free handle from the name, and says in one line what is wrong", () => {
    expect(autoHandle("Nova", [])).toBe("nova");
    expect(autoHandle("Nova", ["nova", "nova-2"])).toBe("nova-3");
    expect(autoHandle("Build & Ship", [])).toBe("build-ship");
    expect(autoHandle("123", ["agent"])).toBe("agent-2");
    expect(autoHandle("a".repeat(40), ["a".repeat(32)])).toMatch(/^a{28}-2$/);
    expect(nameProblem("", "", [nova])).toBeNull();
    expect(nameProblem("Juno", "", [nova])).toBeNull();
    expect(nameProblem(" nova ", "", [nova])).toBe("nova is already here.");
    expect(nameProblem("Juno", "nova", [nova])).toBe("@nova is taken.");
    // a handle typed by hand settles it, even for a name another agent has
    expect(nameProblem("Nova", "nova-two", [nova])).toBeNull();
  });

  it("opens with everything filled in, and one tap on Create makes it on your defaults", async () => {
    useStore.setState({ agents: [nova] });
    hub();
    const close = vi.fn();
    const m = mount(() => CreateAgent({ nodes: [device("node")], onClose: close }));
    await tick();
    m.render();
    const suggested = field(m.tree, "Name").props.value as string;
    expect(AGENT_NAMES).toContain(suggested);
    expect(suggested).not.toBe("Nova");
    // in view: who it is, its look rows, its AI and model, and where it runs
    for (const label of ["Handle", "Model"]) expect(field(m.tree, label)).toBeDefined();
    // template, role and effort moved under More options
    for (const label of ["What it does", "Effort", "Start from"]) expect(field(m.tree, label)).toBeUndefined();
    expect(named(m.tree, "LookRows")).toBeDefined();
    // the rest is folded under More options, whose closed row says what's picked
    expect(field(m.tree, "Instructions")).toBeUndefined();
    expect(named(m.tree, "PlacePicker")).toBeUndefined();
    const more = moreOptions(m);
    expect(more.props["aria-expanded"]).toBe(false);
    expect(find(more.props.children, (el) => el.props.className === "na-more-sum")!.props.children).toMatch(/^Computer: The shared computer( · Only me)?$/);
    more.props.onClick();
    expect(field(m.render(), "Instructions")).toBeDefined();
    for (const label of ["What it does", "Effort", "Start from"]) expect(field(m.tree, label)).toBeDefined();
    expect(named(m.tree, "PlacePicker").props.value).toEqual({ kind: "auto" });
    // the defaults' AI is the one picked, and every AI it can run with is in the picker
    const ai = named(m.tree, "AiPicker");
    expect(ai.props.value).toBe("codex");
    expect(ai.props.list.map((h: { id: string }) => h.id)).toEqual(expect.arrayContaining(["claude-code", "codex"]));
    expect(createButton(m).props.disabled).toBe(false);
    submit(m);
    await tick();
    expect(creates()).toHaveLength(1);
    const body = creates()[0][2] as any;
    expect(body).toMatchObject({ name: suggested, handle: suggested.toLowerCase(), instructions: "", useDefaults: true, settings: { appearance: named(m.tree, "Ghost").props.look } });
    expect(body.settings.appearance).toMatchObject({ bubble: "round", parts: true });
    expect(body).not.toHaveProperty("harness");
    expect(body).not.toHaveProperty("computerId");
    // then straight to its chat, where it says hello
    expect(close).toHaveBeenCalledOnce();
    expect(openDm).toHaveBeenCalledWith("new");
  });

  it("shows what it will say first, and changes it as things are picked", () => {
    expect(sampleGreeting({ name: "Nova", role: "", apps: [], instructions: "" })).toBe("Hi, I'm Nova. What should I start on?");
    expect(sampleGreeting({ name: "Nova", role: "Keep my days on track.", apps: ["Gmail", "Slack"], instructions: "Be brief" })).toBe("Hi, I'm Nova. I'm here to keep your days on track. I can use Gmail and Slack. I've read your instructions. What should I start on?");
    expect(sampleGreeting({ name: "", role: "", apps: ["A", "B", "C", "D", "E"], instructions: "" })).toContain("I can use A, B and C and 2 more.");
  });

  it("gives the bubble another look on a click, and the look editor's picks go with it", async () => {
    hub();
    const random = vi.spyOn(Math, "random").mockReturnValue(0.05);
    const m = mount(() => CreateAgent({ nodes: [], onClose() {} }));
    await tick();
    const before = named(m.render(), "Ghost").props.look;
    random.mockReturnValue(0.95);
    field(m.tree, "Change its look").props.onClick();
    const after = named(m.render(), "Ghost").props.look;
    expect(after.bubble).not.toBe(before.bubble);
    // an eye style picked in the look's options
    named(m.render(), "LookRows").props.onChange({ ...after, eyes: "wink" });
    const worn = named(m.render(), "Ghost").props.look;
    expect(worn.eyes).toBe("wink");
    submit(m);
    await tick();
    expect(creates()[0][2]).toMatchObject({ settings: { appearance: worn } });
  });

  it("on a phone, its look is a small preview that opens the editor, with the look rows under the name", async () => {
    vi.stubGlobal("window", Object.assign(new EventTarget(), { matchMedia: () => ({ matches: true }) }));
    hub();
    const m = mount(() => CreateAgent({ nodes: [], onClose() {} }));
    await tick();
    const tree = m.render();
    expect(named(tree, "LookRows")).toBeDefined();
    expect(named(tree, "Ghost").props.size).toBeLessThan(100);
    // the title and close come first on a phone
    expect(find(tree, (el) => el.type === "h1")!.props.children).toBe("New agent");
    field(tree, "Change its look").props.onClick();
    expect(named(m.render(), "LookEditorScreen")).toBeDefined();
  });

  it("marks an AI that isn't installed on the device, and installs it from there", async () => {
    const mac = { ...device("mac"), harnesses: [{ id: "codex", accounts: { default: true } }] } as unknown as NodeInfo;
    hub();
    const m = mount(() => CreateAgent({ nodes: [mac], onClose() {} }));
    await tick();
    const choice = (id: string) => named(m.render(), "AiPicker").props.list.find((h: { id: string }) => h.id === id);
    expect(choice("kimi").notInstalled).toBe(true);
    expect(choice("codex").notInstalled).toBe(false);
    // the installed one comes first
    expect(named(m.tree, "AiPicker").props.list[0].id).toBe("codex");
    named(m.tree, "AiPicker").props.onPick("kimi");
    const install = find(m.render(), (e) => e.type?.name === "Button" && Array.isArray(e.props.children) && e.props.children.includes("Install"));
    expect(install).toBeDefined();
    vi.mocked(api).mockImplementation(async () => ({}));
    install!.props.onClick();
    await tick();
    expect(vi.mocked(api).mock.calls).toContainEqual(["POST", "/api/nodes/mac/install", { harness: "kimi" }]);
  });

  it("silently takes a free handle when the name's own is in use, and stops a name another agent has", async () => {
    useStore.setState({ agents: [{ ...nova, name: "Research" }] });
    hub();
    const m = mount(() => CreateAgent({ nodes: [], onClose() {} }));
    await tick();
    field(m.render(), "Name").props.onChange({ target: { value: "research" } });
    expect(alertLine(m)).toBe("research is already here.");
    expect(createButton(m).props.disabled).toBe(true);
    submit(m);
    await tick();
    expect(creates()).toHaveLength(0);
    field(m.render(), "Name").props.onChange({ target: { value: "Nova" } });
    expect(alertLine(m)).toBeUndefined();
    submit(m);
    await tick();
    expect(creates()[0][2]).toMatchObject({ name: "Nova", handle: "nova-2" });
  });

  it("shows a failed create as one line under the name and lets it be tried again", async () => {
    let fail = true;
    hub((method, path) => {
      if (method === "POST" && path === "/api/agents" && fail) throw new Error("handle taken");
    });
    const close = vi.fn();
    const m = mount(() => CreateAgent({ nodes: [], onClose: close }));
    await tick();
    submit(m);
    await tick();
    expect(alertLine(m)).toBe("handle taken");
    expect(close).not.toHaveBeenCalled();
    fail = false;
    submit(m);
    await tick();
    expect(close).toHaveBeenCalledOnce();
  });

  it("sends what was filled in: handle, role, instructions, AI, effort, computer, apps and skills", async () => {
    useStore.setState({ agents: [nova] });
    hub((method, path) => {
      if (path === "/api/connectors") return [{ id: "mail", name: "Mail", allAgents: false, catalogId: "gmail" }];
      if (path === "/api/skills") return [{ id: "sk", name: "Charts", description: "", allAgents: false }];
    });
    const m = mount(() => CreateAgent({ nodes: [device("node")], onClose() {} }));
    await tick();
    m.render();
    // handle rules: tidied as typed, and one line under it when another agent has it
    field(m.tree, "Handle").props.onChange({ target: { value: "9 Nova!" } });
    expect(field(m.render(), "Handle").props.value).toBe("nova-");
    expect(alertLine(m)).toBe("@nova is taken.");
    expect(createButton(m).props.disabled).toBe(true);
    field(m.tree, "Handle").props.onChange({ target: { value: "scout" } });
    expect(alertLine(m)).toBeUndefined();
    field(m.render(), "Name").props.onChange({ target: { value: "Scout" } });
    // template, role and effort are under More options
    moreOptions(m).props.onClick();
    m.render();
    // a template fills in what it does and turns on its apps that are here
    find(m.render(), (el) => el.props.role === "radio" && el.props["aria-checked"] === false && find(el.props.children, (c) => c.props.children === "Work") !== undefined)!.props.onClick();
    expect(field(m.render(), "What it does").props.value).toBe("Keep work moving");
    field(m.render(), "What it does").props.onChange({ target: { value: "Finds things" } });
    // pick the AI and its effort here
    named(m.render(), "AiPicker").props.onPick("claude-code");
    field(m.render(), "Effort").props.onChange({ target: { value: "high" } });
    expect(find(m.render(), (el) => el.type.name === "Chip" && el.props.children === "Mail")!.props.on).toBe(true);
    field(m.render(), "Instructions").props.onChange({ target: { value: "Look twice." } });
    find(m.render(), (el) => el.type.name === "Chip" && el.props.children === "Charts")!.props.onClick();
    named(m.render(), "PlacePicker").props.onChange({ kind: "headless" });
    moreOptions(m).props.onClick();
    expect(find(moreOptions(m).props.children, (el) => el.props.className === "na-more-sum")!.props.children).toBe("Instructions · Computer: No computer · 1 app · 1 skill · Only me");
    submit(m);
    await tick();
    expect(creates()[0][2]).toMatchObject({ name: "Scout", handle: "scout", instructions: "Look twice.", harness: "claude-code", nodeId: "node", computerId: null, settings: { role: "Finds things", headless: true, effort: "high" } });
    expect(creates()[0][2]).not.toHaveProperty("useDefaults");
    expect(api).toHaveBeenCalledWith("PUT", "/api/connectors/mail/agents/new");
    expect(api).toHaveBeenCalledWith("PUT", "/api/skills/sk/agents/new");
  });

  it("an AI picked on Automatic goes with your defaults; a template from the Templates page starts filled in", async () => {
    hub((method, path) => {
      if (path === "/api/connectors") return [{ id: "gh", name: "GitHub", allAgents: false, catalogId: "github" }];
    });
    const m = mount(() => CreateAgent({ nodes: [device("node")], onClose() {}, template: "code" }));
    await tick();
    m.render();
    // its apps are folded under More options, with the role
    expect(find(moreOptions(m).props.children, (el) => el.props.className === "na-more-sum")!.props.children).toContain("1 app");
    moreOptions(m).props.onClick();
    expect(field(m.render(), "What it does").props.value).toBe("Help with my code");
    expect(find(m.render(), (el) => el.type.name === "Chip" && el.props.children === "GitHub")!.props.on).toBe(true);
    named(m.render(), "AiPicker").props.onPick("claude-code");
    submit(m);
    await tick();
    expect(creates()[0][2]).toMatchObject({ useDefaults: true, harness: "claude-code", settings: { role: "Help with my code" } });
  });

  it("keeps the ways to bring an agent in: invite by token, or find one on a device", async () => {
    hub((method, path) => {
      if (method === "POST" && path === "/api/agents/new/token") return { token: "tok" };
    });
    const m = mount(() => CreateAgent({ nodes: [device("node")], onClose() {} }));
    await tick();
    textButton(m, "Bring one in").props.onClick();
    const choice = (text: string) => find(m.render(), (el) => el.type === "button" && !!find(el.props.children, (c) => c.props.children === text))!;
    choice("Find on a device").props.onClick();
    expect(named(m.render(), "ImportAgent")).toBeDefined();
    // "Invite instead" from there lands on the invitation form, with the harness picker open
    named(m.tree, "ImportAgent").props.onInvite();
    expect(named(m.render(), "HarnessGrid")).toBeDefined();
    expect(find(m.tree, (el) => el.type === "h1" && el.props.children === "Invite an agent")).toBeDefined();
    submit(m);
    await tick();
    expect(creates()[0][2]).toMatchObject({ nodeId: null, computerId: null });
    expect(named(m.render(), "ConnectionInstructions").props).toMatchObject({ token: "tok" });
    // opened straight at "Bring one in" (the Agents page's Bring in)
    const direct = mount(() => CreateAgent({ nodes: [], onClose() {}, bringIn: true }));
    expect(find(direct.tree, (el) => el.props.children === "Invite an agent")).toBeDefined();
  });

  it("Make it a team opens the new-team flow, except inside a team being built", async () => {
    hub();
    const close = vi.fn();
    const m = mount(() => CreateAgent({ nodes: [], onClose: close }));
    await tick();
    textButton(m, "Make it a team").props.onClick();
    expect(close).toHaveBeenCalledOnce();
    expect(useStore.getState().channelBrowser).toEqual({ sectionId: null, create: true });
    const inTeam = mount(() => CreateAgent({ nodes: [], onClose() {}, onCreated() {} }));
    expect(textButton(inTeam, "Make it a team")).toBeUndefined();
  });
});

describe("New agent from the + menu (compact)", () => {
  const mac = { ...device("mac"), name: "Maya's MacBook Air", harnesses: [{ id: "codex", accounts: { default: true }, models: [{ id: "gpt-6-luna", label: "GPT-6 Luna" }, { id: "gpt-6.1-sol", label: "GPT-6.1 Sol" }] }] } as unknown as NodeInfo;
  const hub = (defaults: unknown) =>
    vi.mocked(api).mockImplementation(async (method, path) => {
      if (path === "/api/settings/agent-defaults") return defaults;
      if (method === "POST" && path === "/api/agents") return { ...agent, id: "new" };
      return [];
    });
  const creates = () => vi.mocked(api).mock.calls.filter((c) => c[0] === "POST" && c[1] === "/api/agents");
  const submit = (m: Mounted) => find(m.render(), (el) => el.type === "form")!.props.onSubmit({ preventDefault() {} });
  const createButton = (m: Mounted) => find(m.render(), (el) => el.type.name === "Button" && el.props.type === "submit")!;
  const moreOptions = (m: Mounted) => find(m.render(), (el) => el.type === "button" && String(el.props.className).startsWith("na-more"))!;

  it("shows AI app, model and where it runs, with one More options that holds the look and the rest", async () => {
    hub({ harness: "codex", model: "gpt-6-luna", computer: "device", nodeId: "mac" });
    const m = mount(() => CreateAgent({ compact: true, nodes: [mac], onClose() {} }));
    await tick();
    m.render();
    expect(named(m.tree, "AiPicker").props.value).toBe("codex");
    expect(field(m.tree, "Model").props.value).toBe("gpt-6-luna");
    const runs = find(m.tree, (el) => el.type === "button" && String(el.props.title).startsWith("Runs on"))!;
    expect(runs.props.title).toBe("Runs on Maya's MacBook Air directly");
    // exactly one disclosure by that name, and the look, role, instructions and the rest are folded in it
    expect(find(m.tree, (el) => el.type === "button" && el.props["aria-expanded"] !== undefined && String(el.props.className).startsWith("na-more"))).toBeDefined();
    for (const folded of ["LookRows", "PlacePicker"]) expect(named(m.tree, folded)).toBeUndefined();
    for (const label of ["What it does", "Instructions", "Effort"]) expect(field(m.tree, label)).toBeUndefined();
    moreOptions(m).props.onClick();
    m.render();
    expect(named(m.tree, "LookRows")).toBeDefined();
    expect(named(m.tree, "PlacePicker")).toBeDefined();
    for (const label of ["What it does", "Instructions", "Effort", "Start from"]) expect(field(m.tree, label)).toBeDefined();
    // bringing one in and making a team stay reachable
    for (const text of ["Make it a team", "Bring one in"]) expect(find(m.tree, (el) => el.type === "button" && el.props.children === text)).toBeDefined();
  });

  it("creates with the harness and model it shows, sent explicitly", async () => {
    hub({ harness: "codex", model: "gpt-6-luna", computer: "device", nodeId: "mac" });
    const m = mount(() => CreateAgent({ compact: true, nodes: [mac], onClose() {} }));
    await tick();
    m.render();
    // a different model picked in the sheet is the one sent
    field(m.tree, "Model").props.onChange({ target: { value: "gpt-6.1-sol" } });
    m.render();
    submit(m);
    await tick();
    expect(creates()).toHaveLength(1);
    expect(creates()[0][2]).toMatchObject({ useDefaults: true, harness: "codex", model: "gpt-6.1-sol" });
  });

  it("describes a look under More options → Look, keeping the name and model, and creates with it", async () => {
    hub({ harness: "codex", model: "gpt-6-luna", computer: "device", nodeId: "mac" });
    const m = mount(() => CreateAgent({ compact: true, nodes: [mac], onClose() {}, initialName: "Pip" }));
    await tick();
    m.render();
    field(m.tree, "Model").props.onChange({ target: { value: "gpt-6.1-sol" } });
    m.render();
    expect(named(m.tree, "DescribeLook")).toBeUndefined();
    moreOptions(m).props.onClick();
    m.render();
    const describe = named(m.tree, "DescribeLook");
    expect(describe).toBeDefined();
    const described = { color: "#5fe08a", hat: "beanie", parts: true } as const;
    describe.props.onPick(described);
    m.render();
    expect(named(m.tree, "DescribeLook").props.look).toMatchObject(described);
    expect(field(m.tree, "Name").props.value).toBe("Pip");
    expect(field(m.tree, "Model").props.value).toBe("gpt-6.1-sol");
    submit(m);
    await tick();
    expect(creates()[0][2]).toMatchObject({ name: "Pip", model: "gpt-6.1-sol", settings: { appearance: described } });
  });

  it("Auto is sent as Auto (null), never left out for the hub to fill with a saved model", async () => {
    hub({ harness: "codex", model: "gpt-6-luna", computer: "device", nodeId: "mac" });
    const m = mount(() => CreateAgent({ compact: true, nodes: [mac], onClose() {} }));
    await tick();
    m.render();
    expect(field(m.tree, "Model").props.value).toBe("gpt-6-luna");
    field(m.tree, "Model").props.onChange({ target: { value: "" } });
    m.render();
    submit(m);
    await tick();
    expect(creates()[0][2]).toMatchObject({ useDefaults: true, harness: "codex", model: null });
    expect(creates()[0][2]).toHaveProperty("model", null);
  });

  it("switching AI app shows that app's saved model, and sends what it shows", async () => {
    const both = { ...mac, harnesses: [...(mac.harnesses ?? []), { id: "hermes", accounts: { default: true }, models: [{ id: "hermes-4", label: "Hermes 4" }] }] } as unknown as NodeInfo;
    hub({ harness: "codex", model: "gpt-6-luna", computer: "device", nodeId: "mac", models: { hermes: "hermes-4" } });
    const m = mount(() => CreateAgent({ compact: true, nodes: [both], onClose() {} }));
    await tick();
    m.render();
    named(m.tree, "AiPicker").props.onPick("hermes");
    m.render();
    // the model saved for Hermes is the one shown, not a blank "Auto" hiding it
    expect(field(m.tree, "Model").props.value).toBe("hermes-4");
    // picking Auto there really is Auto
    field(m.tree, "Model").props.onChange({ target: { value: "" } });
    m.render();
    submit(m);
    await tick();
    expect(creates()[0][2]).toMatchObject({ harness: "hermes", model: null });
  });

  it("an AI app with nothing saved starts on Auto and sends null", async () => {
    const both = { ...mac, harnesses: [...(mac.harnesses ?? []), { id: "hermes", accounts: { default: true }, models: [{ id: "hermes-4", label: "Hermes 4" }] }] } as unknown as NodeInfo;
    hub({ harness: "codex", model: "gpt-6-luna", computer: "device", nodeId: "mac" });
    const m = mount(() => CreateAgent({ compact: true, nodes: [both], onClose() {} }));
    await tick();
    m.render();
    named(m.tree, "AiPicker").props.onPick("hermes");
    m.render();
    expect(field(m.tree, "Model").props.value).toBe("");
    submit(m);
    await tick();
    expect(creates()[0][2]).toMatchObject({ harness: "hermes", model: null });
  });

  it("with no default AI, asks for one: nothing is picked unseen and Create waits", async () => {
    hub({ harness: null, model: null, computer: "none", nodeId: null });
    const m = mount(() => CreateAgent({ compact: true, nodes: [device("bare")], onClose() {} }));
    await tick();
    m.render();
    const ai = named(m.tree, "AiPicker");
    expect(ai.props.value).toBe("");
    expect(ai.props.placeholder).toBe("Choose an AI app…");
    expect(field(m.tree, "Model").props.disabled).toBe(true);
    expect(createButton(m).props.disabled).toBe(true);
    submit(m);
    await tick();
    expect(creates()).toHaveLength(0);
    named(m.tree, "AiPicker").props.onPick("claude-code");
    m.render();
    expect(named(m.tree, "AiPicker").props.value).toBe("claude-code");
    expect(createButton(m).props.disabled).toBe(false);
    submit(m);
    await tick();
    expect(creates()[0][2]).toMatchObject({ harness: "claude-code" });
  });

  it("keeps the name, look, AI and model when More options opens", async () => {
    hub({ harness: "codex", model: null, computer: "device", nodeId: "mac" });
    const m = mount(() => CreateAgent({ compact: true, nodes: [mac], onClose() {}, initialName: "Pip" }));
    await tick();
    m.render();
    field(m.tree, "Name").props.onChange({ target: { value: "Rowan" } });
    field(m.render(), "Model").props.onChange({ target: { value: "gpt-6.1-sol" } });
    const look = named(m.render(), "Ghost").props.look;
    moreOptions(m).props.onClick();
    m.render();
    expect(field(m.tree, "Name").props.value).toBe("Rowan");
    expect(field(m.tree, "Model").props.value).toBe("gpt-6.1-sol");
    expect(named(m.tree, "AiPicker").props.value).toBe("codex");
    expect(named(m.tree, "Ghost").props.look).toEqual(look);
    expect(named(m.tree, "LookRows").props.value).toEqual(look);
    submit(m);
    await tick();
    expect(creates()[0][2]).toMatchObject({ name: "Rowan", harness: "codex", model: "gpt-6.1-sol" });
  });
});

const says = (tree: any): string => (Array.isArray(tree) ? tree.map(says).join("") : isValidElement(tree) ? says((tree as El).props.children) : tree === null || tree === undefined || typeof tree === "boolean" ? "" : String(tree));

/** The model's rows on the profile's Setup tab, "Effort|High". */
const labels = (tree: any): string[] => all(tree, (el) => el.type.name === "Opens" || el.type.name === "KitRow").map((el) => [el.props.label, el.props.value].filter(Boolean).join("|"));
/** What a menu offers to pick. */
const items = (tree: any): string[] => all(tree, (el) => el.type.name === "Item").map((el) => el.props.name);
const all = (tree: any, test: (el: El) => boolean): El[] => (Array.isArray(tree) ? tree.flatMap((x) => all(x, test)) : isValidElement(tree) ? [...(test(tree as El) ? [tree as El] : []), ...all((tree as El).props.children, test)] : []);

describe("Its models with the device offline", () => {
  const saved = { ...agent, model: "claude-sonnet-5-5" } as Agent;
  const open = async () => {
    vi.mocked(api).mockImplementation(async (_method, path) => (path === "/api/agents/a/models" ? { device: { name: "Mac", online: false }, catalog: null } : []));
    const m = mount(() => SetupTab({ agent: saved, nodes: [device("node")] }));
    await tick();
    m.render();
    return m;
  };

  it("shows the saved model as itself, and says why there are no others", async () => {
    const m = await open();
    const rows = named(m.tree, "ModelRows");
    expect(modelValue(rows.props.agent, rows.props.info)).toBe("Sonnet 5.5");
    expect(says(m.tree)).toContain("Mac is offline, so its other models can't be shown.");
    // nothing is offered that its app hasn't said it has
    const shown = mount(() => rows.type(rows.props));
    expect(labels(shown.tree)).toEqual(["Model|Sonnet 5.5"]);
  });

  it("asks for an exact name only when you want to type one", async () => {
    const m = await open();
    const onType = vi.fn();
    const r = mount(() => ModelList({ thinking: named(m.tree, "ModelRows").props, onDone: vi.fn(), onType }));
    expect(items(r.tree)).toEqual(["Automatic", "Sonnet 5.5"]);
    find(r.tree, (el) => el.type === "button" && says(el).includes("Type a model's name"))!.props.onClick();
    expect(onType).toHaveBeenCalledOnce();
  });
});

describe("The model in the message box", () => {
  const catalog = { harness: "claude-code", version: "2", efforts: ["low", "medium", "high", "xhigh", "max"], models: [{ id: "opus", label: "Opus 5.6", fast: { description: "Faster output, higher usage" } }, { id: "claude-opus-4-6", label: "Opus 4.6", efforts: ["low", "medium", "high", "max"] }, { id: "haiku", label: "Haiku 5.5", efforts: [] }] };
  const scout = { ...agent, model: "opus", settings: { effort: "xhigh" } } as Agent;
  const chip = async (a: Agent = scout) => {
    vi.mocked(api).mockImplementation(async (method, path) => (method === "GET" && String(path).endsWith("/models") ? { device: { id: "node", name: "Mac", online: true }, catalog, models: null } : []));
    const outer = mount(() => ModelChip({ agent: a }));
    const inner = named(outer.tree, "Chip");
    if (!inner) return null;
    const m = mount(() => inner.type(inner.props));
    await tick();
    m.render();
    return m;
  };
  const patches = () => vi.mocked(api).mock.calls.filter(([method]) => method === "PATCH").map((c) => c[2]);

  it("says the model and its effort, and opens the card", async () => {
    const m = (await chip())!;
    const button = find(m.tree, (el) => el.type === "button")!;
    expect(button.props).toMatchObject({ "aria-label": "Model, Opus 5.6, Extra High effort", "aria-haspopup": "dialog", "aria-expanded": false });
    expect(named(m.tree, "ModelPop")).toBeUndefined();
    button.props.onClick();
    m.render();
    expect(named(m.tree, "ModelPop")).toBeDefined();
  });

  it("isn't there for a guest, for an agent that joins from outside, or on someone else's device", async () => {
    useStore.setState({ me: { role: "guest", user: { id: "u" } } } as never);
    expect(await chip()).toBeNull();
    useStore.setState({ me: { role: "owner", user: { id: "u" } } } as never);
    expect(await chip({ ...scout, harness: "grok" } as Agent)).toBeNull();
    expect(await chip()).not.toBeNull();
  });

  const card = async (a: Agent) => {
    const { ModelCard } = await import("../components/ModelMenu.tsx");
    const save = vi.fn(async () => true);
    return { save, m: mount(() => ModelCard({ agent: a, info: { device: null, computer: null, catalog, connection: null, models: null }, loaded: true, save, onList: vi.fn() })) };
  };

  it("saves the effort once the slider rests, not at every level it passes", async () => {
    vi.useFakeTimers();
    const { m, save } = await card(scout);
    const slide = (level: string) => (named(m.tree, "EffortSlider").props.onChange(level), m.render());
    slide("high");
    slide("medium");
    expect(named(m.tree, "EffortSlider").props.value).toBe("medium");
    expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(400);
    expect(save.mock.calls).toEqual([[{ settings: { effort: "medium" } }]]);
    // closing it before the slider rested saves too
    slide("max");
    m.dispose();
    expect(save).toHaveBeenLastCalledWith({ settings: { effort: "max" } });
    vi.useRealTimers();
  });

  it("goes back to automatic in one press, and offers fast mode only where the model has it", async () => {
    const { m, save } = await card(scout);
    field(m.tree, "Fast mode").props.onClick();
    expect(save).toHaveBeenLastCalledWith({ settings: { fast: true } });
    field(m.tree, "Back to automatic").props.onClick();
    expect(save).toHaveBeenLastCalledWith({ model: null, settings: { effort: null, fast: false } });
    const plain = await card({ ...scout, model: "claude-opus-4-6", settings: {} } as Agent);
    expect(field(plain.m.tree, "Fast mode")).toBeUndefined();
    // Claude Code doesn't say which level it uses by itself, so none is claimed
    expect(named(plain.m.tree, "EffortSlider").props).toMatchObject({ value: null, levels: ["low", "medium", "high", "max"] });
    // a model with no levels has no slider
    expect(named((await card({ ...scout, model: "haiku" } as Agent)).m.tree, "EffortSlider")).toBeUndefined();
  });

  it("drops an effort the new model doesn't have", async () => {
    const save = vi.fn(async () => true);
    const m = mount(() => ModelList({ thinking: { agent: scout, info: { device: null, computer: null, catalog, connection: null, models: null }, loaded: true, save }, onDone: vi.fn(), onType: vi.fn() }));
    const pick = (name: string) => find(m.tree, (el) => el.type.name === "Item" && el.props.name === name)!.props.onPick();
    pick("Opus 4.6");
    expect(save).toHaveBeenLastCalledWith({ model: "claude-opus-4-6", settings: { effort: null } });
    pick("Automatic");
    expect(save).toHaveBeenLastCalledWith({ model: null });
    // the one in use isn't saved again
    save.mockClear();
    pick("Opus 5.6");
    expect(save).not.toHaveBeenCalled();
    expect(patches()).toEqual([]);
  });

  // a real Hermes list, shortened
  const hermes = {
    harness: "hermes", version: "2026.9.24", efforts: ["none", "low", "high", "ultra"], defaultModel: "openai-codex:gpt-6-luna",
    models: [
      { id: "moa:default", label: "Mixture of Agents · default" },
      ...["opus-5-6", "opus-5-5", "sonnet-5-6", "haiku-5-5", "opus-4-5-20251101"].map((m) => ({ id: `anthropic:claude-${m}`, label: `Anthropic · claude-${m}` })),
      ...["6.3-astra", "6.3-astra-900k", "6-sol", "6-luna", "5.6-luna"].map((m) => ({ id: `openai-codex:gpt-${m}`, label: `ChatGPT or Codex Subscription · gpt-${m}` })),
    ],
  };
  const harry = { ...agent, harness: "hermes", model: "anthropic:claude-opus-5-5", settings: { effort: "high" } } as Agent;
  const thinking = (a: Agent, save = vi.fn(async () => true)) => ({ agent: a, info: { device: null, computer: null, catalog: hermes, connection: null, models: null }, loaded: true, save });

  it("opens on the newest models under whose they are, by their short names, and has the rest one press away", () => {
    const m = mount(() => ModelList({ thinking: thinking(harry), onDone: vi.fn(), onType: vi.fn() }));
    const heads = () => all(m.tree, (el) => el.props.role === "group").map((el) => el.props["aria-label"]);
    // the one in use shows too, though a newer one is out
    expect(items(m.tree)).toEqual(["Automatic", "Opus 5.6", "Opus 5.5", "Sonnet 5.6", "Haiku 5.5", "GPT-6.3 Astra", "GPT-6 Sol", "GPT-6 Luna"]);
    expect(heads()).toEqual(["Claude", "ChatGPT"]);
    expect(find(m.tree, (el) => el.type.name === "Item")!.props.sub).toBe("GPT-6 Luna for now");
    find(m.tree, (el) => el.type === "button" && says(el) === "All 11 models")!.props.onClick();
    m.render();
    expect(items(m.tree)).toEqual(["Automatic", "Opus 5.6", "Opus 5.5", "Opus 4.5", "Sonnet 5.6", "Haiku 5.5", "GPT-6.3 Astra", "GPT-6.3 Astra 900K", "GPT-6 Sol", "GPT-6 Luna", "GPT-5.6 Luna", "Mixture of Agents"]);
    expect(heads()).toEqual(["Claude", "ChatGPT", "Other"]);
  });

  it("is plain rows on the profile, with no slider, and fast mode only where the model has it", () => {
    const rows = (props: any) => mount(() => ModelRows(props));
    const m = rows(thinking(harry));
    expect(labels(m.tree)).toEqual(["Model|Opus 5.5", "Effort|High"]);
    expect(named(m.tree, "EffortSlider")).toBeUndefined();
    // what Automatic comes to is said, when the app says it
    expect(labels(rows(thinking({ ...harry, model: null, settings: {} } as Agent)).tree)).toEqual(["Model|Automatic · GPT-6 Luna", "Effort|Automatic"]);
    expect(labels(rows({ ...thinking(harry), agent: scout, info: { device: null, computer: null, catalog, connection: null, models: null } }).tree)).toEqual(["Model|Opus 5.6", "Effort|Extra High", "Fast mode"]);
  });

  it("opens each row's own menu, and saves the level picked", () => {
    const save = vi.fn(async () => true);
    const m = mount(() => ModelRows(thinking(harry, save)));
    const opens = (label: string) => find(m.tree, (el) => el.type.name === "Opens" && el.props.label === label)!;
    expect(named(m.tree, "ModelPop")).toBeUndefined();
    opens("Effort").props.onOpen();
    m.render();
    expect(named(m.tree, "ModelPop").props.start).toBe("effort");
    expect(opens("Effort").props.open).toBe(true);
    named(m.tree, "ModelPop").props.onClose();
    m.render();
    opens("Model").props.onOpen();
    m.render();
    expect(named(m.tree, "ModelPop").props.start).toBe("list");
    const done = vi.fn();
    const levels = mount(() => EffortList({ thinking: thinking(harry, save), onDone: done }));
    expect(items(levels.tree)).toEqual(["Automatic", "None", "Low", "High", "Ultra"]);
    const pick = (name: string) => find(levels.tree, (el) => el.type.name === "Item" && el.props.name === name)!.props.onPick();
    pick("High");
    expect(save).not.toHaveBeenCalled();
    pick("Ultra");
    expect(save).toHaveBeenLastCalledWith({ settings: { effort: "ultra" } });
    pick("Automatic");
    expect(save).toHaveBeenLastCalledWith({ settings: { effort: null } });
    expect(done).toHaveBeenCalledTimes(3);
  });
});

describe("Runs on in one line", () => {
  it("uses the device once, and a computer only when it adds something", () => {
    expect(runsOnLine("Maya's MacBook Air", "")).toBe("Maya's MacBook Air");
    expect(runsOnLine("Maya's MacBook Air", "Its own computer")).toBe("Maya's MacBook Air · Its own computer");
    // a computer named like the device, or already saying it, is not repeated
    expect(runsOnLine("Maya's MacBook Air", "Maya's MacBook Air")).toBe("Maya's MacBook Air");
    expect(runsOnLine("Maya's MacBook Air", "maya's macbook air directly")).toBe("maya's macbook air directly");
    expect(runsOnLine(undefined, "Computer later")).toBe("Computer later");
  });
});

describe("screen regressions", () => {
  it("W18: removes a previously loaded thumbnail when refreshing fails", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce({ ok: true, blob: async () => new Blob() }).mockRejectedValueOnce(new Error("offline")));
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:screen");
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const m = mount(() => ScreenThumb({ computer, refreshMs: 1000 }));
    await tick();
    expect(find(m.render(), (el) => el.type === "img")?.props.src).toBe("blob:screen");
    await vi.advanceTimersByTimeAsync(1000);
    expect(find(m.render(), (el) => el.type === "img")).toBeUndefined();
    expect(find(m.tree, (el) => el.props.children === "Screen unavailable")).toBeDefined();
    expect(revoke).toHaveBeenCalledWith("blob:screen");
  });

  it("W19: exposes reconnect when the noVNC constructor fails", async () => {
    vi.mocked(api).mockResolvedValue({ transport: "vnc", url: "/vnc", direct: false });
    novnc.construct.mockImplementation(() => { throw new Error("client failed"); });
    const m = mount(() => (LiveScreen as any).render({ computer, control: false }, null));
    // Attach the holder before the dynamic import resumes, as React does at commit.
    find(m.tree, (el) => el.props.ref && el.type === "div" && el.props.className === "absolute inset-0")!.props.ref.current = new EventTarget();
    await vi.waitFor(() => expect(novnc.construct).toHaveBeenCalledOnce());
    await tick();
    expect(find(m.render(), (el) => el.props.children === "client failed")).toBeDefined();
    const reconnect = find(m.tree, (el) => el.type === "button")!;
    expect(reconnect).toBeDefined();
    reconnect.props.onClick();
    m.render();
    await tick();
    expect(api).toHaveBeenCalledTimes(2);
  });
});

describe("Describe a look", () => {
  it("draws four from a few words on Enter without submitting the New agent form, and picks one", async () => {
    const { DescribeLook } = await import("./LookEditor.tsx");
    const onPick = vi.fn();
    const m = mount(() => DescribeLook({ look: { color: "#4dabf7" } as GhostAppearance, onPick }));
    m.render();
    field(m.tree, "Describe its look").props.onChange({ target: { value: "a green bubble with a beanie" } });
    m.render();
    const enter = { key: "Enter", preventDefault: vi.fn() };
    field(m.tree, "Describe its look").props.onKeyDown(enter);
    expect(enter.preventDefault).toHaveBeenCalled();
    m.render();
    const picks = find(m.tree, (el) => el.props?.role === "radiogroup")!.props.children as { props: { onClick(): void } }[];
    expect(picks).toHaveLength(4);
    picks[2].props.onClick();
    expect(onPick).toHaveBeenCalledTimes(1);
    // and nothing inside it is a form (it sits inside New agent's)
    expect(find(m.tree, (el) => el.type === "form")).toBeUndefined();
  });
});
