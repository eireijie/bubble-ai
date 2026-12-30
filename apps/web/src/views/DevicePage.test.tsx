import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useStore, type ComputerInfo } from "../store.ts";
import { ComputerSheet, offlineLine, setupNeed } from "./DevicePage.tsx";
import { appState, readApp, savedApps, wordFor } from "./RemoteApps.tsx";
import type { NodeInfo } from "./deviceBits.tsx";

vi.mock("../theme.ts", () => ({ motionReduced: () => true, useMotionReduced: () => true }));
// a server render reads the store's first state; this one reads the state the test set
vi.mock("../store.ts", async (original) => {
  const actual = await original<typeof import("../store.ts")>();
  return { ...actual, usePrefs: () => ({}), useStore: Object.assign((select: (s: ReturnType<typeof actual.useStore.getState>) => unknown) => select(actual.useStore.getState()), actual.useStore) };
});

const mac: NodeInfo = { id: "mac", name: "MacBook Air", ownerName: "Maya", mine: true, shared: false, role: null, paused: false, online: true, lastSeen: null, agents: [], version: null, update: null, capabilities: { platform: "darwin", arch: "arm64", memoryGb: 16, screen: { ok: false, detail: "" }, vm: { ok: false, detail: "Docker isn't installed" } } };
const desk = { id: "desk", name: "Scout's desk", kind: "vm", nodeId: "mac", config: { cpus: 2, memoryGb: 4 }, agents: ["scout"], online: true, controller: null, status: "ready" } as unknown as ComputerInfo;

const initial = useStore.getState();
beforeEach(() => useStore.setState({ me: { user: { id: "me" }, role: "owner" } as never, agents: [{ id: "scout", name: "Scout", handle: "scout", status: "online", nodeId: "mac", settings: {} }] as never, computers: [desk] }));
afterEach(() => useStore.setState(initial, true));

const device = (n: Partial<NodeInfo> = {}) => renderToStaticMarkup(createElement(ComputerSheet, { target: { key: "d:mac", kind: "device", node: { ...mac, ...n } }, refresh: async () => {} }));

describe("a computer's page", () => {
  it("has the three rows and the four remote apps, with why one can't and Set up", () => {
    const html = device();
    for (const words of ["MacBook Air", "Back to Computers", 'aria-label="More"', "Agents can use this Mac", "Share it with the workspace", "Run agents&#x27; own computers on it", "Needs Docker or Apple&#x27;s container tool first", "Use this Mac from somewhere else", "RustDesk", "TeamViewer", "AnyDesk", "Chrome Remote Desktop", "Each opens in its own app, with its own sign-in."]) expect(html).toContain(words);
    expect(html).not.toContain("Pause<");
    expect(html).not.toContain("Ready");
    expect(html).not.toContain("Something else");
  });

  it("says where the first switch is changed, and can't be changed from here", () => {
    expect(device()).toContain("Turn it off in Bubble AI&#x27;s settings on that Mac");
    const paused = device({ paused: true });
    expect(paused).toContain("Turn it on in Bubble AI&#x27;s settings on that Mac");
    expect(paused).toMatch(/aria-checked="false" aria-label="Agents can use this Mac" disabled=""/);
    expect(device({ capabilities: { ...mac.capabilities!, platform: "linux" } })).toContain("bubble-ai node pause");
  });

  it("switches agents' own computers on where the device can run them, unless it was turned off", () => {
    const can = { capabilities: { ...mac.capabilities!, platform: "win32", vm: { ok: true, detail: "Docker is running" } } };
    expect(device(can)).toContain('aria-checked="true" aria-label="Run agents&#x27; own computers on it"');
    expect(device({ ...can, role: "headless" })).toContain('aria-checked="false" aria-label="Run agents&#x27; own computers on it"');
    expect(device(can)).toContain("Agents can use this PC");
  });

  it("marks what the device has as Installed and offers Connect, with a saved ID's own link", () => {
    const html = device({ capabilities: { ...mac.capabilities!, remoteApps: ["teamviewer", "screen-sharing"] }, remoteDesktops: [{ app: "anydesk", value: "123456789" }] });
    expect(html).toContain("Installed");
    expect(html).toContain('aria-label="Connect with TeamViewer"');
    expect(html).toContain('href="anydesk:123456789"');
    expect(html).toContain('aria-label="Set up RustDesk"');
    expect(html).toContain("Something else");
    expect(html).toContain("Screen Sharing (Mac)");
  });

  it("gives someone else's computer facts, with no switches and no remote apps", () => {
    const html = device({ mine: false, shared: true, ownerName: "Leo" });
    expect(html).toContain("Shared with");
    expect(html).not.toContain('role="switch"');
    expect(html).not.toContain("from somewhere else");
  });

  it("says offline since when, with Retry", () => {
    const html = device({ online: false, lastSeen: "2020-01-05T12:00:00Z" });
    expect(html).toContain("Offline since");
    expect(html).toContain("Retry");
  });

  const page = (more: Partial<ComputerInfo> = {}) => renderToStaticMarkup(createElement(ComputerSheet, { target: { key: "c:desk", kind: "computer", computer: { ...desk, ...more }, host: mac }, refresh: async () => {} }));

  it("offers Hand back while you have the whole computer", () => {
    const me = { kind: "user", id: useStore.getState().me!.user.id, since: "now" } as const;
    expect(page({ controller: me })).toContain(">Hand back<");
    // one agent's screen, or signing an app in, leaves the others working
    for (const less of [{ screen: "scout" }, { signin: true }]) expect(page({ screens: [], controller: { ...me, ...less } })).toContain(">Take control<");
  });

  it("keeps an agent's own computer's picture, Watch and Take control, then its rows", () => {
    const html = page();
    for (const words of ["Scout&#x27;s desk", ">Watch<", ">Take control<", "Runs on", "Used by", ">Stop<", "Activity", "2 CPUs, 4 GB"]) expect(html).toContain(words);
    expect(html).not.toContain("Ready");
  });
});

