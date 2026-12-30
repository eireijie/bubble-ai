import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

const { ACTIONS, validAction, createDesktopSettings } = createRequire(import.meta.url)("../src/desktop-settings.cjs");

function fixture(over: Record<string, any> = {}) {
  const config: Record<string, any> = { mode: "local", ...over.config };
  let node: Record<string, any> = { token: "t", hub: "http://localhost:4747", paused: false, ...over.node };
  const buddyState = { available: true, shown: true, agentId: null, agents: [{ id: "a1", name: "Ada" }], overFullscreen: false, ...over.bubble };
  const d = {
    platform: "darwin",
    config,
    save: vi.fn(),
    refresh: vi.fn(),
    hubLine: () => "Server running on this computer",
    deviceLine: () => "This computer: connected",
    hubOrigin: () => (over.hubOrigin === undefined ? "http://localhost:4747" : over.hubOrigin),
    addresses: () => ["http://192.168.1.5:4747", "http://10.0.0.2:4747"],
    node: () => node,
    deviceRunning: () => over.running ?? true,
    deviceBy: () => over.deviceBy ?? "app",
    deviceWaiting: () => over.waiting ?? false,
    deviceHere: () => over.here ?? true,
    connectDevice: vi.fn(async () => {}),
    disconnectDevice: vi.fn(),
    setPaused: vi.fn(async (on: boolean) => { if (on || over.yes !== false) node = { ...node, paused: on }; }),
    pendingCloud: vi.fn(),
    anotherServer: vi.fn(),
    showLogs: vi.fn(async () => ""),
    copy: vi.fn(),
    buddy: { state: () => buddyState, set: vi.fn() },
  };
  return { d, s: createDesktopSettings(d), config };
}

