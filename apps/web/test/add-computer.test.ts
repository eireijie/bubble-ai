import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AddComputer, DEFAULT_SIZE, orgoStatus, startKind } from "../src/views/ComputersView.tsx";
import { AddDeviceDialog } from "../src/components/AddDevice.tsx";
import { ownComputerPlace, type DeviceInfo } from "../src/devices.ts";
import { useStore } from "../src/store.ts";

vi.mock("../src/api.ts", () => ({ api: vi.fn(() => new Promise(() => {})), uploadFile: vi.fn() }));
vi.mock("../src/theme.ts", () => ({ motionReduced: () => false }));

const initial = useStore.getState();
afterEach(() => {
  (useStore.getInitialState() as { me: unknown }).me = initial.me;
});

const mac: DeviceInfo = { id: "mac", name: "This Mac", online: true, mine: true, agents: [], capabilities: { platform: "darwin", arch: "arm64", screen: { ok: true, detail: "" }, vm: { ok: true, detail: "" } } };

describe("add computer choices", () => {
  it("starts on the agent's own desktop when a device can run one, and on a cloud computer when that is the row picked", () => {
    expect(startKind(undefined, [mac])).toBe("vm");
    expect(startKind("here", [mac])).toBe("vm");
    expect(startKind("here", [])).toBeNull();
    expect(startKind("here", [{ ...mac, capabilities: null }])).toBeNull();
    expect(startKind("cloud", [])).toBe("orgo");
    expect(startKind("linux", [mac])).toBe("vm");
    expect(startKind("linux", [])).toBe("vm");
  });

  it("makes new computers medium unless a size is picked", () => {
    expect(DEFAULT_SIZE).toBe("medium");
  });

  it("treats loading and missing Orgo key as unavailable", () => {
    expect(orgoStatus(null)).toBe("checking");
    expect(orgoStatus({ configured: false })).toBe("needs-key");
    expect(orgoStatus({ configured: true })).toBe("ready");
  });

  const render = (devices: DeviceInfo[], only?: "here" | "linux" | "cloud") => renderToStaticMarkup(createElement(AddComputer, { devices, only, onClose: () => {}, onCreated: () => {} }));

  it("offers dedicated desktops and cloud computers without personal screen control", () => {
    const html = render([mac]);
    expect(html).toContain("Its own desktop");
    expect(html).not.toContain("My screen");
    expect(html).toContain("A cloud computer");
    expect(html).not.toContain("What should the agent be able to do?");
    expect(html).not.toContain("Answer questions only");
  });

  it("fills in where it lives, its name and its size, behind one Change", () => {
    const html = render([mac], "here");
    expect(html).toContain("This Mac desktop · Medium · On This Mac");
    expect(html).toContain("Change");
    // nothing to fill in before adding
    expect(html).not.toContain("<select");
    expect(html).not.toContain("<input");
  });

  it("narrows to what the Add list's row was", () => {
    expect(render([mac], "here")).not.toContain("A cloud computer");
    const cloud = render([mac], "cloud");
    expect(cloud).not.toContain("Its own desktop");
    expect(cloud).toContain("A cloud computer");
  });

  it("makes a Linux computer on a device that can run one, without an agent", () => {
    const html = render([mac], "linux");
    expect(html).toContain("Private Linux desktop");
    expect(html).toContain("Linux computer · Medium · On This Mac");
    expect(html).not.toContain("My screen");
    expect(html).not.toContain("A cloud computer");
    expect(render([], "linux")).toContain("Connect an execution device with Docker or Apple containers first.");
    const refused = render([{ ...mac, capabilities: { ...mac.capabilities!, vm: { ok: false, detail: "Docker is installed but not running." } } }], "linux");
    expect(refused).toContain("Docker is installed but not running.");
  });

  it("says why when no device can run a desktop", () => {
    expect(render([])).toContain("Connect a device first.");
  });
});

describe("the Add list", () => {
  it("is one list of what can be added", () => {
    const html = renderToStaticMarkup(createElement(AddDeviceDialog, { onClose: () => {} }));
    const rows = ["This computer", "Private Linux desktop", "Another computer", "A phone", "A cloud computer"];
    for (const row of rows) expect(html).toContain(row);
    expect(rows.map((r) => html.indexOf(r))).toEqual([...rows.map((r) => html.indexOf(r))].sort((a, b) => a - b));
  });
});

describe("an agent's own computer", () => {
  const box: DeviceInfo = { ...mac, id: "box", name: "box", capabilities: { ...mac.capabilities!, vm: { ok: false, detail: "This device can't run VMs yet. Run `bubble-ai setup` to install Apple's container (free, from Apple), or install OrbStack or Docker Desktop." } } };

  it("goes on a device that can run it, even when the agent has none yet", () => {
    expect(ownComputerPlace([null, null], [mac])).toEqual({ nodeId: "mac" });
    expect(ownComputerPlace(["box"], [box, mac])).toEqual({ nodeId: "mac" });
  });

  it("says why it can't, in plain words, with the one step that fixes it", () => {
    expect(ownComputerPlace(["box"], [box])).toEqual({ problem: "box can't run its own computer yet.", fix: "On box, run: bubble-ai setup" });
    expect(ownComputerPlace([null], [])).toEqual({ problem: "Connect a computer first.", fix: null });
    expect(ownComputerPlace(["mac"], [{ ...mac, online: false }])).toMatchObject({ problem: "This Mac is offline." });
  });
});
