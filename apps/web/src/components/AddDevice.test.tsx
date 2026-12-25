import { beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { go } from "../router.ts";
import { connectThisComputer, thisComputerMissing } from "../desktop.ts";
import { AddDeviceDialog } from "./AddDevice.tsx";

const app = vi.hoisted(() => ({ inDesktop: true, info: null as any, connect: vi.fn(), devices: null as any, computers: [] as any[] }));
vi.mock("react", async (original) => ({ ...(await original<typeof import("react")>()), useState: vi.fn(), useEffect: vi.fn() }));
vi.mock("../api.ts", () => ({ api: vi.fn(), observeEvents: vi.fn() }));
vi.mock("../router.ts", async (original) => ({ ...(await original<typeof import("../router.ts")>()), go: vi.fn() }));
vi.mock("../theme.ts", () => ({ motionReduced: () => false }));
vi.mock("../store.ts", async (original) => ({ ...(await original<typeof import("../store.ts")>()), useStore: (select: (s: unknown) => unknown) => select({ computers: app.computers, me: { role: "owner" } }) }));
vi.mock("../devices.ts", async (original) => ({ ...(await original<typeof import("../devices.ts")>()), useDevices: () => app.devices }));
vi.mock("../desktop.ts", async (original) => ({ ...(await original<typeof import("../desktop.ts")>()), useDesktopInfo: () => ({ inDesktop: app.inDesktop, info: app.info, connect: app.connect }) }));

const here = { version: "1", platform: "darwin", device: true, nodeId: "mac" };
const out = { ...here, device: false, nodeId: null };
const mac = { id: "mac", name: "Mac", mine: true, online: true, agents: [] };
const screenOf = (id: string) => ({ id: `s-${id}`, kind: "device", nodeId: id });

let states: any[];
const onClose = vi.fn();
function render(start?: "here") {
  let i = 0;
  vi.mocked(useState).mockImplementation(((initial: any) => {
    const at = i++;
    if (!(at in states)) states[at] = typeof initial === "function" ? initial() : initial;
    return [states[at], (v: any) => (states[at] = typeof v === "function" ? v(states[at]) : v)];
  }) as any);
  return AddDeviceDialog({ onClose, start }) as any;
}
function all(node: any, out: any[] = []): any[] {
  if (Array.isArray(node)) node.forEach((n) => all(n, out));
  else if (node && typeof node === "object") {
    out.push(node);
    all(node.props?.children, out);
  }
  return out;
}
const rows = (tree: any) => all(tree).filter((n) => n.type === "button");
const row = (tree: any, label: string) => rows(tree).find((n) => [n.props.children].flat().includes(label));

beforeEach(() => {
  states = [];
  Object.assign(app, { inDesktop: true, info: here, devices: [mac], computers: [] });
  app.connect.mockReset();
  onClose.mockReset();
  vi.mocked(go).mockReset();
});

describe("Add → This computer", () => {
  it("adds this computer right away when it isn't a device (left out at setup, or forgotten), then opens it", async () => {
    Object.assign(app, { info: out, devices: [] });
    app.connect.mockResolvedValue({ ...here, nodeId: "new" });
    row(render(), "This computer").props.onClick();
    expect(all(render()).some((n) => n.props?.children === "Adding…")).toBe(true);
    await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(app.connect).toHaveBeenCalledTimes(1);
    expect(go).toHaveBeenCalledWith({ view: "computers", computerId: null, deviceId: "new" });
  });

  it("is always offered on a computer: to join, or, once it's a device, for a desktop of its own", () => {
    Object.assign(app, { info: out, devices: [{ ...mac, id: "server" }], computers: [screenOf("server")] });
    expect(row(render(), "This computer")).toBeTruthy();
    // a screen left from before agents stopped using people's own screens doesn't take it off the list
    Object.assign(app, { info: here, devices: [mac], computers: [screenOf("mac")] });
    expect(row(render(), "This computer")).toBeTruthy();
  });

  it("stays on the list when it couldn't join (the app says why)", async () => {
    Object.assign(app, { info: out, devices: [] });
    app.connect.mockResolvedValue(out);
    row(render(), "This computer").props.onClick();
    await vi.waitFor(() => expect(states).toContain(false));
    await new Promise((r) => setTimeout(r, 0));
    expect(onClose).not.toHaveBeenCalled();
    expect(go).not.toHaveBeenCalled();
    expect(row(render(), "This computer").props.disabled).toBe(false);
  });

  it("offers a desktop of its own once it is a device", () => {
    row(render(), "This computer").props.onClick();
    expect(app.connect).not.toHaveBeenCalled();
    expect(render().props.children.props.only).toBe("here");
  });

  it("in a browser with no computer yet, shows how this one joins instead of a dead end", () => {
    Object.assign(app, { inDesktop: false, info: null, devices: [] });
    const tree = render("here");
    expect(tree.props.title).toBe("This computer");
    expect(all(tree).find((n) => n.props?.only === "computer")?.props.computer).toBe("This computer");
  });
});

describe("connecting this computer", () => {
  it("waits until it's really connected, so its page doesn't open on Offline", async () => {
    const info = vi.fn().mockResolvedValue(here).mockResolvedValueOnce({ ...here, device: false }).mockResolvedValueOnce({ ...here, device: false });
    const connectDevice = vi.fn(async () => {});
    expect(await connectThisComputer({ connectDevice, info }, undefined, 1)).toEqual(here);
    expect(connectDevice).toHaveBeenCalledTimes(1);
    expect(info).toHaveBeenCalledTimes(3);
  });
  it("answers at once when it didn't join, or an older app can't say", async () => {
    for (const answer of [out, { version: "1", platform: "darwin", device: false }]) {
      const info = vi.fn().mockResolvedValue(answer);
      expect(await connectThisComputer({ connectDevice: async () => {}, info }, undefined, 1)).toEqual(answer);
      expect(info).toHaveBeenCalledTimes(1);
    }
  });
});

describe("is this computer a device", () => {
  it("goes by which device the app says it is, and by its connection with an older app", () => {
    expect(thisComputerMissing(here, [mac])).toBe(false);
    expect(thisComputerMissing(here, [])).toBe(true); // forgotten, the app hasn't heard yet
    expect(thisComputerMissing({ ...here, device: false }, [mac])).toBe(false); // offline for a moment
    expect(thisComputerMissing(out, [mac])).toBe(true);
    expect(thisComputerMissing({ version: "1", platform: "darwin", device: false }, [])).toBe(true);
    expect(thisComputerMissing({ version: "1", platform: "darwin", device: true }, [mac])).toBe(false);
  });
  it("says nothing while it doesn't know", () => {
    expect(thisComputerMissing(null, [])).toBe(false);
    expect(thisComputerMissing(out, null)).toBe(false);
  });
});