describe("the tray's settings, in Bubble AI's own Settings", () => {
  it("names one action for every switch the menu bar icon held", () => {
    expect(Object.keys(ACTIONS).sort()).toEqual(
      [
        "anotherServer", "autoUpdate", "bubbleAgent", "bubbleOverFullscreen", "bubbleShown", "connectDevice", "copyAddress", "disconnectDevice", "paused", "pendingCloud", "showLogs",
        "bubbleSize", "bubbleOpacity", "bubbleTuck", "recordShortcut", "checkShortcuts", "addPrivateApp", "removePrivateApp", "pictures", "removeAllowed", "openSeen",
        "heyBubble", "heyBubbleOverSound", "fixHeyBubble",
      ].sort(),
    );
  });

  it("reports the server, the device, updates and the bubble in one snapshot", () => {
    const { s } = fixture({ config: { cloudPending: { server: {} }, autoUpdate: false } });
    expect(s.state()).toEqual({
      platform: "darwin",
      server: { status: "Server running on this computer", mode: "local", addresses: ["http://192.168.1.5:4747", "http://10.0.0.2:4747"], pendingCloud: true },
      device: { status: "This computer: connected", on: true, waiting: false, service: false, canConnect: true, isDevice: true, paused: false },
      updates: { auto: false },
      bubble: { available: true, shown: true, agentId: null, agents: [{ id: "a1", name: "Ada" }], overFullscreen: false },
    });
  });

  it("only lists addresses to copy for a server running here", () => {
    expect(fixture({ config: { mode: "remote" } }).s.state().server.addresses).toEqual([]);
    expect(fixture({ hubOrigin: null }).s.state().server.addresses).toEqual([]);
  });

  it("hides the pause switch until this computer is a device", () => {
    const { s } = fixture({ running: false, here: false, node: { paused: true } });
    expect(s.state().device).toMatchObject({ on: false, isDevice: false, paused: false });
  });

  it("rejects unknown actions and values of the wrong kind", () => {
    expect(validAction("quit", undefined)).toBe(false);
    expect(validAction("__proto__", undefined)).toBe(false);
    expect(validAction("shareScreen", "yes")).toBe(false);
    expect(validAction("connectDevice", true)).toBe(false);
    expect(validAction("copyAddress", "")).toBe(false);
    expect(validAction("bubbleAgent", null)).toBe(true);
    expect(validAction("autoUpdate", false)).toBe(true);
  });

  it("copies only an address this computer has", async () => {
    const { s, d } = fixture();
    expect(await s.act("copyAddress", "http://evil.example")).toBeNull();
    expect(d.copy).not.toHaveBeenCalled();
    expect(await s.act("copyAddress", "http://10.0.0.2:4747")).toMatchObject({ server: { mode: "local" } });
    expect(d.copy).toHaveBeenCalledWith("http://10.0.0.2:4747");
  });

  it("connects and disconnects this computer, never a service's device", async () => {
    const f = fixture();
    await f.s.act("connectDevice");
    expect(f.d.connectDevice).toHaveBeenCalledOnce();
    await f.s.act("disconnectDevice");
    expect(f.d.disconnectDevice).toHaveBeenCalledOnce();
    const service = fixture({ deviceBy: "service" });
    expect(await service.s.act("disconnectDevice")).toBeNull();
    expect(service.d.disconnectDevice).not.toHaveBeenCalled();
    const nowhere = fixture({ hubOrigin: null });
    expect(await nowhere.s.act("connectDevice")).toBeNull();
  });

  it("pauses and resumes, as the app decides, and answers with the new state", async () => {
    const { s, d } = fixture();
    const after = await s.act("paused", true);
    expect(d.setPaused).toHaveBeenCalledWith(true);
    expect(after.device.paused).toBe(true);
    // the app asked, and they said no: still paused
    const no = fixture({ node: { paused: true }, yes: false });
    expect((await no.s.act("paused", false)).device.paused).toBe(true);
    const notDevice = fixture({ running: false, here: false });
    expect(await notDevice.s.act("paused", true)).toBeNull();
  });

  it("re-opens setup for another server, and the unfinished cloud server only when there is one", async () => {
    const { s, d } = fixture();
    await s.act("anotherServer");
    expect(d.anotherServer).toHaveBeenCalledOnce();
    expect(await s.act("pendingCloud")).toBeNull();
    const pending = fixture({ config: { cloudPending: { server: {} } } });
    await pending.s.act("pendingCloud");
    expect(pending.d.pendingCloud).toHaveBeenCalledOnce();
  });

  it("saves automatic updates and opens the logs", async () => {
    const { s, d, config } = fixture();
    await s.act("autoUpdate", false);
    expect(config.autoUpdate).toBe(false);
    expect(d.save).toHaveBeenCalled();
    expect(d.refresh).toHaveBeenCalled();
    await s.act("showLogs");
    expect(d.showLogs).toHaveBeenCalledOnce();
  });

  it("shows, hides and picks the desktop bubble's agent, only among the page's agents", async () => {
    const { s, d } = fixture();
    await s.act("bubbleShown", false);
    expect(d.buddy.set).toHaveBeenLastCalledWith({ shown: false });
    await s.act("bubbleAgent", "a1");
    expect(d.buddy.set).toHaveBeenLastCalledWith({ agentId: "a1", shown: true });
    expect(await s.act("bubbleAgent", "stranger")).toBeNull();
    await s.act("bubbleOverFullscreen", true);
    expect(d.buddy.set).toHaveBeenLastCalledWith({ overFullscreen: true });
    const windows = fixture({ bubble: { overFullscreen: null } });
    expect(await windows.s.act("bubbleOverFullscreen", true)).toBeNull();
  });
});

/** The newer pieces, all fake: shortcuts, what's kept private, the "always allowed" list and the app's own question. */
function everywhere(over: Record<string, any> = {}) {
  const base = fixture(over);
  const heard: (() => void)[] = [];
  const shortcutList = [{ name: "point", keys: "⌥Space", problem: null, clearable: true }];
  let pictures = over.pictures ?? "send";
  let apps = over.apps === undefined ? [{ id: "com.apple.MobileSMS", name: "Messages", icon: null }] : over.apps;
  let allowed = [{ id: "a1:com.apple.Numbers", agent: "Scout", app: "Numbers", more: "kept here" }];
  let hear: (what: string) => void = () => {};
  const d = {
    ...base.d,
    ask: vi.fn(async (_question: string, _asker?: unknown) => over.answer ?? true),
    openSeen: vi.fn(),
    shortcuts: {
      list: () => shortcutList,
      recording: vi.fn(() => null),
      record: vi.fn(),
      cancelRecording: vi.fn(),
      check: vi.fn(async () => {}),
      onChange: (fn: () => void) => void heard.push(fn),
    },
    privacy: {
      state: () => ({ apps, pictures }),
      addApp: vi.fn(async () => {}),
      removeApp: vi.fn((id: string) => (apps = apps.filter((a: any) => a.id !== id))),
      setPictures: vi.fn((value: string) => (pictures = value)),
      onChange: (fn: (what: string) => void) => (hear = fn),
    },
    allowed: { list: () => allowed, remove: vi.fn((id: string) => (allowed = allowed.filter((a) => a.id !== id))) },
  };
  const s = createDesktopSettings(d);
  const window = { webContents: { id: 7 } };
  return { ...base, d, s, window, page: { page: true, window }, own: { page: false, window }, changed: (what?: string) => (what ? hear(what) : heard.forEach((fn) => fn())) };
}

