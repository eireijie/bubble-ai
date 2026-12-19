import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { api } from "../src/api.ts";
import { NewSharedComputer, SharedComputersList, defaultHost, hostChoices, makeDefault, nextSharedName } from "../src/views/SharedComputers.tsx";
import type { NodeInfo } from "../src/views/deviceBits.tsx";
import type { ComputerInfo } from "../src/store.ts";

vi.mock("../src/api.ts", () => ({ api: vi.fn(async () => ({})), uploadFile: vi.fn() }));
vi.mock("../src/theme.ts", () => ({ motionReduced: () => false }));
beforeEach(() => vi.mocked(api).mockClear());

const vmOk = { platform: "linux", arch: "x64", screen: { ok: true, detail: "" }, vm: { ok: true, detail: "" } };
const node = (id: string, more: Partial<NodeInfo> = {}): NodeInfo => ({ id, name: id, ownerName: "Sam", mine: true, shared: false, role: "vms", kind: "compute", effectiveKind: "compute", paused: false, capabilities: vmOk, online: true, lastSeen: null, agents: [], version: null, update: null, ...more });
const comp = (id: string, name: string, nodeId = "a") => ({ id, name, nodeId, kind: "vm" }) as unknown as ComputerInfo;

describe("shared computers", () => {
  it("names the next one", () => {
    expect(nextSharedName([])).toBe("Shared computer");
    expect(nextSharedName([{ name: "Shared computer" }])).toBe("Shared computer 2");
    expect(nextSharedName([{ name: "Shared computer" }, { name: "Shared computer 2" }])).toBe("Shared computer 3");
  });

  it("lists every shared computer, marks the default, and offers Make default to an owner for the others", () => {
    const list = { computers: [comp("c1", "Studio"), comp("c2", "Lab")], defaultId: "c1" };
    const html = renderToStaticMarkup(createElement(SharedComputersList, { list, nodes: [node("a")], owner: true, reload: async () => {} }));
    expect(html).toContain("Studio");
    expect(html).toContain("Lab");
    expect(html.match(/Default/g)).toHaveLength(1);
    expect(html).toContain('aria-label="More for Lab"');
    expect(html).not.toContain('aria-label="More for Studio"');
    expect(html).toContain('aria-label="New shared computer"');
  });

  it("gives members the list only", () => {
    const list = { computers: [comp("c1", "Studio")], defaultId: "c1" };
    const html = renderToStaticMarkup(createElement(SharedComputersList, { list, nodes: [], owner: false, reload: async () => {} }));
    expect(html).toContain("Studio");
    expect(html).not.toContain("New shared computer");
    expect(renderToStaticMarkup(createElement(SharedComputersList, { list: { computers: [], defaultId: null }, nodes: [], owner: false, reload: async () => {} }))).toBe("");
  });

  it("makes a default with PUT /api/settings/computers", async () => {
    await makeDefault("c2");
    expect(api).toHaveBeenCalledWith("PUT", "/api/settings/computers", { defaultSharedId: "c2" });
  });

  it("offers only devices whose role hosts computers and that can run VMs; the rest say why", () => {
    const devices = [node("a"), node("thin", { kind: "thin", effectiveKind: "thin" }), node("nov", { capabilities: { ...vmOk, vm: { ok: false, detail: "Docker is not running." } } }), node("off", { online: false })];
    const c = hostChoices(devices);
    expect(c.map((x) => x.reason)).toEqual([null, "Thin devices can't host computers.", "Docker is not running.", null]);
    expect(defaultHost(c)).toBe("a");
    const html = renderToStaticMarkup(createElement(NewSharedComputer, { devices, existing: [{ name: "Shared computer" }], onClose: () => {}, onCreated: () => {} }));
    expect(html).toContain('value="Shared computer 2"');
    expect(html).toMatch(/<option value="thin" disabled=""/);
    expect(html).toMatch(/<option value="nov" disabled=""/);
    expect(html).not.toMatch(/<option value="a"[^>]*disabled/);
  });

  it("keeps someone else's unshared device in the list, disabled, saying whose it is (the hub would refuse it)", () => {
    const devices = [node("mine"), node("maya", { mine: false, shared: false, ownerName: "Maya" }), node("open", { mine: false, shared: true, ownerName: "Ben" })];
    const c = hostChoices(devices);
    expect(c.map((x) => x.reason)).toEqual([null, "Maya hasn't shared it.", null]);
    const html = renderToStaticMarkup(createElement(NewSharedComputer, { devices, existing: [], onClose: () => {}, onCreated: () => {} }));
    expect(html).toMatch(/<option value="maya" disabled=""[^>]*title="Maya hasn&#x27;t shared it\."[^>]*>maya · Compute \(Maya hasn&#x27;t shared it\.\)<\/option>/);
    expect(html).not.toMatch(/<option value="open"[^>]*disabled/);
    // a thin device says it's thin first, whoever owns it
    expect(hostChoices([node("t", { mine: false, kind: "thin", effectiveKind: "thin" })])[0].reason).toBe("Thin devices can't host computers.");
  });

  it("gives phone-sized hit areas to the new controls", () => {
    const list = { computers: [comp("c1", "Studio"), comp("c2", "Lab")], defaultId: "c1" };
    const html = renderToStaticMarkup(createElement(SharedComputersList, { list, nodes: [node("a")], owner: true, reload: async () => {} }));
    expect(html).toMatch(/aria-label="New shared computer" class="[^"]*max-sm:h-11 max-sm:min-w-11/);
    expect(html).toMatch(/aria-label="More for Lab" class="[^"]*max-sm:size-11/);
    const sheet = renderToStaticMarkup(createElement(NewSharedComputer, { devices: [node("a")], existing: [], onClose: () => {}, onCreated: () => {} }));
    expect(sheet).toMatch(/aria-label="Device"[^>]*class="[^"]*max-sm:h-11/);
  });
});

