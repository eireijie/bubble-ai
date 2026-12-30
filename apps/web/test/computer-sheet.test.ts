import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { useStore, type ComputerInfo, type Me } from "../src/store.ts";
import { ComputerSheet } from "../src/views/DevicePage.tsx";
import { ComputersView } from "../src/views/ComputersView.tsx";
import { watchBlock } from "../src/views/computerState.ts";
import { hasScreen } from "../src/components/Screen.tsx";
import type { NodeInfo } from "../src/views/deviceBits.tsx";

vi.mock("../src/api.ts", () => ({ api: vi.fn(() => new Promise(() => {})), uploadFile: vi.fn() }));
vi.mock("../src/theme.ts", () => ({ motionReduced: () => false, useAppearance: () => ({ resolvedMode: "light", mode: "light", setMode: vi.fn(), toggleMode: vi.fn() }) }));

const initial = useStore.getInitialState();
const saved = { me: initial.me, computers: initial.computers, agents: initial.agents };
afterEach(() => Object.assign(initial, saved));

function signIn(role: Me["role"] = "owner") {
  initial.me = { kind: "user", role, user: { id: "sam", name: "Sam", email: "sam@example.test", createdAt: "now" }, workspace: { id: "workspace", name: "Lab" }, prefs: { experience: "advanced", sendWith: "enter", clock: "auto", toolCalls: "collapsed" } };
}

const mac = (more: Partial<NodeInfo> = {}): NodeInfo => ({
  id: "mac",
  name: "This Mac",
  ownerName: "Sam",
  mine: true,
  shared: false,
  role: "screen",
  paused: false,
  capabilities: { platform: "darwin", arch: "arm64", screen: { ok: true, detail: "" }, vm: { ok: true, detail: "" } },
  online: true,
  lastSeen: null,
  agents: [],
  version: null,
  update: null,
  ...more,
});
const vm = { id: "desk", name: "Bubble AI computer", kind: "vm", nodeId: "mac", online: true, paused: false, agents: [], controller: null, help: null, activity: null, status: "stopped", statusText: "", config: { cpus: 2, memoryGb: 4 }, code: null, ownerId: null, transport: "vnc" } as unknown as ComputerInfo;

const sheet = (target: Parameters<typeof ComputerSheet>[0]["target"]) => renderToStaticMarkup(createElement(ComputerSheet, { target, refresh: async () => {} }));
/** The switch with this name, as it was rendered. */
const toggle = (html: string, label: string) => html.match(new RegExp(`<button[^>]*role="switch"[^>]*aria-label="${label}"[^>]*>`))?.[0] ?? "";
/** The attribute, not the `disabled:` styles in its class. */
const DISABLED = ' disabled=""';
const inOrder =(html: string, words: string[]) => words.map((w) => html.indexOf(w)).every((at, i, all) => at >= 0 && (i === 0 || at > all[i - 1]));

describe("a computer's page", () => {
  it("never offers host control of a device", () => {
    signIn();
    const html = sheet({ key: "d:mac", kind: "device", node: mac() });
    for (const text of [">Watch<", ">Take control<", "See and use the screen", "Run commands and files"]) expect(html).not.toContain(text);
    expect(html).toContain('aria-label="More"');
  });

  it("does not expose a switch to restore legacy personal control", () => {
    signIn();
    for (const role of ["screen", "vms", "headless"] as const) {
      const html = sheet({ key: "d:mac", kind: "device", node: mac({ role }) });
      expect(toggle(html, "Run commands and files")).toBe("");
      expect(toggle(html, "See and use the screen")).toBe("");
    }
  });

  it("never offers host control for another person's or offline devices", () => {
    signIn();
    for (const node of [mac({ mine: false }), mac({ online: false })]) {
      const html = sheet({ key: "d:mac", kind: "device", node });
      expect(html).not.toContain(">Watch<");
      expect(html).not.toContain(">Take control<");
    }
  });

  it("says offline with when it was last seen, and offers Retry", () => {
    signIn();
    const never = sheet({ key: "d:mac", kind: "device", node: mac({ online: false }) });
    expect(never).toContain("Never connected");
    expect(never).toContain(">Retry<");
    expect(sheet({ key: "d:mac", kind: "device", node: mac({ online: false, lastSeen: "2020-01-05T12:00:00Z" }) })).toMatch(/Offline since [^<]*5/);
  });

  it("preserves dedicated VM viewing and takeover", () => {
    signIn();
    const html = sheet({ key: "c:desk", kind: "computer", computer: vm, host: mac() });
    expect(inOrder(html, ["Bubble AI computer", ">Watch<", ">Take control<", "Own desktop", "Runs on", "Activity"])).toBe(true);
    expect(html).toContain('aria-label="More"');
    expect(html).not.toContain("Ask me");
  });

  it("gives paired phones their own page, and says so when a computer is gone", () => {
    signIn();
    const phones = sheet({ key: "phones", kind: "phones" });
    expect(inOrder(phones, ["Phone", "Pair a phone", "Phone sign-ins"])).toBe(true);
    expect(sheet({ key: "c:nope", kind: "gone" })).toContain("That computer is gone.");
  });
});