describe("the bubble, shortcuts and what's kept private", () => {
  it("reports shortcuts and privacy as the page types them", () => {
    const { s } = everywhere();
    expect(s.state().shortcuts).toEqual({ list: [{ name: "point", keys: "⌥Space", problem: null, clearable: true }], recording: null });
    expect(s.state().privacy).toEqual({
      apps: [{ id: "com.apple.MobileSMS", name: "Messages", icon: null }],
      pictures: "send",
      allowed: [{ id: "a1:com.apple.Numbers", agent: "Scout", app: "Numbers", icon: null }],
    });
    // another team's list, not there yet
    const none = everywhere();
    const without = createDesktopSettings({ ...none.d, allowed: undefined });
    expect(without.state().privacy.allowed).toEqual([]);
    expect(fixture().s.state()).not.toHaveProperty("shortcuts");
    expect(fixture().s.state()).not.toHaveProperty("privacy");
  });

  it("takes only values of the right kind", () => {
    for (const [action, value] of [["bubbleSize", 40], ["bubbleOpacity", 0.4], ["bubbleTuck", false], ["recordShortcut", "stop"], ["recordShortcut", null], ["pictures", "words"], ["removePrivateApp", "a.b"], ["removeAllowed", "x"], ["openSeen", undefined], ["checkShortcuts", undefined], ["addPrivateApp", null]] as const)
      expect(validAction(action, value), `${action} ${value}`).toBe(true);
    for (const [action, value] of [["bubbleSize", 41], ["bubbleSize", "56"], ["bubbleOpacity", 0.39], ["bubbleOpacity", 1.1], ["bubbleOpacity", Number.NaN], ["bubbleTuck", 1], ["recordShortcut", "quit"], ["recordShortcut", undefined], ["pictures", "none"], ["removePrivateApp", ""], ["removePrivateApp", 3], ["openSeen", true], ["addPrivateApp", "/Applications/x.app"]] as const)
      expect(validAction(action, value), `${action} ${value}`).toBe(false);
  });

  it("changes the bubble, adds apps, hides, checks keys and opens the list at once", async () => {
    const f = everywhere();
    await f.s.act("bubbleSize", 72, f.page);
    await f.s.act("bubbleOpacity", 0.6, f.page);
    await f.s.act("bubbleTuck", true, f.page);
    await f.s.act("bubbleShown", false, f.page);
    expect(f.d.buddy.set.mock.calls).toEqual([[{ size: 72 }], [{ opacity: 0.6 }], [{ tuck: true }], [{ shown: false }]]);
    await f.s.act("addPrivateApp", undefined, f.page);
    expect(f.d.privacy.addApp).toHaveBeenCalledWith(f.window);
    await f.s.act("checkShortcuts", undefined, f.page);
    expect(f.d.shortcuts.check).toHaveBeenCalledOnce();
    await f.s.act("openSeen", undefined, f.page);
    expect(f.d.openSeen).toHaveBeenCalledOnce();
    await f.s.act("pictures", "words", f.page);
    expect((await f.s.act("removeAllowed", "a1:com.apple.Numbers", f.page)).privacy.allowed).toEqual([]);
    expect(await f.s.act("removeAllowed", "not.there", f.page)).toBeNull();
    expect(f.d.ask).not.toHaveBeenCalled();
  });

  it("waits for new keys in the main window's page only", async () => {
    const f = everywhere();
    await f.s.act("recordShortcut", "point", f.page);
    expect(f.d.shortcuts.record).toHaveBeenCalledWith("point", f.window.webContents, expect.any(Function));
    await f.s.act("recordShortcut", null, f.page);
    expect(f.d.shortcuts.cancelRecording).toHaveBeenCalledOnce();
    expect(await f.s.act("recordShortcut", "point", f.own)).toBeNull();
    expect(await f.s.act("recordShortcut", "point")).toBeNull();
    expect(f.d.shortcuts.record).toHaveBeenCalledOnce();
  });

  it("asks about the keys that were pressed for any shortcut a page wants changed, and not before", async () => {
    const f = everywhere();
    for (const [name, title] of [["point", "Point and Chat"], ["chat", "Open chat"], ["live", "Live session"], ["stop", "Stop sharing and pointing"]]) {
      await f.s.act("recordShortcut", name, f.page);
      const [asked, contents, ask] = f.d.shortcuts.record.mock.calls.at(-1)!;
      expect([asked, contents]).toEqual([name, f.window.webContents]);
      expect(f.d.ask).not.toHaveBeenCalled();
      f.d.ask.mockResolvedValueOnce(false);
      expect(await ask("⌥⌫", title)).toBe(false);
      expect(f.d.ask).toHaveBeenLastCalledWith(`Use ⌥⌫ for ${title}?`, expect.any(AbortSignal));
      f.d.ask.mockResolvedValueOnce(true);
      expect(await ask("⌥⌫", title)).toBe(true);
      f.d.ask.mockClear();
    }
  });

  it("answers the question about the keys before with a no when they start over on a row", async () => {
    const f = everywhere();
    // never answered by them: only taking it back ends it
    f.d.ask.mockImplementation((_question: string, signal?: unknown) => new Promise<boolean>((resolve) => (signal as AbortSignal).addEventListener("abort", () => resolve(false))));
    const pressed = () => f.d.shortcuts.record.mock.calls.at(-1)![2];
    await f.s.act("recordShortcut", "point", f.page);
    const first = pressed()("⌥1", "Point and Chat");
    await f.s.act("recordShortcut", "point", f.page);
    expect(await first).toBe(false);
    const second = pressed()("⌥2", "Point and Chat");
    expect(f.d.ask).toHaveBeenLastCalledWith("Use ⌥2 for Point and Chat?", expect.any(AbortSignal));
    // on another row too
    await f.s.act("recordShortcut", "chat", f.page);
    expect(await second).toBe(false);
  });

  it("never takes back another question when they start on a row", async () => {
    const f = everywhere();
    let answer!: (yes: boolean) => void;
    f.d.ask.mockImplementation(() => new Promise<boolean>((resolve) => (answer = resolve)));
    const off = f.s.act("autoUpdate", false, f.page);
    await f.s.act("recordShortcut", "point", f.page);
    // it was never handed a way to be taken back
    expect(f.d.ask.mock.calls).toEqual([["Turn off automatic updates?"]]);
    answer(true);
    await off;
    expect(f.config.autoUpdate).toBe(false);
  });

  it("asks before the hub's page turns updates off or puts agents back, not for its own This Computer window", async () => {
    const f = everywhere({ config: { device: false } });
    await f.s.act("autoUpdate", false, f.page);
    expect(f.d.ask).toHaveBeenLastCalledWith("Turn off automatic updates?");
    expect(f.config.autoUpdate).toBe(false);
    // already off, or turning them on, is nothing to ask about
    await f.s.act("autoUpdate", false, f.page);
    await f.s.act("autoUpdate", true, f.page);
    await f.s.act("connectDevice", undefined, f.page);
    expect(f.d.ask).toHaveBeenLastCalledWith("Let agents use this computer?");
    expect(f.d.connectDevice).toHaveBeenCalledOnce();
    expect(f.d.ask).toHaveBeenCalledTimes(2);
    const own = everywhere({ config: { device: false } });
    await own.s.act("autoUpdate", false, own.own);
    await own.s.act("connectDevice", undefined, own.own);
    expect(await own.s.connectAsked(own.own)).toBe(true);
    expect(own.d.ask).not.toHaveBeenCalled();
    expect(own.config.autoUpdate).toBe(false);
    expect(own.d.connectDevice).toHaveBeenCalledOnce();
    // a computer that was never taken off needs no question either
    const first = everywhere();
    await first.s.act("connectDevice", undefined, first.page);
    expect(first.d.ask).not.toHaveBeenCalled();
  });

  it("asks everyone before loosening what's private, naming the app", async () => {
    const f = everywhere({ pictures: "words" });
    await f.s.act("removePrivateApp", "com.apple.MobileSMS", f.own);
    expect(f.d.ask).toHaveBeenLastCalledWith("Let agents see Messages again?");
    expect(f.d.privacy.removeApp).toHaveBeenCalledWith("com.apple.MobileSMS");
    await f.s.act("pictures", "send", f.own);
    expect(f.d.ask).toHaveBeenLastCalledWith("Send pictures of your screen again?");
    expect(f.d.privacy.setPictures).toHaveBeenCalledWith("send");
    expect(await f.s.act("removePrivateApp", "not.there", f.page)).toBeNull();
    expect(f.d.ask).toHaveBeenCalledTimes(2);
  });

  it("leaves everything as it was on anything but a yes", async () => {
    for (const answer of [false, "yes", undefined]) {
      const f = everywhere({ config: { device: false }, pictures: "words" });
      f.d.ask.mockResolvedValue(answer as any);
      const before = f.s.state();
      for (const [action, value] of [["autoUpdate", false], ["connectDevice", undefined], ["removePrivateApp", "com.apple.MobileSMS"], ["pictures", "send"]] as const)
        expect(await f.s.act(action, value, f.page)).toEqual(before);
      expect(await f.s.connectAsked(f.page)).toBe(false);
      expect(f.d.ask).toHaveBeenCalledTimes(5);
      expect(f.d.connectDevice).not.toHaveBeenCalled();
      expect(f.d.privacy.removeApp).not.toHaveBeenCalled();
      expect(f.d.privacy.setPictures).not.toHaveBeenCalled();
      expect(f.config.autoUpdate).toBeUndefined();
    }
    // no way to ask is a no
    const f = everywhere({ config: { device: false } });
    const mute = createDesktopSettings({ ...f.d, ask: undefined });
    await mute.act("connectDevice", undefined, f.page);
    expect(f.d.connectDevice).not.toHaveBeenCalled();
  });

  it("asks one question at a time", async () => {
    const f = everywhere({ config: { device: false } });
    let answer: (yes: boolean) => void = () => {};
    f.d.ask.mockImplementation(() => new Promise<boolean>((resolve) => (answer = resolve)));
    const first = f.s.act("autoUpdate", false, f.page);
    await f.s.act("connectDevice", undefined, f.page);
    answer(true);
    await first;
    expect(f.d.ask).toHaveBeenCalledOnce();
    expect(f.d.connectDevice).not.toHaveBeenCalled();
    expect(f.config.autoUpdate).toBe(false);
  });

  it("says when shortcuts or privacy change, not when the seen list does", () => {
    const f = everywhere();
    const heard = vi.fn();
    const stop = f.s.onChange(heard);
    f.changed();
    f.changed("settings");
    f.changed("seen");
    expect(heard).toHaveBeenCalledTimes(2);
    stop();
    f.changed("settings");
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it("refuses what it has no piece for", async () => {
    const { s } = fixture();
    for (const [action, value] of [["recordShortcut", "point"], ["checkShortcuts", undefined], ["addPrivateApp", undefined], ["removePrivateApp", "a"], ["pictures", "words"], ["removeAllowed", "a"], ["openSeen", undefined]] as const)
      expect(await s.act(action, value, { page: true, window: { webContents: {} } }), action).toBeNull();
    const elsewhere = everywhere({ apps: null });
    expect(await elsewhere.s.act("addPrivateApp", undefined, elsewhere.page)).toBeNull();
    expect(await elsewhere.s.act("removePrivateApp", "com.apple.MobileSMS", elsewhere.page)).toBeNull();
  });
});

/** "Hey Bubble" (wake.cjs), all fake: what its row says, and what was asked of it. */
function hey(over: Record<string, any> = {}) {
  const base = everywhere(over);
  let state = { on: false, can: true, listening: false, overSound: true, problem: null as string | null, note: null as string | null, fix: false, ...over.wake };
  let hear: () => void = () => {};
  const wake = {
    state: () => state,
    turnOn: vi.fn(async () => (state = { ...state, on: true })),
    turnOff: vi.fn(() => void (state = { ...state, on: false })),
    setOverSound: vi.fn((overSound: boolean) => void (state = { ...state, overSound })),
    fix: vi.fn(),
    onChange: (fn: () => void) => (hear = fn),
  };
  const d = { ...base.d, wake };
  return { ...base, d, wake, s: createDesktopSettings(d), changed: () => hear() };
}

describe("“Hey Bubble”", () => {
  it("is in the snapshot as wake.cjs says it, and not there without it", () => {
    expect(hey().s.state().heyBubble).toEqual({ on: false, can: true, listening: false, overSound: true, problem: null, note: null, fix: false });
    expect(everywhere().s.state()).not.toHaveProperty("heyBubble");
  });

  it("takes a switch and nothing else", () => {
    expect([validAction("heyBubble", true), validAction("heyBubble", false), validAction("fixHeyBubble", undefined)]).toEqual([true, true, true]);
    expect([validAction("heyBubble", "true"), validAction("heyBubble", undefined), validAction("fixHeyBubble", true)]).toEqual([false, false, false]);
  });

  it("is turned on only by a yes to the app's own question, whoever asks", async () => {
    for (const who of ["page", "own"] as const) {
      const f = hey();
      const after = await f.s.act("heyBubble", true, f[who]);
      expect(f.d.ask).toHaveBeenCalledExactlyOnceWith("Let Bubble listen for “Hey Bubble”?");
      expect(f.wake.turnOn).toHaveBeenCalledOnce();
      expect(after.heyBubble.on).toBe(true);
    }
    for (const answer of [false, "yes", undefined]) {
      const f = hey();
      f.d.ask.mockResolvedValue(answer as any);
      expect((await f.s.act("heyBubble", true, f.page)).heyBubble.on).toBe(false);
      expect(f.wake.turnOn).not.toHaveBeenCalled();
    }
    // no way to ask is a no
    const f = hey();
    await createDesktopSettings({ ...f.d, ask: undefined }).act("heyBubble", true, f.page);
    expect(f.wake.turnOn).not.toHaveBeenCalled();
  });

  it("is off at once, and isn't asked about again when it's on already", async () => {
    const f = hey({ wake: { on: true } });
    await f.s.act("heyBubble", true, f.page);
    expect(f.wake.turnOn).not.toHaveBeenCalled();
    await f.s.act("heyBubble", false, f.page);
    expect(f.wake.turnOff).toHaveBeenCalledOnce();
    expect(f.d.ask).not.toHaveBeenCalled();
  });

  it("stops listening over other apps' sound at once, and starts again only on a yes", async () => {
    const f = hey({ wake: { on: true } });
    expect((await f.s.act("heyBubbleOverSound", false, f.page)).heyBubble.overSound).toBe(false);
    expect(f.d.ask).not.toHaveBeenCalled();
    f.d.ask.mockResolvedValueOnce(false);
    expect((await f.s.act("heyBubbleOverSound", true, f.page)).heyBubble.overSound).toBe(false);
    expect((await f.s.act("heyBubbleOverSound", true, f.page)).heyBubble.overSound).toBe(true);
    expect(f.d.ask).toHaveBeenLastCalledWith("Listen for “Hey Bubble” while other apps play sound?");
    // it does already
    await f.s.act("heyBubbleOverSound", true, f.page);
    expect(f.d.ask).toHaveBeenCalledTimes(2);
    expect(validAction("heyBubbleOverSound", "false")).toBe(false);
    const none = hey({ wake: { can: false } });
    expect(await none.s.act("heyBubbleOverSound", false, none.page)).toBeNull();
    const without = everywhere();
    expect(await without.s.act("heyBubbleOverSound", false, without.page)).toBeNull();
  });

  it("can't be turned on where there's none, and is refused without it", async () => {
    const f = hey({ wake: { can: false, problem: "Not on Windows yet" } });
    expect(await f.s.act("heyBubble", true, f.page)).toBeNull();
    expect(f.d.ask).not.toHaveBeenCalled();
    const without = everywhere();
    expect(await without.s.act("heyBubble", true, without.page)).toBeNull();
    expect(await without.s.act("fixHeyBubble", undefined, without.page)).toBeNull();
  });

  it("leads to System Settings only when there's something to put right there", async () => {
    const fine = hey();
    expect(await fine.s.act("fixHeyBubble", undefined, fine.page)).toBeNull();
    expect(fine.wake.fix).not.toHaveBeenCalled();
    const stuck = hey({ wake: { on: true, problem: "Turn on the microphone", fix: true } });
    await stuck.s.act("fixHeyBubble", undefined, stuck.page);
    expect(stuck.wake.fix).toHaveBeenCalledOnce();
  });

  it("says when its row changes", () => {
    const f = hey();
    const heard = vi.fn();
    f.s.onChange(heard);
    f.changed();
    expect(heard).toHaveBeenCalledOnce();
  });
});