describe("its words", () => {
  it("says when it went offline: the time today, else the day", () => {
    const now = new Date(2026, 11, 23, 18, 0);
    expect(offlineLine(null)).toBe("Never connected");
    expect(offlineLine(new Date(2026, 11, 23, 15, 12).toISOString(), "12h", now)).toMatch(/^Offline since 3:12/);
    expect(offlineLine(new Date(2026, 11, 20, 15, 12).toISOString(), "12h", now)).toMatch(/^Offline since .*20/);
  });

  it("says what a computer needs in a few words, by system", () => {
    expect(setupNeed("darwin", "This device can't run VMs yet. Run `bubble-ai setup`…")).toBe("Needs Docker or Apple's container tool first");
    expect(setupNeed("win32", "")).toBe("Needs Docker Desktop first");
    expect(setupNeed("linux", "Podman is installed but not running: run `podman machine start`.")).toBe("Start Podman first");
    expect([wordFor("darwin"), wordFor("win32"), wordFor("linux")]).toEqual(["Mac", "PC", "computer"]);
  });
});

describe("remote apps", () => {
  it("reads the one app an older hub sends", () => {
    expect(savedApps({ remoteDesktop: { app: "vnc", value: "a.local" } })).toEqual([{ app: "vnc", value: "a.local" }]);
    expect(savedApps({ remoteDesktop: null, remoteDesktops: [] })).toEqual([]);
  });

  it("knows a RustDesk set up at the device by its own ID", () => {
    expect(appState({ ...mac, capabilities: { ...mac.capabilities!, rustdesk: { id: "482117903" } } }, "rustdesk")).toMatchObject({ value: "482117903", installed: true });
  });

  it("checks what's pasted by the hub's rule, spaces out of an ID", () => {
    expect(readApp("anydesk", "123 456 789")).toEqual({ ok: { app: "anydesk", value: "123456789" } });
    expect(readApp("chrome", "http://plain.example")).toEqual({ error: "Paste a link that starts with https://" });
    expect(readApp("other", "https://parsec.app/x", " Parsec ")).toEqual({ ok: { app: "other", value: "https://parsec.app/x", name: "Parsec" } });
  });
});