describe("a computer that won't start, or whose screen is off", () => {
  const EAI = "npm error request to https://registry.npmjs.org/@anthropic-ai%2fclaude-code failed, reason: getaddrinfo EAI_AGAIN registry.npmjs.org";
  const broken = { ...vm, status: "error", statusText: EAI } as ComputerInfo;
  /** The button with this text, as it was rendered. */
  const button = (html: string, text: string) => html.match(new RegExp(`<button[^>]*>${text}</button>`))?.[0] ?? "";

  it("says why in plain words, with Try again, and keeps the device's words under Details", () => {
    signIn();
    const html = sheet({ key: "c:desk", kind: "computer", computer: broken });
    expect(html).toContain("Couldn&#x27;t reach the internet while setting it up.");
    expect(html).toContain(">Try again<");
    expect(inOrder(html, ["Details", "EAI_AGAIN"])).toBe(true);
  });

  it("offers Start for a VM that's off, and says why Watch can't show a screen turned off at its device", () => {
    signIn();
    const off = sheet({ key: "c:desk", kind: "computer", computer: vm });
    expect(off).toContain("Bubble AI computer is off.");
    expect(button(off, "Start")).toBeTruthy();
    expect(button(off, "Watch")).not.toContain(' disabled=""');

    const node = mac({ capabilities: { platform: "darwin", arch: "arm64", screen: { ok: false, off: true, detail: "Off" }, vm: { ok: true, detail: "" } } });
    const screen = { ...vm, id: "scr", kind: "device", name: "This Mac", status: "ready" } as ComputerInfo;
    for (const target of [{ key: "d:mac", kind: "device" as const, node }, { key: "d:mac", kind: "device" as const, node, screen }]) {
      const html = sheet(target);
      expect(button(html, "Watch")).toBe("");
    }
    // a screen with no device page of its own says why there's nothing to watch
    expect(sheet({ key: "c:scr", kind: "computer", computer: screen, host: node })).toContain("This Mac&#x27;s own screen stays private.");
  });

  it("knows when the live view has nothing to show, and when thumbnails shouldn't ask", () => {
    expect(watchBlock(vm)).toEqual({ text: "Bubble AI computer is off.", start: true, starting: false });
    expect(watchBlock({ ...vm, status: "starting", statusText: "Building the VM image…" } as ComputerInfo)?.starting).toBe(true);
    expect(watchBlock({ ...vm, status: "ready" } as ComputerInfo)).toBeNull();
    expect(watchBlock(broken)).toBeNull();
    expect(watchBlock({ ...vm, online: false } as ComputerInfo)).toBeNull();
    // a VM that isn't up, or a cloud computer that couldn't start: no screenshots to ask for
    expect(hasScreen({ kind: "vm", status: "error" })).toBe(false);
    expect(hasScreen({ kind: "vm", status: "stopped" })).toBe(false);
    expect(hasScreen({ kind: "vm", status: "ready" })).toBe(true);
    expect(hasScreen({ kind: "orgo", status: "error" })).toBe(false);
    expect(hasScreen({ kind: "device", status: "ready" })).toBe(false);
  });
});

describe("the Computers page", () => {
  it("is a title, one plus, and a tile per computer with its name and one status line", () => {
    signIn("member");
    initial.computers = [vm];
    const html = renderToStaticMarkup(createElement(ComputersView, { computerId: null, teach: null }));
    expect(html).toContain("Computers");
    expect(html.match(/aria-label="Add a computer or phone"/g)).toHaveLength(1);
    expect(html).toContain('href="#/computers/desk"');
    expect(inOrder(html, ["Bubble AI computer", "Asleep. Wakes when needed."])).toBe(true);
    // no tree, no sections, no count of what is online
    for (const gone of ["Cloud computers", "online", "Your screen", "Phones"]) expect(html).not.toContain(gone);
  });

  it("opens a computer on its own page, without the list, with a way back", () => {
    signIn();
    initial.computers = [vm];
    const html = renderToStaticMarkup(createElement(ComputersView, { computerId: "desk", teach: null }));
    expect(html).toContain('aria-label="Back to Computers"');
    expect(html).not.toContain('aria-label="Add a computer or phone"');
    expect(inOrder(html, [">Watch<", ">Take control<", "Own desktop"])).toBe(true);
  });
});
